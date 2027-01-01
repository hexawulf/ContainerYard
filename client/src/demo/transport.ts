// client/src/demo/transport.ts
// The demo transport plugged into lib/transport.ts via installDemo(). With it
// installed nothing falls through to the network, whatever the address is:
// every fetch is answered by answer(), every stream by the demo's streams,
// and "open or download" saves the demo's answer as a file.

import { answer } from "./endpoints";

/** Introspection for the E2E tests: how many API answers the demo gave. */
export const demoAnswerStats = { answers: 0 };
import { openEventStream, openLogStream, type DemoEnv } from "./streams";
import type { DemoTransport } from "@/lib/transport";

export type { DemoEnv };

export function createDemoTransport(env: DemoEnv): DemoTransport {
  const call = (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown;
    if (typeof init?.body === "string" && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    demoAnswerStats.answers += 1;
    const r = answer(env.world, env.now(), method, url, body);
    const headers = new Headers({ "content-type": r.contentType ?? "application/json; charset=utf-8" });
    for (const [k, v] of Object.entries(r.headers ?? {})) headers.set(k, v);
    const text = r.json !== undefined ? JSON.stringify(r.json) : (r.text ?? "");
    return new Response(text, { status: r.status, headers });
  };

  return {
    fetch: async (url: string, init?: RequestInit) => call(url, init),
    openStream: (url: string) => {
      if (url.includes("/events/stream")) return openEventStream(env, url) as unknown as EventSource;
      return openLogStream(env, url) as unknown as EventSource;
    },
    openOrDownload: (url: string, opts?: { downloadName?: string }) => {
      void Promise.resolve(call(url, { method: "GET", credentials: "include" }))
        .then(async (res) => res.blob())
        .then((blob) => {
          const name =
            opts?.downloadName ??
            `${new URL(url, "https://demo.invalid").pathname.split("/").filter(Boolean).pop() ?? "download"}.txt`;
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = blobUrl;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(blobUrl);
        })
        .catch(() => {
          /* a demo download never touches the network; on a demo 404 nothing happens */
        });
    },
  };
}
