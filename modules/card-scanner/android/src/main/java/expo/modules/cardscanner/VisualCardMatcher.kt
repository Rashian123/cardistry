package expo.modules.cardscanner

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.os.SystemClock
import android.util.Log
import org.tensorflow.lite.Interpreter
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * On-device visual card recognizer (same model pipeline used by MonPrice):
 *   1. PD_V2_EN detector: 480x480 RGB CHW, ~0.8 confidence card detection with 4 keypoints;
 *      pick the card nearest to the frame center.
 *   2. Perspective-warp the detected quad to 280x280 and run embedder_V5_EN (384-dim).
 *   3. matcher_V3_EN scores the embedding against 21,704 card labels (SET_int_NUMBER).
 *      If the top score is >= 0.75, retry rotated 180 degrees (upside-down card) and keep
 *      the better result, mirroring MonPrice's matching helper.
 *
 * All methods are intended to be called from a single background thread.
 */
class VisualCardMatcher(context: Context) {
  data class VisualMatch(val label: String, val score: Float)

  data class VisualResult(
    val matches: List<VisualMatch>,
    val detectionScore: Float,
    /** Normalized (0..1, upright frame) box of the detected card: x0, y0, x1, y1. */
    val box: FloatArray,
    /** Normalized card corners (x,y pairs) in the upright frame. */
    val quad: FloatArray
  )

  private val appContext = context.applicationContext

  // Keep model buffers alive for the lifetime of the interpreters.
  private val detectorModel: ByteBuffer = loadAsset("PD_V2_EN.tflite")
  private val embedderModel: ByteBuffer = loadAsset("embedder_V5_EN.tflite")
  private val matcherModel: ByteBuffer = loadAsset("matcher_V3_EN.tflite")

  private val labels: List<String> = loadLabels()

  private val options = Interpreter.Options().apply {
    setNumThreads(4)
  }
  @Volatile
  private var detectorOnNnapi = true
  // NNAPI can fail at interpreter creation on some devices (ANEURALNETWORKS_BAD_DATA);
  // fall back to the CPU detector instead of losing the whole visual matcher.
  private var detectorField: Interpreter = try {
    Interpreter(detectorModel, Interpreter.Options().apply { setUseNNAPI(true) })
  } catch (e: Throwable) {
    detectorOnNnapi = false
    Log.w(TAG, "NNAPI detector init failed (${e.message}); using CPU")
    Interpreter(detectorModel, options)
  }
  private val detector: Interpreter
    get() = detectorField
  private val embedder: Interpreter = Interpreter(embedderModel, options)
  private val matcher: Interpreter = Interpreter(matcherModel, options)

  private val detectorInputBuffer: ByteBuffer =
    ByteBuffer.allocateDirect(DETECTOR_SIZE * DETECTOR_SIZE * 3 * 4).order(ByteOrder.nativeOrder())
  private val detectorOutputBuffer: ByteBuffer =
    ByteBuffer.allocateDirect(DETECTOR_CHANNELS * DETECTOR_ANCHORS * 4).order(ByteOrder.nativeOrder())
  private val embedderInputBuffer: ByteBuffer =
    ByteBuffer.allocateDirect(EMBED_SIZE * EMBED_SIZE * 3 * 4).order(ByteOrder.nativeOrder())
  private val embedderOutputBuffer: ByteBuffer =
    ByteBuffer.allocateDirect(EMBEDDING_SIZE * 4).order(ByteOrder.nativeOrder())
  private val matcherInputBuffer: ByteBuffer =
    ByteBuffer.allocateDirect(EMBEDDING_SIZE * 4).order(ByteOrder.nativeOrder())
  private val matcherOutputBuffer: ByteBuffer =
    ByteBuffer.allocateDirect(labels.size * 4).order(ByteOrder.nativeOrder())

  private val detectorBitmap: Bitmap =
    Bitmap.createBitmap(DETECTOR_SIZE, DETECTOR_SIZE, Bitmap.Config.ARGB_8888)
  private val detectorCanvas = Canvas(detectorBitmap)
  private val detectorPixels = IntArray(DETECTOR_SIZE * DETECTOR_SIZE)
  private val scalePaint = Paint(Paint.FILTER_BITMAP_FLAG)

  private val warpBitmap: Bitmap = Bitmap.createBitmap(EMBED_SIZE, EMBED_SIZE, Bitmap.Config.ARGB_8888)
  private val warpCanvas = Canvas(warpBitmap)
  private val warpPaint = Paint().apply {
    isFilterBitmap = true
    isAntiAlias = true
    isDither = true
  }
  private val warpMatrix = Matrix()
  private val warpPixels = IntArray(EMBED_SIZE * EMBED_SIZE)
  private val dstUpright = floatArrayOf(
    0f, 0f,
    EMBED_SIZE.toFloat(), 0f,
    EMBED_SIZE.toFloat(), EMBED_SIZE.toFloat(),
    0f, EMBED_SIZE.toFloat()
  )
  private val dstFlipped = floatArrayOf(
    EMBED_SIZE.toFloat(), EMBED_SIZE.toFloat(),
    0f, EMBED_SIZE.toFloat(),
    0f, 0f,
    EMBED_SIZE.toFloat(), 0f
  )
  private val srcPoints = FloatArray(8)
  private val embedding = FloatArray(EMBEDDING_SIZE)
  private val flippedEmbedding = FloatArray(EMBEDDING_SIZE)

  private val topIndices = IntArray(3)
  private val topScores = FloatArray(3)

  // Detector result cache: the detector costs ~680ms/frame while warp+embed+match costs only
  // ~200ms. When the last frame matched well we reuse its card quad for up to a couple of
  // frames before running the detector again. A card replaced in the same spot keeps working
  // (the old quad still covers it); if the reused quad scores poorly we re-detect next frame.
  private var lastDetection: Detection? = null
  private var lastDetectionAt = 0L
  private var lastMatchScore = 0f
  private var reusedFrames = 0

  private var closed = false

  fun detectAndMatch(
    bitmap: Bitmap,
    onDetected: ((FloatArray) -> Unit)? = null
  ): VisualResult? {
    if (closed || bitmap.isRecycled || bitmap.width <= 0 || bitmap.height <= 0) return null
    val now = SystemClock.elapsedRealtime()
    val canReuse =
      lastDetection != null &&
        reusedFrames < MAX_REUSED_FRAMES &&
        lastMatchScore >= REUSE_MIN_SCORE &&
        now - lastDetectionAt <= REUSE_MAX_AGE_MS
    val detection: Detection
    var detectMs = 0L
    if (canReuse) {
      detection = lastDetection!!
      reusedFrames += 1
    } else {
      val t0 = SystemClock.elapsedRealtime()
      val found = detectCard(bitmap)
      detectMs = SystemClock.elapsedRealtime() - t0
      if (found == null) {
        lastDetection = null
        lastMatchScore = 0f
        reusedFrames = 0
        return null
      }
      detection = found
      lastDetection = found
      lastDetectionAt = now
      reusedFrames = 0
      onDetected?.invoke(found.keypoints.copyOf())
    }
    var embedMs = 0L
    var matchMs = 0L
    var flipUsed = false
    return try {
      var e0 = SystemClock.elapsedRealtime()
      if (!warpAndEmbed(bitmap, detection.keypoints, false, embedding)) {
        lastDetection = null
        lastMatchScore = 0f
        return null
      }
      embedMs += SystemClock.elapsedRealtime() - e0
      var m0 = SystemClock.elapsedRealtime()
      findTopMatches(embedding)
      matchMs += SystemClock.elapsedRealtime() - m0
      var bestIndices = topIndices.copyOf()
      var bestScores = topScores.copyOf()
      // Upside-down retry: only when the upright match looks plausible (MonPrice qh7.c).
      if (bestScores[0] >= 0.75f) {
        flipUsed = true
        e0 = SystemClock.elapsedRealtime()
        val flipped = warpAndEmbed(bitmap, detection.keypoints, true, flippedEmbedding)
        embedMs += SystemClock.elapsedRealtime() - e0
        if (flipped) {
          m0 = SystemClock.elapsedRealtime()
          findTopMatches(flippedEmbedding)
          matchMs += SystemClock.elapsedRealtime() - m0
          if (topScores[0] > bestScores[0]) {
            bestIndices = topIndices.copyOf()
            bestScores = topScores.copyOf()
          }
        }
      }
      val matches = ArrayList<VisualMatch>(bestIndices.size)
      for (i in bestIndices.indices) {
        val idx = bestIndices[i]
        val label = labels.getOrNull(idx) ?: labels.firstOrNull() ?: continue
        matches.add(VisualMatch(label, bestScores[i]))
      }
      lastMatchScore = bestScores[0]
      Log.d(
        TAG,
        "Visual stages detect=${detectMs}ms(reuse=$canReuse/$reusedFrames) embed=${embedMs}ms match=${matchMs}ms flip=$flipUsed scores=${bestScores.joinToString(",") { "%.3f".format(it) }} labels=${matches.joinToString(",") { "${it.label}:${it.score}" }}"
      )
      if (matches.isEmpty()) null
      else VisualResult(matches, detection.score, detection.box, detection.keypoints)
    } finally {
      // Nothing to release: work bitmaps are reused across frames.
    }
  }

  fun close() {
    if (closed) return
    closed = true
    try {
      detector.close()
    } catch (_: Exception) {
    }
    try {
      embedder.close()
    } catch (_: Exception) {
    }
    try {
      matcher.close()
    } catch (_: Exception) {
    }
    try {
      detectorBitmap.recycle()
    } catch (_: Exception) {
    }
    try {
      warpBitmap.recycle()
    } catch (_: Exception) {
    }
  }

  private data class Detection(
    val score: Float,
    val box: FloatArray,
    /** 4 keypoints, each x,y normalized to the upright frame (0..1). */
    val keypoints: FloatArray
  )

  private fun detectCard(bitmap: Bitmap): Detection? {
    val srcW = bitmap.width
    val srcH = bitmap.height
    val scale = minOf(DETECTOR_SIZE.toFloat() / srcW, DETECTOR_SIZE.toFloat() / srcH)
    val dw = (srcW * scale).toInt().coerceAtLeast(1)
    val dh = (srcH * scale).toInt().coerceAtLeast(1)
    val offX = (DETECTOR_SIZE - dw) / 2
    val offY = (DETECTOR_SIZE - dh) / 2

    detectorBitmap.eraseColor(Color.rgb(114, 114, 114))
    detectorCanvas.drawBitmap(
      bitmap,
      null,
      Rect(offX, offY, offX + dw, offY + dh),
      scalePaint
    )
    detectorBitmap.getPixels(detectorPixels, 0, DETECTOR_SIZE, 0, 0, DETECTOR_SIZE, DETECTOR_SIZE)

    val plane = DETECTOR_SIZE * DETECTOR_SIZE
    detectorInputBuffer.rewind()
    val fb = detectorInputBuffer.asFloatBuffer()
    for (i in 0 until plane) {
      val pixel = detectorPixels[i]
      fb.put(i, ((pixel shr 16) and 0xFF) / 255f)
      fb.put(plane + i, ((pixel shr 8) and 0xFF) / 255f)
      fb.put(plane * 2 + i, (pixel and 0xFF) / 255f)
    }
    detectorInputBuffer.rewind()
    detectorOutputBuffer.rewind()
    try {
      detector.run(detectorInputBuffer, detectorOutputBuffer)
    } catch (e: Exception) {
      if (!detectorOnNnapi) throw e
      // NNAPI not usable on this device/op set: rebuild the detector on the CPU.
      Log.w(TAG, "NNAPI detector failed (${e.message}); falling back to CPU")
      detectorOnNnapi = false
      detector.close()
      detectorField = Interpreter(detectorModel, options)
      detectorInputBuffer.rewind()
      detectorOutputBuffer.rewind()
      detectorField.run(detectorInputBuffer, detectorOutputBuffer)
    }
    detectorOutputBuffer.rewind()
    val out = detectorOutputBuffer.asFloatBuffer()
    val anchors = DETECTOR_ANCHORS
    val scoreBase = 4 * anchors

    // Same fit/pad math as the card-relative detector preprocessing: portrait frames are
    // letterboxed horizontally, landscape frames vertically.
    val rawRatio = srcW.toFloat() / srcH.toFloat()
    val ratio = if (rawRatio > 1f) 1f / rawRatio else rawRatio
    val pad = (1f - ratio) / 2f
    val padX = if (srcW <= srcH) pad else 0f
    val padY = if (srcW <= srcH) 0f else pad
    val rxSpan = (1f - 2f * padX).coerceAtLeast(1e-4f)
    val rySpan = (1f - 2f * padY).coerceAtLeast(1e-4f)

    fun rx(value: Float): Float = ((value - padX) / rxSpan).coerceIn(0f, 1f)
    fun ry(value: Float): Float = ((value - padY) / rySpan).coerceIn(0f, 1f)

    var best: Detection? = null
    var bestDist = Float.MAX_VALUE
    for (i in 0 until anchors) {
      val score = out.get(scoreBase + i)
      if (score < 0.8f) continue
      val cx = out.get(i)
      val cy = out.get(anchors + i)
      val halfW = out.get(anchors * 2 + i) / 2f
      val halfH = out.get(anchors * 3 + i) / 2f
      val x0 = rx(cx - halfW)
      val y0 = ry(cy - halfH)
      val x1 = rx(cx + halfW)
      val y1 = ry(cy + halfH)
      val dx = (x0 + x1) / 2f - 0.5f
      val dy = (y0 + y1) / 2f - 0.5f
      val dist = dx * dx + dy * dy
      if (dist < bestDist) {
        val kps = FloatArray(8)
        for (k in 0 until 4) {
          val base = 5 + k * 3
          kps[k * 2] = rx(out.get(base * anchors + i))
          kps[k * 2 + 1] = ry(out.get((base + 1) * anchors + i))
        }
        bestDist = dist
        best = Detection(score, floatArrayOf(x0, y0, x1, y1), kps)
      }
    }
    return best
  }

  private fun warpAndEmbed(
    source: Bitmap,
    keypoints: FloatArray,
    flip: Boolean,
    outEmbedding: FloatArray
  ): Boolean {
    val srcW = source.width.toFloat()
    val srcH = source.height.toFloat()
    for (i in 0 until 4) {
      srcPoints[i * 2] = keypoints[i * 2] * srcW
      srcPoints[i * 2 + 1] = keypoints[i * 2 + 1] * srcH
    }
    warpMatrix.reset()
    val ok = warpMatrix.setPolyToPoly(srcPoints, 0, if (flip) dstFlipped else dstUpright, 0, 4)
    if (!ok) return false
    warpBitmap.eraseColor(Color.BLACK)
    warpCanvas.drawBitmap(source, warpMatrix, warpPaint)
    warpBitmap.getPixels(warpPixels, 0, EMBED_SIZE, 0, 0, EMBED_SIZE, EMBED_SIZE)

    val plane = EMBED_SIZE * EMBED_SIZE
    embedderInputBuffer.rewind()
    val fb = embedderInputBuffer.asFloatBuffer()
    for (i in 0 until plane) {
      val pixel = warpPixels[i]
      fb.put(i, ((pixel shr 16) and 0xFF) / 255f)
      fb.put(plane + i, ((pixel shr 8) and 0xFF) / 255f)
      fb.put(plane * 2 + i, (pixel and 0xFF) / 255f)
    }
    embedderInputBuffer.rewind()
    embedderOutputBuffer.rewind()
    embedder.run(embedderInputBuffer, embedderOutputBuffer)
    embedderOutputBuffer.rewind()
    val embOut = embedderOutputBuffer.asFloatBuffer()
    for (i in 0 until EMBEDDING_SIZE) {
      outEmbedding[i] = embOut.get(i)
    }
    return true
  }

  private fun findTopMatches(currentEmbedding: FloatArray) {
    matcherInputBuffer.rewind()
    val inFb = matcherInputBuffer.asFloatBuffer()
    for (i in 0 until EMBEDDING_SIZE) {
      inFb.put(i, currentEmbedding[i])
    }
    matcherInputBuffer.rewind()
    matcherOutputBuffer.rewind()
    matcher.run(matcherInputBuffer, matcherOutputBuffer)
    matcherOutputBuffer.rewind()
    val scores = matcherOutputBuffer.asFloatBuffer()

    topIndices[0] = 0
    topIndices[1] = 0
    topIndices[2] = 0
    topScores[0] = Float.NEGATIVE_INFINITY
    topScores[1] = Float.NEGATIVE_INFINITY
    topScores[2] = Float.NEGATIVE_INFINITY
    val count = minOf(labels.size, scores.limit())
    for (i in 0 until count) {
      val score = scores.get(i)
      if (score > topScores[2]) {
        if (score > topScores[1]) {
          topScores[2] = topScores[1]
          topIndices[2] = topIndices[1]
          if (score > topScores[0]) {
            topScores[1] = topScores[0]
            topIndices[1] = topIndices[0]
            topScores[0] = score
            topIndices[0] = i
          } else {
            topScores[1] = score
            topIndices[1] = i
          }
        } else {
          topScores[2] = score
          topIndices[2] = i
        }
      }
    }
  }

  private fun loadAsset(name: String): ByteBuffer {
    val bytes = appContext.assets.open(name).use { input ->
      val out = ByteArrayOutputStream()
      val buffer = ByteArray(64 * 1024)
      while (true) {
        val read = input.read(buffer)
        if (read <= 0) break
        out.write(buffer, 0, read)
      }
      out.toByteArray()
    }
    val buffer = ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder())
    buffer.put(bytes)
    buffer.rewind()
    return buffer
  }

  private fun loadLabels(): List<String> {
    val text = appContext.assets.open("visual_labels.txt").bufferedReader().use { it.readText() }
    val labels = ArrayList<String>()
    for (rawLine in text.lineSequence()) {
      val line = rawLine.trim()
      if (line.isEmpty()) continue
      val clipped = line.substringBefore("(fc")
      labels.add(clipped)
    }
    if (labels.isEmpty()) throw IllegalStateException("visual_labels.txt is empty")
    Log.i(TAG, "Visual matcher loaded ${labels.size} labels")
    return labels
  }

  companion object {
    private const val TAG = "CardScanner"
    private const val DETECTOR_SIZE = 480
    private const val DETECTOR_CHANNELS = 17
    private const val DETECTOR_ANCHORS = 4725
    private const val EMBED_SIZE = 280
    private const val EMBEDDING_SIZE = 384
    private const val MAX_REUSED_FRAMES = 12
    private const val REUSE_MIN_SCORE = 0.30f
    // Below one detection cycle (~700ms) so the card quad is refreshed every frame and the
    // on-screen overlay tracks the card at the detector's max rate.
    private const val REUSE_MAX_AGE_MS = 400L
  }
}
