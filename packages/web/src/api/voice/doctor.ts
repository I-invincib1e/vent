/**
 * `bun run doctor [--live]` — checks that OpenVent is configured to take a call, and says what to fix.
 *
 *   bun run doctor           offline: validates .env for the providers you actually selected
 *   bun run doctor --live    also tests each key and that Twilio can reach PUBLIC_APP_URL
 *
 * Exits 1 when something blocks calls, so it can run in CI or a deploy script.
 */
import { collectConfigProblems, activeLlmProvider, activeTtsProvider } from "./config-problems";
import { runLiveChecks } from "./doctor-checks";

const live = process.argv.includes("--live");
const { problems, warnings } = collectConfigProblems(process.env);

console.log("OpenVent doctor\n");
console.log(`  LLM provider: ${activeLlmProvider(process.env)}`);
console.log(`  TTS provider: ${activeTtsProvider(process.env)}`);
console.log(`  STT:          deepgram (nova-3)\n`);

let failed = problems.length > 0;
for (const p of problems) console.log(`  ✗ ${p}`);
for (const w of warnings) console.log(`  ! ${w}`);
if (problems.length === 0) console.log("  ✓ required environment variables are set");

if (live) {
  console.log("\nLive checks:");
  const results = await runLiveChecks(process.env);
  for (const r of results) {
    const mark = r.status === "ok" ? "✓" : r.status === "warn" ? "!" : "✗";
    console.log(`  ${mark} ${r.name}: ${r.detail}`);
    if (r.status === "fail") failed = true;
  }
  if (results.length === 0) console.log("  (nothing to check yet: fix the variables above first)");
} else {
  console.log("\nRun `bun run doctor --live` to also test each key and that Twilio can reach your server.");
}

console.log(failed ? "\nNot ready: fix the ✗ items above." : "\nReady. Point your Twilio number's voice webhook at {PUBLIC_APP_URL}/api/voice/incoming.");
process.exit(failed ? 1 : 0);
