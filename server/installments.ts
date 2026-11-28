import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { all, get, run } from "./db.js";
import { InputError } from "./domain.js";
import { audit, date, minor, post } from "./ledger.js";

export function addCalendarMonths(isoDate: string, offset: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const totalMonths = y * 12 + (m - 1) + offset;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths % 12; // 0-indexed
  const lastDay = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(d, lastDay);
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

export function splitInstallments(
  totalAmount: number,
  count: number,
  startDate: string,
) {
  const base = Math.floor(totalAmount / count);
  const rem = totalAmount - base * count;
  const result: {
    installment_number: number;
    due_date: string;
    amount: number;
  }[] = [];
  for (let i = 0; i < count; i++) {
    result.push({
      installment_number: i + 1,
      due_date: addCalendarMonths(startDate, i),
      amount: base + (i < rem ? 1 : 0),
    });
  }
  return result;
}

const createPlanSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    provider: z.string().trim().max(80).default(""),
    total_amount: minor.positive(),
    installment_count: z.number().int().min(2).max(120),
    start_date: date,
    account_id: z.string().uuid(),
    category_id: z.string().uuid(),
    notes: z.string().max(1000).default(""),
    pay_first_now: z.boolean().default(true),
  })
  .strict();

export function listInstallments(db: DatabaseSync, h: string) {
  const plans = all<Record<string, any>>(
    db,
    `SELECT p.*, a.name AS account_name, c.name AS category_name
     FROM installment_plans p
     JOIN accounts a ON a.id = p.account_id
     JOIN categories c ON c.id = p.category_id
     WHERE p.household_id = ?
     ORDER BY p.archived, p.created_at DESC`,
    [h],
  );
  const payments = all<Record<string, any>>(
    db,
    `SELECT ip.*, t.voided AS tx_voided
     FROM installment_payments ip
     LEFT JOIN transactions t ON t.id = ip.transaction_id
     WHERE ip.household_id = ?
     ORDER BY ip.installment_number`,
    [h],
  );
  const byPlan = new Map<string, Record<string, any>[]>();
  for (const p of payments) {
    const paid = Boolean(p.transaction_id) && !p.tx_voided;
    const item = {
      id: p.id,
      plan_id: p.plan_id,
      installment_number: p.installment_number,
      due_date: p.due_date,
      amount: p.amount,
      transaction_id: paid ? p.transaction_id : null,
      paid,
    };
    const arr = byPlan.get(p.plan_id) || [];
    arr.push(item);
    byPlan.set(p.plan_id, arr);
  }
  return plans.map((plan) => {
    const planPayments = byPlan.get(plan.id) || [];
    const paidPayments = planPayments.filter((p) => p.paid);
    const unpaidPayments = planPayments.filter((p) => !p.paid);
    const paid_amount = paidPayments.reduce((s, p) => s + p.amount, 0);
    const remaining_amount = unpaidPayments.reduce((s, p) => s + p.amount, 0);
    return {
      ...(plan as Record<string, any>),
      archived: Boolean(plan.archived),
      payments: planPayments,
      paid_count: paidPayments.length,
      paid_amount,
      remaining_amount,
      next_payment: unpaidPayments[0] || null,
    } as Record<string, any>;
  });
}

export function createInstallmentPlan(
  db: DatabaseSync,
  h: string,
  actor: string,
  input: unknown,
) {
  const b = createPlanSchema.parse(input);
  const acc = get<{ id: string }>(
    db,
    "SELECT id FROM accounts WHERE household_id=? AND id=? AND archived=0",
    [h, b.account_id],
  );
  if (!acc) throw new InputError("Account missing or archived");

  const cat = get<{ id: string }>(
    db,
    "SELECT id FROM categories WHERE household_id=? AND id=? AND archived=0",
    [h, b.category_id],
  );
  if (!cat) throw new InputError("Envelope missing or archived");

  const planId = randomUUID();
  run(
    db,
    `INSERT INTO installment_plans(id,household_id,name,provider,total_amount,installment_count,start_date,account_id,category_id,notes)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [
      planId,
      h,
      b.name,
      b.provider,
      b.total_amount,
      b.installment_count,
      b.start_date,
      b.account_id,
      b.category_id,
      b.notes,
    ],
  );

  const schedule = splitInstallments(
    b.total_amount,
    b.installment_count,
    b.start_date,
  );

  for (const item of schedule) {
    const payId = randomUUID();
    let txId: string | null = null;
    if (b.pay_first_now && item.installment_number === 1) {
      const label = b.provider
        ? `${b.name} (${b.provider} 1/${b.installment_count})`
        : `${b.name} (1/${b.installment_count})`;
      const tx = post(
        db,
        h,
        actor,
        {
          kind: "expense",
          date: item.due_date,
          payee: label,
          memo: b.notes || `Installment 1 of ${b.installment_count}`,
          amount: item.amount,
          account_id: b.account_id,
          splits: [{ category_id: b.category_id, amount: item.amount }],
        },
        "installment",
      );
      txId = tx.id;
    }
    run(
      db,
      `INSERT INTO installment_payments(id,household_id,plan_id,installment_number,due_date,amount,transaction_id)
       VALUES(?,?,?,?,?,?,?)`,
      [
        payId,
        h,
        planId,
        item.installment_number,
        item.due_date,
        item.amount,
        txId,
      ],
    );
  }

  audit(db, h, actor, "create-installment-plan", "installment:" + planId, b);
  return listInstallments(db, h).find((p) => p.id === planId)!;
}

export function payInstallment(
  db: DatabaseSync,
  h: string,
  actor: string,
  paymentId: string,
  input: unknown,
) {
  const pid = z.string().uuid().parse(paymentId);
  const b = z
    .object({
      date: date.optional(),
      account_id: z.string().uuid().optional(),
    })
    .default({})
    .parse(input ?? {});

  const row = get<Record<string, any>>(
    db,
    `SELECT ip.*, p.name AS plan_name, p.provider, p.installment_count, p.account_id AS default_account_id, p.category_id, p.notes, t.voided AS tx_voided
     FROM installment_payments ip
     JOIN installment_plans p ON p.id = ip.plan_id
     LEFT JOIN transactions t ON t.id = ip.transaction_id
     WHERE ip.household_id = ? AND ip.id = ?`,
    [h, pid],
  );
  if (!row) throw new InputError("Installment payment missing");
  if (row.transaction_id && !row.tx_voided) {
    throw new InputError("Installment already paid");
  }

  const label = row.provider
    ? `${row.plan_name} (${row.provider} ${row.installment_number}/${row.installment_count})`
    : `${row.plan_name} (${row.installment_number}/${row.installment_count})`;

  const tx = post(
    db,
    h,
    actor,
    {
      kind: "expense",
      date: b.date || row.due_date,
      payee: label,
      memo:
        row.notes ||
        `Installment ${row.installment_number} of ${row.installment_count}`,
      amount: row.amount,
      account_id: b.account_id || row.default_account_id,
      splits: [{ category_id: row.category_id, amount: row.amount }],
    },
    "installment",
  );

  run(
    db,
    "UPDATE installment_payments SET transaction_id=? WHERE household_id=? AND id=?",
    [tx.id, h, pid],
  );
  audit(db, h, actor, "pay-installment", "installment_payment:" + pid, {
    transaction_id: tx.id,
    amount: row.amount,
  });
  return { ok: true, transaction_id: tx.id };
}

export function archiveInstallmentPlan(
  db: DatabaseSync,
  h: string,
  actor: string,
  planId: string,
  input: unknown,
) {
  const pid = z.string().uuid().parse(planId);
  const b = z.object({ archived: z.boolean() }).parse(input);
  const existing = get(
    db,
    "SELECT id FROM installment_plans WHERE household_id=? AND id=?",
    [h, pid],
  );
  if (!existing) throw new InputError("Installment plan missing");
  run(
    db,
    "UPDATE installment_plans SET archived=? WHERE household_id=? AND id=?",
    [b.archived ? 1 : 0, h, pid],
  );
  audit(db, h, actor, "archive-installment-plan", "installment:" + pid, b);
  return { ok: true };
}
