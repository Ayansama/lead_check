# roister implementation plan

**Approval draft · 3 December 2026 · submission due 4 December 2026 EOD**

The requested source of truth, `docs/assignment.md`, was absent when this draft was prepared. This draft uses the supplied six-page *Assignment: Lead List Qualification* PDF and the six-screen *Lead List Qualification – UI Wireframe*. Before Phase 1, reconcile the Markdown if supplied, or confirm that the assignment PDF governs.

**Sample inputs inspected.** The [sample leads CSV](https://drive.google.com/file/d/12aKuihHGMnJW21Tq_ahVDz6p_JX5qZXq/view) has 49 headers. Inspection covered the first five records. Map contact fields from `First Name`, `Last Name`, `Title` and `Email`; use `Company Name` and derive the company domain from `Company Website`. For scoring, use `Company Industry`, `Company Description`, `Company Product and Services`, `Company Employee Count`, `Company Size` and `Company Country`/`Company Location`. Keep contact geography distinct from company geography and preserve the original headers for export. One sampled record has a blank industry. There is no explicit campaign segment column.

The supplied *Roister ICP v5* lists seven best-fit segments in its overview but gives detailed criteria for one: Market Research & Consulting Firms. Use that segment for this sample campaign. Company evidence includes market insights or consulting services, 51–100 or 101–200 employees, and North America or Europe. Primary buyers are Chief Marketing Officer and Director of Sales; secondary buyers are VP of Strategy and Sales Manager. Preserve the distinction between positive, negative and disqualifying signals in the generated prompt; absent evidence is unknown. Use the generic software/CTO examples below as separate assignment test fixtures.

`SPEC.md` describes the completed scaffold. It already provides a Next.js App Router app, a dynamic database health route, an SSL-enabled pg pool wrapped by Drizzle, the initial campaigns migration and a Vitest smoke test. Extend the existing schema with forward migrations and preserve existing campaign rows. Production startup already applies migrations before starting Next.js.

**Title evaluation.** Assignment §6 evaluates a title against both ICP and segment. For the supplied single-segment campaign, evaluate each normalized title once per run. If a future input defines several detailed segments with different buyer criteria, confirm how the campaign selects its segment before sharing title decisions. The PDF calls model classifications fit/no_fit; retain `error` as an operational outcome when no valid classification was received.

## Delivery and verification

Work one approved phase at a time. Restate its acceptance criteria first. Each phase ends with a locally usable result, updates to README architecture and scale notes for what was actually built or measured, and `npm run lint`, `npm test`, `npm run build`. The focused Vitest commands below supplement these three gates. Add test files under `src/tests/`, matching the existing Vitest discovery rule. Read the installed Next.js guides for routes and startup before implementing those parts.

For schema changes, run `npm run db:generate`, inspect the new SQL and commit it with its metadata. Run `npm run db:migrate` on an isolated test database/Neon branch, including one upgraded from the scaffold with an existing campaign. Keep secrets and uploaded lead data out of Git. Update `.env.example` in the phase that introduces each setting. Report actual commands, counts, decisions and deferrals, commit that phase, and wait for “next phase.”

## 1. Deterministic rules and assignment examples

**Goal.** Establish what each rule returns before calling it from a pipeline. Files: `src/lib/validation/email.ts`, `domain.ts`, `src/lib/cleaning/names.ts`, `src/tests/cleaning.test.ts`. No database or endpoint changes.

**Acceptance.** Distinguish blank, malformed and valid email. Trim and lowercase its deduplication key. Recognize every public provider listed in §7. Apply its exact company-domain exception before comparing business domains. Compare parsed registrable names for allowed TLD variations. Strip only applicable name prefixes, symbols, company suffixes and headlines. Preserve ordinary multiword first names. Test all listed prefixes, optional periods, multiword suffixes, commas, emoji and Unicode names.

| Assignment input | Expected |
| --- | --- |
| Dr. Mary Ann / Jane Smith | Mary / Jane Smith |
| Dr. Jane / Prof. John | Jane / John |
| Acme Inc / Northwind LLC / Example Ltd. | Acme / Northwind / Example |
| Forceget Supply Chain Logistics - Powered by AI | Forceget Supply Chain Logistics |
| TFWW, Inc (TForce Worldwide) | TForce Worldwide |
| jane@gmail.com at acme.com / gmail.com | Drop / Keep |
| lee@otherco.com at acme.com | Drop |
| pat@acme.io / john@acme.com at acme.com | Keep / Keep |

**Proof.** `npx vitest run src/tests/cleaning.test.ts`. Expand paired examples into separate assertions with the exact input strings. Exercise subdomains, multi-part public suffixes and missing domains.

## 2. Campaign lifecycle and database schema

**Goal.** Manage a campaign through the API. Files: extend `src/lib/db/schema.ts`, add `src/lib/db/campaigns.ts`, `src/app/api/campaigns/route.ts`, `[id]/route.ts` under that route, migration and `src/tests/campaigns.test.ts`.

**DB and API.** Keep existing campaign IDs and names. Add an archive timestamp. Add leads with campaign FK, source record number, raw JSONB, normalized email/company/title keys, cleaned fields, preprocessing completion, nullable drop_reason, company_fit, title_fit, post_check and qualified. Constrain fit values to fit/no_fit/error. Unique (campaign, source record) identifies an imported row; duplicate emails must be storable. Index pending work by campaign/stage and grouping keys. POST/GET `/api/campaigns`; GET/PATCH/DELETE `/api/campaigns/[id]`, with DELETE archiving the campaign.

**Acceptance and proof.** `npx vitest run src/tests/campaigns.test.ts` against the test DB. Create returns 201/draft, blank name 400, unknown ID 404. List, rename, archive and reload; archived campaign disappears from active list and its rows remain intact. Run migrations twice; existing campaign data and IDs survive both runs. Hit `/api/health` after upgrade.

## 3. Streaming CSV import and preprocessing

**Goal.** Produce an auditable, preprocessed list from the evaluator’s CSV. Files: `src/lib/csv/import.ts`, `src/lib/processing/preprocess.ts`, `src/app/api/campaigns/[id]/import/route.ts`, migration, `src/tests/import.test.ts`.

**DB and API.** Add import filename/status, header order and row-error records (campaign, record number, diagnostic). POST `/api/campaigns/[id]/import` accepts the CSV stream. Validate the header against the sample before storing leads. Use a streaming parser, bounded inserts and backpressure. Publish the import only after EOF. Bind retries to the same input and source positions; an interrupted upload can be re-sent without doubling rows. Reject a different input for a published import. Process pending rows in source order and commit each preprocessing chunk. First valid occurrence wins across chunk boundaries, including after restart.

**Acceptance and proof.** `npx vitest run src/tests/import.test.ts`. Include quoted commas, embedded newlines, a recoverable malformed record followed by good data, and an interrupted upload. For 9 source records including 1 parse error, 1 blank email, 1 malformed email and 1 duplicate, expect 8 imported leads and 5 survivors. Each parsed row retains its raw JSON, source position and first rejection reason. Reprocess twice and compare counts and survivor IDs. Verify the actual sample headers and record its real counts separately.

## 4. ICP upload, prompt generation and run snapshots

**Goal.** Convert the supplied ICP into two editable prompts and freeze their exact contents for scoring. Files: `src/lib/pdf/extract.ts`, `src/lib/llm/client.ts`, `prompts.ts`, `src/lib/processing/runs.ts`, handlers under `src/app/api/campaigns/[id]/{icp,prompts,runs}/`, migration, `.env.example`, `src/tests/prompts.test.ts`.

**DB and API.** Store ICP filename, extracted text and editable drafts on the campaign. Add processing_runs with campaign FK, stage/status, immutable company/title prompt text, hashes and model identifier. Link lead results to the run. POST `…/icp` accepts a size-limited PDF. POST `…/prompts` generates both drafts after preprocessing; GET/PATCH reads/edits drafts. POST `…/runs` snapshots a reviewed pair in a transaction; repeated starts return the existing run. For the deadline, support one scoring run per campaign; users can edit drafts before scoring and view snapshots afterward.

**Acceptance and proof.** `npx vitest run src/tests/prompts.test.ts`. Upload ICP before or after CSV, reject empty extraction, reject generation before preprocessing (409), and reject starting without both prompts. Generate, edit, start, reload and compare text/hash/model byte-for-byte. Production calls a real chat API using server-side configuration. Inject the mock client only from tests. Provide an opt-in real-provider smoke command (`npm run smoke:llm`) using a small non-sensitive ICP; verify two nonempty prompts retaining the segment and decision-maker criteria. Missing credentials or provider failure produces a visible error and leaves the run unstarted.

## 5. Railway worker and company fit

**Goal.** Score eligible companies asynchronously and recover unfinished work. Files: `src/instrumentation.ts` (Node runtime startup), `src/lib/processing/worker.ts`, `company-fit.ts`, `src/lib/llm/classify.ts`, migration, `src/tests/company-fit.test.ts`. API: existing POST runs returns promptly; GET `…/runs/[runId]` exposes stage/status for inspection.

**DB and execution.** Store a renewable run lease with an ownership token and expiry. Start one polling loop in the Railway Node process after server startup; the loop discovers queued or expired runs on its own. Atomically claim a run, read a bounded chunk of distinct pending keys, call the provider outside the DB transaction, then update all matching eligible rows and stage progress in a transaction conditional on current ownership. Use a deterministic company profile per key, including description, industry, employee count, location and segment. Leave the completed company stage ready for title scoring. Persist errors and attempts separately from business rejection counts.

**Acceptance and proof.** `npx vitest run src/tests/company-fit.test.ts`. Against the PDF’s 51–500 software ICP, cover a software company with 200 employees, a construction company, and a software company with 5,000 employees. Test 5 surviving leads across 3 keys: 3 distinct evaluations and 5 lead outcomes on a successful run. Use structured JSON, Zod, temperature 0, bounded p-limit concurrency and capped exponential backoff with jitter honoring Retry-After. Inject malformed responses, a 429 and an exhausted retry. Persist error separately and block advancement for that company. Kill/restart between committed chunks; force lease expiry with an old response in flight. Only the current owner can commit and completed keys keep their outcomes. A crash after provider success but before commit can repeat that external call.

## 6. Title fit, final qualification and CSV export

**Goal.** Complete one campaign through the API. Files: `src/lib/processing/{title-fit,post-fit,finalize}.ts`, `src/lib/export/csv.ts`, worker stage dispatch, `src/app/api/campaigns/[id]/{leads,export}/route.ts`, `src/tests/qualification.test.ts`. Reuse lead state and run snapshots from earlier phases.

**DB and API.** Group only company-fit survivors by normalized title and applicable segment within the run. Send 40 unique keys per full batch (short tail allowed), validate each requested ID exactly once and copy decisions only to eligible leads. Then apply personal email, company-domain and name rules in that order. Finalize eligible rows as qualified only after both fits and all checks pass. Retain all rejected/error rows and reasons. GET `…/leads` paginates and filters by fit/status. GET `…/export` streams all qualified rows for the completed run in source order, with original headers and cleaned values; reject premature export.

**Acceptance and proof.** `npx vitest run src/tests/qualification.test.ts`. Use the CTOs/Engineering Managers/DevOps Leads example including “Chief Technology Officer” and “Marketing Manager”. Test 81 distinct titles as 40/40/1 and repeated titles across chunks. Missing/duplicate result IDs, retries and errors must never silently classify leads. For the Phase 3 fixture, arrange the 5 survivors to produce 4 company-fit, 1 company-no-fit; 3 title-fit, 1 title-no-fit; 1 personal email drop, 1 domain mismatch and 1 final qualified lead. Assert exported content, CSV quoting, exclusion of failed rows, exact prompt snapshots, and identical results after worker restart. Verify real sample CSV/ICP through the API and record observed counts; judge model answers separately from deterministic fixture counts.

## 7. Progress, metrics and the six reference views

**Goal.** Let a reviewer complete the workflow from the browser. Files: `src/lib/db/metrics.ts`, `src/app/api/campaigns/[id]/progress/route.ts`, `src/app/page.tsx`, `src/app/campaigns/{new,[id]}/page.tsx`, `src/components/` for uploads, progress, prompt editor, summary and results, app styles, and `src/tests/metrics.test.ts`. DB: derive aggregates from stored states and add indexes only where needed.

**API and screens.** The browser polls GET `…/progress` while active, stops at terminal status and can reconnect after refresh. Implement campaign dashboard, create/upload, processing progress, ICP/prompts, leads and overview as pages or tabs matching the wireframe. Files tab shows input metadata. Show editable drafts before start and the exact prompts used beside completed results. Paginate/filter on the server. Show actionable upload/provider failures.

**Acceptance and proof.** `npx vitest run src/tests/metrics.test.ts`. Return source records, import errors, imported leads, blank/malformed/duplicate drops, preprocessing survivors, company/title fit and no-fit lead counts, stage errors, personal-email/domain drops and qualified leads. Show distinct companies and distinct title/context keys evaluated separately from lead counts and request counts. Counts for the Phase 6 fixture must reconcile at every stage, even after later drops. Run an empty-survivor fixture (zero qualified, header-only export). Browser walkthrough: create, upload both inputs, edit a prompt, start, refresh mid-run, inspect counts, filter and download. Export row count must equal the final qualified count regardless of the visible page.

## 8. Scale, deploy and document the measured result

**Goal.** Verify the release on Railway before 4 Dec EOD. Files: `scripts/scale.*`, `src/tests/scale.test.ts`, `package.json`, `README.md`, `.env.example`. Use existing routes and schema. Restrict tuning to measured bottlenecks.

**Acceptance and proof.** Run `npm run scale -- --rows 30000` on a generated CSV matching the sample structure, with repeated companies/titles, known drops and a deterministic test-only client. Record wall time, peak process memory, batch sizes, provider calls versus distinct keys, throughput and reconciled counts. Prove streaming import/export, bounded parallelism, server pagination and one mid-run restart. Label simulated timings separately from a live sample run. Keep the scale runner outside the deployed application. Run the common gates and migration upgrade. On Railway, verify the public home and `/api/health`, upload the sample files, edit prompts, run with real credentials, reload progress and download a CSV whose record count matches the UI. Verify the public repository, local setup steps, env template and public app URL. Record actual measurements and deployment details in the README. Keep the service available through evaluation. Manual pause/resume controls are the first extra to defer.

## Ambiguities and proposed defaults

| Question | Proposed decision for approval |
| --- | --- |
| What counts as imported? | Count parsed leads, including preprocessing drops. Report parse errors separately so total source records = imported + parse errors. Count logical CSV records, including quoted multiline fields. If a corrupt file has no recoverable record boundary, report a file error and withhold the partial import. |
| Which duplicate survives? | First syntactically valid address in source order within that campaign, comparing trimmed lowercase addresses. Record every later repeat, including across chunk boundaries. |
| Missing company domain or identity? | Use the supplied company website when available. For scoring, fall back to normalized company name with consistent evidence. Isolate ambiguous identities instead of grouping unrelated rows by an empty key. Without a usable company domain at post-check time, exclude as unverified and show it in the domain-failure breakdown. |
| Which domain variants count? | Normalize host and subdomains using the public suffix list. For business domains allow matching registrable labels across TLDs. For a listed public provider require the exact normalized company host. This is a qualification heuristic. |
| What if the CSV contains conflicting company evidence or segments? | Select the most complete profile consistently, breaking ties by source row; split conflicting segment criteria. Pass segment evidence into both scoring prompts. Resolve header names against the real sample in Phase 3. |
| Scanned PDF, missing title, provider outage? | Request a text-based PDF if extraction yields no usable text. Record an unevaluable title or exhausted provider failure as an error, exclude it, expose the reason, and mark the run completed with errors when all remaining work is terminal. |
| Which provider and model? | Select a chat model supporting structured JSON and temperature 0. Configure key and model on the server, document exact variable names and test the real API in Phase 4. |
| Do prompt edits change prior results? | Allow edits before scoring. One immutable run per campaign covers the required workflow. A new campaign can use different prompts. Keep the old run inspectable. |
| What exactly is saved and exported? | Persist final membership and cleaned fields on lead rows. Export every qualified row in original order using the sample’s headers. Paginated inspection can include rejected rows with reasons. |

## Risks and deadlines

| Risk | Where it is addressed |
| --- | --- |
| Unavailable canonical Markdown or differences between sources | Reconcile before starting Phase 1; verify the sample inputs in Phases 3–4. |
| False drops or counts changing when checks move earlier | Phase 1 locks down literal examples; Phases 3, 6 and 7 verify stage ordering and counts. |
| Schema upgrade damages deployed campaign data | Phase 2 tests additive migrations against an existing scaffold campaign. |
| Multipart/body buffering, duplicate writes or incomplete uploads | Phase 3 streams and tests retries; Phase 8 measures memory with 30,000 rows. |
| Incorrect or costly classifications from empty prompts, shared titles or rate limits | Phases 4–6 verify snapshots, segment scoping, bounded calls, validation and error propagation. |
| Worker stops with an HTTP request, or a stale worker overwrites results | Phase 5 tests startup, lease expiry and guarded writes; Phases 6 and 8 exercise restarts. |
| Deployment passes a build but fails real uploads or real LLM calls | Exercise the Railway health route from Phase 2, real provider from Phase 4, full API by Phase 6, and deployed browser flow in Phase 8. Prioritize this path before optional controls or UI polish. |
