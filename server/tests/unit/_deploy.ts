/** Runs scripts/docker-deploy.sh with stand-ins for docker, gh and curl, and reads files of the repository. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "../../..");
export const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
export const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cy-deploy-"));
export const digest = `sha256:${"a".repeat(64)}`;

export function stub(dir: string, name: string, text: string) {
  fs.writeFileSync(path.join(dir, name), `#!/bin/bash\n${text}\n`, { mode: 0o755 });
}

/** Runs the script with stub commands, in an empty home folder. */
export function deploy(
  args: string[],
  opts: { env?: string; running?: string; vars?: Record<string, string>; last?: string } = {},
) {
  const dir = temp();
  const [bin, home, repo] = ["bin", "home", "repo"].map((d) => path.join(dir, d));
  for (const d of [bin, home, path.join(repo, "scripts"), path.join(repo, "deploy/hostlogs")])
    fs.mkdirSync(d, { recursive: true });
  for (const f of [
    "scripts/docker-deploy.sh",
    "scripts/sqlite-backup.mjs",
    "deploy/hostlogs/docker-compose.hostlogs.yml",
  ])
    fs.copyFileSync(path.join(root, f), path.join(repo, f));
  const note = path.join(home, ".local/state/containeryard/last-version-containeryard");
  if (opts.last) {
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, opts.last);
  }
  const env = Object.fromEntries(
    (opts.env ?? "")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(/=(.*)/)),
  );
  fs.writeFileSync(path.join(repo, ".env"), opts.env ?? "");
  // What `docker compose config` makes of the file: comments are gone.
  const value = (key: string, other: string) => (env[key] ?? other).replace(/\s+#.*$/, "");
  fs.writeFileSync(
    path.join(dir, "config"),
    [
      "services:",
      "  app:",
      "    environment:",
      `      CY_SKIP_DB_PUSH: "${value("CY_SKIP_DB_PUSH", "")}"`,
      `      DATABASE_URL: ${value("CY_DATABASE_URL", "file:/data/app.db")}`,
      "      SESSION_SECRET: do-not-show",
      `    image: ${value("CY_IMAGE", `0xwulf/containeryard:${value("CY_TAG", "latest")}`)}`,
      "    ports:",
      "      - mode: ingress",
      `        host_ip: ${value("CY_BIND", "127.0.0.1")}`,
      "        target: 5008",
      `        published: "${value("CY_PORT", "5008")}"`,
      "",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(dir, "digest"), digest);
  stub(
    bin,
    "docker",
    `
cur() { cat "$W/digest"; }
echo "docker $*" >>"$W/calls"
case "$*" in
"compose "*" config --quiet") ;;
"compose "*" config") cat "$W/config" ;;
"ps -a -q --filter label=com.docker.compose.project=containeryard "*) [ -z "$RUNVER" ] || echo cid ;;
"inspect -f {{range .Mounts}}"*) printf '%b' "$MOUNTS" ;;
"pull "*) [ -z "$NOPULL" ] || exit 1 ;;
"volume inspect "*) [ -z "$NOVOLUME" ] || exit 1 ;;
"compose "*" ps -a -q app") [ -z "$RUNVER" ] || echo cid ;;
"compose "*" ps -q app") echo cid ;;
"compose "*" up "*) echo "\${CY_IMAGE:-tag $CY_TAG at $(cur)}" >"$W/started" ;;
"inspect -f {{index .Config.Labels"*) echo "$RUNVER" ;;
"inspect -f {{.State.Health.Status}}"*) echo "\${HEALTH:-healthy}" ;;
"inspect -f {{.Image}}"*) echo "\${RUNS:-image-1}" ;;
"image inspect -f {{.Id}}"*) echo image-1 ;;
"image inspect -f {{index .RepoDigests 0}}"*|"image inspect -f {{range .RepoDigests}}"*) echo "0xwulf/containeryard@$(cur)" ;;
*image.version*) echo "$V" ;;
"run "*) echo "sha256 $(printf '' | sha256sum | cut -d' ' -f1)" >&2; [ -z "$REPOINT" ] || echo "sha256:evil" >"$W/digest" ;;
esac
exit 0`,
  );
  stub(
    bin,
    "gh",
    `[ "$1" = auth ] && exit "\${GHAUTH:-0}"\necho "gh $*" >>"$W/calls"\ncase "$*" in *"--source-ref \${REF:-refs/heads/main} "*) exit 0;; esac\nexit 1`,
  );
  stub(bin, "curl", 'echo "curl $*" >>"$W/calls"; [ -z "$NOHEALTH" ] || exit 7; echo ok');
  stub(bin, "sleep", "");
  const vars = { V: args[0], RUNVER: opts.running ?? "", REPOINT: "", W: dir, ...opts.vars };
  const run = spawnSync("bash", [path.join(repo, "scripts/docker-deploy.sh"), ...args], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...vars },
    encoding: "utf8",
  });
  const file = (name: string) =>
    fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8").trim() : "";
  const logs = (fs.existsSync(path.join(home, "logs")) ? fs.readdirSync(path.join(home, "logs")) : [])
    .map((f) => fs.readFileSync(path.join(home, "logs", f), "utf8"))
    .join("");
  return {
    ok: run.status === 0,
    text: run.stdout + run.stderr,
    logs,
    started: file("started"),
    calls: file("calls"),
    last: fs.existsSync(note) ? fs.readFileSync(note, "utf8").trim() : "",
  };
}
