import { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  Image,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { getCardsByCollection, getCollection, getCollectionValue, type Card } from '@/lib/db';
import { useTheme } from '@/lib/theme';
import {
  getCollectionRefreshState,
  maybeRunDailyCollectionRefresh,
  subscribeCollectionRefreshState,
  type CollectionRefreshState,
} from '@/lib/collection-refresh';
import { subscribePriceUpdates } from '@/lib/price-updates';
import { MYP_CARDS_URL } from '@/lib/prices';

function formatBRL(value?: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `R$ ${value.toFixed(2).replace('.', ',')}`;
}

export default function CollectionScreen() {
  const params = useLocalSearchParams<{ collectionId?: string }>();
  const collectionId = params.collectionId === 'none' ? null : params.collectionId || undefined;
  const filterByCollection = params.collectionId !== undefined;
  const [cards, setCards] = useState<Card[]>([]);
  const [totalValue, setTotalValue] = useState(0);
  const [refreshState, setRefreshState] = useState<CollectionRefreshState>(getCollectionRefreshState);
  const router = useRouter();
  const { colors } = useTheme();

  const reload = useCallback(async () => {
    if (filterByCollection) {
      const data = await getCardsByCollection(collectionId ?? null);
      setCards(data);
      setTotalValue(data.reduce((s, c) => s + (c.price || 0) * (c.quantity || 1), 0));
    } else {
      const [data, value] = await Promise.all([getCollection(), getCollectionValue()]);
      setCards(data);
      setTotalValue(value);
    }
  }, [filterByCollection, collectionId]);

  // Reload every time the screen gains focus so a card added on the Scan screen shows up immediately.
  useFocusEffect(
    useCallback(() => {
      reload().catch(() => {});
      void maybeRunDailyCollectionRefresh();
    }, [reload])
  );

  // Background MYP price updates (pending scans / daily refresh) refresh the list live.
  useEffect(() => subscribePriceUpdates(() => {
    reload().catch(() => {});
  }), [reload]);

  useEffect(() => {
    setRefreshState(getCollectionRefreshState());
    return subscribeCollectionRefreshState(setRefreshState);
  }, []);

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.text }]}>Minha Coleção</Text>
        <Text style={[styles.value, { color: colors.primary }]}>{formatBRL(totalValue)}</Text>
        <Text style={[styles.count, { color: colors.muted }]}>{cards.length} cartas</Text>
        {refreshState.running && refreshState.total > 0 ? (
          <Text style={styles.refreshInfo}>
            Atualizando preços… {refreshState.done}/{refreshState.total}
          </Text>
        ) : null}
      </View>

      <FlatList
        data={cards}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        renderItem={({ item }) => (
                      <TouchableOpacity style={[styles.card, { borderBottomColor: colors.border }]} onPress={() => router.push(`/card/${item.id}`)}>
            {item.image ? <Image source={{ uri: item.image }} style={styles.thumb} /> : null}
            <View style={styles.cardInfo}>
              <Text style={[styles.cardName, { color: colors.text }]}>{item.name}</Text>
              <Text style={[styles.cardSet, { color: colors.muted }]}>
                {item.set} • {item.number} • {item.quantity || 1}x
              </Text>
            </View>
            <Text style={[styles.cardPrice, { color: colors.primary }]}>{formatBRL(item.price)}</Text>
          </TouchableOpacity>
        )}
        ListEmptyComponent={
          <Text style={styles.empty}>
            Nenhuma carta ainda. Escaneie ou busque uma carta para começar!
          </Text>
        }
        ListFooterComponent={
          <Text style={[styles.attribution, { color: colors.muted }]}>
            Preços por{' '}
            <Text style={styles.link} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
              MYP Cards
            </Text>
          </Text>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  header: {
    padding: 20,
    backgroundColor: '#f8f9fa',
    borderBottomWidth: 1,
    borderBottomColor: '#dee2e6',
  },
  title: { fontSize: 24, fontWeight: 'bold' },
  value: { fontSize: 32, fontWeight: 'bold', color: '#E63946', marginTop: 10 },
  count: { fontSize: 14, color: '#6c757d', marginTop: 5 },
  refreshInfo: { fontSize: 12, color: '#E63946', marginTop: 6, fontWeight: '600' },
  listContent: { paddingBottom: 30 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 15,
    borderBottomWidth: 1,
    borderBottomColor: '#e9ecef',
  },
  thumb: { width: 44, height: 62, borderRadius: 4, backgroundColor: '#f1f3f5' },
  cardInfo: { flex: 1 },
  cardName: { fontSize: 16, fontWeight: '600' },
  cardSet: { fontSize: 12, color: '#6c757d', marginTop: 4 },
  cardPrice: { fontSize: 16, fontWeight: 'bold', color: '#E63946' },
  empty: {
    textAlign: 'center',
    color: '#6c757d',
    marginTop: 60,
    fontSize: 16,
    paddingHorizontal: 24,
  },
  attribution: { textAlign: 'center', color: '#adb5bd', fontSize: 12, marginTop: 20 },
  link: { color: '#E63946', textDecorationLine: 'underline' },
});
