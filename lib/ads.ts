// Google AdMob (banner + rewarded ads) shared by Android and iOS.
//
// Real AdMob IDs are the defaults below. They can be overridden per platform with env vars:
//   EXPO_PUBLIC_ADMOB_ANDROID_BANNER_ID / EXPO_PUBLIC_ADMOB_IOS_BANNER_ID
//   EXPO_PUBLIC_ADMOB_ANDROID_SCANNER_REWARDED_ID / EXPO_PUBLIC_ADMOB_IOS_SCANNER_REWARDED_ID
//   EXPO_PUBLIC_ADMOB_ANDROID_EXPORT_REWARDED_ID / EXPO_PUBLIC_ADMOB_IOS_EXPORT_REWARDED_ID
// App IDs live in the react-native-google-mobile-ads config plugin (app.json).
//
// The native module is required inside a try/catch so builds without the Ads SDK
// (Expo Go, web, older APKs) keep working without ads instead of crashing.
import { Platform } from 'react-native';
import type * as AdsTypes from 'react-native-google-mobile-ads';

type AdsModule = typeof AdsTypes;

let moduleResolved = false;
let adsModule: AdsModule | null = null;

export function getAdsModule(): AdsModule | null {
  if (moduleResolved) return adsModule;
  moduleResolved = true;
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    adsModule = null;
    return adsModule;
  }
  try {
    adsModule = require('react-native-google-mobile-ads') as AdsModule;
  } catch {
    adsModule = null;
  }
  return adsModule;
}

export function isAdsAvailable(): boolean {
  return getAdsModule() !== null;
}

function envValue(value: string | undefined): string {
  return (value ?? '').trim();
}

/** AdMob app IDs (kept in sync with app.json / native manifests). */
export const ADMOB_APP_IDS = {
  android: 'ca-app-pub-3521243423260519~6166417978',
  ios: 'ca-app-pub-3521243423260519~4789757122',
} as const;

const BANNER_UNITS = {
  android: 'ca-app-pub-3521243423260519/9354165588',
  ios: 'ca-app-pub-3521243423260519/7144457726',
} as const;

export type RewardedPlacement = 'scanner' | 'export';

const REWARDED_UNITS: Record<RewardedPlacement, { android: string; ios: string }> = {
  scanner: {
    android: 'ca-app-pub-3521243423260519/8907085205',
    ios: 'ca-app-pub-3521243423260519/6344858868',
  },
  export: {
    android: 'ca-app-pub-3521243423260519/6045118147',
    ios: 'ca-app-pub-3521243423260519/7506373622',
  },
};

/** Banner ad unit ID (anchored adaptive banner). */
export function getBannerUnitId(): string {
  const ads = getAdsModule();
  if (!ads) return '';
  const platform = Platform.OS === 'ios' ? 'ios' : 'android';
  const custom = envValue(
    platform === 'ios'
      ? process.env.EXPO_PUBLIC_ADMOB_IOS_BANNER_ID
      : process.env.EXPO_PUBLIC_ADMOB_ANDROID_BANNER_ID
  );
  return custom || BANNER_UNITS[platform] || ads.TestIds.ADAPTIVE_BANNER;
}

/** Rewarded ad unit ID for a placement (scanner unlock or CSV export). */
export function getRewardedUnitId(placement: RewardedPlacement): string {
  const ads = getAdsModule();
  if (!ads) return '';
  const platform = Platform.OS === 'ios' ? 'ios' : 'android';
  const custom = envValue(
    placement === 'scanner'
      ? platform === 'ios'
        ? process.env.EXPO_PUBLIC_ADMOB_IOS_SCANNER_REWARDED_ID
        : process.env.EXPO_PUBLIC_ADMOB_ANDROID_SCANNER_REWARDED_ID
      : platform === 'ios'
        ? process.env.EXPO_PUBLIC_ADMOB_IOS_EXPORT_REWARDED_ID
        : process.env.EXPO_PUBLIC_ADMOB_ANDROID_EXPORT_REWARDED_ID
  );
  return custom || REWARDED_UNITS[placement][platform] || ads.TestIds.REWARDED;
}

export type RewardedAdResult = 'rewarded' | 'dismissed' | 'error' | 'unavailable';

type RewardedInstance = ReturnType<AdsModule['RewardedAd']['createForAdRequest']>;

const PRELOAD_TIMEOUT_MS = 15_000;
const SHOW_TIMEOUT_MS = 90_000;

type PreloadSlot = {
  ad: RewardedInstance | null;
  ready: boolean;
  promise: Promise<RewardedInstance | null> | null;
};

const slots: Record<RewardedPlacement, PreloadSlot> = {
  scanner: { ad: null, ready: false, promise: null },
  export: { ad: null, ready: false, promise: null },
};

let showPromise: Promise<RewardedAdResult> | null = null;

function preloadRewarded(ads: AdsModule, placement: RewardedPlacement): Promise<RewardedInstance | null> {
  const slot = slots[placement];
  if (slot.ad && slot.ready) return Promise.resolve(slot.ad);
  if (slot.promise) return slot.promise;

  const unitId = getRewardedUnitId(placement);
  if (!unitId) return Promise.resolve(null);

  let ad: RewardedInstance;
  try {
    ad = ads.RewardedAd.createForAdRequest(unitId, {
      requestNonPersonalizedAdsOnly: false,
    });
  } catch {
    return Promise.resolve(null);
  }
  slot.ad = ad;
  slot.ready = false;

  slot.promise = new Promise<RewardedInstance | null>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      slot.ready = ok;
      if (!ok) {
        try {
          ad.removeAllListeners();
          ad.destroy();
        } catch {
          // ignore cleanup errors from the native module
        }
        if (slot.ad === ad) slot.ad = null;
      }
      resolve(ok ? ad : null);
    };
    const timer = setTimeout(() => finish(false), PRELOAD_TIMEOUT_MS);
    try {
      ad.addAdEventListener(ads.RewardedAdEventType.LOADED, () => finish(true));
      ad.addAdEventListener(ads.AdEventType.ERROR, () => finish(false));
      ad.load();
    } catch {
      finish(false);
    }
  }).finally(() => {
    slot.promise = null;
  });
  return slot.promise;
}

/** Starts loading the next rewarded ad for a placement in the background (safe to call anytime). */
export function warmUpRewardedAd(placement: RewardedPlacement): void {
  const ads = getAdsModule();
  if (!ads) return;
  void preloadRewarded(ads, placement);
}

/**
 * Shows a rewarded ad for a placement and resolves once the user closes it (or loading fails).
 * `rewarded` means the user watched it to completion and earned the reward.
 */
export function showRewardedAd(placement: RewardedPlacement): Promise<RewardedAdResult> {
  const ads = getAdsModule();
  if (!ads) return Promise.resolve('unavailable');
  if (showPromise) return showPromise;

  showPromise = (async (): Promise<RewardedAdResult> => {
    const slot = slots[placement];
    const ad = await preloadRewarded(ads, placement);
    if (!ad) return 'error';

    const result = await new Promise<RewardedAdResult>((resolve) => {
      let earned = false;
      let settled = false;
      let closeTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = (outcome: RewardedAdResult) => {
        if (settled) return;
        settled = true;
        if (closeTimer) clearTimeout(closeTimer);
        try {
          ad.removeAllListeners();
          ad.destroy();
        } catch {
          // ignore cleanup errors from the native module
        }
        if (slot.ad === ad) {
          slot.ad = null;
          slot.ready = false;
        }
        resolve(outcome);
      };

      try {
        ad.addAdEventListener(ads.RewardedAdEventType.EARNED_REWARD, () => {
          earned = true;
        });
        ad.addAdEventListener(ads.AdEventType.CLOSED, () => {
          finish(earned ? 'rewarded' : 'dismissed');
        });
        ad.addAdEventListener(ads.AdEventType.ERROR, () => {
          finish(earned ? 'rewarded' : 'error');
        });
      } catch {
        finish('error');
        return;
      }

      closeTimer = setTimeout(() => finish(earned ? 'rewarded' : 'error'), SHOW_TIMEOUT_MS);
      ad.show().catch(() => finish(earned ? 'rewarded' : 'error'));
    });

    // Prepare the next rewarded ad so the next unlock/export opens quickly.
    warmUpRewardedAd(placement);
    return result;
  })();

  return showPromise.finally(() => {
    showPromise = null;
  });
}
