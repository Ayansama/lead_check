// Acceptance check for the supplied market-research CSV and ICP, on an isolated database.
import "dotenv/config";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "csv-parse/sync";
import { freePort, withCluster } from "./scale-db.mjs";

const [csv, pdf] = process.argv.slice(2);
if (!csv || !pdf) throw Error("Supply the sample CSV and ICP PDF paths.");
await withCluster(async databaseUrl => {
  const port = await freePort();
  const server = fork("node_modules/next/dist/bin/next", ["start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { ...process.env, DATABASE_URL: databaseUrl, DATABASE_URL_UNPOOLED: databaseUrl },
    stdio: ["ignore", "inherit", "inherit", "ipc"], windowsHide: true,
  });
  const origin = "http://127.0.0.1:" + port;
  async function api(path, method = "GET", type, body) {
    const res = await fetch(origin + path, { method, headers: type ? { "Content-Type": type } : {}, body });
    if (!res.ok) throw Error(path + " HTTP " + res.status + " " + (await res.text()).slice(0, 200));
    return res;
  }
  try {
    for (let n = 0; n < 100; n++) {
      if (await api("/api/health").then(() => true, () => false)) break;
      await delay(250);
    }
    const campaign = await (await api("/api/campaigns", "POST", "application/json", JSON.stringify({name:"Verified market research sample"}))).json();
    const base = "/api/campaigns/" + campaign.id;
    await api(base + "/import", "POST", "text/csv", await readFile(csv));
    await api(base + "/icp", "POST", "application/pdf", await readFile(pdf));
    await api(base + "/prompts", "POST");
    // Reviewed against the detailed segment of the supplied ICP.
    await api(base + "/prompts", "PATCH", "application/json", JSON.stringify({
      companyPrompt: "Target segment: Market Research & Consulting Firms. Look for firms offering market insights or market research consulting services. Use the company description, products, and industry together. Professional services and consulting are broad categories; seek evidence of the specific niche. The ICP targets 51–200 employees in North America or Europe. An explicit mismatch counts against fit; a missing field is unknown. Goals to cut costs or expand sales support fit. Growing an in-house SDR team or switching platforms count against fit. No tech budget or relying exclusively on inbound marketing disqualifies. Decide from the available evidence without requiring every supporting signal.",
      titlePrompt: "Target segment: Market Research & Consulting Firms. Primary buyers are Chief Marketing Officer and Director of Sales. Secondary buyers are VP of Strategy and Sales Manager. Accept equivalent roles and common abbreviations at the stated seniority. Other roles are no_fit.",
    }));
    await api(base + "/runs", "POST");
    const started = Date.now();
    let previous;
    for (;;) {
      const progress = await (await api(base + "/progress")).json();
      const summary = JSON.stringify({ ...progress.run, companyErrors: progress.counts.companyError, titleErrors: progress.counts.titleError });
      if (previous !== summary) console.log("Run progress", summary);
      previous = summary;
      if (progress.status.startsWith("completed")) {
        const rows = parse(await (await api(base + "/export")).text(), { columns: true, bom: true });
        console.log("Final counts", JSON.stringify(progress.counts), "exported", rows.length, "elapsedSeconds", (Date.now()-started)/1000);
        assert.equal(progress.status, "completed");
        assert.equal(progress.counts.imported, 337);
        assert.equal(progress.counts.survivors, 210);
        assert.equal(progress.run.companyEvaluations, 147);
        assert.equal(rows.length, progress.counts.qualified);
        break;
      }
      if (server.exitCode !== null) throw Error("App exited during verification.");
      await delay(2000);
    }
  } finally {
    if (server.exitCode === null && !server.signalCode) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
  }
});
