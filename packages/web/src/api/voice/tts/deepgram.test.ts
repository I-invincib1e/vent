import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { connectDeepgramTts, buildDeepgramTtsUrl } from "./deepgram";

type Listener = (e: any) => void;

class FakeSocket {
  static instances: FakeSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  binaryType = "";
  sent: string[] = [];
  listeners: Record<string, Listener[]> = {};
  constructor(public url: string, public protocols?: string[]) {
    FakeSocket.instances.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string, e: any = {}) {
    for (const fn of this.listeners[type] ?? []) fn(e);
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
}

const realWs = globalThis.WebSocket;
beforeEach(() => {
  FakeSocket.instances = [];
  (globalThis as any).WebSocket = FakeSocket;
});
afterEach(() => {
  (globalThis as any).WebSocket = realWs;
});

describe("buildDeepgramTtsUrl", () => {
  it("requests raw mu-law 8k so Twilio can play it directly", () => {
    const url = new URL(buildDeepgramTtsUrl("aura-2-thalia-en"));
    expect(url.searchParams.get("encoding")).toBe("mulaw");
    expect(url.searchParams.get("sample_rate")).toBe("8000");
    expect(url.searchParams.get("container")).toBe("none");
    expect(url.searchParams.get("model")).toBe("aura-2-thalia-en");
  });
});

describe("connectDeepgramTts", () => {
  function setup() {
    const audio: string[] = [];
    let done = 0;
    const errors: unknown[] = [];
    const conn = connectDeepgramTts((a) => audio.push(a), () => done++, (e) => errors.push(e));
    const ws = FakeSocket.instances.at(-1)!;
    return { conn, ws, audio, errors, done: () => done };
  }

  it("queues text until the socket opens, then sends one Speak+Flush per sentence", () => {
    const { conn, ws } = setup();
    conn.sendText("Hi there. How can I");
    expect(ws.sent).toEqual([]);
    ws.open();
    expect(ws.sent.map((s) => JSON.parse(s).type)).toEqual(["Speak", "Flush"]);
    expect(JSON.parse(ws.sent[0]!).text).toBe("Hi there.");
    conn.sendText(" help you?");
    conn.endTurn();
    expect(ws.sent.map((s) => JSON.parse(s).type)).toEqual(["Speak", "Flush", "Speak", "Flush"]);
    expect(JSON.parse(ws.sent[2]!).text).toBe("How can I help you?");
  });

  it("forwards binary audio as base64", () => {
    const { conn, ws, audio } = setup();
    ws.open();
    conn.sendText("Hello. ");
    ws.emit("message", { data: new Uint8Array([1, 2, 3]).buffer });
    expect(audio).toEqual([Buffer.from([1, 2, 3]).toString("base64")]);
  });

  it("calls onDone only after every flush is acknowledged and the turn has ended", () => {
    const { conn, ws, done } = setup();
    ws.open();
    conn.sendText("One. Two. ");
    ws.emit("message", { data: JSON.stringify({ type: "Flushed" }) });
    ws.emit("message", { data: JSON.stringify({ type: "Flushed" }) });
    expect(done()).toBe(0); // turn not ended yet
    conn.endTurn();
    expect(done()).toBe(1);
  });

  it("waits for the last flush when the turn ends first", () => {
    const { conn, ws, done } = setup();
    ws.open();
    conn.sendText("Only one sentence");
    conn.endTurn();
    expect(done()).toBe(0);
    ws.emit("message", { data: JSON.stringify({ type: "Flushed" }) });
    expect(done()).toBe(1);
  });

  it("finishes immediately for an empty turn", () => {
    const { conn, ws, done } = setup();
    ws.open();
    conn.endTurn();
    expect(done()).toBe(1);
  });

  it("reports a server error and an unexpected close, but not an intentional close", () => {
    const a = setup();
    a.ws.open();
    a.ws.emit("message", { data: JSON.stringify({ type: "Error", description: "bad voice" }) });
    expect(a.errors.length).toBe(1);

    const b = setup();
    b.ws.open();
    b.ws.emit("close", { code: 1006, reason: "" });
    expect(b.errors.length).toBe(1);

    const c = setup();
    c.ws.open();
    c.conn.close();
    c.ws.emit("close", { code: 1000, reason: "" });
    expect(c.errors.length).toBe(0);
    expect(JSON.parse(c.ws.sent.at(-1)!).type).toBe("Clear");
  });
});
