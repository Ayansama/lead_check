# LeadCheck

LeadCheck uses AI to check whether companies and job titles in a lead list match your ideal customer profile (ICP). Upload a CSV and a text-based ICP PDF, review the scoring prompts, and export qualified leads. You can also see why individual leads were rejected.

[Try LeadCheck on Railway](https://leadcheck-production.up.railway.app/) · [View the source on GitHub](https://github.com/Ayansama/lead_check)

The first load may be slow if the host has been sleeping.

## Quick start

1. Create a campaign in [LeadCheck](https://leadcheck-production.up.railway.app/). Upload your own files or try the [sample lead list](samples/roister_cloud_devops_test.csv) and [sample ICP](samples/Roister_ICP_v6_cloud_devops_segment.pdf).
2. Generate and review the prompts for company fit and job title fit, then select **Start qualification**. Follow progress in **Overview**.
3. Open **Leads** to filter results and export qualified leads as a CSV. Compare the sample run with the [expected results](samples/roister_cloud_devops_expected.csv). Model decisions may vary.

## How the pipeline works

The order is **preprocess → prompts → company fit → title fit → post-fit checks → final qualification**. Import retains each valid CSV row as JSON; preprocessing rejects blank, malformed, and repeated email addresses. The ICP PDF becomes two editable prompts. Company and title classification use those frozen prompts. Post-fit checks then validate email/domain and clean names. Final qualification marks only rows that passed every required stage; rejected rows remain available with their reasons.

| Deterministic rule      | Implemented behavior                                                                                                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email                   | Trim and lowercase for deduplication; keep the first valid occurrence. Blank and malformed addresses have separate drop reasons.                                                                                                              |
| Missing company website | Company fit can still use a normalized company name plus location/industry to group consistent records; ambiguous records stay separate. A lead that reaches post-fit with no verifiable company domain is dropped as `unverified_domain`.    |
| Business-domain match   | Compare registrable domains with public/private suffix parsing. Subdomains match their parent; `acme.io` and `acme.com` match by registrable label. Multi-part suffixes such as `.co.uk` are parsed correctly. Unrelated labels do not match. |
| Public email exception  | A listed public mailbox is accepted only when its email domain exactly equals the company website host, for example `jane@gmail.com` at `gmail.com`. At `acme.com` it is `personal_email`; `mail.gmail.com` is not an exact exception.        |
| Name cleanup            | Remove applicable honorifics, emoji, trailing company suffixes, and headline text; preserve ordinary multiword names. Cleaned values appear in the export.                                                                                    |
| LLM outcome             | `fit` and `no_fit` are model decisions. `error` means no valid decision was obtained after retries; it is retained separately and never silently counted as `no_fit`. A run with such rows ends as `completed_with_errors`.                   |

## Architecture

One Next.js/TypeScript service serves the UI and API and starts the background worker in the Node runtime. Neon Postgres stores campaigns, imported rows, run state, and provider cooldowns. There is no separate queue service.

```mermaid
flowchart LR
  UI[Next.js UI] --> API[Route handlers]
  API --> DB[(Neon Postgres)]
  API --> PDF[PDF extraction and prompt drafting]
  DB <--> Worker[In-process worker]
  Worker --> LLM[Groq; optional Cloudflare scoring fallback]
  Worker --> DB
  UI -->|poll progress| API
```

| Module                                                                                         | Responsibility                                                                                               |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [`src/lib/validation`](src/lib/validation) and [`src/lib/cleaning`](src/lib/cleaning)          | Pure email/domain rules and name cleanup.                                                                    |
| [`src/lib/csv`](src/lib/csv), [`src/lib/pdf`](src/lib/pdf), [`src/lib/export`](src/lib/export) | Stream CSV input, extract selectable PDF text, stream qualified CSV output.                                  |
| [`src/lib/llm`](src/lib/llm)                                                                   | Generate prompts; call structured-output chat APIs; validate replies; pace requests and track cooldowns.     |
| [`src/lib/processing`](src/lib/processing)                                                     | Import preprocessing, run creation, worker leases, company/title scoring, post-fit checks, and finalization. |
| [`src/lib/db`](src/lib/db) and [`src/app/api`](src/app/api)                                    | Drizzle schema/queries, metrics, campaign and workflow endpoints.                                            |

The [`leads` table](src/lib/db/schema.ts) is the state machine. Its nullable `drop_reason`, `company_fit`, `title_fit`, `post_check`, and `qualified` columns record progress. Each stage selects eligible rows whose own stage result is still null, commits a chunk, then advances. A [leased run](src/lib/processing/worker.ts) is claimed with row locking; an expired lease can be reclaimed after a restart, and the old owner cannot commit a late response. A provider call interrupted before its result commits may be repeated.

Prompt generation extracts text from a PDF, drafts separate company/title criteria, and allows edits before the run starts. [Starting a run](src/lib/processing/runs.ts) freezes both exact prompt texts, SHA-256 hashes, and the scoring model. There is one run per campaign; prompts become read-only after starting.

| Table             | Relationship and purpose                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `campaigns`       | Campaign identity, CSV/ICP metadata, extracted ICP text, and editable prompt drafts.         |
| `leads`           | Many per campaign; raw JSON row, cleaned fields, stage outcomes, and optional run reference. |
| `import_errors`   | Many per campaign; source record and diagnostic for unusable CSV rows.                       |
| `processing_runs` | One per campaign; frozen prompts/model, stage, lease, attempts, and evaluation counts.       |
| `provider_quotas` | Per-provider retry time and consecutive 429 count.                                           |

The worker starts from [Next instrumentation](src/instrumentation.ts) and checks for unfinished runs. Starting a campaign wakes the worker as soon as Postgres saves the run. When only deferred or leased runs remain, the worker schedules its next check for the earliest retry or lease expiry. With no pending work, it stops querying Postgres. This design assumes one long-running Node process that handles both the API and the worker.

## Processing large lead lists

The [importer](src/lib/csv/import.ts) reads the CSV a piece at a time and writes up to 250 rows at once, keeping the original columns and row order. Cleaning and final checks also save progress in groups of 250 rows. Leads from the same company share one company decision, with up to eight companies checked in each LLM request. Repeated titles within the same segment share one title decision, with up to 40 different titles checked per request.

The app sends one request at a time to each LLM provider and spaces requests to stay within the configured limits. It checks every response before saving a decision and retries temporary failures. If a provider returns a rate-limit error, the app waits until the provider says to retry. Without a supplied retry time, it waits 30 seconds and doubles the wait after repeated rate limits, up to 15 minutes. Retry times are saved in Postgres so processing can resume after a restart. When enabled, Cloudflare can handle company and title checks if the Groq wait exceeds two minutes. Prompt generation uses Groq.

The page regularly fetches [progress updates](src/app/api/campaigns/[id]/progress/route.ts) while processing runs in the background. The server filters leads and returns at most 100 per page. Database indexes speed up finding pending work and matching emails, companies, and titles. Export writes qualified rows in their original order without loading the whole list into memory.

| Measure                                                    |                                                                     Observed |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------: |
| Source CSV records / imported leads                        |         30,000 / 27,000 (3,000 invalid-width rows recorded as import errors) |
| Unique companies / unique title-and-segment keys evaluated |                                                                    240 / 166 |
| Simulated provider requests                                | 37 total: 1 prompt, 31 company attempts (including one 429), 5 title batches |
| Total elapsed / import and preprocessing                   |                                                             87.05 s / 9.90 s |
| Restart-to-resumed-work delay                              |                                                                      63.52 s |
| Peak app / benchmark-driver resident memory                |                                                       207.91 MiB / 91.85 MiB |
| Approximate input / output / total tokens                  |                                                     94,824 / 5,281 / 100,105 |
| Qualified rows exported                                    |                                                                        6,000 |

The token figures are a **UTF-8 bytes ÷ 3 proxy** over actual synthetic request and response JSON, using the same approximation as the app's quota estimator. The fixture does not return provider-reported token usage. To reproduce the run, build first, install local PostgreSQL binaries (`initdb` and `pg_ctl` on `PATH`, or set `PG_BIN` to their directory), then run:

```sh
npm run build
npm run scale -- --rows 30000
```

The benchmark creates and removes its own temporary database, exercises migrations, import, processing, restart recovery, pagination, and export. It does not send the sample CSV or ICP to an external provider.

## Local setup

You need Node.js and npm, a Neon Postgres database, and a Groq API key. LeadCheck was tested with Node.js 20.14.0 and npm 10.9.2.

```sh
git clone https://github.com/Ayansama/lead_check.git
cd lead_check
npm ci
```

Copy [`.env.example`](.env.example) to `.env` and fill in the two Neon URLs and `LLM_API_KEY`. Create the Neon database/branch before migrating. Keep `.env` local; do not commit secrets. Then:

```sh
npm run db:migrate
npm run dev
```

Open the local URL printed by Next.js and follow the [quick start](#quick-start) with the local app. The production start command is `npm start`; it runs migrations before `next start`. For the checks:

```sh
npm run lint
npm test
npm run build
```

## Environment variables

The names below match [`.env.example`](.env.example) exactly. Examples are placeholders or safe defaults, not credentials.

| Name                          | Purpose                                                                                                   | Example                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `DATABASE_URL`                | App runtime Postgres connection; use Neon's pooled URL.                                                   | `postgresql://USER:PASSWORD@HOST-pooler.neon.tech/DB?sslmode=verify-full` |
| `DATABASE_URL_UNPOOLED`       | Direct Neon URL preferred by Drizzle migrations; migration config falls back to `DATABASE_URL` if absent. | `postgresql://USER:PASSWORD@HOST.neon.tech/DB?sslmode=verify-full`        |
| `LLM_API_KEY`                 | Server-side Groq key for drafting and scoring.                                                            | `<GROQ_API_KEY>`                                                          |
| `LLM_MODEL`                   | Groq scoring model.                                                                                       | `openai/gpt-oss-20b`                                                      |
| `PROMPT_LLM_MODEL`            | Groq model for ICP-to-prompt drafting.                                                                    | `openai/gpt-oss-120b`                                                     |
| `CLOUDFLARE_ACCOUNT_ID`       | Workers AI account ID for optional scoring fallback.                                                      | `<32_HEX_CHARACTER_ID>`                                                   |
| `CLOUDFLARE_API_TOKEN`        | Workers AI token for optional scoring fallback.                                                           | `<CLOUDFLARE_API_TOKEN>`                                                  |
| `CLOUDFLARE_FALLBACK_ENABLED` | Enable fallback for long Groq scoring quota waits after credentials are configured.                       | `false`                                                                   |
| `GROQ_RPM`                    | Local request pacing limit.                                                                               | `30`                                                                      |
| `GROQ_TPM`                    | Local token pacing estimate/budget.                                                                       | `8000`                                                                    |

Use the connection-pooling switch in Neon for `DATABASE_URL`; turn it off for `DATABASE_URL_UNPOOLED`. The app reads `DATABASE_URL`; [Drizzle's migration config](drizzle.config.ts) prefers the unpooled URL.

## Testing

```sh
npm run lint
npm test
npm run build
```

Lint and the production build pass. The Vitest suite has **119 passing tests across 11 files**, covering campaign lifecycle, migrations and import replay, PDF/prompt validation and snapshots, company/title batching, quota fallback and errors, idle worker wakeups, retry scheduling, lease recovery, progress counts, filtering, and CSV export. The 30,000-row benchmark provides an additional end-to-end check with a temporary real Postgres server and simulated LLM responses. Vitest uses PGlite and mocked chat clients. Run `npm run smoke:llm` with credentials set to check the real provider.

The [cleaning tests](src/tests/cleaning.test.ts) include these assignment examples verbatim: `Dr. Mary Ann` → `Mary`; `Jane Smith` → `Jane Smith`; `Dr. Jane` → `Jane`; `Prof. John` → `John`; `Acme Inc` → `Acme`; `Northwind LLC` → `Northwind`; `Example Ltd.` → `Example`; `Forceget Supply Chain Logistics - Powered by AI` → `Forceget Supply Chain Logistics`; and `TFWW, Inc (TForce Worldwide)` → `TForce Worldwide`. The same file checks `jane@gmail.com` at `acme.com` versus `gmail.com`, `lee@otherco.com` at `acme.com`, and `pat@acme.io` / `john@acme.com` at `acme.com`. [Company-fit tests](src/tests/company-fit.test.ts) use a software ICP with 51–500 employees and example records for software/200, construction/200, and software/5,000; the chat decision in that test is mocked. [Qualification tests](src/tests/qualification.test.ts) exercise `Chief Technology Officer` and `Marketing Manager`, including a 40/40/1 title batch.

## Deployment

Deploy as **one Node web service** on Render or Railway, backed by Neon Postgres. Set the environment variables above, use `npm ci && npm run build` to build, and start with `npm start`. The [start script](package.json) applies migrations before launching Next.js. If the host sleeps, pending work resumes when the service starts again.

Use `GET /api/live` for Render’s **Health Check Path**. It verifies that the web server responds without querying Neon. Use `GET /api/health` to check database connectivity manually. It runs `SELECT 1` and returns `200` on success or `503` on failure. Frequent calls to this endpoint can keep Neon awake.
