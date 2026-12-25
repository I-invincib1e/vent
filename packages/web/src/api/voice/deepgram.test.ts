import { describe, it, expect } from "bun:test";
import { resolveEndpointingMs, buildDeepgramParams } from "./deepgram";

describe("resolveEndpointingMs", () => {
  it("defaults to 300 when unset or blank", () => {
    expect(resolveEndpointingMs(undefined)).toBe(300);
    expect(resolveEndpointingMs("  ")).toBe(300);
  });
  it("uses a valid value", () => {
    expect(resolveEndpointingMs("500")).toBe(500);
  });
  it("clamps to 50-2000", () => {
    expect(resolveEndpointingMs("1")).toBe(50);
    expect(resolveEndpointingMs("99999")).toBe(2000);
  });
  it("falls back to 300 on junk", () => {
    expect(resolveEndpointingMs("fast")).toBe(300);
  });
});

describe("buildDeepgramParams", () => {
  it("keeps the telephony audio settings and applies the endpointing value", () => {
    const p = buildDeepgramParams(450);
    expect(p.get("encoding")).toBe("mulaw");
    expect(p.get("sample_rate")).toBe("8000");
    expect(p.get("endpointing")).toBe("450");
    expect(p.get("model")).toBe("nova-3");
    expect(p.get("utterance_end_ms")).toBe("1000");
    expect(p.get("interim_results")).toBe("true");
  });
});
