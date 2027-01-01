/** Findings of the audit of 2027-01-01 in the deploy script, the image and the guides. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deploy, digest, read, root, temp } from "./_deploy";

const fresh = { vars: { NOVOLUME: "1" } };
const overlay = /-f deploy\/hostlogs\/docker-compose\.hostlogs\.yml .*up -d/;

describe("docker-deploy.sh", () => {
  test("INFRA-001: the host logs are mounted only when asked for, or when they were before", () => {
    assert.doesNotMatch(deploy(["7.4.0"], fresh).calls, overlay, "first install");
    assert.doesNotMatch(deploy(["7.4.0"], { running: "7.3.2", vars: { MOUNTS: "/data\\n" } }).calls, overlay);
    const kept = deploy(["7.4.0"], { running: "7.3.2", vars: { MOUNTS: "/data\\n/host/nginx\\n" } });
    assert.match(kept.calls, overlay);
    assert.match(kept.text, /CY_USE_HOSTLOGS_OVERRIDE=1 in \.env/);
    assert.match(deploy(["7.4.0"], { ...fresh, env: "CY_USE_HOSTLOGS_OVERRIDE=1" }).calls, overlay);
    const off = { running: "7.3.2", vars: { MOUNTS: "/host/nginx\\n", CY_USE_HOSTLOGS_OVERRIDE: "0" } };
    assert.doesNotMatch(deploy(["7.4.0"], off).calls, overlay);
  });

  test("INFRA-002: the health check asks the address of the stack, and a failure has a message", () => {
    for (const [bind, host] of [
      ["10.9.8.7", "10.9.8.7"],
      ["0.0.0.0", "127.0.0.1"],
      ["::1", "[::1]"],
    ]) {
      const { calls } = deploy(["7.4.0"], { running: "7.3.2", env: `CY_BIND=${bind}` });
      assert.ok(calls.includes(`http://${host}:5008/health`), `${bind}: ${calls}`);
    }
    const failed = deploy(["7.4.0"], { running: "7.3.2", vars: { NOHEALTH: "1" } });
    assert.ok(!failed.ok);
    assert.match(failed.text, /ERROR: The container is healthy, but .* does not answer .* To go back:/);
  });

  test("INJECTION-005: text from an unchecked image cannot write to the terminal", () => {
    const run = deploy(["7.4.0"], { running: "7.3.2", vars: { V: "9\\033[2J\x1b[2J\nOK: fine" } });
    assert.ok(!run.ok);
    assert.ok(!(run.text + run.logs).includes("\x1b"));
    assert.doesNotMatch(run.text + run.logs, /^OK: fine/m);
  });

  test("DEPS-001: a first install works, and the script gives the line that keeps the checked image", () => {
    const first = deploy(["7.4.0"], fresh);
    assert.ok(first.ok, first.text);
    const line = `CY_IMAGE=0xwulf/containeryard@${digest}`;
    assert.ok(first.text.includes(line));
    assert.ok(!deploy(["7.4.0"], { running: "7.4.0", env: line }).text.includes("put this line"));
  });

  test("a version that is none, or that does not exist, ends with a message", () => {
    assert.match(deploy(["7.4.0;id"], fresh).text, /must look like/);
    const gone = deploy(["9.9.9"], { vars: { ...fresh.vars, NOPULL: "1" } });
    assert.match(gone.text, /Could not pull .*9\.9\.9\. Nothing was changed/);
    assert.equal(gone.started, "");
  });

  test("CICD-006: the script asks for a read-only token, not for a sign-in", () => {
    const { text } = deploy(["7.4.0"], { vars: { ...fresh.vars, GHAUTH: "1" } });
    assert.match(text, /only read public repositories into GH_TOKEN/);
    assert.doesNotMatch(read("scripts/docker-deploy.sh") + read("DEPLOYMENT.md"), /gh auth login/);
  });

  test("CICD-007: the backup arrives complete through a pipe, and leaves nothing behind", () => {
    const dir = temp();
    const [from, copy, got] = ["app.db", "copy.db", "got.db"].map((f) => path.join(dir, f));
    const db = new DatabaseSync(from);
    db.exec('create table "User" (id); create table t (x)');
    db.prepare("insert into t values (?)").run("x".repeat(3_000_000));
    db.close();
    const args = ["--no-warnings", "--input-type=module", "-", from, copy, "--stdout"];
    const run = spawnSync(process.execPath, args, { input: read("scripts/sqlite-backup.mjs"), maxBuffer: 1e8 });
    fs.writeFileSync(got, run.stdout);
    assert.match(run.stderr.toString(), new RegExp(`sha256 ${createHash("sha256").update(run.stdout).digest("hex")}`));
    assert.equal(new DatabaseSync(got).prepare("select length(x) as n from t").get()!.n, 3_000_000);
    assert.ok(!fs.existsSync(copy));
  });
});

describe("Prisma engines", () => {
  const check = (modules: string) =>
    spawnSync(process.execPath, [path.join(root, "scripts/check-engines.mjs"), "--strict"], {
      cwd: modules,
      encoding: "utf8",
    });

  test("DEPS-002: the checksums belong to the Prisma version of the lockfile", () => {
    const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, { version: string }> };
    const commit = lock.packages["node_modules/@prisma/engines-version"].version.split(".").pop()!;
    assert.ok(read("scripts/check-engines.mjs").includes(`VERSION = "${commit}"`), commit);
    const stages = read("Dockerfile").split(/^FROM /m);
    for (const stage of stages.slice(1, 3)) {
      const [load, verify, use] = [
        "engines/scripts/postinstall.js",
        "check-engines.mjs --strict",
        "prisma generate",
      ].map((t) => stage.indexOf(t));
      assert.ok(load > 0 && load < verify && verify < use, "downloaded, checked, used");
      assert.match(stage, /npm ci (--omit=dev )?--ignore-scripts/);
    }
  });

  test("DEPS-002: a changed or missing engine stops the build", () => {
    const dir = temp();
    const engines = path.join(dir, "node_modules/@prisma/engines");
    fs.mkdirSync(engines, { recursive: true });
    fs.cpSync(
      path.join(root, "node_modules/@prisma/engines-version"),
      path.join(dir, "node_modules/@prisma/engines-version"),
      { recursive: true },
    );
    assert.match(check(dir).stderr, /found only 0 of 2/);
    fs.writeFileSync(path.join(engines, "schema-engine-debian-openssl-3.0.x"), "other program");
    const changed = check(dir);
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /schema-engine-debian-openssl-3\.0\.x has the checksum/);
  });
});

describe("guides", () => {
  const { version } = JSON.parse(read("package.json")) as { version: string };
  const guides = ["README.md", "DEPLOYMENT.md", "docker/README.md"];
  const blocks = (file: string) => Array.from(read(file).matchAll(/^```(?:bash|sh)\n([\s\S]*?)^```/gm), (m) => m[1]);

  test("DEPS-001: no guide starts the image before it is checked, and none names latest in a command", () => {
    for (const file of [...guides, "AGENTS.md", "docker-compose.yml", "client/public/llms.txt"]) {
      assert.doesNotMatch(read(file), /0xwulf\/containeryard:latest [^|]|compose pull/, file);
    }
    for (const file of guides) {
      const all = blocks(file).join("\n");
      const deployed = all.indexOf("scripts/docker-deploy.sh ");
      assert.ok(deployed > 0, file);
      const started = all.search(/docker compose .*\bup\b/);
      assert.ok(started === -1 || started > deployed, file);
    }
  });

  test("VERIFY-001: an install clones a release tag and checks its signature before anything runs", () => {
    const key = /\b[0-9A-F]{40}\b/.exec(read("SECURITY.md"))?.[0];
    assert.ok(key, "SECURITY.md names the key");
    for (const file of guides) {
      const install = blocks(file).find((b) => b.includes("git clone"));
      assert.ok(install, file);
      const lines = install.split("\n").filter((l) => l && !l.startsWith("#"));
      assert.match(
        lines[0],
        new RegExp(`git clone --branch v${version.replaceAll(".", "\\.")} https://github\\.com/hexawulf/ContainerYard`),
        file,
      );
      const verify = lines.findIndex((l) => l.includes("git verify-tag --raw") && l.includes(`VALIDSIG ${key}`));
      const run = lines.findIndex((l) => /scripts\/|docker /.test(l));
      assert.ok(verify > 0 && verify < run, file);
    }
  });

  test("DEPS-004: images for other hosts have a version and a digest, and Dependabot watches them", () => {
    const watched = read("docker/tool-images/Dockerfile");
    const named = Array.from(
      (read("DEPLOYMENT.md") + read("docker-compose.yml")).matchAll(
        /\b((?:ghcr\.io|gcr\.io|docker\.io|tecnativa|amir20)\/[\w./-]+[:@][^\s`]+)/g,
      ),
      (m) => m[1],
    );
    const images = named.filter((n) => !n.includes("0xwulf/"));
    assert.ok(images.some((n) => n.includes("cadvisor")) && images.some((n) => n.includes("dozzle")));
    for (const image of images) {
      assert.match(image, /:v?\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
      assert.ok(watched.includes(`FROM ${image}\n`), image);
    }
  });

  test("DEPS-003: the guide installs the log agent from a signed release", () => {
    const agent = blocks("DEPLOYMENT.md").find((b) => b.includes("hexawulf/PiDeck"));
    assert.match(agent ?? "", /git clone --branch v\d+\.\d+\.\d+ [\s\S]*git verify-tag/);
  });
});
