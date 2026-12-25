# Getting started

```bash
bun install

# copy env vars and fill in your keys (see Environment variables below)
cp .env.example .env

# push the database schema
cd packages/web && bun run db:push

# dev server (REST endpoints work; live call audio needs the prod server — see note below)
bun run dev

# production server (required for live call audio — the WebSocket bridge only
# runs correctly under the real Bun runtime, not Vite's dev SSR module runner)
bun run start
```

## Check your setup

```bash
bun run doctor            # validates .env for the providers you selected, says exactly what is missing
bun run doctor --live     # also tests each key against its service and that Twilio can reach PUBLIC_APP_URL
```

`doctor` exits with status 1 when something blocks calls, so it also works in a deploy script. The boot log
prints the same problems; `doctor` is the version you can run before starting the server.

## Shortest path to a first call

Three accounts instead of five:

1. **Twilio**: a phone number, plus `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`.
2. **Deepgram**: one `DEEPGRAM_API_KEY` covers speech-to-text and, with `TTS_PROVIDER=deepgram`, the voice.
3. **An LLM key**: `LLM_PROVIDER=groq` with `GROQ_API_KEY` (fast first token), or the AI Gateway pair.

Plus a Turso `DATABASE_URL` and a public HTTPS `PUBLIC_APP_URL` (a tunnel is fine). Then `bun run doctor --live`.

## Environment variables

**Core (required):**
```
DEEPGRAM_API_KEY=            # Deepgram live STT
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_PHONE_NUMBER=         # e.g. +15551234567 — caller ID for outbound calls
PUBLIC_APP_URL=              # Public https URL Twilio can reach (wss derived automatically)
AI_GATEWAY_BASE_URL=
AI_GATEWAY_API_KEY=
DATABASE_URL=                # Turso/libSQL connection string
```

**TTS provider (pick one, default is Cartesia):**
```
TTS_PROVIDER=cartesia        # or "elevenlabs" or "deepgram"
DEEPGRAM_TTS_MODEL=aura-2-thalia-en   # only for TTS_PROVIDER=deepgram; reuses DEEPGRAM_API_KEY
CARTESIA_API_KEY=
CARTESIA_VOICE_ID=
ELEVENLABS_API_KEY=
ELEVENLABS_VOICE_ID=
```
Note: ElevenLabs' free tier blocks all library voices via API (`402 payment_required`) — Cartesia's free/
Starter tier works out of the box. See [`DECISIONS.md`](../DECISIONS.md) for why Cartesia is the default.

**LLM provider (pick one, default is the AI Gateway):**
```
LLM_PROVIDER=gateway         # or "groq"
GROQ_API_KEY=
GROQ_MODEL=llama-3.3-70b-versatile
```

**Conversation tuning (optional):**
```
STT_ENDPOINTING_MS=300                # silence before the caller's turn counts as over (50-2000). Lower = faster replies, more cut-offs
BARGE_IN_IGNORE_BACKCHANNEL=true      # "mm-hm"/"yeah" over the agent does not interrupt it. Set false for "any speech interrupts"
```
Note: `TTS_PROVIDER=deepgram` is new and has been tested against a fake socket only. Place one real call before
depending on it (see `DECISIONS.md` ADR-030).

**Optional:**
```
WEBHOOK_URL=                          # default n8n/Zapier/Make webhook target
NUMBER_CONFIG=                        # JSON per-number config, see docs/configuration.md
WORKFLOWS=                            # JSON workflow configs, see docs/workflows.md
AGENT_PERSONAS=                       # JSON per-number persona overrides
HUBSPOT_API_KEY=                      # for the crmSync tool
RECORDING_DISCLOSURE_ENABLED=true     # spoken consent/AI disclosure at call start (default ON)
RECORDING_DISCLOSURE_TEXT=            # override the default disclosure wording
DATA_RETENTION_DAYS=90                # GDPR: auto-purge call data older than this
COMPLIANCE_MODE=                      # set to "hipaa" to enable the HIPAA boot guardrail
HIPAA_BAA_CONFIRMED=                  # must be "true" if COMPLIANCE_MODE=hipaa — see docs/compliance.md
HIPAA_RETENTION_DAYS=30               # shorter retention window used automatically in HIPAA mode
ADMIN_API_KEY=                        # protects ops endpoints — see docs/security.md. Strongly recommended.
OUTBOUND_CALL_RATE_LIMIT=30           # max outbound calls per window (default 30)
OUTBOUND_CALL_RATE_WINDOW_MS=60000    # rate-limit window in ms (default 1 minute)
```

## Point Twilio at your app

In the Twilio Console, set your phone number's **"A call comes in"** webhook to:

```
POST  {PUBLIC_APP_URL}/api/voice/incoming
```

## Trigger an outbound call

```bash
curl -X POST {PUBLIC_APP_URL}/api/voice/calls/outbound \
  -H "Content-Type: application/json" \
  -d '{
    "to": "+15559876543",
    "persona": "You are a friendly scheduling assistant.",
    "webhookUrl": "https://your-n8n-instance/webhook/abc123"
  }'
```
Every outbound call automatically passes a Do-Not-Call check and a TCPA calling-window check before
dialing — a blocked call returns a `403` with the reason, and never reaches Twilio.

## Next steps

- [`docs/architecture.md`](./architecture.md) — how a call flows through the system, repo layout
- [`docs/api-reference.md`](./api-reference.md) — every endpoint
- [`docs/compliance.md`](./compliance.md) — TCPA/DNC/HIPAA/GDPR, what's enforced automatically
- [`docs/security.md`](./security.md) — admin auth, webhook signature validation, rate limiting, tunneling
- [`docs/configuration.md`](./configuration.md) — per-number config, personas, workflows
- The in-app `/docs` page (running server) mirrors this for anyone browsing the live app directly
