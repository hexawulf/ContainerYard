declare const __APP_VERSION__: string;
declare const __BUILD_DATE__: string;

/** Build constants injected by vite.config.ts define; "dev" outside a build. */
export const APP_VERSION =
  typeof __APP_VERSION__ === "undefined" ? "dev" : __APP_VERSION__;
export const BUILD_DATE =
  typeof __BUILD_DATE__ === "undefined" ? "dev" : __BUILD_DATE__;
