import { type Express } from "express";
import { randomUUID } from "node:crypto";
import fs from "fs";
import path from "path";
import { type Server } from "http";
import type { LogErrorOptions } from "vite";
import { scrubUrlCredentials } from "./src/lib/scrubUrl";

// __filename and __dirname are provided by esbuild banner

export type LogLevel = "info" | "warn" | "error" | "fatal";

/**
 * Server log line with a level. "info" (the default) goes to stdout; "warn",
 * "error" and "fatal" go to stderr. When an Error is passed with an
 * error-level line, its stack trace is printed on the following lines so it
 * is not lost. URL credentials (scheme://user:pass@) are scrubbed from the
 * message and the stack before anything is written.
 */
export function log(message: string, level: LogLevel | string = "info", error?: unknown) {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  const line = `${formattedTime} [${level}] ${scrubUrlCredentials(message)}`;

  if (level === "warn") {
    console.warn(line);
  } else if (level === "error" || level === "fatal") {
    if (error instanceof Error && error.stack) {
      console.error(`${line}\n${scrubUrlCredentials(error.stack)}`);
    } else if (error !== undefined) {
      console.error(`${line}\n${scrubUrlCredentials(String(error))}`);
    } else {
      console.error(line);
    }
  } else {
    console.log(line);
  }
}

export async function setupVite(app: Express, server: Server) {
  const vitePkg = "vite";
  const { createServer: createViteServer, createLogger } = await import(vitePkg);
  const viteLogger = createLogger();

  const serverOptions = {
    middlewareMode: true,
    hmr: { server },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    configFile: path.resolve(process.cwd(), "vite.config.ts"),
    customLogger: {
      ...viteLogger,
      error: (msg: string, options?: LogErrorOptions) => {
        viteLogger.error(msg, options);
        process.exit(1);
      },
    },
    server: serverOptions,
    appType: "custom",
  });

  app.use(vite.middlewares);
  app.use("/{*splat}", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        process.cwd(),
        "client",
        "index.html",
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${randomUUID()}"`,
      );
      const page = await vite.transformIndexHtml(url, template);
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}
