import { describe, it, expect } from "bun:test";
import { collectConfigProblems, activeTtsProvider, activeLlmProvider } from "./config-problems";

const base = {
  DEEPGRAM_API_KEY: "dg",
  TWILIO_ACCOUNT_SID: "AC1",
  TWILIO_AUTH_TOKEN: "tok",
  TWILIO_PHONE_NUMBER: "+15551234567",
  PUBLIC_APP_URL: "https://voice.example.com",
  DATABASE_URL: "libsql://x",
  AI_GATEWAY_API_KEY: "gw",
  CARTESIA_API_KEY: "c",
  CARTESIA_VOICE_ID: "v",
  ADMIN_API_KEY: "admin",
};

describe("collectConfigProblems", () => {
  it("passes a complete default setup with no problems or warnings", () => {
    expect(collectConfigProblems(base)).toEqual({ problems: [], warnings: [] });
  });

  it("reports every missing core variable", () => {
    const { problems } = collectConfigProblems({});
    expect(problems.join("\n")).toContain("DEEPGRAM_API_KEY");
    expect(problems.join("\n")).toContain("TWILIO_ACCOUNT_SID");
    expect(problems.join("\n")).toContain("PUBLIC_APP_URL");
    expect(problems.join("\n")).toContain("DATABASE_URL");
    expect(problems.join("\n")).toContain("CARTESIA_API_KEY");
    expect(problems.join("\n")).toContain("AI_GATEWAY_API_KEY");
  });

  it("needs no extra TTS keys when Deepgram is the TTS provider", () => {
    const env = { ...base, TTS_PROVIDER: "deepgram", CARTESIA_API_KEY: undefined, CARTESIA_VOICE_ID: undefined };
    expect(collectConfigProblems(env).problems).toEqual([]);
  });

  it("requires ElevenLabs keys only when ElevenLabs is selected", () => {
    const env = { ...base, TTS_PROVIDER: "elevenlabs" };
    const { problems } = collectConfigProblems(env);
    expect(problems).toContain("TTS_PROVIDER=elevenlabs requires ELEVENLABS_API_KEY");
    expect(problems).toContain("TTS_PROVIDER=elevenlabs requires ELEVENLABS_VOICE_ID");
  });

  it("requires GROQ_API_KEY for groq and drops the gateway requirement", () => {
    const env = { ...base, LLM_PROVIDER: "groq", AI_GATEWAY_API_KEY: undefined };
    expect(collectConfigProblems(env).problems).toEqual(["LLM_PROVIDER=groq requires GROQ_API_KEY"]);
  });

  it("rejects an http or localhost PUBLIC_APP_URL", () => {
    expect(collectConfigProblems({ ...base, PUBLIC_APP_URL: "http://voice.example.com" }).problems[0]).toContain("https://");
    expect(collectConfigProblems({ ...base, PUBLIC_APP_URL: "https://localhost:4200" }).problems[0]).toContain("cannot reach");
  });

  it("warns about a trailing slash on PUBLIC_APP_URL", () => {
    expect(collectConfigProblems({ ...base, PUBLIC_APP_URL: "https://voice.example.com/" }).warnings[0]).toContain("slash");
  });

  it("rejects a non-E.164 phone number", () => {
    expect(collectConfigProblems({ ...base, TWILIO_PHONE_NUMBER: "555-1234" }).problems[0]).toContain("E.164");
  });

  it("warns on unknown providers and unset admin key", () => {
    const { warnings } = collectConfigProblems({ ...base, TTS_PROVIDER: "nope", ADMIN_API_KEY: undefined });
    expect(warnings.some((w) => w.includes("TTS_PROVIDER"))).toBe(true);
    expect(warnings.some((w) => w.includes("ADMIN_API_KEY"))).toBe(true);
  });
});

describe("active provider resolution", () => {
  it("matches the runtime defaults and fallbacks", () => {
    expect(activeTtsProvider({})).toBe("cartesia");
    expect(activeTtsProvider({ TTS_PROVIDER: "Deepgram" })).toBe("deepgram");
    expect(activeTtsProvider({ TTS_PROVIDER: "x" })).toBe("cartesia");
    expect(activeLlmProvider({})).toBe("gateway");
    expect(activeLlmProvider({ LLM_PROVIDER: "GROQ" })).toBe("groq");
  });
});
