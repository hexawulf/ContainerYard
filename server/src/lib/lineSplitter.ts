/** Longest line a live log sends in one piece. */
const MAX_LIVE_LINE = 64 * 1024;

/**
 * Splits a text stream into lines. Output without a newline (a progress bar, for
 * example) is handed on in pieces: waiting for the end of the line would keep all
 * of it in memory.
 */
export class LineSplitter {
  private partial = "";

  push(text: string): string[] {
    const lines = text.split("\n");
    lines[0] = this.partial + lines[0];
    this.partial = lines.pop() ?? "";
    while (this.partial.length >= MAX_LIVE_LINE) {
      lines.push(this.partial.slice(0, MAX_LIVE_LINE));
      this.partial = this.partial.slice(MAX_LIVE_LINE);
    }
    return lines;
  }

  /** What is left when the stream ends. */
  end(): string[] {
    const rest = this.partial;
    this.partial = "";
    return rest ? [rest] : [];
  }
}
