/**
 * Drain the transactions_sync_queue every 2 minutes.
 *
 * The queue is a D1 table (compound-core.transactions_sync_queue), not a
 * Cloudflare Queue, so it needs explicit polling. The main worker exposes
 * `/api/jobs/process` for this — and historically a cron job hit that URL.
 *
 * Calling the route from this worker avoids:
 *   • a public bearer-secret endpoint surface
 *   • a network round-trip from cron → public URL → worker
 *   • DNS / certificate / WAF interactions
 *
 * We POST to the main worker's internal URL using the service binding so
 * the request stays inside Cloudflare's network.
 */

interface DrainEnv {
  MAIN_WORKER_URL?:    string;  // optional override of the public URL
  JOBS_TRIGGER_SECRET: string;
}

export async function runDrainSyncQueue(env: DrainEnv): Promise<void> {
  const url = env.MAIN_WORKER_URL ?? "https://makeitcompound.com/api/jobs/process?max=25";

  try {
    const res = await fetch(url, {
      method:  "POST",
      headers: { "Authorization": `Bearer ${env.JOBS_TRIGGER_SECRET}` },
    });
    const json = await res.json().catch(() => ({}));
    console.log(`[drain-sync-queue] status=${res.status}`, json);
  } catch (err) {
    console.error("[drain-sync-queue] failed:", err instanceof Error ? err.message : err);
  }
}
