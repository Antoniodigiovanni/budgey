import React, { useMemo, useState } from "react";
import {
  buildAccountRegister,
  buildIncomeStatement,
  buildJournal,
  buildTrialBalance,
} from "./accounting";

type Row = Record<string, any>;

export default function Accounting({
  data,
  today,
  fmt,
  mode = "pnl",
}: {
  data: Row;
  today: string;
  fmt: (n: number) => string;
  mode?: "pnl" | "ledger";
}) {
  const [ledgerTab, setLedgerTab] = useState<"trial" | "journal">("trial");
  const [fromDate, setFromDate] = useState(today.slice(0, 7) + "-01");
  const [toDate, setToDate] = useState(today);
  const [asOfDate, setAsOfDate] = useState(today);
  const [accountFilter, setAccountFilter] = useState("");

  const state = useMemo(
    () => ({
      accounts: data.accounts || [],
      categories: data.categories || [],
      transactions: data.transactions || [],
      reconciliations: data.reconciliations || [],
    }),
    [data],
  );

  const pnl = useMemo(
    () => buildIncomeStatement(state, fromDate, toDate),
    [state, fromDate, toDate],
  );
  const trial = useMemo(
    () => buildTrialBalance(state, asOfDate),
    [state, asOfDate],
  );
  const journal = useMemo(
    () =>
      buildJournal(state, {
        from: fromDate,
        to: toDate,
        accountId: accountFilter || undefined,
      }),
    [state, fromDate, toDate, accountFilter],
  );
  const register = useMemo(
    () => (accountFilter ? buildAccountRegister(state, accountFilter) : []),
    [state, accountFilter],
  );

  if (mode === "pnl") {
    return (
      <>
        <section className="metrics">
          <article className="metric">
            <span className="metric-label">Income</span>
            <strong className="metric-val ok-text">
              {fmt(pnl.totalIncome)}
            </strong>
            <span className="metric-sub">
              {fromDate} – {toDate}
            </span>
          </article>
          <article className="metric">
            <span className="metric-label">Expenses</span>
            <strong className="metric-val">{fmt(pnl.totalExpenses)}</strong>
            <span className="metric-sub">
              Net of refunds · {pnl.transfersCount} transfers excluded
            </span>
          </article>
          <article className="metric">
            <span className="metric-label">Net Surplus</span>
            <strong
              className={`metric-val ${pnl.netIncome < 0 ? "bad-text" : "ok-text"}`}
            >
              {fmt(pnl.netIncome)}
            </strong>
            <span className="metric-sub">
              {pnl.savingsRatePct}% savings rate
            </span>
          </article>
        </section>

        <section className="card">
          <div className="card-head">
            <div className="row-actions">
              <div className="seg">
                <button
                  type="button"
                  onClick={() => {
                    setFromDate(today.slice(0, 7) + "-01");
                    setToDate(today);
                  }}
                >
                  Month
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFromDate(today.slice(0, 4) + "-01-01");
                    setToDate(today);
                  }}
                >
                  YTD
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFromDate("2000-01-01");
                    setToDate("2200-12-31");
                  }}
                >
                  All
                </button>
              </div>
              <input
                aria-label="From date"
                type="date"
                style={{ width: "auto", padding: "5px 9px" }}
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
              <input
                aria-label="To date"
                type="date"
                style={{ width: "auto", padding: "5px 9px" }}
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>
          </div>

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Category</th>
                  <th className="num">Gross</th>
                  <th className="num">Refunds</th>
                  <th className="num">Net</th>
                  <th className="num">Share</th>
                </tr>
              </thead>
              <tbody>
                {pnl.expensesByCategory.map((c) => (
                  <tr key={c.category_id}>
                    <td>
                      <span className="cell-main">{c.name}</span>
                    </td>
                    <td className="num">{fmt(c.grossExpense)}</td>
                    <td className="num ok-text">{fmt(c.refunds)}</td>
                    <td className="num">{fmt(c.netExpense)}</td>
                    <td className="num">
                      {pnl.totalExpenses > 0
                        ? Math.round(
                            (c.netExpense / pnl.totalExpenses) * 1000,
                          ) /
                            10 +
                          "%"
                        : "0%"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!pnl.expensesByCategory.length && (
              <div className="empty">
                <p>No categorized expenses in this period.</p>
              </div>
            )}
          </div>
        </section>
      </>
    );
  }

  return (
    <section className="card">
      <div className="card-head">
        <div className="row-actions">
          <div className="seg">
            <button
              type="button"
              className={ledgerTab === "trial" ? "active" : ""}
              onClick={() => setLedgerTab("trial")}
            >
              Trial balance
            </button>
            <button
              type="button"
              className={ledgerTab === "journal" ? "active" : ""}
              onClick={() => setLedgerTab("journal")}
            >
              Journal & register
            </button>
          </div>
          {ledgerTab === "trial" && (
            <span className={`pill ${trial.balanced ? "ok" : "bad"}`}>
              {trial.balanced ? "Balanced" : "Out of balance"}
            </span>
          )}
        </div>

        <div className="row-actions">
          {ledgerTab === "trial" ? (
            <>
              <input
                aria-label="As of date"
                type="date"
                style={{ width: "auto", padding: "5px 9px" }}
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value || today)}
              />
              <a
                className="btn btn-ghost btn-sm"
                href={`/api/export/trial-balance?asOf=${asOfDate}`}
              >
                CSV
              </a>
            </>
          ) : (
            <>
              <select
                aria-label="Filter account"
                style={{ width: "auto", padding: "5px 9px" }}
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
              >
                <option value="">All accounts (Journal)</option>
                {(data.accounts || []).map((a: Row) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.type})
                  </option>
                ))}
              </select>
              <a className="btn btn-ghost btn-sm" href="/api/export/journal">
                CSV
              </a>
            </>
          )}
        </div>
      </div>

      {ledgerTab === "trial" ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Class</th>
                <th className="num">Debit</th>
                <th className="num">Credit</th>
                <th className="num">Net</th>
              </tr>
            </thead>
            <tbody>
              {trial.rows.map((r) => (
                <tr key={r.accountKey}>
                  <td>
                    <span className="cell-main">{r.accountLabel}</span>
                  </td>
                  <td>{r.accountType}</td>
                  <td className="num">{fmt(r.debit)}</td>
                  <td className="num">{fmt(r.credit)}</td>
                  <td className={`num ${r.netBalance < 0 ? "bad-text" : ""}`}>
                    {fmt(r.netBalance)}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={2}>Totals</th>
                <th className="num">{fmt(trial.totalDebit)}</th>
                <th className="num">{fmt(trial.totalCredit)}</th>
                <th className="num">
                  {fmt(trial.totalDebit - trial.totalCredit)}
                </th>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : accountFilter ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Payee</th>
                <th>Category</th>
                <th className="num">Change</th>
                <th className="num">Balance</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {register.map((r) => (
                <tr key={r.id}>
                  <td>{r.date}</td>
                  <td>
                    <span className="cell-main">{r.payee}</span>
                    {r.memo && <span className="cell-sub">{r.memo}</span>}
                  </td>
                  <td>{r.categoryLabel}</td>
                  <td className={`num ${r.change >= 0 ? "ok-text" : ""}`}>
                    {r.change >= 0 ? "+" : "−"}
                    {fmt(Math.abs(r.change))}
                  </td>
                  <td
                    className={`num ${r.runningBalance < 0 ? "bad-text" : ""}`}
                  >
                    {fmt(r.runningBalance)}
                  </td>
                  <td>
                    <span className={`pill ${r.reconciled ? "ok" : ""}`}>
                      {r.reconciled ? "Reconciled" : "Open"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th>Account</th>
                <th className="num">Debit</th>
                <th className="num">Credit</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {journal.flatMap((entry) =>
                entry.lines.map((line, idx) => (
                  <tr key={`${entry.id}-${idx}`}>
                    <td>{idx === 0 ? entry.date : ""}</td>
                    <td>
                      {idx === 0 ? (
                        <>
                          <span className="cell-main">{entry.description}</span>
                          <span className="cell-sub">
                            {entry.kind} · {entry.reference}
                          </span>
                        </>
                      ) : (
                        ""
                      )}
                    </td>
                    <td>
                      <span className="cell-main">{line.accountLabel}</span>
                      <span className="cell-sub">{line.accountType}</span>
                    </td>
                    <td className="num">{line.debit ? fmt(line.debit) : ""}</td>
                    <td className="num">
                      {line.credit ? fmt(line.credit) : ""}
                    </td>
                    <td>
                      {idx === 0 && entry.reconciled && (
                        <span className="pill ok">Reconciled</span>
                      )}
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
          {!journal.length && (
            <div className="empty">
              <p>No journal entries yet.</p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
