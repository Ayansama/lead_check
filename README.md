# roister

## Overview

roister qualifies lead lists against an ICP PDF. Review the generated company and title prompts, start the run, then inspect the lead decisions and download the cleaned, qualified CSV.

## Local setup

1. From the directory containing `package.json`, run `npm ci`.
2. Copy `.env.example` to `.env`. Set both Neon connection strings and the Groq API key. The model has a default.
3. Run `npm run db:migrate` to apply the checked-in migrations.
4. Run `npm run dev` and open `http://localhost:3000`.
5. Open `/api/health` to check the database connection.

For a Node.js deployment such as Railway, set the environment variables, run `npm run build` during deployment, and use `npm start` as the start command. The start script applies migrations before serving requests.

The [public repository](https://github.com/Ayansama/lead_check) tracks the Railway service. On 3 December 2026, GitHub's latest successful Railway deployment pointed to `0492103`, the database-health scaffold. Verification of the campaign workflow on the public service is pending deployment of the new code and confirmation of the service domain.

## Environment variables

- `DATABASE_URL`: Neon pooled PostgreSQL connection string for application requests.
- `DATABASE_URL_UNPOOLED`: Neon direct PostgreSQL connection string for migrations. Falls back to `DATABASE_URL` if omitted.
- `LLM_API_KEY` is the server-side Groq API key for prompt generation, company scoring and title scoring.
- `LLM_MODEL` selects the Groq scoring model. It defaults to `openai/gpt-oss-20b` and must support strict JSON Schema output and temperature zero.
- `PROMPT_LLM_MODEL` selects the Groq model for drafting company and title prompts. It defaults to `openai/gpt-oss-120b`. Generated drafts are checked for repeated instructions and embedded response schemas before saving; the draft records its generation model, while the processing run records its scoring model.
- `GROQ_RPM` and `GROQ_TPM` default to 30 and 8000. Set them to the limits on your Groq account. The shared limiter targets 80% of each and reconciles estimated tokens against reported usage.
- For optional Workers AI scoring, set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` on the server. After migration, run `npm run smoke:cloudflare` against synthetic company and title fixtures. Check the current free allocation in the Workers AI dashboard. Set `CLOUDFLARE_FALLBACK_ENABLED=true` for new runs after the smoke check passes. The fallback model is `@cf/zai-org/glm-4.7-flash`. The token and account ID stay server-side.

## Architecture

Next.js serves the campaign dashboard, detail pages, health endpoint and campaign API. The server uses one shared pg pool with SSL and Drizzle ORM. Drizzle Kit applies the migrations in order. Each lead belongs to a campaign and retains its raw input, normalized keys and nullable stage outcomes.

### Browser workflow

From **Campaigns**, choose **Create campaign**, name it, and upload the CSV and ICP PDF. Open **Prompts** to generate and edit both drafts, then start qualification. **Overview** shows progress and stage counts. Refreshing the page reconnects to the saved run. **Files** shows input metadata. **Leads** supports server-side filters and pagination, links to the frozen prompts and downloads the full qualified CSV.

The interface uses shadcn/ui components, Tailwind CSS and a locally served DM Sans font. While a run is active, the browser polls `GET /api/campaigns/{id}/progress` every two seconds after the previous request finishes. Polling stops at completion. The endpoint reads counters and lead aggregates within one read-only PostgreSQL snapshot. Each stage counts its own stored outcome, so later drops preserve earlier fit counts. Unique evaluations and provider requests appear separately. The results table requests 25 leads at a time.

Create a draft with `POST /api/campaigns` and a JSON body such as `{"name":"Market research"}`. List active campaigns with `GET /api/campaigns`. Use `GET` or `PATCH` on `/api/campaigns/{id}` to view or rename one. `DELETE` archives it and preserves its leads. Archived campaigns disappear from active API reads. Campaign tests run the route handlers and migrations on an isolated in-memory PostgreSQL engine (PGlite).

### CSV import

Send a UTF-8 CSV as the request body. In PowerShell, replace `CAMPAIGN_ID` and the path with your draft campaign ID and file.

```powershell
curl.exe -X POST "http://localhost:3000/api/campaigns/CAMPAIGN_ID/import" -H "Content-Type: text/csv" -H "X-Filename: leads.csv" --data-binary "@C:/path/to/leads.csv"
```

The importer requires the sample's `Email`, `First Name`, `Last Name`, `Title`, `Company Name` and `Company Website` headers. It accepts additional columns and any column order. Headers must be unique and nonblank. The campaign retains the filename (default `leads.csv`), original header order and SHA-256 of the file bytes. Each lead stores the original field values and a one-based data-record number. A quoted multiline field belongs to one record.

The response reports source records, imported leads, import errors, email drops by reason and preprocessing survivors. Rows with the wrong number of fields or a null character get a diagnostic in `import_errors`. An unreadable CSV or disconnected upload rolls back the import. Resend the entire file after an interruption. Once published, the same bytes resume or replay preprocessing. Different bytes return HTTP 409.

### ICP, prompt review and run start

Use a text-based PDF of up to 5 MiB, 100 pages and 60,000 extracted characters. Upload it before or after the CSV. The server stores its filename and extracted text. Generation sends that text to Groq in one request for both prompts. The lead list stays in PostgreSQL.

With the server running, replace `CAMPAIGN_ID` and the file path in this PowerShell example. Finish the CSV import before generating the prompts.

```powershell
$campaignUrl = "http://localhost:3000/api/campaigns/CAMPAIGN_ID"
Invoke-RestMethod "$campaignUrl/icp" -Method Post -ContentType application/pdf -InFile "C:/path/to/icp.pdf" -Headers @{"X-Filename"="icp.pdf"}
Invoke-RestMethod "$campaignUrl/prompts" -Method Post
Invoke-RestMethod "$campaignUrl/prompts"
```

To edit, send `PATCH` to the same prompts endpoint with a JSON object containing `companyPrompt`, `titlePrompt`, or both. Edits preserve whitespace. Replacing the ICP with different text clears the drafts. If an edit or replacement takes place during generation, the older response receives HTTP 409.

Once reviewed, send `POST /api/campaigns/{id}/runs`. One transaction stores the exact prompts, SHA-256 hashes and model in `processing_runs`, links eligible leads and queues company fit. Repeating the request returns the existing run. Use `GET /api/campaigns/{id}/prompts` to reload the drafts and frozen snapshot.

### Company-fit worker

Next.js starts one polling loop in the same Node process as the API, including on Railway. After starting a run, poll `GET /api/campaigns/{id}/runs/{runId}` for stage, status, distinct company and title evaluations, provider attempts, and company-fit lead counts. The worker discovers queued runs and expired leases on startup and continues through title fit, post-fit checks and final qualification.

Company keys use the website hostname, ignoring a leading `www.`. With no usable website, the key combines the cleaned company name with available geography and industry. Rows without enough identifying evidence get individual keys. An explicit CSV `Segment` separates different segment criteria. For the supplied single-segment CSV, the reviewed campaign prompt supplies the segment. The worker uses the profile with the most populated company fields for each key, breaking ties by earliest source record.

The worker prepares keys in groups of 250 leads and sends up to eight distinct company profiles in one request. It verifies a one-to-one match between submitted keys and returned decisions. Oversized batches split before dispatch. Repeatedly invalid batches split to isolate bad entries. Each committed company or title decision stores the provider and model. The processing run freezes its primary model, optional fallback model, and reviewed prompts at start.

Each provider handles one request at a time. A 429 stores the account cooldown in Postgres. The worker honors retry and relevant reset headers, or backs off from 30 seconds to 15 minutes when the provider gives no usable hint. On Groq waits longer than two minutes, an eligible run tries Cloudflare. When both providers must wait, the run queues until the earlier retry time and keeps pending leads eligible. Progress reports the waiting provider and retry time. Interactive prompt generation uses Groq and returns HTTP 429 with a retry time. Schema-invalid decisions and exhausted non-quota failures remain operational errors.

Each lease lasts 60 seconds and renews every 15 seconds while scoring. Lead outcomes and run counters commit together after the database checks ownership and expiry. Restarting resumes pending keys. A crash after a provider reply and before its database commit can repeat that call. Attempt counts include dispatched retries and deferred batches that reached a fenced commit. Distinct evaluation counts advance when a decision or terminal error is recorded.

Run `npx vitest run src/tests/prompts.test.ts` for isolated PDF, database, provider and API tests. After applying migrations, run `npm run smoke:llm` for a live Groq check with a synthetic ICP. It generates prompts, then checks four company decisions and five title decisions, including a matching company with unknown optional signals, explicit exclusions, seller/customer separation, and primary and secondary buyers. Generation instructions preserve core criteria, optional positive signals, negative signals and explicit disqualifiers, and leave the output schema to the batch evaluator. Review generated drafts before starting a run. Existing frozen runs retain their original prompts.

### Qualification and export

Only leads whose companies passed enter title scoring. Each request uses the frozen title prompt and model and carries up to 40 unique normalized title/segment pairs. Each returned ID must occur exactly once. Failed batches retain diagnostics and count as errors after retries. A missing title records an error without a provider call.

After both fits pass, the worker checks public-mailbox and company domains, cleans first and company names, and persists final membership. Runs end as `completed` or `completed_with_errors`. Both allow export. Input rows, including drops and errors, remain available for inspection.

- `GET /api/campaigns/{id}/leads?page=1&pageSize=50` returns source-ordered rows and a filtered total. Page size ranges from 1 to 100. Filter by `companyFit` or `titleFit` (fit, no_fit, error), or `status` (qualified, pending, dropped, error). Dropped includes every row with a drop reason.
- `GET /api/campaigns/{id}/export` streams all qualified rows in original order, using the original headers and cleaned First Name and Company Name. An empty result downloads as a header-only CSV. An unfinished campaign returns HTTP 409.
- Run `npx vitest run src/tests/qualification.test.ts` to verify batch boundaries, restart recovery, malformed replies, reconciled fixture counts and export quoting.

## Large-dataset handling

A Chrome walkthrough of the local production build used a synthetic 32-row CSV, a text-based ICP PDF, PostgreSQL and the live Groq provider. Three preprocessing drops left 29 leads sharing one company and one title. One company request and one title request scored them. One personal-email drop left 28 qualified leads. After a mid-run refresh, the UI showed the saved result and the exact edited prompt. Exporting with the dropped-leads filter selected still produced all 28 qualified rows across the 25-row page boundary.

The full supplied CSV and ICP were exercised through the local production HTTP API with Groq and isolated PostgreSQL. Of 337 imported rows, 210 survived preprocessing. Across 147 unique company evaluations and 356 provider attempts, 10 leads passed, 134 received no_fit, and 66 had a company-evaluation error. Seven distinct title keys fit in one request. Nine leads passed title fit and one received no_fit. All nine passed post-fit checks. The qualified API total and parsed CSV record count both equaled nine. This run finished as `completed_with_errors`. These are observed model outcomes for that run.

The server streams CSV parsing with backpressure and writes batches of up to 250 records in a single upload transaction. After publication, preprocessing locks one campaign per transaction and checks up to 250 rows in source order. An indexed lookup of earlier normalized emails keeps the first valid occurrence across batches. Each committed chunk can be resumed by resending the file.

### Reproduce the local scale benchmark

The 4 December 2026 fresh sample campaign used the supplied CSV/PDF, reviewed segment prompts and Groq on isolated PostgreSQL. Of 337 rows, 210 survived preprocessing. The worker scored 147 company keys in 21 requests, with five fit leads and 205 no-fit leads. One request scored five title keys, four titles passed, and one domain mismatch left three qualified leads. The parsed export contained three rows. Qualification took 479.74 seconds with zero classification errors. These decisions reflect that prompt and model. Cloudflare was verified separately on synthetic company and title fixtures.

To reproduce the sample acceptance run, build the app and run `node scripts/verify-sample.mjs <sample-csv-path> <icp-pdf-path>` with the same PostgreSQL prerequisites as the benchmark below. The script starts a temporary local database and uses the configured real providers.

On 4 December 2026 the updated production build processed the 30,000-row synthetic fixture in 85.2 seconds, including 63.5 seconds of restart and quota recovery. It scored 240 company keys in 30 successful batches plus one forced 429, then scored 166 title keys in five batches. It exported all 6,000 qualified leads with zero classification errors. Peak app RSS was 212.6 MiB. The simulated provider makes this a worker and database benchmark.

On 3 December 2026 the production build processed 30,000 synthetic source records (26,775,494 bytes in 404 upload chunks) on Windows with Node 20.14 and PostgreSQL 18.4. The benchmark used a simulated provider. Campaign creation through streaming export took **84.37 seconds**, or **355.6 source records per second**. Import and preprocessing took 9.53 seconds. The total includes 61.34 seconds from process termination to observing a newly committed company batch after lease recovery. Peak resident memory was 200.7 MiB for the app and 91.9 MiB for the driver.

| Stage | Observed result |
| --- | --- |
| Import | 27,000 leads and 3,000 records with the wrong column count |
| Preprocessing | 3,000 blank, 3,000 malformed and 3,000 duplicate emails. 18,000 survivors |
| Company fit | 15,000 fit and 3,000 no-fit leads. 240 unique companies, 240 requests, peak concurrency of 3 |
| Title fit | 12,000 fit and 3,000 no-fit leads. 166 unique title/context keys in batches of 40, 40, 40, 40 and 6 |
| Post-fit checks | 3,000 personal emails and 3,000 domain mismatches |
| Final and export | 6,000 qualified. All 6,000 exported with the original headers and in source order |

The import and export use database batches of up to 250 records. The run completed with zero classification errors. All eight company decisions saved before restart were reused. The measured scoring time includes synthetic responses. The Groq sample results above cover actual provider behavior.

Install PostgreSQL server tools with `initdb` and `pg_ctl` on PATH, or set `PG_BIN` in your shell to their directory. For example, in PowerShell use `$env:PG_BIN = 'C:\Program Files\PostgreSQL\18\bin'`. Run these commands from the repository root.

```sh
npm run build
npm run scale -- --rows 30000
```

The runner creates a loopback-only PostgreSQL cluster in a temporary directory, upgrades a campaign created under the first migration, and reapplies the migrations to check replay. It starts the production Next.js build with a deterministic provider loaded only in the benchmark subprocess. It generates a 49-column CSV incrementally, uploads a synthetic ICP, freezes the generated prompts, and kills the app after its first eight company decisions commit. A new process resumes using the normal lease timeout. The runner checks every stage count, unique evaluations, provider calls, filtered pagination and the full streamed export in source order. It reports elapsed time and peak resident memory for the Next.js and driver processes separately. PostgreSQL memory is outside those measurements.

The supplied 49-column sample was uploaded through the production build to an isolated PostgreSQL 18 database. All 337 source records imported. Preprocessing dropped 114 for blank email, 6 for malformed email and 7 for duplicate email, leaving 210 for company evaluation. Replaying the upload returned identical counts and survivor IDs.

Prompt generation runs once per requested draft pair, independent of lead count. The run stores one copy of the reviewed pair and assigns its ID to eligible leads in one SQL update. In the production HTTP check, the supplied two-page PDF yielded 1,635 characters. A separate synthetic ICP exercised live generation and review. Starting twice returned the same snapshot and linked all 210 eligible sample leads to one queued run.

In a local production-build recovery check with PostgreSQL 18 and Groq, the first Node process committed one company and exited. After the lease expired, Next.js picked up the remaining two. The five-lead software ICP fixture finished with three fit leads, two business rejections, zero errors and three provider attempts in total. A separate empty run reached the title stage with zero company evaluations.

## Cleaning and validation

`src/lib/validation/email.ts` checks ordinary business email syntax and returns a trimmed, lowercase duplicate key. `domain.ts` checks eligible addresses against the company website. A public mailbox passes only for its exact provider host. Business domains can match across TLDs by registrable label (using the public suffix list via tldts). A missing or unusable company host yields `unverified_domain`.

`src/lib/cleaning/names.ts` removes first-name honorifics and symbols, and cleans company suffixes and headlines for export. Run the assignment examples with `npx vitest run src/tests/cleaning.test.ts`.
