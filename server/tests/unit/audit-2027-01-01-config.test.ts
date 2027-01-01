/** Findings of the audit of 2027-01-01 in the configuration, the sign-in and the log text. */
import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRemoteHostsEnv } from "../../src/config/remoteHosts";
import { validateWebhookUrl } from "../../src/lib/safeWebhook";
import { scrubUrlCredentials } from "../../src/lib/scrubUrl";
import { verifyFirebaseLogin } from "../../src/services/firebaseAuth";

test("WEB-001: only a fresh Google sign-in counts, not a token that was renewed later", async () => {
  const env = {
    FIREBASE_ENABLED: "true",
    FIREBASE_PROJECT_ID: "p",
    FIREBASE_CLIENT_API_KEY: "public",
    FIREBASE_CLIENT_AUTH_DOMAIN: "p.firebaseapp.com",
    FIREBASE_CLIENT_APP_ID: "1:1:web:1",
    FIREBASE_ALLOWED_EMAILS: "admin@example.invalid",
  } as unknown as NodeJS.ProcessEnv;
  const signIn = (auth_time: unknown) =>
    verifyFirebaseLogin("token", env, (async () => ({
      email: "admin@example.invalid",
      email_verified: true,
      uid: "u",
      iat: Date.now() / 1000,
      auth_time,
      firebase: { sign_in_provider: "google.com" },
    })) as never);
  const now = Date.now() / 1000;
  for (const stale of [now - 301, now - 90 * 86_400, undefined, "now"]) {
    await assert.rejects(signIn(stale), { status: 401, code: "stale_sign_in" }, String(stale));
  }
  assert.equal((await signIn(now - 60)).email, "admin@example.invalid");
});

test("AUTHZ-001: credentials in the address of a remote host are left out, with a warning that does not repeat them", () => {
  const warnings: string[] = [];
  const [host] = parseRemoteHostsEnv(
    JSON.stringify([
      {
        id: "a",
        name: "A",
        cadvisorUrl: "http://us3r:pa55@cadvisor.example:8080/x",
        dozzleUrl: "https://us3r:pa55@dozzle.example/base",
      },
    ]),
    "local",
    (m) => warnings.push(m),
  );
  assert.equal(host.cadvisorUrl, "http://cadvisor.example:8080/x");
  assert.equal(host.dozzleUrl, "https://dozzle.example/base");
  assert.equal(warnings.length, 2);
  assert.doesNotMatch(warnings.join(), /us3r|pa55|example/);
  const [plain] = parseRemoteHostsEnv(
    '[{"id":"a","name":"A","cadvisorUrl":"http://cadvisor.example:8080"}]',
    "local",
    (m) => warnings.push(m),
  );
  assert.deepEqual(
    [plain.cadvisorUrl, plain.dozzleUrl, warnings.length],
    ["http://cadvisor.example:8080", undefined, 2],
    "others stay as they are",
  );
});

test("SECRETS-001: a password with @ leaves nothing in the log", () => {
  assert.equal(
    scrubUrlCredentials("at http://u:one@two@three@c.example:8080/x failed"),
    "at http://c.example:8080/x failed",
  );
  assert.equal(
    scrubUrlCredentials("see https://h.example/@scope/pkg and a@b.example"),
    "see https://h.example/@scope/pkg and a@b.example",
  );
  const start = performance.now();
  scrubUrlCredentials("a://".repeat(50_000));
  scrubUrlCredentials(`a://${"@".repeat(200_000)}`);
  assert.ok(performance.now() - start < 500);
});

test("WEB-004: addresses of cloud platforms are refused, also when private ones are allowed", () => {
  const before = process.env.WEBHOOK_ALLOW_PRIVATE;
  try {
    for (const allow of ["false", "true"]) {
      process.env.WEBHOOK_ALLOW_PRIVATE = allow;
      for (const host of ["168.63.129.16", "[fd00:ec2::23]", "[fd00:ec2::253]", "[fd00:ec2::254]"]) {
        assert.throws(() => validateWebhookUrl(`http://${host}/`), host);
      }
    }
    assert.doesNotThrow(() => validateWebhookUrl("https://168.63.129.17/"));
  } finally {
    if (before === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE;
    else process.env.WEBHOOK_ALLOW_PRIVATE = before;
  }
});
