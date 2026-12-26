package expo.modules.cardscanner

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.util.Size
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import kotlin.math.roundToInt
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.FocusMeteringAction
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
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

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
  private val onVideoProgress by EventDispatcher<Map<String, Any>>()
  private val onVideoEnded by EventDispatcher<Map<String, Any>>()
  private val onVideoError by EventDispatcher<Map<String, Any>>()
  private val onVisualMatch by EventDispatcher<Map<String, Any>>()

  private val mainExecutor: Executor = ContextCompat.getMainExecutor(context)
  // Single background thread for bitmap conversion/rotation/upscaling and OCR callbacks so the
  // UI thread stays free for the live camera preview.
  private val analysisExecutor = Executors.newSingleThreadExecutor()
  // Dedicated thread for video frame decoding (MediaMetadataRetriever is not thread-safe).
  private val videoDecodeExecutor = Executors.newSingleThreadExecutor()
  // Dedicated thread for the on-device visual card matcher (TFLite inferencing).
  private val visualExecutor = Executors.newSingleThreadExecutor()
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

  // Debug-video surface: plays the selected video smoothly in real time (MediaPlayer ->
  // TextureView), like the live camera preview. OCR samples frames separately through
  // MediaMetadataRetriever at the same cadence as the camera ImageAnalysis path.
  private val videoContainer = FrameLayout(context).apply {
    layoutParams = ViewGroup.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    )
    setBackgroundColor(Color.BLACK)
    clipChildren = true
    visibility = View.GONE
  }
  private val videoTexture = TextureView(context).apply {
    layoutParams = FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT,
      Gravity.CENTER
    )
    surfaceTextureListener = object : TextureView.SurfaceTextureListener {
      override fun onSurfaceTextureAvailable(surfaceTexture: SurfaceTexture, width: Int, height: Int) {
        if (cleanedUp || videoUri == null) return
        videoSurface?.release()
        videoSurface = Surface(surfaceTexture)
        maybeStartMediaPlayer()
      }

      override fun onSurfaceTextureSizeChanged(surfaceTexture: SurfaceTexture, width: Int, height: Int) {}

      override fun onSurfaceTextureDestroyed(surfaceTexture: SurfaceTexture): Boolean {
        releaseMediaPlayer()
        videoSurface?.release()
        videoSurface = null
        return true
      }

      override fun onSurfaceTextureUpdated(surfaceTexture: SurfaceTexture) {}
    }
  }

  private val cardOverlay = CardOverlayView(context).apply { visibility = View.GONE }

  private var active = false
  private var torchEnabled = false
  private var capturePromise: Promise? = null
  private var captureTimeout: Runnable? = null

  private var cameraProvider: ProcessCameraProvider? = null
  private var camera: Camera? = null
  private var imageAnalysis: ImageAnalysis? = null
  private var lifecycleOwner: LifecycleOwner? = null
  private var cameraStateObserver: Observer<CameraState>? = null

  // Debug video playback state (video fed through the same OCR pipeline as the camera).
  private var videoUri: String? = null
  private var videoPaused = false
  private var videoSessionActive = false
  private var videoRetriever: MediaMetadataRetriever? = null
  private var mediaPlayer: MediaPlayer? = null
  private var videoSurface: Surface? = null
  private var videoPrepared = false
  private var videoMetadataReady = false
  private var videoGeneration = 0
  private var videoDecodeBusy = false
  private var videoEnded = false
  private var videoDurationMs = 0L
  private var videoPositionMs = 0L
  private var videoRotation = 0
  private var videoRawWidth = 0
  private var videoRawHeight = 0

  @Volatile
  private var analyzing = false

  // Visual matcher state (initialized lazily on visualExecutor so the UI thread never blocks
  // loading the ~29 MB of TFLite models).
  @Volatile
  private var visualReady = false
  private val visualBusy = AtomicBoolean(false)
  private var visualMatcher: VisualCardMatcher? = null
  private var visualFrames = 0
  private var lastAnalysisStartedAt = 0L
  private var lastVisualFrameStartedAt = 0L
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
  private val focusRunnable = object : Runnable {
    override fun run() {
      if (!cameraStarted || cleanedUp) return
      try {
        val cam = camera
        val vw = previewView.width
        val vh = previewView.height
        if (cam != null && active && vw > 0 && vh > 0) {
          val point = previewView.meteringPointFactory.createPoint(vw * 0.5f, vh * 0.42f)
          val action = FocusMeteringAction.Builder(
            point,
            FocusMeteringAction.FLAG_AF or FocusMeteringAction.FLAG_AE
          ).setAutoCancelDuration(2, TimeUnit.SECONDS).build()
          cam.cameraControl.startFocusAndMetering(action)
        }
      } catch (_: Exception) {
      }
      postDelayed(this, FOCUS_INTERVAL_MS)
    }
  }

  init {
    setBackgroundColor(Color.BLACK)
    addView(
      previewView,
      ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    )
    videoContainer.addView(videoTexture)
    addView(
      videoContainer,
      ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    )
    addView(
      cardOverlay,
      ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    )
    visualExecutor.execute {
      if (cleanedUp) return@execute
      try {
        val started = SystemClock.elapsedRealtime()
        visualMatcher = VisualCardMatcher(context)
        visualReady = true
        Log.i(TAG, "Visual matcher ready in ${SystemClock.elapsedRealtime() - started}ms")
      } catch (e: Exception) {
        Log.e(TAG, "Could not load visual matcher models: ${e.message}", e)
      }
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    measureChild(previewView, widthMeasureSpec, heightMeasureSpec)
    measureChild(videoContainer, widthMeasureSpec, heightMeasureSpec)
    measureChild(cardOverlay, widthMeasureSpec, heightMeasureSpec)
    val child = if (videoContainer.visibility == View.VISIBLE) videoContainer else previewView
    setMeasuredDimension(
      ViewGroup.resolveSize(child.measuredWidth, widthMeasureSpec),
      ViewGroup.resolveSize(child.measuredHeight, heightMeasureSpec)
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    previewView.layout(0, 0, right - left, bottom - top)
    videoContainer.layout(0, 0, right - left, bottom - top)
    cardOverlay.layout(0, 0, right - left, bottom - top)
    updateVideoTextureLayout()
  }

  /**
   * Sizes/rotates the TextureView so the video fills the container with center-crop, matching
   * the camera PreviewView FILL_CENTER framing. The TextureView is laid out at the raw video
   * aspect ratio (so it is never stretched) and then rotated by the container rotation.
   */
  private fun updateVideoTextureLayout() {
    val vw = videoContainer.width
    val vh = videoContainer.height
    if (vw <= 0 || vh <= 0) return
    var bw = videoRawWidth
    var bh = videoRawHeight
    if (bw <= 0 || bh <= 0) {
      bw = vw
      bh = vh
    }
    val rotated = videoRotation == 90 || videoRotation == 270
    val displayW = if (rotated) bh else bw
    val displayH = if (rotated) bw else bh
    val scale = maxOf(vw.toFloat() / displayW, vh.toFloat() / displayH)
    val lp = (videoTexture.layoutParams as? FrameLayout.LayoutParams)
      ?: FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
        Gravity.CENTER
      )
    val targetW = (bw * scale).roundToInt().coerceAtLeast(1)
    val targetH = (bh * scale).roundToInt().coerceAtLeast(1)
    if (lp.width != targetW || lp.height != targetH) {
      lp.width = targetW
      lp.height = targetH
      lp.gravity = Gravity.CENTER
      videoTexture.layoutParams = lp
    }
    videoTexture.rotation = videoRotation.toFloat()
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
        if (videoUri != null) startVideo() else startCamera()
        scheduleForcedLayout()
      }
    }
  }

  override fun onDetachedFromWindow() {
    stopCamera("A câmera foi encerrada.")
    stopVideo()
    super.onDetachedFromWindow()
  }

  fun startCameraIfNeeded() {
    if (cleanedUp) return
    post {
      if (videoUri == null) startCamera()
    }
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
      "history" to stateHistory.joinToString(">"),
      "video" to (videoUri != null),
      "videoReady" to (videoUri != null && videoSessionActive && videoPrepared && videoRetriever != null)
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

  fun setCardOverlayEnabled(enabled: Boolean) {
    cardOverlay.visibility = if (enabled) View.VISIBLE else View.GONE
    scheduleForcedLayout()
  }

  fun setCardOverlayBusy(busy: Boolean) {
    cardOverlay.setBusy(busy)
  }

  fun setTorchEnabled(enabled: Boolean) {
    if (torchEnabled == enabled) return
    torchEnabled = enabled
    applyTorch()
  }

  /**
   * Switches the view between the camera (null/empty) and a debug video source. Video frames
   * are decoded at real-time speed and passed through the exact same OCR pipeline, so the JS
   * scan logic (parser, tracker, TCGdex, MYP) runs as if the camera were seeing the video.
   */
  fun setVideoUri(value: String?) {
    val next = value?.trim().orEmpty().ifEmpty { null }
    if (next == videoUri) return
    val hadVideo = videoUri != null
    videoUri = next
    cardOverlay.clearCard()
    if (next != null) {
      if (hadVideo) stopVideo() else stopCamera("A câmera foi encerrada.")
      previewView.visibility = View.GONE
      videoContainer.visibility = View.VISIBLE
      if (isAttachedToWindow) startVideo()
    } else {
      stopVideo()
      videoContainer.visibility = View.GONE
      previewView.visibility = View.VISIBLE
      if (isAttachedToWindow) startCamera()
    }
  }

  fun setVideoPaused(paused: Boolean) {
    if (videoPaused == paused) return
    if (paused) {
      videoPositionMs = currentVideoPositionMs()
      videoPaused = true
      removeCallbacks(videoTickRunnable)
      val player = mediaPlayer
      if (player != null && videoPrepared) {
        try {
          if (player.isPlaying) player.pause()
        } catch (_: Exception) {
        }
      }
    } else {
      if (videoEnded) {
        restartVideo()
        return
      }
      videoPaused = false
      val player = mediaPlayer
      if (player != null && videoPrepared) {
        try {
          if (!player.isPlaying) player.start()
        } catch (_: Exception) {
        }
      }
      scheduleVideoTick()
    }
  }

  fun restartVideo() {
    if (videoUri == null) return
    removeCallbacks(videoTickRunnable)
    videoPaused = false
    videoEnded = false
    videoPositionMs = 0L
    val player = mediaPlayer
    if (player != null && videoPrepared) {
      try {
        player.seekTo(0)
        player.start()
      } catch (e: Exception) {
        Log.w(TAG, "Could not restart video playback: ${e.message}")
      }
    }
    scheduleVideoTick()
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
    if (videoUri != null) {
      if (!videoSessionActive || !videoPrepared || videoRetriever == null) {
        promise.reject(
          "E_NOT_READY",
          "O vídeo ainda está abrindo. Aguarde um instante e tente novamente.",
          null
        )
        return
      }
      if (videoPaused || videoEnded) {
        promise.reject("E_VIDEO_IDLE", "O vídeo está pausado ou terminou.", null)
        return
      }
    } else {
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
    stopVideo()
    stopCamera("Scanner encerrado.")
    try {
      recognizer.close()
    } catch (_: Exception) {
    }
    visualReady = false
    visualExecutor.execute {
      try {
        visualMatcher?.close()
      } catch (_: Exception) {
      }
      visualMatcher = null
    }
  }

  /**
   * Ref-counted wrapper around the upright frame bitmap. Both the OCR pipeline and the visual
   * matcher hold a reference; the bitmap is recycled only when both are done with it.
   */
  private class FrameHolder(val bitmap: Bitmap) {
    private val refs = AtomicInteger(2)

    fun release() {
      if (refs.decrementAndGet() <= 0) {
        try {
          if (!bitmap.isRecycled) bitmap.recycle()
        } catch (_: Exception) {
        }
      }
    }
  }

  private fun startCamera() {
    if (cleanedUp || videoUri != null || cameraStarted || binding || !isAttachedToWindow) return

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
      removeCallbacks(focusRunnable)
      postDelayed(focusRunnable, FOCUS_START_DELAY_MS)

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
    removeCallbacks(focusRunnable)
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
      val now = SystemClock.elapsedRealtime()
      val wantsOcr = !analyzing && now - lastAnalysisStartedAt >= MIN_ANALYSIS_INTERVAL_MS
      // The visual matcher runs on its own cadence: while OCR is busy with a frame it
      // still gets fresh frames (~4/s) so each card gets several votes instead of one.
      val wantsVisual =
        visualReady &&
          !visualBusy.get() &&
          now - lastVisualFrameStartedAt >= VISUAL_SAMPLE_INTERVAL_MS
      if (!wantsOcr && !wantsVisual) {
        imageProxy.close()
        return
      }
      val mediaImage = imageProxy.image
      if (mediaImage == null) {
        imageProxy.close()
        return
      }

      val rotationDegrees = imageProxy.imageInfo.rotationDegrees
      if (wantsOcr) {
        analyzing = true
        lastAnalysisStartedAt = now

        val isRotated = rotationDegrees == 90 || rotationDegrees == 270
        val effectiveWidth = if (isRotated) imageProxy.height else imageProxy.width
        val effectiveHeight = if (isRotated) imageProxy.width else imageProxy.height

        analysisExecutor.execute {
          processFrame(imageProxy, rotationDegrees, effectiveWidth, effectiveHeight)
        }
      } else {
        lastVisualFrameStartedAt = now
        analysisExecutor.execute {
          processVisualOnlyFrame(imageProxy, rotationDegrees)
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

  private fun processFrame(
    imageProxy: ImageProxy,
    rotationDegrees: Int,
    width: Int,
    height: Int
  ) {
    if (cleanedUp) {
      try {
        imageProxy.close()
      } catch (_: Exception) {
      }
      finishFrame()
      return
    }
    val rawBitmap: Bitmap = try {
      imageProxy.toBitmap()
    } catch (e: Exception) {
      Log.w(TAG, "Could not convert frame to bitmap: ${e.message}")
      analyzing = false
      try {
        imageProxy.close()
      } catch (_: Exception) {
      }
      mainExecutor.execute {
        rejectCapture("E_OCR_FAILED", "Falha ao ler a imagem. Tente novamente.")
      }
      return
    } finally {
      try {
        imageProxy.close()
      } catch (_: Exception) {
      }
    }

    val upright = try {
      if (rotationDegrees == 0) rawBitmap else rotateBitmap(rawBitmap, rotationDegrees)
    } catch (e: Exception) {
      Log.w(TAG, "Could not rotate frame: ${e.message}")
      rawBitmap.recycle()
      analyzing = false
      mainExecutor.execute {
        rejectCapture("E_OCR_FAILED", "Falha ao ler a imagem. Tente novamente.")
      }
      return
    }
    if (cleanedUp) {
      upright.recycle()
      analyzing = false
      return
    }

    runOcrOnUpright(upright, width, height)
  }

  /** Converts a camera frame only for the visual matcher (OCR is busy with another frame). */
  private fun processVisualOnlyFrame(imageProxy: ImageProxy, rotationDegrees: Int) {
    val rawBitmap: Bitmap = try {
      imageProxy.toBitmap()
    } catch (e: Exception) {
      Log.w(TAG, "Could not convert visual frame: ${e.message}")
      return
    } finally {
      try {
        imageProxy.close()
      } catch (_: Exception) {
      }
    }
    val upright = try {
      if (rotationDegrees == 0) rawBitmap else rotateBitmap(rawBitmap, rotationDegrees)
    } catch (e: Exception) {
      Log.w(TAG, "Could not rotate visual frame: ${e.message}")
      rawBitmap.recycle()
      return
    }
    runVisualOnly(upright)
  }

  /** Hands an upright bitmap only to the visual matcher (no OCR passes). */
  private fun runVisualOnly(upright: Bitmap) {
    if (cleanedUp || (!active && capturePromise == null)) {
      upright.recycle()
      return
    }
    val holder = FrameHolder(upright)
    submitVisual(holder)
    holder.release()
  }

  /**
   * Runs the primary + metadata-crop OCR on an upright bitmap. Shared by the camera path and
   * the debug-video path so both produce identical onScanResult payloads and OCR passes.
   */
  private fun runOcrOnUpright(
    upright: Bitmap,
    width: Int,
    height: Int
  ) {
    if (cleanedUp) {
      upright.recycle()
      finishFrame()
      return
    }
    // Hand the same upright frame to the visual matcher in parallel (own thread). It holds
    // one reference to the bitmap; the OCR paths below release the other reference.
    val holder = FrameHolder(upright)
    submitVisual(holder)
    val inputImage = InputImage.fromBitmap(upright, 0)
    recognizer.process(inputImage)
      .addOnSuccessListener(analysisExecutor) { result ->
        if (cleanedUp || !sessionActive()) {
          holder.release()
          finishFrame()
          mainExecutor.execute {
            rejectCapture("E_CAMERA_STOPPED", "A leitura foi encerrada.")
          }
          return@addOnSuccessListener
        }
        // Skip the upscaled metadata crop when the primary pass already found a short slash
        // number in the metadata band. Applied to camera and debug video alike so both paths
        // run the exact same OCR passes.
        if (hasMetadataSlashNumber(result, upright.width, upright.height)) {
          deliverResult(result, null, null, width, height)
          holder.release()
          finishFrame()
        } else {
          // The tiny bottom-left metadata line (set code + collector number) is often missed
          // or misread at full-frame resolution. Run a second OCR pass on an upscaled crop of
          // that band and merge its lines (mapped back to full-frame coordinates).
          runMetadataPass(upright, holder, result, width, height)
        }
      }
      .addOnFailureListener(analysisExecutor) { error ->
        Log.w(TAG, "OCR failed: ${error.message}")
        holder.release()
        finishFrame()
        mainExecutor.execute {
          rejectCapture("E_OCR_FAILED", "Falha ao ler a imagem. Tente novamente.")
        }
      }
  }

  /**
   * Runs the on-device visual matcher on the frame when its thread is free; otherwise drops
   * this frame (like CameraX KEEP_ONLY_LATEST) and releases the visual reference immediately.
   */
  private fun submitVisual(holder: FrameHolder) {
    if (cleanedUp || !visualReady || !visualBusy.compareAndSet(false, true)) {
      holder.release()
      return
    }
    val source = holder.bitmap
    val width = source.width
    val height = source.height
    val timestamp = System.currentTimeMillis()
    try {
      visualExecutor.execute {
        var result: VisualCardMatcher.VisualResult? = null
        try {
          val matcher = visualMatcher
          if (matcher != null && !cleanedUp && !source.isRecycled) {
            val inferStartedAt = SystemClock.elapsedRealtime()
            result = matcher.detectAndMatch(source) { quad ->
              // Show the card outline as soon as the detector finds it, without waiting for the
              // embedding/matching stage.
              mainExecutor.execute {
                if (!cleanedUp && sessionActive()) cardOverlay.showCard(quad, width, height)
              }
            }
            Log.d(
              TAG,
              "Visual infer ${SystemClock.elapsedRealtime() - inferStartedAt}ms ${source.width}x${source.height} -> ${result?.matches?.firstOrNull()?.let { "${it.label}:${it.score}" } ?: "none"}"
            )
          }
        } catch (e: Exception) {
          Log.w(TAG, "Visual match failed: ${e.message}")
        } finally {
          holder.release()
          visualBusy.set(false)
        }
        if (result == null) return@execute
        visualFrames += 1
        val payload = mapOf<String, Any>(
          "matches" to result.matches.map { mapOf("label" to it.label, "score" to it.score.toDouble()) },
          "detectionScore" to result.detectionScore.toDouble(),
          "box" to result.box.map { it.toDouble() },
          "width" to width,
          "height" to height,
          "frame" to visualFrames,
          "timestamp" to timestamp
        )
        mainExecutor.execute {
          if (cleanedUp || !sessionActive()) return@execute
          try {
            onVisualMatch(payload)
          } catch (_: Exception) {
          }
        }
      }
    } catch (e: Exception) {
      Log.w(TAG, "Could not schedule visual match: ${e.message}")
      holder.release()
      visualBusy.set(false)
    }
  }

  private fun sessionActive(): Boolean = cameraStarted || (videoUri != null && videoSessionActive)

  private fun finishFrame() {
    analyzing = false
  }

  private fun rotateBitmap(source: Bitmap, rotationDegrees: Int): Bitmap {
    val matrix = Matrix()
    matrix.postRotate(rotationDegrees.toFloat())
    val rotated = Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
    if (rotated !== source) {
      source.recycle()
    }
    return rotated
  }

  /**
   * True only when the primary OCR pass already found a short collector-number line in the
   * metadata band. Long copyright lines like "9/075 Fukemanrtendo..." also contain a slash
   * but must NOT suppress the upscaled metadata pass (that was hiding the real number).
   */
  private fun hasMetadataSlashNumber(result: Text, width: Int, height: Int): Boolean {
    val safeW = if (width > 0) width.toDouble() else 1.0
    val safeH = if (height > 0) height.toDouble() else 1.0
    for (block in result.textBlocks) {
      for (line in block.lines) {
        val text = line.text.trim()
        if (!text.contains('/') || text.length > 24) continue
        if (!SLASH_NUMBER_RE.containsMatchIn(text)) continue
        val box = line.boundingBox ?: unionBox(line) ?: continue
        val cx = (box.left + box.width() / 2.0) / safeW
        val cy = (box.top + box.height() / 2.0) / safeH
        if (cx >= 0.15 && cx <= 0.78 && cy >= 0.58 && cy <= 0.88) return true
      }
    }
    return false
  }

  private data class CropMapping(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
    val fullWidth: Int,
    val fullHeight: Int,
    val scaledWidth: Int,
    val scaledHeight: Int
  )

  private fun runMetadataPass(
    upright: Bitmap,
    holder: FrameHolder,
    primary: Text,
    width: Int,
    height: Int
  ) {
    val fullW = upright.width
    val fullH = upright.height
    // Same crop band for the camera and the debug video so the video path does not get a
    // tighter, easier metadata crop than the real camera pipeline.
    val left = (fullW * METADATA_CROP_LEFT).toInt().coerceIn(0, fullW - 1)
    val right = (fullW * METADATA_CROP_RIGHT).toInt().coerceIn(left + 1, fullW)
    val top = (fullH * METADATA_CROP_TOP).toInt().coerceIn(0, fullH - 1)
    val bottom = (fullH * METADATA_CROP_BOTTOM).toInt().coerceIn(top + 1, fullH)
    val cropW = right - left
    val cropH = bottom - top
    val scale = (1600f / cropW).coerceIn(1.5f, 4.5f)
    val targetW = (cropW * scale).toInt().coerceAtLeast(cropW)
    val targetH = (cropH * scale).toInt().coerceAtLeast(cropH)

    val crop: Bitmap? = try {
      val region = Bitmap.createBitmap(upright, left, top, cropW, cropH)
      val scaled = Bitmap.createScaledBitmap(region, targetW, targetH, true)
      if (scaled !== region) region.recycle()
      scaled
    } catch (e: Exception) {
      Log.w(TAG, "Could not crop metadata region: ${e.message}")
      null
    }

    if (crop == null) {
      deliverResult(primary, null, null, width, height)
      holder.release()
      finishFrame()
      return
    }

    val mapping = CropMapping(left, top, right, bottom, fullW, fullH, targetW, targetH)
    val cropImage = InputImage.fromBitmap(crop, 0)
    recognizer.process(cropImage)
      .addOnSuccessListener(analysisExecutor) { metaResult ->
        if (DEBUG_OCR_LOG) {
          val texts = ArrayList<String>()
          for (block in metaResult.textBlocks) for (line in block.lines) texts.add(line.text)
          Log.i(TAG, "OCR metadata pass (${texts.size} lines): ${texts.joinToString(" | ")}")
        }
        if (cleanedUp || !sessionActive()) {
          crop.recycle()
          holder.release()
          finishFrame()
          mainExecutor.execute {
            rejectCapture("E_CAMERA_STOPPED", "A leitura foi encerrada.")
          }
          return@addOnSuccessListener
        }
        deliverResult(primary, metaResult, mapping, width, height)
        crop.recycle()
        holder.release()
        finishFrame()
      }
      .addOnFailureListener(analysisExecutor) { error ->
        Log.w(TAG, "Metadata OCR failed: ${error.message}")
        deliverResult(primary, null, null, width, height)
        crop.recycle()
        holder.release()
        finishFrame()
      }
  }

  private fun appendLines(
    target: ArrayList<Map<String, Any>>,
    result: Text,
    normW: Double,
    normH: Double,
    mapping: CropMapping?,
    source: String
  ) {
    for (block in result.textBlocks) {
      for (line in block.lines) {
        val text = line.text.trim()
        if (text.isEmpty()) continue
        val box = line.boundingBox ?: unionBox(line)
        if (box == null) {
          target.add(mapOf("text" to text, "source" to source))
          continue
        }
        var x = box.left / normW
        var y = box.top / normH
        var w = box.width() / normW
        var h = box.height() / normH
        if (mapping != null) {
          val fx0 = mapping.left.toDouble() / mapping.fullWidth
          val fy0 = mapping.top.toDouble() / mapping.fullHeight
          val fw = (mapping.right - mapping.left).toDouble() / mapping.fullWidth
          val fh = (mapping.bottom - mapping.top).toDouble() / mapping.fullHeight
          x = fx0 + x * fw
          y = fy0 + y * fh
          w *= fw
          h *= fh
        }
        target.add(
          mapOf(
            "text" to text,
            "x" to clamp01(x),
            "y" to clamp01(y),
            "width" to clamp01(w),
            "height" to clamp01(h),
            "source" to source
          )
        )
      }
    }
  }

  private fun deliverResult(
    primary: Text,
    metadata: Text?,
    mapping: CropMapping?,
    width: Int,
    height: Int
  ) {
    val safeWidth = if (width > 0) width.toDouble() else 1.0
    val safeHeight = if (height > 0) height.toDouble() else 1.0
    val lines = ArrayList<Map<String, Any>>()
    appendLines(lines, primary, safeWidth, safeHeight, null, "primary")
    if (metadata != null && mapping != null) {
      // Lines recognized on the upscaled crop are normalized against the scaled crop size.
      appendLines(
        lines,
        metadata,
        mapping.scaledWidth.toDouble(),
        mapping.scaledHeight.toDouble(),
        mapping,
        "metadata"
      )
    }
    val payload = mapOf<String, Any>(
      "lines" to lines,
      "width" to width,
      "height" to height,
      "timestamp" to System.currentTimeMillis()
    )
    mainExecutor.execute {
      if (cleanedUp || !sessionActive()) {
        rejectCapture("E_CAMERA_STOPPED", "A leitura foi encerrada.")
        return@execute
      }
      if (active) {
        onScanResult(payload)
      }
      resolveCapture(payload)
    }
  }

  // ---------------------------------------------------------------------------------------
  // Debug video source: plays the video at 1x real time (smooth preview via MediaPlayer ->
  // TextureView) and samples frames for OCR the same way the camera ImageAnalysis does
  // (latest frame when OCR is free, 120 ms minimum interval, frames dropped while busy,
  // identical metadata crop/passes).
  // ---------------------------------------------------------------------------------------

  private val videoTickRunnable = Runnable { tickVideo() }

  private fun startVideo() {
    if (cleanedUp || videoUri == null || !isAttachedToWindow || videoSessionActive) return
    val source = videoUri ?: return
    videoSessionActive = true
    videoGeneration += 1
    val generation = videoGeneration
    videoPaused = false
    videoEnded = false
    videoPrepared = false
    videoMetadataReady = false
    videoDurationMs = 0L
    videoPositionMs = 0L
    videoDecodeBusy = false
    videoRotation = 0
    videoRawWidth = 0
    videoRawHeight = 0
    recordState("VIDEO_LOADING")
    videoDecodeExecutor.execute {
      val retriever = MediaMetadataRetriever()
      try {
        if (source.startsWith("content://") || source.startsWith("file://")) {
          retriever.setDataSource(context, Uri.parse(source))
        } else {
          retriever.setDataSource(source)
        }
        val duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
          ?.toLongOrNull() ?: 0L
        val rotationMeta = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
        val rotationRaw = rotationMeta?.toIntOrNull() ?: 0
        val retrieverRotation = ((rotationRaw % 360) + 360) % 360
        val rotation = if (retrieverRotation != 0) retrieverRotation else readRotationFromExtractor(source)
        val rawWidth = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
          ?.toIntOrNull() ?: 0
        val rawHeight = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
          ?.toIntOrNull() ?: 0
        Log.i(
          TAG,
          "Video opened: rotationMeta=$rotationMeta rotation=$rotation duration=$duration " +
            "raw=${rawWidth}x$rawHeight"
        )
        if (generation != videoGeneration || cleanedUp || videoUri == null) {
          try {
            retriever.release()
          } catch (_: Exception) {
          }
          return@execute
        }
        mainExecutor.execute {
          if (generation != videoGeneration || cleanedUp || videoUri == null) {
            videoDecodeExecutor.execute {
              try {
                retriever.release()
              } catch (_: Exception) {
              }
            }
            return@execute
          }
          videoRetriever = retriever
          videoDurationMs = duration
          videoPositionMs = 0L
          videoRotation = rotation
          videoRawWidth = rawWidth
          videoRawHeight = rawHeight
          videoMetadataReady = true
          lastErrorMessage = null
          recordState("VIDEO_METADATA_READY")
          updateVideoTextureLayout()
          maybeStartMediaPlayer()
        }
      } catch (e: Exception) {
        Log.e(TAG, "Failed to open video: ${e.message}", e)
        try {
          retriever.release()
        } catch (_: Exception) {
        }
        mainExecutor.execute {
          if (generation != videoGeneration) return@execute
          videoSessionActive = false
          recordState("VIDEO_ERROR")
          reportVideoError(
            "Não foi possível abrir o vídeo: ${e.message ?: e.javaClass.simpleName}"
          )
        }
      }
    }
  }

  private fun ensureVideoSurface(): Surface? {
    val existing = videoSurface
    if (existing != null) return existing
    val texture = videoTexture.surfaceTexture ?: return null
    val surface = Surface(texture)
    videoSurface = surface
    return surface
  }

  private fun maybeStartMediaPlayer() {
    if (cleanedUp || videoUri == null || !videoSessionActive || !videoMetadataReady) return
    if (mediaPlayer != null) return
    val source = videoUri ?: return
    val surface = ensureVideoSurface() ?: return
    val generation = videoGeneration
    try {
      val player = MediaPlayer()
      if (source.startsWith("content://") || source.startsWith("file://")) {
        player.setDataSource(context, Uri.parse(source))
      } else {
        player.setDataSource(source)
      }
      player.setSurface(surface)
      // The debug video is for OCR timing; mute it so it doesn't blare during tests.
      player.setVolume(0f, 0f)
      player.setOnVideoSizeChangedListener { _, width, height ->
        if (generation != videoGeneration) return@setOnVideoSizeChangedListener
        if (width > 0 && height > 0) {
          videoRawWidth = width
          videoRawHeight = height
          updateVideoTextureLayout()
        }
      }
      player.setOnCompletionListener {
        if (generation != videoGeneration) return@setOnCompletionListener
        finishVideoPlayback()
      }
      player.setOnErrorListener { _, what, extra ->
        Log.e(TAG, "Video playback error what=$what extra=$extra")
        if (generation != videoGeneration) return@setOnErrorListener true
        removeCallbacks(videoTickRunnable)
        videoPrepared = false
        recordState("VIDEO_ERROR")
        reportVideoError("Não foi possível reproduzir o vídeo (erro $what/$extra).")
        true
      }
      player.setOnPreparedListener { preparedPlayer ->
        if (generation != videoGeneration || cleanedUp || videoUri == null ||
          preparedPlayer !== mediaPlayer
        ) {
          try {
            preparedPlayer.release()
          } catch (_: Exception) {
          }
          return@setOnPreparedListener
        }
        videoPrepared = true
        if (preparedPlayer.duration > 0) {
          videoDurationMs = preparedPlayer.duration.toLong()
        }
        if ((videoRawWidth <= 0 || videoRawHeight <= 0) &&
          preparedPlayer.videoWidth > 0 && preparedPlayer.videoHeight > 0
        ) {
          videoRawWidth = preparedPlayer.videoWidth
          videoRawHeight = preparedPlayer.videoHeight
        }
        Log.i(
          TAG,
          "Video prepared: player=${preparedPlayer.videoWidth}x${preparedPlayer.videoHeight} " +
            "rotation=$videoRotation raw=${videoRawWidth}x$videoRawHeight duration=$videoDurationMs"
        )
        updateVideoTextureLayout()
        if (!videoPaused) {
          try {
            preparedPlayer.start()
          } catch (e: Exception) {
            Log.e(TAG, "Could not start video playback: ${e.message}")
            videoPrepared = false
            recordState("VIDEO_ERROR")
            reportVideoError("Não foi possível reproduzir o vídeo: ${e.message}")
            return@setOnPreparedListener
          }
        }
        videoPositionMs = 0L
        cameraReady = true
        readyNotified = true
        analyzedFrames = 0
        recordState("VIDEO_READY")
        onCameraReady(mapOf("ready" to true, "video" to true))
        scheduleVideoTick()
      }
      mediaPlayer = player
      player.prepareAsync()
    } catch (e: Exception) {
      Log.e(TAG, "Failed to prepare video playback: ${e.message}", e)
      releaseMediaPlayer()
      videoSessionActive = false
      recordState("VIDEO_ERROR")
      reportVideoError(
        "Não foi possível abrir o vídeo: ${e.message ?: e.javaClass.simpleName}"
      )
    }
  }

  /**
   * MediaMetadataRetriever sometimes reports rotation 0 for MP4 files whose rotation lives only
   * in the track display matrix (e.g. portrait phone recordings stored as landscape). Fall back
   * to the track format's rotation-degrees key so frames are oriented upright before OCR.
   */
  private fun readRotationFromExtractor(source: String): Int {
    val extractor = MediaExtractor()
    try {
      if (source.startsWith("content://") || source.startsWith("file://")) {
        extractor.setDataSource(context, Uri.parse(source), null)
      } else {
        extractor.setDataSource(source)
      }
      for (i in 0 until extractor.trackCount) {
        val format = extractor.getTrackFormat(i)
        val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
        if (!mime.startsWith("video/")) continue
        val key = if (format.containsKey(MediaFormat.KEY_ROTATION)) MediaFormat.KEY_ROTATION else "rotation-degrees"
        if (format.containsKey(key)) {
          val degrees = format.getInteger(key)
          return ((degrees % 360) + 360) % 360
        }
      }
    } catch (e: Exception) {
      Log.w(TAG, "Could not read video rotation from extractor: ${e.message}")
    } finally {
      try {
        extractor.release()
      } catch (_: Exception) {
      }
    }
    return 0
  }

  private fun stopVideo() {
    videoGeneration += 1
    videoSessionActive = false
    videoPaused = false
    videoPrepared = false
    videoMetadataReady = false
    videoEnded = false
    videoDurationMs = 0L
    videoPositionMs = 0L
    videoRawWidth = 0
    videoRawHeight = 0
    videoDecodeBusy = false
    removeCallbacks(videoTickRunnable)
    releaseMediaPlayer()
    videoSurface?.release()
    videoSurface = null
    val retriever = videoRetriever
    videoRetriever = null
    if (retriever != null) {
      videoDecodeExecutor.execute {
        try {
          retriever.release()
        } catch (_: Exception) {
        }
      }
    }
    rejectCapture("E_CAMERA_STOPPED", "A leitura do vídeo foi encerrada.")
  }

  private fun releaseMediaPlayer() {
    val player = mediaPlayer
    mediaPlayer = null
    videoPrepared = false
    if (player != null) {
      try {
        player.setOnCompletionListener(null)
      } catch (_: Exception) {
      }
      try {
        player.setOnErrorListener(null)
      } catch (_: Exception) {
      }
      try {
        player.setOnPreparedListener(null)
      } catch (_: Exception) {
      }
      try {
        player.setOnVideoSizeChangedListener(null)
      } catch (_: Exception) {
      }
      try {
        if (player.isPlaying) player.stop()
      } catch (_: Exception) {
      }
      try {
        player.setSurface(null)
      } catch (_: Exception) {
      }
      try {
        player.release()
      } catch (_: Exception) {
      }
    }
  }

  private fun finishVideoPlayback() {
    if (videoEnded) return
    val duration = if (videoDurationMs > 0) videoDurationMs else currentVideoPositionMs()
    videoEnded = true
    videoPositionMs = duration
    removeCallbacks(videoTickRunnable)
    emitVideoProgress(duration)
    try {
      onVideoEnded(mapOf("durationMs" to duration.toInt()))
    } catch (_: Exception) {
    }
  }

  private fun currentVideoPositionMs(): Long {
    if (videoPaused || videoEnded) return videoPositionMs
    val player = mediaPlayer
    if (player != null && videoPrepared) {
      try {
        return player.currentPosition.toLong().coerceAtLeast(0L)
      } catch (_: Exception) {
      }
    }
    return videoPositionMs
  }

  private fun scheduleVideoTick() {
    if (cleanedUp || videoUri == null || videoPaused || videoEnded) return
    removeCallbacks(videoTickRunnable)
    postDelayed(videoTickRunnable, VIDEO_TICK_MS)
  }

  private fun tickVideo() {
    if (cleanedUp || videoUri == null || videoPaused || videoEnded) return
    val duration = videoDurationMs
    val pos = currentVideoPositionMs()
    if (duration > 0 && pos >= duration) {
      finishVideoPlayback()
      return
    }
    emitVideoProgress(pos)
    scheduleVideoTick()
    val retriever = videoRetriever ?: return
    if (!videoPrepared) return
    // Sample the current frame for OCR only when the pipeline is free, like CameraX
    // STRATEGY_KEEP_ONLY_LATEST + ImageAnalysis: no backpressure on the smooth video preview,
    // frames dropped while OCR is busy or inactive, 120 ms minimum between OCR starts.
    val wantsFrame = active || capturePromise != null
    if (!wantsFrame || videoDecodeBusy) return
    val now = SystemClock.elapsedRealtime()
    val wantsOcr = !analyzing && now - lastAnalysisStartedAt >= MIN_ANALYSIS_INTERVAL_MS
    // Decode extra frames for the visual matcher while OCR is busy so each card in the
    // video gets several visual votes instead of a single one.
    val wantsVisual =
      visualReady &&
        !visualBusy.get() &&
        now - lastVisualFrameStartedAt >= VISUAL_SAMPLE_INTERVAL_MS
    if (!wantsOcr && !wantsVisual) return
    val forOcr = wantsOcr
    if (forOcr) lastAnalysisStartedAt = now else lastVisualFrameStartedAt = now
    videoDecodeBusy = true
    val generation = videoGeneration
    videoDecodeExecutor.execute {
      val decodeStartedAt = SystemClock.elapsedRealtime()
      val frame: Bitmap? = try {
        decodeVideoFrame(retriever, pos, forOcr)
      } catch (e: Exception) {
        Log.w(TAG, "Video frame decode failed at ${pos}ms: ${e.message}")
        null
      }
      if (frame != null) {
        Log.d(
          TAG,
          "Video decode ${if (forOcr) "ocr" else "visual"}: ${SystemClock.elapsedRealtime() - decodeStartedAt}ms ${frame.width}x${frame.height} at ${pos}ms"
        )
      }
      mainExecutor.execute {
        if (generation != videoGeneration || cleanedUp || videoUri == null) {
          videoDecodeBusy = false
          frame?.recycle()
          return@execute
        }
        if (frame == null) {
          videoDecodeBusy = false
          return@execute
        }
        // On some Android versions getFrameAtTime already applies the container rotation and
        // returns a portrait bitmap; rotating it again would lay the card sideways. For 90/270
        // degrees only rotate when the decoded frame is still landscape.
        val needsRotation = when (videoRotation) {
          0 -> false
          90, 270 -> frame.width > frame.height
          else -> true
        }
        val upright = try {
          if (!needsRotation) frame else rotateBitmap(frame, videoRotation)
        } catch (e: Exception) {
          Log.w(TAG, "Could not rotate video frame: ${e.message}")
          frame.recycle()
          videoDecodeBusy = false
          return@execute
        }
        videoDecodeBusy = false
        if ((!active && capturePromise == null) || videoPaused || videoEnded) {
          upright.recycle()
          return@execute
        }
        if (forOcr && !analyzing) {
          analyzedFrames += 1
          analyzing = true
          lastAnalysisStartedAt = SystemClock.elapsedRealtime()
          runOcrOnUpright(upright, upright.width, upright.height)
        } else {
          runVisualOnly(upright)
        }
      }
    }
  }

  /**
   * Decodes one full-resolution video frame. Scaled decoding did not save meaningful decode
   * time (the source H.264 stream still decodes at full resolution first), and the sharper
   * full-resolution bitmap gives better card-quad crops for the visual embedder, especially
   * on holo/angled cards.
   */
  private fun decodeVideoFrame(
    retriever: MediaMetadataRetriever,
    posMs: Long,
    forOcr: Boolean
  ): Bitmap? {
    val us = posMs * 1000L
    return retriever.getFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST)
  }

  private fun emitVideoProgress(positionMs: Long) {
    try {
      onVideoProgress(
        mapOf(
          "positionMs" to positionMs.toInt(),
          "durationMs" to videoDurationMs.toInt()
        )
      )
    } catch (_: Exception) {
    }
  }

  private fun reportVideoError(message: String) {
    lastErrorMessage = message
    Log.e(TAG, message)
    try {
      onVideoError(mapOf("message" to message))
    } catch (_: Exception) {
    }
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
    private const val VISUAL_SAMPLE_INTERVAL_MS = 80L
    private const val VISUAL_FRAME_LONG_EDGE = 960
    private const val VIDEO_TICK_MS = 120L
    private const val CAPTURE_TIMEOUT_MS = 8000L
    private const val WATCHDOG_TIMEOUT_MS = 12000L
    private const val FOCUS_INTERVAL_MS = 2500L
    private const val FOCUS_START_DELAY_MS = 1200L
    private const val METADATA_CROP_LEFT = 0.08f
    private const val METADATA_CROP_RIGHT = 0.78f
    private const val METADATA_CROP_TOP = 0.52f
    private const val METADATA_CROP_BOTTOM = 0.88f
    private val SLASH_NUMBER_RE = Regex("\\d\\s*/\\s*\\d")
    private const val DEBUG_OCR_LOG = false
  }
}
