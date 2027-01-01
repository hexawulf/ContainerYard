import os from "node:os";
import type Docker from "dockerode";

/** What the check needs to know of the container somebody wants to stop. */
interface Target {
  id: string;
  name?: string;
  labels: Record<string, string>;
}

const SHORT_ID = /^[a-f0-9]{12}$/;

/** Whether a container id is that of the app itself. */
export const isOwnId = (id: string, hostname = os.hostname()) => SHORT_ID.test(hostname) && id.startsWith(hostname);

/**
 * Names the part of ContainerYard a container is, or null for all others. Without
 * the app there is no page to start it again, and without its Redis nobody can
 * sign in. In a container the host name is the short container id.
 */
export async function ownPart(docker: Docker, target: Target, hostname = os.hostname()): Promise<string | null> {
  if (!SHORT_ID.test(hostname)) return null;
  if (isOwnId(target.id, hostname)) return "ContainerYard itself";
  let redisHost: string;
  try {
    redisHost = new URL(process.env.REDIS_URL ?? "").hostname;
  } catch {
    return null;
  }
  const project = target.labels["com.docker.compose.project"];
  if (!redisHost || (target.labels["com.docker.compose.service"] !== redisHost && target.name !== redisHost))
    return null;
  try {
    const own = await docker.getContainer(hostname).inspect();
    return own.Config.Labels?.["com.docker.compose.project"] === project ? "the Redis of ContainerYard" : null;
  } catch {
    return null; // another Docker host
  }
}
