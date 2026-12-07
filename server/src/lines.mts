// Splits a stream into lines on '\n' only (content may contain literal U+2028/U+2029).
// Buffers are collected in an array: a very long line (usage report, tens of MB) is not repeatedly concatenated and scanned.
export class LineBuffer {
  private parts: Buffer[] = [];
  /** Returns complete lines (without '\n', decoded from UTF-8). */
  push(chunk: Buffer): string[] {
    const out: string[] = [];
    let start = 0, i: number;
    while ((i = chunk.indexOf(0x0a, start)) !== -1) {
      const piece = chunk.subarray(start, i);
      if (this.parts.length) { this.parts.push(piece); out.push(Buffer.concat(this.parts).toString('utf8')); this.parts = []; }
      else out.push(piece.toString('utf8'));
      start = i + 1;
    }
    if (start < chunk.length) this.parts.push(Buffer.from(chunk.subarray(start)));
    return out.map(l => (l.endsWith('\r') ? l.slice(0, -1) : l));
  }
  pending(): number { return this.parts.reduce((a, b) => a + b.length, 0); }
}
