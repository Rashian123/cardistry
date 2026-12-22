// JS bridge to the local `card-scanner` native module (CameraX + bundled ML Kit OCR).
// The native module only exists in dev/preview/production builds — not in Expo Go.
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType, RefAttributes } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

export type ScanLine = {
  text: string;
  /** Normalized bounding box relative to the upright analyzed image (0..1). Present when ML Kit returned a box. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

export type ScanFrame = {
  lines: ScanLine[];
  /** Upright analyzed image dimensions in pixels. */
  width: number;
  height: number;
  /** Epoch milliseconds when the frame was recognized. */
  timestamp: number;
};

export type ScannerErrorEvent = { message: string };

export type ScannerStatus = {
  ready: boolean;
  started: boolean;
  attached: boolean;
  state: string;
  frames: number;
  error: string;
  preview?: string;
  stream?: string;
  activity?: string;
  history?: string;
};

export type CardScannerHandle = {
  /** Runs OCR on the next available camera frame and resolves with the recognized lines. */
  capture: () => Promise<ScanFrame>;
  /** Current native camera/OCR status (used by JS as a fallback to events). */
  getStatus?: () => Promise<ScannerStatus>;
  /** Requests the camera bind if it has not started yet. */
  start?: () => Promise<void>;
};

export type CardScannerProps = {
  style?: StyleProp<ViewStyle>;
  /** When true, every analyzed frame emits `onScanResult`. Preview stays live either way. */
  active?: boolean;
  torch?: boolean;
  onScanResult?: (event: { nativeEvent: ScanFrame }) => void;
  onCameraReady?: () => void;
  onCameraError?: (event: { nativeEvent: ScannerErrorEvent }) => void;
};

export type CardScannerComponent = ComponentType<CardScannerProps & RefAttributes<CardScannerHandle>>;

export function isCardScannerAvailable(): boolean {
  try {
    return requireOptionalNativeModule('CardScanner') != null;
  } catch {
    return false;
  }
}

let cachedScannerView: CardScannerComponent | null | undefined;

/** Returns the native scanner view component, or null when the native module is missing (e.g. Expo Go). */
export function getCardScannerView(): CardScannerComponent | null {
  if (cachedScannerView === undefined) {
    if (!isCardScannerAvailable()) {
      cachedScannerView = null;
    } else {
      try {
        cachedScannerView = requireNativeView('CardScanner') as CardScannerComponent;
      } catch {
        cachedScannerView = null;
      }
    }
  }
  return cachedScannerView ?? null;
}
