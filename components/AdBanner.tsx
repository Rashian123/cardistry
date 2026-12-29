import { useEffect, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getAdsModule, getBannerUnitId } from '@/lib/ads';
import { useTheme } from '@/lib/theme';

// AdMob's automatic banner refresh accepts 30-150 seconds (30s is the minimum allowed).
// Rotating the banner mounts a fresh request on this interval.
export const BANNER_ROTATION_MS = 30_000;

/**
 * Persistent bottom banner shown across the whole app workflow (all screens).
 * Rendered outside the navigation Stack in the root layout so it never leaves.
 */
export default function AdBanner() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [rotation, setRotation] = useState(0);
  const ads = getAdsModule();
  const unitId = ads ? getBannerUnitId() : '';

  useEffect(() => {
    if (!ads || !unitId) return;
    const timer = setInterval(() => setRotation((value) => value + 1), BANNER_ROTATION_MS);
    return () => clearInterval(timer);
  }, [ads, unitId]);

  if (!ads || !unitId) return null;
  const { BannerAd, BannerAdSize } = ads;

  return (
    <View
      style={[
        styles.wrap,
        {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <View style={styles.bannerBox}>
        <BannerAd
          key={`admob-banner-${rotation}`}
          unitId={unitId}
          size={BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
          width={width}
          requestOptions={{ requestNonPersonalizedAdsOnly: false }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    width: '100%',
  },
  bannerBox: {
    width: '100%',
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
