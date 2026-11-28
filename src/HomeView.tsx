import React from "react";
import type { calculate } from "./budget";

type Row = Record<string, any>;

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const MONTHS_FULL = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  const ny = Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}`;
}

export default function HomeView({
  data,
  currentMonth,
  budget,
  activeAccounts,
  activeCategories,
  bankAndCashTotal,
  creditDebtTotal,
  netAccountsTotal,
  unpaidInMonth,
  activeTx,
  quickAmount,
  setQuickAmount,
  quickPayee,
  setQuickPayee,
  effectiveQuickCategory,
  setQuickCategory,
  effectiveQuickAccount,
  setQuickAccount,
  busy,
  online,
  fmt,
  onQuickAdd,
  onOpen,
  onNavigate,
  renderRecentTable,
}: {
  data: Row;
  currentMonth: string;
  budget: ReturnType<typeof calculate>;
  activeAccounts: Row[];
  activeCategories: Row[];
  bankAndCashTotal: number;
  creditDebtTotal: number;
  netAccountsTotal: number;
  unpaidInMonth: Row[];
  activeTx: Row[];
  quickAmount: string;
  setQuickAmount: (v: string) => void;
  quickPayee: string;
  setQuickPayee: (v: string) => void;
  effectiveQuickCategory: string;
  setQuickCategory: (v: string) => void;
  effectiveQuickAccount: string;
  setQuickAccount: (v: string) => void;
  busy: boolean;
  online: boolean;
  fmt: (n: number) => string;
  onQuickAdd: (e: React.FormEvent) => void;
  onOpen: (modal: string, row?: Row | null) => void;
  onNavigate: (
    tab: "Home" | "Budget" | "Activity" | "Accounts" | "Savings" | "Books",
  ) => void;
  renderRecentTable: (rows: Row[]) => React.ReactNode;
}) {
  const curMonthIdx = Number(currentMonth.slice(5, 7)) - 1;
  const monthTitle = `${MONTHS_FULL[curMonthIdx] || currentMonth} ${currentMonth.slice(0, 4)}`;
  const monthShort = MONTHS_SHORT[curMonthIdx] || currentMonth;

  // Current month income & spending
  let monthIncome = 0;
  let monthSpent = 0;
  const catSpendMap = new Map<string, number>();

  for (const t of activeTx) {
    const d = String(t.date || "");
    if (!d.startsWith(currentMonth)) continue;
    if (t.kind === "income") {
      monthIncome += Number(t.amount || 0);
    } else if (t.kind === "expense" || t.kind === "refund") {
      const sign = t.kind === "expense" ? 1 : -1;
      monthSpent += sign * Number(t.amount || 0);
      for (const s of t.splits || []) {
        const cid = String(s.category_id);
        catSpendMap.set(
          cid,
          (catSpendMap.get(cid) || 0) + sign * Number(s.amount || 0),
        );
      }
    }
  }
  const monthNet = monthIncome - monthSpent;

  const catNameById = new Map(
    (data.categories as Row[]).map((c) => [c.id, c.name]),
  );
  const allCatBars = [...catSpendMap.entries()]
    .filter(([, amount]) => amount > 0)
    .map(([id, amount]) => ({
      id,
      name: catNameById.get(id) || "Other",
      amount,
    }))
    .sort((a, b) => b.amount - a.amount);

  const spendBars =
    allCatBars.length > 6
      ? [
          ...allCatBars.slice(0, 5),
          {
            id: "_other",
            name: "Other",
            amount: allCatBars.slice(5).reduce((s, r) => s + r.amount, 0),
          },
        ]
      : allCatBars;

  const totalCatSpend = allCatBars.reduce((s, r) => s + r.amount, 0);
  const maxCatSpend = spendBars[0]?.amount || 1;

  // Last 6 months cashflow bars
  const sixMonths = Array.from({ length: 6 }, (_, i) => {
    const ym = shiftMonth(currentMonth, i - 5);
    let inc = 0;
    let exp = 0;
    for (const t of activeTx) {
      if (!String(t.date || "").startsWith(ym)) continue;
      if (t.kind === "income") inc += Number(t.amount || 0);
      else if (t.kind === "expense") exp += Number(t.amount || 0);
      else if (t.kind === "refund") exp -= Number(t.amount || 0);
    }
    return {
      ym,
      label: MONTHS_SHORT[Number(ym.slice(5, 7)) - 1] || ym,
      income: inc,
      expenses: Math.max(0, exp),
    };
  });

  const hasSixMonthActivity = sixMonths.some(
    (m) => m.income > 0 || m.expenses > 0,
  );
  const sixMonthNet = sixMonths.reduce((s, m) => s + m.income - m.expenses, 0);

  // SVG grouped bar chart geometry
  const W = 420;
  const H = 172;
  const padL = 56;
  const padR = 10;
  const padT = 12;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxFlow = Math.max(
    100,
    ...sixMonths.flatMap((m) => [m.income, m.expenses]),
  );
  const yPos = (v: number) => padT + plotH - (v / maxFlow) * plotH;
  const ticks = [0, maxFlow / 2, maxFlow];

  return (
    <>
      <div className="topbar">
        <div className="topbar-left">
          <h1>Home</h1>
          <span className="hint">{monthTitle}</span>
        </div>
        <button
          disabled={busy || !online}
          onClick={() => onOpen("transaction")}
        >
          + Add transaction
        </button>
      </div>

      {activeAccounts.length > 0 && activeCategories.length > 0 ? (
        <section className="card">
          <form className="quick-add" onSubmit={onQuickAdd}>
            <input
              aria-label="Quick expense amount"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="0.00"
              value={quickAmount}
              onChange={(e) => setQuickAmount(e.target.value)}
              required
            />
            <input
              aria-label="Quick expense payee"
              type="text"
              placeholder="Quick expense (e.g. Coffee, Groceries)…"
              value={quickPayee}
              onChange={(e) => setQuickPayee(e.target.value)}
              required
            />
            <select
              aria-label="Quick expense envelope"
              value={effectiveQuickCategory}
              onChange={(e) => setQuickCategory(e.target.value)}
            >
              {activeCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Quick expense account"
              value={effectiveQuickAccount}
              onChange={(e) => setQuickAccount(e.target.value)}
            >
              {activeAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <button disabled={busy || !online}>Add</button>
          </form>
        </section>
      ) : (
        <section className="card">
          <div
            className="card-body row-actions"
            style={{ justifyContent: "space-between" }}
          >
            <div>
              <strong>Get started</strong>
              <p className="hint">
                Add at least one account and one envelope to enable quick
                expenses.
              </p>
            </div>
            <div className="row-actions">
              {!activeAccounts.length && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => onOpen("account")}
                >
                  Add account
                </button>
              )}
              {!activeCategories.length && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => onOpen("category")}
                >
                  Create an envelope
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      <section className="metrics">
        <article className="metric">
          <span className="metric-label">Cash & Bank</span>
          <strong className="metric-val">{fmt(bankAndCashTotal)}</strong>
          <span className="metric-sub">
            {creditDebtTotal > 0
              ? `Net ${fmt(netAccountsTotal)}`
              : `${activeAccounts.length} account(s)`}
          </span>
        </article>
        <article className="metric">
          <span className="metric-label">Cashflow ({monthShort})</span>
          <strong
            className={`metric-val ${monthNet > 0 ? "ok-text" : monthNet < 0 ? "bad-text" : ""}`}
          >
            {monthNet > 0 ? "+" : ""}
            {fmt(monthNet)}
          </strong>
          <span className="metric-sub">
            In {fmt(monthIncome)} · Out {fmt(monthSpent)}
          </span>
        </article>
        <article className="metric">
          <div className="metric-head">
            <span className="metric-label">Available</span>
            <button
              type="button"
              className="btn-text btn-sm"
              onClick={() => onNavigate("Budget")}
            >
              Budget →
            </button>
          </div>
          <strong
            className={`metric-val ${budget.available < 0 ? "bad-text" : ""}`}
          >
            {fmt(budget.available)}
          </strong>
          <span className="metric-sub">
            Unassigned {fmt(budget.unassigned)}
          </span>
        </article>
      </section>

      {unpaidInMonth.length > 0 && (
        <div className="alert warn">
          <span>
            {unpaidInMonth.length} installment(s) due in {currentMonth} (
            {fmt(unpaidInMonth.reduce((s, p) => s + Number(p.amount), 0))})
          </span>
          <button
            className="btn-text btn-sm"
            onClick={() => onNavigate("Accounts")}
          >
            Review →
          </button>
        </div>
      )}

      <div className="card-grid-2" style={{ marginBottom: 20 }}>
        <section className="card" style={{ marginBottom: 0 }}>
          <div className="card-head">
            <h2>Spending by envelope</h2>
            <span className="hint">
              {monthShort} · {fmt(totalCatSpend)}
            </span>
          </div>
          <div className="card-body">
            {spendBars.length > 0 ? (
              <div className="bar-list">
                {spendBars.map((row) => {
                  const pct =
                    totalCatSpend > 0
                      ? Math.round((row.amount / totalCatSpend) * 100)
                      : 0;
                  const widthPct = Math.max(
                    3,
                    Math.round((row.amount / maxCatSpend) * 100),
                  );
                  return (
                    <div className="bar-row" key={row.id}>
                      <div className="bar-head">
                        <span>{row.name}</span>
                        <span className="hint">
                          <strong style={{ color: "var(--text)" }}>
                            {fmt(row.amount)}
                          </strong>{" "}
                          ({pct}%)
                        </span>
                      </div>
                      <div className="bar-track">
                        <div
                          className="bar-fill"
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="hint">No spending recorded in {monthShort} yet.</p>
            )}
          </div>
        </section>

        <section className="card" style={{ marginBottom: 0 }}>
          <div className="card-head">
            <h2>Income vs Expenses</h2>
            <span className="hint">
              6 mo net{" "}
              <strong
                className={
                  sixMonthNet > 0
                    ? "ok-text"
                    : sixMonthNet < 0
                      ? "bad-text"
                      : ""
                }
              >
                {sixMonthNet > 0 ? "+" : ""}
                {fmt(sixMonthNet)}
              </strong>
            </span>
          </div>
          <div className="card-body">
            {hasSixMonthActivity ? (
              <div className="chart-wrap">
                <svg
                  viewBox={`0 0 ${W} ${H}`}
                  role="img"
                  aria-label="Income vs expenses over the last 6 months"
                >
                  {ticks.map((t, i) => {
                    const y = yPos(t);
                    return (
                      <g key={i}>
                        <line
                          x1={padL}
                          x2={W - padR}
                          y1={y}
                          y2={y}
                          stroke="var(--border)"
                          strokeDasharray="3,3"
                        />
                        <text
                          x={padL - 8}
                          y={y + 4}
                          textAnchor="end"
                          fontSize="10"
                          fill="var(--muted)"
                        >
                          {fmt(Math.round(t))}
                        </text>
                      </g>
                    );
                  })}
                  {sixMonths.map((m, i) => {
                    const slotW = plotW / sixMonths.length;
                    const groupCenter = padL + slotW * (i + 0.5);
                    const barW = Math.min(18, slotW * 0.28);
                    const incH = (m.income / maxFlow) * plotH;
                    const expH = (m.expenses / maxFlow) * plotH;
                    return (
                      <g key={m.ym}>
                        {m.income > 0 && (
                          <rect
                            x={groupCenter - barW - 2}
                            y={padT + plotH - incH}
                            width={barW}
                            height={Math.max(2, incH)}
                            rx={3}
                            fill="var(--ok)"
                          />
                        )}
                        {m.expenses > 0 && (
                          <rect
                            x={groupCenter + 2}
                            y={padT + plotH - expH}
                            width={barW}
                            height={Math.max(2, expH)}
                            rx={3}
                            fill="var(--text)"
                          />
                        )}
                        <text
                          x={groupCenter}
                          y={H - 6}
                          textAnchor="middle"
                          fontSize="10"
                          fill="var(--muted)"
                        >
                          {m.label}
                        </text>
                      </g>
                    );
                  })}
                </svg>
                <div className="chart-legend">
                  <span>
                    <i style={{ background: "var(--ok)" }} /> Income
                  </span>
                  <span>
                    <i style={{ background: "var(--text)" }} /> Expenses
                  </span>
                </div>
              </div>
            ) : (
              <p className="hint">
                Add income or expenses to see your 6-month trend.
              </p>
            )}
          </div>
        </section>
      </div>

      {activeTx.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2>Recent activity</h2>
            <button
              className="btn-text btn-sm"
              onClick={() => onNavigate("Activity")}
            >
              All activity →
            </button>
          </div>
          {renderRecentTable(activeTx.slice(0, 5))}
        </section>
      )}
    </>
  );
}
