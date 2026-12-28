import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { addToCollection, searchCards, type Card } from '@/lib/db';
import { MYP_CARDS_URL, searchByName, type SearchResult } from '@/lib/prices';

type Row =
  | { key: string; kind: 'local'; card: Card }
  | { key: string; kind: 'remote'; result: SearchResult };

function formatBRL(value?: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `R$ ${value.toFixed(2).replace('.', ',')}`;
}

export default function SearchScreen() {
  const router = useRouter();

  const [query, setQuery] = useState('');
  const [localResults, setLocalResults] = useState<Card[]>([]);
  const [remoteResults, setRemoteResults] = useState<SearchResult[]>([]);
  const [searchedName, setSearchedName] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, boolean>>({});

  const handleChange = useCallback(async (text: string) => {
    setQuery(text);
    if (text.trim().length >= 2) {
      setLocalResults(await searchCards(text.trim()));
    } else {
      setLocalResults([]);
    }
  }, []);

  const handleSearch = useCallback(async () => {
    const name = query.trim();
    if (name.length < 2) return;

    setSearching(true);
    setError(null);
    setSearchedName(null);

    try {
      const results = await searchByName(name);
      setRemoteResults(results);
      setSearchedName(name);
    } catch (err) {
      setRemoteResults([]);
      setSearchedName(name);
      setError(err instanceof Error ? err.message : 'Falha ao buscar no MYP Cards');
    } finally {
      setSearching(false);
    }
  }, [query]);

  const handleAddRemote = useCallback(async (result: SearchResult) => {
    try {
      await addToCollection({
        name: result.name,
        number: result.number,
        set: result.edition || '—',
        price: result.minPrice ?? undefined,
        priceNM: result.minPrice ?? undefined,
        priceUpdatedAt: new Date().toISOString(),
        image: result.image || undefined,
        mypLink: result.link || undefined,
      });
      setAdded((current) => ({ ...current, [result.code]: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao adicionar carta');
    }
  }, []);

  const rows: Row[] = [
    ...localResults.map((card) => ({ key: `local-${card.id}`, kind: 'local' as const, card })),
    ...remoteResults.map((result) => ({ key: `remote-${result.code}`, kind: 'remote' as const, result })),
  ];

  return (
    <View style={styles.container}>
      <View style={styles.searchBox}>
        <TextInput
          style={styles.input}
          placeholder="Nome (ex.: Charizard) ou set + nº (ex.: MEP 098)"
          value={query}
          onChangeText={handleChange}
          onSubmitEditing={handleSearch}
          returnKeyType="search"
          autoCapitalize="words"
          autoCorrect={false}
        />
        <TouchableOpacity style={styles.searchButton} onPress={handleSearch} disabled={searching}>
          {searching ? <ActivityIndicator color="#fff" /> : <Text style={styles.searchButtonText}>Buscar</Text>}
        </TouchableOpacity>
      </View>

      {error && <Text style={styles.error}>{error}</Text>}

      <FlatList
        data={rows}
        keyExtractor={(item) => item.key}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          searchedName && remoteResults.length === 0 && !searching ? (
            <Text style={styles.empty}>
              Nenhuma carta no MYP Cards com “{searchedName}”. Para nomes use o nome exato cadastrado no MYP (ex.:
              Pikachu, Zapdos (30th Celebration)); para cartas sem total use set + número (ex.: MEP 098 ou MEP 98/∞).
            </Text>
          ) : undefined
        }
        renderItem={({ item }) => {
          if (item.kind === 'local') {
            const { card } = item;
            return (
              <TouchableOpacity style={styles.card} onPress={() => router.push(`/card/${card.id}`)}>
                {card.image ? <Image source={{ uri: card.image }} style={styles.thumb} /> : null}
                <View style={styles.cardInfo}>
                  <Text style={styles.cardName}>{card.name}</Text>
                  <Text style={styles.cardSet}>
                    {card.set} • {card.number} • Na coleção
                  </Text>
                </View>
                <Text style={styles.cardPrice}>{formatBRL(card.price)}</Text>
              </TouchableOpacity>
            );
          }

          const { result } = item;
          const isAdded = added[result.code];

          return (
            <View style={styles.card}>
              {result.image ? <Image source={{ uri: result.image }} style={styles.thumb} /> : null}
              <View style={styles.cardInfo}>
                <Text style={styles.cardName}>{result.name}</Text>
                <Text style={styles.cardSet}>
                  {result.editionName || result.edition} • {result.number}
                </Text>
                <Text style={styles.cardPrice}>{formatBRL(result.minPrice)}</Text>
              </View>
              <TouchableOpacity
                style={[styles.addButton, isAdded && styles.addedButton]}
                onPress={() => handleAddRemote(result)}
                disabled={isAdded}
              >
                <Text style={styles.addButtonText}>{isAdded ? '✓' : 'Adicionar'}</Text>
              </TouchableOpacity>
            </View>
          );
        }}
        ListEmptyComponent={
          query.trim().length < 2 ? (
            <Text style={styles.empty}>
              Digite o nome completo da carta (ex.: Charizard), o set + número (ex.: MEP 098) ou o código MYP (ex.:
              pokemon_mep_098) e toque em Buscar.
            </Text>
          ) : !searching && !searchedName ? (
            <Text style={styles.empty}>Nenhuma carta no seu inventário com “{query.trim()}”.</Text>
          ) : undefined
        }
        ListFooterComponent={
          <Text style={styles.attribution}>
            Preços e catálogo por{' '}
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
  searchBox: { flexDirection: 'row', gap: 8, padding: 12, backgroundColor: '#f8f9fa', borderBottomWidth: 1, borderBottomColor: '#dee2e6' },
  input: {
    flex: 1,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#ced4da',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  searchButton: {
    backgroundColor: '#E63946',
    borderRadius: 8,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  searchButtonText: { color: '#fff', fontWeight: 'bold' },
  error: { color: '#c92a2a', paddingHorizontal: 16, paddingTop: 10, textAlign: 'center' },
  listContent: { paddingBottom: 30 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#e9ecef',
  },
  thumb: { width: 44, height: 62, borderRadius: 4, backgroundColor: '#f1f3f5' },
  cardInfo: { flex: 1 },
  cardName: { fontSize: 16, fontWeight: '600' },
  cardSet: { fontSize: 12, color: '#6c757d', marginTop: 3 },
  cardPrice: { fontSize: 15, fontWeight: 'bold', color: '#E63946', marginTop: 3 },
  addButton: { backgroundColor: '#E63946', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  addedButton: { backgroundColor: '#1b7a3d' },
  addButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 12 },
  empty: { textAlign: 'center', color: '#6c757d', marginTop: 50, paddingHorizontal: 24, fontSize: 15 },
  attribution: { textAlign: 'center', color: '#adb5bd', fontSize: 12, marginTop: 20 },
  link: { color: '#E63946', textDecorationLine: 'underline' },
});
