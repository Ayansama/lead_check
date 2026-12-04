// Loaded only into the benchmark's child process. Normal app starts use the real provider.
import { setTimeout as delay } from "node:timers/promises";

if (process.env.LLM_API_KEY !== "local-scale-fixture" || !process.send) throw Error("Use npm run scale.");
const originalFetch = globalThis.fetch;
let companyCalls = 0;
let active = 0;
let throttled = false;
setInterval(() => process.send?.({ type: "memory", kib: process.resourceUsage().maxRSS }), 200).unref();

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : (input.url ?? input.href);
  if (url !== "https://api.groq.com/openai/v1/chat/completions") return originalFetch(input, init);
  const body = JSON.parse(init.body);
  const inputTokens = Math.ceil(Buffer.byteLength(init.body, "utf8") / 3);
  const schema = body.response_format.json_schema.name;
  let result;
  if (schema === "icp_prompts") {
    result = { companyPrompt: "Select research firms.", titlePrompt: "Select directors." };
  } else {
    const payload = JSON.parse(body.messages[1].content);
    if (schema === "company_fit") {
      if (!throttled && process.env.SCALE_INTERRUPT === "0") {
        throttled = true;
        process.send({ type: "tokens", inputTokens, outputTokens: 0 });
        process.send({ type: "throttled" });
        return new Response(null, { status: 429, headers: { "Retry-After": "2" } });
      }
      if (companyCalls === 1 && process.env.SCALE_INTERRUPT === "1") {
        process.send({ type: "checkpoint" });
        await new Promise(() => {});
      }
      companyCalls++;
      result = { decisions: payload.companies.map(({key, company}) => ({ key, fit: company.industry === "Research" ? "fit" : "no_fit" })) };
      process.send({ type: "company", keys: payload.companies.map(row => row.company.website), active: ++active });
      await delay(5);
      active--;
    } else if (schema === "title_fit") {
      process.send({ type: "titles", keys: payload.titles.map((row) => [row.title, row.segment]) });
      result = {
        decisions: payload.titles.map((row) => ({
          id: row.id,
          fit: row.title.startsWith("director ") ? "fit" : "no_fit",
        })),
      };
    } else throw Error("Unexpected provider schema " + schema);
  }
  const response = {
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }],
  };
  process.send({ type: "tokens", inputTokens, outputTokens: Math.ceil(Buffer.byteLength(JSON.stringify(response), "utf8") / 3) });
  return Response.json(response);
};
