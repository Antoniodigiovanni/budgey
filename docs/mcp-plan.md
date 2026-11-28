# Budgey Local MCP Server Plan

## Overview

Budgey's MCP server should be a **true local Model Context Protocol (MCP) server** running over **`stdio` (JSON-RPC 2.0)**—not an HTTP API endpoint—so local AI clients (Antigravity, Claude Desktop, Cursor, etc.) can launch it directly as a subprocess, inspect household finances via MCP Resources, run validated reads/writes via MCP Tools, and use reusable financial analysis Workflows via MCP Prompts.

No Cloudflare Tunnel, reverse proxy, or open HTTP port is involved.

---

## 1. Architecture & Runtime

- **SDK**: `@modelcontextprotocol/sdk` (`McpServer` + `StdioServerTransport` in TypeScript).
- **Entrypoint**: `server/mcp.ts` compiled to `dist/mcp.js`, runnable locally with:
  - `npm run mcp` (or `node dist/mcp.js` in production / Docker `exec`).
- **Database Access**:
  - Connects directly to the same SQLite database via `openDb(process.env.SQLITE_PATH)` (`WAL` mode + `busy_timeout = 5000` already configured in `server/db.ts`, allowing safe concurrent reads/writes alongside the web server).
  - Reuses Budgey's existing domain, validation, and ledger modules directly (`server/ledger.ts`, `server/wealth.ts`, `server/installments.ts`, `server/projections.ts`, `src/budget.ts`, `src/accounting.ts`).
- **Household Resolution**:
  - Resolves the household automatically for single-household databases, or via optional `HOUSEHOLD_OWNER` / `ALLOWED_EMAIL` env var when specified.
- **Safety & Auditability**:
  - All mutations run inside SQLite transactions (`inTransaction`), enforce exact integer minor units (cents), obey reconciled-period immutability triggers, and write to the `audit` table with `actor = "mcp"`.
  - **`MCP_READ_ONLY=true`** environment flag cleanly disables registration (or execution) of all write tools when you want strictly read-only analysis.

### Example Client Configuration (`mcpServers`)

```json
{
  "mcpServers": {
    "budgey": {
      "command": "node",
      "args": ["/path/to/budgey/dist/mcp.js"],
      "env": {
        "SQLITE_PATH": "/path/to/budgey/data/budgey.sqlite",
        "MCP_READ_ONLY": "false"
      }
    }
  }
}
```

_(If your SQLite DB lives inside the homelab Docker volume, you can run it over local `docker exec -i budgey node dist/mcp.js` or over SSH later without exposing any web endpoint.)_

---

## 2. MCP Surface

### A. Resources (read-only context URIs)

| URI                         | Description                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `budgey://household`        | Household settings, currency, active accounts, and active/archived envelopes         |
| `budgey://budget/{month}`   | Envelope allocations, spending, available balances, and planned totals (`YYYY-MM`)   |
| `budgey://net-worth/{date}` | Accounts, physical assets/debts, investment portfolios, and Net Worth (`YYYY-MM-DD`) |
| `budgey://installments`     | Active Pay-in-3 / installment plans, remaining balance, and upcoming due payments    |

### B. Tools — Read & Analysis (always enabled)

| Tool                            | Key Arguments                                                                      | Behavior                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `get_budget_summary`            | `month?` (`YYYY-MM`)                                                               | Returns Unassigned, Spent, Available, total planned monthly/annual targets, and per-envelope breakdown |
| `search_transactions`           | `month?`, `account?`, `envelope?`, `kind?`, `query?`, `limit?`                     | Searches non-voided transactions (supports account/envelope names or IDs)                              |
| `get_accounts_and_balances`     | —                                                                                  | Lists checking, savings, cash, and credit balances plus total liquid cash and card debt                |
| `get_net_worth_and_investments` | `date?` (`YYYY-MM-DD`)                                                             | Returns Balance Sheet, portfolios, cash, holdings, cost basis, avg cost, and realized/unrealized P&L   |
| `get_installments`              | `include_archived?`                                                                | Lists installment plans, remaining amounts owed, and unpaid monthly installments                       |
| `project_savings`               | `months?`, `monthly_income?`, `monthly_expenses?`, `return_pct?`, `inflation_pct?` | Runs compound savings & inflation-adjusted projection from live liquid cash baseline + goals           |

### C. Tools — Write & Actions (disabled when `MCP_READ_ONLY=true`)

Every write tool accepts **human-friendly account/envelope names** (case-insensitive exact match, failing cleanly on ambiguity) as well as UUIDs, and accepts decimal currency numbers or strings validated to exact cents:

| Tool                     | Key Arguments                                                                                                                    | Behavior                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `add_expense`            | `date?`, `payee`, `amount`, `account`, `envelope`, `memo?`                                                                       | Posts an expense via `post()` into the ledger and updates envelope/account balances |
| `add_transaction`        | `kind` (`income` \| `refund` \| `transfer`), `date?`, `payee`, `amount`, `account`, `destination_account?`, `envelope?`, `memo?` | Posts income, refund, or account-to-account transfer cleanly                        |
| `assign_envelope`        | `envelope`, `month?`, `amount`                                                                                                   | Adds or adjusts an envelope's monthly allocation                                    |
| `move_envelope_funds`    | `from_envelope`, `to_envelope`, `month?`, `amount`                                                                               | Rebalances budget funds between two envelopes via `moveAllocation()`                |
| `copy_last_month_budget` | `month?`                                                                                                                         | Copies previous month's positive allocations into unassigned envelopes              |
| `pay_installment`        | `payment_id`                                                                                                                     | Marks a due installment payment as paid and posts its monthly expense               |
| `record_security_price`  | `security`, `date?`, `price`                                                                                                     | Records a dated market price for an existing investment instrument                  |

### D. Prompts (reusable AI workflows)

| Prompt              | Arguments | Purpose                                                                                                    |
| ------------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| `monthly-review`    | `month?`  | Guides the AI to inspect budget overruns, top spending envelopes, net cashflow, and upcoming installments  |
| `payday-plan`       | `month?`  | Inspects Unassigned cash + prior-month allocations + yearly targets and proposes how to allocate the month |
| `portfolio-checkup` | `date?`   | Reviews asset allocation, stale security quotes, cost basis, and unrealized P&L                            |

---

## 3. Implementation Phases

1. **Phase 1 — Foundation & Read-Only MCP**:
   - Install `@modelcontextprotocol/sdk`.
   - Build `server/mcp.ts` with `McpServer`, `StdioServerTransport`, SQLite household loader, all 4 **Resources**, and the 6 **Read Tools**.
   - Add `mcp` script (`tsx server/mcp.ts`) and include `server/mcp.ts -> dist/mcp.js` in `npm run build` and `Dockerfile`.
   - Test end-to-end using the SDK's `InMemoryTransport` + `Client` (`tests/mcp.test.ts`).
2. **Phase 2 — Write Tools, Name Resolution & Read-Only Guard**:
   - Add human-friendly account/envelope/instrument name resolver (exact match, case-insensitive, explicit error if missing or ambiguous).
   - Register the 7 **Write Tools** (skipped when `MCP_READ_ONLY=true`), verifying audit trail (`actor = "mcp"`), validation errors, and ledger immutability invariants in `tests/mcp.test.ts`.
3. **Phase 3 — MCP Prompts**:
   - Add `monthly-review`, `payday-plan`, and `portfolio-checkup` prompt registrations and verify `listPrompts` / `getPrompt` in tests.
