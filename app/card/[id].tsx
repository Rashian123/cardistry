import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Alert,
} from 'react-native';
import { getCard, updateCard, deleteCard, type Card } from '@/lib/db';

export default function CardDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [card, setCard] = useState<Card | null>(null);

  useEffect(() => {
    loadCard();
  }, [id]);

  const loadCard = async () => {
    if (id) {
      const data = await getCard(id);
      setCard(data);
    }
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

  if (!card) return <View style={styles.container}><Text>Carregando...</Text></View>;

  return (
    <ScrollView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.name}>{card.name}</Text>
        <Text style={styles.set}>{card.set}</Text>
        <Text style={styles.number}>{card.number}</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Preço Atual</Text>
        <Text style={styles.price}>R$ {card.price?.toFixed(2) || '—'}</Text>
        {card.priceNM && (
          <Text style={styles.priceDetail}>
            NM: R$ {card.priceNM.toFixed(2)}
          </Text>
        )}
        {card.priceUpdatedAt && (
          <Text style={styles.updated}>
            Atualizado: {new Date(card.priceUpdatedAt).toLocaleDateString('pt-BR')}
          </Text>
        )}
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Detalhes</Text>
        <Text style={styles.detail}>Quantidade: {card.quantity || 1}</Text>
        <Text style={styles.detail}>Condição: {card.condition || 'NM'}</Text>
        <Text style={styles.detail}>Idioma: {card.language || 'PT'}</Text>
        <Text style={styles.detail}>Foil: {card.foil ? 'Sim' : 'Não'}</Text>
      </View>

      {card.notes && (
        <View style={styles.section}>
          <Text style={styles.label}>Notas</Text>
          <Text style={styles.detail}>{card.notes}</Text>
        </View>
      )}

      <TouchableOpacity style={styles.deleteButton} onPress={handleDelete}>
        <Text style={styles.deleteText}>Remover da Coleção</Text>
      </TouchableOpacity>
    </ScrollView>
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
  name: { fontSize: 24, fontWeight: 'bold' },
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
  detail: { fontSize: 16, marginBottom: 8 },
  deleteButton: {
    margin: 20,
    padding: 15,
    backgroundColor: '#dc3545',
    borderRadius: 8,
    alignItems: 'center',
  },
  deleteText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
});
