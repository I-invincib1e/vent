/**
 * Turn-taking primitives for the live call loop (ADR-030). Everything here is pure and dependency-free so
 * it can be unit-tested without Twilio, Deepgram, or a database.
 *
 * Three problems these solve, all of which made calls "feel odd":
 *  1. The agent was considered silent as soon as TTS finished *generating*, even though Twilio was still
 *     *playing* buffered audio. `PlaybackTracker` follows Twilio `mark` acknowledgements instead.
 *  2. Listening noises ("mm-hm", "yeah") cut the agent off mid-sentence. `isBackchannel` filters them.
 *  3. An interrupted reply was stored in history in full, so the model believed the caller heard words they
 *     never heard. `truncateToSpoken` trims the stored reply to what was probably played.
 */

const FILLERS = new Set([
  "uh", "um", "umm", "uhh", "er", "erm", "hm", "hmm", "hmmm", "mm", "mmm", "mhm", "mmhm", "mhmm",
  "uhhuh", "uhuh", "huh", "ah", "oh", "ooh", "aha", "yeah", "yep", "yup", "yes", "ok", "okay", "right",
  "sure", "alright", "gotcha", "cool", "great", "nice", "wow", "i see", "got it",
]);

function normalizeTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, " ")
    .replace(/-/g, "") // "uh-huh" -> "uhhuh", "mm-hm" -> "mmhm"
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * True when the caller's speech is only listening noise and should NOT interrupt the agent.
 * Rule: every token must be a known filler. Any other word ("stop", "wait", "no", a name, a number)
 * counts as a real interruption, so a short "no" or "wait" still cuts the agent off.
 */
export function isBackchannel(text: string): boolean {
  const tokens = normalizeTokens(text);
  if (tokens.length === 0) return true;
  // Allow the two-word fillers "i see" and "got it" by checking the joined phrase too.
  if (FILLERS.has(tokens.join(" "))) return true;
  return tokens.every((t) => FILLERS.has(t));
}

/**
 * Trims `text` to roughly the fraction of it the caller heard, cutting at a word boundary and adding an
 * ellipsis. `playedFraction` is clamped to [0, 1]. Returns "" when nothing was played.
 * This is a heuristic: Twilio tells us how many audio chunks were played, not which words.
 */
export function truncateToSpoken(text: string, playedFraction: number): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const f = Number.isFinite(playedFraction) ? Math.min(1, Math.max(0, playedFraction)) : 0;
  if (f >= 1) return trimmed;
  if (f === 0) return "";
  const words = trimmed.split(/\s+/);
  const keep = Math.floor(words.length * f);
  if (keep === 0) return "";
  return `${words.slice(0, keep).join(" ")}…`;
}

/**
 * Tracks which agent audio Twilio has actually played, using the `mark` event: after each audio chunk we
 * send a uniquely named mark, and Twilio echoes it back when that chunk finishes playing. On `clear`,
 * Twilio echoes every still-pending mark immediately; those must not count as "played", so `interrupt()`
 * forgets the pending names first.
 *
 * Safety net: if a mark is never echoed (dropped message, Twilio quirk), `isPlaying()` would stay true
 * forever and the agent would treat every later "yes" as a listening noise. So we also track when the
 * audio *should* have finished (mu-law 8 kHz is 8 bytes per millisecond) and stop reporting "playing"
 * shortly after that, marks or not.
 */
const MULAW_BYTES_PER_MS = 8;
const PLAYBACK_GRACE_MS = 1500;

export class PlaybackTracker {
  private pending = new Set<string>();
  private sent = 0;
  private played = 0;
  private seq = 0;
  private turn = 0;
  /** Wall-clock time (ms) at which everything sent so far should have finished playing. */
  private playheadEndsAt = 0;

  /** Start a new agent turn: resets counters and invalidates marks from earlier turns. */
  beginTurn(): void {
    this.turn += 1;
    this.pending.clear();
    this.sent = 0;
    this.played = 0;
    this.seq = 0;
    this.playheadEndsAt = 0;
  }

  /**
   * Call once per audio chunk sent to Twilio, passing the chunk's size in bytes of mu-law audio.
   * Returns the mark name to send right after the chunk.
   */
  nextMark(audioBytes = 0, now: number = Date.now()): string {
    const name = `t${this.turn}-${this.seq++}`;
    this.pending.add(name);
    this.sent += 1;
    this.playheadEndsAt = Math.max(this.playheadEndsAt, now) + audioBytes / MULAW_BYTES_PER_MS;
    return name;
  }

  /** Call when Twilio echoes a `mark`. Unknown or stale names are ignored. */
  onMark(name: string): void {
    if (this.pending.delete(name)) this.played += 1;
  }

  /** True while Twilio still has agent audio queued or playing (and it has not overrun its expected end). */
  isPlaying(now: number = Date.now()): boolean {
    return this.pending.size > 0 && now <= this.playheadEndsAt + PLAYBACK_GRACE_MS;
  }

  /** Fraction of this turn's audio chunks the caller has heard so far (0 when nothing was sent). */
  playedFraction(): number {
    return this.sent === 0 ? 0 : this.played / this.sent;
  }

  /**
   * Barge-in: returns the played fraction at the moment of interruption, then forgets all pending marks so
   * the echo Twilio sends after `clear` is not mistaken for playback.
   */
  interrupt(): number {
    const fraction = this.playedFraction();
    this.pending.clear();
    return fraction;
  }
}

/** Latency summary for a call: nearest-rank percentiles over per-turn measurements, in milliseconds. */
export type LatencySummary = { count: number; p50: number; p95: number; max: number };

export function summarizeLatencies(samples: number[]): LatencySummary | null {
  const sorted = samples.filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
  return { count: sorted.length, p50: rank(0.5), p95: rank(0.95), max: sorted[sorted.length - 1]! };
}

/**
 * Reassembles a caller's full utterance from Deepgram results.
 *
 * Deepgram can split one spoken thought into several `is_final` segments (any short pause does it) and
 * only marks the last with `speech_final`. Acting on the `speech_final` segment alone drops everything the
 * caller said before it, so the agent answers the tail of the sentence. This collects `is_final` segments
 * and releases the joined text when the turn ends (`speech_final`, or Deepgram's `UtteranceEnd` which
 * arrives as an empty speech-final result).
 */
export class UtteranceAssembler {
  private parts: string[] = [];

  /** Returns the complete utterance when the caller's turn is over, otherwise null. */
  push(result: { text: string; isFinal: boolean; speechFinal: boolean }): string | null {
    const text = result.text.trim();
    if (result.isFinal && text) this.parts.push(text);
    if (!result.speechFinal) return null;
    const utterance = this.parts.join(" ").trim();
    this.parts = [];
    return utterance || null;
  }

  /** True when finalized text is waiting for the turn to end. */
  hasPending(): boolean {
    return this.parts.length > 0;
  }
}
