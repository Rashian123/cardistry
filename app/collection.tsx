import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { getCardsByCollection, getCollection, getCollections, type Card } from '@/lib/db';
import {
  getCollectionRefreshState,
  maybeRunDailyCollectionRefresh,
  subscribeCollectionRefreshState,
  type CollectionRefreshState,
} from '@/lib/collection-refresh';
import { subscribePriceUpdates } from '@/lib/price-updates';
import CollectionPanel from '@/components/CollectionPanel';

export default function CollectionScreen() {
  const params = useLocalSearchParams<{ collectionId?: string }>();
  const collectionId = params.collectionId === 'none' ? null : params.collectionId || undefined;
  const filterByCollection = params.collectionId !== undefined;
  const [cards, setCards] = useState<Card[]>([]);
  const [title, setTitle] = useState('Minha Coleção');
  const [refreshState, setRefreshState] = useState<CollectionRefreshState>(getCollectionRefreshState);

  const reload = useCallback(async () => {
    if (filterByCollection) {
      const data = await getCardsByCollection(collectionId ?? null);
      setCards(data);
    } else {
      setCards(await getCollection());
    }
  }, [filterByCollection, collectionId]);

  useEffect(() => {
    if (!filterByCollection) {
      setTitle('Minha Coleção');
      return;
    }
    if (params.collectionId === 'none') {
      setTitle('Sem coleção');
      return;
    }
    // Named collection: resolve from the local collections table.
    void getCollections().then((cols) => {
      const col = cols.find((c) => c.id === params.collectionId);
      setTitle(col ? col.name : 'Coleção');
    });
  }, [filterByCollection, params.collectionId]);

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

  const refreshInfo =
    refreshState.running && refreshState.total > 0
      ? `Atualizando preços… ${refreshState.done}/${refreshState.total}`
      : null;

  return (
    <CollectionPanel
      title={title}
      cards={cards}
      showBack
      refreshInfo={refreshInfo}
      onReload={reload}
      emptyHint={
        filterByCollection
          ? 'Esta coleção ainda não tem cartas. Adicione pelo Escaneamento Premium, manualmente ou mova cartas para cá pelo menu Coleções.'
          : undefined
      }
    />
  );
}