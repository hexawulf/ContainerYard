import http from "node:http";
import https from "node:https";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import type { HostConfig } from "../config/hosts";
import { withTimeLimit } from "../lib/timeLimit";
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
/** Names that are remembered of running containers, and of ended ones. */
const MAX_NAMES = 2000;
/** Pause before the list is read again because a name was missing. */
const NAMES_MS = 30_000;

/** The server answers, but not with events: asking again soon is no use. */
export class EventsUnsupported extends Error {}

interface Identity {
  name: string;
  image: string;
}

/** Opens the event stream of the host's cAdvisor. Errors never contain its address: users can read this log. */
export async function openCadvisorEvents(
  host: HostConfig,
  { answerMs = ANSWER_MS, namesMs = NAMES_MS } = {},
): Promise<PassThrough> {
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
  void translate(host, response, out, namesMs)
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
    const fail = (reason: string) => {
      clearTimeout(timer);
      reject(new Error(`cAdvisor events: ${reason}`));
    };
    request.on("error", (error: NodeJS.ErrnoException) =>
      fail(error.code ?? (error.message === "no answer" ? error.message : "request failed")),
    );
    // An answer that changes the protocol (101) ends in "close" alone. After a normal answer this does nothing.
    request.on("close", () => fail("request failed"));
  });
}

/** The names of a host's containers: what runs, and what ended lately, because an "oom" can come after its "stop". */
class Names {
  private readonly running = new Map<string, Identity>();
  private readonly ended = new Map<string, Identity>();

  get(id: string): Identity | undefined {
    return this.running.get(id) ?? this.ended.get(id);
  }

  started(id: string, identity: Identity): void {
    keep(this.running, id, identity);
  }

  stopped(id: string): void {
    const identity = this.running.get(id);
    if (!identity) return;
    this.running.delete(id);
    keep(this.ended, id, identity);
  }
}

function keep(names: Map<string, Identity>, id: string, identity: Identity): void {
  names.delete(id);
  names.set(id, identity);
  if (names.size > MAX_NAMES) names.delete(names.keys().next().value!);
}

async function translate(
  host: HostConfig,
  response: http.IncomingMessage,
  out: PassThrough,
  namesMs: number,
): Promise<void> {
  const service = getCadvisorService(host);
  const names = new Names();
  const readList = async () => {
    const list = await service?.listContainers(host).catch(() => undefined);
    for (const { id, name, image } of list ?? []) names.started(id, { name, image });
    return list !== undefined;
  };
  // A name that is missing now is needed when the container stops, maybe in a month.
  let isMissing = false;
  let isReading = false;
  const readListLater = async () => {
    isMissing = true;
    if (isReading) return;
    isReading = true;
    while (isMissing && !out.destroyed) {
      await sleep(namesMs, undefined, { ref: false });
      isMissing = false; // A name that is missed from here on may not be in this list.
      if (!(await readList())) isMissing = true;
    }
    isReading = false;
  };
  // When the time is over the request ends too: nobody would use the answer.
  const identify = (id: string) =>
    withTimeLimit(NAME_MS, async (signal) => {
      for (const pause of [0, ...NAME_RETRY_MS]) {
        if (pause) await sleep(pause);
        if (signal.aborted) return undefined;
        const identity = await service?.identify(id, signal).catch(() => undefined);
        if (identity) return identity;
      }
      return undefined;
    });
  /** Waits while the hub is busy. Then no more is read from cAdvisor either. */
  const send = async (line: string) => {
    if (out.destroyed || out.write(line)) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        out.off("drain", done);
        out.off("close", done);
        resolve();
      };
      out.on("drain", done);
      out.on("close", done);
    });
  };

  // The questions run side by side, the events stay in order: a "stop" must not pass its "start".
  const waiting: Array<Promise<void>> = [];
  let last: Promise<void> = readList().then((ok) => {
    if (!ok) void readListLater();
  });
  try {
    for await (const line of linesOf(response)) {
      const event = parseLine(line);
      if (!event) continue;
      const { id, action } = event;
      const receivedAt = Date.now();
      const isNeeded = action === "start" || (action === "oom" && !names.get(id));
      const answer = isNeeded ? identify(id) : undefined;
      last = last.then(async () => {
        const identity = await answer;
        if (identity) names.started(id, identity);
        else if (action === "start" && !names.get(id)) void readListLater();
        const attributes = names.get(id) ?? { name: shortId(id) };
        if (action === "stop") names.stopped(id);
        await send(
          `${JSON.stringify({ Type: "container", Action: action, Actor: { ID: id, Attributes: attributes }, receivedAt })}\n`,
        );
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
