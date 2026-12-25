import http from "node:http";
import https from "node:https";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import type { HostConfig } from "../config/hosts";
import { getCadvisorService, isDockerContainerPath } from "./cadvisor";

/**
 * Container events of a host without a Docker socket, from cAdvisor's own
 * event stream, as lines in the form of Docker's events.
 *
 * cAdvisor says that a container's cgroup came or went, or that the kernel
 * killed a process because memory ran out. It does not say why a container
 * ended (its exit code is -1 even after a crash), and it knows nothing of health checks,
 * pauses or `docker restart`. So the end is a "stop" without an exit code, and
 * never a "die", which would say that the reason is known.
 */

const EVENTS_PATH =
  "/api/v1.3/events?stream=true&subcontainers=true&creation_events=true&deletion_events=true&oom_kill_events=true";

/** cAdvisor's event types. One kill sends "oom" and "oomKill": the second names the container that lost the process. */
const ACTIONS = new Map([
  ["containerCreation", "start"],
  ["containerDeletion", "stop"],
  ["oomKill", "oom"],
]);

const ANSWER_MS = 10_000;
/** A name is worth a short wait: the events after it wait too. */
const NAME_MS = 3_000;
/** cAdvisor can send the event some milliseconds before it answers questions about the container. */
const NAME_RETRY_MS = [100, 300];
/** Events that may wait for a name at the same time. */
const MAX_WAITING = 50;
const KEEP_ALIVE_MS = 30_000;
const MAX_LINE = 64 * 1024;
const MAX_PATH = 255;
/** Containers whose name is remembered for their "stop", when cAdvisor no longer knows them. */
const MAX_NAMES = 2000;

/** The server answers, but not with events: asking again soon is no use. */
export class EventsUnsupported extends Error {}

interface Identity {
  name: string;
  image: string;
}

/** Opens the event stream of the host's cAdvisor. Errors never contain its address: users can read this log. */
export async function openCadvisorEvents(host: HostConfig, { answerMs = ANSWER_MS } = {}): Promise<PassThrough> {
  const response = await requestEvents(host.cadvisorUrl!.trim().replace(/\/+$/, "") + EVENTS_PATH, answerMs);
  const status = response.statusCode ?? 0;
  if (status !== 200) {
    response.destroy();
    const message = `cAdvisor answered ${status}`;
    throw status >= 300 && (status < 500 || status === 501) && status !== 408 && status !== 429
      ? new EventsUnsupported(message)
      : new Error(message);
  }
  const out = new PassThrough();
  out.on("close", () => response.destroy());
  void translate(host, response, out)
    .catch(() => undefined) // The connection broke: for the hub that is an end like any other.
    .finally(() => out.end());
  return out;
}

/** http.get and not fetch: fetch ends an answer that is silent for five minutes. It also follows no redirects. */
function requestEvents(url: string, answerMs: number): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = (url.startsWith("https:") ? https : http).get(url, { agent: false }, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
    const timer = setTimeout(() => request.destroy(new Error("no answer")), answerMs);
    // Without this, a host that lost its power looks like a quiet one.
    request.on("socket", (socket) => socket.setKeepAlive(true, KEEP_ALIVE_MS));
    request.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(`cAdvisor events: ${error.code ?? (error.message === "no answer" ? error.message : "request failed")}`));
    });
  });
}

async function translate(host: HostConfig, response: http.IncomingMessage, out: PassThrough): Promise<void> {
  const service = getCadvisorService(host);
  const names = new Map<string, Identity>();
  const remember = (id: string, identity: Identity) => {
    names.delete(id);
    names.set(id, identity);
    if (names.size > MAX_NAMES) names.delete(names.keys().next().value!);
  };
  const running = await service?.listContainers(host).catch(() => []);
  for (const { id, name, image } of running ?? []) remember(id, { name, image });

  const identify = async (id: string) => {
    for (const pause of [0, ...NAME_RETRY_MS]) {
      if (pause) await sleep(pause);
      const identity = await service?.identify(id).catch(() => undefined);
      if (identity) return identity;
    }
    return undefined;
  };

  // The questions run side by side, the events stay in order: a "stop" must not pass its "start".
  const waiting: Array<Promise<void>> = [];
  let last = Promise.resolve();
  try {
    for await (const line of linesOf(response)) {
      const event = parseLine(line);
      if (!event) continue;
      const answer = event.action === "start" ? Promise.race([identify(event.id), sleep(NAME_MS, undefined, { ref: false })]) : undefined;
      last = last.then(async () => {
        const identity = await answer;
        if (identity) remember(event.id, identity);
        const attributes = names.get(event.id) ?? { name: shortId(event.id) };
        out.write(`${JSON.stringify({ Type: "container", Action: event.action, Actor: { ID: event.id, Attributes: attributes } })}\n`);
      });
      waiting.push(last);
      if (waiting.length > MAX_WAITING) await waiting.shift();
    }
  } finally {
    // Also when the connection broke: these events have arrived.
    await last;
  }
}

async function* linesOf(response: http.IncomingMessage): AsyncGenerator<string> {
  response.setEncoding("utf8");
  let buffer = "";
  let skip = false;
  for await (const chunk of response as AsyncIterable<string>) {
    const parts = (buffer + chunk).split("\n");
    buffer = parts.pop()!;
    for (const line of parts) {
      if (!skip && line.length <= MAX_LINE) yield line;
      skip = false;
    }
    if (buffer.length > MAX_LINE) {
      buffer = "";
      skip = true;
    }
  }
}

function parseLine(line: string): { id: string; action: string } | null {
  let raw: { container_name?: unknown; event_type?: unknown } | null;
  try {
    raw = JSON.parse(line) as typeof raw;
  } catch {
    return null;
  }
  const id = raw?.container_name;
  const action = ACTIONS.get(String(raw?.event_type));
  if (!action || typeof id !== "string" || id.length > MAX_PATH || !isDockerContainerPath(id)) return null;
  return { id, action };
}

const shortId = (path: string) => /[0-9a-f]{64}/i.exec(path)![0].slice(0, 12);
