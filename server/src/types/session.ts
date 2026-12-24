import type { Role } from "@prisma/client";
import type { SessionUser } from "../models/containers";

declare module "express-session" {
  interface SessionData {
    user?: SessionUser & {
      id: string;
      role: Role;
      sessionVersion?: number;
    };
    /** When this login happened (ms), see lib/sessionAge.ts. */
    loginAt?: number;
    /** Per-session CSRF token (rotated at login). */
    csrfToken?: string;
  }
}

declare module "express" {
  interface Response {
    locals: Record<string, unknown> & { user?: SessionUser };
  }
}
