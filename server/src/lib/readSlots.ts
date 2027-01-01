import type { NextFunction, Request, RequestHandler, Response } from "express";
import { isClientGone } from "./sseGuard";

/** A handler that reads a lot for its answer. The signal fires when the client leaves: nobody needs the rest then. */
type ReadHandler = (req: Request, res: Response, next: NextFunction, signal: AbortSignal) => unknown;

interface Limits {
  /** Reads of one user at a time. */
  perUser: number;
  /** Reads of all users together. */
  total: number;
  message: string;
}

/**
 * Limits how many reads run at once. A slot is free again when the handler has
 * ended AND the answer is closed. One of them is not enough: a client that
 * leaves does not end the read, and a finished read can still wait in memory
 * for a slow client.
 */
export function readSlots({ perUser, total, message }: Limits): (handler: ReadHandler) => RequestHandler {
  const open = new Map<string, number>();
  let all = 0;
  return (handler) => async (req, res, next) => {
    // Left while the session was checked: "close" is over, so nothing would free the slot.
    if (isClientGone(req, res)) return;
    const key = req.session?.user?.id ?? req.ip ?? "anon";
    const mine = open.get(key) ?? 0;
    if (mine >= perUser || all >= total) {
      res.status(429).json({ message });
      return;
    }
    open.set(key, mine + 1);
    all++;
    const left = new AbortController();
    const closed = new Promise<void>((resolve) => {
      res.once("close", () => {
        left.abort();
        resolve();
      });
    });
    try {
      // After an abort there is nobody to answer, and the error is only the abort itself.
      await handler(req, res, (error?: unknown) => void (left.signal.aborted || next(error)), left.signal);
    } catch (error) {
      if (!left.signal.aborted) next(error);
    }
    await closed;
    all--;
    const rest = (open.get(key) ?? 1) - 1;
    if (rest > 0) open.set(key, rest);
    else open.delete(key);
  };
}

/** Log answers. Each can hold several megabytes until it is read. */
export const logReadSlot = readSlots({
  perUser: 4,
  total: 12,
  message: "Too many log requests at once. Please try again in a moment.",
});

/** Long metrics reads. They share the one database connection with everything else. */
export const metricsReadSlot = readSlots({
  perUser: 2,
  total: 4,
  message: "Too many metrics requests at once. Please try again in a moment.",
});
