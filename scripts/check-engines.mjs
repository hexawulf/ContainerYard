// Author:      0xWulf <dev@0xwulf.dev>
// Description: Checks the native Prisma engines against checksums from this repository. npm installs
//              only the JavaScript of Prisma; its install script then downloads these programs from
//              Prisma's server, and the checksum that it compares comes from the same server.
//              Runs after `npm ci`, and in the Dockerfile before an engine is used.
//              After an update of Prisma: run it, compare the new values with a second source, and
//              replace VERSION and ENGINES below.
// Usage:       node scripts/check-engines.mjs [--strict]   (--strict: both engines must be there)
// Modified:    2027-01-01
import console from "node:console";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

/** prisma.enginesVersion in node_modules/@prisma/engines-version/package.json */
const VERSION = "c2990dca591cba766e3b7ef5d9e8a84796e47ab7";
const ENGINES = {
  "libquery_engine-debian-openssl-3.0.x.so.node": "a2924eab1c78a0a7bb67edac5738939fa10589ef073af5542f53812a22e4a7d8",
  "schema-engine-debian-openssl-3.0.x": "5d42b181631fd20bb0ecc5abcdba72575e7f467a0d52f4d5ef1ff28f0c74e6e9",
  "libquery_engine-linux-arm64-openssl-3.0.x.so.node":
    "3de76598179b95c6910e28547ee3af9236d978cd3e0917b63a3b531f84bfb8d0",
  "schema-engine-linux-arm64-openssl-3.0.x": "95ebf7a1c1b2378d66c9e0974e929736344381f82e0a1fb1b9a7e7fef91cef22",
};
const FOLDERS = ["@prisma/engines", "prisma", ".prisma/client"];

const isStrict = process.argv.includes("--strict");
const modules = path.resolve("node_modules");
const problems = [];
const found = new Set();

const installed = JSON.parse(fs.readFileSync(path.join(modules, "@prisma/engines-version/package.json"), "utf8")).prisma
  .enginesVersion;
if (installed !== VERSION) problems.push(`the checksums are for engines ${VERSION}, installed is ${installed}`);

for (const folder of FOLDERS) {
  const names = fs.existsSync(path.join(modules, folder)) ? fs.readdirSync(path.join(modules, folder)) : [];
  for (const name of names.filter(
    (n) => /^(lib)?(query|schema)[_-]engine-/.test(n) && !/\.(js|wasm|gz|sha256)$/.test(n),
  )) {
    const sum = createHash("sha256")
      .update(fs.readFileSync(path.join(modules, folder, name)))
      .digest("hex");
    if (ENGINES[name] === sum) found.add(name.split("-")[0]);
    else if (ENGINES[name] || isStrict)
      problems.push(`${folder}/${name} has the checksum ${sum}, expected ${ENGINES[name] ?? "another file name"}`);
    else console.warn(`No checksum is known for ${folder}/${name} (this platform is not one of the image's)`);
  }
}
if (isStrict && found.size < 2) problems.push(`found only ${found.size} of 2 engines`);

if (problems.length > 0) {
  for (const problem of problems) console.error(`Prisma engines: ${problem}`);
  process.exit(1);
}
console.log(`Prisma engines: ${found.size} checked`);
