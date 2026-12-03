# roister

## Overview

roister is a lead qualification app in development. It creates campaigns, imports lead lists and identifies blank, malformed and duplicate email addresses.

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
- `LLM_API_KEY`: Reserved for later lead qualification features; unused by this foundation.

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

## Large-dataset handling

The server streams CSV parsing with backpressure and writes batches of up to 250 records in a single upload transaction. After publication, preprocessing locks one campaign per transaction and checks up to 250 rows in source order. An indexed lookup of earlier normalized emails keeps the first valid occurrence across batches. Each committed chunk can be resumed by resending the file. The 30,000-row benchmark is scheduled for Phase 8.

The supplied 49-column sample was uploaded through the production build to an isolated PostgreSQL 18 database. All 337 source records imported. Preprocessing dropped 114 for blank email, 6 for malformed email and 7 for duplicate email, leaving 210 for company evaluation. Replaying the upload returned identical counts and survivor IDs.

## Cleaning and validation

`src/lib/validation/email.ts` checks ordinary business email syntax and returns a trimmed, lowercase duplicate key. `domain.ts` checks eligible addresses against the company website. A public mailbox passes only for its exact provider host. Business domains can match across TLDs by registrable label (using the public suffix list via tldts). A missing or unusable company host yields `unverified_domain`.

`src/lib/cleaning/names.ts` removes first-name honorifics and symbols, and cleans company suffixes and headlines for export. Run the assignment examples with `npx vitest run src/tests/cleaning.test.ts`.
