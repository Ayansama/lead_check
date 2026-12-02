# roister

## Overview

roister is a lead qualification app in development. The deployed scaffold provides a database health endpoint. Phase 1 adds independently tested email, domain and name rules for the qualification pipeline.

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

Next.js serves the home page and `/api/health` route. The server uses one shared `pg` pool with SSL and Drizzle ORM. Drizzle Kit manages the checked-in PostgreSQL migration. The `campaigns` table is the only application table so far.

## Large-dataset handling

The cleaning and validation functions process one record at a time and keep no list of leads in memory. Import and dataset benchmarks are planned for later phases.

## Cleaning and validation

`src/lib/validation/email.ts` checks ordinary business email syntax and returns a trimmed, lowercase duplicate key. `domain.ts` checks eligible addresses against the company website. A public mailbox passes only for its exact provider host. Business domains can match across TLDs by registrable label (using the public suffix list via tldts). A missing or unusable company host yields `unverified_domain`.

`src/lib/cleaning/names.ts` removes first-name honorifics and symbols, and cleans company suffixes and headlines for export. Run the assignment examples with `npx vitest run src/tests/cleaning.test.ts`.
