// swift-tools-version: 6.2
import PackageDescription

// Checked-in SwiftPM manifest for the local Cardistry `card-scanner` module (iOS sources).
// Expo's SwiftPM autolinking plugin builds this manifest through a symlink to this directory
// at `<app>/ios/build/generated/autolinking/expo/direct/card-scanner`. Relative package paths
// such as `../ExpoModulesCoreHeaders` resolve against that symlink, not against this directory.
// The Android implementation is unaffected (Gradle uses `android/`).
let package = Package(
  name: "card-scanner",
  platforms: [
    .iOS("16.4")
  ],
  products: [
    .library(name: "CardScanner", targets: ["CardScanner"])
  ],
  dependencies: [
    .package(path: "../ExpoModulesCoreHeaders")
  ],
  targets: [
    .target(
      name: "CardScanner",
      dependencies: [
        .product(name: "ExpoModulesCoreHeaders", package: "ExpoModulesCoreHeaders")
      ],
      path: "ios",
      exclude: ["CardScanner.podspec"]
    )
  ],
  swiftLanguageModes: [.v5]
)
