# Journey log: making OpenVent voice-AI-ready

A running, dated record of what was investigated, what was found, what was decided, and what failed.
Entries are appended in order and never rewritten. Decisions with lasting consequences are promoted to
`DECISIONS.md` (ADR-030 onward). The research behind them is in
[`docs/research/voice-ai-transformation.md`](./research/voice-ai-transformation.md).

## The starting brief

The maintainer's words, kept verbatim in meaning:

1. Setup is hard.
2. Latency is slow.
3. Providers are limited.
4. Conversations feel odd.

Ask: research the voice AI transformation in the industry, make the repo ready for it, and document why it
was built, what problems it solves, what is good, and what the bottlenecks are. Keep a log of the journey.

## Log

### Step 1: Read the repo before touching it

- Read `README.md`, `docs/architecture.md`, `ROADMAP.md`, `.env.example`, `docs/getting-started.md`.
- Read the whole call path: `stream.ts` (408 lines), `agent.ts`, `deepgram.ts`, `llm/`, `tts/`,
  `config-check.ts`.
- Baseline of the pipeline: Twilio Media Stream (mu-law 8 kHz) -> Deepgram Nova-3 live STT -> LLM via AI SDK
  (AI Gateway or Groq) -> Cartesia or ElevenLabs streaming TTS -> back to Twilio. Barge-in sends Twilio
  `clear` and aborts the in-flight LLM/TTS.
- Existing strengths worth keeping: provider registries for LLM and TTS, per-call latency capture (ADR-022),
  Deepgram reconnect buffering, turn timeout with spoken fallback, structured call state, compliance layer.

### Step 2: Turn the four complaints into code-level hypotheses

Each complaint was traced to something concrete in the code before any research was done, so the research
would be answering real questions.

| Complaint | Hypothesis found in code |
|---|---|
| Setup is hard | Four to five separate vendor accounts are mandatory (Twilio, Deepgram, an LLM gateway, one TTS vendor, a Turso DB) plus a public HTTPS tunnel. `assertVoiceConfig` only logs problems at boot and never tests that a key works or that Twilio can reach the server. No single "is my setup right?" command. |
| Latency is slow | Latency is measured per component (STT connect, LLM first token, TTS first byte) but never as the number a caller feels: end of speech to first audio. Endpointing is hard-coded at 300 ms. Nothing tunable without a code edit. |
| Providers are limited | Two TTS vendors, two LLM routes, one STT vendor (Deepgram, hard-wired, no registry). Adding a TTS vendor is easy; there is no cheap way to try a third. |
| Conversation feels odd | Three defects found by reading `stream.ts`, below. |

The three conversation defects:

1. **`agentIsSpeaking` goes false when TTS finishes generating, not when the caller finishes hearing.** TTS
   generates faster than real time and Twilio buffers the audio. So for most of a long sentence the agent
   is still audible but the pipeline believes it is silent, and a caller who talks over it is not treated
   as a barge-in. No `mark` events are used anywhere.
2. **Any non-empty transcript while the agent speaks triggers barge-in**, including "mm-hm" and "yeah".
   Normal listening noises cut the agent off mid-sentence.
3. **Turns are not serialized.** `speak()` writes to shared `tts` and `turnAbortController` variables. If a
   second final transcript arrives while a turn is winding down, the old turn's `finally` block calls
   `tts?.endTurn()` on the new turn's TTS connection. Also, an interrupted reply is stored in history in
   full, so the model believes the caller heard sentences they never heard.

### Step 3: Research

Searches were run against current industry sources (market sizing, cascaded vs speech-to-speech
architecture, latency budgets, turn detection, Twilio barge-in mechanics, Deepgram endpointing, OpenAI-
compatible inference endpoints). Findings, with links, are in the research document. The short version that
shaped the plan:

- The industry settled on an ~800 ms voice-to-voice budget. Sequential stages blow it even when each stage
  is fast, so the work is in overlap, tuning endpointing, and measuring the right number.
- Cascaded (STT -> LLM -> TTS) pipelines still dominate production for agents that call tools and need an
  auditable transcript. Speech-to-speech is faster to a demo and weaker on control. OpenVent's position
  (orchestration you own, swappable parts) fits the cascaded camp, and the key risk is component churn,
  which argues for more provider seams, not fewer.
- Turn-taking quality, not raw speed, is what makes calls feel odd. The industry answer is semantic turn
  detection and playback-aware interruption handling.
- On Twilio specifically, barge-in done right means: `mark` events to know what was actually played, `clear`
  to drop queued audio, and reconciling conversation history to what was heard.

Fetching full pages (Twilio, Deepgram, Softcery docs) returned HTTP 403 from the sandbox, so claims rest on
search-result snippets and on what the repo's own code already does. This is flagged in the research doc.

### Step 4: Sandbox constraints discovered

- `bun install` fails: the npm registry returns 403 (sandbox network mode is `INTEGRATIONS_ONLY`).
- Consequence: `ai`, `drizzle-orm`, `zod`, `@ai-sdk/groq` are not installed. 5 existing test files cannot
  load in this environment (`agent`, `llm`, `admin-keys`, `caller-memory`, `captureField`). This is
  environmental, not a regression. Baseline before any change: 41 pass, 5 fail (all "Cannot find module").
- Consequence for scope: I cannot add a dependency (the lockfile cannot be regenerated, and CI uses
  `--frozen-lockfile`), and I cannot run the full pipeline or live provider calls. So:
  - All new logic is written as dependency-free modules that `bun test` can execute here.
  - A generic OpenAI-compatible LLM provider (the cheapest way to unlock Cerebras, Together, Fireworks,
    Ollama, vLLM) needs `@ai-sdk/openai-compatible`. It is **not** implemented; it is specified in ADR-030
    as the first follow-up.
  - The new Deepgram TTS provider is written against the documented WebSocket protocol and unit-tested
    against a fake socket. It has **not** been exercised against the live service.

### Step 5: Plan

Branch: `voice-ai-readiness` (the session started on `main`, so a new branch is required).

| Pain | Change |
|---|---|
| Conversation feels odd | Playback-aware speaking state via Twilio `mark`; backchannel filter; per-turn state so turns cannot clobber each other; history reconciled to what was spoken. |
| Latency | End-of-speech to first-audio metric per turn, with p50/p95 summary sent in a webhook; `STT_ENDPOINTING_MS` tunable. |
| Providers limited | Deepgram Aura added as a third TTS provider (also removes a vendor account). |
| Setup hard | `bun run doctor`: validates env for the active providers and, with `--live`, probes each service and the public URL. Quick-start path needing only Twilio + Deepgram + one LLM key. |
| Documentation | Research and methodology doc, this log, ADR-030, CHANGELOG, ROADMAP. |

Anything in the research that is too large or unverifiable here goes to the roadmap, not into code.

(Implementation entries continue below.)

### Step 6: Turn-taking primitives (`turn-control.ts`)

Built as pure, dependency-free code first so it could be tested immediately:
`isBackchannel`, `truncateToSpoken`, `PlaybackTracker`, `summarizeLatencies`, then `UtteranceAssembler`.

- The `UtteranceAssembler` was not in the original plan. It came out of re-reading Deepgram's behavior
  while designing the filler filter: one spoken thought can arrive as several `is_final` segments, and the
  old code acted on the `speech_final` one alone. That is a fourth cause of "odd" replies, found by
  reading, not by a user report.
- Result: 23 unit tests passing.

### Step 7: Wiring into `stream.ts`, and a design review that found two hazards

First version tracked playback with Twilio marks only. Reviewing my own diff before testing found:

1. **Lost-mark hazard.** If Twilio ever failed to echo a mark, "agent is speaking" would stay true for the
   rest of the call, and every later "yes" or "okay" (legitimate answers to a question) would be discarded
   as a listening noise. Fix: `PlaybackTracker` also computes when the audio should have finished
   (mu-law 8 kHz is 8 bytes per ms) and stops reporting "playing" 1.5 s after that, marks or not.
2. **Unsettled turn hazard.** Settling a turn (writing its transcript row) was tied to the final mark. If
   marks were lost, a turn's agent line would never be written. Fix: starting a new turn settles the
   previous one, and call end settles the current one.

Also changed along the way: consecutive caller messages with no agent reply between them are merged into
one history entry, because an interrupted turn can leave two `user` messages back to back.

### Step 8: Mistakes and dead ends (kept on purpose)

| What happened | Cause | Resolution |
|---|---|---|
| `tsc --noEmit` at `packages/web` reported 0 errors | The root `tsconfig.json` uses project references with `"files": []`, so it checks nothing (the same trap ADR-024 describes). | Used a throwaway tsconfig listing the changed files, and filtered out the noise from uninstalled packages. It caught one real error: `call.latency` was not in the `VoiceWebhookEvent` union. |
| Scenario test for `stream.ts` failed 4 of 10 | Test harness bugs, not product bugs: stubbed DB returned no call row (so nothing was logged), and "held" greetings were awaited. | Fixed the harness. |
| A TTS test helper always grabbed socket instance 0 | Helper bug. | Used the newest instance. |
| After adding the scenario test, `tts/index.test.ts` failed with "Export named 'resolveTtsProvider' not found" | bun's `mock.module` is process-wide. Stubbing `./tts` for the scenario test replaced it for every other test file in the same run. In CI, with dependencies installed, `agent.test.ts` and `caller-memory.test.ts` would have been hit the same way. | First tried spreading the real exports into each stub, which failed because loading the real database module has side effects. Final fix: moved the scenario test to `packages/web/tests/` and run it as a second `bun test` process (`bun run test` runs both). |
| `bun install` failed with 403 | Sandbox network policy (`INTEGRATIONS_ONLY`). | Worked around it by keeping new logic dependency-free. Recorded as the reason the OpenAI-compatible LLM provider is not built. |
| Page fetches (Twilio, Deepgram, Softcery docs) returned 403 | Same policy. | Used search excerpts and said so in the research doc. Deepgram TTS protocol details are therefore flagged unverified. |

### Step 9: Provider, endpointing, setup tooling

- `tts/deepgram.ts` + `SentenceChunker`: Deepgram synthesizes on an explicit flush, so LLM deltas are
  grouped into sentences and flushed one at a time. Unit-tested against a fake WebSocket.
- `deepgram.ts`: `STT_ENDPOINTING_MS` (clamped 50-2000), `utterance_end_ms=1000`, and empty `speech_final`
  results now pass through (they close the turn).
- `config-problems.ts` (pure) now backs both the boot check and `bun run doctor`. `doctor-checks.ts` holds the
  live probes with an injectable `fetch`. Ran `doctor` offline in the sandbox: it prints the missing
  variables, and with `--live` it reports each unreachable service and exits 1.

### Step 10: Results

| Check | Result |
|---|---|
| `bun test src/api/` before changes | 41 pass, 5 fail (5 files cannot load: dependencies not installed) |
| `bun test src/api/` after changes | 98 pass, 5 fail (same 5 files, same reason) |
| `bun test tests/` (stream scenarios) | 10 pass, 0 fail |
| Type check of changed files (strict, `noUnusedLocals`) | no errors apart from missing-package noise and one pre-existing implicit-any on a Drizzle call that needs the uninstalled types |
| Lint (`oxlint`) | not run (not installed) |
| Production build | not run (needs dependencies) |
| Live call | **not placed** |

### Step 11: What is still unproven

- Whether `TTS_PROVIDER=deepgram` plays correctly on a real call (message framing, chunk sizes, the
  `Flushed` completion signal).
- Whether the `doctor --live` endpoints return what the code expects.
- The actual reply latency of this pipeline. The metric now exists; no number has been collected.
- Whether the filler list and the 1.5 s playback grace suit real traffic. Both are first guesses.
- CI behavior with dependencies installed: the existing suite should be unaffected (the stubbing test is in its
  own process), but it has not been run end to end here.

### Step 12: Hand-off

Everything is on branch `voice-ai-readiness`. First actions for the maintainer, in order:

1. `bun install && bun run test` (confirms the full suite, including the 5 files that could not load here).
2. `bun run doctor --live`.
3. Place one call with `TTS_PROVIDER=deepgram`; read the `reply latency` log lines and the `call.latency`
   webhook; try the three conversation checks listed in the research doc, section 9.
4. Start the next roadmap item only after step 3 produces a baseline.
