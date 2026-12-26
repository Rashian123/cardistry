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
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { normalizeEditionCode, parseCardNumber } from '@/lib/card-number';
import { addToCollection, getSetting, recordPriceHistory, setSetting, undoAddToCollection } from '@/lib/db';
import { parseCardLines } from '@/lib/ocr';
import { enqueuePriceUpdate, subscribePriceUpdates } from '@/lib/price-updates';
import { fetchPrice, MYP_CARDS_URL, type PriceData } from '@/lib/prices';
import { CardScanTracker, type ScanCandidate } from '@/lib/scan-engine';
import { checkCardInTcgdex, tcgdexPreviewImage } from '@/lib/tcgdex';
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

const CARD_ASPECT_RATIO = 63 / 88;

// A TCGdex match is trusted immediately (fast path) when its confidence score — hp/stage/
// evolveFrom cross-checked against the OCR reading, all for free — is at least this. Lower
// scores mean a clear structured mismatch (likely a misread number/print), so we fall back
// to the slower MYP confirmation instead of trusting the match blindly.
const CONFIDENCE_FAST_PATH = 60;

const SCANNER_AVAILABLE = isCardScannerAvailable();
const ScannerView = getCardScannerView();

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

type CardFrameRect = { left: number; top: number; width: number; height: number };

/** Fits a card-shaped rectangle (63:88) centered inside the fullscreen camera area. */
function computeCardFrame(areaWidth: number, areaHeight: number): CardFrameRect | null {
  if (areaWidth <= 0 || areaHeight <= 0) return null;
  const maxWidth = areaWidth * 0.84;
  const maxHeight = areaHeight * 0.64;

  let width = Math.min(maxWidth, maxHeight * CARD_ASPECT_RATIO);
  let height = width / CARD_ASPECT_RATIO;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * CARD_ASPECT_RATIO;
  }

  return {
    left: (areaWidth - width) / 2,
    top: (areaHeight - height) / 2,
    width,
    height,
  };
}

type BusyState = 'idle' | 'reading' | 'pricing';

type LastAdded = {
  cardId: string;
  name: string;
  number: string;
  price: number | null;
  image: string | null;
  note: string | null;
};

export default function ScanScreen() {
  const isFocused = useIsFocused();
  const router = useRouter();
  const insets = useSafeAreaInsets();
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
  const [cameraLayout, setCameraLayout] = useState({ width: 0, height: 0 });

  const [message, setMessage] = useState<string | null>(null);
  const [scanHint, setScanHint] = useState<string | null>(null);
  const scanHintRef = useRef<string | null>(null);
  const [lastAdded, setLastAdded] = useState<LastAdded | null>(null);
  const popAnim = useRef(new Animated.Value(0)).current;
  const cancelingRef = useRef(false);
  const visualLogRef = useRef<{ label: string; at: number } | null>(null);

  // Debug-video mode: when a video URI is saved in settings, the scanner plays that video
  // instead of the camera and runs the same OCR/scan pipeline on its frames.
  const [videoUri, setVideoUri] = useState<string | null>(null);
  const [videoSettingLoaded, setVideoSettingLoaded] = useState(false);
  const [videoEnded, setVideoEnded] = useState(false);
  const [videoSeconds, setVideoSeconds] = useState<{ position: number; duration: number } | null>(null);
  const videoSecondRef = useRef(-1);
  const videoMode = Boolean(videoUri);

  useEffect(() => {
    getSetting('defaultCollectionId').then((v) => { defaultCollectionRef.current = v || null; }).catch(() => {});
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

  // Pop-in animation for the "carta adicionada" confirmation.
  useEffect(() => {
    if (!lastAdded) return;
    popAnim.setValue(0);
    Animated.spring(popAnim, {
      toValue: 1,
      useNativeDriver: true,
      friction: 7,
      tension: 70,
    }).start();

    const timer = setTimeout(() => {
      Animated.timing(popAnim, {
        toValue: 0,
        duration: 220,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setLastAdded(null);
      });
    }, 4200);

    return () => clearTimeout(timer);
  }, [lastAdded, popAnim]);

  // Update the "carta adicionada" popup when the background MYP price request finishes.
  useEffect(
    () =>
      subscribePriceUpdates(({ cardId, result }) => {
        setLastAdded((prev) => {
          if (!prev || prev.cardId !== cardId) return prev;
          if (result.status === 'ok') {
            const data = result.data;
            const price = data.minPrice ?? null;
            const note = data.stale
              ? 'MYP Cards offline — usei o último preço salvo em cache.'
              : price == null
                ? 'Sem estoque no MYP Cards agora.'
                : prev.note === 'Buscando preço no MYP Cards...'
                  ? null
                  : prev.note;
            return {
              ...prev,
              name: data.card?.namePt || data.card?.name || prev.name,
              price,
              image: data.card?.image || prev.image,
              note,
            };
          }
          return { ...prev, note: 'Preço indisponível agora — toque na carta para atualizar depois.' };
        });
      }),
    []
  );

  const dismissPopup = useCallback(() => {
    Animated.timing(popAnim, {
      toValue: 0,
      duration: 160,
      easing: Easing.in(Easing.ease),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setLastAdded(null);
    });
  }, [popAnim]);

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
      setCameraReady(false);
      setCameraError(null);
      setCameraStatus('');
      setSlowOpening(false);
      setVideoEnded(false);
      setVideoSeconds(null);
      videoSecondRef.current = -1;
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
        setCameraReady(false);
      };
    }, [tracker])
  );

  const handleCameraLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setCameraLayout((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
  }, []);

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
    setCameraReady(false);
    setCameraError(null);
    setCameraStatus('');
    setSlowOpening(false);
    setScannerKey((value) => value + 1);
  }, [tracker]);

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
  }, [tracker]);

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
    setLastAdded({
      cardId,
      name: storedName,
      number: storedNumber,
      price: data.minPrice ?? null,
      image: card?.image || null,
      note,
    });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  }, []);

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
      setLastAdded({
        cardId,
        name: params.storedName,
        number: params.storedNumber,
        price: null,
        image: params.image,
        note: 'Buscando preço no MYP Cards...',
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      void enqueuePriceUpdate(cardId, {
        name: params.lookupName,
        number: params.storedNumber,
        edition: params.editionCode || undefined,
      });
    },
    []
  );

  /**
   * Confirms a candidate with MYP Cards in the background (authority for cards TCGdex
   * couldn't validate or disagreed with). Never blocks the camera/scanner UI.
   */
  const confirmWithMyp = useCallback(
    async (candidate: ScanCandidate, params: { edition?: string | null; preferCodeLookup: boolean }) => {
      try {
        const result = await fetchPrice(candidate.name, candidate.number, params.edition ?? undefined, {
          skipTcgdexCheck: true,
          preferCodeLookup: params.preferCodeLookup,
        });
        if (result.status === 'error') {
          setMessage(result.message);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
          return;
        }
        await storeCard(candidate.name, candidate.number, result.data);
      } catch (err) {
        setMessage(err instanceof Error ? err.message : 'Erro ao adicionar a carta');
      }
    },
    [storeCard]
  );

  const processCandidate = useCallback(
    async (candidate: ScanCandidate) => {
      if (busyRef.current !== 'idle') return;
      busyRef.current = 'pricing';
      setBusy('pricing');
      setLastAdded(null);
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
          });
          return;
        }

        // 3) TCGdex matched something but the OCR details (name/HP/stage/evolves-from)
        //    disagree with it — likely a misread number/print. Let MYP Cards confirm.
        if (check.status === 'found') {
          const nameMismatch = check.mismatches.some((m) => m.startsWith('name '));
          const editionCode = nameMismatch
            ? normalizeEditionCode(candidate.edition) || ''
            : check.card.setMypCode || normalizeEditionCode(candidate.edition) || '';
          setMessage('Confirmando carta no MYP Cards...');
          backgroundConfirm = () =>
            confirmWithMyp(candidate, {
              edition: editionCode || candidate.edition,
              preferCodeLookup: !nameMismatch,
            });
        } else {
          // 4) TCGdex could not confirm it (unmapped edition / new release / offline): MYP
          //    Cards remains the final authority for the card + price (already checked
          //    TCGdex once, so skip the duplicate catalog lookup).
          setMessage('Confirmando carta no MYP Cards...');
          backgroundConfirm = () =>
            confirmWithMyp(candidate, { edition: candidate.edition, preferCodeLookup: false });
        }
      } catch (err) {
        setMessage(err instanceof Error ? err.message : 'Erro ao adicionar a carta');
      } finally {
        busyRef.current = 'idle';
        setBusy('idle');
      }

      if (backgroundConfirm) void backgroundConfirm();
    },
    [addValidatedCard, confirmWithMyp]
  );

  const handleScanResult = useCallback(
    (event: { nativeEvent: ScanFrame }) => {
      if (!autoScanRef.current || busyRef.current !== 'idle') return;
      const frame = event?.nativeEvent;
      if (!frame || !Array.isArray(frame.lines)) return;

      const parsed = parseCardLines(frame.lines);
      const candidate = tracker.ingest(parsed, Date.now());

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
    [processCandidate, tracker]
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
      const now = Date.now();
      const last = visualLogRef.current;
      if (!last || last.label !== top.label || now - last.at > 800) {
        visualLogRef.current = { label: top.label, at: now };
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

      const scanCandidate = tracker.ingest(
        visualRecognition(candidate, matchedScore, margin),
        Date.now()
      );
      if (!scanCandidate) return;

      scanHintRef.current = null;
      setScanHint(null);
      void processCandidate(scanCandidate);
    },
    [processCandidate, tracker]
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
      scanHintRef.current = null;
      setScanHint(null);
      setCameraError(null);
      setLastAdded(null);
      setMessage(null);
      Haptics.selectionAsync().catch(() => {});
      setSetting('autoScan', value ? '1' : '0').catch(() => {});
    },
    [tracker]
  );

  const frame = computeCardFrame(cameraLayout.width, cameraLayout.height);
  const scannerActive = isFocused && autoScanLoaded && autoScan && busy === 'idle';
  const cameraUsable = Boolean(permission?.granted) && SCANNER_AVAILABLE && Boolean(ScannerView);
  const scannerUsable = videoMode ? SCANNER_AVAILABLE && Boolean(ScannerView) : cameraUsable;
  const permissionGranted = Boolean(permission?.granted);
  const cameraLayoutRef = cameraLayout;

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
      ) : videoMode && !scannerUsable ? (
        <View style={styles.unavailable}>
          <Text style={styles.unavailableTitle}>Leitor nativo indisponível</Text>
          <Text style={styles.unavailableText}>
            O modo vídeo precisa do módulo nativo de OCR. Instale o APK de preview/dev build para usar o modo vídeo.
          </Text>
        </View>
      ) : !videoMode && !permission?.granted ? (
        <View style={styles.permission}>
          {permission === null ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <>
              <Text style={styles.permissionTitle}>Acesso à câmera</Text>
              <Text style={styles.permissionText}>
                Precisamos da câmera para ler o nome e o número da carta automaticamente. Você também pode adicionar
                cartas manualmente pelo menu ☰.
              </Text>
              <TouchableOpacity style={styles.permissionButton} onPress={requestPermission}>
                <Text style={styles.primaryButtonText}>Permitir câmera</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      ) : !videoMode && !cameraUsable ? (
        <View style={styles.unavailable}>
          <Text style={styles.unavailableTitle}>Leitor nativo indisponível</Text>
          <Text style={styles.unavailableText}>
            O Expo Go não inclui o módulo de OCR. Instale o APK de preview para escanear com a câmera — ou abra o
            menu ☰ para adicionar manualmente.
          </Text>
        </View>
      ) : (
        <View style={styles.cameraWrap} onLayout={handleCameraLayout}>
          {isFocused && ScannerView ? (
            <ScannerView
              key={videoMode ? `video-${scannerKey}` : scannerKey}
              ref={scannerRef}
              style={styles.camera}
              active={scannerActive}
              torch={videoMode ? false : torch}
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

          {frame && (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <View
                style={[styles.dim, { left: 0, top: 0, width: cameraLayoutRef.width, height: frame.top }]}
              />
              <View
                style={[
                  styles.dim,
                  {
                    left: 0,
                    top: frame.top + frame.height,
                    width: cameraLayoutRef.width,
                    height: Math.max(0, cameraLayoutRef.height - frame.top - frame.height),
                  },
                ]}
              />
              <View style={[styles.dim, { left: 0, top: frame.top, width: frame.left, height: frame.height }]} />
              <View
                style={[
                  styles.dim,
                  {
                    left: frame.left + frame.width,
                    top: frame.top,
                    width: Math.max(0, cameraLayoutRef.width - frame.left - frame.width),
                    height: frame.height,
                  },
                ]}
              />
              <View
                style={[
                  styles.cardFrame,
                  { left: frame.left, top: frame.top, width: frame.width, height: frame.height },
                  busy === 'pricing' && styles.cardFrameBusy,
                ]}
              />
            </View>
          )}
        </View>
      )}

      {/* Top controls are always available so the menu (and manual add) works even without camera permission. */}
      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <TouchableOpacity
          style={styles.menuButton}
          onPress={() => router.push('/menu')}
          accessibilityRole="button"
          accessibilityLabel="Abrir menu"
        >
          <Text style={styles.menuButtonIcon}>☰</Text>
        </TouchableOpacity>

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
          <View style={styles.popup}>
            <TouchableOpacity activeOpacity={0.92} style={styles.popupContent} onPress={dismissPopup}>
              {lastAdded.image ? (
                <Image source={{ uri: lastAdded.image }} style={styles.popupImage} resizeMode="contain" />
              ) : (
                <View style={styles.popupPlaceholder}>
                  <Text style={styles.popupPlaceholderText}>✓</Text>
                </View>
              )}
              <View style={styles.popupInfo}>
                <Text style={styles.popupBadge}>✓ CARTA ADICIONADA</Text>
                <Text style={styles.popupName} numberOfLines={1}>
                  {lastAdded.name}
                </Text>
                <Text style={styles.popupMeta}>
                  {lastAdded.number} •{' '}
                  {lastAdded.price == null && lastAdded.note === 'Buscando preço no MYP Cards...'
                    ? 'buscando preço…'
                    : formatBRL(lastAdded.price)}
                </Text>
                {lastAdded.note ? <Text style={styles.popupNote}>{lastAdded.note}</Text> : null}
                <Text style={styles.popupAttribution}>
                  Preços por{' '}
                  <Text style={styles.popupLink} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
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
              <Text style={styles.popupCloseText}>🗑</Text>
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
  permissionTitle: { fontSize: 18, fontWeight: 'bold', color: '#fff' },
  permissionText: { textAlign: 'center', color: '#dee2e6', lineHeight: 21 },
  permissionButton: {
    backgroundColor: '#E63946',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 4,
  },
  unavailable: { flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center', gap: 8 },
  unavailableTitle: { fontSize: 17, fontWeight: 'bold', color: '#fff' },
  unavailableText: { textAlign: 'center', color: '#dee2e6', lineHeight: 21 },
  dim: { position: 'absolute', backgroundColor: 'rgba(0,0,0,0.52)' },
  cardFrame: {
    position: 'absolute',
    borderWidth: 3,
    borderColor: 'rgba(255,255,255,0.95)',
    borderRadius: 16,
  },
  cardFrameBusy: { borderColor: '#4CAF50' },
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
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: '#e7f5ec',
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
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
  },
  popupCloseText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 18,
  },
  popupImage: { width: 52, height: 72, borderRadius: 6, backgroundColor: '#f1f3f5' },
  popupPlaceholder: {
    width: 52,
    height: 72,
    borderRadius: 6,
    backgroundColor: '#e7f5ec',
    alignItems: 'center',
    justifyContent: 'center',
  },
  popupPlaceholderText: { fontSize: 26, color: '#1b7a3d', fontWeight: '800' },
  popupInfo: { flex: 1, paddingRight: 26 },
  popupBadge: { fontSize: 10, fontWeight: '800', color: '#1b7a3d', letterSpacing: 0.7 },
  popupName: { fontSize: 16, fontWeight: '800', color: '#212529', marginTop: 2 },
  popupMeta: { fontSize: 13, fontWeight: '700', color: '#E63946', marginTop: 2 },
  popupNote: { fontSize: 11, color: '#6c757d', marginTop: 2 },
  popupAttribution: { fontSize: 10, color: '#adb5bd', marginTop: 4 },
  popupLink: { color: '#E63946', textDecorationLine: 'underline' },
});
