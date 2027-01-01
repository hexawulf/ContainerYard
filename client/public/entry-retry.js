// Loads the entry script again when its request was dropped (a network change, a
// proxy restart). main.tsx does the same for everything that comes after it, but
// it cannot help itself: without this file the visitor stays on the static page.
// It is a separate file, not inline, because the CSP is script-src 'self'.
(function () {
  var waits = [500, 2000];
  function onError(event) {
    var failed = event.target;
    if (!failed || failed.tagName !== "SCRIPT" || failed.type !== "module") return;
    var wait = waits.shift();
    if (wait === undefined) {
      showError();
      return;
    }
    setTimeout(function () {
      var again = document.createElement("script");
      again.type = "module";
      again.crossOrigin = failed.crossOrigin;
      again.src = failed.src;
      document.head.appendChild(again);
    }, wait);
  }
  // The same words as client/src/LoadError.tsx, which is in the script that is missing.
  function showError() {
    var main = document.createElement("main");
    main.setAttribute("role", "alert");
    main.className = "mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center";
    var title = document.createElement("h1");
    title.className = "text-xl font-semibold";
    title.textContent = "ContainerYard could not be loaded";
    var text = document.createElement("p");
    text.className = "text-sm text-muted-foreground";
    text.textContent =
      "The connection was interrupted or a new version was just installed. Reload the page to try again.";
    var button = document.createElement("button");
    button.type = "button";
    button.className =
      "rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";
    button.textContent = "Reload";
    button.addEventListener("click", function () {
      window.location.reload();
    });
    main.append(title, text, button);
    document.getElementById("root").replaceChildren(main);
  }
  // Load errors of scripts do not bubble, so listen in the capture phase.
  window.addEventListener("error", onError, true);
})();
