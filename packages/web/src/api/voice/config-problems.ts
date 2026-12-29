/**
 * Pure configuration validation, shared by the boot-time check (config-check.ts) and `bun run doctor`
 * (doctor.ts). Takes the environment as an argument so it can be tested without touching process.env.
 * Only the providers actually selected are required, so a Deepgram-only TTS setup never asks for
 * Cartesia keys (ADR-030).
 */
type Env = Record<string, string | undefined>;

export type ConfigReport = { problems: string[]; warnings: string[] };

const TTS_PROVIDERS = ["cartesia", "elevenlabs", "deepgram"] as const;
const LLM_PROVIDERS = ["gateway", "groq"] as const;

export function activeTtsProvider(env: Env): string {
  const v = (env.TTS_PROVIDER ?? "cartesia").toLowerCase();
  return (TTS_PROVIDERS as readonly string[]).includes(v) ? v : "cartesia";
}

export function activeLlmProvider(env: Env): string {
  const v = (env.LLM_PROVIDER ?? "gateway").toLowerCase();
  return (LLM_PROVIDERS as readonly string[]).includes(v) ? v : "gateway";
}

const E164 = /^\+[1-9]\d{6,14}$/;

export function collectConfigProblems(env: Env): ConfigReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  const missing = (name: string) => !env[name]?.trim();

  // Unknown provider names silently fall back at runtime; say so up front.
  if (env.TTS_PROVIDER && !(TTS_PROVIDERS as readonly string[]).includes(env.TTS_PROVIDER.toLowerCase())) {
    warnings.push(`TTS_PROVIDER="${env.TTS_PROVIDER}" is not one of ${TTS_PROVIDERS.join(", ")} — falling back to cartesia`);
  }
  if (env.LLM_PROVIDER && !(LLM_PROVIDERS as readonly string[]).includes(env.LLM_PROVIDER.toLowerCase())) {
    warnings.push(`LLM_PROVIDER="${env.LLM_PROVIDER}" is not one of ${LLM_PROVIDERS.join(", ")} — falling back to gateway`);
  }

  const tts = activeTtsProvider(env);
  if (tts === "cartesia") {
    if (missing("CARTESIA_API_KEY")) problems.push("TTS_PROVIDER=cartesia requires CARTESIA_API_KEY");
    if (missing("CARTESIA_VOICE_ID")) problems.push("TTS_PROVIDER=cartesia requires CARTESIA_VOICE_ID");
  }
  if (tts === "elevenlabs") {
    if (missing("ELEVENLABS_API_KEY")) problems.push("TTS_PROVIDER=elevenlabs requires ELEVENLABS_API_KEY");
    if (missing("ELEVENLABS_VOICE_ID")) problems.push("TTS_PROVIDER=elevenlabs requires ELEVENLABS_VOICE_ID");
  }
  // tts === "deepgram" needs only DEEPGRAM_API_KEY, checked below.

  const llm = activeLlmProvider(env);
  if (llm === "groq" && missing("GROQ_API_KEY")) problems.push("LLM_PROVIDER=groq requires GROQ_API_KEY");
  if (llm === "gateway" && missing("AI_GATEWAY_API_KEY")) {
    problems.push("LLM_PROVIDER=gateway (default) requires AI_GATEWAY_API_KEY");
  }

  if (missing("DEEPGRAM_API_KEY")) problems.push("DEEPGRAM_API_KEY is required (speech-to-text)");
  if (missing("TWILIO_ACCOUNT_SID") || missing("TWILIO_AUTH_TOKEN")) {
    problems.push("TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are required");
  }
  if (missing("DATABASE_URL")) problems.push("DATABASE_URL is required (Turso/libSQL connection string)");

  if (missing("PUBLIC_APP_URL")) {
    problems.push("PUBLIC_APP_URL is required (Twilio needs a public URL)");
  } else {
    const url = env.PUBLIC_APP_URL!.trim();
    if (!/^https:\/\//i.test(url)) {
      problems.push(`PUBLIC_APP_URL must start with https:// (got "${url}") — Twilio will not stream audio to plain http`);
    } else if (/^https:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(url)) {
      problems.push(`PUBLIC_APP_URL points at ${url}, which Twilio cannot reach — use a tunnel or a deployed URL`);
    } else if (url.endsWith("/")) {
      warnings.push("PUBLIC_APP_URL ends with a slash — remove it to avoid a double slash in the webhook URL");
    }
  }

  if (env.TWILIO_PHONE_NUMBER && !E164.test(env.TWILIO_PHONE_NUMBER.trim())) {
    problems.push(`TWILIO_PHONE_NUMBER must be E.164, like +15551234567 (got "${env.TWILIO_PHONE_NUMBER}")`);
  }
  if (missing("TWILIO_PHONE_NUMBER")) {
    warnings.push("TWILIO_PHONE_NUMBER is not set — outbound calls will have no caller ID");
  }

  if (env.STT_ENDPOINTING_MS && !Number.isFinite(Number(env.STT_ENDPOINTING_MS))) {
    warnings.push(`STT_ENDPOINTING_MS="${env.STT_ENDPOINTING_MS}" is not a number — the default of 300 will be used`);
  }
  if (missing("ADMIN_API_KEY")) {
    warnings.push("ADMIN_API_KEY is not set — ops endpoints are unprotected (see docs/security.md)");
  }

  return { problems, warnings };
}
