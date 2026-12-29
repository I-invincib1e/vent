import { activeLlmProvider, activeTtsProvider } from "./config-problems";

/**
 * Live connectivity probes for `bun run doctor --live`. Each probe makes one cheap authenticated read
 * request to confirm a key works, and returns a plain-language result. `fetchImpl` is injectable so the
 * result mapping is unit-tested without network access.
 *
 * STATUS: the endpoints below are the providers' documented read endpoints, but they have not been run
 * against the live services from the development sandbox (no outbound network). First real run should
 * confirm each one.
 */
type Env = Record<string, string | undefined>;
type FetchLike = (url: string, init?: RequestInit) => Promise<Pick<Response, "status" | "ok">>;

export type ProbeResult = { name: string; status: "ok" | "fail" | "warn"; detail: string };

const TIMEOUT_MS = 6000;

async function probe(
  name: string,
  url: string,
  init: RequestInit,
  fetchImpl: FetchLike,
  okDetail: string,
  hint: { unauthorized: string; notFound?: string },
): Promise<ProbeResult> {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) return { name, status: "ok", detail: okDetail };
    if (res.status === 401) return { name, status: "fail", detail: hint.unauthorized };
    if (res.status === 403) {
      return { name, status: "warn", detail: "key was accepted but lacks permission for this check (HTTP 403); likely fine for calls" };
    }
    if (res.status === 404 && hint.notFound) return { name, status: "fail", detail: hint.notFound };
    return { name, status: "fail", detail: `unexpected HTTP ${res.status}` };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { name, status: "fail", detail: `could not reach the service (${reason})` };
  }
}

export async function runLiveChecks(env: Env, fetchImpl: FetchLike = fetch): Promise<ProbeResult[]> {
  const jobs: Promise<ProbeResult>[] = [];

  if (env.DEEPGRAM_API_KEY) {
    jobs.push(
      probe("Deepgram key", "https://api.deepgram.com/v1/projects", { headers: { Authorization: `Token ${env.DEEPGRAM_API_KEY}` } }, fetchImpl,
        "key accepted", { unauthorized: "key rejected (HTTP 401): check DEEPGRAM_API_KEY" }),
    );
  }

  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) {
    const basic = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64");
    jobs.push(
      probe("Twilio credentials", `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}.json`,
        { headers: { Authorization: `Basic ${basic}` } }, fetchImpl, "account SID and auth token accepted",
        { unauthorized: "rejected (HTTP 401): check TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN", notFound: "account SID not found: check TWILIO_ACCOUNT_SID" }),
    );
  }

  if (activeLlmProvider(env) === "groq" && env.GROQ_API_KEY) {
    jobs.push(
      probe("Groq key", "https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` } }, fetchImpl,
        "key accepted", { unauthorized: "key rejected (HTTP 401): check GROQ_API_KEY" }),
    );
  }

  const tts = activeTtsProvider(env);
  if (tts === "cartesia" && env.CARTESIA_API_KEY && env.CARTESIA_VOICE_ID) {
    jobs.push(
      probe("Cartesia voice", `https://api.cartesia.ai/voices/${encodeURIComponent(env.CARTESIA_VOICE_ID)}`,
        { headers: { "X-API-Key": env.CARTESIA_API_KEY, "Cartesia-Version": "2025-11-04" } }, fetchImpl,
        "key and voice id accepted", { unauthorized: "key rejected (HTTP 401): check CARTESIA_API_KEY", notFound: "voice id not found: check CARTESIA_VOICE_ID" }),
    );
  }
  if (tts === "elevenlabs" && env.ELEVENLABS_API_KEY && env.ELEVENLABS_VOICE_ID) {
    jobs.push(
      probe("ElevenLabs voice", `https://api.elevenlabs.io/v1/voices/${encodeURIComponent(env.ELEVENLABS_VOICE_ID)}`,
        { headers: { "xi-api-key": env.ELEVENLABS_API_KEY } }, fetchImpl,
        "key and voice id accepted", { unauthorized: "key rejected (HTTP 401): check ELEVENLABS_API_KEY", notFound: "voice id not found: check ELEVENLABS_VOICE_ID" }),
    );
  }

  if (env.PUBLIC_APP_URL && /^https:\/\//i.test(env.PUBLIC_APP_URL)) {
    const base = env.PUBLIC_APP_URL.replace(/\/+$/, "");
    jobs.push(
      probe("Public URL reachable", `${base}/api/health`, {}, fetchImpl, `${base}/api/health answered`, {
        unauthorized: "reachable but returned HTTP 401",
        notFound: "reached a server, but /api/health does not exist there: is the tunnel pointing at this app and port?",
      }),
    );
  }

  return Promise.all(jobs);
}
