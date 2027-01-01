/** Findings of the audit of 2027-01-01 in the deploy script, the image and the guides. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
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

  const key = /\b[0-9A-F]{40}\b/.exec(read("SECURITY.md"))?.[0] ?? "";
  const checked = [
    ...guides.map((f) => blocks(f).find((b) => b.includes("git clone"))),
    ...blocks("DEPLOYMENT.md"),
  ].filter((b): b is string => !!b && /git (clone|fetch)/.test(b) && /hexawulf\/|refs\/tags/.test(b));

  test("VERIFY-001, DEPS-003: every guide checks the tag of a release, and the same way", () => {
    assert.equal(key.length, 40, "SECURITY.md names the key");
    assert.equal(checked.length, 6);
    assert.equal(new Set(checked).size, 3, "one install in all guides, the update and the log agent");
    for (const block of checked) {
      assert.match(block, /refs\/tags\/v\d+\.\d+\.\d+/);
      assert.ok(block.includes(key));
      assert.doesNotMatch(block, /clone --branch/);
      assert.ok(block.includes("PiDeck") || block.includes(`refs/tags/v${version}`));
    }
  });

  test("VERIFY-101, VERIFY-102, VERIFY-103: the commands of the guides run nothing but the signed release", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cy-sig-"));
    const origin = path.join(dir, "origin");
    const env: NodeJS.ProcessEnv = {
      PATH: `${dir}/bin:${process.env.PATH}`,
      HOME: dir,
      GNUPGHOME: path.join(dir, "gpg"),
      GIT_CONFIG_NOSYSTEM: "1",
      OUT: path.join(dir, "ran"),
    };
    const run = (cmd: string, args: string[], cwd = dir, input = "") => {
      const r = spawnSync(cmd, args, { cwd, env, input, encoding: "utf8" });
      assert.equal(r.status, 0, `${cmd} ${args.join(" ")}: ${r.stderr}`);
      return r.stdout;
    };
    fs.mkdirSync(path.join(dir, "gpg"), { mode: 0o700 });
    // gpg-agent ends by itself when its folder is gone.
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, "bin"));
    for (const name of ["curl", "nano"]) {
      fs.writeFileSync(path.join(dir, "bin", name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    }
    const newKey = (uid: string) => {
      run("gpg", ["--batch", "--passphrase", "", "--quick-gen-key", uid, "ed25519", "sign", "never"]);
      return /^fpr:+([0-9A-F]{40})/m.exec(run("gpg", ["--list-keys", "--with-colons", `=${uid}`]))![1];
    };
    const good = newKey("Release <r@example.invalid>");
    const fake = newKey(`[GNUPG:] VALIDSIG ${good} <x@example.invalid>`);
    const git = (...args: string[]) =>
      run("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], origin);
    fs.mkdirSync(path.join(origin, "scripts"), { recursive: true });
    git("init", "-q", "-b", "main");
    const commit = (word: string) => {
      for (const file of ["docker-deploy.sh", "install.sh"]) {
        fs.writeFileSync(path.join(origin, "scripts", file), `#!/bin/sh\necho ${word} >>"$OUT"\n`, { mode: 0o755 });
      }
      fs.writeFileSync(path.join(origin, ".env.example"), "");
      git("add", ".");
      git("commit", "-qm", word);
    };
    commit("old");
    git("tag", "-u", good, "-m", "v1", "v0.0.1");
    commit("release");
    const release = git("rev-parse", "HEAD").trim();
    commit("evil");

    /** What ran after the commands of each guide, for one state of the repository. */
    const outcomes = (setTag: (tag: string) => void) =>
      checked.map((block) => {
        const tag = /refs\/tags\/(v[\d.]+)/.exec(block)![1];
        fs.rmSync(env.OUT!, { force: true });
        for (const old of git("tag", "-l", tag).split("\n").filter(Boolean)) git("tag", "-d", old);
        for (const name of ["ContainerYard", "PiDeck"])
          fs.rmSync(path.join(dir, name), { recursive: true, force: true });
        let cwd = dir;
        if (!block.includes("git clone")) {
          run("git", ["clone", "-q", "--no-tags", origin, "ContainerYard"]);
          cwd = path.join(dir, "ContainerYard");
        }
        setTag(tag);
        const script = block
          .replaceAll(key, good)
          .replace(/https:\/\/github\.com\/hexawulf\/(\w+)\.git/, (_, name) => `${origin} ${name}`);
        // Line by line, as pasted into a terminal: a failed command does not end the shell.
        spawnSync("bash", ["-s"], {
          cwd,
          env,
          input: script.replace("read -rs GH_TOKEN", "GH_TOKEN=x"),
          encoding: "utf8",
        });
        return fs.existsSync(env.OUT!) ? fs.readFileSync(env.OUT!, "utf8").trim() : "nothing";
      });
    const all = (word: string) => checked.map(() => word);
    const signed = (tag: string, as: string, at: string) => git("tag", "-u", as, "-m", "x", tag, at);

    assert.deepEqual(
      outcomes((tag) => void signed(tag, good, release)),
      all("release"),
    );
    const branch = outcomes((tag) => {
      signed(tag, good, release);
      git("branch", "-f", tag, "main");
    });
    assert.deepEqual(branch, all("release"), "a branch with the name of the tag");
    for (const name of git("branch", "--format=%(refname:short)", "--list", "v*").split("\n").filter(Boolean)) {
      git("branch", "-D", name.replace("heads/", ""));
    }
    assert.deepEqual(
      outcomes((tag) => void git("tag", "-a", "-m", "x", tag, "main")),
      all("nothing"),
      "no signature",
    );
    assert.deepEqual(
      outcomes((tag) => void signed(tag, fake, "main")),
      all("nothing"),
      "a key with a made-up name",
    );
    const renamed = outcomes((tag) => void git("update-ref", `refs/tags/${tag}`, "refs/tags/v0.0.1"));
    assert.deepEqual(renamed, all("nothing"), "an older signed tag under a new name");
    // Text after the signature is not signed.
    const longer = outcomes((tag) => {
      const text = `${git("cat-file", "tag", "v0.0.1")}tag ${tag}\n`;
      const id = run("git", ["hash-object", "-t", "tag", "-w", "--stdin"], origin, text).trim();
      git("update-ref", `refs/tags/${tag}`, id);
    });
    assert.deepEqual(longer, all("nothing"), "an older signed tag with a name added at its end");
    const revocation = path.join(dir, "gpg", "openpgp-revocs.d", `${good}.rev`);
    const revoke = fs.readFileSync(revocation, "utf8").replace(":-----BEGIN", "-----BEGIN");
    // Signed before: a revoked key signs nothing more.
    const kept: Record<string, string> = {};
    outcomes((tag) => {
      signed(tag, good, release);
      kept[tag] = git("rev-parse", `refs/tags/${tag}`).trim();
    });
    run("gpg", ["--batch", "--import"], dir, revoke);
    const revoked = outcomes((tag) => void git("update-ref", `refs/tags/${tag}`, kept[tag]));
    assert.deepEqual(revoked, all("nothing"), "a revoked key");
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
});
