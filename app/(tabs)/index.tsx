import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { Image, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialIcons } from '@expo/vector-icons';
import { getAllPriceHistory, getCollection, getFavoriteCards, type Card } from '@/lib/db';
import { MYP_CARDS_URL } from '@/lib/prices';
import { computeMovers, topByQuantity, topByValue, type Mover } from '@/lib/stats';
import { formatBRL, formatPercent } from '@/lib/format';
import { useTheme } from '@/lib/theme';

/**
 * Pulse-style home dashboard: header, collection summary, biggest 30-day price
 * movers and highlighted collection rankings — all derived from local data.
 */
export default function HomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, theme } = useTheme();

  const [cards, setCards] = useState<Card[]>([]);
  const [movers, setMovers] = useState<Mover[]>([]);
  const [favCount, setFavCount] = useState(0);

  const reload = useCallback(async () => {
    const [all, history, favs] = await Promise.all([getCollection(), getAllPriceHistory(), getFavoriteCards()]);
    setCards(all);
    setFavCount(favs.length);
    setMovers(computeMovers(all, history, 30).slice(0, 8));
  }, []);

  useFocusEffect(
    useCallback(() => {
      reload().catch(() => {});
    }, [reload])
  );

  const totalValue = cards.reduce((sum, c) => sum + (c.price || 0) * (c.quantity || 1), 0);
  const mostCollected = topByQuantity(cards, 3);
  const mostValuable = topByValue(cards, 3);
  // Fan of the top-3 most valuable cards that actually have an image saved.
  const fanCards = mostValuable.filter((c) => c.image).slice(0, 3);
  const empty = cards.length === 0;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 16, paddingBottom: 120 }]}
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={[styles.logo, { backgroundColor: theme === 'light' ? '#111827' : colors.surface }]}>
          <MaterialIcons name="center-focus-weak" size={22} color={theme === 'light' ? '#fff' : colors.text} />
        </View>
        <Text style={[styles.brand, { color: colors.text }]}>Cardistry</Text>
        <View style={styles.headerSpacer} />
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => router.push('/menu')}
          accessibilityRole="button"
          accessibilityLabel="Abrir menu"
        >
          <MaterialIcons name="account-circle" size={28} color={colors.text} />
        </TouchableOpacity>
      </View>

      {/* Summary strip */}
      <View style={[styles.summary, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={styles.summaryItem}>
          <Text style={[styles.summaryLabel, { color: colors.muted }]}>Valor da coleção</Text>
          <Text style={[styles.summaryValue, { color: colors.primary }]}>{formatBRL(totalValue)}</Text>
        </View>
        <View style={[styles.summaryDivider, { backgroundColor: colors.border }]} />
        <View style={styles.summaryItem}>
          <Text style={[styles.summaryLabel, { color: colors.muted }]}>Cartas</Text>
          <Text style={[styles.summaryValue, { color: colors.text }]}>{cards.length}</Text>
        </View>
        <View style={[styles.summaryDivider, { backgroundColor: colors.border }]} />
        <View style={styles.summaryItem}>
          <Text style={[styles.summaryLabel, { color: colors.muted }]}>Favoritas</Text>
          <Text style={[styles.summaryValue, { color: colors.text }]}>{favCount}</Text>
        </View>
      </View>

      {empty ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <MaterialIcons name="camera-alt" size={36} color={colors.primary} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>Sua coleção está vazia</Text>
          <Text style={[styles.emptyHint, { color: colors.muted }]}>
            Escaneie sua primeira carta para ver preços, altas e quedas aqui.
          </Text>
          <TouchableOpacity
            style={[styles.emptyButton, { backgroundColor: colors.primary }]}
            onPress={() => router.push('/scan')}
          >
            <Text style={styles.emptyButtonText}>Escanear carta</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <>
          {/* Biggest movers */}
          <View style={styles.sectionHeader}>
            <View style={styles.sectionTitles}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>Maiores altas</Text>
              <Text style={[styles.sectionSubtitle, { color: colors.muted }]}>
                Variação de preço · 30 dias
              </Text>
            </View>
            <TouchableOpacity
              style={styles.sectionChevronButton}
              onPress={() => router.push('/stats')}
              accessibilityRole="button"
              accessibilityLabel="Ver estatísticas"
            >
              <MaterialIcons name="chevron-right" size={26} color={colors.muted} />
            </TouchableOpacity>
          </View>

          {movers.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.moversScroll}>
              {movers.map((m) => {
                const up = m.changePct >= 0;
                return (
                  <TouchableOpacity
                    key={m.card.id}
                    style={[styles.moverCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    activeOpacity={0.8}
                    onPress={() => router.push(`/card/${m.card.id}`)}
                  >
                    {m.card.image ? (
                      <Image source={{ uri: m.card.image }} style={styles.moverImage} resizeMode="contain" />
                    ) : (
                      <View style={[styles.moverImage, styles.imagePlaceholder, { backgroundColor: colors.card }]}>
                        <MaterialIcons name="image" size={22} color={colors.muted} />
                      </View>
                    )}
                    <Text style={[styles.moverChange, { color: up ? colors.success : colors.destructive }]}>
                      {up ? '▲' : '▼'} {formatPercent(m.changePct)}
                    </Text>
                    <Text style={[styles.moverName, { color: colors.text }]} numberOfLines={1}>
                      {m.card.name}
                    </Text>
                    <Text style={[styles.moverPrice, { color: colors.muted }]}>{formatBRL(m.card.price)}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          ) : (
            <View style={[styles.hintCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Text style={[styles.hintText, { color: colors.muted }]}>
                Sem histórico de preços ainda — o gráfico de variação aparece conforme as cartas forem atualizadas.
              </Text>
            </View>
          )}

          {/* Highlights */}
          <View style={styles.sectionHeader}>
            <View style={styles.sectionTitles}>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>Destaques da coleção</Text>
              <Text style={[styles.sectionSubtitle, { color: colors.muted }]}>Agora, na sua coleção</Text>
            </View>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.moversScroll}>
            <View style={[styles.featureCard, { backgroundColor: colors.primarySoft }]}>
              <Text style={[styles.featureTitle, { color: colors.text }]}>Mais valiosas</Text>
              <Text style={[styles.featureSubtitle, { color: colors.muted }]}>Por valor estimado</Text>
              {fanCards.length > 0 ? (
                <View style={styles.fan}>
                  {fanCards.map((c, i) => (
                    <Image
                      key={c.id}
                      source={{ uri: c.image as string }}
                      style={[
                        styles.fanImage,
                        { left: i * 34, transform: [{ rotate: `${(i - 1) * 9}deg` }], zIndex: 3 - i },
                      ]}
                      resizeMode="contain"
                    />
                  ))}
                </View>
              ) : (
                <View style={styles.fan}>
                  <MaterialIcons name="style" size={40} color={colors.muted} />
                </View>
              )}
              {mostValuable.map((c, i) => (
                <View key={c.id} style={styles.rankRow}>
                  <Text style={[styles.rankIndex, { color: colors.muted }]}>{i + 1}</Text>
                  <Text style={[styles.rankName, { color: colors.text }]} numberOfLines={1}>
                    {c.name}
                  </Text>
                  <Text style={[styles.rankValue, { color: colors.text }]}>{formatBRL((c.price || 0) * (c.quantity || 1))}</Text>
                </View>
              ))}
            </View>

            <View style={[styles.featureCard, { backgroundColor: colors.gainSoft }]}>
              <Text style={[styles.featureTitle, { color: colors.text }]}>Mais colecionadas</Text>
              <Text style={[styles.featureSubtitle, { color: colors.muted }]}>Por quantidade</Text>
              <View style={styles.fanSpacer} />
              {mostCollected.length > 0 ? (
                mostCollected.map((c, i) => (
                  <View key={c.id} style={styles.rankRow}>
                    <Text style={[styles.rankIndex, { color: colors.muted }]}>{i + 1}</Text>
                    <Text style={[styles.rankName, { color: colors.text }]} numberOfLines={1}>
                      {c.name}
                    </Text>
                    <Text style={[styles.rankValue, { color: colors.text }]}>{c.quantity || 1}x</Text>
                  </View>
                ))
              ) : (
                <View style={styles.rankEmpty}>
                  <Text style={[styles.rankEmptyText, { color: colors.muted }]}>Sem cartas repetidas ainda.</Text>
                </View>
              )}
            </View>
          </ScrollView>
        </>
      )}

      <Text style={[styles.attribution, { color: colors.muted }]}>
        Preços por{' '}
        <Text style={[styles.link, { color: colors.primary }]} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
          MYP Cards
        </Text>
      </Text>
      <Text style={[styles.credit, { color: colors.muted }]}>Feito por Russian Mota (2026)</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 16, gap: 18 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  logo: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  brand: { fontSize: 24, fontWeight: '800', letterSpacing: -0.4 },
  headerSpacer: { flex: 1 },
  iconButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 8,
  },
  summaryItem: { flex: 1, alignItems: 'center', gap: 4 },
  summaryLabel: { fontSize: 11, fontWeight: '600' },
  summaryValue: { fontSize: 18, fontWeight: '800' },
  summaryDivider: { width: 1, height: 32 },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    gap: 8,
    paddingVertical: 32,
    paddingHorizontal: 24,
  },
  emptyTitle: { fontSize: 18, fontWeight: '800', marginTop: 4 },
  emptyHint: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  emptyButton: { borderRadius: 22, paddingHorizontal: 24, paddingVertical: 12, marginTop: 8 },
  emptyButtonText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center' },
  sectionTitles: { flex: 1 },
  sectionTitle: { fontSize: 20, fontWeight: '800' },
  sectionSubtitle: { fontSize: 13, marginTop: 2 },
  sectionChevronButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  moversScroll: { marginHorizontal: -16 },
  moverCard: {
    width: 150,
    borderRadius: 16,
    borderWidth: 1,
    padding: 10,
    gap: 6,
    marginHorizontal: 16,
    marginLeft: 16,
  },
  moverImage: { width: '100%', height: 110, borderRadius: 10 },
  imagePlaceholder: { alignItems: 'center', justifyContent: 'center' },
  moverChange: { fontSize: 16, fontWeight: '800' },
  moverName: { fontSize: 14, fontWeight: '700' },
  moverPrice: { fontSize: 13, fontWeight: '600' },
  hintCard: { borderRadius: 14, borderWidth: 1, padding: 14 },
  hintText: { fontSize: 13, lineHeight: 19 },
  featureCard: {
    width: 240,
    borderRadius: 18,
    padding: 16,
    marginHorizontal: 16,
    marginLeft: 16,
    minHeight: 250,
  },
  featureTitle: { fontSize: 17, fontWeight: '800' },
  featureSubtitle: { fontSize: 12, marginTop: 2, marginBottom: 10 },
  fan: { height: 96, position: 'relative', marginBottom: 8 },
  fanImage: { position: 'absolute', width: 74, height: 104, top: 0 },
  fanSpacer: { height: 0 },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5 },
  rankIndex: { fontSize: 13, fontWeight: '700', width: 14 },
  rankName: { flex: 1, fontSize: 14, fontWeight: '700' },
  rankValue: { fontSize: 13, fontWeight: '800' },
  rankEmpty: { paddingVertical: 12 },
  rankEmptyText: { fontSize: 13 },
  attribution: { textAlign: 'center', fontSize: 12, marginTop: 8 },
  link: { textDecorationLine: 'underline' },
  credit: { textAlign: 'center', fontSize: 11, marginTop: 4 },
});