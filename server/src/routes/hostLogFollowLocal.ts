import { spawn } from "child_process";
import { LineSplitter } from "../lib/lineSplitter";
import { acquireSseStreamSlot, isClientGone, writeSse } from "../lib/sseGuard";
import { sanitizeSseLine, type FollowContext } from "./hostLogShared";

/** Live tail of a local log file via `tail -F`, as Server-Sent Events.
 *  The caller has already checked that the file is readable. */
export async function followLocalFile(ctx: FollowContext, localFile: string): Promise<void> {
  const { req, res, options, keep, heartbeatMs, checkSseSession } = ctx;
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
  const child = spawn("tail", ["-n", String(Math.min(options.tail, 500)), "-F", "--", localFile]);
  let closed = false;
  const closeStream = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    releaseSlot();
    child.kill("SIGTERM");
    if (!res.writableEnded) {
      res.end();
    }
  };
  const splitter = new LineSplitter();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text: string) => {
    for (const line of splitter.push(text)) {
      if (line && keep(line) && !res.writableEnded) {
        writeSse(res, `event: line\ndata: ${sanitizeSseLine(line)}\n\n`);
      }
    }
  });
  child.on("error", (err) => {
    if (!res.writableEnded) {
      writeSse(res, `event: error\ndata: ${JSON.stringify({ message: err.message })}\n\n`);
    }
    closeStream();
  });
  child.on("exit", () => {
    closeStream();
  });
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
}
