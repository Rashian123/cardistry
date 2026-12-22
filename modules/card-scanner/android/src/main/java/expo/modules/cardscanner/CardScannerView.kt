package expo.modules.cardscanner

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Rect
import android.os.SystemClock
import android.util.Log
import android.util.Size
import android.view.View
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.Observer
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.Executor

/**
 * Native camera preview + on-device OCR view.
 *
 * Uses CameraX [PreviewView] for a fluid live preview and an [ImageAnalysis] use case with
 * STRATEGY_KEEP_ONLY_LATEST so OCR never blocks or slows the preview. Every recognized frame
 * emits `onScanResult` with line-level text and normalized bounding boxes (0..1, upright image).
 */
@SuppressLint("ViewConstructor")
class CardScannerView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext) {

  private val onScanResult by EventDispatcher<Map<String, Any>>()
  private val onCameraReady by EventDispatcher<Map<String, Any>>()
  private val onCameraError by EventDispatcher<Map<String, Any>>()

  private val mainExecutor: Executor = ContextCompat.getMainExecutor(context)
  private val recognizer: TextRecognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)

  private val previewView = PreviewView(context).apply {
    layoutParams = ViewGroup.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    )
    // COMPATIBLE uses a TextureView, which behaves better inside React Native's view hierarchy
    // (no SurfaceView punch-through / z-order issues with RN overlays) and reports STREAMING
    // reliably once the preview is actually visible.
    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    scaleType = PreviewView.ScaleType.FILL_CENTER
    setBackgroundColor(Color.BLACK)
  }

  private var active = false
  private var torchEnabled = false
  private var capturePromise: Promise? = null
  private var captureTimeout: Runnable? = null

  private var cameraProvider: ProcessCameraProvider? = null
  private var camera: Camera? = null
  private var imageAnalysis: ImageAnalysis? = null
  private var lifecycleOwner: LifecycleOwner? = null
  private var cameraStateObserver: Observer<CameraState>? = null

  private var analyzing = false
  private var lastAnalysisStartedAt = 0L
  private var cameraStarted = false
  private var cameraReady = false
  private var binding = false
  private var startGeneration = 0
  private var cleanedUp = false

  private var lastCameraState = "NONE"
  private var analyzedFrames = 0
  private var lastErrorMessage: String? = null
  private var readyNotified = false
  private var watchdog: Runnable? = null
  private var previewStreamState = "IDLE"
  private var streamStateObserver: Observer<PreviewView.StreamState>? = null
  private val stateHistory = ArrayList<String>()
  private val forcedLayoutRunnable = Runnable { forceLayoutPass() }

  init {
    setBackgroundColor(Color.BLACK)
    addView(
      previewView,
      ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    )
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    measureChild(previewView, widthMeasureSpec, heightMeasureSpec)
    setMeasuredDimension(
      ViewGroup.resolveSize(previewView.measuredWidth, widthMeasureSpec),
      ViewGroup.resolveSize(previewView.measuredHeight, heightMeasureSpec)
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    previewView.layout(0, 0, right - left, bottom - top)
  }

  override fun requestLayout() {
    super.requestLayout()
    // React Native (Yoga) does not run another Android measure/layout pass for children added
    // asynchronously by native code (react-native#17968). CameraX's PreviewView adds its
    // SurfaceView/TextureView only after the Preview use case asks for a surface, so without
    // this forced pass that child stays unmeasured, no surface is ever created, the capture
    // session never configures, and CameraState remains OPENING forever with zero frames.
    scheduleForcedLayout()
  }

  private fun scheduleForcedLayout() {
    if (cleanedUp || !isAttachedToWindow) return
    removeCallbacks(forcedLayoutRunnable)
    post(forcedLayoutRunnable)
  }

  private fun forceLayoutPass() {
    if (cleanedUp || !isAttachedToWindow) return
    val w = width
    val h = height
    if (w <= 0 || h <= 0) return
    // Force both levels so the PreviewView's newly added inner child is laid out with a real size.
    forceLayout()
    previewView.forceLayout()
    measure(
      View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY)
    )
    layout(left, top, right, bottom)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (!cleanedUp) {
      post {
        startCamera()
        scheduleForcedLayout()
      }
    }
  }

  override fun onDetachedFromWindow() {
    stopCamera("A câmera foi encerrada.")
    super.onDetachedFromWindow()
  }

  fun startCameraIfNeeded() {
    if (cleanedUp) return
    post { startCamera() }
  }

  fun getStatus(): Map<String, Any> {
    val owner = appContext.currentActivity as? LifecycleOwner
    return mapOf(
      "ready" to cameraReady,
      "started" to cameraStarted,
      "attached" to isAttachedToWindow,
      "state" to lastCameraState,
      "frames" to analyzedFrames,
      "error" to (lastErrorMessage ?: ""),
      "preview" to "${previewView.width}x${previewView.height}",
      "stream" to previewStreamState,
      "activity" to (owner?.lifecycle?.currentState?.name ?: "NONE"),
      "history" to stateHistory.joinToString(">")
    )
  }

  private fun recordState(state: String) {
    lastCameraState = state
    stateHistory.add(state)
    while (stateHistory.size > 12) {
      stateHistory.removeAt(0)
    }
  }

  fun setActive(value: Boolean) {
    active = value
  }

  fun setTorchEnabled(enabled: Boolean) {
    if (torchEnabled == enabled) return
    torchEnabled = enabled
    applyTorch()
  }

  fun requestCapture(promise: Promise) {
    if (cleanedUp) {
      promise.reject("E_DESTROYED", "Scanner indisponível.", null)
      return
    }
    if (capturePromise != null) {
      promise.reject("E_BUSY", "Já existe uma leitura em andamento.", null)
      return
    }
    if (!cameraStarted && !binding) {
      startCamera()
    }
    if (!cameraReady) {
      promise.reject(
        "E_NOT_READY",
        "A câmera ainda está iniciando. Aguarde um instante e tente novamente.",
        null
      )
      return
    }

    capturePromise = promise
    val timeout = Runnable {
      if (capturePromise === promise) {
        capturePromise = null
        promise.reject("E_TIMEOUT", "Tempo esgotado ao ler a carta. Tente novamente.", null)
      }
    }
    captureTimeout = timeout
    postDelayed(timeout, CAPTURE_TIMEOUT_MS)
  }

  fun cleanup() {
    if (cleanedUp) return
    cleanedUp = true
    stopCamera("Scanner encerrado.")
    try {
      recognizer.close()
    } catch (_: Exception) {
    }
  }

  private fun startCamera() {
    if (cleanedUp || cameraStarted || binding || !isAttachedToWindow) return

    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) !=
      PackageManager.PERMISSION_GRANTED
    ) {
      reportError("Permissão de câmera não concedida.")
      return
    }

    val owner = appContext.currentActivity as? LifecycleOwner
    if (owner == null) {
      reportError("Não foi possível acessar a tela para iniciar a câmera.")
      return
    }

    stateHistory.clear()
    recordState("REQUESTING")
    val generation = ++startGeneration
    binding = true
    try {
      val future = ProcessCameraProvider.getInstance(context)
      future.addListener(
        {
          if (generation != startGeneration) {
            return@addListener
          }
          binding = false
          if (cleanedUp || !isAttachedToWindow) {
            return@addListener
          }
          try {
            Log.i(TAG, "Camera provider ready, binding use cases")
            bindCamera(future.get(), owner)
          } catch (e: Exception) {
            Log.e(TAG, "Failed to obtain camera provider", e)
            reportError("Não foi possível iniciar a câmera: ${e.message ?: e.javaClass.simpleName}")
          }
        },
        mainExecutor
      )
    } catch (e: Exception) {
      if (generation == startGeneration) {
        binding = false
      }
      Log.e(TAG, "Failed to request camera provider", e)
      reportError("Não foi possível iniciar a câmera: ${e.message ?: e.javaClass.simpleName}")
    }
  }

  private fun bindCamera(provider: ProcessCameraProvider, owner: LifecycleOwner) {
    try {
      val preview = Preview.Builder().build().also {
        it.surfaceProvider = previewView.surfaceProvider
      }

      val analysisSelector = ResolutionSelector.Builder()
        .setResolutionStrategy(
          ResolutionStrategy(
            // The collector number is tiny; at 720p its glyphs are ~12px tall, below ML Kit's
            // ~16px minimum, so auto-scan never read the number. 1080p keeps it legible.
            Size(1920, 1080),
            ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
          )
        )
        .build()

      val analysis = ImageAnalysis.Builder()
        .setResolutionSelector(analysisSelector)
        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
        .build()
      analysis.setAnalyzer(mainExecutor, ::analyzeFrame)

      provider.unbindAll()
      val boundCamera = provider.bindToLifecycle(
        owner,
        CameraSelector.DEFAULT_BACK_CAMERA,
        preview,
        analysis
      )

      cameraProvider = provider
      lifecycleOwner = owner
      camera = boundCamera
      imageAnalysis = analysis
      cameraStarted = true
      cameraReady = false
      readyNotified = false
      analyzedFrames = 0
      lastErrorMessage = null
      previewStreamState = previewView.previewStreamState.value?.name ?: "IDLE"
      recordState("BOUND")
      scheduleWatchdog()

      val observer = Observer<CameraState> { state ->
        recordState(state.type.name)
        when (state.type) {
          CameraState.Type.OPEN -> {
            markCameraReady()
          }
          CameraState.Type.CLOSED -> {
            if (cameraStarted && state.error != null) {
              cameraReady = false
              reportError("A câmera foi fechada inesperadamente (código ${state.error?.code ?: 0}). Saia e volte para a aba Scan.")
            }
          }
          else -> {}
        }
      }
      cameraStateObserver = observer
      boundCamera.cameraInfo.cameraState.observe(owner, observer)

      val streamObserver = Observer<PreviewView.StreamState> { state ->
        previewStreamState = state.name
        if (state == PreviewView.StreamState.STREAMING) {
          // Reapplying scaleType forces PreviewView to recompute the preview transform once
          // the stream is live (avoids an unscaled/cropped preview on some devices).
          previewView.scaleType = previewView.scaleType
          scheduleForcedLayout()
          markCameraReady()
        }
      }
      streamStateObserver = streamObserver
      previewView.previewStreamState.observe(owner, streamObserver)

      // PreviewView creates its inner TextureView/SurfaceView asynchronously once CameraX
      // requests the preview surface. These explicit passes (plus requestLayout override)
      // guarantee the child gets measured/laid out even if React Native drops the layout
      // request during the mount transition.
      previewView.requestLayout()
      post {
        previewView.requestLayout()
        scheduleForcedLayout()
      }
      postDelayed({ scheduleForcedLayout() }, 300L)
    } catch (e: Exception) {
      Log.e(TAG, "Failed to bind camera use cases", e)
      cameraStarted = false
      cameraReady = false
      recordState("BIND_FAILED")
      reportError("Não foi possível iniciar a câmera: ${e.message ?: e.javaClass.simpleName}")
    }
  }

  private fun markCameraReady() {
    if (!cameraStarted || readyNotified) return
    readyNotified = true
    cameraReady = true
    cancelWatchdog()
    Log.i(
      TAG,
      "Camera ready (state=$lastCameraState, frames=$analyzedFrames, " +
        "preview=${previewView.width}x${previewView.height}, stream=$previewStreamState)"
    )
    onCameraReady(mapOf("ready" to true))
    applyTorch()
  }

  private fun scheduleWatchdog() {
    cancelWatchdog()
    val runnable = Runnable {
      if (cameraStarted && !cameraReady) {
        Log.w(
          TAG,
          "Camera watchdog fired (state=$lastCameraState, frames=$analyzedFrames, " +
            "preview=${previewView.width}x${previewView.height}, stream=$previewStreamState, " +
            "history=${stateHistory.joinToString(">")})"
        )
        reportError(
          "A câmera não abriu (estado: $lastCameraState, quadros: $analyzedFrames, " +
            "preview: ${previewView.width}x${previewView.height}, fluxo: $previewStreamState). " +
            "Feche outros apps que usam a câmera e tente novamente."
        )
      }
    }
    watchdog = runnable
    postDelayed(runnable, WATCHDOG_TIMEOUT_MS)
  }

  private fun cancelWatchdog() {
    watchdog?.let { removeCallbacks(it) }
    watchdog = null
  }

  private fun stopCamera(rejectCaptureMessage: String? = null) {
    startGeneration += 1
    cameraStarted = false
    cameraReady = false
    binding = false
    analyzing = false
    readyNotified = false
    cancelWatchdog()
    removeCallbacks(forcedLayoutRunnable)
    if (rejectCaptureMessage != null) {
      rejectCapture("E_CAMERA_STOPPED", rejectCaptureMessage)
    }
    cameraStateObserver?.let { observer ->
      try {
        camera?.cameraInfo?.cameraState?.removeObserver(observer)
      } catch (_: Exception) {
      }
    }
    cameraStateObserver = null
    streamStateObserver?.let { observer ->
      try {
        previewView.previewStreamState.removeObserver(observer)
      } catch (_: Exception) {
      }
    }
    streamStateObserver = null
    previewStreamState = "IDLE"
    try {
      imageAnalysis?.clearAnalyzer()
    } catch (_: Exception) {
    }
    imageAnalysis = null
    try {
      cameraProvider?.unbindAll()
    } catch (_: Exception) {
    }
    cameraProvider = null
    camera = null
    lifecycleOwner = null
  }

  private fun applyTorch() {
    val cam = camera ?: return
    try {
      if (cam.cameraInfo.hasFlashUnit()) {
        cam.cameraControl.enableTorch(torchEnabled)
      }
    } catch (e: Exception) {
      Log.w(TAG, "Failed to toggle torch", e)
    }
  }

  @OptIn(ExperimentalGetImage::class)
  private fun analyzeFrame(imageProxy: ImageProxy) {
    try {
      if (!cameraStarted) {
        imageProxy.close()
        return
      }
      analyzedFrames += 1
      // Any incoming frame proves the camera is streaming, even if the camera state
      // LiveData never emitted OPEN on this device.
      markCameraReady()

      if (!active && capturePromise == null) {
        imageProxy.close()
        return
      }
      if (analyzing) {
        imageProxy.close()
        return
      }
      val now = SystemClock.elapsedRealtime()
      if (now - lastAnalysisStartedAt < MIN_ANALYSIS_INTERVAL_MS) {
        imageProxy.close()
        return
      }
      val mediaImage = imageProxy.image
      if (mediaImage == null) {
        imageProxy.close()
        return
      }

      analyzing = true
      lastAnalysisStartedAt = now

      val rotationDegrees = imageProxy.imageInfo.rotationDegrees
      val isRotated = rotationDegrees == 90 || rotationDegrees == 270
      val effectiveWidth = if (isRotated) imageProxy.height else imageProxy.width
      val effectiveHeight = if (isRotated) imageProxy.width else imageProxy.height

      val inputImage = InputImage.fromMediaImage(mediaImage, rotationDegrees)

      recognizer.process(inputImage)
        .addOnSuccessListener(mainExecutor) { result ->
          if (!cleanedUp) {
            handleRecognitionResult(result, effectiveWidth, effectiveHeight)
          }
        }
        .addOnFailureListener(mainExecutor) { error ->
          Log.w(TAG, "OCR failed: ${error.message}")
          rejectCapture("E_OCR_FAILED", "Falha ao ler a imagem. Tente novamente.")
        }
        .addOnCompleteListener(mainExecutor) {
          analyzing = false
          try {
            imageProxy.close()
          } catch (_: Exception) {
          }
        }
    } catch (e: Exception) {
      Log.e(TAG, "Frame analysis failed", e)
      analyzing = false
      try {
        imageProxy.close()
      } catch (_: Exception) {
      }
      rejectCapture("E_OCR_FAILED", "Falha ao ler a imagem. Tente novamente.")
    }
  }

  private fun handleRecognitionResult(result: Text, width: Int, height: Int) {
    if (cleanedUp || !cameraStarted) {
      rejectCapture("E_CAMERA_STOPPED", "A câmera foi encerrada.")
      return
    }
    val safeWidth = if (width > 0) width.toDouble() else 1.0
    val safeHeight = if (height > 0) height.toDouble() else 1.0
    val lines = ArrayList<Map<String, Any>>()

    for (block in result.textBlocks) {
      for (line in block.lines) {
        val text = line.text.trim()
        if (text.isEmpty()) continue
        val box = line.boundingBox ?: unionBox(line)
        if (box == null) {
          lines.add(mapOf("text" to text))
          continue
        }
        lines.add(
          mapOf(
            "text" to text,
            "x" to clamp01(box.left / safeWidth),
            "y" to clamp01(box.top / safeHeight),
            "width" to clamp01(box.width() / safeWidth),
            "height" to clamp01(box.height() / safeHeight)
          )
        )
      }
    }

    val payload = mapOf<String, Any>(
      "lines" to lines,
      "width" to width,
      "height" to height,
      "timestamp" to System.currentTimeMillis()
    )

    if (active) {
      onScanResult(payload)
    }
    resolveCapture(payload)
  }

  private fun unionBox(line: Text.Line): Rect? {
    var union: Rect? = null
    for (element in line.elements) {
      val box = element.boundingBox ?: continue
      if (union == null) {
        union = Rect(box)
      } else {
        union.union(box)
      }
    }
    return union
  }

  private fun clamp01(value: Double): Double {
    return when {
      value.isNaN() -> 0.0
      value < 0.0 -> 0.0
      value > 1.0 -> 1.0
      else -> value
    }
  }

  private fun resolveCapture(payload: Map<String, Any>) {
    val promise = capturePromise ?: return
    capturePromise = null
    clearCaptureTimeout()
    promise.resolve(payload)
  }

  private fun rejectCapture(code: String, message: String) {
    val promise = capturePromise ?: return
    capturePromise = null
    clearCaptureTimeout()
    promise.reject(code, message, null)
  }

  private fun clearCaptureTimeout() {
    captureTimeout?.let { removeCallbacks(it) }
    captureTimeout = null
  }

  private fun emitError(message: String) {
    try {
      onCameraError(mapOf("message" to message))
    } catch (_: Exception) {
    }
  }

  private fun reportError(message: String) {
    lastErrorMessage = message
    Log.e(TAG, message)
    emitError(message)
  }

  companion object {
    private const val TAG = "CardScanner"
    private const val MIN_ANALYSIS_INTERVAL_MS = 120L
    private const val CAPTURE_TIMEOUT_MS = 8000L
    private const val WATCHDOG_TIMEOUT_MS = 12000L
  }
}
