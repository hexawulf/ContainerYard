import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ApiClient, deleteUser } from "./demo";

/**
 * Playwright global teardown: deletes the throwaway VIEWER user created by
 * global-setup, reusing the saved admin session (no new login, so the login
 * rate limiter is not spent), then removes e2e/.auth/.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const authDir = path.join(__dirname, ".auth");

interface StoredState {
  cookies: Array<{ name: string; value: string }>;
}

export default async function globalTeardown() {
  const adminStatePath = path.join(authDir, "admin.json");
  const credsPath = path.join(authDir, "viewer-creds.json");
  try {
    if (!fs.existsSync(adminStatePath) || !fs.existsSync(credsPath)) return;
    const state = JSON.parse(fs.readFileSync(adminStatePath, "utf-8")) as StoredState;
    const creds = JSON.parse(fs.readFileSync(credsPath, "utf-8")) as { id: string };
    const baseURL = process.env.BASE_URL || "http://127.0.0.1:4173";
    const admin = new ApiClient(baseURL);
    for (const c of state.cookies) admin.cookies.set(c.name, c.value);
    await admin.refreshCsrf();
    await deleteUser(admin, creds.id);
  } finally {
    fs.rmSync(authDir, { recursive: true, force: true });
  }
}
