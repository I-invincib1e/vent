import { collectConfigProblems } from "./config-problems";

/**
 * Boot-time config validation — logs loudly at startup if the *active*
 * providers are missing required env vars, instead of the failure only
 * surfacing mid-call as a cryptic runtime error. Only checks what's actually
 * in use (e.g. doesn't require CARTESIA_API_KEY if TTS_PROVIDER=elevenlabs).
 * The rules live in config-problems.ts so `bun run doctor` applies the same ones.
 */
export function assertVoiceConfig(): void {
  const { problems, warnings } = collectConfigProblems(process.env);

  if (warnings.length > 0) {
    console.warn(`[config-check] Configuration warnings:\n` + warnings.map((w) => `  - ${w}`).join("\n"));
  }

  if (problems.length > 0) {
    console.error(
      `[config-check] Voice pipeline is missing required configuration:\n` +
        problems.map((p) => `  - ${p}`).join("\n") +
        `\nCalls will fail until these are set. Continuing to boot so /api/health stays reachable for diagnosis.` +
        `\nRun \`bun run doctor\` for a full check, or \`bun run doctor --live\` to also test each key.`,
    );
  }
}
