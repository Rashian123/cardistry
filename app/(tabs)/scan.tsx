import * as Haptics from 'expo-haptics';
import { useCameraPermissions } from 'expo-camera';
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialIcons } from '@expo/vector-icons';
import { normalizeEditionCode, normalizeKey, parseCardNumber } from '@/lib/card-number';
import { addToCollection, getSetting, recordPriceHistory, setSetting, undoAddToCollection } from '@/lib/db';
import { getCachedUsdBrlRate, getUsdBrlRate, usdToBrl } from '@/lib/exchange';
import { parseCardLines } from '@/lib/ocr';
import { enqueuePriceUpdate } from '@/lib/price-updates';
import { fetchPrice, getCachedMypPrice, MYP_CARDS_URL, type PriceData } from '@/lib/prices';
import { CardScanTracker, type ScanCandidate } from '@/lib/scan-engine';
import { checkCardInTcgdex, tcgdexPreviewImage } from '@/lib/tcgdex';
import { useTheme } from '@/lib/theme';
import {
  getCardScannerView,
  isCardScannerAvailable,
  type CardScannerHandle,
  type ScanFrame,
  type VisualResult,
} from '@/lib/scanner';
import {
  parseVisualLabel,
  resolveVisualLabel,
  visualRecognition,
  VISUAL_FEED_FLOOR,
  type VisualCardCandidate,
} from '@/lib/visual';
import { PREMIUM_FEATURE_NAME } from '@/lib/brand';
import { isAdsAvailable, showRewardedAd } from '@/lib/ads';

// A TCGdex match is trusted immediately (fast path) when its confidence score — hp/stage/
// evolveFrom cross-checked against the OCR reading, all for free — is at least this. Lower
// scores mean a clear structured mismatch (likely a misread number/print), so we fall back
// to the slower MYP confirmation instead of trusting the match blindly.
const CONFIDENCE_FAST_PATH = 60;

// Popup notes: the "carta adicionada" popup only shows the instant USD->BRL estimate
// (TCGdex market price x daily rate); the authoritative MYP Cards price is fetched in the
// background and shown later in the collection/card screens.
const NOTE_ESTIMATING = 'Calculando estimativa em R$ (câmbio USD)...';
const NOTE_USD_ESTIMATE = 'Estimativa em R$ (câmbio USD) — preço MYP Cards na coleção.';
const NOTE_NO_USD_ESTIMATE = 'Sem estimativa em USD — preço MYP Cards na coleção.';

const SCANNER_AVAILABLE = isCardScannerAvailable();
const ScannerView = getCardScannerView();
const ADS_AVAILABLE = isAdsAvailable();

function formatBRL(value?: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `R$ ${value.toFixed(2).replace('.', ',')}`;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

// One popup per physical card presentation: once a card is handled (added or being
// confirmed by MYP), any later OCR/visual reading of the same card while it remains in
// view is ignored — even if the OCR title/number varies slightly between frames.
const HANDLED_CARD_LEAVE_MS = 2000;

type HandledAlias = { name?: string | null; number?: string | null; edition?: string | null };

type HandledCard = {
  id: string;
  canonicalKey: string | null;
  nameKeys: Set<string>;
  baseNumbers: Set<string>;
  editions: Set<string>;
  lastSeenAt: number;
  pending: boolean;
};

function canonicalBaseNumber(canonical: string): string {
  const slash = canonical.indexOf('/');
  if (slash >= 0) return canonical.slice(0, slash);
  const match = canonical.match(/^([a-z]+)?(\d+)$/);
  if (match) return `${match[1] ?? ''}${match[2]}`;
  return canonical;
}

function baseNumbersClose(a: string, b: string): boolean {
  if (a === b) return true;
  const digitsA = a.replace(/^[a-z]+/i, '');
  const digitsB = b.replace(/^[a-z]+/i, '');
  if (!/^\d+$/.test(digitsA) || !/^\d+$/.test(digitsB)) return false;
  const width = Math.max(digitsA.length, digitsB.length);
  const pa = digitsA.padStart(width, '0');
  const pb = digitsB.padStart(width, '0');
  let diff = 0;
  for (let i = 0; i < width; i += 1) {
    if (pa[i] !== pb[i]) diff += 1;
    if (diff > 1) return false;
  }
  return diff === 1;
}

function addHandledAlias(entry: HandledCard, alias: HandledAlias): void {
  if (alias.name) {
    const nameKey = normalizeKey(alias.name);
    if (nameKey) entry.nameKeys.add(nameKey);
  }
  if (alias.number) {
    const parsed = parseCardNumber(alias.number);
    const canonical = parsed?.canonical ?? alias.number.trim().toLowerCase();
    if (canonical) entry.baseNumbers.add(canonicalBaseNumber(canonical));
  }
  if (alias.edition) {
    const edition = normalizeEditionCode(alias.edition);
    if (edition) entry.editions.add(edition);
  }
}

function editionsCompatibleForHandled(a: string, b: string): boolean {
  if (!a || !b) return true;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  // One-character OCR slip (e.g. "DR" vs "DLR"), but never a digit change (SV1 vs SV2).
  if (Math.abs(a.length - b.length) === 1) {
    const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
    let i = 0;
    for (const ch of longer) {
      if (i < shorter.length && ch === shorter[i]) i += 1;
    }
    if (i === shorter.length) return true;
  }
  return false;
}

function handledEditionCompatible(entry: HandledCard, edition?: string | null): boolean {
  const target = normalizeEditionCode(edition);
  if (!target) return true;
  if (entry.editions.size === 0) return true;
  for (const known of entry.editions) {
    if (editionsCompatibleForHandled(known, target)) return true;
  }
  return false;
}

function handledMatchesIdentity(
  entry: HandledCard,
  identity: { nameKey?: string | null; numberKey?: string | null; edition?: string | null },
  now: number
): boolean {
  if (now - entry.lastSeenAt > HANDLED_CARD_LEAVE_MS) return false;
  const base = identity.numberKey ? canonicalBaseNumber(identity.numberKey) : null;
  const numberMatch = Boolean(base && [...entry.baseNumbers].some((known) => baseNumbersClose(known, base)));
  const nameMatch = Boolean(identity.nameKey && entry.nameKeys.has(identity.nameKey));
  // Same name + same collector number while still in view is the same physical card, even
  // if the tiny printed set code was read differently on that frame.
  if (nameMatch && (numberMatch || !base || entry.baseNumbers.size === 0)) return true;
  if (numberMatch) return handledEditionCompatible(entry, identity.edition);
  return false;
}

type BusyState = 'idle' | 'reading' | 'pricing';

type LastAdded = {
  cardId: string;
  name: string;
  number: string;
  price: number | null;
  pricePending: boolean;
  image: string | null;
  note: string | null;
};

export default function ScanScreen() {
  const isFocused = useIsFocused();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const scannerRef = useRef<CardScannerHandle>(null);
  const [tracker] = useState(() => new CardScanTracker());

  const busyRef = useRef<BusyState>('idle');
  const autoScanRef = useRef(true);
  const defaultCollectionRef = useRef<string | null>(null);

  const [busy, setBusy] = useState<BusyState>('idle');
  const [autoScan, setAutoScan] = useState(true);
  const [autoScanLoaded, setAutoScanLoaded] = useState(false);
  const [torch, setTorch] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraStatus, setCameraStatus] = useState('');
  const [slowOpening, setSlowOpening] = useState(false);
  const [scannerKey, setScannerKey] = useState(0);

  const [message, setMessage] = useState<string | null>(null);
  const [scanHint, setScanHint] = useState<string | null>(null);
  const scanHintRef = useRef<string | null>(null);
  const [lastAdded, setLastAdded] = useState<LastAdded | null>(null);
  const [popupKey, setPopupKey] = useState(0);
  const popupTokenRef = useRef(0);
  const popAnim = useRef(new Animated.Value(0)).current;
  const cancelingRef = useRef(false);
  const visualLogRef = useRef<{ label: string; at: number } | null>(null);
  const handledCardsRef = useRef<Map<string, HandledCard>>(new Map());
  const handledSeqRef = useRef(0);
  // Active scanning clock: advances only while the scanner is idle and frames are being
  // processed. Pausing it during a lookup (busy) ensures a card held in front of the camera
  // is never "forgotten" just because TCGdex/DB work took longer than the leave timeout.
  const scanClockRef = useRef({ value: 0, last: Date.now(), running: true });
  const scanNow = useCallback((): number => {
    const clock = scanClockRef.current;
    if (clock.running) {
      const wall = Date.now();
      clock.value += Math.max(0, wall - clock.last);
      clock.last = wall;
    }
    return clock.value;
  }, []);
  const pauseScanClock = useCallback((): void => {
    scanNow();
    scanClockRef.current.running = false;
  }, [scanNow]);
  const resumeScanClock = useCallback((): void => {
    scanClockRef.current.last = Date.now();
    scanClockRef.current.running = true;
  }, []);
  const resetScanClock = useCallback((): void => {
    scanClockRef.current = { value: 0, last: Date.now(), running: true };
  }, []);

  // Debug-video mode: when a video URI is saved in settings, the scanner plays that video
  // instead of the camera and runs the same OCR/scan pipeline on its frames.
  const [videoUri, setVideoUri] = useState<string | null>(null);
  const [videoSettingLoaded, setVideoSettingLoaded] = useState(false);
  // Rewarded ad gate: the camera scanner is unlocked as a reward per visit.
  const [scanUnlocked, setScanUnlocked] = useState(false);
  const [adLoading, setAdLoading] = useState(false);
  const [adMessage, setAdMessage] = useState<string | null>(null);
  const [videoEnded, setVideoEnded] = useState(false);
  const [videoSeconds, setVideoSeconds] = useState<{ position: number; duration: number } | null>(null);
  const videoSecondRef = useRef(-1);
  const videoMode = Boolean(videoUri);

  useEffect(() => {
    getSetting('defaultCollectionId').then((v) => { defaultCollectionRef.current = v || null; }).catch(() => {});
  }, []);

  // Pre-warm the daily USD->BRL rate so the "carta adicionada" popup can show an immediate
  // estimate (TCGdex USD price × rate) while the MYP price runs in the background queue.
  useEffect(() => {
    void getUsdBrlRate();
  }, []);

  // Load persisted auto-scan setting (default: enabled).
  useEffect(() => {
    let mounted = true;
    getSetting('autoScan')
      .then((value) => {
        if (!mounted) return;
        const enabled = value === null ? true : value !== '0';
        autoScanRef.current = enabled;
        setAutoScan(enabled);
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setAutoScanLoaded(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Errors fade out so the live reading feedback comes back for the next card.
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  // Pop-in animation for the "carta adicionada" confirmation. Keyed only on popupKey
  // (incremented when a new card is added), so in-place content updates (e.g. the USD
  // estimate arriving) never restart the animation or reset the auto-dismiss timer.
  useEffect(() => {
    if (popupKey === 0) return;
    const token = popupKey;
    popAnim.stopAnimation();
    popAnim.setValue(0);
    Animated.spring(popAnim, {
      toValue: 1,
      useNativeDriver: true,
      friction: 7,
      tension: 70,
    }).start();

    const timer = setTimeout(() => {
      if (popupTokenRef.current !== token) return;
      Animated.timing(popAnim, {
        toValue: 0,
        duration: 220,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished && popupTokenRef.current === token) setLastAdded(null);
      });
    }, 4200);

    return () => clearTimeout(timer);
  }, [popupKey, popAnim]);

  const showAddedPopup = useCallback((entry: LastAdded): number => {
    const token = popupTokenRef.current + 1;
    popupTokenRef.current = token;
    popAnim.stopAnimation();
    popAnim.setValue(0);
    setLastAdded(entry);
    setPopupKey(token);
    return token;
  }, [popAnim]);

  const hideAddedPopup = useCallback(() => {
    popupTokenRef.current += 1;
    popAnim.stopAnimation();
    setLastAdded(null);
  }, [popAnim]);

  const dismissPopup = useCallback(() => {
    const token = popupTokenRef.current + 1;
    popupTokenRef.current = token;
    Animated.timing(popAnim, {
      toValue: 0,
      duration: 160,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && popupTokenRef.current === token) setLastAdded(null);
    });
  }, [popAnim]);

  const pruneHandledCards = useCallback((now: number) => {
    for (const [id, entry] of handledCardsRef.current) {
      if (entry.pending) continue;
      if (now - entry.lastSeenAt > HANDLED_CARD_LEAVE_MS) handledCardsRef.current.delete(id);
    }
  }, []);

  const registerHandledCard = useCallback(
    (
      canonicalKey: string | null,
      aliases: HandledAlias[],
      options?: { existingId?: string; pending?: boolean }
    ): HandledCard => {
      const now = scanNow();
      const id = options?.existingId ?? `handled-${handledSeqRef.current + 1}`;
      if (!options?.existingId) handledSeqRef.current += 1;
      let entry = handledCardsRef.current.get(id);
      if (!entry) {
        entry = {
          id,
          canonicalKey,
          nameKeys: new Set(),
          baseNumbers: new Set(),
          editions: new Set(),
          lastSeenAt: now,
          pending: Boolean(options?.pending),
        };
        handledCardsRef.current.set(id, entry);
      }
      if (canonicalKey) entry.canonicalKey = canonicalKey;
      entry.pending = Boolean(options?.pending);
      entry.lastSeenAt = now;
      for (const alias of aliases) addHandledAlias(entry, alias);
      return entry;
    },
    [scanNow]
  );

  const refreshHandledFromParsed = useCallback(
    (parsed: ReturnType<typeof parseCardLines>, now: number) => {
      pruneHandledCards(now);
      const nameKeys = new Set<string>();
      for (const raw of [parsed.name, ...(parsed.nameCandidates || [])]) {
        const key = normalizeKey(raw || '');
        if (key) nameKeys.add(key);
      }
      const parsedNumber = parsed.number ? parseCardNumber(parsed.number) : null;
      const numberKey = parsedNumber?.canonical ?? null;
      if (nameKeys.size === 0 && !numberKey) return;
      for (const entry of handledCardsRef.current.values()) {
        let seen = false;
        for (const nameKey of nameKeys) {
          if (handledMatchesIdentity(entry, { nameKey, numberKey, edition: parsed.edition }, now)) {
            seen = true;
            break;
          }
        }
        if (!seen && numberKey) {
          seen = handledMatchesIdentity(entry, { numberKey, edition: parsed.edition }, now);
        }
        if (seen) entry.lastSeenAt = now;
      }
    },
    [pruneHandledCards, scanNow]
  );

  const findHandledMatch = useCallback(
    (
      identity: { nameKey?: string | null; numberKey?: string | null; edition?: string | null },
      canonicalKey?: string | null
    ): HandledCard | null => {
      const now = scanNow();
      pruneHandledCards(now);
      for (const entry of handledCardsRef.current.values()) {
        if (canonicalKey && entry.canonicalKey === canonicalKey) {
          entry.lastSeenAt = now;
          return entry;
        }
        if (handledMatchesIdentity(entry, identity, now)) {
          entry.lastSeenAt = now;
          return entry;
        }
      }
      return null;
    },
    [pruneHandledCards, scanNow]
  );

  const clearHandledCards = useCallback(() => {
    handledCardsRef.current.clear();
  }, []);

  const handleCancelAdded = useCallback(async () => {
    if (!lastAdded || cancelingRef.current) return;
    cancelingRef.current = true;
    const target = lastAdded;
    try {
      await undoAddToCollection(target.cardId);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setMessage(`Adição cancelada: ${target.name}`);
      dismissPopup();
    } catch {
      setMessage('Não foi possível cancelar a adição desta carta.');
    } finally {
      cancelingRef.current = false;
    }
  }, [lastAdded, dismissPopup]);

  useFocusEffect(
    useCallback(() => {
      tracker.reset();
      clearHandledCards();
      resetScanClock();
      setCameraReady(false);
      setCameraError(null);
      setCameraStatus('');
      setSlowOpening(false);
      setVideoEnded(false);
      setVideoSeconds(null);
      videoSecondRef.current = -1;
      setScanUnlocked(false);
      setAdLoading(false);
      setAdMessage(null);
      let active = true;
      Promise.all([getSetting('debugVideoUri'), getSetting('debugVideoActive')])
        .then(([uriValue, activeValue]) => {
          if (!active) return;
          const uri = uriValue?.trim() || '';
          const enabled = activeValue === '1';
          setVideoUri(enabled && uri ? uri : null);
        })
        .catch(() => {
          if (active) setVideoUri(null);
        })
        .finally(() => {
          if (active) setVideoSettingLoaded(true);
        });
      return () => {
        active = false;
        tracker.reset();
        clearHandledCards();
        setCameraReady(false);
      };
    }, [clearHandledCards, resetScanClock, tracker])
  );

  const handleWatchRewardedAd = useCallback(async () => {
    if (adLoading) return;
    setAdLoading(true);
    setAdMessage(null);
    try {
      const result = await showRewardedAd('scanner');
      if (result === 'rewarded' || result === 'unavailable' || result === 'error') {
        setScanUnlocked(true);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        // If the ad itself could not be shown, release the reward anyway (no ad inventory yet).
        if (result === 'error') {
          setMessage(`Anúncio indisponível agora — ${PREMIUM_FEATURE_NAME} liberado sem anúncio.`);
        }
      } else {
        setAdMessage('Assista ao anúncio até o fim para liberar o Escaneamento Premium.');
      }
    } catch {
      // Unexpected failure in the ad SDK must not block the user.
      setScanUnlocked(true);
      setMessage(`Anúncio indisponível agora — ${PREMIUM_FEATURE_NAME} liberado sem anúncio.`);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } finally {
      setAdLoading(false);
    }
  }, [adLoading]);

  const handleCameraReady = useCallback(() => {
    setCameraError(null);
    setCameraStatus('');
    setSlowOpening(false);
    setCameraReady(true);
  }, []);

  const handleCameraError = useCallback((event: { nativeEvent: { message: string } }) => {
    setCameraError(event?.nativeEvent?.message || 'Falha ao iniciar a câmera.');
    setSlowOpening(false);
    setCameraReady(false);
  }, []);

  const handleRetryCamera = useCallback(() => {
    tracker.reset();
    clearHandledCards();
    resetScanClock();
    setCameraReady(false);
    setCameraError(null);
    setCameraStatus('');
    setSlowOpening(false);
    setScannerKey((value) => value + 1);
  }, [clearHandledCards, resetScanClock, tracker]);

  const handleVideoProgress = useCallback(
    (event: { nativeEvent: { positionMs: number; durationMs: number } }) => {
      setCameraReady((prev) => (prev ? prev : true));
      const { positionMs, durationMs } = event.nativeEvent;
      const second = Math.floor(positionMs / 1000);
      if (second !== videoSecondRef.current) {
        videoSecondRef.current = second;
        setVideoSeconds({ position: positionMs, duration: durationMs });
      }
    },
    []
  );

  const handleVideoEnded = useCallback(() => {
    setVideoEnded(true);
    setCameraError(null);
  }, []);

  const handleVideoError = useCallback((event: { nativeEvent: { message: string } }) => {
    setCameraError(event?.nativeEvent?.message || 'Falha ao carregar o vídeo.');
    setCameraReady(false);
  }, []);

  const handleRestartVideo = useCallback(() => {
    tracker.reset();
    clearHandledCards();
    resetScanClock();
    setVideoEnded(false);
    setMessage(null);
    scanHintRef.current = null;
    setScanHint(null);
    setVideoSeconds(null);
    videoSecondRef.current = -1;
    const scanner = scannerRef.current;
    if (scanner && typeof scanner.restartVideo === 'function') {
      scanner.restartVideo().catch(() => {});
    }
    Haptics.selectionAsync().catch(() => {});
  }, [clearHandledCards, resetScanClock, tracker]);

  const storeCard = useCallback(async (name: string, number: string, data: PriceData) => {
    const card = data.card;
    const storedName = card?.namePt || card?.name || name;
    const storedNumber = card?.number || parseCardNumber(number)?.display || number.trim();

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

    const note = data.stale
      ? 'MYP Cards offline — usei o último preço salvo em cache.'
      : data.minPrice == null
        ? 'Sem estoque no MYP Cards agora.'
        : null;

    setMessage(null);
    showAddedPopup({
      cardId,
      name: storedName,
      number: storedNumber,
      price: data.minPrice ?? null,
      pricePending: false,
      image: card?.image || null,
      note,
    });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  }, [showAddedPopup]);

  /**
   * Adds a card immediately (already validated by TCGdex) and queues the MYP price
   * lookup in the background; the scan screen stays free to read the next card.
   */
  const addValidatedCard = useCallback(
    async (params: {
      cardId?: string;
      lookupName: string;
      storedName: string;
      storedNumber: string;
      editionCode: string;
      setName: string;
      image: string | null;
      /** TCGdex/TCGplayer market price in USD — fallback estimate when MYP has no cached price. */
      usdPrice?: number | null;
    }) => {
      const cardId =
        params.cardId ??
        (await addToCollection({
          name: params.storedName,
          number: params.storedNumber,
          set: params.setName || params.editionCode || '—',
          collectionId: defaultCollectionRef.current,
          image: params.image || undefined,
        }));
      setMessage(null);

      const edition = params.editionCode || undefined;
      // 1) Price already cached from MYP Cards for an equal card? Show it immediately.
      //    Try the catalog name first, then the stored/localized name (cache keys are by
      //    the exact name used in the original MYP search).
      let cachedMyp: PriceData | null = null;
      let cacheHitName: string | null = null;
      for (const cacheName of [params.lookupName, params.storedName]) {
        if (!cacheName) continue;
        cachedMyp = await getCachedMypPrice(cacheName, params.storedNumber, edition).catch(() => null);
        if (cachedMyp) {
          cacheHitName = cacheName;
          break;
        }
      }

      const usd = params.usdPrice;
      const hasUsdEstimate = usd != null && usd > 0;
      let price: number | null = null;
      let note: string | null = null;
      let pricePending = false;

      if (cachedMyp) {
        price = cachedMyp.minPrice ?? null;
        note = price == null ? 'Sem estoque no MYP Cards agora.' : null;
      } else if (hasUsdEstimate && usd != null) {
        // 2) No cached MYP price: TCGdex USD price × cached daily USD->BRL rate.
        const cachedRate = await getCachedUsdBrlRate().catch(() => null);
        if (cachedRate) {
          price = usdToBrl(usd, cachedRate.rate);
          note = NOTE_USD_ESTIMATE;
        } else {
          pricePending = true;
          note = NOTE_ESTIMATING;
        }
      } else {
        note = NOTE_NO_USD_ESTIMATE;
      }

      const popupToken = showAddedPopup({
        cardId,
        name: params.storedName,
        number: params.storedNumber,
        price,
        pricePending,
        image: params.image,
        note,
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      // Keep the collection price updated in the background (cached entries return
      // instantly; cache misses use the rate-limited MYP queue) without touching the popup.
      void enqueuePriceUpdate(cardId, {
        name: cacheHitName ?? params.lookupName,
        number: params.storedNumber,
        edition,
      });
      // Cold start: the daily USD->BRL rate had not been fetched yet. Fill in the estimate
      // once it arrives (still without restarting the popup animation/timer).
      if (pricePending && usd != null && usd > 0) {
        void (async () => {
          const rate = await getUsdBrlRate().catch(() => null);
          const estimate = rate ? usdToBrl(usd, rate.rate) : null;
          setLastAdded((prev) => {
            if (!prev || popupTokenRef.current !== popupToken) return prev;
            return estimate != null
              ? { ...prev, price: estimate, pricePending: false, note: NOTE_USD_ESTIMATE }
              : { ...prev, pricePending: false, note: NOTE_NO_USD_ESTIMATE };
          });
        })();
      }
    },
    [showAddedPopup]
  );

  /**
   * Confirms a candidate with MYP Cards in the background (authority for cards TCGdex
   * couldn't validate or disagreed with). Never blocks the camera/scanner UI.
   */
  const confirmWithMyp = useCallback(
    async (
      candidate: ScanCandidate,
      params: { edition?: string | null; preferCodeLookup: boolean },
      handledId?: string
    ) => {
      try {
        const result = await fetchPrice(candidate.name, candidate.number, params.edition ?? undefined, {
          skipTcgdexCheck: true,
          preferCodeLookup: params.preferCodeLookup,
        });
        if (result.status === 'error') {
          if (handledId) handledCardsRef.current.delete(handledId);
          setMessage(result.message);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
          return;
        }
        await storeCard(candidate.name, candidate.number, result.data);
        const dataCard = result.data.card;
        const storedName = dataCard?.namePt || dataCard?.name || candidate.name;
        const storedNumber = dataCard?.number || parseCardNumber(candidate.number)?.display || candidate.number.trim();
        const canonicalKey = dataCard?.code
          ? `myp:${dataCard.code}`
          : `myp:${normalizeKey(storedName)}|${parseCardNumber(storedNumber)?.canonical ?? storedNumber}`;
        registerHandledCard(
          canonicalKey,
          [
            { name: candidate.name, number: candidate.number, edition: candidate.edition },
            { name: dataCard?.name, number: storedNumber, edition: dataCard?.edition },
            { name: storedName, number: storedNumber, edition: dataCard?.edition },
          ],
          { existingId: handledId, pending: false }
        );
      } catch (err) {
        if (handledId) handledCardsRef.current.delete(handledId);
        setMessage(err instanceof Error ? err.message : 'Erro ao adicionar a carta');
      }
    },
    [registerHandledCard, storeCard]
  );

  const processCandidate = useCallback(
    async (candidate: ScanCandidate) => {
      if (busyRef.current !== 'idle') return;
      if (
        findHandledMatch({
          nameKey: candidate.nameKey,
          numberKey: candidate.numberKey,
          edition: candidate.edition ?? null,
        })
      ) {
        return;
      }
      busyRef.current = 'pricing';
      pauseScanClock();
      setBusy('pricing');
      setMessage(null);
      scanHintRef.current = null;
      setScanHint(null);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

      // The MYP Cards fallback runs after the camera lock is released so the scanner is
      // never frozen for 10-40s behind the MYP rate-limit queue.
      let backgroundConfirm: (() => Promise<void>) | null = null;

      try {
        // 1) Free TCGdex catalog check. A hit validates the card and gives us the set;
        //    a miss/hiccup is only a hint (TCGdex can lag behind new releases). Passing the
        //    structured OCR fields costs nothing extra (same response) but lets us score
        //    confidence in the match.
        const check = await checkCardInTcgdex(candidate.name, candidate.number, candidate.edition, {
          hp: candidate.hp,
          stage: candidate.stage,
          evolveFrom: candidate.evolveFrom,
        });

        // 2) Confirmed in TCGdex with a confident match: save the card now and fetch the
        //    MYP price in background — the fast path for the vast majority of scans.
        if (check.status === 'found' && check.confidence >= CONFIDENCE_FAST_PATH) {
          const canonicalKey = check.card.id ? `tcgdex:${check.card.id}` : null;
          if (canonicalKey && findHandledMatch({}, canonicalKey)) return;
          const parsedNumber = parseCardNumber(candidate.number);
          const storedName = check.card.name || candidate.name;
          const storedNumber =
            check.correctedNumber || parsedNumber?.display || candidate.number.trim();
          const editionCode = check.card.setMypCode || normalizeEditionCode(candidate.edition) || '';
          await addValidatedCard({
            lookupName: check.card.name || candidate.name,
            storedName,
            storedNumber,
            editionCode,
            setName: editionCode || check.card.setName || '—',
            image: tcgdexPreviewImage(check.card),
            usdPrice: check.card.usdPrice,
          });
          registerHandledCard(canonicalKey, [
            { name: candidate.name, number: candidate.number, edition: candidate.edition },
            { name: check.card.name, number: storedNumber, edition: editionCode || check.card.setMypCode },
            { name: storedName, number: storedNumber, edition: editionCode || check.card.setMypCode },
          ]);
          return;
        }

        // 3) TCGdex matched something but the OCR details (name/HP/stage/evolves-from)
        //    disagree with it — likely a misread number/print. Let MYP Cards confirm.
        if (check.status === 'found') {
          const nameMismatch = check.mismatches.some((m) => m.startsWith('name '));
          const editionCode = nameMismatch
            ? normalizeEditionCode(candidate.edition) || ''
            : check.card.setMypCode || normalizeEditionCode(candidate.edition) || '';
          const parsedNumber = parseCardNumber(candidate.number);
          const catalogNumber =
            check.correctedNumber || parsedNumber?.display || candidate.number.trim();
          setMessage('Confirmando carta no MYP Cards...');
          const pending = registerHandledCard(
            check.card.id ? `tcgdex:${check.card.id}` : null,
            [
              { name: candidate.name, number: candidate.number, edition: candidate.edition },
              // Also lock the TCGdex identity so a clean visual match of the same physical
              // card cannot start a second MYP confirmation while this one is in flight.
              {
                name: check.card.name,
                number: catalogNumber,
                edition: check.card.setMypCode || editionCode || candidate.edition,
              },
            ],
            { pending: true }
          );
          backgroundConfirm = () =>
            confirmWithMyp(
              candidate,
              {
                edition: editionCode || candidate.edition,
                preferCodeLookup: !nameMismatch,
              },
              pending.id
            );
        } else {
          // 4) TCGdex could not confirm it (unmapped edition / new release / offline): MYP
          //    Cards remains the final authority for the card + price (already checked
          //    TCGdex once, so skip the duplicate catalog lookup).
          setMessage('Confirmando carta no MYP Cards...');
          const pending = registerHandledCard(
            null,
            [{ name: candidate.name, number: candidate.number, edition: candidate.edition }],
            { pending: true }
          );
          backgroundConfirm = () =>
            confirmWithMyp(
              candidate,
              { edition: candidate.edition, preferCodeLookup: false },
              pending.id
            );
        }
      } catch (err) {
        setMessage(err instanceof Error ? err.message : 'Erro ao adicionar a carta');
      } finally {
        busyRef.current = 'idle';
        resumeScanClock();
        setBusy('idle');
      }

      if (backgroundConfirm) void backgroundConfirm();
    },
    [
      addValidatedCard,
      confirmWithMyp,
      findHandledMatch,
      pauseScanClock,
      registerHandledCard,
      resumeScanClock,
    ]
  );

  const handleScanResult = useCallback(
    (event: { nativeEvent: ScanFrame }) => {
      if (!autoScanRef.current || busyRef.current !== 'idle') return;
      const frame = event?.nativeEvent;
      if (!frame || !Array.isArray(frame.lines)) return;

      const parsed = parseCardLines(frame.lines);
      const now = scanNow();
      refreshHandledFromParsed(parsed, now);
      const candidate = tracker.ingest(parsed, now);

      // Live feedback so the user knows what is being read and what is still missing.
      const hint = candidate
        ? null
        : parsed.name && parsed.number
          ? `Lendo: ${parsed.name} • ${parsed.number}${parsed.edition ? ` • ${parsed.edition}` : ''}`
          : parsed.name
            ? `Lendo: ${parsed.name} — aproxime para ler o número`
            : parsed.number
              ? `Número ${parsed.number} — enquadre o nome da carta`
              : null;
      if (hint !== scanHintRef.current) {
        scanHintRef.current = hint;
        setScanHint(hint);
      }

      if (candidate) {
        void processCandidate(candidate);
      }
    },
    [processCandidate, refreshHandledFromParsed, scanNow, tracker]
  );

  /** Handles native visual matcher matches: resolve the label in TCGdex and feed the
   * same CardScanTracker as OCR, so multi-frame voting and duplicate suppression are
   * shared across both paths. */
  const handleVisualMatch = useCallback(
    async (event: { nativeEvent: VisualResult }) => {
      if (!autoScanRef.current || busyRef.current !== 'idle') return;
      const { matches, detectionScore, frame } = event.nativeEvent;
      if (!Array.isArray(matches) || matches.length === 0) return;

      const sorted = [...matches].sort((a, b) => b.score - a.score);
      const top = sorted[0];
      if (!top || top.score < VISUAL_FEED_FLOOR) return;
      const margin = sorted[1] ? top.score - sorted[1].score : top.score;

      // Log the top match at a low rate (device logcat diagnostics).
      const wallNow = Date.now();
      const last = visualLogRef.current;
      if (!last || last.label !== top.label || wallNow - last.at > 800) {
        visualLogRef.current = { label: top.label, at: wallNow };
        console.log(
          `[VISUAL] frame ${frame} detect=${detectionScore.toFixed(2)} top=${top.label} ${top.score.toFixed(2)}`
        );
      }

      // Resolve the best label that exists in TCGdex (matcher returns its top 3).
      let candidate: VisualCardCandidate | null = null;
      let matchedScore = top.score;
      for (const match of sorted.slice(0, 3)) {
        if (match.score < VISUAL_FEED_FLOOR) break;
        const parsed = parseVisualLabel(match.label);
        if (!parsed) continue;
        const resolved = await resolveVisualLabel(parsed);
        if (resolved) {
          candidate = resolved;
          matchedScore = match.score;
          break;
        }
      }
      if (!candidate) return;
      if (!autoScanRef.current || busyRef.current !== 'idle') return;

      // Refresh/check the physical-card lock with the visual identity too, so a card the
      // OCR can only partially read (holo/inclined) is still recognized as the same unit
      // already added and never produces a second popup.
      const now = scanNow();
      const visualNameKey = normalizeKey(candidate.canonicalName);
      const visualNumber = parseCardNumber(candidate.number);
      const visualIdentity = {
        nameKey: visualNameKey || null,
        numberKey: visualNumber?.canonical ?? null,
        edition: candidate.mypEditionCode,
      };
      for (const entry of handledCardsRef.current.values()) {
        if (handledMatchesIdentity(entry, visualIdentity, now)) entry.lastSeenAt = now;
      }
      if (findHandledMatch(visualIdentity)) return;

      const scanCandidate = tracker.ingest(
        visualRecognition(candidate, matchedScore, margin),
        now
      );
      if (!scanCandidate) return;

      scanHintRef.current = null;
      setScanHint(null);
      void processCandidate(scanCandidate);
    },
    [findHandledMatch, processCandidate, scanNow, tracker]
  );

  const handleCapture = useCallback(async () => {
    if (busyRef.current !== 'idle') return;
    const scanner = scannerRef.current;
    if (!scanner) {
      setMessage('Scanner nativo indisponível neste build. Use o menu ☰ para adicionar manualmente.');
      return;
    }

    busyRef.current = 'reading';
    setBusy('reading');
    setMessage(null);

    try {
      const frame = await scanner.capture();
      const parsed = parseCardLines(frame?.lines || []);
      const name = parsed.nameCandidates[0] || parsed.name || '';
      const number = parsed.number || '';
      const edition = parsed.edition || '';

      if (name || number) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        tracker.reset();
        router.push({
          pathname: '/manual',
          params: {
            name,
            number,
            edition,
            captured: '1',
            hp: parsed.hp != null ? String(parsed.hp) : '',
            stage: parsed.stage || '',
            evolveFrom: parsed.evolveFrom || '',
          },
        });
      } else {
        setMessage('Não consegui ler a carta. Aproxime e tente novamente ou adicione pelo menu ☰.');
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Falha ao ler a carta');
    } finally {
      busyRef.current = 'idle';
      setBusy('idle');
    }
  }, [router, tracker]);

  const handleAutoScanChange = useCallback(
    (value: boolean) => {
      autoScanRef.current = value;
      setAutoScan(value);
      tracker.reset();
      clearHandledCards();
      resetScanClock();
      scanHintRef.current = null;
      setScanHint(null);
      setCameraError(null);
      hideAddedPopup();
      setMessage(null);
      Haptics.selectionAsync().catch(() => {});
      setSetting('autoScan', value ? '1' : '0').catch(() => {});
    },
    [clearHandledCards, hideAddedPopup, resetScanClock, tracker]
  );

  const scannerActive = isFocused && autoScanLoaded && autoScan && busy === 'idle';
  const cameraUsable = Boolean(permission?.granted) && SCANNER_AVAILABLE && Boolean(ScannerView);
  const scannerUsable = videoMode ? SCANNER_AVAILABLE && Boolean(ScannerView) : cameraUsable;
  const permissionGranted = Boolean(permission?.granted);

  // Fallback to polling the native status so a missed `onCameraReady`/`onCameraError`
  // event can never leave the UI stuck on "Abrindo câmera...".
  useEffect(() => {
    if (videoMode || !isFocused || !cameraUsable || !permissionGranted || cameraReady || cameraError) return;
    let cancelled = false;

    const check = async () => {
      const scanner = scannerRef.current;
      if (!scanner || typeof scanner.getStatus !== 'function') return;
      try {
        const status = await scanner.getStatus();
        if (cancelled || !status) return;
        if (status.error) {
          setCameraError(status.error);
          setSlowOpening(false);
          setCameraReady(false);
          return;
        }
        if (status.ready) {
          setCameraError(null);
          setCameraStatus('');
          setSlowOpening(false);
          setCameraReady(true);
          return;
        }
        setCameraStatus(
          status.attached
            ? `${status.state} · ${status.frames} quadros${status.stream ? ` · ${status.stream}` : ''}${status.preview ? ` · ${status.preview}` : ''}`
            : 'aguardando tela'
        );
        if (
          status.attached &&
          !status.started &&
          status.state === 'NONE' &&
          typeof scanner.start === 'function'
        ) {
          scanner.start().catch(() => {});
        }
      } catch {
        // Older builds without getStatus: rely on events only.
      }
    };

    void check();
    const timer = setInterval(() => {
      void check();
    }, 450);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isFocused, cameraUsable, permissionGranted, cameraReady, cameraError, scannerKey]);

  // Show a recovery path if the camera takes too long to open.
  useEffect(() => {
    if (videoMode || !isFocused || !cameraUsable || !permissionGranted || cameraReady || cameraError) {
      setSlowOpening(false);
      return;
    }
    const timeout = setTimeout(() => setSlowOpening(true), 6000);
    return () => clearTimeout(timeout);
  }, [isFocused, videoMode, cameraUsable, permissionGranted, cameraReady, cameraError, scannerKey]);

  const popupTranslateY = popAnim.interpolate({ inputRange: [0, 1], outputRange: [-22, 0] });
  const popupScale = popAnim.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] });

  return (
    <View style={styles.container}>
      {isFocused && <StatusBar style="light" />}

      {!videoSettingLoaded ? (
        <View style={styles.permission}>
          <ActivityIndicator color="#fff" />
        </View>
      ) : !videoMode && ADS_AVAILABLE && !scanUnlocked ? (
        <View style={styles.permission}>
          <View style={styles.premiumHero}>
            <MaterialIcons name="ondemand-video" size={15} color="#F6C453" />
            <Text style={styles.premiumHeroText}>{PREMIUM_FEATURE_NAME.toUpperCase()}</Text>
          </View>
          <Text style={styles.permissionTitle}>Assista a um anúncio para liberar</Text>
          <Text style={styles.permissionText}>
            O {PREMIUM_FEATURE_NAME} é a recompensa desta visita: assista a um anúncio curto para abrir a câmera e
            adicionar cartas ao inventário.
          </Text>
          {adMessage ? <Text style={styles.gateError}>{adMessage}</Text> : null}
          <TouchableOpacity
            style={[styles.permissionButton, adLoading && styles.disabled]}
            onPress={() => void handleWatchRewardedAd()}
            disabled={adLoading}
            accessibilityRole="button"
            accessibilityLabel="Assistir anúncio e liberar a câmera"
          >
            {adLoading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.primaryButtonText}>Assistir anúncio</Text>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.gateBack}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
            accessibilityRole="button"
            accessibilityLabel="Voltar sem assistir"
          >
            <Text style={styles.gateBackText}>Agora não</Text>
          </TouchableOpacity>
        </View>
      ) : videoMode && !scannerUsable ? (
        <View style={styles.unavailable}>
          <Text style={styles.unavailableTitle}>Leitor nativo indisponível</Text>
          <Text style={styles.unavailableText}>
            O modo vídeo precisa do módulo nativo de OCR. Instale o APK de preview/dev build para usar o modo vídeo do
            {PREMIUM_FEATURE_NAME}.
          </Text>
        </View>
      ) : !videoMode && !permission?.granted ? (
        <View style={styles.permission}>
          {permission === null ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <>
              <View style={styles.premiumHero}>
                <MaterialIcons name="auto-awesome" size={15} color="#F6C453" />
                <Text style={styles.premiumHeroText}>{PREMIUM_FEATURE_NAME.toUpperCase()}</Text>
              </View>
              <Text style={styles.permissionTitle}>Acesso à câmera</Text>
              <Text style={styles.permissionText}>
                O {PREMIUM_FEATURE_NAME} é a regalia do seu inventário: usamos a câmera só para ler o nome e o número
                da carta e adicioná-la em segundos. Você também pode adicionar cartas manualmente pelo menu ☰.
              </Text>
              <TouchableOpacity style={styles.permissionButton} onPress={requestPermission}>
                <Text style={styles.primaryButtonText}>Permitir câmera</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      ) : !videoMode && !cameraUsable ? (
        <View style={styles.unavailable}>
          <View style={styles.premiumHero}>
            <MaterialIcons name="auto-awesome" size={15} color="#F6C453" />
            <Text style={styles.premiumHeroText}>{PREMIUM_FEATURE_NAME.toUpperCase()}</Text>
          </View>
          <Text style={styles.unavailableTitle}>Leitor nativo indisponível</Text>
          <Text style={styles.unavailableText}>
            O Expo Go não inclui o módulo de OCR. Instale o APK de preview para usar o {PREMIUM_FEATURE_NAME} — ou
            abra o menu ☰ para adicionar cartas manualmente ao inventário.
          </Text>
        </View>
      ) : (
        <View style={styles.cameraWrap}>
          {isFocused && ScannerView ? (
            <ScannerView
              key={videoMode ? `video-${scannerKey}` : scannerKey}
              ref={scannerRef}
              style={styles.camera}
              active={scannerActive}
              torch={videoMode ? false : torch}
              cardOverlay
              cardOverlayBusy={busy === 'pricing'}
              videoUri={videoUri ?? undefined}
              onScanResult={handleScanResult}
              onVisualMatch={handleVisualMatch}
              onCameraReady={handleCameraReady}
              onCameraError={handleCameraError}
              onVideoProgress={handleVideoProgress}
              onVideoEnded={handleVideoEnded}
              onVideoError={handleVideoError}
            />
          ) : (
            <View style={styles.camera} />
          )}

        </View>
      )}

      {/* Top controls are always available so the menu (and manual add) works even without camera permission. */}
      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <TouchableOpacity
          style={styles.menuButton}
          onPress={() => router.push('/')}
          accessibilityRole="button"
          accessibilityLabel="Menu principal"
        >
          <Text style={styles.menuButtonIcon}>☰</Text>
        </TouchableOpacity>

        <View style={styles.premiumPillWrap} pointerEvents="none">
          <View style={styles.premiumPill}>
            <MaterialIcons name="auto-awesome" size={11} color="#F6C453" />
            <Text style={styles.premiumPillText}>{PREMIUM_FEATURE_NAME.toUpperCase()}</Text>
          </View>
        </View>

        <View style={styles.topRight}>
          {videoMode ? (
            <TouchableOpacity
              style={[styles.torchButton, styles.videoButton]}
              onPress={() => router.push('/debug-video')}
              accessibilityRole="button"
              accessibilityLabel="Trocar vídeo de teste"
            >
              <Text style={styles.torchText}>VÍDEO · trocar</Text>
            </TouchableOpacity>
          ) : (
            cameraUsable && (
              <TouchableOpacity
                style={[styles.torchButton, torch && styles.torchButtonOn]}
                onPress={() => setTorch((value) => !value)}
                accessibilityRole="button"
                accessibilityLabel="Alternar lanterna"
              >
                <Text style={[styles.torchText, torch && styles.torchTextOn]}>
                  {torch ? 'Lanterna ON' : 'Lanterna'}
                </Text>
              </TouchableOpacity>
            )
          )}
        </View>
      </View>

      {scannerUsable && (
        <View
          style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 10) + 8 }]}
          pointerEvents="box-none"
        >
          <View pointerEvents="none" style={styles.statusPillWrap}>
            <View style={styles.statusPill}>
              {busy !== 'idle' ? (
                <>
                  <ActivityIndicator size="small" color="#fff" />
                  <Text style={styles.statusText}>
                    {busy === 'reading' ? 'Lendo a carta...' : 'Verificando carta...'}
                  </Text>
                </>
              ) : cameraError ? (
                <Text style={styles.statusTextError}>{cameraError}</Text>
              ) : !cameraReady ? (
                <Text style={styles.statusText}>
                  {videoMode
                    ? 'Abrindo vídeo...'
                    : slowOpening
                      ? `A câmera está demorando para abrir${cameraStatus ? ` (${cameraStatus})` : ''}...`
                      : 'Abrindo câmera...'}
                </Text>
              ) : message ? (
                <Text style={styles.statusTextError}>{message}</Text>
              ) : videoMode && videoEnded ? (
                <Text style={styles.statusText}>Vídeo terminou</Text>
              ) : autoScan ? (
                <Text style={styles.statusText}>
                  {scanHint ||
                    (videoMode && videoSeconds
                      ? `Vídeo ${formatClock(videoSeconds.position)} / ${formatClock(videoSeconds.duration)}`
                      : 'Aponte a carta para dentro do quadro')}
                </Text>
              ) : (
                <Text style={styles.statusText}>Modo manual: toque em Capturar</Text>
              )}
            </View>
          </View>

          {videoMode && videoEnded && (
            <TouchableOpacity style={styles.retryButton} onPress={handleRestartVideo}>
              <Text style={styles.retryButtonText}>Repetir vídeo</Text>
            </TouchableOpacity>
          )}

          {!videoMode && (cameraError || slowOpening) && (
            <TouchableOpacity style={styles.retryButton} onPress={handleRetryCamera}>
              <Text style={styles.retryButtonText}>Tentar abrir a câmera novamente</Text>
            </TouchableOpacity>
          )}

          <View style={styles.controlsRow}>
            {!autoScan && (
              <TouchableOpacity
                style={[
                  styles.shutterButton,
                  (busy !== 'idle' || !cameraReady || videoEnded) && styles.disabled,
                ]}
                onPress={handleCapture}
                disabled={busy !== 'idle' || !cameraReady || videoEnded}
                accessibilityRole="button"
                accessibilityLabel="Capturar carta"
              >
                {busy === 'reading' ? (
                  <ActivityIndicator color="#E63946" />
                ) : (
                  <View style={styles.shutterInner} />
                )}
              </TouchableOpacity>
            )}

            <TouchableOpacity
              style={[styles.autoButton, autoScan && styles.autoButtonOn]}
              onPress={() => handleAutoScanChange(!autoScan)}
              accessibilityRole="switch"
              accessibilityState={{ checked: autoScan }}
              accessibilityLabel="Leitura automática"
            >
              <Text style={[styles.autoButtonText, autoScan && styles.autoButtonTextOn]}>AUTO</Text>
              <View style={[styles.autoDot, autoScan && styles.autoDotOn]} />
            </TouchableOpacity>
          </View>

          {!autoScan && <Text style={styles.captureHint}>Toque no círculo para capturar a carta</Text>}

          <Text style={styles.attributionOverlay}>
            Preços por{' '}
            <Text style={styles.linkLight} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
              MYP Cards
            </Text>
          </Text>
        </View>
      )}

      {lastAdded && (
        <Animated.View
          style={[
            styles.popupWrap,
            {
              top: insets.top + 62,
              opacity: popAnim,
              transform: [{ translateY: popupTranslateY }, { scale: popupScale }],
            },
          ]}
        >
          <View style={[styles.popup, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <TouchableOpacity activeOpacity={0.92} style={styles.popupContent} onPress={dismissPopup}>
              {lastAdded.image ? (
                <Image
                  source={{ uri: lastAdded.image }}
                  style={[styles.popupImage, { backgroundColor: colors.surface }]}
                  resizeMode="contain"
                />
              ) : (
                <View style={[styles.popupPlaceholder, { backgroundColor: colors.gainSoft }]}>
                  <Text style={[styles.popupPlaceholderText, { color: colors.success }]}>✓</Text>
                </View>
              )}
              <View style={styles.popupInfo}>
                <Text style={[styles.popupBadge, { color: colors.success }]}>✓ ADICIONADA AO INVENTÁRIO</Text>
                <Text style={[styles.popupName, { color: colors.text }]} numberOfLines={1}>
                  {lastAdded.name}
                </Text>
                <Text style={[styles.popupMeta, { color: colors.primary }]}>
                  {lastAdded.number} •{' '}
                  {lastAdded.price == null && lastAdded.pricePending
                    ? 'buscando preço…'
                    : formatBRL(lastAdded.price)}
                </Text>
                {lastAdded.note ? <Text style={[styles.popupNote, { color: colors.muted }]}>{lastAdded.note}</Text> : null}
                <Text style={[styles.popupAttribution, { color: colors.muted }]}>
                  Preços por{' '}
                  <Text style={[styles.popupLink, { color: colors.primary }]} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
                    MYP Cards
                  </Text>
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.popupCloseButton}
              onPress={handleCancelAdded}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityRole="button"
              accessibilityLabel="Cancelar adição da carta"
            >
              <MaterialIcons name="delete" size={20} color="#FFFFFF" />
            </TouchableOpacity>
          </View>
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  cameraWrap: { flex: 1, backgroundColor: '#000', overflow: 'hidden' },
  camera: { flex: 1, backgroundColor: '#000' },
  permission: { flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 10 },
  premiumHero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(246,196,83,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(246,196,83,0.45)',
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 4,
  },
  premiumHeroText: { color: '#F6C453', fontSize: 11, fontWeight: '800', letterSpacing: 0.8 },
  permissionTitle: { fontSize: 18, fontWeight: 'bold', color: '#fff' },
  permissionText: { textAlign: 'center', color: '#dee2e6', lineHeight: 21 },
  permissionButton: {
    backgroundColor: '#E63946',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 4,
  },
  gateError: { color: '#ffd6d6', fontSize: 13, fontWeight: '600', textAlign: 'center', lineHeight: 19 },
  gateBack: { paddingHorizontal: 16, paddingVertical: 10 },
  gateBackText: { color: '#dee2e6', fontSize: 14, fontWeight: '700', textDecorationLine: 'underline' },
  unavailable: { flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 8 },
  unavailableTitle: { fontSize: 17, fontWeight: 'bold', color: '#fff' },
  unavailableText: { textAlign: 'center', color: '#dee2e6', lineHeight: 21 },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
  },
  premiumPillWrap: { flex: 1, alignItems: 'center', paddingHorizontal: 8 },
  premiumPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(0,0,0,0.62)',
    borderWidth: 1,
    borderColor: 'rgba(246,196,83,0.55)',
    borderRadius: 15,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  premiumPillText: { color: '#F6C453', fontSize: 10, fontWeight: '800', letterSpacing: 0.7 },
  topRight: { minWidth: 20, alignItems: 'flex-end' },
  menuButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.62)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuButtonIcon: { color: '#fff', fontSize: 22, fontWeight: '700', lineHeight: 24 },
  torchButton: {
    backgroundColor: 'rgba(0,0,0,0.62)',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 18,
  },
  torchButtonOn: { backgroundColor: '#FFD166' },
  videoButton: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.55)' },
  torchText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  torchTextOn: { color: '#212529' },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 14,
    paddingTop: 10,
    alignItems: 'center',
    gap: 8,
  },
  statusPillWrap: { alignItems: 'center', maxWidth: '96%' },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(0,0,0,0.7)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    maxWidth: '100%',
  },
  statusText: { color: '#fff', fontSize: 13, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  statusTextError: { color: '#ffd6d6', fontSize: 12, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  retryButton: {
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderWidth: 1,
    borderColor: '#E63946',
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 10,
    alignItems: 'center',
  },
  retryButtonText: { color: '#E63946', fontWeight: 'bold', fontSize: 14 },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 26,
    marginTop: 2,
  },
  autoButton: {
    width: 62,
    height: 62,
    borderRadius: 31,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  autoButtonOn: {
    backgroundColor: '#E63946',
    borderColor: '#fff',
  },
  autoButtonText: { color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '800', letterSpacing: 0.6 },
  autoButtonTextOn: { color: '#fff' },
  autoDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.45)' },
  autoDotOn: { backgroundColor: '#fff' },
  shutterButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 4,
    borderColor: '#fff',
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#E63946' },
  disabled: { opacity: 0.5 },
  captureHint: { color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '600' },
  attributionOverlay: { color: 'rgba(255,255,255,0.7)', fontSize: 11 },
  linkLight: { color: '#fff', textDecorationLine: 'underline' },
  primaryButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 15 },
  popupWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 30,
    elevation: 20,
  },
  popup: {
    position: 'relative',
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
  },
  popupContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  popupCloseButton: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  popupImage: { width: 52, height: 72, borderRadius: 6 },
  popupPlaceholder: {
    width: 52,
    height: 72,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  popupPlaceholderText: { fontSize: 26, fontWeight: '800' },
  popupInfo: { flex: 1, paddingRight: 44 },
  popupBadge: { fontSize: 10, fontWeight: '800', letterSpacing: 0.7 },
  popupName: { fontSize: 16, fontWeight: '800', marginTop: 2 },
  popupMeta: { fontSize: 13, fontWeight: '700', marginTop: 2 },
  popupNote: { fontSize: 11, marginTop: 2 },
  popupAttribution: { fontSize: 10, marginTop: 4 },
  popupLink: { textDecorationLine: 'underline' },
});
