import { describe, it, expect } from "bun:test";
import { SentenceChunker } from "./sentence-chunker";

describe("SentenceChunker", () => {
  it("emits a sentence once whitespace follows its terminator", () => {
    const c = new SentenceChunker();
    expect(c.push("Hello there")).toEqual([]);
    expect(c.push(".")).toEqual([]); // could still be "3.5" or an abbreviation
    expect(c.push(" How are")).toEqual(["Hello there."]);
    expect(c.flush()).toBe("How are");
  });

  it("does not split decimals or prices", () => {
    const c = new SentenceChunker();
    expect(c.push("It costs $4.99 per month. Okay?")).toEqual(["It costs $4.99 per month."]);
    expect(c.flush()).toBe("Okay?");
  });

  it("emits several sentences from one delta", () => {
    const c = new SentenceChunker();
    expect(c.push("One. Two! Three? four")).toEqual(["One.", "Two!", "Three?"]);
    expect(c.flush()).toBe("four");
  });

  it("keeps closing quotes with their sentence", () => {
    const c = new SentenceChunker();
    expect(c.push('He said "stop." Then left')).toEqual(['He said "stop."']);
  });

  it("flush returns null when empty", () => {
    expect(new SentenceChunker().flush()).toBeNull();
  });
});
