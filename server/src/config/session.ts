import session from "express-session";
import { RedisStore } from "connect-redis";
import { createClient } from "redis";
import type { RequestHandler } from "express";
import { LOGIN_MAX_AGE_MS } from "../lib/sessionAge";
import { env } from "./env";
import { log } from "../../vite";

// node-redis (connect-redis 8+ supports only this client). Commands issued
// while it connects are queued, and the default reconnect strategy retries
// indefinitely, like ioredis did with maxRetriesPerRequest: null.
export const redisClient = createClient({ url: env.REDIS_URL });

redisClient.on("error", (error) => {
  log("Redis error", "error", error);
});

redisClient.connect().catch((error) => {
  log("Redis connect failed", "error", error);
});

const store = new RedisStore({
  client: redisClient,
  prefix: `${env.COOKIE_NAME}:`,
});

export const sessionMiddleware: RequestHandler = session({
  name: env.COOKIE_NAME,
  secret: env.SESSION_SECRET,
  store,
  resave: false,
  saveUninitialized: false,
  proxy: true,
  cookie: {
    httpOnly: true,
    sameSite: env.COOKIE_SAMESITE,
    secure: true, // TLS at Nginx
    domain: env.COOKIE_DOMAIN ?? undefined,
    path: "/",
    maxAge: LOGIN_MAX_AGE_MS,
  },
});
