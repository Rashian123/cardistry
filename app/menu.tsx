import { useRouter } from 'expo-router';
import { Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MYP_CARDS_URL } from '@/lib/prices';

const MENU_ITEMS = [
  {
    route: '/manual' as const,
    title: 'Adicionar manualmente',
    description: 'Digite o nome e o número da carta e busque o preço no MYP Cards.',
    badge: '✎',
  },
  {
    route: '/collection' as const,
    title: 'Minha coleção',
    description: 'Veja as cartas salvas, quantidades e o valor total.',
    badge: '▦',
  },
  {
    route: '/search' as const,
    title: 'Buscar carta',
    description: 'Procure pelo nome completo ou por set + número (ex.: MEP 098).',
    badge: '🔍',
  },
  {
    route: '/token' as const,
    title: 'Token e limites da API',
    description: 'Veja quantas chamadas/minuto o app está usando e salve seu token pessoal (60/min).',
    badge: '🔑',
  },
  {
    route: '/debug-video' as const,
    title: 'Vídeo de teste (debug)',
    description: 'Use um vídeo gravado como se fosse a câmera, para testar o scan sem cartas na mão.',
    badge: '▶',
  },
  {
    route: '/debug-gabarito' as const,
    title: 'Teste do gabarito (debug)',
    description: 'Toca o vídeo de teste, identifica as cartas e compara com o gabarito até bater.',
    badge: '✓',
  },
];

export default function MenuScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) + 24 }]}
    >
      <Text style={styles.brand}>Cardistry</Text>
      <Text style={styles.subtitle}>Escaneie cartas Pokémon e acompanhe os preços em reais.</Text>

      <View style={styles.list}>
        {MENU_ITEMS.map((item) => (
          <TouchableOpacity
            key={item.route}
            style={styles.item}
            activeOpacity={0.75}
            onPress={() => router.push(item.route)}
          >
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{item.badge}</Text>
            </View>
            <View style={styles.itemInfo}>
              <Text style={styles.itemTitle}>{item.title}</Text>
              <Text style={styles.itemDescription}>{item.description}</Text>
            </View>
            <Text style={styles.chevron}>›</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={styles.attribution}>
        Preços por{' '}
        <Text style={styles.link} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
          MYP Cards
        </Text>
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 20 },
  brand: { fontSize: 30, fontWeight: '800', color: '#212529' },
  subtitle: { fontSize: 15, color: '#6c757d', marginTop: 6, marginBottom: 24, lineHeight: 21 },
  list: { gap: 12 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: '#f8f9fa',
    borderWidth: 1,
    borderColor: '#e9ecef',
    borderRadius: 14,
    padding: 16,
  },
  badge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#fdecee',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { fontSize: 20, fontWeight: '700', color: '#E63946' },
  itemInfo: { flex: 1 },
  itemTitle: { fontSize: 17, fontWeight: '700', color: '#212529' },
  itemDescription: { fontSize: 13, color: '#6c757d', marginTop: 4, lineHeight: 18 },
  chevron: { fontSize: 28, color: '#adb5bd', fontWeight: '300', marginLeft: 2 },
  attribution: { marginTop: 32, textAlign: 'center', color: '#adb5bd', fontSize: 12 },
  link: { color: '#E63946', textDecorationLine: 'underline' },
});
