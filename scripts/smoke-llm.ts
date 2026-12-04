import "dotenv/config";
import assert from "node:assert/strict";
import { createChatClient } from "../src/lib/llm/client";
import { generatePromptPair } from "../src/lib/llm/prompts";
import { classifyCompanies } from "../src/lib/llm/classify";
import { readDecisions, titleOutput } from "../src/lib/processing/title-fit";

try {
  const client = createChatClient();
  const drafting = createChatClient(process.env.PROMPT_LLM_MODEL?.trim() || "openai/gpt-oss-120b");
  const pair = await generatePromptPair(drafting, [
    "Seller: Example Lead Automation. Solution: AI-driven sales development software.",
    "Target segment: Market Research & Consulting Firms.",
    "Description: Firms offering market insights and market research consulting services.",
    "Industry: Professional Services. Niche: Consulting. Sub-niche: Market Research & Consulting.",
    "Headcount: 51–100, 101–200. Target location: North America, Europe.",
    "Primary buyer titles: Chief Marketing Officer, Director of Sales.",
    "Secondary buyer titles: VP of Strategy, Sales Manager.",
    "Positive fit signals: Goal to cut costs. Expanding sales efforts.",
    "Negative fit signals: Growing in-house SDRs. Moved to a new platform.",
    "Disqualifying signals: No budget for tech investments. Relies solely on inbound marketing.",
  ].join("\n"));
  console.log(JSON.stringify(pair, null, 2));
  for (const prompt of [pair.companyPrompt, pair.titlePrompt]) assert.match(prompt, /market research/i);
  assert.match(pair.titlePrompt, /director of sales|sales director/i);
  for (const prompt of [pair.companyPrompt, pair.titlePrompt])
    assert.doesNotMatch(prompt, /"classification"\s*:|\[insert\b/i);
  const base = { industry: "Professional Services", employees: "80", country: "Germany",
    description: "Conducts market research and consumer insight studies for clients." };
  const companies = [
    { key: "unknown-signals", company: base },
    { key: "explicit-disqualifier", company: { ...base, description: base.description + " Has no budget for technology investments." } },
    { key: "wrong-industry", company: { ...base, industry: "Construction", description: "Builds houses." } },
    { key: "seller-product-only", company: { ...base, industry: "Software", description: "Sells AI-driven sales development software. Does not conduct market research or consulting." } },
  ];
  const fits = await classifyCompanies(client, pair.companyPrompt, companies);
  assert.deepEqual(companies.map(c => fits.get(c.key)), ["fit", "no_fit", "no_fit", "no_fit"]);
  const titles = ["Chief Marketing Officer", "Director of Sales", "VP of Strategy", "Sales Manager", "Cook"]
    .map((title, id) => ({ id, title, segment: "Market Research & Consulting Firms" }));
  const reply = await client.complete(pair.titlePrompt, JSON.stringify({ titles }), titleOutput);
  assert.deepEqual(readDecisions(reply, titles.length), ["fit", "fit", "fit", "fit", "no_fit"]);
  console.log(`Verified prompts drafted by ${drafting.model} with four company and five title decisions using ${client.model}.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "LLM smoke check failed.");
  process.exitCode = 1;
} finally {
  const { pool } = await import("../src/lib/db/index");
  await pool.end();
}
