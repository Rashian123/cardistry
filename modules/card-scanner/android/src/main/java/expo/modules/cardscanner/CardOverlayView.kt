package expo.modules.cardscanner

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.CornerPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.view.View
import android.view.animation.DecelerateInterpolator
import kotlin.math.atan2

/**
 * Card guide drawn over the preview. It shows a centered card-shaped rectangle and morphs into
 * the quad of the card found by the visual detector.
 */
class CardOverlayView(context: Context) : View(context) {
  private val density = resources.displayMetrics.density

  private val dimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Color.argb(133, 0, 0, 0)
  }
  private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 3f * density
    color = IDLE_COLOR
  }
  private val dimPath = Path().apply { fillType = Path.FillType.EVEN_ODD }
  private val cardPath = Path()

  /** Detected card corners normalized to the analyzed frame, or null to show the guide. */
  private var detected: FloatArray? = null
  private var frameWidth = 0
  private var frameHeight = 0

  private val corners = FloatArray(8)
  private var animator: ValueAnimator? = null
  private val lostRunnable = Runnable { clearCard() }

  init {
    val effect = CornerPathEffect(16f * density)
    dimPaint.pathEffect = effect
    borderPaint.pathEffect = effect
  }

  fun setBusy(busy: Boolean) {
    borderPaint.color = if (busy) BUSY_COLOR else IDLE_COLOR
    invalidate()
  }

  fun showCard(quad: FloatArray, width: Int, height: Int) {
    if (width <= 0 || height <= 0) return
    detected = sortCorners(quad)
    frameWidth = width
    frameHeight = height
    removeCallbacks(lostRunnable)
    postDelayed(lostRunnable, LOST_TIMEOUT_MS)
    animateTo(targetCorners())
  }

  fun clearCard() {
    removeCallbacks(lostRunnable)
    if (detected == null) return
    detected = null
    animateTo(targetCorners())
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    animator?.cancel()
    targetCorners().copyInto(corners)
    invalidate()
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(lostRunnable)
    animator?.cancel()
    super.onDetachedFromWindow()
  }

  override fun onDraw(canvas: Canvas) {
    if (width <= 0 || height <= 0) return
    cardPath.rewind()
    cardPath.moveTo(corners[0], corners[1])
    for (i in 1 until 4) cardPath.lineTo(corners[i * 2], corners[i * 2 + 1])
    cardPath.close()

    // The outer rectangle is oversized so CornerPathEffect only rounds it off screen.
    val margin = 32f * density
    dimPath.rewind()
    dimPath.addRect(-margin, -margin, width + margin, height + margin, Path.Direction.CW)
    dimPath.addPath(cardPath)

    canvas.drawPath(dimPath, dimPaint)
    canvas.drawPath(cardPath, borderPaint)
  }

  private fun animateTo(target: FloatArray) {
    animator?.cancel()
    val start = corners.copyOf()
    animator = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = ANIMATION_MS
      interpolator = DecelerateInterpolator()
      addUpdateListener {
        val t = it.animatedValue as Float
        for (i in corners.indices) corners[i] = start[i] + (target[i] - start[i]) * t
        invalidate()
      }
      start()
    }
  }

  private fun targetCorners(): FloatArray {
    val w = width.toFloat()
    val h = height.toFloat()
    val quad = detected
    if (quad != null) {
      // Same center-crop mapping the preview uses (FILL_CENTER).
      val scale = maxOf(w / frameWidth, h / frameHeight)
      val shownW = frameWidth * scale
      val shownH = frameHeight * scale
      return FloatArray(8) { i ->
        if (i % 2 == 0) quad[i] * shownW - (shownW - w) / 2f
        else quad[i] * shownH - (shownH - h) / 2f
      }
    }
    val guideWidth = minOf(w * 0.84f, h * 0.64f * CARD_ASPECT_RATIO)
    val guideHeight = guideWidth / CARD_ASPECT_RATIO
    val left = (w - guideWidth) / 2f
    val top = (h - guideHeight) / 2f
    val right = left + guideWidth
    val bottom = top + guideHeight
    return floatArrayOf(left, top, right, top, right, bottom, left, bottom)
  }

  /**
   * Orders the corners clockwise on screen starting at the top-left one, so the animation never
   * spins when the card is upside down or sideways.
   */
  private fun sortCorners(quad: FloatArray): FloatArray {
    val cx = (quad[0] + quad[2] + quad[4] + quad[6]) / 4f
    val cy = (quad[1] + quad[3] + quad[5] + quad[7]) / 4f
    val points = (0 until 4)
      .map { quad[it * 2] to quad[it * 2 + 1] }
      .sortedBy { atan2(it.second - cy, it.first - cx) }
    val first = points.indices.minByOrNull { points[it].first + points[it].second } ?: 0
    return FloatArray(8) { i ->
      val point = points[(first + i / 2) % 4]
      if (i % 2 == 0) point.first else point.second
    }
  }

  companion object {
    private const val CARD_ASPECT_RATIO = 63f / 88f
    private const val ANIMATION_MS = 250L
    // Longer than a full detect + match cycle, so a single missed frame doesn't reset the guide.
    private const val LOST_TIMEOUT_MS = 2200L
    private val IDLE_COLOR = Color.argb(242, 255, 255, 255)
    private val BUSY_COLOR = Color.parseColor("#4CAF50")
  }
}
