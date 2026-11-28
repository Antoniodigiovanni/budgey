import "dotenv/config";
import express from "express";
import { z } from "zod";
import { randomUUID, createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, unlink } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import {
  all,
  closeDb,
  exportBackup,
  get,
  getDb,
  inTransaction,
  migrate,
  run,
} from "./db.js";
import {
  hash,
  identity,
  InputError,
  ownerEmail,
  resolveAuthMode,
  validateConfig,
} from "./domain.js";
import {
  clearSessionCookie,
  getOrCreateSessionSecret,
  isAllowedOrigin,
  issueSessionCookie,
  readSessionEmail,
  verifyPassphrase,
} from "./auth.js";
import { audit, date, minor, moveAllocation, post } from "./ledger.js";
import { mappingSchema, parseImport } from "./imports.js";
import { extractSpreadsheet } from "./excel.js";
import {
  createLinkedTransfer,
  createWealth,
  wealthResources,
  wealthState,
} from "./wealth.js";
import { commitBrokerImport, previewBrokerImport } from "./wealth-imports.js";
import {
  createGoal,
  createScenario,
  deleteScenario,
  listProjections,
  updateGoal,
} from "./projections.js";
import {
  archiveInstallmentPlan,
  createInstallmentPlan,
  listInstallments,
  payInstallment,
} from "./installments.js";
import { csvCell } from "./export.js";
import { buildJournal, buildTrialBalance } from "../src/accounting.js";

type Row = Record<string, any>;

function loadLedgerState(db: DatabaseSync, h: string) {
  const accounts = all<Row>(
    db,
    `SELECT a.*, (a.opening_balance + COALESCE((SELECT sum(e.amount) FROM entries e JOIN transactions t ON t.id=e.transaction_id WHERE e.account_id=a.id AND e.household_id=? AND t.voided=0),0)) AS balance FROM accounts a WHERE a.household_id=? ORDER BY a.archived,a.name`,
    [h, h],
  ).map((a) => ({ ...a, archived: Boolean(a.archived) }));

  const categories = all<Row>(
    db,
    "SELECT * FROM categories WHERE household_id=? ORDER BY sort_order, name",
    [h],
  ).map((c) => ({
    ...c,
    rollover: Boolean(c.rollover),
    archived: Boolean(c.archived),
  }));

  const targets = all<Row>(db, "SELECT * FROM targets WHERE household_id=?", [
    h,
  ]);
  const allocations = all<Row>(
    db,
    "SELECT * FROM allocations WHERE household_id=?",
    [h],
  );

  const rawTx = all<Row>(
    db,
    `SELECT t.*, a.name AS account_name FROM transactions t JOIN accounts a ON a.id=t.source_account WHERE t.household_id=? ORDER BY date DESC, created_at DESC`,
    [h],
  );
  const allSplits = all<Row>(
    db,
    "SELECT s.transaction_id, s.category_id, s.amount, c.name FROM splits s JOIN categories c ON c.id=s.category_id WHERE s.household_id=?",
    [h],
  );
  const allEntries = all<Row>(
    db,
    "SELECT transaction_id, account_id, amount FROM entries WHERE household_id=?",
    [h],
  );
  const splitsByTx = new Map<string, Row[]>();
  for (const s of allSplits) {
    const list = splitsByTx.get(s.transaction_id) || [];
    list.push({
      category_id: s.category_id,
      amount: s.amount,
      name: s.name,
    });
    splitsByTx.set(s.transaction_id, list);
  }
  const entriesByTx = new Map<string, Row[]>();
  for (const e of allEntries) {
    const list = entriesByTx.get(e.transaction_id) || [];
    list.push({ account_id: e.account_id, amount: e.amount });
    entriesByTx.set(e.transaction_id, list);
  }

  const transactions = rawTx.map((t) => ({
    ...t,
    voided: Boolean(t.voided),
    splits: splitsByTx.get(t.id) || [],
    entries: entriesByTx.get(t.id) || [],
  }));

  const profiles = all<Row>(
    db,
    "SELECT * FROM profiles WHERE household_id=? ORDER BY name",
    [h],
  ).map((p) => ({ ...p, config: JSON.parse(p.config) }));

  const batches = all<Row>(
    db,
    `SELECT b.id, b.filename, b.status, b.created_at, b.completed_at, b.account_id,
      (SELECT count(*) FROM import_rows r WHERE r.batch_id=b.id) AS row_count,
      (SELECT count(*) FROM import_rows r WHERE r.batch_id=b.id AND r.transaction_id IS NOT NULL) AS accepted_count
     FROM batches b WHERE b.household_id=? ORDER BY b.created_at DESC`,
    [h],
  );

  const reconciliations = all<Row>(
    db,
    "SELECT * FROM reconciliations WHERE household_id=? ORDER BY created_at DESC",
    [h],
  );

  const installments = listInstallments(db, h);

  const usedCategoryIds = new Set<string>([
    ...allSplits.map((s) => String(s.category_id)),
    ...all<{ category_id: string }>(
      db,
      "SELECT DISTINCT category_id FROM installment_plans WHERE household_id=?",
      [h],
    ).map((r) => r.category_id),
  ]);

  const usedAccountIds = new Set<string>([
    ...rawTx.map((t) => String(t.source_account)),
    ...allEntries.map((e) => String(e.account_id)),
    ...batches.map((b) => String(b.account_id)),
    ...reconciliations.map((r) => String(r.account_id)),
    ...all<{ account_id: string }>(
      db,
      "SELECT DISTINCT account_id FROM installment_plans WHERE household_id=? UNION SELECT DISTINCT account_id FROM wealth_transfers WHERE household_id=? UNION SELECT DISTINCT account_id FROM savings_goals WHERE household_id=? AND account_id IS NOT NULL",
      [h, h, h],
    ).map((r) => r.account_id),
  ]);

  return {
    accounts: accounts.map((a: Row) => ({
      ...a,
      can_delete: !usedAccountIds.has(String(a.id)),
    })),
    categories: categories.map((c: Row) => ({
      ...c,
      can_delete: !usedCategoryIds.has(String(c.id)),
    })),
    targets,
    allocations,
    transactions,
    profiles,
    batches,
    reconciliations,
    installments,
  };
}

export async function createApp(
  db: DatabaseSync,
  env: NodeJS.ProcessEnv = process.env,
) {
  validateConfig(env);
  const authMode = resolveAuthMode(env);
  const sessionSecret = getOrCreateSessionSecret(db, env);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);

  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'",
    });
    next();
  });

  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));
  app.get("/readyz", (_req, res) => {
    try {
      const r = get<{ name: string }>(
        db,
        "SELECT name FROM schema_migrations WHERE name='008_category_sort_order.sql'",
      );
      if (!r) throw Error("Migration pending");
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });

  const parseSmallJson = express.json({ limit: "2mb" });
  const parseExtractJson = express.json({ limit: "8mb" });
  app.use((req, res, next) =>
    req.path === "/api/imports/extract"
      ? parseExtractJson(req, res, next)
      : parseSmallJson(req, res, next),
  );

  function resolveActor(req: express.Request): string | null {
    if (authMode === "local") return ownerEmail(env);
    if (authMode === "header") {
      const headerName =
        env.TRUSTED_IDENTITY_HEADER?.toLowerCase() || "x-hermes-verified-email";
      return identity(env, req.headers[headerName]);
    }
    if (env.APP_ENV === "development" && env.DEV_IDENTITY) {
      return env.DEV_IDENTITY.toLowerCase();
    }
    return readSessionEmail(req, sessionSecret, ownerEmail(env));
  }

  app.get("/api/auth/status", (req, res) => {
    const actor = resolveActor(req);
    res.json({
      authMode,
      authenticated: Boolean(actor),
      email: actor,
    });
  });

  app.post("/api/auth/login", (req, res) => {
    if (!isAllowedOrigin(req, env)) {
      res.status(403).json({ error: "Origin rejected" });
      return;
    }
    if (authMode !== "password") {
      res.json({ ok: true, email: ownerEmail(env), authMode });
      return;
    }
    const body = z.object({ password: z.string().min(1) }).parse(req.body);
    if (!verifyPassphrase(body.password, env.APP_PASSWORD || "")) {
      res.status(401).json({ error: "Invalid passphrase" });
      return;
    }
    const email = ownerEmail(env);
    const secure = Boolean(
      env.PUBLIC_ORIGIN?.startsWith("https://") ||
      req.headers["x-forwarded-proto"] === "https",
    );
    issueSessionCookie(res, email, sessionSecret, secure);
    res.json({ ok: true, email, authMode });
  });

  app.post("/api/auth/logout", (req, res) => {
    if (!isAllowedOrigin(req, env)) {
      res.status(403).json({ error: "Origin rejected" });
      return;
    }
    const secure = Boolean(
      env.PUBLIC_ORIGIN?.startsWith("https://") ||
      req.headers["x-forwarded-proto"] === "https",
    );
    clearSessionCookie(res, secure);
    res.json({ ok: true });
  });

  app.use((req, res, next) => {
    if (req.path === "/sw.js") res.set("Cache-Control", "no-cache");
    else res.set("Cache-Control", "no-store");

    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      !isAllowedOrigin(req, env)
    ) {
      res.status(403).json({ error: "Origin rejected" });
      return;
    }

    const email = resolveActor(req);
    if (!email) {
      if (authMode === "password" && !req.path.startsWith("/api")) {
        next();
        return;
      }
      res.status(401).json({
        error:
          authMode === "password"
            ? "Passphrase required"
            : "Trusted identity required",
        authRequired: authMode === "password",
        authMode,
      });
      return;
    }
    res.locals.actor = email;
    next();
  });

  const rate = new Map<string, { count: number; until: number }>();
  app.use("/api", (req, res, next) => {
    const actor = (res.locals.actor as string) || req.ip || "anon";
    const now = Date.now();
    let bucket = rate.get(actor);
    if (!bucket || bucket.until < now) {
      bucket = { count: 0, until: now + 60000 };
      rate.set(actor, bucket);
    }
    if (++bucket.count > 300) {
      res
        .set("Retry-After", "60")
        .status(429)
        .json({ error: "Too many requests; try again in a minute" });
      return;
    }
    next();
  });

  app.use("/api", (_req, res, next) => {
    const h = get<Row>(db, "SELECT * FROM households WHERE owner=?", [
      res.locals.actor,
    ]);
    if (env.APP_ENV === "production" && h?.demo) {
      res.status(503).json({
        error:
          "Demo households cannot run in production. Use a clean production database.",
      });
      return;
    }
    res.locals.household = h ? { ...h, demo: Boolean(h.demo) } : undefined;
    next();
  });

  const requireHousehold: express.RequestHandler = (_req, res, next) => {
    if (!res.locals.household) {
      res.status(409).json({ error: "Create your household first" });
      return;
    }
    next();
  };

  function write(
    req: express.Request,
    res: express.Response,
    fn: (h: string) => unknown,
    setup = false,
  ) {
    const key = z
      .string()
      .min(8)
      .max(200)
      .parse(req.headers["idempotency-key"]);
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
      throw new InputError("JSON object body required");

    const out = inTransaction(db, () => {
      let h = res.locals.household?.id as string | undefined;
      if (setup && !h) {
        const b = z
          .object({
            name: z.string().trim().min(1).max(100),
            currency: z.enum(["EUR", "USD", "GBP", "CHF", "CAD", "AUD"]),
            timezone: z.string().refine((v) => {
              try {
                new Intl.DateTimeFormat("en", { timeZone: v });
                return true;
              } catch {
                return false;
              }
            }),
            starting_funds: minor.default(0),
          })
          .parse(req.body);
        const newId = randomUUID();
        run(
          db,
          "INSERT OR IGNORE INTO households(id,owner,name,currency,timezone,starting_funds) VALUES(?,?,?,?,?,?)",
          [
            newId,
            res.locals.actor,
            b.name,
            b.currency,
            b.timezone,
            b.starting_funds,
          ],
        );
        h = get<{ id: string }>(db, "SELECT id FROM households WHERE owner=?", [
          res.locals.actor,
        ])!.id;
      }
      if (!h) throw new InputError("Household missing");
      const operation = req.method + ":" + req.path;
      const payload = hash(req.body);
      run(
        db,
        "INSERT OR IGNORE INTO idempotency(household_id,operation,key,hash) VALUES(?,?,?,?)",
        [h, operation, key, payload],
      );
      const record = get<{ hash: string; response: string | null }>(
        db,
        "SELECT hash, response FROM idempotency WHERE household_id=? AND operation=? AND key=?",
        [h, operation, key],
      )!;
      if (record.hash !== payload) {
        return { conflict: true as const };
      }
      if (record.response) {
        return {
          replayed: true as const,
          data: JSON.parse(record.response),
        };
      }
      const result = fn(h);
      run(
        db,
        "UPDATE idempotency SET response=? WHERE household_id=? AND operation=? AND key=?",
        [JSON.stringify(result), h, operation, key],
      );
      return { replayed: false as const, data: result };
    });

    if ("conflict" in out && out.conflict) {
      res
        .status(409)
        .json({ error: "Idempotency key reused with different payload" });
      return;
    }
    if (out.replayed) {
      res.set("Idempotency-Replayed", "true").json(out.data);
      return;
    }
    res.json(out.data);
  }

  app.post("/api/setup", (req, res) =>
    write(
      req,
      res,
      (h) => {
        audit(db, h, res.locals.actor, "setup", "household", {});
        return { id: h };
      },
      true,
    ),
  );

  app.get("/api/state", (_req, res) => {
    const h = res.locals.household;
    if (!h) {
      res.json({ household: null, authMode });
      return;
    }
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: h.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const part = (key: string) => parts.find((p) => p.type === key)!.value;
    const today = `${part("year")}-${part("month")}-${part("day")}`;

    db.exec("BEGIN;");
    try {
      const state = loadLedgerState(db, h.id);
      db.exec("COMMIT;");
      res.json({
        household: h,
        today,
        authMode,
        ...state,
      });
    } catch (e) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignore
      }
      throw e;
    }
  });

  app.use("/api", requireHousehold);

  app.get("/api/wealth", (req, res) => {
    db.exec("BEGIN;");
    try {
      const result = wealthState(db, res.locals.household.id, req.query.date);
      db.exec("COMMIT;");
      res.json(result);
    } catch (e) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignore
      }
      throw e;
    }
  });

  for (const resource of wealthResources) {
    app.post("/api/wealth/" + resource, (req, res) =>
      write(req, res, (h) =>
        createWealth(db, h, res.locals.actor, resource, req.body),
      ),
    );
  }

  app.post("/api/wealth/transfers", (req, res) =>
    write(req, res, (h) =>
      createLinkedTransfer(db, h, res.locals.actor, req.body),
    ),
  );

  app.post("/api/wealth/import/preview", (req, res) =>
    write(req, res, (h) => previewBrokerImport(db, h, req.body)),
  );

  app.post("/api/wealth/import/commit", (req, res) =>
    write(req, res, (h) =>
      commitBrokerImport(db, h, res.locals.actor, req.body),
    ),
  );

  app.get("/api/projections", (_req, res) => {
    res.json(listProjections(db, res.locals.household.id));
  });

  app.post("/api/projections/goals", (req, res) =>
    write(req, res, (h) => createGoal(db, h, res.locals.actor, req.body)),
  );

  app.post("/api/projections/goals/:id/update", (req, res) =>
    write(req, res, (h) =>
      updateGoal(db, h, res.locals.actor, String(req.params.id), req.body),
    ),
  );

  app.post("/api/projections/scenarios", (req, res) =>
    write(req, res, (h) => createScenario(db, h, res.locals.actor, req.body)),
  );

  app.post("/api/projections/scenarios/:id/delete", (req, res) =>
    write(req, res, (h) =>
      deleteScenario(db, h, res.locals.actor, String(req.params.id)),
    ),
  );

  app.post("/api/installments", (req, res) =>
    write(req, res, (h) =>
      createInstallmentPlan(db, h, res.locals.actor, req.body),
    ),
  );

  app.post("/api/installments/payments/:id/pay", (req, res) =>
    write(req, res, (h) =>
      payInstallment(db, h, res.locals.actor, String(req.params.id), req.body),
    ),
  );

  app.post("/api/installments/:id/archive", (req, res) =>
    write(req, res, (h) =>
      archiveInstallmentPlan(
        db,
        h,
        res.locals.actor,
        String(req.params.id),
        req.body,
      ),
    ),
  );

  app.post("/api/accounts", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({
          name: z.string().trim().min(1).max(100),
          type: z.enum(["checking", "savings", "cash", "credit"]),
          opening_date: date,
          opening_balance: minor,
        })
        .parse(req.body);
      const id = randomUUID();
      run(
        db,
        "INSERT INTO accounts(id,household_id,name,type,opening_date,opening_balance) VALUES(?,?,?,?,?,?)",
        [id, h, b.name, b.type, b.opening_date, b.opening_balance],
      );
      audit(db, h, res.locals.actor, "create", "account:" + id, b);
      const row = get<Row>(db, "SELECT * FROM accounts WHERE id=?", [id])!;
      return { ...row, archived: Boolean(row.archived) };
    }),
  );

  app.post("/api/categories", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({
          name: z.string().trim().min(1).max(100),
          rollover: z.boolean(),
          annual_target: minor.nonnegative().optional(),
          target_year: z.number().int().min(2000).max(2200).optional(),
          initial_allocation: minor.nonnegative().optional(),
          initial_month: date.refine((v) => v.endsWith("-01")).optional(),
        })
        .parse(req.body);
      if (
        b.initial_allocation &&
        b.initial_allocation > 0 &&
        !b.initial_month
      ) {
        throw new InputError("Initial month required");
      }
      const id = randomUUID();
      const nextOrder =
        Number(
          get<{ m: number }>(
            db,
            "SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories WHERE household_id=?",
            [h],
          )?.m || 0,
        ) + 1;
      run(
        db,
        "INSERT INTO categories(id,household_id,name,rollover,sort_order) VALUES(?,?,?,?,?)",
        [id, h, b.name, b.rollover ? 1 : 0, nextOrder],
      );
      if (b.annual_target && b.annual_target > 0) {
        const targetYear = b.target_year ?? new Date().getUTCFullYear();
        run(
          db,
          "INSERT INTO targets(household_id,category_id,year,amount) VALUES(?,?,?,?) ON CONFLICT(household_id,category_id,year) DO UPDATE SET amount=excluded.amount",
          [h, id, targetYear, b.annual_target],
        );
      }
      if (b.initial_allocation && b.initial_allocation > 0) {
        run(
          db,
          "INSERT INTO allocations(id,household_id,category_id,month,amount) VALUES(?,?,?,?,?)",
          [randomUUID(), h, id, b.initial_month!, b.initial_allocation],
        );
      }
      audit(db, h, res.locals.actor, "create", "category:" + id, b);
      const row = get<Row>(db, "SELECT * FROM categories WHERE id=?", [id])!;
      return {
        ...row,
        rollover: Boolean(row.rollover),
        archived: Boolean(row.archived),
      };
    }),
  );

  app.post("/api/categories/reorder", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({ ids: z.array(z.string().uuid()).min(1).max(500) })
        .parse(req.body);
      if (new Set(b.ids).size !== b.ids.length) {
        throw new InputError("Duplicate envelope IDs in order");
      }
      const owned = all<{ id: string }>(
        db,
        "SELECT id FROM categories WHERE household_id=? ORDER BY sort_order, name",
        [h],
      ).map((r) => r.id);
      const ownedSet = new Set(owned);
      if (b.ids.some((id) => !ownedSet.has(id))) {
        throw new InputError("Invalid envelope order");
      }
      const inList = new Set(b.ids);
      const rest = owned.filter((id) => !inList.has(id));
      const fullOrder = [...b.ids, ...rest];
      fullOrder.forEach((id, idx) => {
        run(
          db,
          "UPDATE categories SET sort_order=? WHERE household_id=? AND id=?",
          [idx + 1, h, id],
        );
      });
      audit(db, h, res.locals.actor, "reorder-categories", h, {
        count: b.ids.length,
      });
      return { ok: true };
    }),
  );

  for (const entity of ["accounts", "categories"] as const) {
    app.post("/api/" + entity + "/:id/settings", (req, res) =>
      write(req, res, (h) => {
        const id = z.string().uuid().parse(req.params.id);
        const b = z
          .object({
            name: z.string().trim().min(1).max(100),
            archived: z.boolean(),
            rollover: z.boolean().optional(),
            annual_target: minor.nonnegative().optional(),
            target_year: z.number().int().min(2000).max(2200).optional(),
          })
          .parse(req.body);
        const before = get<Row>(
          db,
          `SELECT * FROM ${entity} WHERE household_id=? AND id=?`,
          [h, id],
        );
        if (!before) throw new InputError("Record missing");
        if (entity === "categories") {
          const nextRollover =
            b.rollover !== undefined ? (b.rollover ? 1 : 0) : before.rollover;
          run(
            db,
            "UPDATE categories SET name=?,archived=?,rollover=? WHERE household_id=? AND id=?",
            [b.name, b.archived ? 1 : 0, nextRollover, h, id],
          );
          if (b.annual_target !== undefined && b.target_year !== undefined) {
            if (b.annual_target === 0) {
              run(
                db,
                "DELETE FROM targets WHERE household_id=? AND category_id=? AND year=?",
                [h, id, b.target_year],
              );
            } else {
              run(
                db,
                "INSERT INTO targets(household_id,category_id,year,amount) VALUES(?,?,?,?) ON CONFLICT(household_id,category_id,year) DO UPDATE SET amount=excluded.amount",
                [h, id, b.target_year, b.annual_target],
              );
            }
          }
        } else {
          run(
            db,
            `UPDATE ${entity} SET name=?,archived=? WHERE household_id=? AND id=?`,
            [b.name, b.archived ? 1 : 0, h, id],
          );
        }
        audit(db, h, res.locals.actor, "update-settings", entity + ":" + id, {
          before,
          after: b,
        });
        return { ok: true };
      }),
    );
  }

  app.post("/api/categories/:id/delete", (req, res) =>
    write(req, res, (h) => {
      const id = z.string().uuid().parse(req.params.id);
      const before = get<Row>(
        db,
        "SELECT * FROM categories WHERE household_id=? AND id=?",
        [h, id],
      );
      if (!before) throw new InputError("Record missing");
      const inUse = get<{ c: number }>(
        db,
        `SELECT (
          EXISTS(SELECT 1 FROM splits WHERE household_id=? AND category_id=?) OR
          EXISTS(SELECT 1 FROM installment_plans WHERE household_id=? AND category_id=?)
        ) AS c`,
        [h, id, h, id],
      );
      if (inUse?.c) {
        throw new InputError(
          "This envelope has transactions — archive it instead",
        );
      }
      run(
        db,
        "DELETE FROM allocations WHERE household_id=? AND category_id=?",
        [h, id],
      );
      run(db, "DELETE FROM targets WHERE household_id=? AND category_id=?", [
        h,
        id,
      ]);
      run(db, "DELETE FROM categories WHERE household_id=? AND id=?", [h, id]);
      audit(db, h, res.locals.actor, "delete", "category:" + id, {
        name: before.name,
      });
      return { ok: true };
    }),
  );

  app.post("/api/accounts/:id/delete", (req, res) =>
    write(req, res, (h) => {
      const id = z.string().uuid().parse(req.params.id);
      const before = get<Row>(
        db,
        "SELECT * FROM accounts WHERE household_id=? AND id=?",
        [h, id],
      );
      if (!before) throw new InputError("Record missing");
      const inUse = get<{ c: number }>(
        db,
        `SELECT (
          EXISTS(SELECT 1 FROM transactions WHERE household_id=? AND source_account=?) OR
          EXISTS(SELECT 1 FROM entries WHERE household_id=? AND account_id=?) OR
          EXISTS(SELECT 1 FROM batches WHERE household_id=? AND account_id=?) OR
          EXISTS(SELECT 1 FROM reconciliations WHERE household_id=? AND account_id=?) OR
          EXISTS(SELECT 1 FROM installment_plans WHERE household_id=? AND account_id=?) OR
          EXISTS(SELECT 1 FROM wealth_transfers WHERE household_id=? AND account_id=?) OR
          EXISTS(SELECT 1 FROM savings_goals WHERE household_id=? AND account_id=?)
        ) AS c`,
        [h, id, h, id, h, id, h, id, h, id, h, id, h, id],
      );
      if (inUse?.c) {
        throw new InputError("This account has history — archive it instead");
      }
      run(db, "DELETE FROM accounts WHERE household_id=? AND id=?", [h, id]);
      audit(db, h, res.locals.actor, "delete", "account:" + id, {
        name: before.name,
      });
      return { ok: true };
    }),
  );

  app.post("/api/targets", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({
          category_id: z.string().uuid(),
          year: z.number().int().min(2000).max(2200),
          amount: minor.nonnegative(),
        })
        .parse(req.body);
      const before = all<Row>(
        db,
        "SELECT * FROM targets WHERE household_id=? AND category_id=? AND year=?",
        [h, b.category_id, b.year],
      );
      run(
        db,
        "INSERT INTO targets(household_id,category_id,year,amount) VALUES(?,?,?,?) ON CONFLICT(household_id,category_id,year) DO UPDATE SET amount=excluded.amount",
        [h, b.category_id, b.year, b.amount],
      );
      audit(db, h, res.locals.actor, "set-target", b.category_id, {
        before,
        after: b,
      });
      return { ok: true };
    }),
  );

  app.post("/api/allocations", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({
          category_id: z.string().uuid(),
          month: date.refine((v) => v.endsWith("-01")),
          amount: minor,
        })
        .parse(req.body);
      run(
        db,
        "INSERT INTO allocations(id,household_id,category_id,month,amount) VALUES(?,?,?,?,?)",
        [randomUUID(), h, b.category_id, b.month, b.amount],
      );
      audit(db, h, res.locals.actor, "allocate", b.category_id, b);
      return { ok: true };
    }),
  );

  app.post("/api/allocations/move", (req, res) =>
    write(req, res, (h) => moveAllocation(db, h, res.locals.actor, req.body)),
  );

  app.post("/api/allocations/copy-previous", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({ month: date.refine((v) => v.endsWith("-01")) })
        .parse(req.body);
      const [y, m] = b.month.split("-").map(Number);
      const prevYear = m === 1 ? y - 1 : y;
      const prevM = m === 1 ? 12 : m - 1;
      const prevMonth = `${String(prevYear).padStart(4, "0")}-${String(prevM).padStart(2, "0")}-01`;

      const prevRows = all<{ category_id: string; total: number }>(
        db,
        `SELECT a.category_id, SUM(a.amount) AS total
         FROM allocations a
         JOIN categories c ON c.household_id = a.household_id AND c.id = a.category_id
         WHERE a.household_id = ? AND a.month = ? AND c.archived = 0
         GROUP BY a.category_id
         HAVING SUM(a.amount) > 0`,
        [h, prevMonth],
      );
      if (!prevRows.length) {
        throw new InputError("No allocations in the previous month to copy");
      }

      const existingRows = all<{ category_id: string; total: number }>(
        db,
        `SELECT category_id, SUM(amount) AS total
         FROM allocations
         WHERE household_id = ? AND month = ?
         GROUP BY category_id`,
        [h, b.month],
      );
      const existing = new Set(
        existingRows
          .filter((r) => Number(r.total) !== 0)
          .map((r) => r.category_id),
      );

      let copied = 0;
      let total = 0;
      for (const r of prevRows) {
        if (existing.has(r.category_id)) continue;
        const amount = Number(r.total);
        run(
          db,
          "INSERT INTO allocations(id,household_id,category_id,month,amount) VALUES(?,?,?,?,?)",
          [randomUUID(), h, r.category_id, b.month, amount],
        );
        copied++;
        total += amount;
      }

      if (copied === 0) {
        throw new InputError(
          "All envelopes from last month are already assigned",
        );
      }

      audit(db, h, res.locals.actor, "copy-allocations", b.month, {
        from_month: prevMonth,
        copied,
        total,
      });

      return {
        ok: true,
        copied,
        total,
        from_month: prevMonth,
        to_month: b.month,
      };
    }),
  );

  app.post("/api/transactions", (req, res) =>
    write(req, res, (h) => post(db, h, res.locals.actor, req.body)),
  );

  app.post("/api/transactions/:id/void", (req, res) =>
    write(req, res, (h) => {
      const id = z.string().uuid().parse(req.params.id);
      const b = z
        .object({ reason: z.string().trim().min(3).max(500) })
        .parse(req.body);
      const t = get<Row>(
        db,
        "SELECT * FROM transactions WHERE household_id=? AND id=?",
        [h, id],
      );
      if (!t) throw new InputError("Transaction missing");
      if (t.source === "wealth-transfer")
        throw new InputError(
          "Linked brokerage transfers cannot be voided; record a reversing transfer instead",
        );
      const rec = get(
        db,
        "SELECT 1 FROM reconciliations WHERE household_id=? AND account_id IN (SELECT account_id FROM entries WHERE transaction_id=?) AND date >= ? AND difference=0",
        [h, id, t.date],
      );
      if (rec)
        throw new InputError(
          "Reconciled records require an explicit reversing transaction",
        );
      run(
        db,
        "UPDATE transactions SET voided=1 WHERE household_id=? AND id=?",
        [h, id],
      );
      audit(db, h, res.locals.actor, "void", id, {
        before: t,
        reason: b.reason,
      });
      return { ok: true };
    }),
  );

  app.post("/api/reconciliations", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({ account_id: z.string().uuid(), date, statement: minor })
        .parse(req.body);
      const a = get<Row>(
        db,
        "SELECT * FROM accounts WHERE household_id=? AND id=? AND opening_date<=?",
        [h, b.account_id, b.date],
      );
      if (!a) throw new InputError("Invalid account/date");
      const sum = get<{ n: number }>(
        db,
        "SELECT COALESCE(sum(e.amount),0) AS n FROM entries e JOIN transactions t ON t.id=e.transaction_id WHERE e.household_id=? AND e.account_id=? AND t.date<=? AND t.voided=0",
        [h, b.account_id, b.date],
      )!;
      const calculated = a.opening_balance + sum.n;
      const id = randomUUID();
      run(
        db,
        "INSERT INTO reconciliations(id,household_id,account_id,date,statement,calculated,difference) VALUES(?,?,?,?,?,?,?)",
        [
          id,
          h,
          b.account_id,
          b.date,
          b.statement,
          calculated,
          b.statement - calculated,
        ],
      );
      const r = get<Row>(db, "SELECT * FROM reconciliations WHERE id=?", [id])!;
      audit(db, h, res.locals.actor, "reconcile", r.id, r);
      return r;
    }),
  );

  app.post("/api/profiles", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({
          name: z.string().trim().min(1).max(100),
          config: mappingSchema,
        })
        .parse(req.body);
      const id = randomUUID();
      run(
        db,
        "INSERT INTO profiles(id,household_id,name,config) VALUES(?,?,?,?)",
        [id, h, b.name, JSON.stringify(b.config)],
      );
      const r = get<Row>(db, "SELECT * FROM profiles WHERE id=?", [id])!;
      audit(db, h, res.locals.actor, "create-profile", r.id, b);
      return { ...r, config: JSON.parse(r.config) };
    }),
  );

  app.post("/api/imports/extract", (req, res) =>
    write(req, res, () => {
      const b = z
        .object({
          filename: z.string().min(1).max(200),
          content_base64: z.string().min(1).max(8500000),
        })
        .parse(req.body);
      return extractSpreadsheet(b.content_base64);
    }),
  );

  app.post("/api/imports/preview", (req, res) =>
    write(req, res, (h) => {
      const b = z
        .object({
          account_id: z.string().uuid(),
          profile_id: z.string().uuid(),
          filename: z.string().min(1).max(200),
          csv: z.string().min(1).max(1500000),
        })
        .parse(req.body);
      const p = get<Row>(
        db,
        "SELECT * FROM profiles WHERE household_id=? AND id=?",
        [h, b.profile_id],
      );
      if (!p) throw new InputError("Profile missing");
      const config = JSON.parse(p.config);
      const settings = { version: p.version, ...config };
      const sh = hash(settings);
      const ch = createHash("sha256").update(b.csv, "utf8").digest("hex");
      const prior = get<{ id: string; status: string }>(
        db,
        "SELECT id,status FROM batches WHERE household_id=? AND account_id=? AND content_hash=? AND settings_hash=?",
        [h, b.account_id, ch, sh],
      );
      if (prior) return { ...prior, repeated: true };

      const categories = all<{ id: string; name: string }>(
        db,
        "SELECT id,name FROM categories WHERE household_id=? AND archived=0",
        [h],
      );
      const rows = parseImport(
        b.csv,
        config,
        res.locals.household.currency,
        categories,
      );

      const batchId = randomUUID();
      run(
        db,
        "INSERT INTO batches(id,household_id,account_id,profile_id,settings,content_hash,settings_hash,filename) VALUES(?,?,?,?,?,?,?,?)",
        [
          batchId,
          h,
          b.account_id,
          b.profile_id,
          JSON.stringify(settings),
          ch,
          sh,
          b.filename,
        ],
      );
      const batch = get<Row>(db, "SELECT * FROM batches WHERE id=?", [
        batchId,
      ])!;

      const otherAccounts = all<{ id: string; name: string }>(
        db,
        "SELECT id,name FROM accounts WHERE household_id=? AND id<>? AND archived=0",
        [h, b.account_id],
      );
      const isDuplicateCheckable = (err: string | null) =>
        !err || err === "Choose an expense category";
      const seen = new Set<string>();
      for (const r of rows) {
        let duplicate: null | string = null;
        if (isDuplicateCheckable(r.error)) {
          const pr = r.parsed as Row;
          if (pr.external_id) {
            const hit = get(
              db,
              "SELECT id FROM transactions WHERE household_id=? AND source_account=? AND source=? AND external_id=?",
              [h, b.account_id, settings.source, pr.external_id],
            );
            if (hit || seen.has(pr.external_id)) duplicate = "exact";
            seen.add(pr.external_id);
          }
          if (!duplicate) {
            const hit = get(
              db,
              "SELECT id FROM transactions WHERE household_id=? AND source_account=? AND date=? AND amount=? AND lower(trim(payee))=lower(trim(?)) AND kind=? AND voided=0",
              [h, b.account_id, pr.date, pr.amount, pr.payee, pr.kind],
            );
            if (
              hit ||
              rows
                .slice(0, rows.indexOf(r))
                .some(
                  (x) =>
                    isDuplicateCheckable(x.error) &&
                    (x.parsed as Row).date === pr.date &&
                    (x.parsed as Row).amount === pr.amount &&
                    String((x.parsed as Row).payee || "").toLowerCase() ===
                      String(pr.payee || "").toLowerCase() &&
                    (x.parsed as Row).kind === pr.kind,
                )
            ) {
              duplicate = "probable";
            }
          }

          // Detect pass-through charges (e.g. bank charge for a PayPal expense)
          if (pr.kind === "expense" && !duplicate && otherAccounts.length > 0) {
            const payeeLow = String(pr.payee || "").toLowerCase();
            const matchedByName = otherAccounts.filter(
              (a) =>
                a.name.trim().length >= 3 &&
                payeeLow.includes(a.name.trim().toLowerCase()),
            );

            const crossMatches = all<{
              source_account: string;
              payee: string;
              date: string;
            }>(
              db,
              `SELECT t.source_account, t.payee, t.date
               FROM transactions t
               WHERE t.household_id=?
                 AND t.source_account<>?
                 AND t.kind='expense'
                 AND t.amount=?
                 AND t.voided=0
                 AND abs(julianday(t.date) - julianday(?)) <= 5
                 AND NOT EXISTS(
                   SELECT 1 FROM transactions tr
                   JOIN entries e1 ON e1.transaction_id=tr.id AND e1.account_id=? AND e1.amount=-t.amount
                   JOIN entries e2 ON e2.transaction_id=tr.id AND e2.account_id=t.source_account AND e2.amount=t.amount
                   WHERE tr.household_id=? AND tr.kind='transfer' AND tr.voided=0
                     AND abs(julianday(tr.date) - julianday(?)) <= 5
                 )`,
              [h, b.account_id, pr.amount, pr.date, b.account_id, h, pr.date],
            );

            const preferredCross =
              crossMatches.find((m) =>
                matchedByName.some((a) => a.id === m.source_account),
              ) || (crossMatches.length === 1 ? crossMatches[0] : undefined);

            if (preferredCross) {
              const destAcct = otherAccounts.find(
                (a) => a.id === preferredCross.source_account,
              );
              if (destAcct) {
                pr.suggested_transfer = {
                  destination_id: destAcct.id,
                  destination_name: destAcct.name,
                  reason: `Matches ${preferredCross.payee} (${preferredCross.date})`,
                };
              }
            } else if (matchedByName.length === 1) {
              pr.suggested_transfer = {
                destination_id: matchedByName[0].id,
                destination_name: matchedByName[0].name,
                reason: `Matches account "${matchedByName[0].name}"`,
              };
            }
          }

          // Detect incoming transfer credits (e.g. PayPal funding deposit already transferred from bank)
          if (pr.kind === "income" && !duplicate) {
            const existingTransferIn = get(
              db,
              `SELECT t.id FROM transactions t
               JOIN entries e ON e.transaction_id=t.id
               WHERE t.household_id=? AND t.kind='transfer' AND t.voided=0
                 AND e.account_id=? AND e.amount=?
                 AND abs(julianday(t.date) - julianday(?)) <= 5`,
              [h, b.account_id, pr.amount, pr.date],
            );
            if (existingTransferIn) {
              duplicate = "probable";
              pr.duplicate_hint = "Matches existing transfer into this account";
            }
          }
        }
        run(
          db,
          "INSERT INTO import_rows(household_id,batch_id,row_number,fingerprint,parsed,error,duplicate) VALUES(?,?,?,?,?,?,?)",
          [
            h,
            batch.id,
            r.row_number,
            r.fingerprint,
            JSON.stringify(r.parsed),
            r.error,
            duplicate,
          ],
        );
      }
      audit(db, h, res.locals.actor, "preview-import", batch.id, {
        rows: rows.length,
        filename: b.filename,
      });
      return { id: batch.id, status: batch.status };
    }),
  );

  app.get("/api/imports/:id", (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const h = res.locals.household.id;
    const batch = get<Row>(
      db,
      "SELECT * FROM batches WHERE household_id=? AND id=?",
      [h, id],
    );
    if (!batch) {
      res.status(404).json({ error: "Batch missing" });
      return;
    }
    const rows = all<Row>(
      db,
      "SELECT * FROM import_rows WHERE household_id=? AND batch_id=? ORDER BY row_number",
      [h, id],
    ).map((r) => ({ ...r, parsed: JSON.parse(r.parsed) }));
    res.json({
      batch: { ...batch, settings: JSON.parse(batch.settings) },
      rows,
    });
  });

  app.post("/api/imports/:id/commit", (req, res) =>
    write(req, res, (h) => {
      const id = z.string().uuid().parse(req.params.id);
      const b = z
        .object({
          decisions: z
            .array(
              z.object({
                row_number: z.number().int(),
                decision: z.enum(["accept", "skip", "not_duplicate"]),
                category_id: z.string().uuid().optional(),
                destination_id: z.string().uuid().optional(),
                kind: z
                  .enum(["expense", "income", "refund", "transfer"])
                  .optional(),
              }),
            )
            .max(5000),
        })
        .parse(req.body);
      const batch = get<Row>(
        db,
        "SELECT * FROM batches WHERE household_id=? AND id=?",
        [h, id],
      );
      if (!batch) throw new InputError("Batch missing");
      if (batch.status === "complete") return { id, status: "complete" };
      const settings = JSON.parse(batch.settings);
      const rows = all<Row>(
        db,
        "SELECT * FROM import_rows WHERE household_id=? AND batch_id=? ORDER BY row_number",
        [h, id],
      );
      if (
        new Set(b.decisions.map((d) => d.row_number)).size !== rows.length ||
        b.decisions.length !== rows.length
      ) {
        throw new InputError("Explicit decision required for every row");
      }

      let posted = 0;
      for (const r of rows) {
        const d = b.decisions.find((x) => x.row_number === r.row_number);
        if (!d) throw new InputError("Missing decision");
        const parsed = JSON.parse(r.parsed) as Row;
        const resolvedKind = d.kind || parsed.kind;
        const canAutoResolveCategory =
          r.error === "Choose an expense category" &&
          (Boolean(d.category_id) ||
            (resolvedKind === "transfer" && Boolean(d.destination_id)) ||
            resolvedKind === "income");

        if (
          d.decision !== "skip" &&
          ((r.error && !canAutoResolveCategory) || r.duplicate === "exact")
        ) {
          throw new InputError(
            "Invalid and exact duplicate rows must explicitly be skipped",
          );
        }
        if (r.duplicate === "probable" && d.decision === "accept") {
          throw new InputError(
            "Probable duplicate requires explicit not-duplicate decision",
          );
        }

        let t: { id: string } | null = null;
        if (d.decision !== "skip") {
          const finalKind = resolvedKind;
          if (finalKind === "transfer" && !d.destination_id) {
            throw new InputError("Choose a destination account for transfer");
          }
          const finalSplits = ["expense", "refund"].includes(finalKind)
            ? d.category_id
              ? [{ category_id: d.category_id, amount: parsed.amount }]
              : parsed.splits
            : [];
          const payload = {
            ...parsed,
            kind: finalKind,
            splits: finalSplits,
            account_id: batch.account_id,
            ...(finalKind === "transfer"
              ? { destination_id: d.destination_id }
              : {}),
          };
          t = post(
            db,
            h,
            res.locals.actor,
            payload,
            settings.source,
            parsed.external_id || null,
          ) as { id: string };
          posted++;
        }
        run(
          db,
          "UPDATE import_rows SET decision=?,transaction_id=? WHERE batch_id=? AND row_number=? AND household_id=?",
          [d.decision, t?.id || null, id, r.row_number, h],
        );
      }

      run(
        db,
        "UPDATE batches SET status='complete',completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE household_id=? AND id=?",
        [h, id],
      );
      audit(db, h, res.locals.actor, "commit-import", id, {
        posted,
        decisions: b.decisions,
      });
      return { id, status: "complete", posted };
    }),
  );

  app.get("/api/audit", (_req, res) => {
    const rows = all<Row>(
      db,
      "SELECT * FROM audit WHERE household_id=? ORDER BY id DESC LIMIT 200",
      [res.locals.household.id],
    ).map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
    res.json(rows);
  });

  app.get("/api/export/:type", (req, res) => {
    const h = res.locals.household.id;
    let rows: Row[];
    if (req.params.type === "transactions") {
      rows = all<Row>(
        db,
        "SELECT t.id,t.date,t.kind,t.payee,t.memo,t.amount,t.source,t.external_id,t.voided,a.name AS account,c.name AS category,s.amount AS split_amount FROM transactions t JOIN accounts a ON a.id=t.source_account LEFT JOIN splits s ON s.transaction_id=t.id LEFT JOIN categories c ON c.id=s.category_id WHERE t.household_id=? ORDER BY t.date,t.id",
        [h],
      );
    } else if (req.params.type === "budget") {
      rows = all<Row>(
        db,
        "SELECT c.name,c.rollover,t.year,t.amount AS annual_target,a.month,a.amount AS allocation FROM categories c LEFT JOIN targets t ON t.category_id=c.id LEFT JOIN allocations a ON a.category_id=c.id AND substr(a.month,1,4)=CAST(t.year AS TEXT) WHERE c.household_id=? ORDER BY c.name,t.year,a.month",
        [h],
      );
    } else if (req.params.type === "journal") {
      const state = loadLedgerState(db, h);
      const journal = buildJournal(state as any);
      rows = journal.flatMap((entry) =>
        entry.lines.map((line) => ({
          entry_id: entry.id,
          date: entry.date,
          kind: entry.kind,
          description: entry.description,
          reference: entry.reference,
          reconciled: entry.reconciled ? "yes" : "no",
          account: line.accountLabel,
          account_type: line.accountType,
          debit: line.debit,
          credit: line.credit,
        })),
      );
    } else if (req.params.type === "trial-balance") {
      const asOf =
        typeof req.query.asOf === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(req.query.asOf)
          ? req.query.asOf
          : new Date().toISOString().slice(0, 10);
      const state = loadLedgerState(db, h);
      const tb = buildTrialBalance(state as any, asOf);
      rows = tb.rows.map((r) => ({
        as_of: tb.asOfDate,
        account: r.accountLabel,
        type: r.accountType,
        debit: r.debit,
        credit: r.credit,
        net_balance: r.netBalance,
      }));
    } else {
      res.status(404).end();
      return;
    }
    const keys = Object.keys(rows[0] || {});
    res
      .set({
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="budgey-${req.params.type}.csv"`,
      })
      .send(
        [
          keys.map(csvCell).join(","),
          ...rows.map((r) => keys.map((k) => csvCell(r[k])).join(",")),
        ].join("\r\n"),
      );
  });

  app.get("/api/backup/sqlite", async (_req, res, next) => {
    const tmpFile = join(tmpdir(), `budgey-backup-${randomUUID()}.sqlite`);
    try {
      await exportBackup(db, tmpFile);
      const buf = await readFile(tmpFile);
      const day = new Date().toISOString().slice(0, 10);
      res
        .set({
          "Content-Type": "application/vnd.sqlite3",
          "Content-Disposition": `attachment; filename="budgey-backup-${day}.sqlite"`,
        })
        .send(buf);
    } catch (e) {
      next(e);
    } finally {
      await unlink(tmpFile).catch(() => undefined);
    }
  });

  app.use("/api", (_req, res) =>
    res.status(404).json({ error: "Route not found" }),
  );

  if (env.APP_ENV === "development") {
    const { createServer } = await import("vite");
    const vite = await createServer({
      server: { middlewareMode: true, hmr: false, host: "127.0.0.1" },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static("dist/public", { index: false }));
    app.get("/{*path}", (_req, res) =>
      res.sendFile("index.html", { root: "dist/public" }),
    );
  }

  app.use(
    (
      err: any,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const id = randomUUID();
      const msg = String(err?.message || "");
      const code = String(err?.code || err?.errcode || "");
      const isValidation =
        err instanceof z.ZodError ||
        err instanceof InputError ||
        err instanceof SyntaxError ||
        err?.type === "entity.too.large";
      const isConflict =
        code === "23505" || msg.includes("UNIQUE constraint failed");
      const isConstraint =
        code.startsWith("23") ||
        msg.includes("constraint failed") ||
        msg.includes("Immutable") ||
        msg.includes("Reconciled") ||
        msg.includes("Use a void") ||
        msg.includes("rollover");
      const status = isValidation
        ? 400
        : isConflict
          ? 409
          : isConstraint
            ? 400
            : 503;
      console.error(
        JSON.stringify({
          event: "request-failed",
          id,
          code: code || (isValidation ? "validation" : "error"),
          status,
        }),
      );
      res.status(status).json({
        error:
          err instanceof z.ZodError
            ? err.issues
                .map((x) =>
                  [x.path.join("."), x.message].filter(Boolean).join(": "),
                )
                .join("; ")
            : status === 409
              ? "Record already exists; review duplicates"
              : status === 503
                ? "Database unavailable"
                : err instanceof InputError
                  ? err.message
                  : isConstraint
                    ? msg || "Data violates a ledger constraint"
                    : "Invalid request body",
        request_id: id,
      });
    },
  );

  return app;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const db = getDb();
  migrate(db);
  const app = await createApp(db, process.env);
  const port = Number(process.env.PORT || 3100);
  const host = process.env.HOST || "127.0.0.1";
  const server = app.listen(port, host, () =>
    console.log(`Budgey listening on http://${host}:${port}`),
  );
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () =>
      server.close(() => {
        closeDb();
        process.exit(0);
      }),
    );
  }
}
