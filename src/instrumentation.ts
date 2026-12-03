export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build" && process.env.DATABASE_URL) {
    const { startQualificationWorker } = await import("./lib/processing/worker");
    startQualificationWorker();
  }
}
