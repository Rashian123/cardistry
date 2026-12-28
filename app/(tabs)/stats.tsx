import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Image, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getAllPriceHistory, getCollection, type Card, type PriceHistoryRow } from '@/lib/db';
import { MYP_CARDS_URL } from '@/lib/prices';
import { buildValueSeries, computeMovers, topByQuantity, topByValue, type Mover } from '@/lib/stats';
import { formatBRL, formatPercent } from '@/lib/format';
import { useTheme } from '@/lib/theme';
import PriceLineChart from '@/components/PriceLineChart';

/** Stats tab: collection value over time, biggest movers and top cards. */
export default function StatsScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [cards, setCards] = useState<Card[]>([]);
  const [history, setHistory] = useState<PriceHistoryRow[]>([]);
  const [movers, setMovers] = useState<Mover[]>([]);

  const reload = useCallback(async () => {
    const [all, hist] = await Promise.all([getCollection(), getAllPriceHistory()]);
    setCards(all);
    setHistory(hist);
    setMovers(computeMovers(all, hist, 30));
  }, []);

  useFocusEffect(
    useCallback(() => {
      reload().catch(() => {});
    }, [reload])
  );

  const series = buildValueSeries(cards, history, 90);
  const totalValue = cards.reduce((sum, c) => sum + (c.price || 0) * (c.quantity || 1), 0);
  const mostValuable = topByValue(cards, 5);
  const mostCollected = topByQuantity(cards, 5);

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 16, paddingBottom: 120 }]}
    >
      <Text style={[styles.title, { color: colors.text }]}>Estatísticas</Text>
      <Text style={[styles.subtitle, { color: colors.muted }]}>
        Valor do inventário · variação de 30 dias · rankings
      </Text>

      <View style={[styles.cardBlock, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={styles.blockHeader}>
          <Text style={[styles.blockTitle, { color: colors.text }]}>Valor do inventário (90 dias)</Text>
          <Text style={[styles.blockValue, { color: colors.primary }]}>{formatBRL(totalValue)}</Text>
        </View>
        {series.length > 0 ? (
          <PriceLineChart
            points={series}
            color={colors.primary}
            gridColor={colors.border}
            textColor={colors.muted}
            formatValue={formatBRL}
          />
        ) : (
          <Text style={[styles.blockHint, { color: colors.muted }]}>
            O gráfico aparece quando houver cartas com preço salvo.
          </Text>
        )}
      </View>

      <View style={[styles.cardBlock, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Text style={[styles.blockTitle, { color: colors.text }]}>Maiores variações (30 dias)</Text>
        {movers.length === 0 ? (
          <Text style={[styles.blockHint, { color: colors.muted }]}>
            Sem histórico suficiente ainda — as variações aparecem conforme os preços forem atualizados.
          </Text>
        ) : (
          movers.slice(0, 8).map((m) => {
            const up = m.changePct >= 0;
            return (
              <View key={m.card.id} style={[styles.moverRow, { borderBottomColor: colors.border }]}>
                <View style={[styles.moverDelta, { backgroundColor: up ? colors.gainSoft : colors.primarySoft }]}>
                  <Text style={[styles.moverDeltaText, { color: up ? colors.success : colors.destructive }]}>
                    {formatPercent(m.changePct)}
                  </Text>
                </View>
                <View style={styles.moverInfo}>
                  <Text style={[styles.moverName, { color: colors.text }]} numberOfLines={1}>
                    {m.card.name}
                  </Text>
                  <Text style={[styles.moverMeta, { color: colors.muted }]} numberOfLines={1}>
                    {formatBRL(m.firstPrice)} → {formatBRL(m.lastPrice)}
                  </Text>
                </View>
                <Text style={[styles.moverNow, { color: colors.text }]}>{formatBRL(m.card.price)}</Text>
              </View>
            );
          })
        )}
      </View>

      <View style={styles.ranksRow}>
        <View style={[styles.cardBlock, styles.rankBlock, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text style={[styles.blockTitle, { color: colors.text }]}>Mais valiosas</Text>
          {mostValuable.length === 0 ? (
            <Text style={[styles.blockHint, { color: colors.muted }]}>Sem preços salvos.</Text>
          ) : (
            mostValuable.map((c, i) => (
              <View key={c.id} style={styles.rankRow}>
                <Text style={[styles.rankIndex, { color: colors.muted }]}>{i + 1}</Text>
                {c.image ? <Image source={{ uri: c.image }} style={styles.rankThumb} /> : null}
                <Text style={[styles.rankName, { color: colors.text }]} numberOfLines={1}>
                  {c.name}
                </Text>
                <Text style={[styles.rankValue, { color: colors.text }]}>
                  {formatBRL((c.price || 0) * (c.quantity || 1))}
                </Text>
              </View>
            ))
          )}
        </View>

        <View style={[styles.cardBlock, styles.rankBlock, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text style={[styles.blockTitle, { color: colors.text }]}>Mais colecionadas</Text>
          {mostCollected.length === 0 ? (
            <Text style={[styles.blockHint, { color: colors.muted }]}>Nenhuma carta ainda.</Text>
          ) : (
            mostCollected.map((c, i) => (
              <View key={c.id} style={styles.rankRow}>
                <Text style={[styles.rankIndex, { color: colors.muted }]}>{i + 1}</Text>
                {c.image ? <Image source={{ uri: c.image }} style={styles.rankThumb} /> : null}
                <Text style={[styles.rankName, { color: colors.text }]} numberOfLines={1}>
                  {c.name}
                </Text>
                <Text style={[styles.rankValue, { color: colors.text }]}>{c.quantity || 1}x</Text>
              </View>
            ))
          )}
        </View>
      </View>

      <Text style={[styles.attribution, { color: colors.muted }]}>
        Preços por{' '}
        <Text style={[styles.link, { color: colors.primary }]} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
          MYP Cards
        </Text>
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 16, gap: 14 },
  title: { fontSize: 28, fontWeight: '800' },
  subtitle: { fontSize: 13, marginTop: -8 },
  cardBlock: { borderRadius: 16, borderWidth: 1, padding: 16 },
  blockHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  blockTitle: { fontSize: 16, fontWeight: '800', marginBottom: 8 },
  blockValue: { fontSize: 18, fontWeight: '800' },
  blockHint: { fontSize: 13, lineHeight: 19, marginTop: 4 },
  moverRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  moverDelta: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 6, minWidth: 66, alignItems: 'center' },
  moverDeltaText: { fontSize: 13, fontWeight: '800' },
  moverInfo: { flex: 1 },
  moverName: { fontSize: 15, fontWeight: '700' },
  moverMeta: { fontSize: 12, marginTop: 2 },
  moverNow: { fontSize: 14, fontWeight: '800' },
  ranksRow: { flexDirection: 'row', gap: 12 },
  rankBlock: { flex: 1 },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 7 },
  rankIndex: { fontSize: 13, fontWeight: '700', width: 14 },
  rankThumb: { width: 22, height: 31, borderRadius: 3 },
  rankName: { flex: 1, fontSize: 13, fontWeight: '700' },
  rankValue: { fontSize: 12, fontWeight: '800' },
  attribution: { textAlign: 'center', fontSize: 12, marginTop: 8 },
  link: { textDecorationLine: 'underline' },
});