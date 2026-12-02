# roister

## Overview

This is the deployable Next.js foundation for a lead qualification app. It currently provides a PostgreSQL connection, one migrated `campaigns` table, and a database health endpoint. Lead qualification features have not been added yet.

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

Placeholder: CSV import, batch processing, and large-dataset handling are outside this foundation's scope. Document the implemented approach when those features are added.
