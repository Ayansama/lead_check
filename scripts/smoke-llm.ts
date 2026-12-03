import "dotenv/config";
import assert from "node:assert/strict";
import { createChatClient } from "../src/lib/llm/client";
import { generatePromptPair } from "../src/lib/llm/prompts";

try {
  const client = createChatClient();
  const pair = await generatePromptPair(client,
    "Target segment: market research firms with 51 to 200 employees. Primary decision-maker: Director of Sales.");
  for (const prompt of [pair.companyPrompt, pair.titlePrompt]) assert.match(prompt, /market research/i);
  assert.match(pair.titlePrompt, /director of sales|sales director/i);
  console.log(`Verified two prompts from ${client.model} with the target segment and buyer role.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "LLM smoke check failed.");
  process.exitCode = 1;
}
