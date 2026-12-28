import * as Haptics from 'expo-haptics';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { normalizeEditionCode, parseCardNumber } from '@/lib/card-number';
import { addToCollection, getSetting, recordPriceHistory } from '@/lib/db';
import type { CardStage } from '@/lib/ocr';
import { enqueuePriceUpdate, subscribePriceUpdates } from '@/lib/price-updates';
import { fetchPrice, MYP_CARDS_URL } from '@/lib/prices';
import { checkCardInTcgdex, tcgdexPreviewImage } from '@/lib/tcgdex';

const VALID_STAGES = new Set(['basic', 'stage1', 'stage2']);

function formatBRL(value?: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `R$ ${value.toFixed(2).replace('.', ',')}`;
}

type LastAdded = {
  cardId: string;
  name: string;
  number: string;
  price: number | null;
  image: string | null;
  loadingPrice: boolean;
};

// Keep in sync with app/index.tsx's CONFIDENCE_FAST_PATH.
const CONFIDENCE_FAST_PATH = 60;

export default function ManualAddScreen() {
  const params = useLocalSearchParams<{
    name?: string;
    number?: string;
    edition?: string;
    captured?: string;
    hp?: string;
    stage?: string;
    evolveFrom?: string;
  }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const busyRef = useRef(false);

  useEffect(() => {
    getSetting('defaultCollectionId').then((v) => { defaultCollectionRef.current = v || null; }).catch(() => {});
  }, []);
  const defaultCollectionRef = useRef<string | null>(null);

  const [cardName, setCardName] = useState(() => (typeof params.name === 'string' ? params.name : ''));
  const [cardNumber, setCardNumber] = useState(() => (typeof params.number === 'string' ? params.number : ''));
  const [cardEdition, setCardEdition] = useState(() => (typeof params.edition === 'string' ? params.edition : ''));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(() =>
    params.captured === '1'
      ? 'Dados lidos da câmera. Confira o nome, o número e a edição (se aparecer) e toque em "Buscar preço e adicionar".'
      : null
  );
  const [lastAdded, setLastAdded] = useState<LastAdded | null>(null);
  const lastAddedCardIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof params.name === 'string') setCardName(params.name);
    if (typeof params.number === 'string') setCardNumber(params.number);
    if (typeof params.edition === 'string') setCardEdition(params.edition);
  }, [params.name, params.number, params.edition]);

  // The card is saved first; when the queued MYP price request completes, update the box.
  useEffect(
    () =>
      subscribePriceUpdates(({ cardId, result }) => {
        if (!lastAddedCardIdRef.current || lastAddedCardIdRef.current !== cardId) return;
        if (result.status === 'ok') {
          const data = result.data;
          const price = data.minPrice ?? null;
          setLastAdded((prev) =>
            prev && prev.cardId === cardId
              ? {
                  ...prev,
                  name: data.card?.namePt || data.card?.name || prev.name,
                  price,
                  image: data.card?.image || prev.image,
                  loadingPrice: false,
                }
              : prev
          );
          setMessage(
            data.stale
              ? 'MYP Cards offline — usei o último preço salvo em cache. Carta adicionada!'
              : price == null
                ? 'Carta adicionada à coleção (sem estoque no MYP Cards agora).'
                : 'Carta adicionada à coleção! Preço atualizado.'
          );
        } else {
          setLastAdded((prev) => (prev && prev.cardId === cardId ? { ...prev, loadingPrice: false } : prev));
          setMessage('Carta adicionada à coleção, mas não consegui buscar o preço agora. Atualize o preço na tela da carta depois.');
        }
      }),
    []
  );

  const handleAdd = async () => {
    if (busyRef.current) return;
    const name = cardName.trim();
    const number = cardNumber.trim();
    const edition = cardEdition.trim();

    if (!name || !number) {
      setMessage('Informe o nome e o número da carta (ex.: Charizard, 4/102 ou 098/∞).');
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setLastAdded(null);
    lastAddedCardIdRef.current = null;
    setMessage('Verificando carta...');

    try {
      // 1) Free TCGdex catalog check. A hit validates the card and gives us the set; a
      //    miss/hiccup is only a hint (TCGdex can lag behind new MYP releases). The
      //    structured fields captured from the camera (if any) score the match for free.
      const hp = typeof params.hp === 'string' && params.hp ? Number(params.hp) : null;
      const stage: CardStage =
        typeof params.stage === 'string' && VALID_STAGES.has(params.stage) ? (params.stage as CardStage) : null;
      const evolveFrom = typeof params.evolveFrom === 'string' && params.evolveFrom ? params.evolveFrom : null;
      const check = await checkCardInTcgdex(name, number, edition, { hp, stage, evolveFrom });

      // 2) Confirmed in TCGdex with a confident match: add now, fetch MYP price in the
      //    background queue — the fast path.
      if (check.status === 'found' && check.confidence >= CONFIDENCE_FAST_PATH) {
        const storedName = check.card.name || name;
        const storedNumber = check.correctedNumber || parseCardNumber(number)?.display || number;
        const editionCode = check.card.setMypCode || normalizeEditionCode(edition) || '';
        const image = tcgdexPreviewImage(check.card);
        const cardId = await addToCollection({
          name: storedName,
          number: storedNumber,
          set: editionCode || check.card.setName || '—',
          collectionId: defaultCollectionRef.current,
          image: image || undefined,
        });
        lastAddedCardIdRef.current = cardId;
        setLastAdded({ cardId, name: storedName, number: storedNumber, price: null, image, loadingPrice: true });
        setMessage('Carta adicionada! Buscando preço no MYP Cards...');
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        void enqueuePriceUpdate(cardId, {
          name: check.card.name || name,
          number: storedNumber,
          edition: editionCode || undefined,
        });
        return;
      }

      // 3) TCGdex matched something but the structured fields (name/HP/stage/evolves-from)
      //    disagree with it — possibly the wrong number/print. Skip the fast path and let
      //    MYP Cards confirm (a suspect name mismatch shouldn't force a code lookup with
      //    the wrong catalog set).
      setMessage('Consultando preço no MYP Cards...');
      const nameMismatch = check.status === 'found' && check.mismatches.some((m) => m.startsWith('name '));
      const editionCode =
        check.status === 'found' && !nameMismatch
          ? check.card.setMypCode || normalizeEditionCode(edition) || ''
          : normalizeEditionCode(edition) || '';
      // 4) TCGdex could not confirm it (unmapped edition / new release / offline):
      //    MYP Cards remains the final authority — skip the duplicate catalog lookup.
      const result = await fetchPrice(name, number, editionCode || edition, {
        skipTcgdexCheck: true,
        preferCodeLookup: check.status === 'found' && !nameMismatch,
      });
      if (result.status === 'error') {
        setMessage(result.message);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        return;
      }

      const data = result.data;
      const card = data.card;
      const storedName = card?.namePt || card?.name || name;
      const storedNumber = card?.number || parseCardNumber(number)?.display || number;

      const cardId = await addToCollection({
        name: storedName,
        number: storedNumber,
        set: card?.edition || '—',
        collectionId: defaultCollectionRef.current,
        price: data.minPrice ?? undefined,
        priceNM: data.minNM ?? undefined,
        priceUpdatedAt: new Date().toISOString(),
        image: card?.image || undefined,
        mypLink: card?.link || undefined,
      });
      if (data.minPrice != null) {
        await recordPriceHistory(cardId, data.minPrice, data.minNM ?? undefined);
      }

      lastAddedCardIdRef.current = cardId;
      setLastAdded({
        cardId,
        name: storedName,
        number: storedNumber,
        price: data.minPrice ?? null,
        image: card?.image || null,
        loadingPrice: false,
      });
      setMessage(
        data.stale
          ? 'MYP Cards offline — usei o último preço salvo em cache. Carta adicionada!'
          : data.minPrice == null
            ? 'Carta adicionada à coleção (sem estoque no MYP Cards agora).'
            : 'Carta adicionada à coleção!'
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Erro ao adicionar a carta');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) + 24 }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.title}>Adicionar ao inventário</Text>
        <Text style={styles.subtitle}>
          Adicione cartas ao seu inventário digitando os dados. Para cartas sem total (ex.: 098/∞), informe também a
          edição impressa na carta (ex.: MEP). Se preferir, use o Escaneamento Premium na câmera.
        </Text>

        <Text style={styles.label}>Nome da carta</Text>
        <TextInput
          style={styles.input}
          value={cardName}
          onChangeText={setCardName}
          placeholder="Ex.: Charizard"
          autoCapitalize="words"
          autoCorrect={false}
          editable={!busy}
        />

        <Text style={styles.label}>Número da carta</Text>
        <TextInput
          style={styles.input}
          value={cardNumber}
          onChangeText={setCardNumber}
          placeholder="Ex.: 004/102 ou 098/∞"
          autoCapitalize="characters"
          autoCorrect={false}
          editable={!busy}
        />

        <Text style={styles.label}>Edição / set (opcional)</Text>
        <TextInput
          style={styles.input}
          value={cardEdition}
          onChangeText={setCardEdition}
          placeholder="Ex.: MEP"
          autoCapitalize="characters"
          autoCorrect={false}
          editable={!busy}
          onSubmitEditing={handleAdd}
          returnKeyType="done"
        />
        <Text style={styles.hint}>
          Código impresso na parte de baixo da carta (ex.: MEP, SVP, SWSHP). Ajuda a achar cartas sem total como
          098/∞.
        </Text>

        <TouchableOpacity
          style={[styles.primaryButton, busy && styles.disabled]}
          onPress={handleAdd}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.primaryButtonText}>Buscar preço e adicionar</Text>
          )}
        </TouchableOpacity>

        {message && <Text style={styles.message}>{message}</Text>}

        {lastAdded && (
          <View>
            <View style={styles.success}>
              {lastAdded.image ? (
                <Image source={{ uri: lastAdded.image }} style={styles.successImage} resizeMode="contain" />
              ) : null}
              <View style={styles.successInfo}>
                <Text style={styles.successTitle}>✓ {lastAdded.name}</Text>
                <Text style={styles.successText}>
                  {lastAdded.number} • {lastAdded.loadingPrice ? 'buscando preço…' : formatBRL(lastAdded.price)}
                </Text>
              </View>
            </View>
            <TouchableOpacity style={styles.secondaryButton} onPress={() => router.push('/collection')}>
              <Text style={styles.secondaryButtonText}>Ver meu inventário</Text>
            </TouchableOpacity>
          </View>
        )}

        <Text style={styles.attribution}>
          Preços por{' '}
          <Text style={styles.link} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
            MYP Cards
          </Text>
        </Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  content: { padding: 18 },
  title: { fontSize: 24, fontWeight: '800', color: '#212529' },
  subtitle: { fontSize: 14, color: '#6c757d', marginTop: 6, marginBottom: 20, lineHeight: 20 },
  label: { fontSize: 12, fontWeight: 'bold', color: '#6c757d', textTransform: 'uppercase', marginBottom: 6, marginTop: 4 },
  input: {
    borderWidth: 1,
    borderColor: '#ced4da',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 16,
    marginBottom: 12,
    backgroundColor: '#fff',
  },
  primaryButton: {
    backgroundColor: '#E63946',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 15 },
  disabled: { opacity: 0.6 },
  hint: { fontSize: 12, color: '#6c757d', marginTop: -6, marginBottom: 12, lineHeight: 17 },
  message: { marginTop: 14, color: '#495057', textAlign: 'center', lineHeight: 20 },
  success: {
    marginTop: 16,
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#e7f5ec',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  successImage: { width: 46, height: 64, borderRadius: 4, backgroundColor: '#fff' },
  successInfo: { flex: 1 },
  successTitle: { fontWeight: 'bold', fontSize: 16, color: '#1b7a3d' },
  successText: { color: '#1b7a3d', marginTop: 2 },
  secondaryButton: {
    marginTop: 10,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#1b7a3d',
  },
  secondaryButtonText: { color: '#1b7a3d', fontWeight: '700', fontSize: 14 },
  attribution: { marginTop: 28, textAlign: 'center', color: '#adb5bd', fontSize: 12 },
  link: { color: '#E63946', textDecorationLine: 'underline' },
});
