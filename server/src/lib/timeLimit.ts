/**
 * Runs a task with a signal that fires after `ms`, or when `outer` fires.
 *
 * Not AbortSignal.timeout or AbortSignal.any: Node 22 can collect such a signal
 * as garbage while a request still waits for it, and then it never fires. Here
 * the timer holds the signal until the task is done.
 *
 * Give the signal to fetch and to readBoundedText. fetch alone is not enough:
 * once the headers are there, it can lose the signal in the same way.
 */
export async function withTimeLimit<T>(
  ms: number,
  task: (signal: AbortSignal) => Promise<T>,
  outer?: AbortSignal,
): Promise<T> {
  outer?.throwIfAborted();
  const end = new AbortController();
  const timer = setTimeout(() => end.abort(new DOMException("The time is over", "TimeoutError")), ms);
  const leave = () => end.abort(outer!.reason);
  outer?.addEventListener("abort", leave, { once: true });
  try {
    return await task(end.signal);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", leave);
  }
}
