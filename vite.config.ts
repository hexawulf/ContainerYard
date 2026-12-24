import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";

export default defineConfig(async () => {
  const pkgPath = fs.existsSync(path.resolve(import.meta.dirname, "package.json"))
    ? path.resolve(import.meta.dirname, "package.json")
    : path.resolve(process.cwd(), "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version: string };

  const buildDate = process.env.SOURCE_DATE_EPOCH
    ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  return {
    define: {
      // VISUAL_TEST_VERSION is set by scripts/test-visual.sh only.
      __APP_VERSION__: JSON.stringify(process.env.VISUAL_TEST_VERSION || pkg.version),
      __BUILD_DATE__: JSON.stringify(buildDate),
    },
    plugins: [
      react(),
    ],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "client", "src"),
        "@shared": path.resolve(import.meta.dirname, "shared"),
      },
    },
    root: "client",
    build: {
      outDir: path.resolve(import.meta.dirname, "dist", "public"),
      emptyOutDir: true,
      sourcemap: false,
      minify: true,
      cssMinify: true,
      // Emits .vite/manifest.json: the bundle-budget gate and the lazy-chunk
      // proofs read the real module graph from it.
      manifest: true,
    },
    server: {
      fs: {
        strict: true,
        // Only what the client is built from. The database and keys lie next to it.
        allow: ["client", "shared", "node_modules"].map((dir) => path.resolve(import.meta.dirname, dir)),
        deny: ["**/.*", "**/*.{crt,pem,key}", "**/*.db", "**/*.db-*"],
      },
    },
  };
});
