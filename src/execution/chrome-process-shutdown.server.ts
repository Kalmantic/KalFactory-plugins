export interface OwnedChromeProcess {
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal: NodeJS.Signals): boolean;
  once(event: "close", listener: () => void): unknown;
  off(event: "close", listener: () => void): unknown;
}

/** Register immediately after spawn so exit and close remain distinct lifecycle facts. */
export function trackOwnedChromeProcess(
  child: OwnedChromeProcess,
  graceMs = 1_000,
  forceMs = 1_000,
): () => Promise<void> {
  let confirmedClosed = false;
  let confirmClose = () => {};
  const closed = new Promise<void>((resolve) => {
    confirmClose = resolve;
  });
  const onClose = () => {
    confirmedClosed = true;
    confirmClose();
  };
  child.once("close", onClose);
  let stopping: Promise<void> | undefined;
  return () => {
    stopping ??= stop();
    return stopping;
  };

  async function stop(): Promise<void> {
    try {
      if (confirmedClosed) return;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      if (await closesWithin(closed, graceMs)) return;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (!(await closesWithin(closed, forceMs))) {
        // The caller must preserve the profile if the owned process is not confirmed closed.
        throw new Error("Chrome did not stop; its temporary profile was retained for recovery.");
      }
    } finally {
      child.off("close", onClose);
    }
  }
}

async function closesWithin(closed: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      closed.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
