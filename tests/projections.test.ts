import test from "node:test";
import assert from "node:assert/strict";
import {
  baselineFromLedger,
  evaluateGoal,
  projectSavings,
} from "../src/projections.js";

test("baselineFromLedger computes liquid cash, credit debt, monthly averages, and runway", () => {
  const b = baselineFromLedger(
    {
      accounts: [
        {
          id: "1",
          name: "Checking",
          type: "checking",
          opening_date: "2026-01-01",
          opening_balance: 100000,
          balance: 200000,
        },
        {
          id: "2",
          name: "Wallet",
          type: "cash",
          opening_date: "2026-01-01",
          opening_balance: 5000,
          balance: 10000,
        },
        {
          id: "3",
          name: "Card",
          type: "credit",
          opening_date: "2026-01-01",
          opening_balance: 0,
          balance: -30000,
        },
      ],
      transactions: [
        { id: "t1", kind: "income", date: "2026-01-10", amount: 300000 },
        { id: "t2", kind: "expense", date: "2026-01-12", amount: 100000 },
        { id: "t3", kind: "income", date: "2026-02-10", amount: 300000 },
        { id: "t4", kind: "expense", date: "2026-02-15", amount: 150000 },
        { id: "t5", kind: "transfer", date: "2026-02-16", amount: 50000 },
        {
          id: "t6",
          kind: "expense",
          date: "2026-02-20",
          amount: 999999,
          voided: true,
        },
      ],
    },
    "2026-02-28",
  );
  assert.equal(b.liquidCash, 210000);
  assert.equal(b.physicalCash, 10000);
  assert.equal(b.creditDebt, 30000);
  assert.equal(b.netLiquid, 180000);
  assert.equal(b.monthsAnalyzed, 2);
  assert.equal(b.avgMonthlyIncome, 300000);
  assert.equal(b.avgMonthlyExpenses, 125000);
  assert.equal(b.avgMonthlySavings, 175000);
  assert.equal(b.runwayMonths, 1.4);
});

test("projectSavings compounds interest and computes inflation-adjusted real balance", () => {
  const res = projectSavings({
    startMonth: "2026-01",
    months: 12,
    startingBalance: 100000,
    monthlyIncome: 200000,
    monthlyExpenses: 100000,
    annualReturnBps: 1200,
    annualInflationBps: 300,
  });
  assert.equal(res.points.length, 13);
  assert.equal(res.netMonthlySavings, 100000);
  assert.equal(res.totalContributions, 1200000);
  assert.ok(res.totalInterest > 0);
  assert.equal(
    res.endNominal,
    100000 + res.totalContributions + res.totalInterest,
  );
  assert.ok(res.endReal < res.endNominal);
});

test("evaluateGoal determines completion month and target date track status", () => {
  const ev = evaluateGoal(
    {
      id: "g1",
      name: "Emergency",
      target_amount: 600000,
      current_amount: 100000,
      monthly_contribution: 50000,
      annual_yield_bps: 0,
      target_date: "2027-01-01",
      account_id: null,
      notes: "",
      archived: false,
    },
    "2026-01",
  );
  assert.equal(ev.remaining, 500000);
  assert.equal(ev.projectedMonths, 10);
  assert.equal(ev.projectedMonth, "2026-11");
  assert.equal(ev.onTrack, true);
});
