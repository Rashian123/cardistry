// Multi-frame evidence accumulator for continuous (auto) card scanning.
//
// A card passed quickly in front of the camera may only be visible for a few analyzed
// frames, and individual frames can have noisy OCR. This tracker combines consecutive
// frames into a candidate (name + collector number) and triggers as soon as the evidence
// is solid:
//   - one confident frame (large title in the top band + number), or
//   - two consistent frames for weaker/alternate name candidates.
// Once a candidate triggers, it is suppressed while the same card stays in view so a
// stationary card is not added over and over; swapping to another card works right away.
import { normalizeEditionCode, normalizeKey, parseCardNumber } from './card-number';
import type { CardStage, RecognizedCard } from './ocr';

export type ScanCandidate = {
  /** Unique key: normalized name + canonical number. */
  key: string;
  name: string;
  number: string;
  /** Edition/set code seen in at least one frame (e.g. "MEP"), used for slashless promos. */
  edition?: string | null;
  /** Structured fields seen in any frame, used to cross-check a TCGdex match (no extra cost). */
  hp?: number | null;
  stage?: CardStage;
  evolveFrom?: string | null;
  nameKey: string;
  numberKey: string;
  nameScore: number;
  /** Frames where this name was the top parser candidate. */
  topFrames: number;
  /** Frames where this name appeared (top or alternate candidate). */
  frames: number;
  firstSeenAt: number;
  lastSeenAt: number;
};

type VoteEntry = ScanCandidate & { weight: number };

type SuppressedEntry = {
  nameKey: string;
  numberKey: string;
  /** Collector number without the set total ("034/103" and "034/1030" share "34"). */
  baseNumberKey: string;
  edition: string | null;
  lastSeenAt: number;
  /** Short window after adding where any title with the same number is the same card. */
  lockoutUntil: number;
};

export type CardScanTrackerOptions = {
  /** Frames older than this are discarded from votes. */
  windowMs?: number;
  /** A handled card stays suppressed until it has not been seen in any frame for this long. */
  leaveMs?: number;
  /** Single-frame title score that is confident enough to trigger immediately. */
  strongSingleFrameScore?: number;
  /** Post-add lockout (same number, different OCR title) before the card leaves the frame. */
  lockoutMs?: number;
};

const DEFAULT_OPTIONS = {
  windowMs: 1800,
  leaveMs: 1800,
  strongSingleFrameScore: 70,
  lockoutMs: 3500,
};

const ALTERNATE_WEIGHT = 0.35;
const MIN_ALTERNATE_FRAMES = 3;

function baseNumberKey(canonical: string): string {
  const slash = canonical.indexOf('/');
  if (slash >= 0) return canonical.slice(0, slash);
  const match = canonical.match(/^([a-z]+)?(\d+)$/);
  if (match) return `${match[1] ?? ''}${match[2]}`;
  return canonical;
}

function editionsCompatible(a: string | null | undefined, b: string | null | undefined): boolean {
  const edA = normalizeEditionCode(a);
  const edB = normalizeEditionCode(b);
  return !edA || !edB || edA === edB;
}

export class CardScanTracker {
  private readonly windowMs: number;
  private readonly leaveMs: number;
  private readonly strongSingleFrameScore: number;
  private readonly lockoutMs: number;
  private readonly votes = new Map<string, VoteEntry>();
  private readonly suppressed = new Map<string, SuppressedEntry>();

  constructor(options: CardScanTrackerOptions = {}) {
    this.windowMs = options.windowMs ?? DEFAULT_OPTIONS.windowMs;
    this.leaveMs = options.leaveMs ?? DEFAULT_OPTIONS.leaveMs;
    this.strongSingleFrameScore = options.strongSingleFrameScore ?? DEFAULT_OPTIONS.strongSingleFrameScore;
    this.lockoutMs = options.lockoutMs ?? DEFAULT_OPTIONS.lockoutMs;
  }

  reset(): void {
    this.votes.clear();
    this.suppressed.clear();
  }

  /**
   * Feeds one parsed OCR frame. Returns a ready candidate to look up, or null.
   */
  ingest(parsed: RecognizedCard, now: number): ScanCandidate | null {
    this.pruneVotes(now);

    const names = (parsed.nameCandidates || []).map((n) => String(n).trim()).filter(Boolean).slice(0, 2);
    const nameKeys = names.map((n) => normalizeKey(n)).filter(Boolean);
    const number = parsed.number ? parseCardNumber(parsed.number) : null;
    const edition = parsed.edition ? normalizeEditionCode(parsed.edition) : null;
    const numberBase = number ? baseNumberKey(number.canonical) : null;

    // Expire entries that have been out of view first, then keep active ones suppressed
    // while they are still being seen, even if the title or number is unreadable in this
    // frame (blur, glare, attack name mistaken for title).
    this.expireSuppressed(now);
    for (const entry of this.suppressed.values()) {
      const nameSeen = nameKeys.includes(entry.nameKey);
      const numberSeen =
        numberBase !== null &&
        entry.baseNumberKey === numberBase &&
        editionsCompatible(entry.edition, edition);
      if (nameSeen || numberSeen) {
        entry.lastSeenAt = now;
      }
    }

    if (!number || names.length === 0) {
      return null;
    }

    names.forEach((rawName, index) => {
      const nameKey = normalizeKey(rawName);
      if (!nameKey) return;
      if (this.findSuppressed(nameKey, number.canonical, numberBase ?? '', edition, now)) return;

      const key = `${nameKey}|${number.canonical}`;
      const isTop = index === 0;
      const weight = isTop ? 1 : ALTERNATE_WEIGHT;

      const existing = this.votes.get(key);
      if (existing) {
        existing.weight += weight;
        existing.frames += 1;
        existing.lastSeenAt = now;
        existing.number = number.display;
        if (edition) existing.edition = edition;
        if (parsed.hp != null) existing.hp = parsed.hp;
        if (parsed.stage) existing.stage = parsed.stage;
        if (parsed.evolveFrom) existing.evolveFrom = parsed.evolveFrom;
        if (isTop) {
          existing.topFrames += 1;
          existing.name = rawName;
          existing.nameScore = Math.max(existing.nameScore, parsed.nameScore || 0);
        }
      } else {
        this.votes.set(key, {
          key,
          name: rawName,
          number: number.display,
          edition: edition || null,
          hp: parsed.hp ?? null,
          stage: parsed.stage ?? null,
          evolveFrom: parsed.evolveFrom ?? null,
          nameKey,
          numberKey: number.canonical,
          nameScore: parsed.nameScore || 0,
          topFrames: isTop ? 1 : 0,
          frames: 1,
          weight,
          firstSeenAt: now,
          lastSeenAt: now,
        });
      }
    });

    const ready = Array.from(this.votes.values()).filter((entry) => this.isReady(entry, now));
    if (ready.length === 0) {
      return null;
    }

    // Prefer candidates that were the top parser result, then the heaviest evidence.
    ready.sort((a, b) => {
      const topDiff = Number(b.topFrames > 0) - Number(a.topFrames > 0);
      if (topDiff !== 0) return topDiff;
      return b.weight - a.weight;
    });

    const chosen = ready[0];
    const candidate: ScanCandidate = {
      key: chosen.key,
      name: chosen.name,
      number: chosen.number,
      edition: chosen.edition ?? null,
      hp: chosen.hp ?? null,
      stage: chosen.stage ?? null,
      evolveFrom: chosen.evolveFrom ?? null,
      nameKey: chosen.nameKey,
      numberKey: chosen.numberKey,
      nameScore: chosen.nameScore,
      topFrames: chosen.topFrames,
      frames: chosen.frames,
      firstSeenAt: chosen.firstSeenAt,
      lastSeenAt: chosen.lastSeenAt,
    };

    // Suppress the physical card until it leaves the view and clear votes so the next
    // card starts clean. The suppression matches by base number + compatible edition so
    // OCR misreads of the same card ("034/103" vs "034/1030", attack name as title) don't
    // add duplicates.
    this.suppressed.set(candidate.key, {
      nameKey: candidate.nameKey,
      numberKey: candidate.numberKey,
      baseNumberKey: baseNumberKey(candidate.numberKey),
      edition: candidate.edition ? normalizeEditionCode(candidate.edition) : null,
      lastSeenAt: now,
      lockoutUntil: now + this.lockoutMs,
    });
    this.votes.clear();

    return candidate;
  }

  /** Number of cards currently suppressed (handy for tests/debugging). */
  get suppressedCount(): number {
    return this.suppressed.size;
  }

  private findSuppressed(
    nameKey: string,
    numberKey: string,
    baseKey: string,
    edition: string | null,
    _now: number
  ): SuppressedEntry | null {
    for (const entry of this.suppressed.values()) {
      if (!editionsCompatible(entry.edition, edition)) continue;
      if (entry.nameKey === nameKey && entry.numberKey === numberKey) return entry;
      // Same collector number while the card is still in view = same physical card, even
      // when OCR re-reads a misread set total ("034/103" vs "034/1030") or picks an
      // attack name as the title ("Kommo-o" -> "Martelada").
      if (entry.baseNumberKey === baseKey) return entry;
    }
    return null;
  }

  private isReady(entry: VoteEntry, now: number): boolean {
    if (this.findSuppressed(entry.nameKey, entry.numberKey, baseNumberKey(entry.numberKey), entry.edition ?? null, now)) {
      return false;
    }
    if (entry.topFrames >= 1 && entry.nameScore >= this.strongSingleFrameScore) {
      return true;
    }
    if (entry.topFrames >= 2) {
      return true;
    }
    // Alternate name candidates only trigger with repeated, consistent evidence.
    return entry.topFrames === 0 && entry.frames >= MIN_ALTERNATE_FRAMES;
  }

  private pruneVotes(now: number): void {
    for (const [key, entry] of this.votes) {
      if (now - entry.lastSeenAt > this.windowMs) {
        this.votes.delete(key);
      }
    }
  }

  private expireSuppressed(now: number): void {
    for (const [key, entry] of this.suppressed) {
      if (now - entry.lastSeenAt > this.leaveMs) {
        this.suppressed.delete(key);
      }
    }
  }
}
