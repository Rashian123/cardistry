import { MaterialIcons } from '@expo/vector-icons';
import { StyleSheet, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/theme';
import { PREMIUM_FEATURE_NAME } from '@/lib/brand';

export type TabDef = {
  name: string;
  label: string;
  icon: keyof typeof MaterialIcons.glyphMap;
  center?: boolean;
};

export const TAB_ROUTES: TabDef[] = [
  { name: 'index', label: 'Início', icon: 'trending-up' },
  { name: 'collections', label: 'Coleções', icon: 'grid-view' },
  { name: 'scan', label: PREMIUM_FEATURE_NAME, icon: 'camera-alt', center: true },
  { name: 'favorites', label: 'Favoritos', icon: 'star' },
  { name: 'stats', label: 'Estatísticas', icon: 'show-chart' },
];

type NavState = { index: number; routes: { name: string; key: string }[] };

type Props = { state: NavState; navigateToTab: (routeKey: string) => void };

/**
 * Floating pill tab bar: Início, Coleções, botão central do Escaneamento Premium
 * (regalia do app), Favoritos e Estatísticas. Hidden while the scan screen is open.
 */
export default function BottomNav({ state, navigateToTab }: Props) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const activeName = state.routes[state.index]?.name ?? 'index';
  if (activeName === 'scan') return null;

  return (
    <View style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 8) + 8 }]}>
      <View style={[styles.bar, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        {TAB_ROUTES.map((tab, tabIndex) => {
          const isActive = tab.name === activeName;
          const onPress = () => {
            if (tab.name !== activeName) navigateToTab(state.routes[tabIndex]?.key ?? tab.name);
          };

          if (tab.center) {
            return (
              <TouchableOpacity
                key={tab.name}
                style={styles.centerHit}
                onPress={onPress}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={tab.label}
              >
                <View style={styles.centerWrap}>
                  <View style={[styles.centerCircle, { backgroundColor: colors.primary, shadowColor: colors.primary }]}>
                    <MaterialIcons name={tab.icon} size={26} color="#FFFFFF" />
                  </View>
                  <View style={[styles.centerSpark, { backgroundColor: colors.premium, borderColor: colors.background }]}>
                    <MaterialIcons name="auto-awesome" size={10} color={colors.background} />
                  </View>
                </View>
              </TouchableOpacity>
            );
          }

          return (
            <TouchableOpacity
              key={tab.name}
              style={styles.item}
              onPress={onPress}
              activeOpacity={0.75}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
              accessibilityLabel={tab.label}
            >
              <View style={[styles.itemCircle, isActive && { backgroundColor: colors.primarySoft }]}>
                <MaterialIcons name={tab.icon} size={23} color={isActive ? colors.primary : colors.muted} />
              </View>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 28,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerHit: {
    width: 76,
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 4,
  },
  centerWrap: { position: 'relative', alignItems: 'center', justifyContent: 'center' },
  centerCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  centerSpark: {
    position: 'absolute',
    top: -2,
    right: -2,
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});