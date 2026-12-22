package expo.modules.cardscanner

import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class CardScannerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("CardScanner")

    View(CardScannerView::class) {
      Events("onScanResult", "onCameraReady", "onCameraError")

      // Whether continuous OCR analysis should run. The camera preview stays live either way.
      Prop("active") { view: CardScannerView, active: Boolean? ->
        view.setActive(active ?: false)
      }

      Prop("torch") { view: CardScannerView, enabled: Boolean? ->
        view.setTorchEnabled(enabled ?: false)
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
    }
  }
}
