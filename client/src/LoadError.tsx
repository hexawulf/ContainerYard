/** Shown instead of an empty page when the app itself could not be loaded. */
export function LoadError() {
  return (
    <main
      role="alert"
      className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center"
    >
      <h1 className="text-xl font-semibold">ContainerYard could not be loaded</h1>
      <p className="text-sm text-muted-foreground">
        The connection was interrupted or a new version was just installed. Reload the page to try again.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        Reload
      </button>
    </main>
  );
}
