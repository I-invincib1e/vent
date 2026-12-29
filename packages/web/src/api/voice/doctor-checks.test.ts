import { describe, it, expect } from "bun:test";
import { runLiveChecks } from "./doctor-checks";

const env = {
  DEEPGRAM_API_KEY: "dg",
  TWILIO_ACCOUNT_SID: "AC1",
  TWILIO_AUTH_TOKEN: "tok",
  PUBLIC_APP_URL: "https://voice.example.com/",
  CARTESIA_API_KEY: "c",
  CARTESIA_VOICE_ID: "v1",
};

const respond = (status: number) => async () => ({ status, ok: status >= 200 && status < 300 });

describe("runLiveChecks", () => {
  it("reports ok for every probe when all services answer 200", async () => {
    const results = await runLiveChecks(env, respond(200));
    expect(results.map((r) => r.name)).toEqual(["Deepgram key", "Twilio credentials", "Cartesia voice", "Public URL reachable"]);
    expect(results.every((r) => r.status === "ok")).toBe(true);
  });

  it("maps 401 to a failure that names the variable to fix", async () => {
    const results = await runLiveChecks(env, respond(401));
    const dg = results.find((r) => r.name === "Deepgram key")!;
    expect(dg.status).toBe("fail");
    expect(dg.detail).toContain("DEEPGRAM_API_KEY");
  });

  it("maps 403 to a warning, not a failure", async () => {
    const results = await runLiveChecks(env, respond(403));
    expect(results.find((r) => r.name === "Deepgram key")!.status).toBe("warn");
  });

  it("maps a 404 on the voice to a voice-id hint and on /api/health to a tunnel hint", async () => {
    const results = await runLiveChecks(env, respond(404));
    expect(results.find((r) => r.name === "Cartesia voice")!.detail).toContain("CARTESIA_VOICE_ID");
    expect(results.find((r) => r.name === "Public URL reachable")!.detail).toContain("tunnel");
  });

  it("reports an unreachable service instead of throwing", async () => {
    const results = await runLiveChecks(env, async () => {
      throw new Error("ENOTFOUND");
    });
    expect(results.every((r) => r.status === "fail" && r.detail.includes("ENOTFOUND"))).toBe(true);
  });

  it("strips the trailing slash from PUBLIC_APP_URL and only probes the active providers", async () => {
    const urls: string[] = [];
    await runLiveChecks({ ...env, TTS_PROVIDER: "deepgram" }, async (url) => {
      urls.push(url);
      return { status: 200, ok: true };
    });
    expect(urls).toContain("https://voice.example.com/api/health");
    expect(urls.some((u) => u.includes("cartesia"))).toBe(false);
  });

  it("skips probes for missing credentials", async () => {
    expect(await runLiveChecks({}, respond(200))).toEqual([]);
  });
});
