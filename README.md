# Budgey

A private, self-hosted household envelope budget, cash tracker, multi-source importer, savings projector, and double-entry accounting app. Powered by React + Vite, Express TypeScript, and a single-file **SQLite** database (`node:sqlite`, zero external DB server), ready to deploy with **Docker**.

## Features

- **Simple SQLite Database**: Zero external database server needed. Uses Node's built-in `node:sqlite` (`WAL` mode, foreign keys enforced, serialized `BEGIN IMMEDIATE` transactions, automatic startup migrations, and one-click `.sqlite` online backups).
- **Multi-Source Expenses & Field Mapping Wizard**: Upload CSV, TSV, semicolon-delimited bank exports, or JSON arrays. Auto-detects headers and shows a live sample preview, includes one-click bank/card presets, maps columns (`date`, `payee`, `amount` or `debit`/`credit`, `category`, `type`, `memo`, `external_id`, `currency`), strips currency symbols, deduplicates, lets you assign/override envelopes per row, and commits atomically.
- **Multi-Account & Cash Tracking**: Track checking, savings, cash wallets, and credit cards together. Includes ATM/cash top-ups, quick cash expense logging, and physical cash count reconciliation with optional audited variance adjustments.
- **Envelope Budgeting**: Unassigned funds pool, rollover vs monthly-reset envelopes, annual targets, additive allocations, atomic envelope-to-envelope transfers, split expenses, and linked refunds.
- **Savings Projections & Goals**: Live ledger baseline (net liquid savings, average monthly savings, savings rate, emergency runway), interactive compounding & inflation-adjusted projection simulator with SVG chart, saved scenarios, and milestone savings goals.
- **Double-Entry Accounting & Wealth**: Balanced General Journal, Account Registers with running balances and reconciliation status, Trial Balance (`Debits = Credits`), Income Statement (P&L), Balance Sheet, Investment Portfolios, and CSV + SQLite exports.

## Quick Start with Docker

```sh
docker compose up -d --build
```

Open **http://localhost:3100** in your browser. Data is persisted automatically in the `budgey_data` volume at `/data/budgey.sqlite`.

### Protecting Access with a Passphrase (Recommended for LAN / Internet)

```sh
AUTH_MODE=password APP_PASSWORD="your-strong-passphrase" docker compose up -d --build
```

### Behind a Reverse Proxy (Caddy / Cloudflare Access)

Set `AUTH_MODE=header`, `PUBLIC_ORIGIN=https://budget.example.com`, `TRUSTED_IDENTITY_HEADER=x-hermes-verified-email`, and `ALLOWED_EMAIL=you@example.com`.

## Local Development (Node 22.13+ / 24+)

```sh
npm install
cp .env.example .env
npm run migrate
npm run dev
```

Visit **http://localhost:3100**.

Optional fictional demo dataset on a clean development database:

```sh
SEED_DEMO=yes npm run seed
```

## Production Build & Tests

```sh
npm run typecheck
npm test
npm run build
```

## Backups & Restore

- **From the UI**: Go to **Accounting → SQLite Backup ⤓** (`GET /api/backup/sqlite`) to download a consistent online SQLite snapshot.
- **From Docker**: Copy `/data/budgey.sqlite` from the `budgey_data` volume (e.g. `docker compose cp budgey:/data/budgey.sqlite ./budgey-backup.sqlite`).
