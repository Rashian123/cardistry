import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MYP_CARDS_URL } from '@/lib/prices';
import { getSetting, setSetting } from '@/lib/db';
import { useTheme, type ThemePreference } from '@/lib/theme';
import {
  APP_NAME_SHORT,
  APP_NAME_SUFFIX,
  APP_TAGLINE,
  PREMIUM_FEATURE_DESCRIPTION,
  PREMIUM_FEATURE_NAME,
} from '@/lib/brand';

const BASE_ITEMS = [
  {
    route: '/manual' as const,
    title: 'Adicionar manualmente',
    description: 'Adicione uma carta ao inventário digitando nome, número e edição.',
    badge: '✎',
  },
  {
    route: '/collection' as const,
    title: 'Minha coleção',
    description: 'Veja as cartas do inventário, quantidades e o valor total.',
    badge: '▦',
  },
  {
    route: '/collections' as const,
    title: 'Coleções',
    description: 'Crie pastas para organizar o seu inventário.',
    badge: '📁',
  },
  {
    route: '/search' as const,
    title: 'Buscar carta',
    description: 'Procure pelo nome completo ou por set + número (ex.: MEP 098).',
    badge: '🔍',
  },
  {
    route: '/token' as const,
    title: 'Token e limites da API',
    description: 'Veja quantas chamadas/minuto o app está usando e salve seu token pessoal (60/min).',
    badge: '🔑',
  },
];

const DEBUG_ITEMS = [
  {
    route: '/debug-video' as const,
    title: 'Vídeo de teste (debug)',
    description: 'Use um vídeo gravado como se fosse a câmera, para testar o scan sem cartas na mão.',
    badge: '▶',
  },
  {
    route: '/debug-gabarito' as const,
    title: 'Teste do gabarito (debug)',
    description: 'Toca o vídeo de teste, identifica as cartas e compara com o gabarito até bater.',
    badge: '✓',
  },
];

export default function MenuScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, preference, setPreference } = useTheme();
  const [creditTaps, setCreditTaps] = useState(0);
  const [debugUnlocked, setDebugUnlocked] = useState(false);

  useEffect(() => {
    getSetting('debugUnlocked').then((v) => setDebugUnlocked(v === '1')).catch(() => {});
  }, [creditTaps]);

  const showDebug = creditTaps >= 5 || debugUnlocked;

  const cycleTheme = () => {
    const order: ThemePreference[] = ['system', 'light', 'dark'];
    const idx = order.indexOf(preference);
    setPreference(order[(idx + 1) % order.length]);
  };
  const themeLabel = preference === 'system' ? 'Sistema' : preference === 'light' ? 'Claro' : 'Escuro';

  const items = showDebug ? [...BASE_ITEMS, ...DEBUG_ITEMS] : BASE_ITEMS;

  const handleCreditTap = async () => {
    const next = creditTaps + 1;
    setCreditTaps(next);
    if (next >= 5) {
      await setSetting('debugUnlocked', '1').catch(() => {});
      setDebugUnlocked(true);
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) + 24 }]}
    >
      <Text style={[styles.brand, { color: colors.text }]}>{APP_NAME_SHORT}</Text>
      <Text style={[styles.brandSub, { color: colors.primary }]}>{APP_NAME_SUFFIX}</Text>
      <Text style={[styles.subtitle, { color: colors.muted }]}>{APP_TAGLINE}</Text>

      <TouchableOpacity
        style={[
          styles.premiumItem,
          { backgroundColor: colors.premiumSoft, borderColor: colors.premiumBorder },
        ]}
        activeOpacity={0.75}
        onPress={() => router.push('/scan')}
        accessibilityRole="button"
        accessibilityLabel={`${PREMIUM_FEATURE_NAME}: ${PREMIUM_FEATURE_DESCRIPTION}`}
      >
        <View style={[styles.badge, { backgroundColor: colors.premiumSoft }]}>
          <Text style={[styles.badgeText, { color: colors.premium }]}>✦</Text>
        </View>
        <View style={styles.itemInfo}>
          <Text style={[styles.itemTitle, { color: colors.text }]}>{PREMIUM_FEATURE_NAME}</Text>
          <Text style={[styles.itemDescription, { color: colors.muted }]}>{PREMIUM_FEATURE_DESCRIPTION}</Text>
        </View>
        <Text style={[styles.chevron, { color: colors.premium }]}>›</Text>
      </TouchableOpacity>

      <Text style={[styles.sectionLabel, { color: colors.muted }]}>SEU INVENTÁRIO</Text>
      <View style={styles.list}>
        {items.map((item) => (
          <TouchableOpacity
            key={item.route}
            style={[styles.item, { backgroundColor: colors.surface, borderColor: colors.border }]}
            activeOpacity={0.75}
            onPress={() => router.push(item.route)}
          >
            <View style={[styles.badge, { backgroundColor: colors.surface }]}>
              <Text style={[styles.badgeText, { color: colors.primary }]}>{item.badge}</Text>
            </View>
            <View style={styles.itemInfo}>
              <Text style={[styles.itemTitle, { color: colors.text }]}>{item.title}</Text>
              <Text style={[styles.itemDescription, { color: colors.muted }]}>{item.description}</Text>
            </View>
            <Text style={[styles.chevron, { color: colors.muted }]}>›</Text>
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity style={[styles.themeRow, { backgroundColor: colors.surface, borderColor: colors.border }]} onPress={cycleTheme}>
        <Text style={[styles.themeLabel, { color: colors.text }]}>Tema</Text>
        <Text style={[styles.themeValue, { color: colors.primary }]}>{themeLabel}</Text>
      </TouchableOpacity>

      <Text style={[styles.attribution, { color: colors.muted }]}>
        Preços por{' '}
        <Text style={[styles.link, { color: colors.primary }]} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
          MYP Cards
        </Text>
      </Text>
      <TouchableOpacity onPress={() => { void handleCreditTap(); }} activeOpacity={0.7}>
        <Text style={[styles.credit, { color: colors.muted }]}>Feito por Russian Mota (2026)</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 20 },
  brand: { fontSize: 30, fontWeight: '800' },
  brandSub: { fontSize: 15, fontWeight: '700', marginTop: 1 },
  subtitle: { fontSize: 14, marginTop: 8, marginBottom: 20, lineHeight: 20 },
  premiumItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    borderWidth: 1.5,
    borderRadius: 16,
    padding: 16,
    marginBottom: 20,
  },
  sectionLabel: { fontSize: 11, fontWeight: '800', letterSpacing: 1, marginBottom: 8 },
  list: { gap: 12 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
  },
  badge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { fontSize: 20, fontWeight: '700' },
  itemInfo: { flex: 1 },
  itemTitle: { fontSize: 17, fontWeight: '700' },
  itemDescription: { fontSize: 13, marginTop: 4, lineHeight: 18 },
  chevron: { fontSize: 28, fontWeight: '300', marginLeft: 2 },
  attribution: { marginTop: 32, textAlign: 'center', fontSize: 12 },
  link: { textDecorationLine: 'underline' },
  credit: { textAlign: 'center', fontSize: 11, marginTop: 4 },
  themeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    marginBottom: 8,
  },
  themeLabel: { fontSize: 17, fontWeight: '700' },
  themeValue: { fontSize: 15, fontWeight: '700' },
});
