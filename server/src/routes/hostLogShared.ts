import type { Request, Response } from "express";

export const REMOTE_POLL_LINES = 200;
const ANCHOR_LINES = 20;

export interface LogQuery {
  tail: number;
  grep?: string;
}

export function parseLogQuery(query: Request["query"]): LogQuery {
  const tail = query.tail ? parseInt(String(query.tail), 10) : 500;
  const grep = query.grep ? String(query.grep).slice(0, 200) : undefined;
  return {
    tail: Number.isNaN(tail) ? 500 : Math.min(Math.max(tail, 1), 5000),
    grep,
  };
}

export function grepFilter(pattern: string | undefined): (line: string) => boolean {
  if (!pattern) return () => true;
  const lower = pattern.toLowerCase();
  return (line) => line.toLowerCase().includes(lower);
}

export function unavailable(res: Response, logName: string, reason: string, message: string) {
  return res.status(200).json({ available: false, reason, message, logName });
}

export function sanitizeSseLine(line: string): string {
  return line.replace(/[\r\n]+/g, " ");
}

function arraysEqualSlice(a: string[], aStart: number, b: string[], bStart: number, len: number): boolean {
  for (let i = 0; i < len; i++) {
    if (a[aStart + i] !== b[bStart + i]) return false;
  }
  return true;
}

/**
 * Diff a polled remote log batch against the previous 20-line overlap anchor.
 * Returns only newly arrived lines, or signals a gap when the anchor was pushed
 * completely out of the polled window.
 */
export function diffPollLines(
  anchor: string[],
  batch: string[],
): { gap: boolean; newLines: string[]; nextAnchor: string[] } {
  if (anchor.length === 0) {
    return {
      gap: false,
      newLines: batch,
      nextAnchor: batch.slice(-ANCHOR_LINES),
    };
  }
  if (batch.length === 0) {
    return { gap: false, newLines: [], nextAnchor: anchor };
  }

  const k = anchor.length;
  // 1. Search backwards for the rightmost full match of the anchor inside batch.
  if (batch.length >= k) {
    for (let i = batch.length - k; i >= 0; i--) {
      if (arraysEqualSlice(batch, i, anchor, 0, k)) {
        const newLines = batch.slice(i + k);
        const nextAnchor = newLines.length > 0 ? [...anchor, ...newLines].slice(-ANCHOR_LINES) : anchor;
        return { gap: false, newLines, nextAnchor };
      }
    }
  }

  // 2. Partial overlap at the top of batch (older lines of anchor rolled off the 200-line window).
  const minOverlap = Math.min(3, k);
  const maxOverlap = Math.min(k - 1, batch.length);
  for (let overlap = maxOverlap; overlap >= minOverlap; overlap--) {
    if (arraysEqualSlice(batch, 0, anchor, k - overlap, overlap)) {
      const newLines = batch.slice(overlap);
      const nextAnchor = newLines.length > 0 ? [...anchor, ...newLines].slice(-ANCHOR_LINES) : anchor;
      return { gap: false, newLines, nextAnchor };
    }
  }

  // 3. No overlap found: emit gap and reset anchor to the new batch tail.
  return {
    gap: true,
    newLines: batch,
    nextAnchor: batch.slice(-ANCHOR_LINES),
  };
}

/** Everything a live-tail (SSE follow) handler needs, shared by the three providers. */
export interface FollowContext {
  req: Request;
  res: Response;
  hostId: string;
  name: string;
  options: LogQuery;
  keep: (line: string) => boolean;
  heartbeatMs: number;
  checkSseSession: (req: Request) => Promise<boolean>;
}
