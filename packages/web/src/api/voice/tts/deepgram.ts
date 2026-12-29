import type { ConnectTts } from "./types";
import { SentenceChunker } from "./sentence-chunker";

/**
 * Deepgram Aura streaming TTS over WebSocket, configured for mu-law 8 kHz so audio goes straight into a
 * Twilio Media Stream with no re-encoding. Uses the same DEEPGRAM_API_KEY as speech-to-text, so a working
 * pipeline needs one fewer vendor account (ADR-030).
 *
 * Protocol (Deepgram "Speak" WebSocket): the client sends JSON `{type:"Speak", text}` and `{type:"Flush"}`;
 * the server answers with binary audio frames, and `{type:"Flushed"}` once everything up to that flush has
 * been sent. Because synthesis is driven by explicit flushes, LLM deltas are grouped into sentences
 * (SentenceChunker) and each sentence is flushed as soon as it completes.
 *
 * STATUS: written against the documented protocol and unit-tested against a fake socket. Not yet exercised
 * against the live service — run one real call with TTS_PROVIDER=deepgram before relying on it.
 */
const DEFAULT_MODEL = "aura-2-thalia-en";

export function buildDeepgramTtsUrl(model: string = process.env.DEEPGRAM_TTS_MODEL || DEFAULT_MODEL): string {
  const params = new URLSearchParams({ model, encoding: "mulaw", sample_rate: "8000", container: "none" });
  return `wss://api.deepgram.com/v1/speak?${params.toString()}`;
}

export const connectDeepgramTts: ConnectTts = (onAudioChunk, onDone, onError) => {
  const ws = new WebSocket(buildDeepgramTtsUrl(), ["token", process.env.DEEPGRAM_API_KEY ?? ""]);
  ws.binaryType = "arraybuffer";

  const chunker = new SentenceChunker();
  const pendingSends: string[] = [];
  let closedIntentionally = false;
  let turnEnded = false;
  let flushesSent = 0;
  let flushesAcked = 0;
  let finished = false;

  function send(payload: Record<string, unknown>) {
    const json = JSON.stringify(payload);
    if (ws.readyState === WebSocket.OPEN) ws.send(json);
    else pendingSends.push(json);
  }

  function speakSentence(text: string) {
    send({ type: "Speak", text });
    send({ type: "Flush" });
    flushesSent += 1;
  }

  function maybeFinish() {
    if (finished || !turnEnded || flushesAcked < flushesSent) return;
    finished = true;
    onDone?.();
  }

  ws.addEventListener("open", () => {
    for (const json of pendingSends.splice(0)) ws.send(json);
  });

  ws.addEventListener("message", (event) => {
    try {
      const data = event.data;
      if (typeof data !== "string") {
        // Binary frame = raw mu-law audio.
        onAudioChunk(Buffer.from(data as ArrayBuffer).toString("base64"));
        return;
      }
      const msg = JSON.parse(data);
      if (msg.type === "Flushed") {
        flushesAcked += 1;
        maybeFinish();
      } else if (msg.type === "Error" || msg.type === "Warning") {
        console.error(`[deepgram-tts] server ${String(msg.type).toLowerCase()}`, msg.description ?? msg);
        if (msg.type === "Error") onError?.(new Error(msg.description ?? "Deepgram TTS error"));
      }
    } catch (err) {
      console.error("[deepgram-tts] failed to handle message", err);
    }
  });

  ws.addEventListener("error", (err) => {
    console.error("[deepgram-tts] socket error", err);
    if (!finished && !closedIntentionally) onError?.(err);
  });

  ws.addEventListener("close", (evt) => {
    if (!finished && !closedIntentionally) {
      console.warn("[deepgram-tts] connection closed before turn finished", evt.code, evt.reason);
      onError?.(new Error(`Deepgram TTS socket closed unexpectedly (code ${evt.code})`));
    }
  });

  return {
    sendText(text: string) {
      for (const sentence of chunker.push(text)) speakSentence(sentence);
    },
    endTurn() {
      if (turnEnded) return;
      const rest = chunker.flush();
      if (rest) speakSentence(rest);
      turnEnded = true;
      maybeFinish(); // an empty turn has nothing to wait for
    },
    close() {
      closedIntentionally = true;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "Clear" }));
          ws.close();
        } else if (ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // already closing
      }
    },
  };
};
