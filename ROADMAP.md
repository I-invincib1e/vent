# Roadmap

What's shipped, what's in flight, and what's next — kept honest and updated as things actually happen, not
aspirational. See [`DECISIONS.md`](./DECISIONS.md) for the reasoning behind any of these calls, and
[`CHANGELOG.md`](./CHANGELOG.md) for a dated history of what's already shipped.

## Where this is headed

OpenVent is an **open-core framework**, not a pure library or a pure hosted platform (see ADR-015). The
self-hosted orchestration layer — call logic, the state engine, the compliance primitives, the dashboard —
stays free and fully open, forever (AI providers and telephony remain cloud APIs by necessity — see ADR-016
for why "self-hosted" means orchestration, not the whole stack). That's the trust mechanism for anyone who
wants to self-host and verify every claim by reading the code. A paid layer (managed hosting, premium
integrations, hosted national DNC sync, enterprise support) can sit on top of that later, once there's real
signal it's worth building.

Right now: pre-launch, gathering real feedback from developers who'd actually use something like this
before committing to a bigger roadmap. Not optimizing for growth yet — optimizing for "are we solving a
real problem." Four rounds of real feedback in (Reddit + LinkedIn + direct competitive research) have
already reshaped priorities — see [`docs/strategy-2026-07.md`](./docs/strategy-2026-07.md) for the full
synthesis and reasoning behind the reprioritization below.

## v1 — Core pipeline ✅ shipped

- [x] Inbound + outbound calls via Twilio, real-time STT (Deepgram) / LLM (AI Gateway or Groq) / TTS
      (ElevenLabs or Cartesia)
- [x] Barge-in, call recording, turn-by-turn transcripts
- [x] Outgoing webhooks (n8n/Zapier/Make compatible)
- [x] Swappable providers behind an abstraction layer (no code changes to switch)
- [x] Compliance layer extracted to a standalone package (`@openvent/compliance`) — DNC, TCPA calling window,
      recording/AI disclosure, HIPAA boot guardrail, GDPR retention + erasure
- [x] Call workflows — outcome-based automation with a background retry scheduler
- [x] Per-number configuration (persona, provider, call limits per Twilio number)

## v1.3 — Hardening ✅ shipped

- [x] Admin-key auth on all ops endpoints
- [x] Twilio webhook signature validation
- [x] E.164 validation, proper 400s instead of 500s
- [x] Outbound call rate limiting
- [x] Real SMS delivery (was a stub)
- [x] Workflow retry-cap bug fix (maxRetries was never enforced before)
- [x] Scheduler double-execution guard
- [x] National DNC registry adapter shape (documented stub — real sync needs a paid SAN, not built yet)

## State engine + dashboard ✅ shipped

- [x] Structured, persisted call state (`captureField` tool) — agents stop re-asking for info already given
- [x] Operator dashboard (`/dashboard`) — calls list, call detail with transcript/tool-calls/captured-state,
      DNC management
- [x] Live product tour on the landing page using real dashboard screenshots

## Integrations + hardening ✅ shipped

- [x] **Integration reliability wrapper** (`integrations/resilient-fetch.ts`) — shared timeout/retry/
      circuit-breaker layer around every external integration call, so a broken third-party API degrades
      gracefully instead of stalling or crashing a live call turn. Per-integration breaker isolation (a dead
      HubSpot doesn't trip Salesforce's breaker). 7 tests.
- [x] **Pre-built integrations**, direct response to real community feedback ("lack of good integrations...
      ability to connect/fit in"):
  - [x] GoHighLevel (`crmSync`)
  - [x] Salesforce (`crmSync`)
  - [x] Google Calendar (`bookAppointment` — replaces the old always-stub with a real booking flow)
  - [x] HubSpot (existing integration, rewrapped in the new resilience layer for consistency)
- [x] **Repo/docs restructure** — split the single long README into focused `docs/*.md` files,
      `CONTRIBUTING.md`, this roadmap.
- [x] **CI** — GitHub Actions workflow (`.github/workflows/ci.yml`) running typecheck, full test suite,
      build, and lint on every push/PR to `main`. `docs/testing.md` documents what's covered and how to add
      tests.

## Compliance audit-trail export ✅ shipped

- [x] **Compliance audit-trail export** — `@openvent/compliance`'s `audit-trail.ts`: assembles, per call or per
      phone number, exactly who was called, when, under what disposition, current DNC status, whether the
      recording/AI disclosure was actually spoken (not just configured), and the full transcript. Exportable
      as plain text (hand-to-a-lawyer ready) or JSON. New endpoints (`GET /calls/:id/audit`,
      `GET /callers/:phoneNumber/audit`) and dashboard surfaces (export button on call detail, new
      `/dashboard/audit` page). Directly requested, independently, as "the thing that actually kills the
      compliance fear" — see ADR-017. 10 new tests, 74 total across both packages, regression-tested live.

## Four-item round ✅ shipped

All four items below shipped as one round, ordered lowest-structural-risk first — each its own commit +
ADR entry, non-breaking on its own:

- [x] **Per-call latency breakdown** ✅ shipped — `callLatency` table, first-value-only per call (STT
      connect, LLM time-to-first-token, TTS first byte), new `/calls/:id/latency` endpoint, new dashboard
      panel. See ADR-022.
- [x] **Cross-call memory** ✅ shipped — `callerMemory` table, flat key/value overlay merged (not
      replaced) per phone number, injected into the system prompt as prior-call context distinct from
      this-call `capturedState`. See ADR-023.
- [x] **Multi-user dashboard auth** ✅ shipped — labeled API keys (create/list/revoke, with a label +
      last-used timestamp), not full accounts. `ADMIN_API_KEY` env var keeps working unchanged. New
      `/dashboard/settings` page. See ADR-025.
- [x] **Redis-backed session storage** ✅ shipped — optional, opt-in via `REDIS_URL`. Default stays
      in-memory (today's exact behavior) for anyone who doesn't set it; only needed to run more than one
      instance. Verified against a real local Redis instance, not just inferred. See ADR-026.

Telephony provider abstraction (making the pipeline not Twilio-specific) was considered as part of this
round and deliberately deferred — see ADR-021 for the concrete coupling points found and why it's its own
future round rather than a side effect of this one.

## Voice AI readiness ✅ shipped (unverified live) / 🔜 next

Shipped on branch `voice-ai-readiness` (ADR-030; research in `docs/research/voice-ai-transformation.md`):

- [x] Playback-aware barge-in (Twilio `mark`), backchannel filter, full-utterance assembly, history and
      transcript reconciled to what was heard, per-turn state
- [x] Reply-latency metric (`call.latency` webhook, per-turn log) and `STT_ENDPOINTING_MS`
- [x] `TTS_PROVIDER=deepgram` (third TTS provider; one fewer vendor account)
- [x] `bun run doctor [--live]`

Next, in order of leverage per effort:

- [ ] **Verify on a real call**: place calls with `TTS_PROVIDER=deepgram`, run `bun run doctor --live`, read the
      `reply latency` numbers. Nothing below should start before there is a baseline.
- [ ] **Generic OpenAI-compatible LLM provider** (`LLM_PROVIDER=openai-compatible`, `LLM_BASE_URL`,
      `LLM_API_KEY`, `LLM_MODEL`): unlocks Cerebras, Fireworks, Together, and local Ollama/vLLM. Needs
      `@ai-sdk/openai-compatible` added to the lockfile.
- [ ] **STT provider registry**: extract `connectDeepgram`'s shape into a type; add a second implementation.
- [ ] **Semantic turn detection**: try a turn-detecting STT or a Smart Turn-style model behind the same
      interface; compare reply latency and cut-off rate.
- [ ] **Preemptive generation**: start the LLM on a likely-final transcript, cancel on new speech.
- [ ] **Local mock mode** (already listed under "Open for contribution"): browser or local-audio loop with no
      Twilio, the largest remaining setup barrier.
- [ ] Optional speech-to-speech mode per number, only after the cascade has a latency baseline.

## Not started — researching first

- [x] ~~Community feedback round~~ — done, four rounds so far, still ongoing (see `docs/strategy-2026-07.md`)
- [ ] **v2 launch positioning** — compliance-first framing confirmed as the right lead by feedback; lock-in
      messaging demoted from headline to supporting proof point per convergent feedback from three
      independent sources (see `docs/strategy-2026-07.md` point 2). Still paused — waiting for the audit-
      trail feature above to ship before writing final launch copy, since it'll likely be the headline demo.
- [ ] **Real national DNC registry sync** — blocked on a paid FTC Subscription Account Number (SAN), a
      recurring cost not currently budgeted. Under the open-core model (ADR-015), this is a candidate for a
      paid, hosted add-on later (OpenVent holds one SAN, amortized across customers) rather than something every
      self-hoster needs to pay for individually.
- [ ] **npm publish `@openvent/compliance`** — still deferred until v1 positioning fully settles. The audit-
      trail feature (now shipped) makes this package a more complete story than it was, but the decision to
      wait was about launch timing/positioning, not feature completeness — no change to when this happens.

## Open for contribution

These aren't on the maintainer's active build queue but are wanted — good targets if you want to send a
PR without colliding with in-progress work. Open an issue to discuss approach first for anything non-trivial
(see `CONTRIBUTING.md`):

- [ ] Telephony provider abstraction beyond Twilio (Vonage, Plivo, Telnyx) — deliberately deferred by the
      maintainer, documented in ADR-021, no code started
- [ ] Per-persona required-field schemas for the state engine (see "Later" section below) — a scoped version
      of this (a simple required-slots list per persona, not a full schema DSL) is a reasonable first PR
- [ ] Additional pre-built integrations beyond what's shipped (see `docs/integrations.md`) — same
      resilient-fetch pattern, same test style
- [ ] Local mock mode for the voice pipeline so contributors can test call flows without real Twilio/
      Deepgram/TTS credentials — currently the biggest friction point for new contributors per
      `CONTRIBUTING.md`
- [ ] `good first issue`-labeled docs gaps — anything in `docs/*.md` that's out of sync with the code, or
      unclear to a new reader, is a welcome and low-risk PR

## Later — depends on what the feedback round surfaces

These are directional, not committed, and will change based on what actually comes back from the
community-feedback round above:

- [ ] Managed hosting tier ("OpenVent Cloud") — for people who want the pipeline without running their own
      tunnel/PM2/Twilio wiring
- [ ] Per-persona required-field schemas for the state engine (e.g. "must capture email before ending this
      call") — currently the model decides what's worth capturing, best-effort
- [ ] Full multi-tenant accounts (orgs/teams/roles) — labeled admin keys (shipped, see ADR-025) cover
      multiple operators sharing one deployment; this would be a further step toward isolated
      customer-per-tenant hosting

## How this roadmap gets updated

Whenever a decision changes direction (like ADR-013 → ADR-014's tunnel reversal), this file gets updated in
the same commit as the decision record — not left stale. If something here looks wrong or out of date,
that's a bug — open an issue.
