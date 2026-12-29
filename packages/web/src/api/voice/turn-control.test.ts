import { describe, it, expect } from "bun:test";
import { isBackchannel, truncateToSpoken, PlaybackTracker, summarizeLatencies, UtteranceAssembler } from "./turn-control";

describe("isBackchannel", () => {
  it("treats listening noises as backchannel", () => {
    for (const s of ["mm-hm", "Uh-huh.", "yeah", "Okay, right.", "hmm", "um", "I see", "got it", "mhm mhm"]) {
      expect(isBackchannel(s)).toBe(true);
    }
  });

  it("treats real interruptions as non-backchannel, even when short", () => {
    for (const s of ["no", "wait", "stop", "hold on", "yeah but I need a refund", "my name is Sam", "five"]) {
      expect(isBackchannel(s)).toBe(false);
    }
  });

  it("treats empty or punctuation-only text as backchannel", () => {
    expect(isBackchannel("")).toBe(true);
    expect(isBackchannel("...")).toBe(true);
  });
});

describe("truncateToSpoken", () => {
  const text = "one two three four five six seven eight nine ten";

  it("returns the full text when everything was played", () => {
    expect(truncateToSpoken(text, 1)).toBe(text);
    expect(truncateToSpoken(text, 5)).toBe(text);
  });

  it("returns empty when nothing was played", () => {
    expect(truncateToSpoken(text, 0)).toBe("");
    expect(truncateToSpoken(text, -1)).toBe("");
    expect(truncateToSpoken(text, Number.NaN)).toBe("");
  });

  it("cuts at a word boundary proportional to playback", () => {
    expect(truncateToSpoken(text, 0.5)).toBe("one two three four five…");
  });

  it("returns empty when the fraction rounds to zero words", () => {
    expect(truncateToSpoken(text, 0.05)).toBe("");
  });

  it("handles empty input", () => {
    expect(truncateToSpoken("   ", 0.5)).toBe("");
  });
});

describe("PlaybackTracker", () => {
  it("is not playing before any audio is sent", () => {
    const t = new PlaybackTracker();
    t.beginTurn();
    expect(t.isPlaying()).toBe(false);
    expect(t.playedFraction()).toBe(0);
  });

  it("stays 'playing' after generation ends until Twilio acknowledges every chunk", () => {
    const t = new PlaybackTracker();
    t.beginTurn();
    const marks = [t.nextMark(), t.nextMark(), t.nextMark(), t.nextMark()];
    expect(t.isPlaying()).toBe(true);
    t.onMark(marks[0]!);
    t.onMark(marks[1]!);
    expect(t.isPlaying()).toBe(true);
    expect(t.playedFraction()).toBe(0.5);
    t.onMark(marks[2]!);
    t.onMark(marks[3]!);
    expect(t.isPlaying()).toBe(false);
    expect(t.playedFraction()).toBe(1);
  });

  it("reports the played fraction on interrupt and ignores the echo Twilio sends after clear", () => {
    const t = new PlaybackTracker();
    t.beginTurn();
    const marks = [t.nextMark(), t.nextMark(), t.nextMark(), t.nextMark()];
    t.onMark(marks[0]!);
    expect(t.interrupt()).toBe(0.25);
    expect(t.isPlaying()).toBe(false);
    // Twilio echoes all pending marks after `clear`; they must not count as played.
    for (const m of marks.slice(1)) t.onMark(m);
    expect(t.playedFraction()).toBe(0.25);
  });

  it("ignores marks from a previous turn", () => {
    const t = new PlaybackTracker();
    t.beginTurn();
    const old = t.nextMark();
    t.beginTurn();
    const fresh = t.nextMark();
    t.onMark(old);
    expect(t.isPlaying()).toBe(true);
    t.onMark(fresh);
    expect(t.isPlaying()).toBe(false);
  });

  it("stops reporting 'playing' after the expected end even if marks never arrive", () => {
    const t = new PlaybackTracker();
    t.beginTurn();
    // 8000 bytes of mu-law = 1000 ms of audio, sent at t=0.
    t.nextMark(8000, 0);
    expect(t.isPlaying(500)).toBe(true);
    expect(t.isPlaying(1000 + 1500)).toBe(true);
    expect(t.isPlaying(1000 + 1501)).toBe(false);
  });

  it("queues chunks back to back when computing the expected end", () => {
    const t = new PlaybackTracker();
    t.beginTurn();
    t.nextMark(8000, 0); // plays 0-1000
    t.nextMark(8000, 100); // queued behind it: plays 1000-2000
    expect(t.isPlaying(2000 + 1500)).toBe(true);
    expect(t.isPlaying(2000 + 1501)).toBe(false);
  });

  it("ignores unknown mark names and duplicate acks", () => {
    const t = new PlaybackTracker();
    t.beginTurn();
    const m = t.nextMark();
    t.onMark("nope");
    t.onMark(m);
    t.onMark(m);
    expect(t.playedFraction()).toBe(1);
  });
});

describe("summarizeLatencies", () => {
  it("returns null for no samples", () => {
    expect(summarizeLatencies([])).toBeNull();
    expect(summarizeLatencies([Number.NaN, -5])).toBeNull();
  });

  it("computes nearest-rank percentiles", () => {
    const s = summarizeLatencies([900, 400, 500, 600, 700, 800, 300, 1000, 200, 100])!;
    expect(s).toEqual({ count: 10, p50: 500, p95: 1000, max: 1000 });
  });

  it("handles a single sample", () => {
    expect(summarizeLatencies([420])).toEqual({ count: 1, p50: 420, p95: 420, max: 420 });
  });
});

describe("UtteranceAssembler", () => {
  it("joins is_final segments and releases them on speech_final", () => {
    const a = new UtteranceAssembler();
    expect(a.push({ text: "I would like to book", isFinal: true, speechFinal: false })).toBeNull();
    expect(a.hasPending()).toBe(true);
    expect(a.push({ text: "an appointment for Tuesday", isFinal: true, speechFinal: true })).toBe(
      "I would like to book an appointment for Tuesday",
    );
    expect(a.hasPending()).toBe(false);
  });

  it("ignores interim (non-final) results", () => {
    const a = new UtteranceAssembler();
    expect(a.push({ text: "hel", isFinal: false, speechFinal: false })).toBeNull();
    expect(a.push({ text: "hello", isFinal: true, speechFinal: true })).toBe("hello");
  });

  it("releases pending text when speech_final arrives with an empty transcript (UtteranceEnd)", () => {
    const a = new UtteranceAssembler();
    a.push({ text: "my email is sam at example dot com", isFinal: true, speechFinal: false });
    expect(a.push({ text: "", isFinal: true, speechFinal: true })).toBe("my email is sam at example dot com");
  });

  it("returns null for an empty speech_final with nothing pending", () => {
    const a = new UtteranceAssembler();
    expect(a.push({ text: "", isFinal: true, speechFinal: true })).toBeNull();
  });

  it("starts clean after releasing an utterance", () => {
    const a = new UtteranceAssembler();
    a.push({ text: "first", isFinal: true, speechFinal: true });
    expect(a.push({ text: "second", isFinal: true, speechFinal: true })).toBe("second");
  });
});
