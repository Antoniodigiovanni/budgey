import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { all, get, run } from "./db.js";
import { InputError } from "./domain.js";
import { audit, date, minor } from "./ledger.js";

const goalSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    target_amount: minor.positive(),
    current_amount: minor.nonnegative().default(0),
    monthly_contribution: minor.nonnegative().default(0),
    annual_yield_bps: z.number().int().min(0).max(10000).default(0),
    target_date: date.nullable().optional().default(null),
    account_id: z.string().uuid().nullable().optional().default(null),
    notes: z.string().max(1000).default(""),
  })
  .strict();

const goalUpdateSchema = goalSchema
  .extend({
    archived: z.boolean().default(false),
  })
  .strict();

const scenarioSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    months: z.number().int().min(1).max(600).default(36),
    monthly_income: minor.nonnegative(),
    monthly_expenses: minor.nonnegative(),
    annual_return_bps: z.number().int().min(0).max(10000).default(300),
    annual_inflation_bps: z.number().int().min(0).max(5000).default(200),
    starting_savings: minor.nullable().optional().default(null),
  })
  .strict();

export function listProjections(db: DatabaseSync, h: string) {
  const goals = all<Record<string, unknown>>(
    db,
    "SELECT * FROM savings_goals WHERE household_id=? ORDER BY archived, created_at DESC",
    [h],
  ).map((g) => ({ ...g, archived: Boolean(g.archived) }));

  const scenarios = all<Record<string, unknown>>(
    db,
    "SELECT * FROM projection_scenarios WHERE household_id=? ORDER BY created_at DESC",
    [h],
  );

  return { goals, scenarios };
}

export function createGoal(
  db: DatabaseSync,
  h: string,
  actor: string,
  input: unknown,
) {
  const b = goalSchema.parse(input);
  if (b.account_id) {
    const acc = get(
      db,
      "SELECT id FROM accounts WHERE household_id=? AND id=?",
      [h, b.account_id],
    );
    if (!acc) throw new InputError("Linked account missing");
  }
  const id = randomUUID();
  run(
    db,
    "INSERT INTO savings_goals(id,household_id,name,target_amount,current_amount,monthly_contribution,annual_yield_bps,target_date,account_id,notes) VALUES(?,?,?,?,?,?,?,?,?,?)",
    [
      id,
      h,
      b.name,
      b.target_amount,
      b.current_amount,
      b.monthly_contribution,
      b.annual_yield_bps,
      b.target_date ?? null,
      b.account_id ?? null,
      b.notes,
    ],
  );
  audit(db, h, actor, "create-goal", "goal:" + id, b);
  const row = get<Record<string, unknown>>(
    db,
    "SELECT * FROM savings_goals WHERE id=?",
    [id],
  )!;
  return { ...row, archived: Boolean(row.archived) };
}

export function updateGoal(
  db: DatabaseSync,
  h: string,
  actor: string,
  id: string,
  input: unknown,
) {
  const goalId = z.string().uuid().parse(id);
  const b = goalUpdateSchema.parse(input);
  const before = get<Record<string, unknown>>(
    db,
    "SELECT * FROM savings_goals WHERE household_id=? AND id=?",
    [h, goalId],
  );
  if (!before) throw new InputError("Savings goal missing");
  if (b.account_id) {
    const acc = get(
      db,
      "SELECT id FROM accounts WHERE household_id=? AND id=?",
      [h, b.account_id],
    );
    if (!acc) throw new InputError("Linked account missing");
  }
  run(
    db,
    "UPDATE savings_goals SET name=?,target_amount=?,current_amount=?,monthly_contribution=?,annual_yield_bps=?,target_date=?,account_id=?,notes=?,archived=? WHERE household_id=? AND id=?",
    [
      b.name,
      b.target_amount,
      b.current_amount,
      b.monthly_contribution,
      b.annual_yield_bps,
      b.target_date ?? null,
      b.account_id ?? null,
      b.notes,
      b.archived ? 1 : 0,
      h,
      goalId,
    ],
  );
  audit(db, h, actor, "update-goal", "goal:" + goalId, { before, after: b });
  const row = get<Record<string, unknown>>(
    db,
    "SELECT * FROM savings_goals WHERE id=?",
    [goalId],
  )!;
  return { ...row, archived: Boolean(row.archived) };
}

export function createScenario(
  db: DatabaseSync,
  h: string,
  actor: string,
  input: unknown,
) {
  const b = scenarioSchema.parse(input);
  const id = randomUUID();
  run(
    db,
    "INSERT INTO projection_scenarios(id,household_id,name,months,monthly_income,monthly_expenses,annual_return_bps,annual_inflation_bps,starting_savings) VALUES(?,?,?,?,?,?,?,?,?)",
    [
      id,
      h,
      b.name,
      b.months,
      b.monthly_income,
      b.monthly_expenses,
      b.annual_return_bps,
      b.annual_inflation_bps,
      b.starting_savings ?? null,
    ],
  );
  audit(db, h, actor, "create-scenario", "scenario:" + id, b);
  return get<Record<string, unknown>>(
    db,
    "SELECT * FROM projection_scenarios WHERE id=?",
    [id],
  )!;
}

export function deleteScenario(
  db: DatabaseSync,
  h: string,
  actor: string,
  id: string,
) {
  const scenarioId = z.string().uuid().parse(id);
  const existing = get(
    db,
    "SELECT * FROM projection_scenarios WHERE household_id=? AND id=?",
    [h, scenarioId],
  );
  if (!existing) throw new InputError("Scenario missing");
  run(db, "DELETE FROM projection_scenarios WHERE household_id=? AND id=?", [
    h,
    scenarioId,
  ]);
  audit(db, h, actor, "delete-scenario", "scenario:" + scenarioId, existing);
  return { ok: true };
}
