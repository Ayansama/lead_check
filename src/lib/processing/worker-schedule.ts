// Instrumentation and route handlers can be bundled separately in the same Node process.
const runtime = globalThis as typeof globalThis & { roisterWakeWorker?: () => void };

export function wakeQualificationWorker() {
  runtime.roisterWakeWorker?.();
}

export function registerWorker(check: () => Promise<number | null>) {
  if (runtime.roisterWakeWorker) return;
  runtime.roisterWakeWorker = createWakeFunction(check);
  wakeQualificationWorker();
}

// A null delay means there are no queued runs or outstanding leases.
export function createWakeFunction(check: () => Promise<number | null>) {
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let requested = false;
  let retryMs = 2000;

  async function wake() {
    if (running) {
      // A new run may have committed while the last empty query was in flight.
      requested = true;
      return;
    }
    clearTimeout(timer);
    running = true;
    let delay: number | null;
    try {
      delay = await check();
      retryMs = 2000;
    } catch {
      console.error("Qualification worker could not finish its current operation. Pending work will be retried.");
      delay = retryMs;
      retryMs = Math.min(retryMs * 2, 60000);
    }
    running = false;
    if (requested) delay = 0;
    requested = false;
    if (delay !== null) timer = setTimeout(wake, Math.min(delay, 2_147_483_647)).unref();
  }
  return wake;
}
