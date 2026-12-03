# roister

## Overview

roister is a lead qualification app in development. It preprocesses lead lists, generates editable company-fit and title-fit prompts from an ICP PDF, and snapshots the reviewed prompts for scoring.

## Local setup

1. Run `npm install`.
2. Copy `.env.example` to `.env` and fill in the Neon connection strings.
3. Run `npm run db:migrate` to apply the checked-in migration.
4. Run `npm run dev` and open `http://localhost:3000`.
5. Open `/api/health` to check the database connection.

For a Node.js deployment such as Railway, set the environment variables, run `npm run build` during deployment, and use `npm start` as the start command. The start script applies migrations before serving requests.

## Environment variables

- `DATABASE_URL`: Neon pooled PostgreSQL connection string for application requests.
- `DATABASE_URL_UNPOOLED`: Neon direct PostgreSQL connection string for migrations. Falls back to `DATABASE_URL` if omitted.
- `LLM_API_KEY` is the server-side Groq API key used to generate prompts.
- `LLM_MODEL` selects the Groq chat model. It defaults to `openai/gpt-oss-20b` and must support strict JSON Schema output and temperature zero.

## Architecture

Next.js serves the home page, health endpoint and campaign API. The server uses one shared pg pool with SSL and Drizzle ORM. Drizzle Kit applies the migrations in order. Each lead belongs to a campaign and retains its raw input, normalized keys and nullable stage outcomes.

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

Once reviewed, send `POST /api/campaigns/{id}/runs`. One transaction stores the exact prompts, SHA-256 hashes and model in `processing_runs`, links eligible leads and queues company fit. Repeating the request returns the existing run. Use `GET /api/campaigns/{id}/prompts` to reload the drafts and frozen snapshot. Phase 5 will process queued runs.

Run `npx vitest run src/tests/prompts.test.ts` for isolated PDF, database, provider and API tests. Run `npm run smoke:llm` for a live Groq check with a synthetic ICP. The command checks that both prompts include the segment and that the title prompt includes its decision-maker.

## Large-dataset handling

The server streams CSV parsing with backpressure and writes batches of up to 250 records in a single upload transaction. After publication, preprocessing locks one campaign per transaction and checks up to 250 rows in source order. An indexed lookup of earlier normalized emails keeps the first valid occurrence across batches. Each committed chunk can be resumed by resending the file. The 30,000-row benchmark is scheduled for Phase 8.

The supplied 49-column sample was uploaded through the production build to an isolated PostgreSQL 18 database. All 337 source records imported. Preprocessing dropped 114 for blank email, 6 for malformed email and 7 for duplicate email, leaving 210 for company evaluation. Replaying the upload returned identical counts and survivor IDs.

Prompt generation runs once per requested draft pair, independent of lead count. The run stores one copy of the reviewed pair and assigns its ID to eligible leads in one SQL update. In the production HTTP check, the supplied two-page PDF yielded 1,635 characters. A separate synthetic ICP exercised live generation and review. Starting twice returned the same snapshot and linked all 210 eligible sample leads to one queued run.

## Cleaning and validation

`src/lib/validation/email.ts` checks ordinary business email syntax and returns a trimmed, lowercase duplicate key. `domain.ts` checks eligible addresses against the company website. A public mailbox passes only for its exact provider host. Business domains can match across TLDs by registrable label (using the public suffix list via tldts). A missing or unusable company host yields `unverified_domain`.

`src/lib/cleaning/names.ts` removes first-name honorifics and symbols, and cleans company suffixes and headlines for export. Run the assignment examples with `npx vitest run src/tests/cleaning.test.ts`.
