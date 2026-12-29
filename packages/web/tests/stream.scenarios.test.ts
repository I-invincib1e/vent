import { describe, it, expect, mock, beforeEach } from "bun:test";

/**
 * Scenario tests for the per-call state machine (stream.ts): barge-in, backchannel, utterance assembly,
 * playback-aware speaking state, and history/transcript reconciliation (ADR-030).
 *
 * Every collaborator is replaced with a scripted fake, so these run with no Twilio, Deepgram, LLM, TTS, or
 * database. They exercise the real stream.ts and the real turn-control.ts.
 *
 * This file lives outside `src/api/` on purpose: bun's `mock.module` is process-wide, so stubbing these
 * modules inside the main `bun test src/api/` run would leak into other test files. `bun run test` runs
 * this directory as its own process.
 */

type TranscriptHandler = (r: { text: string; isFinal: boolean; speechFinal: boolean }) => void | Promise<void>;
type FakeTts = {
  onAudio: (b64: string) => void;
  onDone?: () => void;
  texts: string[];
  ended: boolean;
  closed: boolean;
};

const state = {
  transcript: null as TranscriptHandler | null,
  ttsConns: [] as FakeTts[],
  // Each scripted LLM reply: text deltas, and whether to hold the turn open until released.
  replies: [] as { deltas: string[]; hold?: boolean }[],
  agentCalls: [] as { history: { role: string; content: unknown }[] }[],
  heldResolvers: [] as (() => void)[],
  dbTranscripts: [] as { role: string; text: string }[],
};

mock.module("../src/api/voice/deepgram", () => ({
  resolveEndpointingMs: () => 300,
  connectDeepgram: (onTranscript: TranscriptHandler) => {
    state.transcript = onTranscript;
    return { sendAudio() {}, close() {}, getStats: () => ({ reconnectCount: 0, totalGapMs: 0 }) };
  },
}));

mock.module("../src/api/voice/tts", () => ({
  connectTts: (onAudio: (b64: string) => void, onDone?: () => void) => {
    const conn: FakeTts = { onAudio, onDone, texts: [], ended: false, closed: false };
    state.ttsConns.push(conn);
    return {
      sendText: (t: string) => conn.texts.push(t),
      endTurn: () => {
        conn.ended = true;
      },
      close: () => {
        conn.closed = true;
      },
    };
  },
}));

async function scriptedTurn(params: { history: { role: string; content: unknown }[]; onTextDelta: (d: string) => void; signal?: AbortSignal }) {
  // Snapshot: the real code mutates history afterwards.
  state.agentCalls.push({ history: params.history.map((m) => ({ ...m })) });
  const reply = state.replies.shift() ?? { deltas: ["Okay."] };
  let full = "";
  for (const d of reply.deltas) {
    if (params.signal?.aborted) break;
    params.onTextDelta(d);
    full += d;
  }
  if (reply.hold) {
    await new Promise<void>((resolve) => {
      state.heldResolvers.push(resolve);
      params.signal?.addEventListener("abort", () => resolve());
    });
  }
  return full;
}

mock.module("../src/api/voice/agent", () => ({
  resolvePersona: () => "persona",
  runVoiceAgentTurn: scriptedTurn,
  runVoiceAgentGreeting: (p: { onTextDelta: (d: string) => void; signal?: AbortSignal }) =>
    scriptedTurn({ history: [], ...p }),
}));

mock.module("../src/api/voice/session-store", () => ({
  sessionStore: { get: async () => undefined, delete: async () => undefined },
}));
mock.module("../src/api/voice/number-config", () => ({ getNumberConfig: () => ({}) }));
mock.module("../src/api/voice/workflows/engine", () => ({ runWorkflowForOutcome: async () => undefined }));
mock.module("../src/api/voice/webhooks", () => ({ dispatchWebhook: async () => undefined, resolveWebhookUrl: () => null }));
mock.module("../src/api/voice/caller-memory", () => ({
  getCallerMemory: async () => ({}),
  upsertCallerMemory: async () => undefined,
  resolveHumanNumber: () => "+15550001111",
}));
mock.module("drizzle-orm", () => ({ eq: () => ({}) }));
mock.module("../src/api/database/schema", () => ({ calls: {}, transcripts: {}, toolCalls: {}, callLatency: {} }));
mock.module("../src/api/database/with-retry", () => ({ withRetry: async (fn: () => unknown) => fn() }));
mock.module("../src/api/database", () => {
  const chain: any = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: async () => [{ id: 1, toNumber: "+15550002222", fromNumber: "+15550001111", direction: "inbound", capturedState: {} }],
    update: () => chain,
    set: () => chain,
    insert: () => ({
      values: (v: { role: string; text: string }) => {
        if (v && "role" in v) state.dbTranscripts.push({ role: v.role, text: v.text });
        const p: any = Promise.resolve(undefined);
        p.catch = () => p;
        p.onConflictDoUpdate = () => p;
        return p;
      },
    }),
  };
  return { db: chain };
});

const { createVoiceStreamHandlers } = await import("../src/api/voice/stream");

function makeWs() {
  const sent: any[] = [];
  return { sent, send: (s: string) => sent.push(JSON.parse(s)), events: (e: string) => sent.filter((m) => m.event === e) };
}

const AUDIO = Buffer.alloc(1600).toString("base64"); // 200 ms of mu-law

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Starts a call. A greeting scripted with `hold: true` never finishes on its own, so in that case we
 * don't wait for it; `started` resolves once the caller interrupts it.
 */
async function startCall(replies: { deltas: string[]; hold?: boolean }[]) {
  state.replies = replies;
  const ws = makeWs();
  const handlers = createVoiceStreamHandlers();
  handlers.onOpen(ws);
  const started = handlers.onMessage(JSON.stringify({ event: "start", start: { streamSid: "MZ1", callSid: "CA1" } }), ws);
  if (replies[0]?.hold) await tick();
  else await started;
  return { ws, handlers, started };
}

/** Feed the greeting's audio (n chunks) so Twilio "has" something queued. */
function playAudio(conn: FakeTts, chunks: number) {
  for (let i = 0; i < chunks; i++) conn.onAudio(AUDIO);
}

async function say(text: string) {
  await state.transcript!({ text, isFinal: true, speechFinal: true });
}

beforeEach(() => {
  state.transcript = null;
  state.ttsConns = [];
  state.replies = [];
  state.agentCalls = [];
  state.heldResolvers = [];
  state.dbTranscripts = [];
});

describe("stream.ts turn handling", () => {
  it("sends a mark after every audio chunk so playback can be tracked", async () => {
    const { ws } = await startCall([{ deltas: ["Hello there."] }]);
    playAudio(state.ttsConns[0]!, 3);
    expect(ws.events("media").length).toBe(3);
    expect(ws.events("mark").length).toBe(3);
  });

  it("does not interrupt on a backchannel while the agent is still audible, even after TTS finished", async () => {
    const { ws } = await startCall([{ deltas: ["Welcome to the clinic. How can I help you today?"] }]);
    const tts = state.ttsConns[0]!;
    playAudio(tts, 4);
    tts.onDone?.(); // TTS has finished generating, but Twilio is still playing

    await say("mm-hm");

    expect(ws.events("clear").length).toBe(0);
    expect(state.agentCalls.length).toBe(1); // greeting only: "mm-hm" did not start a new turn
  });

  it("interrupts when the caller speaks during playback that outlasts TTS generation", async () => {
    const { ws } = await startCall([{ deltas: ["Welcome to the clinic. How can I help you today?"] }, { deltas: ["Sure."] }]);
    const tts = state.ttsConns[0]!;
    playAudio(tts, 4);
    tts.onDone?.();

    await say("wait I need to change my appointment");

    expect(ws.events("clear").length).toBe(1);
    expect(state.agentCalls.length).toBe(2);
  });

  it("stores only the heard part of an interrupted reply in history and the transcript", async () => {
    const text = "one two three four five six seven eight nine ten";
    const { ws, handlers } = await startCall([{ deltas: [text] }, { deltas: ["Sure."] }]);
    const tts = state.ttsConns[0]!;
    playAudio(tts, 4);
    tts.onDone?.();
    // Twilio reports 2 of the 4 chunks played.
    const marks = ws.events("mark").map((m) => m.mark.name);
    await handlers.onMessage(JSON.stringify({ event: "mark", mark: { name: marks[0] } }), ws);
    await handlers.onMessage(JSON.stringify({ event: "mark", mark: { name: marks[1] } }), ws);

    await say("stop");

    const secondCall = state.agentCalls[1]!.history;
    const assistant = secondCall.find((m) => m.role === "assistant")!;
    expect(assistant.content).toBe("one two three four five…");
    expect(state.dbTranscripts.find((t) => t.role === "agent")!.text).toBe("one two three four five…");
  });

  it("logs the full agent line once playback completes", async () => {
    const { ws, handlers } = await startCall([{ deltas: ["Hello there."] }]);
    const tts = state.ttsConns[0]!;
    playAudio(tts, 2);
    tts.onDone?.();
    expect(state.dbTranscripts.filter((t) => t.role === "agent").length).toBe(0); // still playing

    for (const m of ws.events("mark")) await handlers.onMessage(JSON.stringify({ event: "mark", mark: { name: m.mark.name } }), ws);

    expect(state.dbTranscripts.filter((t) => t.role === "agent")).toEqual([{ role: "agent", text: "Hello there." }]);
  });

  it("ignores the mark echo Twilio sends after clear", async () => {
    const { ws, handlers } = await startCall([{ deltas: ["a b c d e f g h"] }, { deltas: ["Ok."] }]);
    const tts = state.ttsConns[0]!;
    playAudio(tts, 4);
    tts.onDone?.();
    const marks = ws.events("mark").map((m) => m.mark.name);
    await say("no no no");
    // Twilio echoes every pending mark after the clear.
    for (const m of marks) await handlers.onMessage(JSON.stringify({ event: "mark", mark: { name: m } }), ws);

    const agentLines = state.dbTranscripts.filter((t) => t.role === "agent");
    // Nothing had played when the caller cut in, so nothing was recorded as heard for the first turn.
    expect(agentLines.some((l) => l.text.startsWith("a b c"))).toBe(false);
  });

  it("assembles one utterance from several is_final segments", async () => {
    await startCall([{ deltas: ["Hi."] }, { deltas: ["Booked."] }]);
    const tts = state.ttsConns[0]!;
    tts.onDone?.(); // greeting finished with no audio queued

    await state.transcript!({ text: "I would like to book", isFinal: true, speechFinal: false });
    await state.transcript!({ text: "a table for two", isFinal: true, speechFinal: true });

    const last = state.agentCalls[1]!.history.at(-1)!;
    expect(last).toEqual({ role: "user", content: "I would like to book a table for two" });
  });

  it("treats a short answer as a real reply when the agent is not speaking", async () => {
    await startCall([{ deltas: ["Is that correct?"] }, { deltas: ["Great."] }]);
    state.ttsConns[0]!.onDone?.(); // no audio queued: agent is silent

    await say("yeah");

    expect(state.agentCalls.length).toBe(2);
  });

  it("one turn's late callbacks cannot end the next turn's TTS", async () => {
    const { started } = await startCall([{ deltas: ["First reply that is long."], hold: true }, { deltas: ["Second."] }]);
    const first = state.ttsConns[0]!;
    // Caller barges in while the first turn is still generating.
    await say("actually never mind that");
    await started;
    const second = state.ttsConns[1]!;

    expect(first.closed).toBe(true);
    expect(second.closed).toBe(false);
    expect(second.ended).toBe(true);
  });

  it("merges back-to-back caller messages when the agent never answered the first", async () => {
    const { started } = await startCall([{ deltas: ["Hello."], hold: true }, { deltas: ["Ok."] }]);
    await say("my name is Sam"); // interrupts the held greeting, new turn runs
    await started;
    const history = state.agentCalls[1]!.history;
    expect(history.filter((m) => m.role === "user").length).toBe(1);
  });
});
