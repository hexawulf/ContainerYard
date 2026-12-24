import bcrypt from "bcrypt";
import { HttpError } from "./httpError";

/** bcrypt runs on libuv's four threads, which also read files and look up names. */
const MAX_PARALLEL = 2;
/** About two seconds of work; whoever comes later is told to try again. */
const MAX_WAITING = 16;

let running = 0;
const waiting: Array<() => void> = [];

/**
 * bcrypt.compare with a limit for the whole process: a flood of logins from many
 * addresses passes every limit per address, and each one costs a core for a
 * quarter of a second.
 */
export async function comparePassword(password: string, hash: string): Promise<boolean> {
  if (running >= MAX_PARALLEL) {
    if (waiting.length >= MAX_WAITING) {
      throw new HttpError("Too many sign-ins at the moment. Please try again in a few seconds.", 503, { expose: true });
    }
    await new Promise<void>((resolve) => waiting.push(resolve)); // takes over a running slot
  } else {
    running++;
  }
  try {
    return await bcrypt.compare(password, hash);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
