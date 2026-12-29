/**
 * Splits a stream of LLM text deltas into complete sentences, so a TTS provider that synthesizes on an
 * explicit flush (Deepgram) can be fed one sentence at a time. The first sentence reaches the voice as soon
 * as it is complete, instead of waiting for the whole reply.
 *
 * A sentence ends at . ! or ? (optionally followed by closing quotes/brackets) and then whitespace.
 * Requiring the whitespace keeps "3.5", "e.g." at the very end of a delta, and "$4.99" intact until the
 * next delta proves the sentence is over.
 */
export class SentenceChunker {
  private buffer = "";

  /** Add a delta; returns any sentences that are now complete (possibly none). */
  push(delta: string): string[] {
    this.buffer += delta;
    const out: string[] = [];
    const re = /[.!?]+["')\]]*\s+/g;
    let start = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(this.buffer)) !== null) {
      const end = match.index + match[0].length;
      const sentence = this.buffer.slice(start, end).trim();
      if (sentence) out.push(sentence);
      start = end;
    }
    this.buffer = this.buffer.slice(start);
    return out;
  }

  /** Returns whatever is left (a final sentence with no trailing whitespace) and empties the buffer. */
  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest || null;
  }
}
