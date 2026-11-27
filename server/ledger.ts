import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { all, get, run } from "./db.js";
import { InputError } from "./domain.js";

export const minor = z.number().int().safe();

export const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v,
    "Invalid date",
  );

export const transactionSchema = z
  .object({
    kind: z.enum(["income", "expense", "refund", "transfer"]),
    date,
    payee: z.string().trim().min(1).max(200),
    memo: z.string().max(2000).default(""),
    amount: minor.positive(),
    account_id: z.string().uuid(),
    destination_id: z.string().uuid().optional(),
    original_id: z.string().uuid().optional(),
    splits: z
      .array(
        z.object({ category_id: z.string().uuid(), amount: minor.positive() }),
      )
      .max(100)
      .default([]),
  })
  .superRefine((t, c) => {
    if (["expense", "refund"].includes(t.kind)) {
      if (t.splits.reduce((s, x) => s + x.amount, 0) !== t.amount)
        c.addIssue({
          code: "custom",
          message: "Splits must equal transaction amount",
        });
    } else if (t.splits.length)
      c.addIssue({
        code: "custom",
        message: "Income and transfers cannot have categories",
      });
    if (
      t.kind === "transfer" &&
      (!t.destination_id || t.destination_id === t.account_id)
    )
      c.addIssue({
        code: "custom",
        message: "Choose a different destination account",
      });
  });

export type TransactionInput = z.infer<typeof transactionSchema>;

export function audit(
  db: DatabaseSync,
  h: string,
  actor: string,
  action: string,
  entity: string,
  detail: unknown,
) {
  run(
    db,
    "INSERT INTO audit(household_id,actor,action,entity,detail) VALUES(?,?,?,?,?)",
    [h, actor, action, entity, JSON.stringify(detail)],
  );
}

export function verifyLedgerInvariants(db: DatabaseSync, txId: string) {
  const t = get<{
    id: string;
    household_id: string;
    kind: string;
    date: string;
    amount: number;
    source_account: string;
    original_id: string | null;
  }>(db, "SELECT * FROM transactions WHERE id=?", [txId]);
  if (!t) throw new InputError("Transaction missing");

  const entryStats = get<{ n: number; total: number; src: number }>(
    db,
    "SELECT count(*) AS n, COALESCE(sum(amount),0) AS total, COALESCE(sum(CASE WHEN account_id=? THEN amount ELSE 0 END),0) AS src FROM entries WHERE transaction_id=?",
    [t.source_account, t.id],
  )!;

  const splitStats = get<{ total: number }>(
    db,
    "SELECT COALESCE(sum(amount),0) AS total FROM splits WHERE transaction_id=?",
    [t.id],
  )!;

  const valid =
    (t.kind === "transfer"
      ? entryStats.n === 2 &&
        entryStats.total === 0 &&
        entryStats.src === -t.amount
      : entryStats.n === 1 &&
        entryStats.total === (t.kind === "expense" ? -t.amount : t.amount) &&
        entryStats.src === entryStats.total) &&
    (["expense", "refund"].includes(t.kind)
      ? splitStats.total === t.amount
      : splitStats.total === 0);

  if (!valid) throw new InputError("Ledger invariant violation");

  const invalidPeriod = get<{ ok: number }>(
    db,
    "SELECT 1 AS ok FROM entries e JOIN accounts a ON a.id=e.account_id WHERE e.transaction_id=? AND (a.opening_date>? OR a.archived=1)",
    [t.id, t.date],
  );
  if (invalidPeriod) throw new InputError("Invalid account period");

  if (t.original_id !== null) {
    const orig = get<{ ok: number }>(
      db,
      "SELECT 1 AS ok FROM transactions WHERE id=? AND household_id=? AND kind='expense'",
      [t.original_id, t.household_id],
    );
    if (t.kind !== "refund" || !orig) {
      throw new InputError("Refund link must reference an expense");
    }
  }
}

export function post(
  db: DatabaseSync,
  h: string,
  actor: string,
  input: unknown,
  source = "manual",
  external: string | null = null,
) {
  const t = transactionSchema.parse(input);
  const currency = (input as { currency?: unknown })?.currency;
  if (currency !== undefined) {
    const household = get<{ currency: string }>(
      db,
      "SELECT currency FROM households WHERE id=?",
      [h],
    );
    if (currency !== household?.currency)
      throw new InputError("Currency does not match household");
  }

  const ids = [
    t.account_id,
    ...(t.kind === "transfer" ? [t.destination_id!] : []),
  ];
  const placeholders = ids.map(() => "?").join(",");
  const accts = all<{ id: string; opening_date: string }>(
    db,
    `SELECT id,opening_date FROM accounts WHERE household_id=? AND id IN (${placeholders}) AND archived=0`,
    [h, ...ids],
  );
  if (accts.length !== ids.length || accts.some((a) => a.opening_date > t.date))
    throw new InputError(
      "Account missing, archived, or transaction predates opening",
    );

  if (t.splits.length) {
    const catIds = [...new Set(t.splits.map((s) => s.category_id))];
    if (catIds.length !== t.splits.length)
      throw new InputError("Invalid or repeated category");
    const catPlaceholders = catIds.map(() => "?").join(",");
    const cats = all<{ id: string }>(
      db,
      `SELECT id FROM categories WHERE household_id=? AND id IN (${catPlaceholders}) AND archived=0`,
      [h, ...catIds],
    );
    if (cats.length !== t.splits.length)
      throw new InputError("Invalid or repeated category");
  }

  const txId = randomUUID();
  run(
    db,
    "INSERT INTO transactions(id,household_id,kind,date,payee,memo,amount,source,external_id,source_account,original_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    [
      txId,
      h,
      t.kind,
      t.date,
      t.payee,
      t.memo,
      t.amount,
      source,
      external,
      t.account_id,
      t.original_id || null,
    ],
  );

  run(
    db,
    "INSERT INTO entries(household_id,transaction_id,account_id,amount) VALUES(?,?,?,?)",
    [
      h,
      txId,
      t.account_id,
      t.kind === "expense" || t.kind === "transfer" ? -t.amount : t.amount,
    ],
  );

  if (t.kind === "transfer") {
    run(
      db,
      "INSERT INTO entries(household_id,transaction_id,account_id,amount) VALUES(?,?,?,?)",
      [h, txId, t.destination_id!, t.amount],
    );
  }

  for (const s of t.splits) {
    run(
      db,
      "INSERT INTO splits(household_id,transaction_id,category_id,amount) VALUES(?,?,?,?)",
      [h, txId, s.category_id, s.amount],
    );
  }

  verifyLedgerInvariants(db, txId);

  audit(db, h, actor, "create", "transaction:" + txId, {
    ...t,
    source,
    external,
  });

  const row = get<Record<string, unknown> & { id: string }>(
    db,
    "SELECT * FROM transactions WHERE id=?",
    [txId],
  )!;
  return { ...row, voided: Boolean(row.voided) };
}

export function moveAllocation(
  db: DatabaseSync,
  h: string,
  actor: string,
  input: unknown,
) {
  const b = z
    .object({
      from_category_id: z.string().uuid(),
      to_category_id: z.string().uuid(),
      month: date.refine((v) => v.endsWith("-01")),
      amount: minor.positive(),
    })
    .refine(
      (v) => v.from_category_id !== v.to_category_id,
      "Choose two different envelopes",
    )
    .parse(input);

  const cats = all<{ id: string }>(
    db,
    "SELECT id FROM categories WHERE household_id=? AND id IN (?,?) AND archived=0",
    [h, b.from_category_id, b.to_category_id],
  );
  if (cats.length !== 2)
    throw new InputError("Both envelopes must exist and be active");

  run(
    db,
    "INSERT INTO allocations(id,household_id,category_id,month,amount) VALUES(?,?,?,?,?)",
    [randomUUID(), h, b.from_category_id, b.month, -b.amount],
  );
  run(
    db,
    "INSERT INTO allocations(id,household_id,category_id,month,amount) VALUES(?,?,?,?,?)",
    [randomUUID(), h, b.to_category_id, b.month, b.amount],
  );
  audit(db, h, actor, "move-allocation", b.to_category_id, b);
  return { ok: true };
}
