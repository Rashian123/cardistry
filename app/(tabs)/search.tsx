import { useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  FlatList,
  TouchableOpacity,
} from 'react-native';
import { useRouter } from 'expo-router';
import { searchCards, type Card } from '@/lib/db';

export default function SearchScreen() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Card[]>([]);
  const router = useRouter();

  const handleSearch = async (text: string) => {
    setQuery(text);
    if (text.length >= 2) {
      const cards = await searchCards(text);
      setResults(cards);
    } else {
      setResults([]);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.searchBox}>
        <TextInput
          style={styles.input}
          placeholder="Buscar carta por nome ou número..."
          value={query}
          onChangeText={handleSearch}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>

      <FlatList
        data={results}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <TouchableOpacity
            style={styles.card}
            onPress={() => router.push(`/card/${item.id}`)}
          >
            <View>
              <Text style={styles.cardName}>{item.name}</Text>
              <Text style={styles.cardSet}>
                {item.set} • {item.number}
              </Text>
            </View>
            <Text style={styles.cardPrice}>R$ {item.price?.toFixed(2) || '—'}</Text>
          </TouchableOpacity>
        )}
        ListEmptyComponent={
          query.length >= 2 ? (
            <Text style={styles.empty}>Nenhuma carta encontrada</Text>
          ) : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  searchBox: {
    padding: 15,
    backgroundColor: '#f8f9fa',
    borderBottomWidth: 1,
    borderBottomColor: '#dee2e6',
  },
  input: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#ced4da',
    borderRadius: 8,
    paddingHorizontal: 15,
    paddingVertical: 12,
    fontSize: 16,
  },
  card: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: 15,
    borderBottomWidth: 1,
    borderBottomColor: '#e9ecef',
  },
  cardName: { fontSize: 16, fontWeight: '600' },
  cardSet: { fontSize: 12, color: '#6c757d', marginTop: 4 },
  cardPrice: { fontSize: 16, fontWeight: 'bold', color: '#E63946' },
  empty: {
    textAlign: 'center',
    color: '#6c757d',
    marginTop: 60,
    fontSize: 16,
  },
});
