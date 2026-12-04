import "dotenv/config";
import assert from "node:assert/strict";
import { createChatClient } from "../src/lib/llm/client";
import { classifyCompanies } from "../src/lib/llm/classify";
import { cloudflareModel } from "../src/lib/llm/quota";
import { readDecisions, titleOutput } from "../src/lib/processing/title-fit";

try {
  const client = createChatClient(cloudflareModel, "cloudflare");
  const fits = await classifyCompanies(client, "Only market research firms fit. Employee count is optional.", [
    { key: "research", company: { industry: "market research", employees: "80" } },
    { key: "builder", company: { industry: "construction", employees: "80" } },
    { key: "missing", company: { industry: "market research", employees: "" } },
  ]);
  assert.deepEqual(["research", "builder", "missing"].map(key => fits.get(key)), ["fit", "no_fit", "fit"]);
  const titles = [{ id: 0, title: "director of sales", segment: "research" }, { id: 1, title: "cook", segment: "research" }];
  const result = await client.complete("Target segment: market research. Decision-maker: Director of Sales. Accept equivalent titles. Other occupations are no_fit.", JSON.stringify({ titles }), titleOutput);
  assert.deepEqual(readDecisions(result, 2), ["fit", "no_fit"]);
  console.log("Cloudflare passed three company decisions and two title decisions.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Cloudflare check failed.");
  process.exitCode = 1;
} finally {
  const { pool } = await import("../src/lib/db/index");
  await pool.end();
}
