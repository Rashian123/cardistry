import { useEffect, useState } from 'react';
import { MaterialIcons } from '@expo/vector-icons';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Directory } from 'expo-file-system';
import type { Card } from '@/lib/db';
import { buildLigaPokemonCsv, ligaExportFilename } from '@/lib/liga-export';
import { useTheme } from '@/lib/theme';
import { isAdsAvailable, showRewardedAd } from '@/lib/ads';

const ADS_AVAILABLE = isAdsAvailable();
type ExportPhase = 'idle' | 'ad' | 'export';

type Props = {
  visible: boolean;
  collectionName: string;
  cards: Card[];
  onClose: () => void;
};

const DISCLAIMER =
  'Este aplicativo não tem como medir o estado real de conservação ou deterioração das cartas (riscos, amassados, desgaste, umidade etc.). Por isso, todas as cartas são exportadas como NM (Near Mint), e a responsabilidade pela avaliação e classificação da condição de cada carta é inteiramente do usuário.\n\n' +
  'Os dados de preço e catálogo são apenas uma referência e podem estar desatualizados ou incorretos. O aplicativo não se responsabiliza por negociações, vendas, compras, importações, perdas, prejuízos, bloqueios ou qualquer outro problema que possa acontecer fora dele, inclusive em plataformas de terceiros como LigaPokémon e MYP Cards. Confira o arquivo gerado antes de utilizá-lo.';

export default function ExportInventoryModal({ visible, collectionName, cards, onClose }: Props) {
  const { colors } = useTheme();
  const [phase, setPhase] = useState<ExportPhase>('idle');
  const exporting = phase !== 'idle';

  useEffect(() => {
    if (!visible) setPhase('idle');
  }, [visible]);

  const exportToLigaPokemon = async () => {
    if (exporting) return;
    if (Platform.OS === 'web') {
      Alert.alert('Exportar inventário', 'A exportação de arquivo está disponível apenas no aplicativo (Android/iOS).');
      return;
    }
    if (cards.length === 0) {
      Alert.alert('Coleção vazia', 'Adicione cartas a esta coleção antes de exportar.');
      return;
    }

    let adSkipped = false;
    if (ADS_AVAILABLE) {
      setPhase('ad');
      let adResult: Awaited<ReturnType<typeof showRewardedAd>>;
      try {
        adResult = await showRewardedAd('export');
      } catch {
        adResult = 'error';
      }
      if (adResult === 'dismissed') {
        setPhase('idle');
        Alert.alert('Anúncio não concluído', 'Assista ao anúncio até o fim para exportar o CSV da coleção.');
        return;
      }
      // 'error'/'unavailable': the ad could not be shown, so the export is released without one.
      adSkipped = adResult !== 'rewarded';
    }

    setPhase('export');
    try {
      const csv = buildLigaPokemonCsv(cards);
      const filename = ligaExportFilename(collectionName);
      const directory = await Directory.pickDirectoryAsync();
      const file = directory.createFile(filename, 'text/csv');
      await file.write(csv);
      setPhase('idle');
      onClose();
      const withoutPrice = cards.filter((c) => {
        const price = Number(c.price ?? c.priceNM);
        return !Number.isFinite(price) || price <= 0;
      }).length;
      Alert.alert(
        'Inventário exportado',
        `Arquivo "${filename}" salvo com ${cards.length} carta(s) como NM.` +
          (adSkipped ? '\n\nO anúncio não estava disponível agora, então a exportação foi liberada sem ele.' : '') +
          (withoutPrice > 0
            ? `\n\n${withoutPrice} carta(s) sem preço ficaram com a coluna Preço em branco.`
            : '')
      );
    } catch (err) {
      setPhase('idle');
      const message = err instanceof Error ? err.message : String(err ?? '');
      if (/cancel/i.test(message)) return;
      Alert.alert('Não foi possível exportar', message || 'Tente novamente.');
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.headerRow}>
            <Text style={[styles.title, { color: colors.text }]}>Exportar inventário</Text>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <MaterialIcons name="close" size={22} color={colors.muted} />
            </TouchableOpacity>
          </View>
          <Text style={[styles.subtitle, { color: colors.muted }]} numberOfLines={2}>
            {collectionName} • {cards.length} carta(s)
          </Text>

          <ScrollView style={styles.disclaimerBox} contentContainerStyle={styles.disclaimerContent}>
            <View style={[styles.disclaimerInner, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <View style={styles.warningRow}>
                <MaterialIcons name="info-outline" size={18} color={colors.premium} />
                <Text style={[styles.disclaimerTitle, { color: colors.text }]}>Aviso importante</Text>
              </View>
              <Text style={[styles.disclaimerText, { color: colors.muted }]}>{DISCLAIMER}</Text>
            </View>
          </ScrollView>

          <TouchableOpacity
            style={[styles.primaryButton, { backgroundColor: colors.primary, opacity: exporting ? 0.7 : 1 }]}
            onPress={() => void exportToLigaPokemon()}
            disabled={exporting}
            accessibilityRole="button"
            accessibilityLabel="Exportar para LigaPokémon"
          >
            {exporting ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <MaterialIcons name="file-download" size={20} color="#FFFFFF" />
            )}
            <Text style={styles.primaryButtonText}>
              {phase === 'ad'
                ? 'Carregando anúncio…'
                : phase === 'export'
                  ? 'Exportando…'
                  : 'Exportar para LigaPokémon'}
            </Text>
          </TouchableOpacity>

          <View style={[styles.secondaryButton, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <MaterialIcons name="hourglass-empty" size={20} color={colors.muted} />
            <View style={styles.secondaryInfo}>
              <Text style={[styles.secondaryButtonText, { color: colors.muted }]}>Exportar para MYPCards</Text>
              <Text style={[styles.secondaryHint, { color: colors.muted }]}>EM BREVE — ainda não funciona</Text>
            </View>
          </View>

          <TouchableOpacity style={styles.cancelButton} onPress={onClose} disabled={exporting}>
            <Text style={[styles.cancelText, { color: colors.muted }]}>Fechar</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    maxHeight: '90%',
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 20, fontWeight: '800' },
  subtitle: { fontSize: 13, marginTop: 4, marginBottom: 12 },
  disclaimerBox: { maxHeight: 240 },
  disclaimerContent: { paddingBottom: 6 },
  disclaimerInner: { borderWidth: 1, borderRadius: 12, padding: 12 },
  warningRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  disclaimerTitle: { fontSize: 14, fontWeight: '800' },
  disclaimerText: { fontSize: 12.5, lineHeight: 18 },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 13,
    marginTop: 14,
  },
  primaryButtonText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
    marginTop: 10,
    opacity: 0.6,
  },
  secondaryInfo: { flex: 1 },
  secondaryButtonText: { fontSize: 15, fontWeight: '800' },
  secondaryHint: { fontSize: 11, fontWeight: '700', marginTop: 1 },
  cancelButton: { alignItems: 'center', paddingVertical: 12, marginTop: 4 },
  cancelText: { fontSize: 14, fontWeight: '700' },
});
