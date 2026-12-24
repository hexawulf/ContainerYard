/**
 * Typed errors with an HTTP status, and a safe way to read fields from an
 * unknown caught value. Replaces the old `(err as any).status = 404` pattern.
 *
 * Property names (status, code, hostId, originalError, expose) are the ones
 * the error handler in server/src/index.ts and the routes already read, so
 * throwing an HttpError behaves exactly like the old decorated Error.
 */

export interface HttpErrorOptions {
  code?: string;
  hostId?: string;
  originalError?: string;
  expose?: boolean;
  /** The verified account a refused sign-in was for (audit log only). */
  account?: string;
}

export class HttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly hostId?: string;
  readonly originalError?: string;
  readonly expose?: boolean;
  readonly account?: string;

  constructor(message: string, status: number, options: HttpErrorOptions = {}) {
    super(message);
    this.status = status;
    if (options.code !== undefined) this.code = options.code;
    if (options.hostId !== undefined) this.hostId = options.hostId;
    if (options.originalError !== undefined) this.originalError = options.originalError;
    if (options.expose !== undefined) this.expose = options.expose;
    if (options.account !== undefined) this.account = options.account;
  }
}

/** Error text for a user: a message that was written for one, or the given text instead of details from Docker or the system. */
export function publicErrorText(error: unknown, fallback: string): string {
  return error instanceof HttpError && error.status < 500 ? error.message : fallback;
}

/** The fields ContainerYard reads from errors thrown by dockerode, fetch, Node, Prisma or itself. */
export interface ErrorInfo {
  message: string;
  name?: string;
  /** Our own HTTP status (HttpError, http-errors). */
  status?: number;
  /** Upstream HTTP status (dockerode / docker-modem). */
  statusCode?: number;
  /** Node errno code (EACCES, ECONNREFUSED…), Prisma code (P2002) or our own code. */
  code?: string;
  /** docker-modem's short reason text. */
  reason?: string;
  /** docker-modem's parsed JSON body message. */
  jsonMessage?: string;
  expose?: boolean;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** Read the known fields of a caught value without trusting its shape. */
export function errorInfo(err: unknown): ErrorInfo {
  // A thrown primitive becomes its text; an object without a string message
  // gives "" so callers' `message || "fallback"` still picks the fallback.
  if (typeof err !== "object" || err === null) return { message: err === undefined || err === null ? "" : String(err) };
  const e = err as Record<string, unknown>;
  const json = e.json;
  return {
    message: asString(e.message) ?? "",
    name: asString(e.name),
    status: asNumber(e.status),
    statusCode: asNumber(e.statusCode),
    code: asString(e.code),
    reason: asString(e.reason),
    jsonMessage:
      typeof json === "object" && json !== null
        ? asString((json as Record<string, unknown>).message)
        : undefined,
    expose: e.expose === true ? true : undefined,
  };
}

import type express from "express";

/** Message of a caught value (Error or anything else). */
export function errorMessage(err: unknown): string {
  return errorInfo(err).message;
}

/**
 * Shared Express error handler: always returns JSON for `/api/*` and
 * `text/plain` (never `text/html`) for non-API routes, redacting 5xx messages
 * in production unless `expose` is true.
 */
export function createExpressErrorHandler(
  onServerError?: (status: number, rawMessage: string) => void,
): express.ErrorRequestHandler {
  return (err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const info = errorInfo(err);
    const status = info.status || info.statusCode || 500;
    const rawMessage = info.message || "Internal Server Error";
    if (status >= 500 && onServerError) {
      onServerError(status, rawMessage);
    }
    const message =
      status >= 500 && process.env.NODE_ENV === "production" && !info.expose
        ? "Internal Server Error"
        : rawMessage;

    if (req.path?.startsWith("/api/")) {
      res.status(status).json({ error: message });
      return;
    }

    res.status(status).type("text/plain").send(message);
  };
}

export const nonApiErrorTextHandler: express.ErrorRequestHandler = createExpressErrorHandler();
