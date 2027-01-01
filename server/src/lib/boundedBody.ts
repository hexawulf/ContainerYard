/**
 * Reads the text of an answer, up to maxBytes. The bytes are counted after fetch
 * unpacked them, so a small compressed answer cannot become a huge one. The
 * signal ends the reading, also when fetch has lost it (see withTimeLimit).
 */
export async function readBoundedText(
  res: Response,
  maxBytes: number,
  tooLarge: () => Error,
  signal: AbortSignal,
): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const stop = () => void reader.cancel(signal.reason).catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted(); // A cancelled read looks like the end of the answer.
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", stop);
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}
