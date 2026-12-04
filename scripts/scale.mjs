import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "csv-parse";
import { freePort, withCluster } from "./scale-db.mjs";
import { csvChunks, expectedCounts, fixturePdf, fixtureRow, headers } from "./scale-fixture.mjs";

const [flag = "--rows", size = "30000", ...extra] = process.argv.slice(2);
const rows = Number(size);
if (flag !== "--rows" || extra.length || !Number.isSafeInteger(rows) || rows < 100)
  throw Error("Usage: npm run scale -- --rows <integer of at least 100>");
await access(".next/BUILD_ID").catch(() => {
  throw Error("Run npm run build first.");
});

await withCluster(async (databaseUrl) => {
  const port = await freePort();
  const origin = "http://127.0.0.1:" + port;
  const keys = new Set(),
    titles = new Set(),
    batches = [];
  let calls = 0,
    rateLimits = 0,
    concurrency = 0,
    peakKiB = 0,
    inputTokens = 0,
    outputTokens = 0,
    providerRequests = 0,
    checkpoint = false;
  let server;
  async function api(path, init) {
    const response = await fetch(origin + path, init);
    if (!response.ok)
      throw Error(`${path} returned ${response.status}: ${(await response.text()).slice(0, 240)}`);
    return response;
  }
  async function waitUntil(check, description) {
    const until = Date.now() + 15 * 60_000;
    do {
      if (server.exitCode !== null || server.signalCode) throw Error("Server exited during " + description);
      if (await check()) return;
      await delay(350);
    } while (Date.now() < until);
    throw Error("Timed out during " + description);
  }
  async function start(interrupt) {
    server = fork(
      resolve("node_modules/next/dist/bin/next"),
      ["start", "-H", "127.0.0.1", "-p", String(port)],
      {
        execArgv: ["--import", new URL("./scale-provider.mjs", import.meta.url).href],
        env: {
          ...process.env,
          NODE_ENV: "production",
          DATABASE_URL: databaseUrl,
          DATABASE_URL_UNPOOLED: databaseUrl,
          LLM_API_KEY: "local-scale-fixture",
          LLM_MODEL: "scale-fixture",
          GROQ_TPM: "10000000",
          GROQ_RPM: "1000000",
          CLOUDFLARE_FALLBACK_ENABLED: "false",
          SCALE_INTERRUPT: interrupt ? "1" : "0",
        },
        stdio: ["ignore", "inherit", "inherit", "ipc"],
        windowsHide: true,
      },
    );
    server.on("message", (m) => {
      if (m.type === "memory") peakKiB = Math.max(peakKiB, m.kib);
      if (m.type === "tokens") {
        inputTokens += m.inputTokens;
        outputTokens += m.outputTokens;
        providerRequests++;
      }
      if (m.type === "checkpoint") checkpoint = true;
      if (m.type === "throttled") rateLimits++;
      if (m.type === "company") {
        calls++;
        for (const key of m.keys) {
          assert.ok(!keys.has(key));
          keys.add(key);
        }
        concurrency = Math.max(concurrency, m.active);
      }
      if (m.type === "titles") {
        batches.push(m.keys.length);
        for (const key of m.keys) titles.add(JSON.stringify(key));
      }
    });
    await waitUntil(async () => {
      try {
        return (await api("/api/health")).ok;
      } catch {
        return false;
      }
    }, "startup");
  }
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode) return;
    const exit = once(server, "exit");
    server.kill("SIGKILL");
    await exit;
  }
  try {
    await start(true);
    const startTime = performance.now();
    const { id } = await (
      await api("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Scale fixture" }),
      })
    ).json();
    const path = "/api/campaigns/" + id;
    let bytes = 0,
      chunks = 0;
    function* input() {
      for (const chunk of csvChunks(rows)) {
        bytes += chunk.length;
        chunks++;
        yield chunk;
      }
    }
    const imported = await (
      await api(path + "/import", {
        method: "POST",
        headers: { "Content-Type": "text/csv" },
        body: Readable.from(input()),
        duplex: "half",
      })
    ).json();
    assert.equal(imported.sourceRecords, rows);
    const importedAt = performance.now();
    console.log(
      "Imported and preprocessed",
      rows,
      "records in",
      ((importedAt - startTime) / 1000).toFixed(1),
      "seconds",
    );
    await api(path + "/icp", {
      method: "POST",
      headers: { "Content-Type": "application/pdf" },
      body: fixturePdf(),
    });
    await api(path + "/prompts", { method: "POST" });
    const run = await (await api(path + "/runs", { method: "POST" })).json();
    const progress = async () => (await api(path + "/progress")).json();
    await waitUntil(() => checkpoint, "first committed company batch");
    const saved = await progress();
    assert.equal(saved.run.companyEvaluations, 8);
    const stoppedAt = performance.now();
    await stop();
    await start(false);
    console.log(
      "Restarted after",
      saved.run.companyEvaluations,
      "committed company evaluations; waiting for lease recovery",
    );
    let resumedAt;
    let result;
    await waitUntil(async () => {
      result = await progress();
      if (!resumedAt && result.run.companyEvaluations > 8) resumedAt = performance.now();
      return result.status.startsWith("completed");
    }, "qualification");
    assert.equal(result.status, "completed");
    assert.deepEqual(result.counts, expectedCounts(rows));
    const frozen = await (await api(path + "/runs/" + run.id)).json();
    assert.equal(frozen.companyHash, run.companyHash);
    assert.equal(frozen.titleHash, run.titleHash);
    const expectedCompanies =
      Math.min(120, Math.ceil(rows / 10)) + Math.min(120, Math.floor((rows + 3) / 10));
    const expectedTitles = Math.min(83, Math.ceil(rows / 10)) + Math.min(83, Math.floor((rows + 2) / 10));
    assert.equal(keys.size, expectedCompanies);
    assert.equal(calls, Math.ceil(keys.size / 8));
    assert.equal(result.run.companyEvaluations, keys.size);
    assert.equal(rateLimits, 1);
    assert.equal(result.run.companyAttempts, calls + rateLimits);
    assert.equal(concurrency, 1);
    assert.equal(titles.size, expectedTitles);
    assert.equal(result.run.titleEvaluations, titles.size);
    assert.equal(
      batches.reduce((a, b) => a + b, 0),
      titles.size,
    );
    assert.equal(batches.length, Math.ceil(titles.size / 40));
    assert.ok(batches.every((n) => n <= 40));
    assert.equal(result.run.titleAttempts, batches.length);
    assert.equal(providerRequests, 1 + result.run.companyAttempts + result.run.titleAttempts);
    const page = await (await api(path + "/leads?status=qualified&pageSize=5&page=2")).json();
    assert.equal(page.total, result.counts.qualified);
    assert.deepEqual(
      page.leads.map((l) => l.sourceRecord),
      [29, 31, 39, 41, 49],
    );
    const response = await api(path + "/export");
    const parser = Readable.fromWeb(response.body).pipe(
      parse({
        columns: (incoming) => {
          assert.deepEqual(incoming, headers);
          return incoming;
        },
      }),
    );
    let exported = 0;
    for await (const row of parser) {
      const index = Math.floor(exported / 2) * 10 + (exported % 2 === 0 ? 0 : 8);
      assert.equal(row["Full Name"], "Record " + (index + 1));
      assert.equal(row.Email, fixtureRow(index).Email);
      assert.equal(row["First Name"], "Jane");
      exported++;
    }
    assert.equal(exported, result.counts.qualified);
    const seconds = (performance.now() - startTime) / 1000;
    assert.ok(peakKiB > 0 && resumedAt);
    console.log(
      JSON.stringify(
        {
          rows,
          bytes,
          inputChunks: chunks,
          seconds,
          recordsPerSecond: rows / seconds,
          importSeconds: (importedAt - startTime) / 1000,
          recoverySeconds: (resumedAt - stoppedAt) / 1000,
          peakAppMiB: peakKiB / 1024,
          peakDriverMiB: process.resourceUsage().maxRSS / 1024,
          companyCalls: calls,
          uniqueCompanies: keys.size,
          providerRequests,
          approximateInputTokens: inputTokens,
          approximateOutputTokens: outputTokens,
          approximateTotalTokens: inputTokens + outputTokens,
          maxConcurrentCompanies: concurrency,
          distinctTitles: titles.size,
          titleBatches: batches,
          exported,
          counts: result.counts,
        },
        null,
        2,
      ),
    );
  } finally {
    await stop();
  }
});
