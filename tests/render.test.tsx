import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import Accounting from "../src/AccountingView";
import Imports from "../src/ImportsView";
import Projections from "../src/ProjectionsView";

test("empty production household renders real zero balances and onboarding actions without sample data", () => {
  const html = renderToStaticMarkup(
    <App
      initialData={{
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
      }}
    />,
  );
  assert.match(html, /What are you making room for/);
  assert.match(html, /Create an envelope/);
  assert.match(html, /Add a transaction/);
  assert.match(html, /€0\.00/);
  assert.doesNotMatch(html, /DEVELOPMENT DEMO|The corner market|Sunday coffee/);
  assert.match(html, /aria-current="page"/);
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
  assert.match(accountingHtml, /INCOME STATEMENT/);

  const projectionsHtml = renderToStaticMarkup(
    <Projections
      data={sampleData}
      today="2026-01-15"
      api={async () => ({ goals: [], scenarios: [] })}
      online={true}
      fmt={fmt}
    />,
  );
  assert.match(projectionsHtml, /SAVINGS SIMULATOR/);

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
  assert.match(importsHtml, /LOAD FROM ANY SOURCE/);
});
