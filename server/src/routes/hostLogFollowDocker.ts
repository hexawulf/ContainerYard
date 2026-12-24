import { acquireSseStreamSlot, isClientGone, writeSse } from "../lib/sseGuard";
import { streamContainerLogs } from "../services/docker";
import type { LocalDockerTarget } from "../services/hostLogs";
import { sanitizeSseLine, type FollowContext } from "./hostLogShared";

/** Live tail of the local self-container (`cy_app`) through the Docker socket. */
export async function followLocalDocker(ctx: FollowContext, dockerTarget: LocalDockerTarget): Promise<void> {
  const { req, res, hostId, options, heartbeatMs, checkSseSession } = ctx;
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
  let stopDockerStream: (() => void) | null = null;
  const closeStream = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    releaseSlot();
    stopDockerStream?.();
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

  try {
    stopDockerStream = await streamContainerLogs(
      {
        id: hostId,
        name: hostId,
        provider: "DOCKER",
        nodeLabel: hostId,
        docker: { socketPath: dockerTarget.socketPath },
      },
      dockerTarget.containerId,
      { tail: Math.min(options.tail, 500), grep: options.grep, stdout: true, stderr: true },
      (line) => {
        if (!closed && !res.writableEnded) {
          writeSse(res, `event: line\ndata: ${sanitizeSseLine(line)}\n\n`);
        }
      },
      (err) => {
        if (!closed && !res.writableEnded) {
          writeSse(res, `event: error\ndata: ${JSON.stringify({ message: err.message })}\n\n`);
        }
        closeStream();
      },
      closeStream,
    );
    if (closed) {
      stopDockerStream();
    }
  } catch (err) {
    if (!closed && !res.writableEnded) {
      const msg = err instanceof Error ? err.message : "Stream error";
      writeSse(res, `event: error\ndata: ${JSON.stringify({ message: msg })}\n\n`);
    }
    closeStream();
  }
}
