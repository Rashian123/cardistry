import { useEffect, useState } from 'react';
import { FlatList, StyleSheet, Text, View, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { getCollection, getCollectionValue, type Card } from '@/lib/db';

export default function CollectionScreen() {
  const [cards, setCards] = useState<Card[]>([]);
  const [totalValue, setTotalValue] = useState(0);
  const router = useRouter();

  useEffect(() => {
    loadCollection();
  }, []);

  const loadCollection = async () => {
    const data = await getCollection();
    const value = await getCollectionValue();
    setCards(data);
    setTotalValue(value);
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>Minha Coleção</Text>
        <Text style={styles.value}>
          R$ {totalValue.toFixed(2)}
        </Text>
        <Text style={styles.count}>{cards.length} cartas</Text>
      </View>

      <FlatList
        data={cards}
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
          <Text style={styles.empty}>
            Nenhuma carta ainda. Escaneie algumas!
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
