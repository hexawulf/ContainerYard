/**
 * Child process for api-docs.test.ts.
 *
 * The parent test must compare docs/API.md against the routes the server
 * really registers. Walking the real router objects requires importing the
 * route modules, and importing them into the test process would pull their
 * (largely untested) handler bodies into the coverage denominator, which
 * measures something this test never does: it reads route metadata, it does
 * not exercise handlers. The walk therefore runs in this child process,
 * spawned by the parent without coverage instrumentation; the child prints
 * the walked routes as JSON and the parent asserts on them.
 *
 * Run directly:  node --import tsx api-docs-child.ts '<mounts JSON>' <serverSrc abs path>
 * The parent imports CHILD_ENTRY from this module (type-checked, and used to
 * locate the script); the entry guard below keeps the walk from running when
 * the module is merely imported.
 */
import "./_testEnv";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const CHILD_ENTRY = "api-docs-child.ts";

export interface Mount {
  prefix: string;
  modulePath: string;
  exportedName: string;
}

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  handle?: { stack?: Layer[] };
}

function walk(router: { stack?: Layer[] }, prefix: string, out: string[]): void {
  for (const layer of router.stack ?? []) {
    if (layer.route) {
      for (const m of Object.keys(layer.route.methods)) {
        if (m !== "_all") out.push(`${m.toUpperCase()} ${prefix}${layer.route.path}`);
      }
    } else if (layer.handle?.stack) {
      // Router mounted without a path prefix (the alert sub-routers).
      walk(layer.handle as { stack?: Layer[] }, prefix, out);
    }
  }
}

async function collectRoutes(mounts: Mount[], serverSrc: string): Promise<string[]> {
  const out: string[] = [];
  for (const m of mounts) {
    const abs = path.resolve(serverSrc, m.modulePath);
    const file = abs.endsWith(".ts") ? abs : `${abs}.ts`;
    const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    const router = mod[m.exportedName] as { stack?: Layer[] } | undefined;
    if (!router || !Array.isArray(router.stack)) {
      throw new Error(
        `${m.modulePath} export ${m.exportedName} is not an express router (no layer stack)`,
      );
    }
    walk(router, m.prefix, out);
  }
  return out;
}

async function main(): Promise<void> {
  const mounts = JSON.parse(process.argv[2]) as Mount[];
  const serverSrc = process.argv[3];
  const routes = await collectRoutes(mounts, serverSrc);
  process.stdout.write(`ROUTES_JSON:${JSON.stringify(routes)}\n`);
}

const invokedDirectly = (process.argv[1] ?? "").endsWith(CHILD_ENTRY);
if (invokedDirectly) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
