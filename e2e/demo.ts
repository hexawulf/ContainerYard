import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { expect, type BrowserContext, type Page } from "@playwright/test";

/**
 * Shared helpers for the E2E specs that run against the demo workload
 * (e2e/demo-compose.yml). The workload is found through the OCI annotation
 * org.opencontainers.image.title=containeryard-demo via the app's own API, so
 * neither the compose project name nor the derived container names are
 * hard-coded here. The OCI label family keeps its values visible to the
 * VIEWER role, so viewer specs can find the workload too.
 *
 * Sessions are shared per run via e2e/global-setup.ts (storage states under
 * e2e/.auth/): the login rate limiter allows only 10 logins per 15 minutes
 * per client, so specs must not log in per test.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const DEMO_LABEL = "org.opencontainers.image.title";

export interface DemoContainer {
  id: string;
  name: string;
  state: string;
  service: string;
}

export interface DockerHost {
  id: string;
  demo: DemoContainer[];
}

interface HostRow {
  id: string;
  provider: string;
}

interface ContainerRow {
  id: string;
  name: string;
  state: string;
  labels?: Record<string, string>;
}

/** Minimal cookie-jar API client for setup/teardown calls. */
export class ApiClient {
  cookies = new Map<string, string>();
  csrf = "";

  constructor(private baseUrl: string) {}

  async req(urlPath: string, init: RequestInit & { json?: unknown } = {}) {
    const headers = new Headers(init.headers);
    headers.set("X-Forwarded-Proto", "https");
    if (this.cookies.size) {
      headers.set(
        "Cookie",
        Array.from(this.cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
      );
    }
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(init.json);
    }
    const res = await fetch(this.baseUrl + urlPath, { ...init, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  }

  async refreshCsrf() {
    const res = await this.req("/api/auth/csrf");
    const data = (await res.json()) as { csrfToken: string };
    this.csrf = data.csrfToken;
  }

  mutate(urlPath: string, method: string, json?: unknown) {
    return this.req(urlPath, {
      method,
      json,
      headers: this.csrf ? { "x-csrf-token": this.csrf } : {},
    });
  }

  async login(email: string, password: string): Promise<number> {
    await this.refreshCsrf();
    const res = await this.mutate("/api/auth/login", "POST", { email, password });
    await this.refreshCsrf();
    return res.status;
  }
}

export function toContextCookies(
  cookies: Map<string, string>,
  baseUrl: string,
): Parameters<BrowserContext["addCookies"]>[0] {
  const parsed = new URL(baseUrl);
  return Array.from(cookies.entries()).map(([name, value]) => ({
    name,
    value,
    domain: parsed.hostname,
    path: "/",
    httpOnly: true,
    secure: name.startsWith("__Secure-") || name.startsWith("__Host-") || parsed.protocol === "https:",
    sameSite: "Lax" as const,
  }));
}

/** Reads the Docker host and its demo-workload containers through the page session. */
async function dockerHostWithDemo(page: Page): Promise<DockerHost> {
  return page.evaluate(async (label) => {
    const hosts = (await (await fetch("/api/hosts")).json()) as HostRow[];
    const host = hosts.find((h) => h.provider === "DOCKER");
    if (!host) throw new Error("no DOCKER provider host");
    const list = (await (
      await fetch(`/api/hosts/${encodeURIComponent(host.id)}/containers`)
    ).json()) as ContainerRow[];
    const demo = list
      .filter((c) => c.labels?.[label] === "containeryard-demo")
      .map((c) => ({
        id: c.id,
        name: c.name,
        state: c.state,
        service: c.labels?.["com.docker.compose.service"] ?? "",
      }));
    return { id: host.id, demo };
  }, DEMO_LABEL);
}

/** Waits (state-based, no fixed sleeps) until exactly the expected demo services appear. */
export async function waitForDemo(page: Page, services: string[], timeout = 60000): Promise<DockerHost> {
  let last: DockerHost = { id: "", demo: [] };
  await expect
    .poll(
      async () => {
        last = await dockerHostWithDemo(page);
        return last.demo
          .map((c) => c.service)
          .sort()
          .join(",");
      },
      { timeout, message: `demo workload services present: ${[...services].sort().join(", ")}` },
    )
    .toBe([...services].sort().join(","));
  return last;
}

/** All container names on the Docker host (demo workload plus everything else). */
export async function allContainerNames(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const hosts = (await (await fetch("/api/hosts")).json()) as HostRow[];
    const host = hosts.find((h) => h.provider === "DOCKER");
    if (!host) throw new Error("no DOCKER provider host");
    const list = (await (
      await fetch(`/api/hosts/${encodeURIComponent(host.id)}/containers`)
    ).json()) as ContainerRow[];
    return list.map((c) => c.name);
  });
}

export function demoByService(host: DockerHost, service: string): DemoContainer {
  const found = host.demo.find((c) => c.service === service);
  if (!found) throw new Error(`demo service ${service} not found`);
  return found;
}

/** Creates a throwaway VIEWER user and returns its credentials + id. */
export async function createViewer(baseURL: string, admin: ApiClient) {
  const email = `e2e-viewer-${Date.now()}@example.invalid`;
  const password = `E2eVwr_${Math.random().toString(36).slice(2)}!1`;
  const res = await admin.mutate("/api/users", "POST", { email, role: "VIEWER", password });
  if (res.status !== 201) throw new Error(`create viewer failed: ${res.status}`);
  const body = (await res.json()) as { id: string };
  return { email, password, id: body.id };
}

export async function deleteUser(admin: ApiClient, id: string) {
  await admin.mutate(`/api/users/${id}`, "DELETE");
}

/**
 * Opens the action menu of one container row. The menu closes on every scroll,
 * and a click scrolls its target into view first: on a slow machine that late
 * scroll event closes the menu again. So scroll first, let the event pass (it
 * is sent before the next frame), and then click.
 */
export async function openRowMenu(page: Page, name: string) {
  const button = page.getByRole("button", { name: `Actions for ${name}`, exact: true });
  await button.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await button.click();
}

/** True when the page has no horizontal overflow. */
export async function noHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - doc.clientWidth <= 0;
  });
}
