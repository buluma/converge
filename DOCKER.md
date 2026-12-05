# Docker Usage

This project supports local production-style runs with Docker and Docker Compose.

## Prerequisites

- Docker Desktop (or Docker Engine + Compose plugin)
- A `.env` file in the repo root (`cp .env.example .env`) with a 32-byte base64
  `APP_ENCRYPTION_KEY` and a random `SESSION_SECRET` of at least 32 characters.
  Leave `REDMINE_BASE_URL` and `REDMINE_API_KEY` unset until you have valid
  credentials so the health endpoint skips the optional Redmine probe.
- To sign in the first time with the `.env` Redmine account ("Use .env
  Configuration"), also set a random `SETUP_TOKEN` and enter it on the login
  screen. Production refuses that bootstrap without one. Once an account
  exists, sign-in works as usual and the token is no longer needed.

## Quick Start

1. Build and start:

```bash
make up
```

2. Open dashboard:

- [http://localhost:3000](http://localhost:3000)

3. Tail logs:

```bash
make logs
```

4. Stop:

```bash
make down
```

## Database

Docker images run on PostgreSQL only. SQLite needs the native `better-sqlite3` addon behind the Prisma 7 adapter, and the images run on Bun, which cannot load it, so the `Dockerfile` refuses to build with the SQLite schema. SQLite still works for local development outside Docker.

### PostgreSQL schema and upgrades

On a new volume, `make up` waits for PostgreSQL, then the dashboard runs
`prisma migrate deploy` before starting the server. The baseline creates the
tables expected by the original migrations, which then run in order. Check
startup with `curl -f http://localhost:3000/api/health`.

When the original first migration is already recorded as applied, the
baseline skips creating tables. Prisma retains the existing migration
records and applies pending migrations. This also covers installations
previously provisioned with `prisma db push` and baselined using
`prisma migrate resolve`.

#### Existing volumes without usable migration history

If a volume is still empty except for the failed first migration from an
earlier startup attempt, mark that failed attempt rolled back and retry:

```bash
docker compose run --rm dashboard bunx prisma migrate resolve \
  --rolled-back 20260414000000_add_local_issue_support
make up
```

For a populated database with no migration history, back it up and identify
the release that provisioned it. Use that release's schema to verify the
database with `prisma migrate diff --from-config-datasource --to-schema=prisma/schema.prisma --exit-code`.
From that release, use `prisma migrate resolve --applied <migration-name>`
for each migration whose changes, including data changes, are already
present. Then upgrade normally. Startup requires a successful migration
deployment before serving requests.

## Migrating from SQLite to PostgreSQL

For Pi homelab installs that started on SQLite, see
[`docs/POSTGRES_MIGRATION.md`](docs/POSTGRES_MIGRATION.md) for the
end-to-end runbook (pre-flight, snapshot, swap, verify, rollback).

## Supabase Import To Local Docker Postgres

Use this when you want your Docker app to run against a local Postgres copy of Supabase data.

1. Import Supabase into local Docker Postgres:

```bash
make import-supabase SUPABASE_DATABASE_URL="postgresql://user:pass@host:5432/postgres"
```

Note: the import flow excludes Supabase-managed extension objects (`pg_graphql`, `supabase_vault`) so restore works on standard Postgres images.

2. Start the stack:

```bash
make up
```

3. Tail logs:

```bash
make logs
```

4. Stop the stack:

```bash
make down
```

## Data Persistence

- Postgres data lives in the `postgres-data` named volume.
- Result: issue cache and sync state survive container recreation.

## Common Commands

Rebuild after dependency or Dockerfile changes:

```bash
make up
```

Restart service only:

```bash
make restart
```

Run one-off command in container:

```bash
make shell
```

Show available targets:

```bash
make help
```

## Environment Notes

- Compose loads `.env` via `env_file`.
- `docker-compose.yml` is Postgres-based: it runs a `postgres` service alongside `dashboard`, and forces `DATABASE_URL=${DOCKER_POSTGRES_DATABASE_URL}` for the container regardless of what `.env` sets. Docker build generates the Prisma client from `prisma/schema.prisma`.
- There used to be a separate `docker-compose.postgres.yml` for this; it was folded into `docker-compose.yml` on 2026-07-16 after the two files' shared `container_name: redmine-dashboard` let a plain `docker compose up -d --build` (no `-f`) silently replace the Postgres-backed container with a SQLite-backed one from the (then still SQLite-only) default file. One canonical file now — there's no `-f` flag to get wrong.
- Plain HTTP deployments, including Pi/homelab access by IP and port, need `SECURE_COOKIES=false`. If this is missing while `NODE_ENV=production`, login succeeds on the server but the browser discards the `rd_session` cookie and redirects back to `/login`.
- HTTPS-only deployments can set `SECURE_COOKIES=true`.
- For first-run Redmine bootstrap, set:
  - `REDMINE_BASE_URL`
  - `REDMINE_API_KEY`

## Reset Local Docker Data

To wipe the Postgres volume and start fresh (destructive — this deletes all data in the `postgres-data` volume):

```bash
docker compose down -v
make up
```

To reset containers/networks:

```bash
docker compose down --remove-orphans
```
