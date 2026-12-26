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
import { getCard, deleteCard, getCollections, setCardCollection, type Card, type Collection } from '@/lib/db';
import { persistPriceResult, subscribePriceUpdates } from '@/lib/price-updates';
import { fetchPrice, MYP_CARDS_URL } from '@/lib/prices';

function formatBRL(value?: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `R$ ${value.toFixed(2).replace('.', ',')}`;
}

export default function CardDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [card, setCard] = useState<Card | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collectionModal, setCollectionModal] = useState(false);

  const loadCard = useCallback(async () => {
    if (!id) return;
    const data = await getCard(id);
    setCard(data);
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
      'Tem certeza que deseja remover esta carta da coleção?',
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
      <View style={styles.loading}>
        <Text>Carregando...</Text>
      </View>
    );
  }

  if (!card) {
    return (
      <View style={styles.loading}>
        <Text>Carta não encontrada.</Text>
      </View>
    );
  }

  const mypLink = card.mypLink || MYP_CARDS_URL;
  const updatedAt = card.priceUpdatedAt ? new Date(card.priceUpdatedAt) : null;

  return (
    <>
    <ScrollView style={styles.container}>
      <View style={styles.header}>
        {card.image ? (
          <Image source={{ uri: card.image }} style={styles.image} resizeMode="contain" />
        ) : null}
        <Text style={styles.name}>{card.name}</Text>
        <Text style={styles.set}>{card.set}</Text>
        <Text style={styles.number}>{card.number}</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Preço Atual</Text>
        <Text style={styles.price}>{formatBRL(card.price)}</Text>
        {card.priceNM && card.priceNM !== card.price ? (
          <Text style={styles.priceDetail}>NM: {formatBRL(card.priceNM)}</Text>
        ) : null}
        {updatedAt && !Number.isNaN(updatedAt.getTime()) ? (
          <Text style={styles.updated}>
            Atualizado: {updatedAt.toLocaleString('pt-BR')}
          </Text>
        ) : null}

        <TouchableOpacity
          style={[styles.refreshButton, refreshing && styles.disabled]}
          onPress={handleRefreshPrice}
          disabled={refreshing}
        >
          {refreshing ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.refreshText}>Atualizar preço</Text>
          )}
        </TouchableOpacity>
        {message ? <Text style={styles.message}>{message}</Text> : null}
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Detalhes</Text>
        <Text style={styles.detail}>Quantidade: {card.quantity || 1}</Text>
        <Text style={styles.detail}>Condição: {card.condition || 'NM'}</Text>
        <Text style={styles.detail}>Idioma: {card.language || 'PT'}</Text>
        <Text style={styles.detail}>Foil: {card.foil ? 'Sim' : 'Não'}</Text>
      </View>

      {card.notes ? (
        <View style={styles.section}>
          <Text style={styles.label}>Notas</Text>
          <Text style={styles.detail}>{card.notes}</Text>
        </View>
      ) : null}

      <TouchableOpacity
        style={styles.sourceLink}
        onPress={() => Linking.openURL(mypLink)}
      >
        <Text style={styles.sourceLinkText}>Ver carta no MYP Cards ↗</Text>
      </TouchableOpacity>

      <Text style={styles.attribution}>
        Dados e preços por{' '}
        <Text style={styles.link} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
          MYP Cards
        </Text>
      </Text>

      <View style={styles.section}>
        <Text style={styles.label}>Coleção</Text>
        <TouchableOpacity style={styles.collectionButton} onPress={() => setCollectionModal(true)}>
          <Text style={styles.collectionButtonText}>
            {card.collectionId
              ? collections.find((c) => c.id === card.collectionId)?.name || 'Coleção'
              : 'Sem coleção'}
          </Text>
          <Text style={styles.chevron}>›</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity style={styles.deleteButton} onPress={handleDelete}>
        <Text style={styles.deleteText}>Remover da Coleção</Text>
      </TouchableOpacity>
    </ScrollView>
    <Modal visible={collectionModal} transparent animationType="fade" onRequestClose={() => setCollectionModal(false)}>
      <View style={styles.modalOverlay}>
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>Mover para coleção</Text>
          <TouchableOpacity
            style={styles.modalItem}
            onPress={async () => {
              if (id) await setCardCollection(id, null);
              await loadCard();
              setCollectionModal(false);
            }}
          >
            <Text style={styles.modalItemText}>Sem coleção</Text>
          </TouchableOpacity>
          {collections.map((c) => (
            <TouchableOpacity
              key={c.id}
              style={styles.modalItem}
              onPress={async () => {
                if (id) await setCardCollection(id, c.id);
                await loadCard();
                setCollectionModal(false);
              }}
            >
              <Text style={styles.modalItemText}>{c.name}</Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity style={styles.modalCancel} onPress={() => setCollectionModal(false)}>
            <Text style={styles.modalCancelText}>Cancelar</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  header: {
    padding: 20,
    backgroundColor: '#f8f9fa',
    borderBottomWidth: 1,
    borderBottomColor: '#dee2e6',
    alignItems: 'center',
  },
  image: { width: 200, height: 280, marginBottom: 12, borderRadius: 8 },
  name: { fontSize: 24, fontWeight: 'bold', textAlign: 'center' },
  set: { fontSize: 16, color: '#6c757d', marginTop: 5 },
  number: { fontSize: 14, color: '#6c757d', marginTop: 2 },
  section: {
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#e9ecef',
  },
  label: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#6c757d',
    textTransform: 'uppercase',
    marginBottom: 10,
  },
  price: { fontSize: 32, fontWeight: 'bold', color: '#E63946' },
  priceDetail: { fontSize: 14, color: '#6c757d', marginTop: 5 },
  updated: { fontSize: 12, color: '#adb5bd', marginTop: 5 },
  refreshButton: {
    backgroundColor: '#E63946',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 14,
  },
  refreshText: { color: '#fff', fontWeight: 'bold', fontSize: 14 },
  disabled: { opacity: 0.6 },
  message: { marginTop: 10, color: '#495057', textAlign: 'center' },
  detail: { fontSize: 16, marginBottom: 8 },
  sourceLink: { padding: 20, alignItems: 'center' },
  sourceLinkText: { color: '#E63946', fontWeight: 'bold', fontSize: 15 },
  attribution: { textAlign: 'center', color: '#adb5bd', fontSize: 12, paddingBottom: 8 },
  link: { color: '#E63946', textDecorationLine: 'underline' },
  deleteButton: {
    margin: 20,
    padding: 15,
    backgroundColor: '#dc3545',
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
    borderColor: '#dee2e6',
    borderRadius: 8,
  },
  collectionButtonText: { fontSize: 16, color: '#212529' },
  chevron: { fontSize: 22, color: '#adb5bd' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  modalCard: { width: '100%', backgroundColor: '#fff', borderRadius: 16, padding: 16, gap: 8 },
  modalTitle: { fontSize: 18, fontWeight: '700', marginBottom: 8 },
  modalItem: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#e9ecef' },
  modalItemText: { fontSize: 16 },
  modalCancel: { paddingVertical: 12, alignItems: 'center' },
  modalCancelText: { color: '#E63946', fontWeight: '700' },
});
