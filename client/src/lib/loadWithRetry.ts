/**
 * Loads a lazy chunk and tries again after a short wait when the request
 * fails: one dropped request (a network change, a proxy restart) must not
 * leave the page empty. Throws the last error when every try failed.
 */
export async function loadWithRetry<T>(load: () => Promise<T>, waitsMs: readonly number[] = [500, 2000]): Promise<T> {
  for (const wait of waitsMs) {
    try {
      return await load();
    } catch {
      await new Promise((done) => setTimeout(done, wait));
    }
  }
  return load();
}
