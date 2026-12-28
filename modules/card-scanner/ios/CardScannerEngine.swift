import AVFoundation
import CoreImage
import ExpoModulesCore
import Foundation
import Vision

/// One OCR text line in normalized upright image coordinates (0..1, origin top-left).
struct ScannerOcrLine {
  let text: String
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

/// Maps a crop region of the full frame back to full-frame normalized coordinates.
private struct MetadataCropMapping {
  let left: Double
  let top: Double
  let right: Double
  let bottom: Double
  let fullWidth: Double
  let fullHeight: Double
  let scaledWidth: Double
  let scaledHeight: Double
}

/// iOS counterpart of the Android `CardScannerView` pipeline:
///   - AVCaptureSession (back camera, 1080p) + AVCaptureVideoPreviewLayer (owned by the view)
///   - AVCaptureVideoDataOutput frames -> Vision `VNRecognizeTextRequest` (on-device, free)
///   - primary OCR pass on the upright frame + upscaled metadata-band crop pass, merged into
///     the same payload shape as the Android ML Kit implementation (`onScanResult`).
///
/// The engine is intentionally UIKit-free: it owns the capture session and the OCR queues;
/// `CardScannerView` wires callbacks to Expo events on the main thread.
final class CardScannerEngine: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  // Callbacks are always invoked on the main thread.
  var onScanResult: (([String: Any]) -> Void)?
  var onCameraReady: (() -> Void)?
  var onCameraError: ((String) -> Void)?
  var onSessionConfigured: ((AVCaptureSession) -> Void)?

  private let session = AVCaptureSession()
  private let sessionQueue = DispatchQueue(label: "com.cardistry.cardscanner.session")
  private let videoOutputQueue = DispatchQueue(label: "com.cardistry.cardscanner.frames", qos: .userInitiated)
  private let ocrQueue = DispatchQueue(label: "com.cardistry.cardscanner.ocr", qos: .userInitiated)
  private let ciContext = CIContext(options: nil)

  // MARK: Session state (sessionQueue only)
  private var configured = false
  private var videoOutput: AVCaptureVideoDataOutput?
  private var videoDevice: AVCaptureDevice?
  private var authorizationRequested = false

  // MARK: Shared state (guarded by `lock`)
  private let lock = NSLock()
  private var readyEmitted = false
  private var active = false
  private var torchEnabled = false
  private var analyzing = false
  private var lastAnalysisStarted: TimeInterval = 0
  private var generatedAt: TimeInterval = 0
  private var capturePromise: Promise?
  private var captureTimeout: DispatchWorkItem?
  private var generation = 0
  private var attached = false
  private var started = false
  private var state = "NONE"
  private var analyzedFrames = 0
  private var lastErrorMessage = ""
  private var stopped = true
  private var shutDown = false

  // Pipe line constants mirroring the Android module.
  private let minAnalysisIntervalMs: TimeInterval = 120
  private let captureTimeoutSeconds: TimeInterval = 8.0
  private let metadataCropLeft = 0.08
  private let metadataCropRight = 0.78
  private let metadataCropTop = 0.52
  private let metadataCropBottom = 0.88

  private func withLock<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }

  private func nowMs() -> TimeInterval {
    return Date().timeIntervalSince1970 * 1000.0
  }

  // MARK: - Props / lifecycle

  func setActive(_ value: Bool) {
    withLock { active = value }
  }

  func setTorch(_ enabled: Bool) {
    withLock { torchEnabled = enabled }
    sessionQueue.async { [weak self] in
      self?.applyTorch(enabled)
    }
  }

  func setAttached(_ value: Bool) {
    withLock { attached = value }
  }

  func getStatus() -> [String: Any] {
    return withLock {
      let ready = state == "OPEN" && !stopped
      return [
        "ready": ready,
        "started": started,
        "attached": attached,
        "state": state,
        "frames": analyzedFrames,
        "error": lastErrorMessage,
        "preview": "AVCaptureVideoPreviewLayer",
        "stream": ready ? "streaming" : "stopped",
        "activity": "active",
        "video": false,
        "videoReady": false,
      ]
    }
  }

  // MARK: - Camera session

  func startCameraIfNeeded() {
    sessionQueue.async { [weak self] in
      guard let self else { return }
      // The camera only runs while the view is attached to a window; didMoveToWindow calls
      // this again once attached, and detaching calls stopCamera().
      guard self.withLock({ self.attached && !self.shutDown }) else { return }
      if self.configured {
        if !self.session.isRunning {
          self.session.startRunning()
        }
        if self.session.isRunning {
          self.markRunning()
        }
        return
      }
      self.configureSession()
    }
  }

  private func configureSession() {
    let authStatus = AVCaptureDevice.authorizationStatus(for: .video)
    if authStatus == .notDetermined {
      let alreadyRequested = withLock { () -> Bool in
        if authorizationRequested { return true }
        authorizationRequested = true
        return false
      }
      if alreadyRequested { return }
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        guard let self else { return }
        if granted {
          self.startCameraIfNeeded()
        } else {
          self.reportError("Permissão de câmera negada. Autorize o acesso em Ajustes > Cardistry.")
        }
      }
      return
    }
    guard authStatus == .authorized else {
      reportError("Permissão de câmera negada. Autorize o acesso em Ajustes > Cardistry.")
      return
    }
    guard !hasShutDown() else { return }

    let session = self.session
    session.beginConfiguration()
    if session.canSetSessionPreset(.hd1920x1080) {
      session.sessionPreset = .hd1920x1080
    } else if session.canSetSessionPreset(.high) {
      session.sessionPreset = .high
    }

    guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
      ?? AVCaptureDevice.default(for: .video)
    else {
      session.commitConfiguration()
      reportError("Câmera traseira indisponível neste aparelho.")
      return
    }

    do {
      let input = try AVCaptureDeviceInput(device: device)
      guard session.canAddInput(input) else {
        session.commitConfiguration()
        reportError("Não foi possível iniciar a câmera neste aparelho.")
        return
      }
      session.addInput(input)

      let output = AVCaptureVideoDataOutput()
      output.alwaysDiscardsLateVideoFrames = true
      output.videoSettings = [
        kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA)
      ]
      output.setSampleBufferDelegate(self, queue: videoOutputQueue)
      guard session.canAddOutput(output) else {
        session.commitConfiguration()
        reportError("Não foi possível iniciar a câmera neste aparelho.")
        return
      }
      session.addOutput(output)
      videoOutput = output
      videoDevice = device

      // Rotate frames delivered to the video data output to portrait so the OCR input and
      // all normalized boxes are upright, like the Android pipeline.
      if let connection = output.connection(with: .video) {
        if #available(iOS 17.0, *), connection.isVideoRotationAngleSupported(90) {
          connection.videoRotationAngle = 90
        } else if connection.isVideoOrientationSupported {
          connection.videoOrientation = .portrait
        }
      }

      session.commitConfiguration()
      configured = true

      let sessionForPreview = session
      DispatchQueue.main.async { [weak self] in
        self?.onSessionConfigured?(sessionForPreview)
      }

      let torch = withLock { torchEnabled }
      applyTorch(torch)

      if !session.isRunning {
        session.startRunning()
      }
      if session.isRunning {
        markRunning()
      } else {
        reportError("Não foi possível iniciar a câmera.")
      }
    } catch {
      session.commitConfiguration()
      reportError("Falha ao abrir a câmera: \(error.localizedDescription)")
    }
  }

  private func hasShutDown() -> Bool {
    return withLock { shutDown }
  }

  /// Called on sessionQueue once the capture session is streaming. Idempotent: repeated
  /// starts while already OPEN keep the same generation so in-flight OCR is not invalidated.
  private func markRunning() {
    var shouldEmitReady = false
    withLock {
      if state == "OPEN" && !stopped && started {
        return
      }
      stopped = false
      started = true
      state = "OPEN"
      lastErrorMessage = ""
      if !readyEmitted {
        readyEmitted = true
        shouldEmitReady = true
      }
    }
    if shouldEmitReady {
      DispatchQueue.main.async { [weak self] in
        self?.onCameraReady?()
      }
    }
  }

  private func applyTorch(_ enabled: Bool) {
    guard let device = videoDevice, device.hasTorch else { return }
    do {
      try device.lockForConfiguration()
      defer { device.unlockForConfiguration() }
      if enabled {
        if device.isTorchAvailable {
          try device.setTorchModeOn(level: AVCaptureDevice.maxAvailableTorchLevel)
        }
      } else {
        device.torchMode = .off
      }
    } catch {
      // Torch is best-effort; ignore failures (thermal throttling etc.).
    }
  }

  private func reportError(_ message: String) {
    withLock {
      lastErrorMessage = message
    }
    DispatchQueue.main.async { [weak self] in
      self?.onCameraError?(message)
    }
  }

  private func rejectPendingCapture(code: String, message: String) {
    var pending: Promise?
    var timeout: DispatchWorkItem?
    withLock {
      pending = capturePromise
      capturePromise = nil
      timeout = captureTimeout
      captureTimeout = nil
      analyzing = false
      stopped = true
      started = false
      state = "NONE"
      readyEmitted = false
      generation += 1
    }
    timeout?.cancel()
    if let pending {
      DispatchQueue.main.async {
        pending.reject(code, message)
      }
    }
  }

  /// Stops the camera when the view leaves the window (screen unfocused/unmounted).
  /// Safe to call again before `startCameraIfNeeded()` restarts a fresh configuration.
  func stopCamera() {
    if hasShutDown() { return }
    rejectPendingCapture(code: "E_CAMERA_STOPPED", message: "A leitura foi encerrada.")
    sessionQueue.async { [weak self] in
      guard let self else { return }
      if self.session.isRunning {
        self.session.stopRunning()
      }
      if self.configured {
        self.session.beginConfiguration()
        if let output = self.videoOutput {
          output.setSampleBufferDelegate(nil, queue: nil)
          self.session.removeOutput(output)
          self.videoOutput = nil
        }
        for input in self.session.inputs {
          self.session.removeInput(input)
        }
        self.session.commitConfiguration()
      }
      self.configured = false
      self.videoDevice = nil
    }
  }

  /// Final cleanup when the view is deallocated. Retains the session until stopped.
  func shutdown() {
    let alreadyDown = withLock { () -> Bool in
      let prev = shutDown
      shutDown = true
      return prev
    }
    if alreadyDown { return }
    rejectPendingCapture(code: "E_CAMERA_STOPPED", message: "A leitura foi encerrada.")
    let session = self.session
    let output = self.videoOutput
    sessionQueue.async {
      if session.isRunning {
        session.stopRunning()
      }
      output?.setSampleBufferDelegate(nil, queue: nil)
    }
  }

  // MARK: - Capture

  func requestCapture(promise: Promise) {
    var busy = false
    withLock {
      if capturePromise != nil {
        busy = true
      } else {
        capturePromise = promise
      }
    }
    if busy {
      promise.reject("E_BUSY", "Já existe uma captura em andamento.")
      return
    }
    let timeout = DispatchWorkItem { [weak self] in
      guard let self else { return }
      var pending: Promise?
      self.withLock {
        pending = self.capturePromise
        self.capturePromise = nil
        self.captureTimeout = nil
      }
      pending?.reject("E_TIMEOUT", "Tempo esgotado aguardando a câmera. Aponte para a carta e tente novamente.")
    }
    withLock {
      captureTimeout = timeout
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + captureTimeoutSeconds, execute: timeout)
    startCameraIfNeeded()
  }

  // MARK: - Frame delivery (videoOutputQueue)

  func captureOutput(
    _ output: AVCaptureOutput,
    didOutput sampleBuffer: CMSampleBuffer,
    from connection: AVCaptureConnection
  ) {
    let now = nowMs()
    var gen = 0
    let shouldAnalyze: Bool = withLock {
      if stopped { return false }
      if !active && capturePromise == nil { return false }
      if analyzing { return false }
      if now - lastAnalysisStarted < minAnalysisIntervalMs { return false }
      analyzing = true
      lastAnalysisStarted = now
      analyzedFrames += 1
      gen = generation
      return true
    }
    guard shouldAnalyze else { return }

    guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
      clearAnalyzing(gen: gen)
      return
    }
    let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
    let extent = ciImage.extent
    guard extent.width > 0, extent.height > 0,
      let cgImage = ciContext.createCGImage(ciImage, from: extent)
    else {
      clearAnalyzing(gen: gen)
      return
    }

    ocrQueue.async { [weak self] in
      self?.runOcr(cgImage: cgImage, generation: gen)
    }
  }

  private func clearAnalyzing(gen: Int) {
    withLock {
      if generation == gen {
        analyzing = false
      }
    }
  }

  // MARK: - OCR (ocrQueue)

  private func runOcr(cgImage: CGImage, generation gen: Int) {
    let width = cgImage.width
    let height = cgImage.height
    do {
      let primary = try recognize(cgImage)
      if hasMetadataSlashNumber(primary) {
        deliverResult(
          primary: primary,
          metadata: nil,
          mapping: nil,
          width: width,
          height: height,
          generation: gen
        )
        return
      }
      if let (crop, mapping) = makeMetadataCrop(cgImage) {
        let metadata = try? recognize(crop)
        deliverResult(
          primary: primary,
          metadata: metadata,
          mapping: mapping,
          width: width,
          height: height,
          generation: gen
        )
        return
      }
      deliverResult(
        primary: primary,
        metadata: nil,
        mapping: nil,
        width: width,
        height: height,
        generation: gen
      )
    } catch {
      failOcr(generation: gen)
    }
  }

  private func recognize(_ cgImage: CGImage) throws -> [ScannerOcrLine] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["pt-BR", "en-US"]
    if #available(iOS 16.0, *) {
      request.revision = VNRecognizeTextRequestRevision3
    }
    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
    try handler.perform([request])
    let observations = request.results ?? []
    var lines: [ScannerOcrLine] = []
    lines.reserveCapacity(observations.count)
    for observation in observations {
      guard let candidate = observation.topCandidates(1).first else { continue }
      let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty { continue }
      let box = observation.boundingBox  // normalized, origin bottom-left
      let x = clamp01(Double(box.minX))
      let y = clamp01(Double(1.0 - box.maxY))
      let w = clamp01(Double(box.width))
      let h = clamp01(Double(box.height))
      lines.append(ScannerOcrLine(text: text, x: x, y: y, width: w, height: h))
    }
    return lines
  }

  /// True when the primary pass already found a short collector-number line in the metadata
  /// band. Long copyright lines ("9/075 Fukemanrtendo...") must not suppress the crop pass.
  private func hasMetadataSlashNumber(_ lines: [ScannerOcrLine]) -> Bool {
    for line in lines {
      let text = line.text
      if !text.contains("/") || text.count > 24 { continue }
      if text.range(of: "\\d\\s*/\\s*\\d", options: .regularExpression) == nil { continue }
      let cx = line.x + line.width / 2.0
      let cy = line.y + line.height / 2.0
      if cx >= 0.15 && cx <= 0.78 && cy >= 0.58 && cy <= 0.88 {
        return true
      }
    }
    return false
  }

  private func makeMetadataCrop(_ cgImage: CGImage) -> (CGImage, MetadataCropMapping)? {
    let fullW = cgImage.width
    let fullH = cgImage.height
    guard fullW > 0, fullH > 0 else { return nil }
    let left = min(max(Int(Double(fullW) * metadataCropLeft), 0), fullW - 1)
    let right = min(max(Int(Double(fullW) * metadataCropRight), left + 1), fullW)
    let top = min(max(Int(Double(fullH) * metadataCropTop), 0), fullH - 1)
    let bottom = min(max(Int(Double(fullH) * metadataCropBottom), top + 1), fullH)
    let cropW = right - left
    let cropH = bottom - top
    guard cropW > 0, cropH > 0 else { return nil }
    let scale = min(max(1600.0 / Double(cropW), 1.5), 4.5)
    let targetW = max(Int(Double(cropW) * scale), cropW)
    let targetH = max(Int(Double(cropH) * scale), cropH)

    guard let cropped = cgImage.cropping(to: CGRect(x: left, y: top, width: cropW, height: cropH)) else {
      return nil
    }
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    guard let context = CGContext(
      data: nil,
      width: targetW,
      height: targetH,
      bitsPerComponent: 8,
      bytesPerRow: 0,
      space: colorSpace,
      bitmapInfo: bitmapInfo
    ) else {
      return nil
    }
    context.interpolationQuality = .high
    context.draw(cropped, in: CGRect(x: 0, y: 0, width: targetW, height: targetH))
    guard let scaled = context.makeImage() else { return nil }
    let mapping = MetadataCropMapping(
      left: Double(left),
      top: Double(top),
      right: Double(right),
      bottom: Double(bottom),
      fullWidth: Double(fullW),
      fullHeight: Double(fullH),
      scaledWidth: Double(targetW),
      scaledHeight: Double(targetH)
    )
    return (scaled, mapping)
  }

  private func deliverResult(
    primary: [ScannerOcrLine],
    metadata: [ScannerOcrLine]?,
    mapping: MetadataCropMapping?,
    width: Int,
    height: Int,
    generation gen: Int
  ) {
    var lines: [[String: Any]] = []
    lines.reserveCapacity(primary.count + (metadata?.count ?? 0))
    for line in primary {
      lines.append([
        "text": line.text,
        "x": clamp01(line.x),
        "y": clamp01(line.y),
        "width": clamp01(line.width),
        "height": clamp01(line.height),
        "source": "primary",
      ])
    }
    if let metadata, let mapping {
      let fx0 = mapping.left / mapping.fullWidth
      let fy0 = mapping.top / mapping.fullHeight
      let fw = (mapping.right - mapping.left) / mapping.fullWidth
      let fh = (mapping.bottom - mapping.top) / mapping.fullHeight
      for line in metadata {
        // Vision boxes on the scaled crop are already normalized to the crop size.
        let x = fx0 + line.x * fw
        let y = fy0 + line.y * fh
        let w = line.width * fw
        let h = line.height * fh
        lines.append([
          "text": line.text,
          "x": clamp01(x),
          "y": clamp01(y),
          "width": clamp01(w),
          "height": clamp01(h),
          "source": "metadata",
        ])
      }
    }
    let payload: [String: Any] = [
      "lines": lines,
      "width": width,
      "height": height,
      "timestamp": Int(nowMs()),
    ]
    finishAndDeliver(payload, generation: gen)
  }

  private func finishAndDeliver(_ payload: [String: Any], generation gen: Int) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      var emit: [String: Any]?
      var pending: Promise?
      var timeout: DispatchWorkItem?
      var rejectStopped = false
      var stale = false
      self.withLock {
        if self.generation != gen {
          stale = true
          return
        }
        self.analyzing = false
        if self.stopped {
          rejectStopped = true
        } else if self.active {
          emit = payload
        }
        pending = self.capturePromise
        self.capturePromise = nil
        timeout = self.captureTimeout
        self.captureTimeout = nil
      }
      if stale { return }
      timeout?.cancel()
      if let emit {
        self.onScanResult?(emit)
      }
      if let pending {
        if rejectStopped {
          pending.reject("E_CAMERA_STOPPED", "A leitura foi encerrada.")
        } else {
          pending.resolve(payload)
        }
      }
    }
  }

  private func failOcr(generation gen: Int) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      var pending: Promise?
      var timeout: DispatchWorkItem?
      self.withLock {
        if self.generation == gen {
          self.analyzing = false
        }
        pending = self.capturePromise
        self.capturePromise = nil
        timeout = self.captureTimeout
        self.captureTimeout = nil
      }
      timeout?.cancel()
      pending?.reject("E_OCR_FAILED", "Falha ao ler a imagem. Tente novamente.")
    }
  }

  private func clamp01(_ value: Double) -> Double {
    if value.isNaN { return 0 }
    if value < 0 { return 0 }
    if value > 1 { return 1 }
    return value
  }
}
