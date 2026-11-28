import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import Accounting from "../src/AccountingView";
import Imports from "../src/ImportsView";
import Projections from "../src/ProjectionsView";

test("empty production household renders real zero balances and onboarding actions without sample data", () => {
  const emptyState = {
    household: {
      name: "Test household",
      currency: "EUR",
      starting_funds: 0,
      demo: false,
    },
    accounts: [],
    categories: [],
    targets: [],
    allocations: [],
    transactions: [],
    profiles: [],
    batches: [],
    reconciliations: [],
  };
  const homeHtml = renderToStaticMarkup(<App initialData={emptyState} />);
  assert.match(homeHtml, /Spending by envelope/);
  assert.match(homeHtml, /Income vs Expenses/);
  assert.match(homeHtml, /Add account/);
  assert.match(homeHtml, /Create an envelope/);
  assert.match(homeHtml, /Add transaction/);
  assert.match(homeHtml, /€0\.00/);
  assert.doesNotMatch(
    homeHtml,
    /DEVELOPMENT DEMO|The corner market|Sunday coffee/,
  );
  assert.match(homeHtml, /aria-current="page"/);
  assert.match(homeHtml, /Switch to dark mode/);

  const budgetHtml = renderToStaticMarkup(
    <App initialData={emptyState} initialTab="Budget" />,
  );
  assert.match(budgetHtml, /No envelopes yet/);
  assert.match(budgetHtml, /<select aria-label="Budget month"/);
  assert.match(budgetHtml, /<select aria-label="Budget year"/);
  assert.doesNotMatch(budgetHtml, /type="month"/);
});

test("new Accounting, Projections, and Imports components render cleanly", () => {
  const sampleData = {
    accounts: [
      {
        id: "a1",
        name: "Checking",
        type: "checking",
        opening_date: "2026-01-01",
        opening_balance: 10000,
        balance: 10000,
        archived: false,
      },
    ],
    categories: [
      { id: "c1", name: "Groceries", rollover: true, archived: false },
    ],
    transactions: [],
    reconciliations: [],
    profiles: [],
    batches: [],
  };
  const fmt = (n: number) => `€${(n / 100).toFixed(2)}`;
  const accountingHtml = renderToStaticMarkup(
    <Accounting data={sampleData} today="2026-01-15" fmt={fmt} />,
  );
  assert.match(accountingHtml, /Net Surplus/);

  const projectionsHtml = renderToStaticMarkup(
    <Projections
      data={sampleData}
      today="2026-01-15"
      api={async () => ({ goals: [], scenarios: [] })}
      online={true}
      fmt={fmt}
    />,
  );
  assert.match(projectionsHtml, /Projected in 36 mo/);
  assert.match(projectionsHtml, /var\(--text\)/);
  assert.doesNotMatch(projectionsHtml, /#111827|#eceef2/);

  const importsHtml = renderToStaticMarkup(
    <Imports
      data={sampleData}
      api={async () => ({})}
      refresh={async () => undefined}
      fmt={fmt}
      busy={false}
      online={true}
      setError={() => undefined}
      setNotice={() => undefined}
    />,
  );
  assert.match(importsHtml, /Import transactions/);
});
