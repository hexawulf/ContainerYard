/** Rules that the workflows and the release scripts must keep. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { read, root, stub, temp } from "./_deploy";

const files = fs.readdirSync(path.join(root, ".github/workflows")).map((f) => `.github/workflows/${f}`);
const ci = read(".github/workflows/ci.yml");
const release = read(".github/workflows/release.yml");

/** The jobs of a workflow as text, by name. Comments above a job belong to the one before it. */
function jobs(text: string): Record<string, string> {
  const parts = text.slice(text.indexOf("\njobs:\n") + 7).split(/^ {2}([\w-]+):\n/m);
  return Object.fromEntries(
    parts.slice(1).flatMap((name, i, all) => (i % 2 === 0 ? [[name, all[i + 1].replace(/^ *#.*\n/gm, "")]] : [])),
  );
}
const steps = (job: string) => job.split(/^ {6}- /m).slice(1);
const permissions = (job: string) =>
  Object.fromEntries(
    Array.from((/^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(job)?.[1] ?? "").matchAll(/^ {6}([\w-]+): (\w+)/gm), (m) => [
      m[1],
      m[2],
    ]),
  );
const bash = (script: string, args: string[], env: Record<string, string>, cwd = root) =>
  spawnSync("bash", [path.join(root, script), ...args], { cwd, env: { ...process.env, ...env }, encoding: "utf8" });

describe("every workflow", () => {
  test("uses actions by commit, keeps no credentials and may only read unless a job says more", () => {
    for (const file of files) {
      const text = read(file);
      for (const [, action] of Array.from(text.matchAll(/^ +(?:- )?uses: (.*)$/gm))) {
        assert.match(action, /^\.\/|^[\w./-]+@[0-9a-f]{40} # v\d/, `${file}: ${action}`);
      }
      for (const step of Object.values(jobs(text))
        .flatMap(steps)
        .filter((s) => s.includes("uses: actions/checkout@"))) {
        assert.match(step, /persist-credentials: false/, file);
      }
      assert.match(text, /^permissions:\n {2}contents: read\n\n/m, file);
      assert.doesNotMatch(text, /pull_request_target|write-all/, file);
    }
  });

  test("CICD-001: every builder is the same pinned one, and a release takes nothing from a cache", () => {
    const builders = files
      .flatMap((f) => Object.values(jobs(read(f))).flatMap(steps))
      .filter((s) => s.includes("setup-buildx-action@"));
    const images = new Set(builders.map((s) => /driver-opts: image=(\S+@sha256:[0-9a-f]{64})/.exec(s)?.[1]));
    assert.equal(images.size, 1);
    assert.ok(!images.has(undefined));
    assert.doesNotMatch(release, /cache-(from|to)|^ +cache:|type=gha/m);
    const emulators = Object.values(jobs(release))
      .flatMap(steps)
      .filter((x) => x.includes("setup-qemu-action@"));
    assert.equal(emulators.length, 2);
    for (const step of emulators) assert.match(step, /@sha256:[0-9a-f]{64}\n +cache-image: false/);
    for (const build of files.flatMap((f) => steps(read(f))).filter((s) => s.includes("build-push-action@")))
      assert.match(build, /APT_REFRESH=\$\{\{ github\.run_id \}\}/);
  });
});

describe("release.yml", () => {
  test("REL-001: a tag without the scripts of this workflow stops in the first job, with the way out", () => {
    const step = steps(jobs(release).tag).find((x) => x.includes("has the scripts"));
    assert.ok(step);
    const script = step.slice(step.indexOf("run: |") + 6);
    const dir = temp();
    const check = () =>
      spawnSync("bash", ["-e", "-c", script], { cwd: dir, env: { ...process.env, TAG: "v7.3.2" }, encoding: "utf8" });
    const old = check();
    assert.equal(old.status, 1);
    assert.match(old.stdout, /--ref v7\.3\.2 -f tag=v7\.3\.2 -f latest=false/);
    fs.mkdirSync(path.join(dir, "scripts"));
    fs.writeFileSync(path.join(dir, "scripts/scan-image.sh"), "");
    assert.equal(check().status, 0);
  });

  test("REL-003: the archive waits as long as an approval may take", () => {
    assert.match(release, /retention-days: 7\n +compression-level: 0/);
  });

  const all = jobs(release);

  test("CICD-004: only the publish job can sign and push, and it runs no build, scanner or image", () => {
    const writers = Object.entries(all).filter(([, job]) => Object.values(permissions(job)).includes("write"));
    assert.deepEqual(
      writers.map(([name, job]) => [
        name,
        Object.entries(permissions(job))
          .filter(([, v]) => v === "write")
          .map(([k]) => k),
      ]),
      [
        ["scan", ["security-events"]],
        ["publish", ["id-token", "attestations"]],
        ["release", ["contents"]],
      ],
    );
    assert.doesNotMatch(all.publish, /docker (run|build|load)|docker\.sock|build-push-action|trivy|npm /i);
    const withSecret = Object.keys(all).filter((name) => all[name].includes("secrets."));
    assert.deepEqual(withSecret, ["publish", "hub-page"]);
    assert.doesNotMatch(all["hub-page"], /DOCKERHUB_TOKEN/);
    assert.match(all.publish, /^ {4}environment: release$/m);
    assert.doesNotMatch(release, /docker\.sock/);
  });

  test("CICD-002: what is published is the one build that was started and scanned", () => {
    assert.equal(release.match(/build-push-action@/g)?.length, 1);
    assert.match(all.build, /no-cache: true/);
    for (const name of ["scan", "publish"]) {
      assert.match(all[name], /DIGEST: \$\{\{ needs\.build\.outputs\.digest \}\}/, name);
      assert.match(all[name], /check-archive\.sh \S+ "\$DIGEST"/, name);
    }
    assert.match(all.publish, /needs: \[tag, build, scan\]/);
    assert.match(all.publish, /subject-digest: \$\{\{ needs\.build\.outputs\.digest \}\}/);
  });

  test("CICD-003: the SBOM comes from a pinned generator", () => {
    assert.match(all.build, /sbom: generator=\S+@sha256:[0-9a-f]{64}/);
  });

  test("CICD-005: runs of every kind wait for each other before they move a tag", () => {
    const group = /concurrency:\n {6}group: (.*)\n {6}cancel-in-progress: false/.exec(all.publish)?.[1];
    assert.equal(group, "docker-hub-tags");
    assert.equal(Object.values(all).filter((job) => job.includes("move-tags.sh")).length, 1);
    assert.match(all.publish, /move-tags\.sh/);
  });

  test("a tag must be on main, match package.json and have a section in the changelog; CI gets no extra rights", () => {
    assert.match(all.tag, /is not on main/);
    assert.match(all.tag, /"v\$pkg" != "\$TAG"/);
    assert.match(all.tag, /release-notes\.sh/);
    assert.match(all.build, /needs: \[tag, test\]/);
    assert.doesNotMatch(ci, /: write\b/);
    assert.deepEqual(permissions(all.test), {});
  });
});

describe("scan-image.sh", () => {
  const finding = (Severity: string, FixedVersion = "2") => ({
    Severity,
    FixedVersion,
    PkgName: "lib",
    InstalledVersion: "1",
    VulnerabilityID: "CVE-1",
  });
  /** Runs the gate with a stand-in for Trivy that reports these findings for arm64 and none for amd64. */
  function scan(found: object[], mode: string) {
    const dir = temp();
    fs.writeFileSync(path.join(dir, "arm64.json"), JSON.stringify({ Results: [{ Vulnerabilities: found }] }));
    fs.writeFileSync(path.join(dir, "amd64.json"), JSON.stringify({ Results: [{}] }));
    stub(
      dir,
      "docker",
      `
echo "$*" >>"$W/calls"
while [ $# -gt 0 ]; do case "$1" in --input) in="\${2##*/}";; --output) out="$W/\${2#/scan/}";; --ignore-unfixed) fixed=1;; esac; shift; done
if [ -n "$fixed" ]; then jq '.Results[].Vulnerabilities |= map(select(.FixedVersion != ""))?' "$W/\${in%.tar}.json" >"$out"; else cp "$W/\${in%.tar}.json" "$out"; fi`,
    );
    const run = bash("scripts/scan-image.sh", [dir, "v1.0.0", mode], {
      PATH: `${dir}:${process.env.PATH}`,
      W: dir,
      TRIVY_IMAGE: "trivy",
      GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
    });
    return {
      ...run,
      summary: fs.readFileSync(path.join(dir, "summary"), "utf8"),
      calls: fs.readFileSync(path.join(dir, "calls"), "utf8"),
    };
  }

  test("a fixable CRITICAL or HIGH on one platform stops a release, and only warns in the weekly run", () => {
    for (const severity of ["CRITICAL", "HIGH"]) {
      assert.equal(scan([finding(severity)], "block").status, 1, severity);
      const weekly = scan([finding(severity)], "report");
      assert.equal(weekly.status, 0, weekly.stderr);
      assert.match(weekly.stdout, /::warning::1 fixable CRITICAL or HIGH/);
    }
    const fine = scan([finding("HIGH", ""), finding("MEDIUM")], "block");
    assert.equal(fine.status, 0, fine.stderr);
    assert.match(fine.summary, /linux\/arm64[\s\S]*With a fix \| 0 \| 0 \| 1 \|[\s\S]*without a fix \| 0 \| 1 \| 1 \|/);
  });

  test("the Security tab gets findings with a fix, the artifact gets everything, Trivy gets no Docker socket", () => {
    const { calls } = scan([], "block");
    const lines = calls.trim().split("\n");
    assert.equal(lines.filter((l) => l.includes("trivy-full-") && !l.includes("--ignore-unfixed")).length, 2);
    const sarif = lines.filter((l) => l.includes("--format sarif"));
    assert.equal(sarif.length, 1);
    assert.match(sarif[0], /--ignore-unfixed/);
    assert.doesNotMatch(calls, /docker\.sock|--severity/);
    assert.match(jobs(release).scan, /github\.event_name == 'schedule' && 'report' \|\| 'block'/);
    assert.match(jobs(release).scan, /path: \.scan\/report\/trivy-full-\*\.json[\s\S]*retention-days: 90/);
    assert.match(release, /no fixable CRITICAL or HIGH/);
  });

  test(".trivyignore: every entry has a reason and a date that is still ahead", () => {
    const problems = (text: string, today = new Date().toISOString().slice(0, 10)) =>
      text
        .split("\n")
        .filter((l) => l.trim() && !l.startsWith("#"))
        .filter((l) => {
          const m = /^[A-Z][\w-]+ {2}# \S.*, exp:(\d{4}-\d{2}-\d{2})$/.exec(l);
          return !m || m[1] < today;
        });
    assert.deepEqual(problems("# note\nCVE-2027-1  # not reachable, exp:2027-03-01\n", "2027-02-01"), []);
    assert.equal(
      problems("CVE-2027-1\nCVE-2027-2  # no date\nCVE-2027-3  # late, exp:2027-01-31\n", "2027-02-01").length,
      3,
    );
    const file = path.join(root, ".trivyignore");
    if (fs.existsSync(file)) assert.deepEqual(problems(fs.readFileSync(file, "utf8")), []);
  });

  test("check-archive.sh accepts only the archive with this digest", () => {
    const dir = temp();
    const content = "{}";
    const hex = createHash("sha256").update(content).digest("hex");
    const pack = (named: string, blob: string) => {
      fs.mkdirSync(path.join(dir, "blobs/sha256"), { recursive: true });
      fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ manifests: [{ digest: `sha256:${named}` }] }));
      fs.writeFileSync(path.join(dir, "blobs/sha256", hex), blob);
      spawnSync("tar", ["-cf", "image.tar", "index.json", "blobs"], { cwd: dir });
      return bash("scripts/check-archive.sh", [path.join(dir, "image.tar"), `sha256:${hex}`], {}).status;
    };
    assert.equal(pack(hex, content), 0);
    assert.notEqual(pack("0".repeat(64), content), 0, "another image is named");
    assert.notEqual(pack(hex, "{ }"), 0, "the content is another one");
  });
});

describe("guards", () => {
  const node = (script: string, args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [path.join(root, script), ...args], {
      env: { ...process.env, ...env },
      encoding: "utf8",
      timeout: 20_000,
    });

  test("the leak guard finds each kind, also in dist/, and does not repeat the text", () => {
    const dir = temp();
    spawnSync("git", ["init", "-q"], { cwd: dir });
    const bad: Record<string, string> = {
      "a.md": ["192", "168", "7", "9"].join("."),
      "b.md": ["", "home", "somebody", "x"].join("/"),
      "c.md": ["some.body", "mail.org"].join("@"),
      "d.pem": `-----BEGIN ${"PRIVATE"} KEY-----\n${"A".repeat(40)}\n`,
      "e.ts": `ghp_${"a1".repeat(18)}`,
      "dist/f.js": "see secret-box for more",
    };
    fs.mkdirSync(path.join(dir, "dist"));
    for (const [file, text] of Object.entries(bad)) fs.writeFileSync(path.join(dir, file), text);
    fs.writeFileSync(path.join(dir, "dist/long.js"), "a".repeat(2_000_000)); // one long line must not take minutes
    fs.writeFileSync(path.join(dir, "ok.md"), "admin@example.com dev@0xwulf.dev 10.0.0.10 /home/node/app secret-boxes");
    spawnSync("git", ["add", "a.md", "b.md", "c.md", "d.pem", "e.ts", "ok.md"], { cwd: dir });
    const names = path.join(temp(), "names");
    fs.writeFileSync(names, "secret-box\n");
    const run = node("scripts/leak-guard.mjs", [dir], { CY_PRIVATE_NAMES_FILE: names });
    assert.equal(run.status, 1);
    assert.deepEqual(
      run.stderr
        .trim()
        .split("\n")
        .map((l) => l.split(":")[0])
        .sort(),
      Object.keys(bad).sort(),
    );
    for (const text of Object.values(bad)) assert.ok(!run.stderr.includes(text.slice(-12)), text);
    assert.match(ci, /npm run check:leaks/);
  });

  test("a skipped, flaky or missing test fails the run", () => {
    const dir = temp();
    const check = (name: string, text: string) => {
      fs.writeFileSync(path.join(dir, name), text);
      return node("scripts/assert-results.mjs", [path.join(dir, name)]).status;
    };
    const tap = (pass: number, skip: number, todo = 0) =>
      `TAP version 13\n# tests 3\n# pass ${pass}\n# fail 0\n# cancelled 0\n# skipped ${skip}\n# todo ${todo}\n`;
    assert.equal(check("good.tap", tap(3, 0)), 0);
    for (const text of [tap(2, 1), tap(2, 0, 1), tap(0, 0), ""]) assert.equal(check("bad.tap", text), 1, text);
    const pw = (stats: object) =>
      JSON.stringify({ suites: [], errors: [], stats: { expected: 3, unexpected: 0, skipped: 0, flaky: 0, ...stats } });
    assert.equal(check("good.json", pw({})), 0);
    for (const stats of [{ skipped: 1 }, { flaky: 1 }, { unexpected: 1 }, { expected: 0 }])
      assert.equal(check("bad.json", pw(stats)), 1);
  });

  test("CI runs the integration suite with a container of its own, checks for skips, and that data persists", () => {
    const { docker } = jobs(ci);
    assert.match(docker, /CY_TEST_CONTAINER: cy-test-\w+\n\s+CY_TEST_ALLOW_ACTIONS: "1"/);
    for (const file of ["integration.tap", "e2e.json"])
      assert.ok(docker.includes(`check:skips -- test-results/${file}`));
    assert.match(docker, /check-persistence\.mjs before[\s\S]*--force-recreate[\s\S]*check-persistence\.mjs after/);
    assert.doesNotMatch(docker, /continue-on-error: true/);
  });
});

test("SECURITY.md says how to report a problem in private, what is supported and when an answer comes", () => {
  const text = read("SECURITY.md");
  assert.match(text, /https:\/\/github\.com\/hexawulf\/ContainerYard\/security\/advisories\/new/);
  const { version } = JSON.parse(read("package.json")) as { version: string };
  assert.ok(text.includes(`| Latest minor version of ${version.split(".")[0]}.x | Yes |`));
  assert.match(text, /answer within \d+ days/);
});
