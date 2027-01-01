import { HttpError } from "./httpError";

/** Lets a few tasks run at once. The others wait in line, and the line is limited too. */
export class Gate {
  private running = 0;
  private readonly line: Array<() => void> = [];

  constructor(
    private readonly atOnce: number,
    private readonly inLine: number,
  ) {}

  /** The signal ends the wait. Ending the task itself is up to the task. */
  async run<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    if (this.running < this.atOnce) this.running++;
    else await this.wait(signal);
    try {
      return await task();
    } finally {
      // The place goes straight to the next one, so nobody can slip in between.
      const next = this.line.shift();
      if (next) next();
      else this.running--;
    }
  }

  private wait(signal: AbortSignal): Promise<void> {
    if (this.line.length >= this.inLine) throw new HttpError("Too many requests wait for this host", 503);
    return new Promise((resolve, reject) => {
      const leave = () => {
        this.line.splice(this.line.indexOf(enter), 1);
        reject(signal.reason as Error);
      };
      const enter = () => {
        signal.removeEventListener("abort", leave);
        resolve();
      };
      this.line.push(enter);
      signal.addEventListener("abort", leave, { once: true });
    });
  }
}
