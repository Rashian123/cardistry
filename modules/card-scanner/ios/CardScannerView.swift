import AVFoundation
import ExpoModulesCore
import UIKit

/// Native camera preview + OCR scanner view for iOS.
///
/// JS contract (same as the Android `CardScannerView`):
///   - props: `active`, `torch`, `cardOverlay`, `cardOverlayBusy`, `videoUri`, `videoPaused`
///   - events: `onScanResult`, `onCameraReady`, `onCameraError` (video/visual events exist
///     for interface parity but are not emitted on iOS)
///   - methods: `capture()`, `getStatus()`, `start()`, `restartVideo()`
final class CardScannerView: ExpoView {
  let onScanResult = EventDispatcher()
  let onCameraReady = EventDispatcher()
  let onCameraError = EventDispatcher()
  let onVideoProgress = EventDispatcher()
  let onVideoEnded = EventDispatcher()
  let onVideoError = EventDispatcher()
  let onVisualMatch = EventDispatcher()

  private let engine = CardScannerEngine()
  private var cardOverlayEnabled = false
  private var cardOverlayBusy = false
  private var videoUri: String?

  override class var layerClass: AnyClass {
    AVCaptureVideoPreviewLayer.self
  }

  private var previewLayer: AVCaptureVideoPreviewLayer {
    // swiftlint:disable:next force_cast
    layer as! AVCaptureVideoPreviewLayer
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    previewLayer.videoGravity = .resizeAspectFill
    backgroundColor = .black

    engine.onScanResult = { [weak self] payload in
      self?.onScanResult(payload)
    }
    engine.onCameraReady = { [weak self] in
      self?.onCameraReady()
    }
    engine.onCameraError = { [weak self] message in
      self?.onCameraError(["message": message])
    }
    engine.onSessionConfigured = { [weak self] session in
      guard let self else { return }
      self.previewLayer.session = session
      self.configurePreviewOrientation()
    }
  }

  deinit {
    engine.shutdown()
  }

  // MARK: - Lifecycle

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      engine.setAttached(true)
      configurePreviewOrientation()
      engine.startCameraIfNeeded()
    } else {
      engine.setAttached(false)
      engine.stopCamera()
    }
  }

  private func configurePreviewOrientation() {
    guard let connection = previewLayer.connection else { return }
    if #available(iOS 17.0, *), connection.isVideoRotationAngleSupported(90) {
      connection.videoRotationAngle = 90
    } else if connection.isVideoOrientationSupported {
      connection.videoOrientation = .portrait
    }
  }

  // MARK: - Props

  func setActive(_ active: Bool) {
    engine.setActive(active)
  }

  func setTorch(_ enabled: Bool) {
    engine.setTorch(enabled)
  }

  func setCardOverlayEnabled(_ enabled: Bool) {
    cardOverlayEnabled = enabled
  }

  func setCardOverlayBusy(_ busy: Bool) {
    cardOverlayBusy = busy
  }

  func setVideoUri(_ uri: String?) {
    // Debug video playback is Android-only for now. Leaving the property as a no-op keeps
    // the camera usable if a stale debug-video setting exists.
    videoUri = uri
  }

  func setVideoPaused(_ paused: Bool) {
    // No-op on iOS (video debug mode is Android-only).
  }

  // MARK: - Methods exposed to JS

  func startCameraIfNeeded() {
    engine.startCameraIfNeeded()
  }

  func requestCapture(promise: Promise) {
    engine.requestCapture(promise: promise)
  }

  func getStatus() -> [String: Any] {
    return engine.getStatus()
  }

  func restartVideo() {
    // No-op on iOS.
  }
}
