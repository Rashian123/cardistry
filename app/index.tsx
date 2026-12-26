import { useRouter } from 'expo-router';
import { Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MYP_CARDS_URL } from '@/lib/prices';
import { getSetting, setSetting } from '@/lib/db';
import { useTheme } from '@/lib/theme';
import { useState } from 'react';

export default function HomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [creditTaps, setCreditTaps] = useState(0);

  const handleCreditTap = async () => {
    const next = creditTaps + 1;
    setCreditTaps(next);
    if (next >= 5) {
      await setSetting('debugUnlocked', '1').catch(() => {});
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}
    >
      <View style={styles.hero}>
        <Text style={[styles.brand, { color: colors.text }]}>Cardistry</Text>
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          Escaneie cartas Pokémon e acompanhe os preços em reais.
        </Text>
      </View>

      <TouchableOpacity
        style={[styles.scanButton, { backgroundColor: colors.primary }]}
        activeOpacity={0.85}
        onPress={() => router.push('/scan')}
        accessibilityRole="button"
        accessibilityLabel="Escanear carta"
      >
        <Text style={styles.scanButtonText}>Escanear carta</Text>
        <Text style={styles.scanButtonHint}>Aponte a câmera para a carta</Text>
      </TouchableOpacity>

      <View style={styles.grid}>
        <TouchableOpacity
          style={[styles.tile, { backgroundColor: colors.surface, borderColor: colors.border }]}
          onPress={() => router.push('/collection')}
        >
          <Text style={[styles.tileTitle, { color: colors.text }]}>Coleção</Text>
          <Text style={[styles.tileDesc, { color: colors.muted }]}>Suas cartas salvas</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tile, { backgroundColor: colors.surface, borderColor: colors.border }]}
          onPress={() => router.push('/search')}
        >
          <Text style={[styles.tileTitle, { color: colors.text }]}>Buscar</Text>
          <Text style={[styles.tileDesc, { color: colors.muted }]}>Por nome ou set</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tile, { backgroundColor: colors.surface, borderColor: colors.border }]}
          onPress={() => router.push('/manual')}
        >
          <Text style={[styles.tileTitle, { color: colors.text }]}>Manual</Text>
          <Text style={[styles.tileDesc, { color: colors.muted }]}>Adicionar à mão</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tile, { backgroundColor: colors.surface, borderColor: colors.border }]}
          onPress={() => router.push('/menu')}
        >
          <Text style={[styles.tileTitle, { color: colors.text }]}>Menu</Text>
          <Text style={[styles.tileDesc, { color: colors.muted }]}>Mais opções</Text>
        </TouchableOpacity>
      </View>

      <Text style={[styles.attribution, { color: colors.muted }]}>
        Preços por{' '}
        <Text style={[styles.link, { color: colors.primary }]} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
          MYP Cards
        </Text>
      </Text>
      <TouchableOpacity onPress={handleCreditTap} activeOpacity={0.7}>
        <Text style={[styles.credit, { color: colors.muted }]}>
          Feito por Russian Mota (2026)
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 24, gap: 20 },
  hero: { alignItems: 'center', marginBottom: 8 },
  brand: { fontSize: 34, fontWeight: '800', letterSpacing: -0.5 },
  subtitle: { fontSize: 15, marginTop: 6, textAlign: 'center', lineHeight: 21 },
  scanButton: {
    borderRadius: 18,
    paddingVertical: 22,
    paddingHorizontal: 24,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  scanButtonText: { color: '#fff', fontSize: 20, fontWeight: '800' },
  scanButtonHint: { color: 'rgba(255,255,255,0.85)', fontSize: 13, marginTop: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: {
    width: '47%',
    flexGrow: 1,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    minHeight: 90,
  },
  tileTitle: { fontSize: 17, fontWeight: '700' },
  tileDesc: { fontSize: 13, marginTop: 4 },
  attribution: { textAlign: 'center', fontSize: 12, marginTop: 12 },
  link: { textDecorationLine: 'underline' },
  credit: { textAlign: 'center', fontSize: 11, marginTop: 4 },
});
