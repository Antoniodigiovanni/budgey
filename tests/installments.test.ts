import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDb, migrate, inTransaction, run } from "../server/db.js";
import {
  addCalendarMonths,
  createInstallmentPlan,
  listInstallments,
  payInstallment,
  splitInstallments,
} from "../server/installments.js";

test("splitInstallments distributes remainder cents exactly and clamps end-of-month dates", () => {
  const s = splitInstallments(10000, 3, "2026-01-31");
  assert.equal(s.length, 3);
  assert.deepEqual(
    s.map((x) => x.amount),
    [3334, 3333, 3333],
  );
  assert.deepEqual(
    s.map((x) => x.due_date),
    ["2026-01-31", "2026-02-28", "2026-03-31"],
  );
  assert.equal(addCalendarMonths("2024-01-31", 1), "2024-02-29");
});

test("installment plan tracks total owed, pays per-month expenses, and blocks double payment", () => {
  const db = openDb(":memory:");
  try {
    migrate(db);
    const h = randomUUID();
    const acct = randomUUID();
    const cat = randomUUID();
    run(
      db,
      "INSERT INTO households(id,owner,name,currency,timezone) VALUES(?,'u@example.com','Home','EUR','UTC')",
      [h],
    );
    run(
      db,
      "INSERT INTO accounts(id,household_id,name,type,opening_date,opening_balance) VALUES(?,?,'Bank','checking','2026-01-01',100000)",
      [acct, h],
    );
    run(
      db,
      "INSERT INTO categories(id,household_id,name,rollover) VALUES(?,?,'Tech',1)",
      [cat, h],
    );

    const plan = inTransaction(db, () =>
      createInstallmentPlan(db, h, "u@example.com", {
        name: "Headphones",
        provider: "PayPal Pay-in-3",
        total_amount: 30000,
        installment_count: 3,
        start_date: "2026-01-10",
        account_id: acct,
        category_id: cat,
        pay_first_now: true,
      }),
    );

    assert.equal(plan.paid_count, 1);
    assert.equal(plan.paid_amount, 10000);
    assert.equal(plan.remaining_amount, 20000);
    assert.equal(plan.next_payment.installment_number, 2);

    inTransaction(db, () =>
      payInstallment(db, h, "u@example.com", plan.next_payment.id, {}),
    );

    const updated = listInstallments(db, h)[0];
    assert.equal(updated.paid_count, 2);
    assert.equal(updated.remaining_amount, 10000);

    // Double pay rejected
    assert.throws(
      () =>
        inTransaction(db, () =>
          payInstallment(db, h, "u@example.com", plan.payments[0].id, {}),
        ),
      /already paid/i,
    );
  } finally {
    db.close();
  }
});
