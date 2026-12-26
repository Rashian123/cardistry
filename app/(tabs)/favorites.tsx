import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { getFavoriteCards, type Card } from '@/lib/db';
import { subscribePriceUpdates } from '@/lib/price-updates';
import CollectionPanel from '@/components/CollectionPanel';

/** Favorites tab: starred cards across all collections, with the shared panel UI. */
export default function FavoritesScreen() {
  const [cards, setCards] = useState<Card[]>([]);

  const reload = useCallback(async () => {
    setCards(await getFavoriteCards());
  }, []);

  useFocusEffect(
    useCallback(() => {
      reload().catch(() => {});
    }, [reload])
  );

  useEffect(() => subscribePriceUpdates(() => {
    reload().catch(() => {});
  }), [reload]);

  return (
    <CollectionPanel
      title="Favoritos"
      subtitle="Cartas marcadas com ★"
      cards={cards}
      onReload={reload}
      emptyHint="Toque na estrela de uma carta (na coleção ou nos detalhes) para fixá-la aqui."
    />
  );
}