import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./ErrorBoundary";
import { LoadError } from "./LoadError";
import { forgetGoogleUser } from "./lib/forgetGoogleUser";
import { loadWithRetry } from "./lib/loadWithRetry";
import { isDemoPath } from "@shared/seo";
import "./index.css";

// Demo or real is decided once, at page load, from the address: /demo loads
// the demo entry (a lazy chunk with its own router) and never runs App, its
// start-up checks, the health poll or Firebase. Everything else loads the app.
const root = document.getElementById("root")!;
const showLoadError = (error: unknown) => {
  console.error("The app could not be loaded:", error);
  createRoot(root).render(<LoadError />);
};

if (isDemoPath(window.location.pathname)) {
  loadWithRetry(() => import("./demo/index")).then(({ mountDemo }) => mountDemo(root), showLoadError);
} else {
  forgetGoogleUser();
  loadWithRetry(() => import("./App")).then(
    ({ default: App }) =>
      createRoot(root).render(
        <ErrorBoundary>
          <App />
        </ErrorBoundary>,
      ),
    showLoadError,
  );
}
