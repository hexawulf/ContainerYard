import type { RequestHandler } from "express";
import { isClientGone } from "./sseGuard";

/** Log answers one user may have open at a time, and all users together. Each can hold several megabytes until it is read. */
const PER_USER = 4;
const TOTAL = 12;

const open = new Map<string, number>();
let total = 0;

/** Holds a slot until the answer is sent or the client leaves. */
export const logReadSlot: RequestHandler = (req, res, next) => {
  // Left while the session was checked: "close" is over, so nothing would free the slot.
  if (isClientGone(req, res)) return;
  const key = req.session?.user?.id ?? req.ip ?? "anon";
  const mine = open.get(key) ?? 0;
  if (mine >= PER_USER || total >= TOTAL) {
    res.status(429).json({ message: "Too many log requests at once. Please try again in a moment." });
    return;
  }
  open.set(key, mine + 1);
  total++;
  res.once("close", () => {
    total--;
    const left = (open.get(key) ?? 1) - 1;
    if (left > 0) open.set(key, left);
    else open.delete(key);
  });
  next();
};
