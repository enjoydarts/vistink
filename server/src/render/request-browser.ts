export function requestBrowser<Browser extends { close(): Promise<void> }>(
  open: () => Promise<Browser>,
  signal: AbortSignal,
) {
  let opening: Promise<Browser> | undefined;
  let closing: Promise<void> | undefined;
  let closed = false;

  const close = () => {
    closed = true;
    signal.removeEventListener("abort", close);
    if (opening)
      closing ??= opening.then((browser) => browser.close()).catch(() => {});
    return closing;
  };

  return {
    async use<Result>(run: (browser: Browser) => Result | Promise<Result>) {
      signal.throwIfAborted();
      if (closed) throw new Error("Browser session closed");
      if (!opening) {
        opening = open().catch((error) => {
          opening = undefined;
          signal.removeEventListener("abort", close);
          throw error;
        });
        signal.addEventListener("abort", close, { once: true });
      }
      const browser = await opening;
      signal.throwIfAborted();
      const result = await run(browser);
      signal.throwIfAborted();
      return result;
    },
    close,
  };
}
