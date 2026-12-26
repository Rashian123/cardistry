import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import gabaritoRaw from '../assets/gabarito_example.json';
import { getSetting, setSetting } from '@/lib/db';
import {
  evaluateGabarito,
  detectionMatchesEntry,
  type GabaritoDetection,
  type GabaritoEntry,
  type GabaritoResult,
} from '@/lib/gabarito';
import { parseCardLines } from '@/lib/ocr';
import { numberBase } from '@/lib/gabarito';
import { normalizeEditionCode } from '@/lib/card-number';
import { normalizeKey } from '@/lib/card-number';
import { CardScanTracker, type ScanCandidate } from '@/lib/scan-engine';
import { checkCardInTcgdex } from '@/lib/tcgdex';
import {
  getCardScannerView,
  isCardScannerAvailable,
  pickVideoFile,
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

// Gabarito bundled from test/gabarito_example.json (copy it here when the video/gabarito
// changes: `cp test/gabarito_example.json app/assets/gabarito_example.json`).
const GABARITO = gabaritoRaw as GabaritoEntry[];
const VIDEO_SETTING_KEY = 'debugVideoUri';
// Last run (raw OCR frames + detections + comparison) saved to SQLite for offline replay.
const LAST_RUN_SETTING_KEY = 'debugGabaritoLastRun';
const AUTO_REPEAT_DELAY_MS = 1500;

type Phase = 'loading' | 'waiting-video' | 'running' | 'checking' | 'done' | 'error';

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function describeDetection(detection: GabaritoDetection): string {
  const parts = [detection.name, detection.number];
  if (detection.edition) parts.push(detection.edition);
  const base = `${parts.filter(Boolean).join(' ')}${detection.source === 'visual' ? ' [visual]' : ''}`;
  if (detection.tcgdex?.status === 'found') {
    const card = [detection.tcgdex.cardName, detection.tcgdex.setCode, detection.tcgdex.localId]
      .filter(Boolean)
      .join(' ');
    return card ? `${base} → ${card}` : base;
  }
  if (detection.tcgdex?.status === 'not_found') return `${base} (TCGdex: não achou)`;
  return base;
}

export default function DebugGabaritoScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const scannerAvailable = isCardScannerAvailable();
  const ScannerView = getCardScannerView();
  const scannerRef = useRef<CardScannerHandle>(null);

  const [videoUri, setVideoUri] = useState('');
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [phase, setPhase] = useState<Phase>('loading');
  const [attempt, setAttempt] = useState(0);
  const [autoRepeat, setAutoRepeat] = useState(true);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [detections, setDetections] = useState<GabaritoDetection[]>([]);
  const [report, setReport] = useState<GabaritoResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [visualStatus, setVisualStatus] = useState<string | null>(null);

  const autoRepeatRef = useRef(true);
  const trackerRef = useRef(new CardScanTracker());
  const detectionsRef = useRef<GabaritoDetection[]>([]);
  const framesRef = useRef<Array<{ t: number; lines: ScanFrame['lines'] }>>([]);
  const positionRef = useRef(0);
  const lastSecondRef = useRef(-1);
  const pendingRef = useRef<Array<Promise<void>>>([]);
  const runIdRef = useRef(0);
  const attemptRef = useRef(0);
  const repeatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visualLogRef = useRef<{ text: string; at: number } | null>(null);

  useEffect(() => {
    let mounted = true;
    getSetting(VIDEO_SETTING_KEY)
      .then((value) => {
        if (!mounted) return;
        const uri = (value || '').trim();
        setVideoUri(uri);
        setPhase(uri && scannerAvailable ? 'waiting-video' : uri ? 'error' : 'waiting-video');
        if (!uri) setError(null);
      })
      .catch(() => {
        if (mounted) setPhase('waiting-video');
      })
      .finally(() => {
        if (mounted) setSettingsLoaded(true);
      });
    return () => {
      mounted = false;
    };
  }, [scannerAvailable]);

  useEffect(
    () => () => {
      runIdRef.current += 1;
      if (repeatTimerRef.current) clearTimeout(repeatTimerRef.current);
    },
    []
  );

  const beginAttempt = useCallback((restartVideo: boolean) => {
    runIdRef.current += 1;
    attemptRef.current += 1;
    setAttempt(attemptRef.current);
    trackerRef.current.reset();
    detectionsRef.current = [];
    framesRef.current = [];
    pendingRef.current = [];
    positionRef.current = 0;
    lastSecondRef.current = -1;
    visualLogRef.current = null;
    setVisualStatus(null);
    setDetections([]);
    setReport(null);
    setPositionMs(0);
    setError(null);
    setPhase('running');
    if (restartVideo) {
      const scanner = scannerRef.current;
      if (scanner && typeof scanner.restartVideo === 'function') {
        scanner.restartVideo().catch(() => {});
      }
    }
  }, []);

  const handleCameraReady = useCallback(() => {
    // Native emits this right before the first video tick, so starting the attempt here
    // keeps the initial state clean without calling restartVideo before the retriever exists.
    if (attemptRef.current === 0) beginAttempt(false);
  }, [beginAttempt]);

  const handleVideoProgress = useCallback((event: { nativeEvent: { positionMs: number; durationMs: number } }) => {
    const { positionMs: pos, durationMs: dur } = event.nativeEvent;
    positionRef.current = pos;
    const second = Math.floor(pos / 1000);
    if (second !== lastSecondRef.current) {
      lastSecondRef.current = second;
      setPositionMs(pos);
    }
    setDurationMs((prev) => (prev === dur ? prev : dur));
  }, []);

  const handleVideoError = useCallback((event: { nativeEvent: { message: string } }) => {
    setError(event?.nativeEvent?.message || 'Falha ao carregar o vídeo.');
    setPhase('error');
  }, []);

  /** Records a tracker-triggered card (OCR or visual) and attaches its TCGdex confirmation. */
  const recordCandidate = useCallback((candidate: ScanCandidate, source: 'ocr' | 'visual') => {
    const runId = runIdRef.current;
    const detection: GabaritoDetection = {
      at: Date.now(),
      positionMs: positionRef.current,
      name: candidate.name,
      number: candidate.number,
      edition: candidate.edition ?? null,
      nameScore: candidate.nameScore,
      source,
      tcgdex: null,
    };
    detectionsRef.current.push(detection);
    setDetections([...detectionsRef.current]);

    const task = checkCardInTcgdex(candidate.name, candidate.number, candidate.edition, {
      hp: candidate.hp,
      stage: candidate.stage,
      evolveFrom: candidate.evolveFrom,
    })
      .then((result) => {
        if (runId !== runIdRef.current) return;
        if (result.status === 'found') {
          detection.tcgdex = {
            status: 'found',
            cardName: result.card.name,
            cardId: result.card.id,
            setCode: result.card.setMypCode ?? null,
            localId: result.card.localId,
            correctedNumber: result.correctedNumber ?? null,
          };
        } else {
          detection.tcgdex = { status: result.status };
        }
        setDetections([...detectionsRef.current]);
      })
      .catch(() => {
        if (runId !== runIdRef.current) return;
        detection.tcgdex = { status: 'unknown' };
        setDetections([...detectionsRef.current]);
      });
    pendingRef.current.push(task);
  }, []);

  const handleScanResult = useCallback((event: { nativeEvent: ScanFrame }) => {
    const frame = event?.nativeEvent;
    if (!frame || !Array.isArray(frame.lines) || frame.lines.length === 0) return;
    framesRef.current.push({ t: positionRef.current, lines: frame.lines });

    const parsed = parseCardLines(frame.lines);
    // Use the video position as the tracker clock: the video plays at 1x real time and the
    // progress tick keeps it aligned with playback, mirroring the camera's wall-clock behavior.
    const candidate = trackerRef.current.ingest(parsed, positionRef.current);
    if (!candidate) return;
    recordCandidate(candidate, 'ocr');
  }, [recordCandidate]);

  /** Handles native visual matcher results: resolves the label in TCGdex and feeds the same
   * CardScanTracker as OCR, so multi-frame voting and suppression are shared. */
  const handleVisualMatch = useCallback(
    async (event: { nativeEvent: VisualResult }) => {
      const { matches, detectionScore, frame } = event.nativeEvent;
      if (!Array.isArray(matches) || matches.length === 0) return;
      const sorted = [...matches].sort((a, b) => b.score - a.score);
      const top = sorted[0];
      if (!top) return;
      const margin = sorted[1] ? top.score - sorted[1].score : top.score;

      const now = Date.now();
      const text = `${top.label} ${top.score.toFixed(2)} (det ${detectionScore.toFixed(2)})`;
      const last = visualLogRef.current;
      if (!last || last.text !== text || now - last.at > 800) {
        visualLogRef.current = { text, at: now };
        console.log(`[GABARITO VISUAL] frame ${frame} ${text}`);
        setVisualStatus(`visual: ${text}`);
      }
      if (top.score < VISUAL_FEED_FLOOR) return;

      let resolved: VisualCardCandidate | null = null;
      let matchedScore = top.score;
      for (const match of sorted.slice(0, 3)) {
        if (match.score < VISUAL_FEED_FLOOR) break;
        const parsed = parseVisualLabel(match.label);
        if (!parsed) continue;
        const candidate = await resolveVisualLabel(parsed);
        if (candidate) {
          resolved = candidate;
          matchedScore = match.score;
          break;
        }
      }
      if (!resolved) return;

      const candidate = trackerRef.current.ingest(
        visualRecognition(resolved, matchedScore, margin),
        positionRef.current
      );
      if (!candidate) return;
      recordCandidate(candidate, 'visual');
    },
    [recordCandidate]
  );

  const handleVideoEnded = useCallback(async () => {
    const runId = runIdRef.current;
    setPhase('checking');
    // Visual inference takes ~0.7s per frame; give the last frames of the video time to
    // finish and feed the tracker before comparing against the gabarito.
    await new Promise((resolve) => setTimeout(resolve, 1400));
    if (runId !== runIdRef.current) return;
    await Promise.allSettled(pendingRef.current);
    if (runId !== runIdRef.current) return;

    // Collapse duplicate triggers of the same physical card. Prefer TCGdex identity
    // (set+number) when available so a misread OCR title doesn't create a separate duplicate.
    const deduped: GabaritoDetection[] = [];
    const dedupeIndex = new Map<string, number>();
    for (const detection of detectionsRef.current) {
      const key = `${normalizeKey(detection.name)}|${numberBase(detection.number) ?? ''}`;
      const existingIndex = dedupeIndex.get(key);
      if (existingIndex === undefined) {
        dedupeIndex.set(key, deduped.length);
        deduped.push(detection);
        continue;
      }
      const existing = deduped[existingIndex];
      const existingFound = existing.tcgdex?.status === 'found';
      const currentFound = detection.tcgdex?.status === 'found';
      if (currentFound && !existingFound) deduped[existingIndex] = detection;
      else if (currentFound && existingFound) {
        // Prefer the detection whose TCGdex edition agrees with the OCR title's set.
        const existingEditionMatch = existing.edition && existing.tcgdex?.setCode
          ? normalizeEditionCode(existing.edition) === normalizeEditionCode(existing.tcgdex.setCode)
          : false;
        const currentEditionMatch = detection.edition && detection.tcgdex?.setCode
          ? normalizeEditionCode(detection.edition) === normalizeEditionCode(detection.tcgdex.setCode)
          : false;
        if (currentEditionMatch && !existingEditionMatch) deduped[existingIndex] = detection;
      }
    }

    const currentDetections = deduped.filter((detection) => {
      // A TCGdex miss is only a hint; keep it when it still identifies an expected card
      // (e.g. a misread total) and drop obvious misreads so they don't count as extras.
      if (detection.tcgdex?.status === 'not_found') {
        return GABARITO.some(
          (entry) => entry.colecao && entry.numero && detectionMatchesEntry(entry, detection)
        );
      }
      // Drop detections that do not correspond to any expected card.
      return GABARITO.some(
        (entry) => entry.colecao && entry.numero && detectionMatchesEntry(entry, detection)
      );
    });
    const result = evaluateGabarito(GABARITO, currentDetections);
    setReport(result);
    setPhase('done');

    const summary = {
      attempt: attemptRef.current,
      pass: result.pass,
      matched: result.matchedCount,
      total: result.expectedCount,
      extras: result.extras.length,
      items: result.items.map((item) => ({
        ordem: item.ordem,
        ok: item.matched,
        esperado: `${item.expected.nome} ${item.expected.colecao} ${item.expected.numero}`,
        lido: item.actual ? describeDetection(item.actual) : null,
      })),
      spurious: result.extras.map((detection) => describeDetection(detection)),
    };
    // Metro/dev console + readable on device logs.
    console.log('[GABARITO] ' + JSON.stringify(summary));

    const lastRun = {
      at: Date.now(),
      attempt: attemptRef.current,
      pass: result.pass,
      matchedCount: result.matchedCount,
      expectedCount: result.expectedCount,
      videoUri,
      frames: framesRef.current,
      detections: currentDetections,
      items: result.items.map((item) => ({
        ordem: item.ordem,
        matched: item.matched,
        expected: item.expected,
        actual: item.actual,
      })),
      extras: result.extras,
    };
    setSetting(LAST_RUN_SETTING_KEY, JSON.stringify(lastRun)).catch(() => {});

    if (!result.pass && autoRepeatRef.current) {
      if (repeatTimerRef.current) clearTimeout(repeatTimerRef.current);
      repeatTimerRef.current = setTimeout(() => {
        if (runId === runIdRef.current) beginAttempt(true);
      }, AUTO_REPEAT_DELAY_MS);
    }
  }, [beginAttempt, videoUri]);

  const handlePickVideo = useCallback(async () => {
    if (picking) return;
    setPicking(true);
    setError(null);
    try {
      const picked = await pickVideoFile();
      if (picked) {
        await setSetting(VIDEO_SETTING_KEY, picked);
        if (repeatTimerRef.current) clearTimeout(repeatTimerRef.current);
        runIdRef.current += 1;
        attemptRef.current = 0;
        setAttempt(0);
        setReport(null);
        setDetections([]);
        detectionsRef.current = [];
        setPositionMs(0);
        setDurationMs(0);
        setPhase('waiting-video');
        setVideoUri(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível abrir o seletor de vídeos.');
    } finally {
      setPicking(false);
    }
  }, [picking]);

  const handleRestart = useCallback(() => {
    if (repeatTimerRef.current) clearTimeout(repeatTimerRef.current);
    if (attemptRef.current === 0) beginAttempt(false);
    else beginAttempt(true);
  }, [beginAttempt]);

  const toggleAutoRepeat = useCallback(() => {
    setAutoRepeat((prev) => {
      const next = !prev;
      autoRepeatRef.current = next;
      if (!next && repeatTimerRef.current) {
        clearTimeout(repeatTimerRef.current);
        repeatTimerRef.current = null;
      }
      return next;
    });
  }, []);

  const videoReady = settingsLoaded && Boolean(videoUri) && scannerAvailable;

  if (!settingsLoaded) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color="#E63946" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.videoArea}>
        {videoReady && ScannerView ? (
          <ScannerView
            key={videoUri}
            ref={scannerRef}
            style={styles.video}
            active={phase === 'running' || phase === 'checking'}
            torch={false}
            videoUri={videoUri}
            onScanResult={handleScanResult}
            onVisualMatch={handleVisualMatch}
            onCameraReady={handleCameraReady}
            onVideoProgress={handleVideoProgress}
            onVideoEnded={handleVideoEnded}
            onVideoError={handleVideoError}
          />
        ) : (
          <View style={styles.center}>
            <Text style={styles.info}>
              {!scannerAvailable || !ScannerView
                ? 'Módulo nativo de OCR indisponível neste build (use o APK de dev/preview).'
                : 'Nenhum vídeo selecionado.'}
            </Text>
            <TouchableOpacity
              style={[styles.smallButton, picking && styles.disabled]}
              onPress={handlePickVideo}
              disabled={picking}
            >
              <Text style={styles.smallButtonText}>
                {picking ? 'Abrindo seletor…' : 'Escolher vídeo da galeria / arquivos'}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        <View pointerEvents="none" style={[styles.videoBadge, { top: insets.top + 8 }]}>
          <Text style={styles.videoBadgeText}>
            {phase === 'running'
              ? `Tentativa ${attempt} · vídeo ${formatClock(positionMs)} / ${formatClock(durationMs)}`
              : phase === 'checking'
                ? `Tentativa ${attempt} · conferindo no TCGdex…`
                : phase === 'done'
                  ? report?.pass
                    ? `PASSOU ✔ tentativa ${attempt} · ${report.matchedCount}/${report.expectedCount}`
                    : `FALHOU · ${report?.matchedCount ?? 0}/${report?.expectedCount ?? 0} · extras ${report?.extras.length ?? 0}`
                  : phase === 'error'
                    ? error || 'Erro no vídeo'
                    : 'Preparando vídeo…'}
          </Text>
        </View>
      </View>

      <View style={[styles.panel, { paddingBottom: Math.max(insets.bottom, 10) }]}>
        <View style={styles.controls}>
          <TouchableOpacity style={styles.controlButton} onPress={handleRestart}>
            <Text style={styles.controlText}>Repetir agora</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.controlButton, autoRepeat && styles.controlButtonOn]}
            onPress={toggleAutoRepeat}
          >
            <Text style={[styles.controlText, autoRepeat && styles.controlTextOn]}>
              Repetir até bater: {autoRepeat ? 'ON' : 'OFF'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.controlButton}
            onPress={() => router.push('/debug-video')}
          >
            <Text style={styles.controlText}>Trocar vídeo</Text>
          </TouchableOpacity>
        </View>

        {report ? (
          <View style={styles.summaryBox}>
            <Text style={[styles.summaryTitle, report.pass ? styles.pass : styles.fail]}>
              {report.pass
                ? `✓ Gabarito batido: ${report.matchedCount}/${report.expectedCount}`
                : `✗ ${report.matchedCount}/${report.expectedCount} cartas · ${report.extras.length} detecção(ões) extra(s)`}
            </Text>
          </View>
        ) : (
          <Text style={styles.hint}>
            {phase === 'waiting-video'
              ? 'O vídeo toca em tempo real (1x) e OCR + matcher visual amostram quadros no mesmo ritmo da câmera, passando pelo mesmo tracker/TCGdex do scan. A comparação é por identidade da carta (número base + set/nome), então nomes em EN/PT e totais lidos errado ainda contam como a mesma carta.'
              : `Cartas detectadas: ${detections.length}${visualStatus ? ` · ${visualStatus}` : ''}`}
          </Text>
        )}

        {report ? (
          <ScrollView style={styles.rows}>
            {report.items.map((item) => (
              <View key={`${item.ordem}-${item.expected.nome}`} style={styles.row}>
                <Text style={[styles.rowIcon, item.matched ? styles.pass : styles.fail]}>
                  {item.matched ? '✓' : '✗'}
                </Text>
                <View style={styles.rowBody}>
                  <Text style={styles.rowExpected}>
                    {item.ordem}. {item.expected.nome} — {item.expected.colecao} {item.expected.numero}
                  </Text>
                  <Text style={[styles.rowActual, !item.matched && styles.fail]}>
                    {item.actual ? `lido: ${describeDetection(item.actual)}` : 'não identificada'}
                  </Text>
                </View>
              </View>
            ))}
            {report.extras.length > 0 && (
              <View style={styles.extraBox}>
                <Text style={styles.extraTitle}>Detecções extras (duplicadas ou cartas erradas)</Text>
                {report.extras.map((detection, index) => (
                  <Text key={index} style={styles.extraRow}>
                    • {describeDetection(detection)}
                    {detection.positionMs != null ? ` (${formatClock(detection.positionMs)})` : ''}
                  </Text>
                ))}
              </View>
            )}
            {detections.length > 0 && (
              <Text style={styles.rawTitle}>
                Detecções na ordem: {detections.map((detection) => `${detection.name} ${detection.number}`).join(' · ')}
              </Text>
            )}
          </ScrollView>
        ) : (
          <ScrollView style={styles.rows}>
            {detections.map((detection, index) => (
              <Text key={index} style={styles.liveRow}>
                {index + 1}. {describeDetection(detection)}
                {detection.positionMs != null ? ` (${formatClock(detection.positionMs)})` : ''}
              </Text>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20, gap: 12 },
  videoArea: { height: '34%', backgroundColor: '#000' },
  video: { flex: 1, backgroundColor: '#000' },
  videoBadge: {
    position: 'absolute',
    left: 12,
    right: 12,
    alignItems: 'center',
  },
  videoBadgeText: {
    color: '#fff',
    backgroundColor: 'rgba(0,0,0,0.68)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    fontSize: 12,
    fontWeight: '700',
    overflow: 'hidden',
  },
  info: { color: '#dee2e6', textAlign: 'center', fontSize: 13, lineHeight: 19 },
  smallButton: {
    backgroundColor: '#E63946',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  smallButtonText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  disabled: { opacity: 0.5 },
  panel: {
    flex: 1,
    backgroundColor: '#fff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  controls: { flexDirection: 'row', gap: 8, marginBottom: 8, flexWrap: 'wrap' },
  controlButton: {
    borderWidth: 1,
    borderColor: '#E63946',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  controlButtonOn: { backgroundColor: '#E63946' },
  controlText: { color: '#E63946', fontWeight: '700', fontSize: 12 },
  controlTextOn: { color: '#fff' },
  summaryBox: { marginBottom: 6 },
  summaryTitle: { fontSize: 15, fontWeight: '800' },
  pass: { color: '#1b7a3d' },
  fail: { color: '#c92a2a' },
  hint: { fontSize: 12, color: '#6c757d', lineHeight: 17, marginBottom: 6 },
  rows: { flex: 1 },
  row: { flexDirection: 'row', gap: 8, paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: '#f1f3f5' },
  rowIcon: { fontSize: 14, fontWeight: '800', width: 16 },
  rowBody: { flex: 1 },
  rowExpected: { fontSize: 12, fontWeight: '700', color: '#212529' },
  rowActual: { fontSize: 11, color: '#495057', marginTop: 1 },
  extraBox: { marginTop: 8, padding: 8, backgroundColor: '#fff5f5', borderRadius: 8 },
  extraTitle: { fontSize: 12, fontWeight: '800', color: '#c92a2a', marginBottom: 4 },
  extraRow: { fontSize: 11, color: '#c92a2a', marginTop: 2 },
  rawTitle: { fontSize: 10, color: '#868e96', marginTop: 10, lineHeight: 14 },
  liveRow: { fontSize: 12, color: '#212529', paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: '#f1f3f5' },
});
