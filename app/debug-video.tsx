import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getSetting, setSetting } from '@/lib/db';
import { isCardScannerAvailable, pickVideoFile } from '@/lib/scanner';

// Settings read by the scan screen (app/index.tsx): `debugVideoUri` remembers the last
// picked video, `debugVideoActive` = '1' switches the scan screen to video mode.
const VIDEO_SETTING_KEY = 'debugVideoUri';
const VIDEO_ACTIVE_KEY = 'debugVideoActive';
const MYP_CARDS_URL = 'https://mypcards.com';

function fileNameFromUri(uri: string): string {
  const last = uri.split('/').pop() || uri;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export default function DebugVideoScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const scannerAvailable = isCardScannerAvailable();
  const [uri, setUri] = useState('');
  const [loading, setLoading] = useState(true);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [active, setActive] = useState(false);

  useEffect(() => {
    let mounted = true;
    Promise.all([getSetting(VIDEO_SETTING_KEY), getSetting(VIDEO_ACTIVE_KEY)])
      .then(([uriValue, activeValue]) => {
        if (!mounted) return;
        setUri((uriValue || '').trim());
        setActive(activeValue === '1');
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handlePick = useCallback(async () => {
    if (picking) return;
    setPicking(true);
    setError(null);
    try {
      const picked = await pickVideoFile();
      if (picked) {
        await setSetting(VIDEO_SETTING_KEY, picked);
        setUri(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível abrir o seletor de vídeos.');
    } finally {
      setPicking(false);
    }
  }, [picking]);

  const handleStart = useCallback(async () => {
    if (!uri) return;
    await setSetting(VIDEO_SETTING_KEY, uri);
    await setSetting(VIDEO_ACTIVE_KEY, '1');
    setActive(true);
    router.dismissTo('/');
  }, [router, uri]);

  const handleUseCamera = useCallback(async () => {
    await setSetting(VIDEO_ACTIVE_KEY, '0');
    setActive(false);
    router.dismissTo('/');
  }, [router]);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) + 24 }]}
    >
      <Text style={styles.title}>Vídeo de teste</Text>
      <Text style={styles.subtitle}>
        Escolha um vídeo gravado. A tela de scan toca o vídeo em tempo real (1x, como se a câmera estivesse vendo o
        vídeo) e amostra quadros para o OCR no mesmo ritmo e com os mesmos passes da câmera: um OCR por vez, quadros
        descartados enquanto o OCR está ocupado e o mesmo recorte de metadados.
      </Text>

      {!scannerAvailable ? (
        <View style={styles.warning}>
          <Text style={styles.warningText}>
            O módulo nativo de OCR não está disponível neste build. Use o APK de preview/dev build para o modo vídeo.
          </Text>
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.label}>Vídeo selecionado</Text>
        {loading ? (
          <ActivityIndicator color="#E63946" />
        ) : uri ? (
          <>
            <Text style={styles.fileName}>{fileNameFromUri(uri)}</Text>
            <Text style={styles.uri} numberOfLines={2}>
              {uri}
            </Text>
            <Text style={styles.modeBadge}>
              {active ? 'Modo vídeo ativo na tela de scan' : 'Modo câmera ativo na tela de scan'}
            </Text>
          </>
        ) : (
          <Text style={styles.empty}>Nenhum vídeo selecionado (a câmera normal será usada).</Text>
        )}
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <TouchableOpacity
        style={[styles.button, styles.secondaryButton, picking && styles.disabled]}
        onPress={handlePick}
        disabled={picking || !scannerAvailable}
      >
        {picking ? (
          <ActivityIndicator color="#E63946" />
        ) : (
          <Text style={styles.secondaryButtonText}>Escolher vídeo da galeria / arquivos</Text>
        )}
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.button, (!uri || !scannerAvailable) && styles.disabled]}
        onPress={handleStart}
        disabled={!uri || !scannerAvailable}
      >
        <Text style={styles.buttonText}>Usar este vídeo na tela de scan</Text>
      </TouchableOpacity>

      <TouchableOpacity style={[styles.button, styles.secondaryButton]} onPress={handleUseCamera}>
        <Text style={styles.secondaryButtonText}>Usar a câmera normal</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.button, styles.secondaryButton]}
        onPress={() => router.push('/debug-gabarito')}
      >
        <Text style={styles.secondaryButtonText}>Testar vídeo contra o gabarito</Text>
      </TouchableOpacity>

      <View style={styles.tips}>
        <Text style={styles.tipsTitle}>Dicas</Text>
        <Text style={styles.tipsText}>
          • Na tela de scan o vídeo toca em tempo real (1x) e o OCR analisa os quadros no mesmo ritmo da câmera
          (120 ms entre leituras, descartando quadros enquanto OCR está ocupado — sem câmera lenta nem recorte
          especial).
        </Text>
        <Text style={styles.tipsText}>
          • O pop-in, a coleção, o TCGdex e o MYP Cards funcionam normalmente. As cartas adicionadas vão para a sua
          coleção — cancele pelo × do pop-in se for só teste.
        </Text>
        <Text style={styles.tipsText}>
          • Para copiar um vídeo do computador: adb push test/example.mp4 /sdcard/Download/
        </Text>
        <Text style={styles.tipsText}>
          • No modo manual (AUTO desligado), o botão Capturar lê o próximo quadro do vídeo.
        </Text>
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
  title: { fontSize: 24, fontWeight: '800', color: '#212529' },
  subtitle: { fontSize: 14, color: '#6c757d', marginTop: 6, marginBottom: 18, lineHeight: 20 },
  warning: {
    backgroundColor: '#fff4e6',
    borderColor: '#ffd8a8',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  warningText: { color: '#a35b00', fontSize: 13, lineHeight: 18 },
  card: {
    backgroundColor: '#f8f9fa',
    borderColor: '#e9ecef',
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
    gap: 6,
  },
  label: { fontSize: 12, fontWeight: '700', color: '#6c757d', textTransform: 'uppercase', letterSpacing: 0.4 },
  fileName: { fontSize: 16, fontWeight: '700', color: '#212529' },
  uri: { fontSize: 11, color: '#868e96' },
  modeBadge: { fontSize: 12, fontWeight: '700', color: '#E63946' },
  empty: { fontSize: 14, color: '#868e96' },
  error: { color: '#c92a2a', fontSize: 13, marginBottom: 10 },
  button: {
    backgroundColor: '#E63946',
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    marginBottom: 10,
  },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  secondaryButton: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#E63946' },
  secondaryButtonText: { color: '#E63946', fontWeight: '700', fontSize: 15 },
  disabled: { opacity: 0.45 },
  tips: { marginTop: 12, gap: 6 },
  tipsTitle: { fontSize: 13, fontWeight: '700', color: '#495057' },
  tipsText: { fontSize: 12, color: '#6c757d', lineHeight: 18 },
  attribution: { marginTop: 24, textAlign: 'center', color: '#adb5bd', fontSize: 12 },
  link: { color: '#E63946', textDecorationLine: 'underline' },
});
