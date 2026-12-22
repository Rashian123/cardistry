import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getSetting, setSetting } from '@/lib/db';
import {
  getMypRateLimit,
  resetMypRateLimit,
  testMypToken,
  type MypRateLimit,
  type MypTokenCheck,
} from '@/lib/mypcards';

const REQUEST_URL = 'https://mypcards.com/acesso-api/solicitar';

const ENV_TOKEN = (process.env.EXPO_PUBLIC_MYP_API_TOKEN || '').trim();

function maskToken(token: string): string {
  if (token.length <= 8) return '••••••••';
  return `${token.slice(0, 3)}••••••${token.slice(-4)}`;
}

function formatTime(ts: number): string {
  const date = new Date(ts);
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function TokenScreen() {
  const insets = useSafeAreaInsets();
  const [storedToken, setStoredToken] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState('');
  const [showDraft, setShowDraft] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
  const [rateInfo, setRateInfo] = useState<MypRateLimit | null>(() => getMypRateLimit());

  const refreshRateInfo = useCallback(() => setRateInfo(getMypRateLimit()), []);

  useEffect(() => {
    let mounted = true;
    getSetting('mypToken')
      .then((value) => {
        if (!mounted) return;
        const token = (value || '').trim();
        setStoredToken(token || null);
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setLoaded(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleTestAndSave = useCallback(async () => {
    const token = draft.trim();
    if (!token) {
      setFeedback({ kind: 'error', text: 'Cole o token pessoal antes de testar.' });
      return;
    }

    setTesting(true);
    setFeedback(null);
    try {
      const result: MypTokenCheck = await testMypToken(token);
      refreshRateInfo();
      if (result.ok) {
        await setSetting('mypToken', token);
        setStoredToken(token);
        setDraft('');
        setFeedback({
          kind: 'ok',
          text: `${result.message} Token salvo neste aparelho e já aplicado nas próximas consultas.`,
        });
      } else {
        setFeedback({ kind: 'error', text: result.message });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Falha ao testar o token no MYP Cards.',
      });
    } finally {
      setTesting(false);
    }
  }, [draft, refreshRateInfo]);

  const handleRemove = useCallback(async () => {
    setTesting(true);
    try {
      await setSetting('mypToken', '');
      setStoredToken(null);
      resetMypRateLimit();
      refreshRateInfo();
      setFeedback({
        kind: 'info',
        text: ENV_TOKEN
          ? 'Token salvo removido. O app vai usar o token definido no build (EXPO_PUBLIC_MYP_API_TOKEN).'
          : 'Token salvo removido. O app volta ao acesso anônimo (10 chamadas/min).',
      });
    } finally {
      setTesting(false);
    }
  }, [refreshRateInfo]);

  const activeSource = storedToken ? 'stored' : ENV_TOKEN ? 'env' : 'anonymous';
  const expectedLimit = activeSource === 'anonymous' ? 10 : 60;
  const currentLimit = rateInfo ? Math.min(expectedLimit, rateInfo.limit) : expectedLimit;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) + 24 }]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.statusCard}>
        <Text style={styles.statusLabel}>LIMITE ATUAL</Text>
        <Text style={styles.statusLimit}>{currentLimit} chamadas/min</Text>
        <Text style={styles.statusSource}>
          {!loaded
            ? 'Carregando...'
            : activeSource === 'stored'
              ? `Token pessoal salvo (${maskToken(storedToken || '')})`
              : activeSource === 'env'
                ? 'Token definido no build (EXPO_PUBLIC_MYP_API_TOKEN)'
                : 'Acesso anônimo — sem token pessoal'}
        </Text>
        {rateInfo ? (
          <Text style={styles.statusMeta}>
            Último retorno do MYP: limite {rateInfo.limit}
            {rateInfo.remaining !== null ? ` · restam ${rateInfo.remaining}` : ''} · {formatTime(rateInfo.updatedAt)}
          </Text>
        ) : (
          <Text style={styles.statusMeta}>Faça uma consulta ou teste o token para ver os cabeçalhos do MYP.</Text>
        )}
      </View>

      <Text style={styles.sectionTitle}>Limites do MYP Cards</Text>
      <Text style={styles.paragraph}>
        A API pública do MYP Cards permite <Text style={styles.bold}>10 chamadas por minuto sem token</Text> e{' '}
        <Text style={styles.bold}>60 chamadas por minuto com um token pessoal aprovado</Text>. O token vai no cabeçalho{' '}
        <Text style={styles.code}>X-Api-Token</Text>. O limite é contado por IP e por rota, e o app enfileira as
        consultas para não estourar.
      </Text>
      <Text style={styles.paragraph}>
        O token é pessoal e ligado à sua conta. Peça acesso em{' '}
        <Text style={styles.link} onPress={() => Linking.openURL(REQUEST_URL)}>
          mypcards.com/acesso-api/solicitar
        </Text>
        ; depois da aprovação, gere a chave no painel do MYP (ela aparece uma única vez).
      </Text>

      <Text style={styles.sectionTitle}>Token pessoal</Text>
      <TextInput
        style={styles.input}
        value={draft}
        onChangeText={setDraft}
        placeholder="Cole aqui o seu token"
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={!showDraft}
        editable={!testing}
      />
      <TouchableOpacity onPress={() => setShowDraft((value) => !value)} style={styles.showButton}>
        <Text style={styles.showButtonText}>{showDraft ? 'Ocultar token' : 'Mostrar token'}</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.primaryButton, testing && styles.disabled]}
        onPress={handleTestAndSave}
        disabled={testing}
      >
        {testing ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.primaryButtonText}>Salvar e testar token</Text>
        )}
      </TouchableOpacity>

      {storedToken ? (
        <TouchableOpacity
          style={[styles.secondaryButton, testing && styles.disabled]}
          onPress={handleRemove}
          disabled={testing}
        >
          <Text style={styles.secondaryButtonText}>Remover token salvo</Text>
        </TouchableOpacity>
      ) : null}

      {feedback ? (
        <View
          style={[
            styles.feedback,
            feedback.kind === 'ok'
              ? styles.feedbackOk
              : feedback.kind === 'error'
                ? styles.feedbackError
                : styles.feedbackInfo,
          ]}
        >
          <Text
            style={[
              styles.feedbackText,
              feedback.kind === 'ok'
                ? styles.feedbackTextOk
                : feedback.kind === 'error'
                  ? styles.feedbackTextError
                  : styles.feedbackTextInfo,
            ]}
          >
            {feedback.text}
          </Text>
        </View>
      ) : null}

      <Text style={styles.footnote}>
        O token fica salvo localmente no aparelho (SQLite) e não é enviado para nenhum servidor além do próprio MYP
        Cards.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 18 },
  statusCard: {
    backgroundColor: '#f8f9fa',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#e9ecef',
    padding: 16,
  },
  statusLabel: { fontSize: 11, fontWeight: '800', color: '#6c757d', letterSpacing: 0.8 },
  statusLimit: { fontSize: 28, fontWeight: '800', color: '#E63946', marginTop: 4 },
  statusSource: { fontSize: 14, fontWeight: '700', color: '#212529', marginTop: 6 },
  statusMeta: { fontSize: 12, color: '#6c757d', marginTop: 6, lineHeight: 17 },
  sectionTitle: { fontSize: 17, fontWeight: '800', color: '#212529', marginTop: 22, marginBottom: 8 },
  paragraph: { fontSize: 14, color: '#495057', lineHeight: 21, marginBottom: 8 },
  bold: { fontWeight: '700', color: '#212529' },
  code: { fontFamily: 'monospace', color: '#212529', fontWeight: '700' },
  link: { color: '#E63946', fontWeight: '700', textDecorationLine: 'underline' },
  input: {
    borderWidth: 1,
    borderColor: '#ced4da',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 15,
    backgroundColor: '#fff',
  },
  showButton: { alignSelf: 'flex-start', paddingVertical: 8 },
  showButtonText: { color: '#E63946', fontSize: 13, fontWeight: '700' },
  primaryButton: {
    backgroundColor: '#E63946',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 15 },
  secondaryButton: {
    marginTop: 10,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#ced4da',
  },
  secondaryButtonText: { color: '#495057', fontWeight: '700', fontSize: 14 },
  disabled: { opacity: 0.6 },
  feedback: { marginTop: 14, borderRadius: 10, padding: 12, borderWidth: 1 },
  feedbackOk: { backgroundColor: '#e7f5ec', borderColor: '#b7e4c7' },
  feedbackError: { backgroundColor: '#fff5f5', borderColor: '#ffc9c9' },
  feedbackInfo: { backgroundColor: '#f1f3f5', borderColor: '#dee2e6' },
  feedbackText: { fontSize: 13, lineHeight: 19 },
  feedbackTextOk: { color: '#1b7a3d' },
  feedbackTextError: { color: '#c92a2a' },
  feedbackTextInfo: { color: '#495057' },
  footnote: { fontSize: 12, color: '#adb5bd', marginTop: 20, lineHeight: 17 },
});
