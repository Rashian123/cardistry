package expo.modules.cardscanner

import android.app.Activity
import android.content.Intent
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class CardScannerModule : Module() {
  private var pickVideoPromise: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("CardScanner")

    View(CardScannerView::class) {
      Events(
        "onScanResult",
        "onCameraReady",
        "onCameraError",
        "onVideoProgress",
        "onVideoEnded",
        "onVideoError",
        "onVisualMatch"
      )

      // Whether continuous OCR analysis should run. The camera preview stays live either way.
      Prop("active") { view: CardScannerView, active: Boolean? ->
        view.setActive(active ?: false)
      }

      Prop("torch") { view: CardScannerView, enabled: Boolean? ->
        view.setTorchEnabled(enabled ?: false)
      }

      // Card-shaped guide that follows the corners of the detected card.
      Prop("cardOverlay") { view: CardScannerView, enabled: Boolean? ->
        view.setCardOverlayEnabled(enabled ?: false)
      }

      Prop("cardOverlayBusy") { view: CardScannerView, busy: Boolean? ->
        view.setCardOverlayBusy(busy ?: false)
      }

      // Debug source: when set (content://, file:// or absolute path), the view plays this
      // video and feeds its frames through the same OCR pipeline instead of the camera.
      Prop("videoUri") { view: CardScannerView, uri: String? ->
        view.setVideoUri(uri)
      }

      Prop("videoPaused") { view: CardScannerView, paused: Boolean? ->
        view.setVideoPaused(paused ?: false)
      }

      OnViewDidUpdateProps { view: CardScannerView ->
        view.startCameraIfNeeded()
      }

      OnViewDestroys { view: CardScannerView ->
        view.cleanup()
      }

      // One-shot OCR on the next available frame (used by the manual capture button).
      AsyncFunction("capture") { view: CardScannerView, promise: Promise ->
        view.requestCapture(promise)
      }.runOnQueue(Queues.MAIN)

      // Diagnostic/status snapshot so JS can recover even if an event is missed.
      AsyncFunction("getStatus") { view: CardScannerView ->
        view.getStatus()
      }.runOnQueue(Queues.MAIN)

      // Ask the view to bind the camera if it hasn't started yet.
      AsyncFunction("start") { view: CardScannerView ->
        view.startCameraIfNeeded()
      }.runOnQueue(Queues.MAIN)

      // Restarts the debug video from the beginning.
      AsyncFunction("restartVideo") { view: CardScannerView ->
        view.restartVideo()
      }.runOnQueue(Queues.MAIN)
    }

    // Opens the Android document picker for a video and resolves with its content:// URI
    // (empty string when the user cancels).
    AsyncFunction("pickVideo") { promise: Promise ->
      if (pickVideoPromise != null) {
        promise.reject("E_BUSY", "Já existe uma seleção de vídeo em andamento.", null)
        return@AsyncFunction
      }
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("E_NO_ACTIVITY", "Tela indisponível para abrir o seletor de vídeos.", null)
        return@AsyncFunction
      }
      pickVideoPromise = promise
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "video/*"
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      try {
        activity.startActivityForResult(intent, PICK_VIDEO_REQUEST_CODE)
      } catch (e: Exception) {
        pickVideoPromise = null
        promise.reject("E_FAILED", e.message ?: "Não foi possível abrir o seletor de vídeos.", null)
      }
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { activity, payload ->
      if (payload.requestCode != PICK_VIDEO_REQUEST_CODE) return@OnActivityResult
      val promise = pickVideoPromise ?: return@OnActivityResult
      pickVideoPromise = null
      val data = payload.data
      val uri = data?.data
      if (payload.resultCode != Activity.RESULT_OK || uri == null) {
        promise.resolve("")
        return@OnActivityResult
      }
      try {
        activity.contentResolver.takePersistableUriPermission(
          uri,
          Intent.FLAG_GRANT_READ_URI_PERMISSION
        )
      } catch (_: Exception) {
      }
      promise.resolve(uri.toString())
    }
  }

  companion object {
    private const val PICK_VIDEO_REQUEST_CODE = 4711
  }
}
