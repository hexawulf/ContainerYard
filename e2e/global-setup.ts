import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { ApiClient, createViewer, toContextCookies } from "./demo";

/**
 * Playwright global setup: logs in ONCE as the stack admin and once as a
 * throwaway VIEWER, and saves both sessions as storage states under
 * e2e/.auth/ (gitignored). The login rate limiter allows 10 logins per 15
 * minutes per client, so the specs must share sessions instead of logging in
 * per test.
 *
 * Credentials come from the environment or the .env file CI writes before
 * starting the stack.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const baseURL = process.env.BASE_URL || "http://127.0.0.1:4173";
const authDir = path.join(__dirname, ".auth");

export default async function globalSetup() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD must be set (env or .env)");
  }
  fs.mkdirSync(authDir, { recursive: true });

  const admin = new ApiClient(baseURL);
  const status = await admin.login(email, password);
  if (status !== 200) throw new Error(`admin login failed: ${status}`);
  fs.writeFileSync(
    path.join(authDir, "admin.json"),
    JSON.stringify({ cookies: toContextCookies(admin.cookies, baseURL), origins: [] }, null, 2),
  );

  const viewer = await createViewer(baseURL, admin);
  const viewerClient = new ApiClient(baseURL);
  const viewerStatus = await viewerClient.login(viewer.email, viewer.password);
  if (viewerStatus !== 200) throw new Error(`viewer login failed: ${viewerStatus}`);
  fs.writeFileSync(
    path.join(authDir, "viewer.json"),
    JSON.stringify({ cookies: toContextCookies(viewerClient.cookies, baseURL), origins: [] }, null, 2),
  );
  fs.writeFileSync(path.join(authDir, "viewer-creds.json"), JSON.stringify(viewer, null, 2));
}
