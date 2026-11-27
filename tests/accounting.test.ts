import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAccountRegister,
  buildIncomeStatement,
  buildJournal,
  buildTrialBalance,
} from "../src/accounting.js";

const sampleState = {
  accounts: [
    {
      id: "a1",
      name: "Checking",
      type: "checking",
      opening_date: "2026-01-01",
      opening_balance: 100000,
      balance: 240000,
    },
    {
      id: "a2",
      name: "Cash Wallet",
      type: "cash",
      opening_date: "2026-01-01",
      opening_balance: 10000,
      balance: 20000,
    },
    {
      id: "a3",
      name: "Card",
      type: "credit",
      opening_date: "2026-01-01",
      opening_balance: -5000,
      balance: -5000,
    },
  ],
  categories: [
    { id: "c1", name: "Groceries" },
    { id: "c2", name: "Coffee" },
  ],
  transactions: [
    {
      id: "t1",
      kind: "income",
      date: "2026-01-05",
      payee: "Employer",
      amount: 200000,
      source: "manual",
      source_account: "a1",
      splits: [],
      entries: [{ account_id: "a1", amount: 200000 }],
    },
    {
      id: "t2",
      kind: "expense",
      date: "2026-01-10",
      payee: "Market",
      amount: 50000,
      source: "manual",
      source_account: "a1",
      splits: [
        { category_id: "c1", amount: 40000, name: "Groceries" },
        { category_id: "c2", amount: 10000, name: "Coffee" },
      ],
      entries: [{ account_id: "a1", amount: -50000 }],
    },
    {
      id: "t3",
      kind: "refund",
      date: "2026-01-12",
      payee: "Market Refund",
      amount: 5000,
      source: "manual",
      source_account: "a1",
      splits: [{ category_id: "c1", amount: 5000, name: "Groceries" }],
      entries: [{ account_id: "a1", amount: 5000 }],
    },
    {
      id: "t4",
      kind: "transfer",
      date: "2026-01-15",
      payee: "ATM Withdrawal",
      amount: 10000,
      source: "manual",
      source_account: "a1",
      splits: [],
      entries: [
        { account_id: "a1", amount: -10000 },
        { account_id: "a2", amount: 10000 },
      ],
    },
  ],
  reconciliations: [
    { id: "r1", account_id: "a1", date: "2026-01-12", difference: 0 },
  ],
};

test("buildJournal produces balanced double-entry lines and accurate reconciled status", () => {
  const journal = buildJournal(sampleState);
  for (const entry of journal) {
    const dr = entry.lines.reduce((s, l) => s + l.debit, 0);
    const cr = entry.lines.reduce((s, l) => s + l.credit, 0);
    assert.equal(dr, cr, `Entry ${entry.id} must balance`);
  }
  const t2 = journal.find((e) => e.id === "t2")!;
  const t4 = journal.find((e) => e.id === "t4")!;
  assert.equal(t2.reconciled, true);
  assert.equal(t4.reconciled, false);
});

test("buildTrialBalance balances debits and credits across all account classes", () => {
  const tb = buildTrialBalance(sampleState, "2026-01-31");
  assert.equal(tb.balanced, true);
  assert.equal(tb.totalDebit, tb.totalCredit);
  const cashRow = tb.rows.find((r) => r.accountKey === "acct:a2")!;
  assert.equal(cashRow.netBalance, 20000);
});

test("buildIncomeStatement excludes transfers and nets refunds against category expenses", () => {
  const pnl = buildIncomeStatement(sampleState, "2026-01-01", "2026-01-31");
  assert.equal(pnl.totalIncome, 200000);
  assert.equal(pnl.totalExpenses, 45000);
  assert.equal(pnl.netIncome, 155000);
  assert.equal(pnl.transfersCount, 1);
  assert.equal(pnl.transfersTotal, 10000);
});

test("buildAccountRegister computes running balances chronologically", () => {
  const reg = buildAccountRegister(sampleState, "a1");
  assert.equal(reg[0].runningBalance, 245000);
  assert.equal(reg[reg.length - 1].isOpening, true);
  assert.equal(reg[reg.length - 1].runningBalance, 100000);
});
