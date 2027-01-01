import { acquireSseStreamSlot, isClientGone, writeSse } from "../lib/sseGuard";
import { HostLogSourceError, type HostLogProvider } from "../services/hostLogs";
import { REMOTE_POLL_LINES, diffPollLines, sanitizeSseLine, type FollowContext } from "./hostLogShared";

/** Live tail of a remote PiDeck agent: poll with a 20-line overlap anchor. */
export async function followRemoteAgent(
  ctx: FollowContext,
  provider: HostLogProvider,
  remotePollMs: number,
): Promise<void> {
  const { req, res, name, options, heartbeatMs, checkSseSession } = ctx;
  const userKey = req.session?.user?.id || req.ip || "anon";
  if (isClientGone(req, res)) return;
  const releaseSlot = acquireSseStreamSlot(userKey);
  if (!releaseSlot) {
    res.status(429).json({ message: "Too many concurrent log streams" });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  let closed = false;
  let anchor: string[] = [];
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  const closeStream = () => {
    if (closed) return;
    closed = true;
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    clearInterval(heartbeat);
    releaseSlot();
    if (!res.writableEnded) {
      res.end();
    }
  };

  const heartbeat = setInterval(() => {
    void checkSseSession(req).then((valid) => {
      if (!valid) {
        closeStream();
        return;
      }
      if (!res.writableEnded) writeSse(res, ":heartbeat\n\n");
    });
  }, heartbeatMs);

  res.on("close", closeStream);

  const scheduleNext = () => {
    if (closed) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void runPoll();
    }, remotePollMs);
  };

  const runPoll = async () => {
    if (closed) return;
    try {
      const result = await provider.tail(name, {
        lines: REMOTE_POLL_LINES,
        grep: options.grep,
      });
      if (closed || res.writableEnded) return;
      const isFirstPoll = anchor.length === 0;
      const diff = diffPollLines(anchor, result.lines);
      anchor = diff.nextAnchor;
      const { gap } = diff;
      // The first poll fetches REMOTE_POLL_LINES to seed the anchor; send
      // only the last ?tail= lines of it, like the local `tail -n N -F`.
      const newLines = isFirstPoll ? diff.newLines.slice(-Math.min(options.tail, 500)) : diff.newLines;
      if (gap) {
        writeSse(
          res,
          `event: gap\ndata: ${JSON.stringify({ message: "Some log lines were skipped between polls" })}\n\n`,
        );
      }
      for (const line of newLines) {
        if (closed || res.writableEnded) break;
        writeSse(res, `event: line\ndata: ${sanitizeSseLine(line)}\n\n`);
      }
      scheduleNext();
    } catch (err) {
      if (!closed && !res.writableEnded) {
        const msg = err instanceof HostLogSourceError ? err.message : "Failed to poll remote log agent";
        const reason = err instanceof HostLogSourceError ? err.reason : "agent_unreachable";
        writeSse(res, `event: error\ndata: ${JSON.stringify({ message: msg, reason })}\n\n`);
      }
      closeStream();
    }
  };

  void runPoll();
}
