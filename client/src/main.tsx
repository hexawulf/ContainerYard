import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./ErrorBoundary";
import { isDemoPath } from "@shared/seo";
import "./index.css";

// Demo or real is decided once, at page load, from the address: /demo loads
// the demo entry (a lazy chunk with its own router) and never runs App, its
// start-up checks, the health poll or Firebase. Everything else loads the app.
const root = document.getElementById("root")!;

if (isDemoPath(window.location.pathname)) {
  import("./demo/index").then(({ mountDemo }) => {
    mountDemo(root);
  });
} else {
  import("./App").then(({ default: App }) => {
    createRoot(root).render(
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    );
  });
}
