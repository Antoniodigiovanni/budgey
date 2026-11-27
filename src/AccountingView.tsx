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
}: {
  data: Row;
  today: string;
  fmt: (n: number) => string;
}) {
  const [view, setView] = useState<"pnl" | "trial" | "journal">("pnl");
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

  return (
    <div className="accounting">
      <div className="period">
        <div className="segmented">
          <button
            className={view === "pnl" ? "chosen" : ""}
            onClick={() => setView("pnl")}
          >
            Income Statement
          </button>
          <button
            className={view === "trial" ? "chosen" : ""}
            onClick={() => setView("trial")}
          >
            Trial Balance
          </button>
          <button
            className={view === "journal" ? "chosen" : ""}
            onClick={() => setView("journal")}
          >
            Journal & Register
          </button>
        </div>
        <div className="inline-actions">
          <a className="secondary" href="/api/export/journal">
            Journal CSV ↗
          </a>
          <a
            className="secondary"
            href={`/api/export/trial-balance?asOf=${asOfDate}`}
          >
            Trial Balance CSV ↗
          </a>
          <a className="secondary" href="/api/backup/sqlite">
            SQLite Backup ⤓
          </a>
        </div>
      </div>

      {view === "pnl" && (
        <section className="panel padded">
          <div className="panel-heading">
            <div>
              <small className="eyebrow">INCOME STATEMENT (P&L)</small>
              <h2>
                {fromDate} → {toDate}
              </h2>
              <p>
                Recognizes income and net expenses (gross spend minus refunds).
                Inter-account transfers are excluded from P&L.
              </p>
            </div>
            <div className="inline-actions">
              <button
                type="button"
                className="secondary small-btn"
                onClick={() => {
                  setFromDate(today.slice(0, 7) + "-01");
                  setToDate(today);
                }}
              >
                This month
              </button>
              <button
                type="button"
                className="secondary small-btn"
                onClick={() => {
                  setFromDate(today.slice(0, 4) + "-01-01");
                  setToDate(today);
                }}
              >
                Year to date
              </button>
              <button
                type="button"
                className="secondary small-btn"
                onClick={() => {
                  setFromDate("2000-01-01");
                  setToDate("2200-12-31");
                }}
              >
                All time
              </button>
            </div>
          </div>

          <div
            className="form-grid"
            style={{ maxWidth: 480, marginBottom: 20 }}
          >
            <label>
              From
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
            </label>
            <label>
              To
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </label>
          </div>

          <div className="projection-summary">
            <div>
              <small>TOTAL INCOME</small>
              <strong className="positive">{fmt(pnl.totalIncome)}</strong>
            </div>
            <div>
              <small>NET EXPENSES</small>
              <strong>{fmt(pnl.totalExpenses)}</strong>
            </div>
            <div>
              <small>NET INCOME (SURPLUS)</small>
              <strong className={pnl.netIncome < 0 ? "negative" : "positive"}>
                {fmt(pnl.netIncome)}
              </strong>
            </div>
            <div>
              <small>SAVINGS RATE</small>
              <strong>{pnl.savingsRatePct}%</strong>
            </div>
          </div>

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>EXPENSE CATEGORY</th>
                  <th>GROSS EXPENSE</th>
                  <th>REFUNDS</th>
                  <th>NET EXPENSE</th>
                  <th>SHARE OF SPEND</th>
                </tr>
              </thead>
              <tbody>
                {pnl.expensesByCategory.map((c) => (
                  <tr key={c.category_id}>
                    <td>
                      <b>{c.name}</b>
                    </td>
                    <td>{fmt(c.grossExpense)}</td>
                    <td className="positive">{fmt(c.refunds)}</td>
                    <td>{fmt(c.netExpense)}</td>
                    <td>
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
              <p className="empty">No categorized expenses in this period.</p>
            )}
          </div>
          <p className="hint" style={{ marginTop: 14 }}>
            Excluded from P&L: {pnl.transfersCount} inter-account transfer(s)
            totaling {fmt(pnl.transfersTotal)}.
          </p>
        </section>
      )}

      {view === "trial" && (
        <section className="panel padded">
          <div className="panel-heading">
            <div>
              <small className="eyebrow">DOUBLE-ENTRY TRIAL BALANCE</small>
              <h2>
                As of {trial.asOfDate}{" "}
                <span className="balance-pill">
                  {trial.balanced ? "Balanced ✓" : "Out of balance"}
                </span>
              </h2>
              <p>
                Every transaction posts equal debits and credits across asset,
                liability, equity, income, and expense accounts.
              </p>
            </div>
            <label style={{ width: 180 }}>
              As of date
              <input
                type="date"
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value || today)}
              />
            </label>
          </div>

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>ACCOUNT</th>
                  <th>CLASS</th>
                  <th>DEBIT</th>
                  <th>CREDIT</th>
                  <th>NET (DR − CR)</th>
                </tr>
              </thead>
              <tbody>
                {trial.rows.map((r) => (
                  <tr key={r.accountKey}>
                    <td>
                      <b>{r.accountLabel}</b>
                    </td>
                    <td>{r.accountType.toUpperCase()}</td>
                    <td>{fmt(r.debit)}</td>
                    <td>{fmt(r.credit)}</td>
                    <td className={r.netBalance < 0 ? "negative" : ""}>
                      {fmt(r.netBalance)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={2}>TOTALS</th>
                  <th>{fmt(trial.totalDebit)}</th>
                  <th>{fmt(trial.totalCredit)}</th>
                  <th>{fmt(trial.totalDebit - trial.totalCredit)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      {view === "journal" && (
        <section className="panel padded">
          <div className="panel-heading">
            <div>
              <small className="eyebrow">
                GENERAL JOURNAL & ACCOUNT REGISTER
              </small>
              <h2>
                {accountFilter
                  ? data.accounts.find((a: Row) => a.id === accountFilter)
                      ?.name + " Register"
                  : "Double-Entry General Journal"}
              </h2>
              <p>
                Select an account to view its running-balance register, or view
                full balanced journal lines across all accounts.
              </p>
            </div>
            <div className="form-grid" style={{ minWidth: 320 }}>
              <label>
                Account / View
                <select
                  value={accountFilter}
                  onChange={(e) => setAccountFilter(e.target.value)}
                >
                  <option value="">All accounts (General Journal)</option>
                  {(data.accounts || []).map((a: Row) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.type})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {accountFilter ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>DATE</th>
                    <th>PAYEE / DESCRIPTION</th>
                    <th>CATEGORY / TYPE</th>
                    <th>CHANGE</th>
                    <th>RUNNING BALANCE</th>
                    <th>STATUS</th>
                  </tr>
                </thead>
                <tbody>
                  {register.map((r) => (
                    <tr key={r.id}>
                      <td>{r.date}</td>
                      <td>
                        <b>{r.payee}</b>
                        {r.memo && <small>{r.memo}</small>}
                      </td>
                      <td>{r.categoryLabel}</td>
                      <td className={r.change >= 0 ? "positive" : ""}>
                        {r.change >= 0 ? "＋" : "−"}
                        {fmt(Math.abs(r.change))}
                      </td>
                      <td className={r.runningBalance < 0 ? "negative" : ""}>
                        {fmt(r.runningBalance)}
                      </td>
                      <td>
                        {r.reconciled ? (
                          <span className="balance-pill">Reconciled ✓</span>
                        ) : (
                          "Open"
                        )}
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
                    <th>DATE</th>
                    <th>ENTRY / DESCRIPTION</th>
                    <th>ACCOUNT</th>
                    <th>DEBIT</th>
                    <th>CREDIT</th>
                    <th>STATUS</th>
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
                              <b>{entry.description}</b>
                              <small>
                                {entry.kind} · {entry.reference}
                              </small>
                            </>
                          ) : (
                            ""
                          )}
                        </td>
                        <td>
                          {line.accountLabel}{" "}
                          <small>{line.accountType.toUpperCase()}</small>
                        </td>
                        <td>{line.debit ? fmt(line.debit) : ""}</td>
                        <td>{line.credit ? fmt(line.credit) : ""}</td>
                        <td>
                          {idx === 0 && entry.reconciled ? (
                            <span className="balance-pill">Reconciled ✓</span>
                          ) : (
                            ""
                          )}
                        </td>
                      </tr>
                    )),
                  )}
                </tbody>
              </table>
              {!journal.length && (
                <p className="empty">No journal entries in this date range.</p>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
