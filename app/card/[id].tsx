import { useCallback, useState } from 'react';
import { useEffect } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  ActivityIndicator,
  Image,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Alert,
  Modal,
} from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import {
  getCard,
  deleteCard,
  getCollections,
  getPriceHistory,
  setCardCollection,
  setCardFavorite,
  type Card,
  type Collection,
  type PriceHistoryRow,
} from '@/lib/db';
import { persistPriceResult, subscribePriceUpdates } from '@/lib/price-updates';
import { fetchPrice, MYP_CARDS_URL } from '@/lib/prices';
import { formatBRL } from '@/lib/format';
import { useTheme } from '@/lib/theme';
import PriceLineChart from '@/components/PriceLineChart';

export default function CardDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { colors } = useTheme();
  const [card, setCard] = useState<Card | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collectionModal, setCollectionModal] = useState(false);
  const [history, setHistory] = useState<PriceHistoryRow[]>([]);

  const loadCard = useCallback(async () => {
    if (!id) return;
    const [data, hist] = await Promise.all([getCard(id), getPriceHistory(id)]);
    setCard(data);
    setHistory(hist);
    const cols = await getCollections();
    setCollections(cols);
    setLoading(false);
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      loadCard().catch(() => setLoading(false));
    }, [loadCard])
  );

  // Background price updates (daily refresh / queued scans) refresh this screen live.
  useEffect(
    () =>
      subscribePriceUpdates(({ cardId, result }) => {
        if (cardId === id && result.status === 'ok') {
          loadCard().catch(() => {});
        }
      }),
    [id, loadCard]
  );

  const handleToggleFavorite = async () => {
    if (!card) return;
    await setCardFavorite(card.id, !card.favorite);
    await loadCard();
  };

  const handleRefreshPrice = async () => {
    if (!card || refreshing) return;

    setRefreshing(true);
    setMessage('Consultando preço no MYP Cards...');

    const edition = card.set && card.set !== '—' ? card.set : undefined;
    const result = await fetchPrice(card.name, card.number, edition);

    if (result.status === 'error') {
      setMessage(result.message);
      setRefreshing(false);
      return;
    }

    const data = result.data;
    await persistPriceResult(card.id, data);

    setMessage(
      data.stale
        ? 'MYP Cards indisponível no momento — exibindo o último preço salvo.'
        : data.minPrice == null
          ? 'Carta sem estoque no MYP Cards agora.'
          : 'Preço atualizado!'
    );
    await loadCard();
    setRefreshing(false);
  };

  const handleDelete = () => {
    Alert.alert(
      'Remover carta',
      'Tem certeza que deseja remover esta carta do seu inventário?',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Remover',
          style: 'destructive',
          onPress: async () => {
            if (id) {
              await deleteCard(id);
              router.back();
            }
          },
        },
      ]
    );
  };

  if (loading) {
    return (
      <View style={[styles.loading, { backgroundColor: colors.background }]}>
        <Text style={{ color: colors.text }}>Carregando...</Text>
      </View>
    );
  }

  if (!card) {
    return (
      <View style={[styles.loading, { backgroundColor: colors.background }]}>
        <Text style={{ color: colors.text }}>Carta não encontrada.</Text>
      </View>
    );
  }

  const mypLink = card.mypLink || MYP_CARDS_URL;
  const updatedAt = card.priceUpdatedAt ? new Date(card.priceUpdatedAt) : null;

  const chartPoints = history
    .filter((h) => Number.isFinite(h.price) && h.price > 0)
    .map((h) => ({ t: new Date(h.recordedAt.includes('T') ? h.recordedAt : `${h.recordedAt.replace(' ', 'T')}Z`).getTime(), v: h.price }))
    .filter((p) => Number.isFinite(p.t));

  return (
    <>
    <ScrollView style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
        <TouchableOpacity
          style={styles.favoriteButton}
          onPress={() => void handleToggleFavorite()}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={card.favorite ? 'Remover dos favoritos' : 'Marcar como favorito'}
        >
          <MaterialIcons
            name={card.favorite ? 'star' : 'star-border'}
            size={30}
            color={card.favorite ? '#F5B301' : colors.muted}
          />
        </TouchableOpacity>
        {card.image ? (
          <Image source={{ uri: card.image }} style={styles.image} resizeMode="contain" />
        ) : null}
        <Text style={[styles.name, { color: colors.text }]}>{card.name}</Text>
        <Text style={[styles.set, { color: colors.muted }]}>{card.set}</Text>
        <Text style={[styles.number, { color: colors.muted }]}>{card.number}</Text>
      </View>

      <View style={[styles.section, { borderBottomColor: colors.border }]}>
        <Text style={[styles.label, { color: colors.muted }]}>Preço Atual</Text>
        <Text style={[styles.price, { color: colors.primary }]}>{formatBRL(card.price)}</Text>
        {card.priceNM && card.priceNM !== card.price ? (
          <Text style={[styles.priceDetail, { color: colors.muted }]}>NM: {formatBRL(card.priceNM)}</Text>
        ) : null}
        {updatedAt && !Number.isNaN(updatedAt.getTime()) ? (
          <Text style={[styles.updated, { color: colors.muted }]}>
            Atualizado: {updatedAt.toLocaleString('pt-BR')}
          </Text>
        ) : null}

        <TouchableOpacity
          style={[styles.refreshButton, { backgroundColor: colors.primary }, refreshing && styles.disabled]}
          onPress={handleRefreshPrice}
          disabled={refreshing}
        >
          {refreshing ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.refreshText}>Atualizar preço</Text>
          )}
        </TouchableOpacity>
        {message ? <Text style={[styles.message, { color: colors.muted }]}>{message}</Text> : null}
      </View>

      <View style={[styles.section, { borderBottomColor: colors.border }]}>
        <Text style={[styles.label, { color: colors.muted }]}>Histórico de preços</Text>
        {chartPoints.length >= 2 ? (
          <PriceLineChart
            points={chartPoints}
            color={colors.primary}
            gridColor={colors.border}
            textColor={colors.muted}
            formatValue={formatBRL}
          />
        ) : (
          <Text style={[styles.historyHint, { color: colors.muted }]}>
            {chartPoints.length === 1
              ? 'Primeiro registro salvo — o gráfico aparece com o próximo update de preço.'
              : 'Sem histórico ainda. Toque em "Atualizar preço" para registrar o primeiro ponto.'}
          </Text>
        )}
      </View>

      <View style={[styles.section, { borderBottomColor: colors.border }]}>
        <Text style={[styles.label, { color: colors.muted }]}>Detalhes</Text>
        <Text style={[styles.detail, { color: colors.text }]}>Quantidade: {card.quantity || 1}</Text>
        <Text style={[styles.detail, { color: colors.text }]}>Condição: {card.condition || 'NM'}</Text>
        <Text style={[styles.detail, { color: colors.text }]}>Idioma: {card.language || 'PT'}</Text>
        <Text style={[styles.detail, { color: colors.text }]}>Foil: {card.foil ? 'Sim' : 'Não'}</Text>
      </View>

      {card.notes ? (
        <View style={[styles.section, { borderBottomColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.muted }]}>Notas</Text>
          <Text style={[styles.detail, { color: colors.text }]}>{card.notes}</Text>
        </View>
      ) : null}

      <TouchableOpacity
        style={styles.sourceLink}
        onPress={() => Linking.openURL(mypLink)}
      >
        <Text style={[styles.sourceLinkText, { color: colors.primary }]}>Ver carta no MYP Cards ↗</Text>
      </TouchableOpacity>

      <Text style={[styles.attribution, { color: colors.muted }]}>
        Dados e preços por{' '}
        <Text style={[styles.link, { color: colors.primary }]} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
          MYP Cards
        </Text>
      </Text>

      <View style={[styles.section, { borderBottomColor: colors.border }]}>
        <Text style={[styles.label, { color: colors.muted }]}>Coleção</Text>
        <TouchableOpacity
          style={[styles.collectionButton, { borderColor: colors.border }]}
          onPress={() => setCollectionModal(true)}
        >
          <Text style={[styles.collectionButtonText, { color: colors.text }]}>
            {card.collectionId
              ? collections.find((c) => c.id === card.collectionId)?.name || 'Coleção'
              : 'Sem coleção'}
          </Text>
          <Text style={[styles.chevron, { color: colors.muted }]}>›</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity style={[styles.deleteButton, { backgroundColor: colors.destructive }]} onPress={handleDelete}>
        <Text style={styles.deleteText}>Remover do inventário</Text>
      </TouchableOpacity>
    </ScrollView>
    <Modal visible={collectionModal} transparent animationType="fade" onRequestClose={() => setCollectionModal(false)}>
      <View style={styles.modalOverlay}>
        <View style={[styles.modalCard, { backgroundColor: colors.card }]}>
          <Text style={[styles.modalTitle, { color: colors.text }]}>Mover para coleção</Text>
          <TouchableOpacity
            style={[styles.modalItem, { borderBottomColor: colors.border }]}
            onPress={async () => {
              if (id) await setCardCollection(id, null);
              await loadCard();
              setCollectionModal(false);
            }}
          >
            <Text style={[styles.modalItemText, { color: colors.text }]}>Sem coleção</Text>
          </TouchableOpacity>
          {collections.map((c) => (
            <TouchableOpacity
              key={c.id}
              style={[styles.modalItem, { borderBottomColor: colors.border }]}
              onPress={async () => {
                if (id) await setCardCollection(id, c.id);
                await loadCard();
                setCollectionModal(false);
              }}
            >
              <Text style={[styles.modalItemText, { color: colors.text }]}>{c.name}</Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity style={styles.modalCancel} onPress={() => setCollectionModal(false)}>
            <Text style={[styles.modalCancelText, { color: colors.primary }]}>Cancelar</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: {
    padding: 20,
    borderBottomWidth: 1,
    alignItems: 'center',
  },
  favoriteButton: { position: 'absolute', top: 12, right: 16, zIndex: 10, padding: 4 },
  image: { width: 200, height: 280, marginBottom: 12, borderRadius: 8 },
  name: { fontSize: 24, fontWeight: 'bold', textAlign: 'center' },
  set: { fontSize: 16, marginTop: 5 },
  number: { fontSize: 14, marginTop: 2 },
  section: {
    padding: 20,
    borderBottomWidth: 1,
  },
  label: {
    fontSize: 12,
    fontWeight: 'bold',
    textTransform: 'uppercase',
    marginBottom: 10,
  },
  price: { fontSize: 32, fontWeight: 'bold' },
  priceDetail: { fontSize: 14, marginTop: 5 },
  updated: { fontSize: 12, marginTop: 5 },
  historyHint: { fontSize: 13, lineHeight: 19 },
  refreshButton: {
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 14,
  },
  refreshText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  disabled: { opacity: 0.6 },
  message: { marginTop: 10, textAlign: 'center' },
  detail: { fontSize: 16, marginBottom: 8 },
  sourceLink: { padding: 20, alignItems: 'center' },
  sourceLinkText: { fontWeight: 'bold', fontSize: 15 },
  attribution: { textAlign: 'center', fontSize: 12, paddingBottom: 8 },
  link: { textDecorationLine: 'underline' },
  deleteButton: {
    margin: 20,
    padding: 15,
    borderRadius: 8,
    alignItems: 'center',
  },
  deleteText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
  collectionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: 8,
  },
  collectionButtonText: { fontSize: 16 },
  chevron: { fontSize: 22 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  modalCard: { width: '100%', borderRadius: 16, padding: 16, gap: 8 },
  modalTitle: { fontSize: 18, fontWeight: '700', marginBottom: 8 },
  modalItem: { paddingVertical: 12, borderBottomWidth: 1 },
  modalItemText: { fontSize: 16 },
  modalCancel: { paddingVertical: 12, alignItems: 'center' },
  modalCancelText: { fontWeight: '700' },
});