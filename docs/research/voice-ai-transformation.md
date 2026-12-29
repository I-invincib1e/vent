# Voice AI transformation: research, methodology, and what it means for OpenVent

Written during the `voice-ai-readiness` work. The chronological record of how this was produced is in
[`docs/journey-log.md`](../journey-log.md); the decision it led to is ADR-030 in
[`DECISIONS.md`](../../DECISIONS.md).

Source material is paraphrased from the linked pages (content was rephrased for compliance with licensing
restrictions). Market and latency figures come from vendors and analyst firms with their own interests; they
are marked as such, and none of them is a measurement of OpenVent.

## 1. Summary

1. Voice agents are moving from IVR menus and scripted bots to LLM-driven agents that hold open conversations
   and call tools. Analyst estimates of market size disagree by an order of magnitude because they define
   "voice AI" differently, but all of them show fast growth.
2. The engineering problem that decides whether a voice agent is usable is **turn-taking latency and
   interruption handling**, not model quality. The industry rule of thumb is about 800 ms from the end of the
   caller's speech to the start of the reply. A pipeline of fast parts still misses it when the parts run in
   sequence.
3. The architecture choice is a fork. **Cascaded** (speech-to-text, then LLM, then text-to-speech) gives
   control, tool calling, and an auditable transcript. **Speech-to-speech** gives lower baseline latency and
   more natural prosody and less control. Production deployments in 2026 are still mostly cascaded, and the
   latency gap between the two has narrowed.
4. OpenVent sits in the cascaded camp with a self-hosted orchestration layer. That position is sound. The
   weak points were not the idea but four gaps in the implementation that match the four complaints: setup
   friction, unmeasured latency, few providers, and turn-taking defects.
5. This branch fixes the turn-taking defects in code, adds the missing latency metric, adds a third TTS
   provider and a `doctor` command, and documents what remains.

## 2. Method

| Step | What was done | Limit |
|---|---|---|
| Code audit | Read the full call path (`stream.ts`, `agent.ts`, `deepgram.ts`, `llm/`, `tts/`, `config-check.ts`) and traced each user complaint to a mechanism before researching. | Static reading plus unit/scenario tests. No live call was placed. |
| Industry search | Searched current sources on market size, cascaded vs speech-to-speech, latency budgets, turn detection, Twilio barge-in, Deepgram endpointing, and OpenAI-compatible inference endpoints. | Fetching full pages (Twilio, Deepgram, Softcery) returned HTTP 403 from the sandbox. Claims rest on search-result excerpts. Where a claim could not be confirmed it is marked "unverified". |
| Hypothesis to change | Each complaint became a falsifiable hypothesis, then a code change with a test that fails without the change. | Tests use scripted fakes. Real network timing is not covered. |
| Honest accounting | Anything not built, not verifiable here, or only partly verified is listed in section 8 and in the journey log. | |

Environment constraint worth knowing: the sandbox could not reach the npm registry, so dependencies were not
installed and 5 existing test files could not load (`agent`, `llm`, `admin-keys`, `caller-memory`,
`captureField`). That is unchanged from before this work. It is why new logic was written as
dependency-free modules and why one planned provider (OpenAI-compatible LLM) is specified, not built.

## 3. What is changing in the industry

### 3.1 Market growth, with caveats

Published estimates for the voice agent market in 2025 range from about USD 2.3 billion
([MarketsandMarkets](https://www.marketsandmarkets.com/Market-Reports/voice-agents-market-174295232.html)) to
about USD 3.4 billion
([Meticulous Research](https://www.meticulousresearch.com/product/voice-ai-agents-market-6938)), with
forecasts of USD 27 to 47 billion by the early 2030s and growth rates of roughly 24 to 42 percent a year.
One aggregator quotes USD 22.5 billion for 2026
([Ringly](https://www.ringly.io/blog/voice-ai-statistics-2026)), which likely uses a broader definition that
includes speech recognition and related products. Take the direction, not the number. The same sources report
that Gartner expects conversational AI to remove tens of billions of dollars of contact-center labor cost,
which is the economic pull behind the category.

### 3.2 The architecture fork: cascaded vs speech-to-speech

A cascaded pipeline chains three models: speech-to-text, an LLM, and text-to-speech. A speech-to-speech model
takes audio in and returns audio, with no text stage between them.

| | Cascaded | Speech-to-speech |
|---|---|---|
| Control over the reply | High: you read and edit text between stages | Lower: audio in, audio out |
| Tool calling and multi-step logic | Mature, any text model | Improving, vendor-bound |
| Auditable transcript | Natural | Needs a parallel transcription path |
| Swap one component | Yes | Usually one vendor for the whole audio path |
| Baseline latency | Higher unless engineered | Lower by structure |

Sources disagree on how large the latency gap is, which is itself informative. One comparison puts a budget
cascade at 1.1 to 2.4 seconds of turn latency and USD 0.11 to 0.20 per ten-minute call
([CamelAI](https://camelai.com/blog/speech-to-speech-vs-stt-llm-tts-voice-agents)). A TTS vendor argues a
well-engineered cascade can beat some end-to-end models
([Inworld](https://inworld.ai/resources/cascaded-vs-speech-to-speech-voice-architecture)). A TTS vendor's
learning page says the gap that used to decide the choice has mostly closed and that a cascade fits better
once the agent must act, read back policy numbers, or follow a compliance-approved script
([Cartesia](https://www.cartesia.ai/learn/speech-to-speech-vs-cascaded)). A platform-infrastructure vendor
notes that for most commercial agents the deciding factor is swappability, because today's component may be
deprecated tomorrow
([Cerebrium](https://cerebrium.ai/resources/speech-to-speech-vs-cascaded-voice-agent-latency)). Every one of
these sources sells something, so none is neutral. They converge on the same practical conclusion: choose
cascaded when the agent has to do things and be auditable, and keep the parts replaceable.

### 3.3 The latency budget

Several engineering write-ups use the same figure: roughly 800 ms from the end of the caller's speech to the
agent's first audio before a conversation starts to feel slow
([AWS Builder](https://builder.aws.com/content/3JDFAfXBiuwPP5MPzgf4RUWSAIp/the-800ms-rule-budgeting-latency-for-a-real-time-voice-agent-on-aws),
[Deepgram](https://deepgram.com/blog/voice-agent-architecture-stt-llm-tts-pipeline-design),
[WebRTC.ventures](https://webrtc.ventures/2026/09/voice-ai-latency-budget/)). Human turn gaps average about
200 ms ([Softcery](https://softcery.com/lab/ai-voice-agents-real-time-vs-turn-based-tts-stt-architecture)),
so 800 ms is "acceptable", not "natural".

Typical component ranges quoted for a tuned production stack
([Prodinit](https://prodinit.com/blog/production-voice-ai-agents-latency-architecture)): speech-to-text
60 to 120 ms, LLM first token 100 to 250 ms, TTS first audio chunk 40 to 100 ms, network transport 20 to 60
ms. A separate analysis shows that five reasonable stage times (350, 120, 400, 150, 160 ms) add up to
1,180 ms when run one after another
([Soniox](https://soniox.com/wiki/voice-agent-latency-budget)). The lesson is about arrangement: stream
every stage, keep connections open, tune endpointing, and measure the right interval. Another guide gives a
420 ms example budget against roughly 2,000 ms for the sequential equivalent
([Bearworks](https://www.bearworks.com/post/sub-500ms-voice-agents-stt-llm-tts-latency)), and recommends
measuring end of speech to first audio and treating barge-in as its own budget.

Two additional contributors that are easy to miss: the **endpointing wait** (the silence the system needs to
hear before it believes the caller is done) is added to every reply, and **telephony transit** adds more
that no software on your side can remove.

### 3.4 Turn-taking is the new quality bar

Silence-based endpointing treats any pause as "done". People pause mid-thought, so the agent talks over them;
or the threshold is raised and every reply gets slower. The industry response is **semantic turn detection**:
models that judge whether a speaker has finished from content, intonation, or both.

- LiveKit's turn detector reads the agent's last message and listens to the reply, using intonation, pitch,
  and rhythm along with the words
  ([LiveKit docs](https://docs.livekit.io/agents/logic/turns/turn-detector/)).
- Pipecat's open-source Smart Turn model predicts completion from the raw waveform, not the transcript
  ([Hugging Face](https://huggingface.co/pipecat-ai/smart-turn-v2),
  [GitHub](https://github.com/pipecat-ai/smart-turn/blob/main/README.md)).
- Deepgram documents `speech_final` from silence-based endpointing, an `UtteranceEnd` fallback event, and a
  newer speech-to-text product with built-in turn detection
  ([endpointing](https://developers.deepgram.com/docs/understand-endpointing-interim-results),
  [UtteranceEnd](https://developers.deepgram.com/docs/utterance-end),
  [migration note](https://developers.deepgram.com/docs/migrating-from-speechmatics-to-deepgram)).

### 3.5 Interruption handling has to know what was played

On a telephony transport the agent's audio is not heard when it is generated. Twilio buffers what you send and
plays it later. Correct barge-in therefore needs three things, described in Twilio's bidirectional-stream
announcement ([changelog](https://www.twilio.com/en-us/changelog/bi-directional-streaming-support-with-media-streams))
and in practitioner write-ups
([Pydantic AI example](https://pydantic.dev/docs/ai/examples/realtime/realtime-twilio/),
[Helo](https://helo.ai/resources/blog/voice-agent-barge-in-audio-buffer-cancellation),
[DEV post on keeping memory to what was heard](https://dev.to/aqibnawab/when-the-caller-cuts-in-keeping-a-voice-agents-memory-to-what-was-actually-heard-28lh)):

1. `mark` messages, which Twilio echoes back when queued audio has actually played, so you know what the
   caller heard.
2. `clear`, which empties the queue (Twilio then echoes every pending mark immediately).
3. Reconciling the conversation history to what was heard, so the model does not "remember" sentences the
   caller never heard.

An open issue in another agent framework (
[cloudflare/agents #2261](https://github.com/cloudflare/agents/issues/2261)) shows the failure when `clear` is
omitted: the caller interrupts and the agent keeps talking.

### 3.6 Component churn makes swappability a feature

Speech models, TTS voices, and LLM endpoints change quickly and are deprecated, repriced, or rate-limited. A
single-vendor path is fast to start and expensive to leave. Many inference providers (Cerebras, Fireworks,
Together, Ollama, vLLM) expose OpenAI-compatible chat endpoints
([Cerebras](https://inference-docs.cerebras.ai/resources/openai),
[Fireworks](https://fireworks.ai/docs/tools-sdks/openai-compatibility),
[Ollama](https://docs.ollama.com/api/openai-chat-completions)), so one generic adapter reaches many of them,
with a caveat that "compatible" often means parameters are ignored or renamed
([awesome-openai-compatible](https://github.com/EzkielynaGroup/awesome-openai-compatible)).

### 3.7 Compliance and auditability

Outbound AI calling raises consent, do-not-call, recording-disclosure, and data-retention obligations. Teams
that sell into regulated industries need to show what was said and to whom. This favors systems that keep
their own transcripts and call records, which is the cascaded, self-hosted-data position.

## 4. Why OpenVent was built

Taken from the repo's own record (`README.md`, ADR-015, ADR-016, `docs/strategy-2026-07.md`):

- Managed platforms (Vapi, Retell, LiveKit Cloud) give zero infrastructure and zero control. Fully local
  stacks give control but need GPUs and accept latency and quality trade-offs. There was no open middle:
  you own the orchestration, the database, the call logic, and the compliance rules, and rent the AI and
  phone layers.
- The positioning was corrected after community feedback: Twilio, Deepgram, and the LLM stay cloud APIs, so
  the claim is "self-hosted orchestration, bring your own providers", not "fully self-hosted" (ADR-016).
- Compliance is enforced in code (TCPA calling window, DNC, disclosure, HIPAA guardrail, GDPR retention) and
  can be exported as an audit trail (ADR-017), because the most common objection to AI calling is legal fear.
- Call state is structured, not just a transcript (ADR-012), because agents that re-ask for information
  already given are the most visible failure of transcript-as-memory.

## 5. Problems OpenVent solves

| Problem | How |
|---|---|
| Black-box platform, no control over call logic or data | Orchestration code, database, and transcripts are yours |
| Lock-in to one model or voice vendor | Provider registries for LLM and TTS, swap by env var or per phone number |
| Agent forgets or re-asks facts | Structured `capturedState` injected every turn; cross-call memory |
| Legal exposure on outbound calls | Enforced calling window, DNC, disclosure; exportable audit trail |
| Third-party API outages stalling a live call | Timeout/retry/circuit-breaker wrapper on every integration; spoken fallback on stalled turns |
| Debugging "it felt slow" | Per-call latency breakdown (ADR-022), and now per-turn reply latency |

## 6. What is good

Verified by reading the code, not by running a live call:

- **Clean provider seams for LLM and TTS.** A new TTS vendor is one file implementing a 3-method interface
  (`tts/types.ts`). The Deepgram provider added here is the proof: it needed no change to `stream.ts`.
- **Streaming end to end.** LLM tokens go to TTS as they arrive; TTS audio goes to Twilio as it arrives; the
  TTS socket is opened before the LLM answers, so the handshake overlaps the LLM's first-token wait.
- **No transcoding.** mu-law 8 kHz from Twilio goes into STT directly, and TTS is requested in mu-law 8 kHz.
- **Defensive call handling.** STT reconnect with bounded audio buffering, a 12 s turn ceiling with a spoken
  fallback, persisted state that survives a crash.
- **Compliance as a separate, dependency-free package** with its own tests.
- **Decision records.** ADRs explain reversals as well as choices, which makes the repo safe to change.

## 7. Bottlenecks

Each row ties a complaint to its mechanism, what this branch did, and what is left.

| # | Complaint | Mechanism found | Status after this branch | Evidence |
|---|---|---|---|---|
| 1 | Conversation feels odd | The agent was treated as silent when TTS finished generating, though Twilio was still playing. A caller talking over the last seconds of a sentence was not treated as an interruption. | **Fixed.** Speaking state follows Twilio `mark` echoes, with an expected-duration expiry so a lost mark cannot stick it. | `tests/stream.scenarios.test.ts`, `turn-control.test.ts` |
| 2 | Conversation feels odd | "mm-hm" and "yeah" over the agent cut it off, and a bare "yeah" started a new reply. | **Fixed.** Fillers are ignored while the agent is audible; any other word interrupts. Switch off with `BARGE_IN_IGNORE_BACKCHANNEL=false`. | same |
| 3 | Conversation feels odd | Only the `speech_final` segment was used, so a pause mid-sentence dropped the earlier part of what the caller said. | **Fixed.** `is_final` segments are assembled and released on `speech_final` or `UtteranceEnd`. | `turn-control.test.ts`, `deepgram.test.ts` |
| 4 | Conversation feels odd | An interrupted reply was stored in full, so the model believed the caller heard it; the transcript (and the compliance audit built from it) recorded unspoken disclosure text as spoken. | **Fixed (heuristic).** History and transcript keep the proportion of words matching the played audio. Twilio reports chunks, not words, so the cut point is approximate. | scenario tests |
| 5 | Conversation feels odd | Turn state lived in shared variables; a late callback from an interrupted turn could end the next turn's TTS. | **Fixed.** State is per turn. | scenario test "late callbacks" |
| 6 | Latency | The number a caller feels (end of speech to first audio) was never measured; only components were. | **Added.** Logged per turn; p50/p95/max sent in a `call.latency` webhook at call end. Add the endpointing wait to compare with the 800 ms rule. | `turn-control.test.ts` |
| 7 | Latency | Endpointing was fixed at 300 ms in code. | **Tunable** with `STT_ENDPOINTING_MS` (50 to 2000). | `deepgram.test.ts` |
| 8 | Latency | Silence-based endpointing is a fixed trade between cut-offs and delay. | **Not done.** Needs a semantic turn detector or Deepgram's turn-detecting STT product. | roadmap |
| 9 | Latency | The LLM waits for a complete utterance before starting. | **Not done.** Starting the LLM on a likely-final transcript and discarding it if wrong ("preemptive generation") is the largest remaining saving but needs live tuning. | roadmap |
| 10 | Providers limited | Two TTS vendors, one STT vendor, two LLM routes. | **Partly.** Deepgram Aura added as a third TTS provider. STT is still Deepgram only, and the generic OpenAI-compatible LLM provider is **not built** (needs a dependency that could not be installed or locked here). | ADR-030 |
| 11 | Setup hard | Five accounts, a tunnel, and no way to check a key before a call. | **Reduced.** `TTS_PROVIDER=deepgram` removes one account; `bun run doctor [--live]` names the missing or wrong variable and tests each key and the public URL. | `config-problems.test.ts`, `doctor-checks.test.ts` |
| 12 | Setup hard | No way to try the pipeline without a Twilio number and a public URL. | **Not done.** A browser or local-audio test harness would remove the largest barrier. | roadmap |

Dependencies that stay outside OpenVent's control: PSTN and Twilio transit, and the cloud vendors' own
latency. They are why the metric above is measured at the server and reported with the endpointing wait,
instead of claiming an end-to-end figure.

## 8. What was not done, and why

| Item | Why not now | First step |
|---|---|---|
| Generic OpenAI-compatible LLM provider | Needs `@ai-sdk/openai-compatible`; sandbox cannot install or update `bun.lock`, and CI uses `--frozen-lockfile`. | Add the dependency, register `LLM_PROVIDER=openai-compatible` with `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`. This also unlocks Ollama for a fully local LLM. |
| STT provider registry | Deepgram is wired directly; a registry needs a second STT to design against. | Extract the `connectDeepgram` signature into a type, add a second implementation. |
| Semantic turn detection | Needs a model or a vendor product, plus live tuning. | Try Deepgram's turn-detecting STT behind the same interface, compare reply latency with the new metric. |
| Preemptive generation | Risk of wasted LLM calls and double replies; needs real traffic to tune. | Start the LLM on `is_final` plus a short confidence delay, cancel on new speech. |
| Speech-to-speech adapter | Gives up tool control and transcript auditability that OpenVent's position depends on. | Prototype as an optional per-number mode only after the cascade metrics are known. |
| Mock or browser test mode | Larger feature. | Local audio loop that skips Twilio. |
| Live verification of `TTS_PROVIDER=deepgram` and `doctor --live` | No outbound network from the sandbox. | One real call, then `bun run doctor --live`. |

## 9. How to verify this work

```bash
cd packages/web
bun test src/api/voice/turn-control.test.ts src/api/voice/deepgram.test.ts \
         src/api/voice/tts src/api/voice/config-problems.test.ts src/api/voice/doctor-checks.test.ts
bun test tests/                     # scenario tests for stream.ts with scripted fakes
bun run test                        # both of the above plus the existing suite (needs bun install)
bun run doctor                      # offline config check; add --live to probe the services
```

On a real call, watch the server log for `[voice] reply latency (utterance end -> first audio): Nms` and the
`call.latency` webhook, then try: talk over the agent's last sentence, say "mm-hm" mid-sentence, and pause
mid-sentence while giving an email address.

## 10. Source list

Market: [MarketsandMarkets](https://www.marketsandmarkets.com/Market-Reports/voice-agents-market-174295232.html),
[Meticulous Research](https://www.meticulousresearch.com/product/voice-ai-agents-market-6938),
[Ringly](https://www.ringly.io/blog/voice-ai-statistics-2026),
[AssemblyAI](https://www.assemblyai.com/blog/voice-ai-in-2026-series-1).

Architecture: [CamelAI](https://camelai.com/blog/speech-to-speech-vs-stt-llm-tts-voice-agents),
[Inworld](https://inworld.ai/resources/cascaded-vs-speech-to-speech-voice-architecture),
[Cartesia](https://www.cartesia.ai/learn/speech-to-speech-vs-cascaded),
[Cerebrium](https://cerebrium.ai/resources/speech-to-speech-vs-cascaded-voice-agent-latency),
[Hamming](https://hamming.ai/resources/best-voice-agent-stack),
[Gradium](https://gradium.ai/content/cascaded-voice-agent-vs-speech-to-speech-2026).

Latency: [AWS Builder](https://builder.aws.com/content/3JDFAfXBiuwPP5MPzgf4RUWSAIp/the-800ms-rule-budgeting-latency-for-a-real-time-voice-agent-on-aws),
[Softcery](https://softcery.com/lab/voice-agent-latency-budget-microphone-to-speaker),
[Soniox](https://soniox.com/wiki/voice-agent-latency-budget),
[Deepgram](https://deepgram.com/blog/voice-agent-architecture-stt-llm-tts-pipeline-design),
[Prodinit](https://prodinit.com/blog/production-voice-ai-agents-latency-architecture),
[Bearworks](https://www.bearworks.com/post/sub-500ms-voice-agents-stt-llm-tts-latency),
[AssemblyAI](https://www.assemblyai.com/blog/low-latency-voice-ai).

Turn detection: [LiveKit turn detector](https://docs.livekit.io/agents/logic/turns/turn-detector/),
[LiveKit turn handling](https://docs.livekit.io/reference/agents/turn-handling-options/),
[Pipecat Smart Turn](https://github.com/pipecat-ai/smart-turn/blob/main/README.md),
[Smart Turn v2](https://huggingface.co/pipecat-ai/smart-turn-v2),
[Inworld on semantic VAD](https://inworld.ai/resources/what-is-semantic-vad),
[Deepgram endpointing](https://developers.deepgram.com/docs/understand-endpointing-interim-results),
[Deepgram UtteranceEnd](https://developers.deepgram.com/docs/utterance-end).

Telephony and interruption: [Twilio changelog](https://www.twilio.com/en-us/changelog/bi-directional-streaming-support-with-media-streams),
[Twilio error 31931](https://www.twilio.com/docs/api/errors/31931),
[Pydantic AI Twilio example](https://pydantic.dev/docs/ai/examples/realtime/realtime-twilio/),
[Helo](https://helo.ai/resources/blog/voice-agent-barge-in-audio-buffer-cancellation),
[DEV: memory to what was heard](https://dev.to/aqibnawab/when-the-caller-cuts-in-keeping-a-voice-agents-memory-to-what-was-actually-heard-28lh),
[cloudflare/agents #2261](https://github.com/cloudflare/agents/issues/2261).

Providers: [Deepgram streaming TTS](https://developers.deepgram.com/docs/streaming-text-to-speech),
[Deepgram TTS reference](https://developers.deepgram.com/reference/text-to-speech/speak-streaming),
[Deepgram: sending LLM output to the TTS socket](https://developers.deepgram.com/docs/send-llm-outputs-to-the-tts-web-socket),
[Cerebras](https://inference-docs.cerebras.ai/resources/openai),
[Fireworks](https://fireworks.ai/docs/tools-sdks/openai-compatibility),
[Ollama](https://docs.ollama.com/api/openai-chat-completions).
