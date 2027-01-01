/** What a viewer and an admin get from the two routes with container events. */
import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { HubNotice } from "../../src/services/dockerEvents";
import { appAs, listen, until, withPatched, type TestUser } from "./_http";

const row = (id: number, action: string, attributes: Record<string, string> | null) => ({
  id,
  hostId: "local",
  containerId: "c1",
  containerName: "web",
  action,
  attributes: attributes && JSON.stringify(attributes),
  createdAt: new Date("2026-12-25T10:00:00Z"),
});
const ROWS = [
  row(1, "die", {
    name: "web",
    image: "registry.example/web:1",
    exitCode: "137",
    "com.docker.compose.project": "shop",
  }),
  row(2, "kill", { name: "web", signal: "9" }),
  row(3, "start", { name: "web", exitCode: "s3cret" }),
  row(4, "die", { exitCode: "s3cret" }),
  row(5, "stop", null),
];
const H = "[hidden]";
const FOR_VIEWER = [
  { name: H, image: H, exitCode: "137", "com.docker.compose.project": "shop" },
  { name: H, signal: "9" },
  { name: H, exitCode: H },
  { exitCode: H },
  null,
];
const FOR_ADMIN = ROWS.map((r) => (r.attributes ? (JSON.parse(r.attributes) as unknown) : null));

async function urlFor(role: TestUser["role"]) {
  const { default: events } = await import("../../src/routes/events");
  const app = appAs({ id: role, role });
  app.use("/api/hosts", events);
  return `${await listen(app)}/api/hosts/local/events`;
}

for (const [role, expected] of [
  ["VIEWER", FOR_VIEWER],
  ["ADMIN", FOR_ADMIN],
] as const) {
  test(`${role}: the list and the live stream say the same about how a container ended`, async () => {
    const { prisma } = await import("../../src/db/client");
    const { dockerEventsHub } = await import("../../src/services/dockerEvents");
    assert.ok(prisma);
    const url = await urlFor(role);
    await withPatched(prisma.containerEvent, { findMany: async () => ROWS }, async () => {
      const list = (await (await fetch(url)).json()) as Array<{ attributes: unknown }>;
      assert.deepEqual(
        list.map((e) => e.attributes),
        expected,
      );
    });

    let tell: ((notice: HubNotice) => void) | undefined;
    const subscribe = (_host: string, listener: typeof tell) => ((tell = listener), () => undefined);
    await withPatched(dockerEventsHub, { subscribe, isConnected: () => true }, async () => {
      const stop = new AbortController();
      const res = await fetch(`${url}/stream`, { signal: stop.signal });
      await until(() => tell !== undefined, "the subscription");
      ROWS.forEach((event) => tell?.({ type: "event", event }));
      let text = "";
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      while ((text.match(/event: event/g) ?? []).length < ROWS.length || !text.endsWith("\n\n"))
        text += (await reader.read()).value ?? "";
      stop.abort();
      const sent = Array.from(
        text.matchAll(/event: event\ndata: (.+)/g),
        (m) => (JSON.parse(m[1]) as { attributes: unknown }).attributes,
      );
      assert.deepEqual(sent, expected);
    });
  });
}
