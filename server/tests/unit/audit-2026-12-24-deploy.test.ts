/** Findings of the audit of 2026-12-24 in the image, the Compose files, the workflows and the deploy script. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deploy, digest, read, root, stub, temp } from "./_deploy";

/** A pattern of .dockerignore as a regular expression, by Docker's rules. */
function dockerPattern(pattern: string): RegExp {
  const text = pattern
    .replace(/[.+^$()|[\]{}]/g, "\\$&")
    .replace(/\*\*\//g, "\0")
    .replace(/\*/g, "[^/]*")
    .replaceAll("\0", "(?:.*/)?");
  return new RegExp(`^${text}(?:/|$)`);
}

describe("image", () => {
  test("DEPS-001: every stage starts from a pinned image, written where Dependabot reads it", () => {
    const from = Array.from(read("Dockerfile").matchAll(/^FROM (?:--platform=\S+ )?(\S+)/gm), (m) => m[1]);
    assert.equal(from.length, 3);
    assert.match(from[0], /^node:22-bookworm-slim@sha256:[0-9a-f]{64}$/);
    assert.equal(from[1], from[0], "the stages that build use the same Node image");
    assert.match(from[2], /^gcr\.io\/distroless\/nodejs22-debian13:nonroot@sha256:[0-9a-f]{64}$/);
  });

  test("CICD-001: a failed step of the dependency stage fails the build", () => {
    const text = read("Dockerfile");
    const run = text.slice(text.indexOf("RUN npm ci --omit=dev") + 4, text.indexOf("# --- Stage 3"));
    const dir = temp();
    const bin = path.join(dir, "bin");
    const prisma = path.join(dir, "node_modules/.bin");
    for (const d of [bin, prisma]) fs.mkdirSync(d, { recursive: true });
    for (const name of ["npm", "node", "rm", "find"]) stub(bin, name, `[ "$FAIL" != ${name} ]`);
    stub(prisma, "prisma", '[ "$FAIL" != prisma ]');
    const code = (FAIL: string) => spawnSync("/bin/sh", ["-fc", run], { cwd: dir, env: { PATH: bin, FAIL } }).status;
    assert.equal(code("nothing"), 0);
    assert.equal(code("find"), 0, "the clean-up may fail");
    for (const name of ["npm", "node", "prisma"]) assert.notEqual(code(name), 0, name);
  });

  test("CONTAINERS-008: the Prisma command does not ask for updates at every start", () => {
    assert.match(read("Dockerfile"), /CHECKPOINT_DISABLE=1/);
  });

  test("SECRETS-001: databases, keys and environment files stay out of the image and out of git", () => {
    const lines = read(".dockerignore")
      .split("\n")
      .filter((l) => l && !l.startsWith("#"));
    const ignored = (file: string) =>
      lines.reduce((state, l) => (dockerPattern(l.replace(/^!/, "")).test(file) ? !l.startsWith("!") : state), false);
    const secret = [
      "server/prisma/app.db",
      "server/prisma/app.db-wal",
      "server/prisma/app.db.bak-1",
      "client/.env",
      "server/.env.local",
      "config/prod.env",
      "certs/tls.key",
      "certs/tls.pem",
      "config/firebase-sa.json",
    ];
    for (const file of [...secret, ".env", "app.db"]) assert.ok(ignored(file), file);
    for (const file of [
      "server/prisma/schema.prisma",
      "server/prisma/seed.js",
      ".env.example",
      "package.json",
      "server/src/config/env.ts",
    ])
      assert.ok(!ignored(file), file);
    for (const file of secret) {
      assert.equal(
        spawnSync("git", ["check-ignore", "-q", "--no-index", file], { cwd: root }).status,
        0,
        `git: ${file}`,
      );
    }
  });
});

describe("Compose and Dependabot", () => {
  test("CONTAINERS-002: images in Compose files get updates, and Redis is pinned", () => {
    assert.match(read("docker-compose.yml"), /image: redis:7-bookworm@sha256:[0-9a-f]{64}/);
    const entry = read(".github/dependabot.yml")
      .split("- package-ecosystem: ")
      .find((e) => e.startsWith("docker-compose"));
    assert.ok(entry);
    for (const dir of ["/", "/e2e"]) assert.match(entry, new RegExp(`- ${dir}\\n`));
  });

  test("CONTAINERS-004: no template pins an old version", () => {
    const { version } = JSON.parse(read("package.json")) as { version: string };
    for (const file of [".env.example", "deploy/hostlogs/.env.hostlogs.example"]) {
      assert.doesNotMatch(read(file), /^CY_TAG=/m, file);
      assert.match(read(file), new RegExp(`^# CY_TAG=${version.replaceAll(".", "\\.")}$`, "m"), file);
    }
  });

  test("SECRETS-002: test data names no private host", () => {
    assert.match(read("client/tests/unit/logMomentLink.test.ts"), /hostId: "edge-01"/);
  });
});

describe("workflows", () => {
  const release = () => read(".github/workflows/release.yml");

  test("DEPS-003: the images that build a release are pinned, and Dependabot watches the same ones", () => {
    const dir = /directory: (\/\S*tool-images)\n/.exec(read(".github/dependabot.yml"))?.[1] ?? "";
    assert.doesNotMatch(dir, /^\/\.github\//, "Dependabot may not change files there");
    const watched = read(`${dir.slice(1)}/Dockerfile`);
    const files =
      release() + read("Dockerfile").split("\n")[0] + read("scripts/test-visual.sh") + read("DEPLOYMENT.md");
    const images = Array.from(watched.matchAll(/^FROM (\S+?)(@sha256:[0-9a-f]{64})/gm));
    assert.ok(images.length >= 5);
    for (const [, name, digest] of images)
      assert.ok(files.includes(digest), `${name} differs from the workflow or script`);
    assert.match(release(), /setup-qemu-action[^\n]*\n\s+with:\n\s+image: \S+@sha256:/);
    assert.match(release(), /setup-buildx-action[^\n]*\n\s+with:\n\s+driver-opts: image=\S+@sha256:/);
    assert.match(read("Dockerfile"), /^# syntax=docker\/dockerfile:1@sha256:/);
  });

  test("CICD-002: latest moves only at the end, after the image is attested and with a fresh check", () => {
    const text = release();
    const order = [
      "Start the image",
      "Log in to Docker Hub",
      "- name: Push the image",
      "Attest the image",
      "Move :X.Y and :latest",
    ].map((step) => text.indexOf(step));
    assert.ok(
      order.every((at, i) => at > (order[i - 1] ?? 0)),
      order.join(" "),
    );
    assert.doesNotMatch(text, /newest_minor/);
  });

  test("CICD-002: the check compares with what the registry has now", () => {
    const script = path.join(root, "scripts/move-tags.sh");
    const move = (version: string, now: Record<string, string>, latest = "true") => {
      const dir = temp();
      for (const [tag, v] of Object.entries(now)) fs.writeFileSync(path.join(dir, tag), v);
      stub(
        dir,
        "docker",
        `
case "$*" in
  *"imagetools create"*) echo "$*" >>"$W/moved" ;;
  *"imagetools inspect"*) t="\${4##*:}"; if [ -f "$W/$t" ]; then v="$(cat "$W/$t")"; [ "$v" = broken ] && { echo "ERROR: proxy: host not found" >&2; exit 1; }; printf '{"linux/amd64":{"config":{"Labels":{"org.opencontainers.image.version":"%s"}}}}' "$v"; else echo "ERROR: $4: not found" >&2; exit 1; fi ;;
esac`,
      );
      const env = { PATH: `${dir}:${process.env.PATH}`, W: dir };
      const run = spawnSync("bash", [script, "example/app", version, `sha256:${"a".repeat(64)}`, latest], {
        env,
        encoding: "utf8",
      });
      const moved = fs.existsSync(path.join(dir, "moved")) ? fs.readFileSync(path.join(dir, "moved"), "utf8") : "";
      return { status: run.status, moved: Array.from(moved.matchAll(/(?:-t|--tag) \S+:(\S+)/g), (m) => m[1]) };
    };
    assert.deepEqual(move("7.1.2", { latest: "7.1.1", "7.1": "7.1.1" }), { status: 0, moved: ["7.1", "latest"] });
    assert.deepEqual(move("7.1.1", { latest: "7.1.1", "7.1": "7.1.1" }).moved, ["7.1", "latest"], "weekly rebuild");
    assert.deepEqual(move("7.2.0", { latest: "7.1.2" }).moved, ["7.2", "latest"], "first of its line");
    assert.deepEqual(move("6.2.6", { latest: "7.1.2", "6.2": "6.2.5" }).moved, ["6.2"], "old line");
    assert.deepEqual(
      move("7.1.0", { latest: "7.1.2", "7.1": "7.1.2" }),
      { status: 0, moved: [] },
      "old run started again",
    );
    assert.deepEqual(move("7.10.0", { latest: "7.9.9", "7.10": "7.9.9" }).moved, ["7.10", "latest"]);
    assert.deepEqual(move("7.2.0", { latest: "7.1.2" }, "false").moved, ["7.2"]);
    assert.deepEqual(move("7.2.0-rc.1", { latest: "7.1.2" }).moved, []);
    const broken = move("7.1.2", { latest: "broken", "7.1": "broken" });
    assert.notEqual(broken.status, 0, "an unreadable registry is an error, not a yes");
    assert.deepEqual(broken.moved, []);
  });
});

describe("docker-deploy.sh", () => {
  test("CICD-004: only an image that was signed for its tag or for main is accepted", () => {
    assert.ok(deploy(["7.1.1"], { running: "7.1.0" }).ok);
    assert.ok(deploy(["7.1.1"], { running: "7.1.0", vars: { REF: "refs/tags/v7.1.1" } }).ok);
    const other = deploy(["7.1.1"], { running: "7.1.0", vars: { REF: "refs/heads/other" } });
    assert.ok(!other.ok);
    assert.equal(other.started, "");
  });

  test("CICD-005: the checked digest is started, also when the tag moves in between", () => {
    const moved = deploy(["7.1.1"], { running: "7.1.0", vars: { REPOINT: "1" } });
    assert.ok(moved.ok, moved.text);
    assert.equal(moved.started, `0xwulf/containeryard@${digest}`);
    assert.match(moved.text, /Set CY_TAG=7\.1\.1 in \.env/);
    assert.doesNotMatch(deploy(["7.1.1"], { running: "7.1.0", env: "CY_TAG=7.1.1" }).text, /Set CY_TAG/);
    assert.ok(!deploy(["7.1.1"], { running: "7.1.0", vars: { RUNS: "image-2" } }).ok);
  });

  test("CICD-006: a release with an attestation cannot be deployed as one without", () => {
    const vars = { REF: "none" };
    const newer = deploy(["7.1.1", "--allow-unattested"], { running: "7.1.0", vars });
    assert.ok(!newer.ok);
    assert.equal(newer.started, "");
    assert.ok(deploy(["6.2.3", "--allow-unattested"], { running: "6.2.4", vars }).ok);
    assert.ok(deploy(["7.1.1", "--attestation-outage"], { running: "7.1.0", vars }).ok);
    assert.match(deploy(["7.1.1"], { running: "7.1.0", vars: { GHAUTH: "1" } }).text, /missing or not signed in/);
  });

  test("CICD-009: the database flag is read as Compose reads it, also without a container", () => {
    assert.match(
      deploy(["7.1.1"], { running: "6.2.5", env: "CY_SKIP_DB_PUSH=1 # rollback" }).text,
      /remove CY_SKIP_DB_PUSH=1/,
    );
    assert.match(deploy(["6.2.5"], {}).text, /Add --from/);
    assert.match(deploy(["6.2.5"], { last: "7.1.1" }).text, /set CY_SKIP_DB_PUSH=1/);
    assert.match(deploy(["6.2.5", "--from", "7.1.1"], {}).text, /set CY_SKIP_DB_PUSH=1/);
    const good = deploy(["7.1.1", "--from", "7.1.0"], {});
    assert.ok(good.ok, good.text);
    assert.equal(good.last, "7.1.1");
    assert.doesNotMatch(good.text + good.logs, /do-not-show/);
  });

  test("CICD-010: backup and health check use the path and port of the stack", () => {
    const run = deploy(["7.1.1"], {
      running: "7.1.0",
      env: "CY_DATABASE_URL=file:/data/prod.db?connection_limit=1\nCY_PORT=5999",
    });
    assert.ok(run.ok, run.text);
    assert.match(run.calls, /docker run .* - \/data\/prod\.db \/tmp\//);
    assert.match(run.calls, /curl .*127\.0\.0\.1:5999\/health/);
    assert.match(
      deploy(["7.1.1"], { running: "7.1.0", env: "CY_DATABASE_URL=file:/other/app.db" }).text,
      /outside the volume/,
    );
  });

  test("CICD-010: a file that is not a ContainerYard database is no backup", () => {
    const dir = temp();
    const backup = (name: string, sql: string) => {
      const from = path.join(dir, name);
      const db = new DatabaseSync(from);
      db.exec(sql);
      db.close();
      const args = ["--no-warnings", "--input-type=module", "-", from, `${from}.bak`];
      return spawnSync(process.execPath, args, { input: read("scripts/sqlite-backup.mjs") }).status;
    };
    assert.equal(backup("good.db", 'CREATE TABLE "User" (id TEXT)'), 0);
    assert.equal(backup("empty.db", "SELECT 1"), 1);
    assert.ok(!fs.existsSync(path.join(dir, "empty.db.bak")));
  });

  test("CICD-013: a failed start says how to go back", () => {
    const vars = { HEALTH: "unhealthy" };
    const patch = deploy(["7.1.1"], { running: "7.1.0", vars });
    assert.ok(!patch.ok);
    assert.match(
      patch.text,
      /To go back: scripts\/docker-deploy\.sh 7\.1\.0\. The database from before the deploy is in \S+app\.db\.bak-/,
    );
    assert.match(deploy(["7.1.1"], { running: "7.0.1", vars }).text, /set CY_SKIP_DB_PUSH=1 in \.env, then run/);
  });
});
