import { createApp } from "./src/index";
import { log } from "./vite";

createApp().catch((error) => {
  log("Fatal server error", "fatal", error);
  process.exit(1);
});
