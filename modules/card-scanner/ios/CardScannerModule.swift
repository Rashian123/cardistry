import ExpoModulesCore

/// iOS side of the local `card-scanner` Expo module.
/// The Android implementation lives in `modules/card-scanner/android`.
public final class CardScannerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CardScanner")

    View(CardScannerView.self) {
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
      Prop("active") { (view: CardScannerView, active: Bool?) in
        view.setActive(active ?? false)
      }

      Prop("torch") { (view: CardScannerView, enabled: Bool?) in
        view.setTorch(enabled ?? false)
      }

      // Card-shaped guide props are accepted for parity with Android; the iOS build does
      // not draw an overlay yet.
      Prop("cardOverlay") { (view: CardScannerView, enabled: Bool?) in
        view.setCardOverlayEnabled(enabled ?? false)
      }

      Prop("cardOverlayBusy") { (view: CardScannerView, busy: Bool?) in
        view.setCardOverlayBusy(busy ?? false)
      }

      Prop("videoUri") { (view: CardScannerView, uri: String?) in
        view.setVideoUri(uri)
      }

      Prop("videoPaused") { (view: CardScannerView, paused: Bool?) in
        view.setVideoPaused(paused ?? false)
      }

      OnViewDidUpdateProps { (view: CardScannerView) in
        view.startCameraIfNeeded()
      }

      // One-shot OCR on the next available camera frame (manual capture button).
      AsyncFunction("capture") { (view: CardScannerView, promise: Promise) in
        view.requestCapture(promise: promise)
      }

      // Diagnostic/status snapshot so JS can recover even if an event is missed.
      AsyncFunction("getStatus") { (view: CardScannerView) -> [String: Any] in
        return view.getStatus()
      }

      // Ask the view to bind the camera if it has not started yet.
      AsyncFunction("start") { (view: CardScannerView) in
        view.startCameraIfNeeded()
      }

      // Interface parity with Android; debug video mode is not available on iOS yet.
      AsyncFunction("restartVideo") { (view: CardScannerView) in
        view.restartVideo()
      }
    }
  }
}
