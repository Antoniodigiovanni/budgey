import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDb, migrate, inTransaction, run, get } from "../server/db.js";
import { post } from "../server/ledger.js";
import { createWealth, wealthState } from "../server/wealth.js";
import {
  createGoal,
  createScenario,
  listProjections,
} from "../server/projections.js";

test("SQLite migrations, immutability triggers, reconciliation locks, wealth timelines, and projections", () => {
  const db = openDb(":memory:");
  try {
    migrate(db);
    const h = randomUUID();
    const h2 = randomUUID();
    run(
      db,
      "INSERT INTO households(id,owner,name,currency,timezone) VALUES(?,'test@example.com','Test','EUR','UTC')",
      [h],
    );
    run(
      db,
      "INSERT INTO households(id,owner,name,currency,timezone) VALUES(?,'other@example.com','Other','EUR','UTC')",
      [h2],
    );

    const checking = randomUUID();
    const card = randomUUID();
    run(
      db,
      "INSERT INTO accounts(id,household_id,name,type,opening_date,opening_balance) VALUES(?,?,'Cash','checking','2026-01-01',10000)",
      [checking, h],
    );
    run(
      db,
      "INSERT INTO accounts(id,household_id,name,type,opening_date,opening_balance) VALUES(?,?,'Card','credit','2026-01-01',0)",
      [card, h],
    );

    const food = randomUUID();
    run(
      db,
      "INSERT INTO categories(id,household_id,name,rollover) VALUES(?,?,'Food',1)",
      [food, h],
    );

    inTransaction(db, () => {
      post(
        db,
        h,
        "test@example.com",
        {
          kind: "expense",
          date: "2026-01-03",
          payee: "Shop",
          amount: 1000,
          account_id: checking,
          splits: [{ category_id: food, amount: 1000 }],
        },
        "bank",
        "stable-1",
      );
    });

    // Duplicate external_id fails atomically
    assert.throws(() =>
      inTransaction(db, () =>
        post(
          db,
          h,
          "test@example.com",
          {
            kind: "expense",
            date: "2026-01-03",
            payee: "Shop",
            amount: 1000,
            account_id: checking,
            splits: [{ category_id: food, amount: 1000 }],
          },
          "bank",
          "stable-1",
        ),
      ),
    );

    // Immutability triggers on entries
    assert.throws(() => run(db, "UPDATE entries SET amount=1"), /Immutable/);
    assert.throws(() => run(db, "DELETE FROM entries"), /Immutable/);

    // Reconciled period protects against backdated entries and voids
    run(
      db,
      "INSERT INTO reconciliations(id,household_id,account_id,date,statement,calculated,difference) VALUES(?,?,?,'2026-01-05',9000,9000,0)",
      [randomUUID(), h, checking],
    );
    assert.throws(
      () =>
        inTransaction(db, () =>
          post(db, h, "test@example.com", {
            kind: "expense",
            date: "2026-01-04",
            payee: "Backdated",
            amount: 100,
            account_id: checking,
            splits: [{ category_id: food, amount: 100 }],
          }),
        ),
      /Reconciled/,
    );
    assert.throws(
      () =>
        run(db, "UPDATE transactions SET voided=1 WHERE household_id=?", [h]),
      /Reconciled/,
    );

    // Wealth invariants & rollback
    const p = inTransaction(db, () =>
      createWealth(db, h, "test@example.com", "portfolios", {
        name: "Broker",
        opening_date: "2026-01-01",
        opening_cash: 10000,
      }),
    );
    const i = inTransaction(db, () =>
      createWealth(db, h, "test@example.com", "instruments", { name: "Fund" }),
    );
    inTransaction(db, () =>
      createWealth(db, h, "test@example.com", "events", {
        portfolio_id: p.id,
        instrument_id: i.id,
        kind: "buy",
        date: "2026-01-03",
        amount: 2500,
        units: "1.25",
        fees: 25,
      }),
    );
    assert.throws(
      () =>
        inTransaction(db, () =>
          createWealth(db, h, "test@example.com", "events", {
            portfolio_id: p.id,
            kind: "withdrawal",
            date: "2026-01-02",
            amount: 8000,
          }),
        ),
      /cash/i,
    );
    assert.equal(
      get<{ n: number }>(db, "SELECT count(*) AS n FROM wealth_events")!.n,
      1,
    );
    assert.equal(wealthState(db, h2, "2026-01-31").snapshot.rows.length, 0);

    // Projections persistence
    inTransaction(db, () => {
      createGoal(db, h, "test@example.com", {
        name: "Reserve",
        target_amount: 500000,
        current_amount: 100000,
        monthly_contribution: 25000,
        annual_yield_bps: 300,
      });
      createScenario(db, h, "test@example.com", {
        name: "Base",
        months: 24,
        monthly_income: 300000,
        monthly_expenses: 200000,
      });
    });
    const proj = listProjections(db, h);
    assert.equal(proj.goals.length, 1);
    assert.equal(proj.scenarios.length, 1);
  } finally {
    db.close();
  }
});
