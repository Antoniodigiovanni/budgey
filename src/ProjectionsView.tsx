import React, { useEffect, useMemo, useState } from "react";
import {
  baselineFromLedger,
  evaluateGoal,
  projectSavings,
  type SavingsGoal,
} from "./projections";

type Row = Record<string, any>;

const toMinor = (v: string | number) => {
  const s = String(v || "0").trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(s))
    throw Error("Use at most two decimal places");
  const neg = s[0] === "-";
  const [a, b = ""] = s.replace("-", "").split(".");
  const n = Number(a) * 100 + Number(b.padEnd(2, "0"));
  if (!Number.isSafeInteger(n)) throw Error("Amount too large");
  return neg ? -n : n;
};

export default function Projections({
  data,
  today,
  api,
  online,
  fmt,
}: {
  data: Row;
  today: string;
  api: (path: string, body?: unknown) => Promise<any>;
  online: boolean;
  fmt: (n: number) => string;
}) {
  const baseline = useMemo(
    () => baselineFromLedger(data as any, today),
    [data, today],
  );

  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [scenarios, setScenarios] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  // Simulator controls
  const [months, setMonths] = useState(36);
  const [startingInput, setStartingInput] = useState(
    (baseline.netLiquid / 100).toFixed(2),
  );
  const [incomeInput, setIncomeInput] = useState(
    (baseline.avgMonthlyIncome / 100).toFixed(2),
  );
  const [expenseInput, setExpenseInput] = useState(
    (baseline.avgMonthlyExpenses / 100).toFixed(2),
  );
  const [returnPct, setReturnPct] = useState("4.0");
  const [inflationPct, setInflationPct] = useState("2.0");
  const [scenarioName, setScenarioName] = useState("");

  // Goal form
  const [goalFormOpen, setGoalFormOpen] = useState(false);
  const [editingGoal, setEditingGoal] = useState<SavingsGoal | null>(null);

  const loadProjections = async () => {
    setLoading(true);
    try {
      const r = await api("/projections");
      setGoals(r.goals || []);
      setScenarios(r.scenarios || []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProjections();
  }, []);

  const projection = useMemo(() => {
    const safeMinor = (s: string) => {
      try {
        return toMinor(s);
      } catch {
        return 0;
      }
    };
    const parseBps = (s: string, max: number) => {
      const n = Number(s);
      if (!Number.isFinite(n) || n < 0) return 0;
      return Math.min(max, Math.round(n * 100));
    };
    return projectSavings({
      startMonth: today.slice(0, 7),
      months,
      startingBalance: safeMinor(startingInput),
      monthlyIncome: Math.max(0, safeMinor(incomeInput)),
      monthlyExpenses: Math.max(0, safeMinor(expenseInput)),
      annualReturnBps: parseBps(returnPct, 10000),
      annualInflationBps: parseBps(inflationPct, 5000),
    });
  }, [
    today,
    months,
    startingInput,
    incomeInput,
    expenseInput,
    returnPct,
    inflationPct,
  ]);

  const resetToBaseline = () => {
    setStartingInput((baseline.netLiquid / 100).toFixed(2));
    setIncomeInput((baseline.avgMonthlyIncome / 100).toFixed(2));
    setExpenseInput((baseline.avgMonthlyExpenses / 100).toFixed(2));
  };

  const saveScenario = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!online) throw Error("Reconnect before saving");
      await api("/projections/scenarios", {
        name: scenarioName.trim(),
        months,
        monthly_income: Math.max(0, toMinor(incomeInput)),
        monthly_expenses: Math.max(0, toMinor(expenseInput)),
        annual_return_bps: Math.round(Number(returnPct || 0) * 100),
        annual_inflation_bps: Math.round(Number(inflationPct || 0) * 100),
        starting_savings: toMinor(startingInput),
      });
      setScenarioName("");
      setNotice("Scenario saved.");
      await loadProjections();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const downloadProjectionCsv = () => {
    const lines = [
      "month_index,month,nominal_cents,real_cents,contributions_cents,interest_cents",
      ...projection.points.map(
        (p) =>
          `${p.monthIndex},${p.month},${p.nominalBalance},${p.realBalance},${p.cumulativeContributions},${p.cumulativeInterest}`,
      ),
    ];
    const blob = new Blob([lines.join("\r\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `budgey-projection-${months}m.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const chart = useMemo(() => {
    const pts = projection.points;
    const W = 760,
      H = 220,
      padL = 80,
      padR = 16,
      padT = 16,
      padB = 28;
    const vals = pts.flatMap((p) => [
      p.nominalBalance,
      p.realBalance,
      p.cumulativeContributions + pts[0].nominalBalance,
    ]);
    const minV = Math.min(0, ...vals);
    const maxV = Math.max(100, ...vals);
    const span = maxV - minV || 1;
    const x = (idx: number) =>
      padL + (idx / Math.max(1, pts.length - 1)) * (W - padL - padR);
    const y = (val: number) =>
      H - padB - ((val - minV) / span) * (H - padT - padB);

    const nominalPath = pts
      .map(
        (p, i) =>
          `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.nominalBalance).toFixed(1)}`,
      )
      .join(" ");
    const realPath = pts
      .map(
        (p, i) =>
          `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.realBalance).toFixed(1)}`,
      )
      .join(" ");
    const contribPath = pts
      .map(
        (p, i) =>
          `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(
            pts[0].nominalBalance + p.cumulativeContributions,
          ).toFixed(1)}`,
      )
      .join(" ");
    const areaPath =
      nominalPath +
      ` L${x(pts.length - 1).toFixed(1)},${y(minV).toFixed(1)} L${x(0).toFixed(1)},${y(minV).toFixed(1)} Z`;

    const ticks = [0, 0.5, 1].map((t) => ({
      val: Math.round(minV + t * span),
      y: y(minV + t * span),
    }));

    return {
      W,
      H,
      padL,
      padR,
      nominalPath,
      realPath,
      contribPath,
      areaPath,
      ticks,
      x,
    };
  }, [projection]);

  const activeAccounts = (data.accounts || []).filter((a: Row) => !a.archived);
  const visibleGoals = goals.filter((g) => showArchived || !g.archived);

  return (
    <>
      {error && (
        <div className="alert err" role="alert">
          <span>{error}</span>
          <button className="btn-text" onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div className="alert ok" role="status">
          <span>{notice}</span>
          <button className="btn-text" onClick={() => setNotice("")}>
            Dismiss
          </button>
        </div>
      )}

      <section className="metrics">
        <article className="metric">
          <span className="metric-label">Net Liquid</span>
          <strong className="metric-val">{fmt(baseline.netLiquid)}</strong>
          <span className="metric-sub">
            Cash {fmt(baseline.liquidCash)} · Debt {fmt(baseline.creditDebt)}
          </span>
        </article>
        <article className="metric">
          <span className="metric-label">Monthly Surplus (Avg)</span>
          <strong
            className={`metric-val ${baseline.avgMonthlySavings < 0 ? "bad-text" : ""}`}
          >
            {fmt(baseline.avgMonthlySavings)}
          </strong>
          <span className="metric-sub">
            {baseline.savingsRatePct}% savings rate
          </span>
        </article>
        <article className="metric">
          <span className="metric-label">Runway</span>
          <strong className="metric-val">
            {baseline.runwayMonths === null
              ? "—"
              : `${baseline.runwayMonths} mo`}
          </strong>
          <span className="metric-sub">
            At {fmt(baseline.avgMonthlyExpenses)}/mo spend
          </span>
        </article>
      </section>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>
              Projected in {months} mo: {fmt(projection.endNominal)}
            </h2>
            <span className="cell-sub">
              Real value {fmt(projection.endReal)} · Growth{" "}
              {fmt(projection.totalInterest)}
            </span>
          </div>
          <div className="row-actions">
            <div className="seg">
              {[
                [12, "1Y"],
                [36, "3Y"],
                [60, "5Y"],
                [120, "10Y"],
              ].map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  className={months === Number(m) ? "active" : ""}
                  onClick={() => setMonths(Number(m))}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={resetToBaseline}
            >
              Reset
            </button>
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={downloadProjectionCsv}
            >
              CSV
            </button>
          </div>
        </div>

        <div className="card-body">
          <div className="form-grid-4" style={{ marginBottom: 18 }}>
            <label>
              Starting
              <input
                type="number"
                step="0.01"
                value={startingInput}
                onChange={(e) => setStartingInput(e.target.value)}
              />
            </label>
            <label>
              Monthly income
              <input
                type="number"
                step="0.01"
                min="0"
                value={incomeInput}
                onChange={(e) => setIncomeInput(e.target.value)}
              />
            </label>
            <label>
              Monthly spend
              <input
                type="number"
                step="0.01"
                min="0"
                value={expenseInput}
                onChange={(e) => setExpenseInput(e.target.value)}
              />
            </label>
            <label>
              Annual yield (%)
              <input
                type="number"
                step="0.1"
                min="0"
                max="100"
                value={returnPct}
                onChange={(e) => setReturnPct(e.target.value)}
              />
            </label>
          </div>

          <div className="chart-wrap">
            <svg
              viewBox={`0 0 ${chart.W} ${chart.H}`}
              role="img"
              aria-label="Savings projection chart"
            >
              {chart.ticks.map((t, i) => (
                <g key={i}>
                  <line
                    x1={chart.padL}
                    x2={chart.W - chart.padR}
                    y1={t.y}
                    y2={t.y}
                    stroke="var(--border)"
                    strokeDasharray="3,3"
                  />
                  <text
                    x={chart.padL - 8}
                    y={t.y + 4}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--muted)"
                  >
                    {fmt(t.val)}
                  </text>
                </g>
              ))}
              <path d={chart.areaPath} fill="var(--text)" opacity="0.06" />
              <path
                d={chart.contribPath}
                fill="none"
                stroke="var(--subtle)"
                strokeWidth="1.5"
                strokeDasharray="4,4"
              />
              <path
                d={chart.realPath}
                fill="none"
                stroke="var(--ok)"
                strokeWidth="1.8"
                strokeDasharray="5,3"
              />
              <path
                d={chart.nominalPath}
                fill="none"
                stroke="var(--text)"
                strokeWidth="2.2"
              />
              {[
                0,
                Math.floor(projection.points.length / 2),
                projection.points.length - 1,
              ].map((idx) => {
                const pt = projection.points[idx];
                if (!pt) return null;
                return (
                  <text
                    key={idx}
                    x={chart.x(idx)}
                    y={chart.H - 6}
                    textAnchor={
                      idx === 0
                        ? "start"
                        : idx === projection.points.length - 1
                          ? "end"
                          : "middle"
                    }
                    fontSize="10"
                    fill="var(--muted)"
                  >
                    {pt.month}
                  </text>
                );
              })}
            </svg>
            <div className="chart-legend">
              <span>
                <i style={{ background: "var(--text)" }} /> Nominal
              </span>
              <span>
                <i style={{ background: "var(--ok)" }} /> Inflation-adjusted
              </span>
              <span>
                <i style={{ background: "var(--subtle)" }} /> Contributions
              </span>
            </div>
          </div>

          <details
            className="collapse-box"
            style={{ marginTop: 16, marginBottom: 0 }}
          >
            <summary>Inflation, saved scenarios & schedule</summary>
            <div className="form-grid" style={{ marginBottom: 14 }}>
              <label>
                Annual inflation (%)
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="50"
                  value={inflationPct}
                  onChange={(e) => setInflationPct(e.target.value)}
                />
              </label>
              <label>
                Custom months (1–600)
                <input
                  type="number"
                  min="1"
                  max="600"
                  value={months}
                  onChange={(e) =>
                    setMonths(
                      Math.max(1, Math.min(600, Number(e.target.value) || 12)),
                    )
                  }
                />
              </label>
            </div>

            <form onSubmit={saveScenario} style={{ marginBottom: 14 }}>
              <div className="row-actions">
                <input
                  style={{ flex: 1 }}
                  placeholder="Scenario name…"
                  value={scenarioName}
                  onChange={(e) => setScenarioName(e.target.value)}
                  required
                />
                <button disabled={busy || !online}>Save scenario</button>
              </div>
            </form>

            {scenarios.length > 0 && (
              <div className="row-actions" style={{ marginBottom: 14 }}>
                {scenarios.map((s) => (
                  <span key={s.id} className="chip">
                    <button
                      type="button"
                      className="btn-text btn-sm"
                      onClick={() => {
                        setMonths(s.months);
                        setIncomeInput((s.monthly_income / 100).toFixed(2));
                        setExpenseInput((s.monthly_expenses / 100).toFixed(2));
                        setReturnPct((s.annual_return_bps / 100).toFixed(1));
                        setInflationPct(
                          (s.annual_inflation_bps / 100).toFixed(1),
                        );
                        if (s.starting_savings !== null) {
                          setStartingInput(
                            (s.starting_savings / 100).toFixed(2),
                          );
                        }
                      }}
                    >
                      {s.name}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${s.name}`}
                      className="btn-text btn-sm"
                      onClick={() => {
                        api(`/projections/scenarios/${s.id}/delete`, {})
                          .then(() => loadProjections())
                          .catch((e) => setError((e as Error).message));
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Month</th>
                    <th className="num">Nominal</th>
                    <th className="num">Real</th>
                    <th className="num">Contributions</th>
                    <th className="num">Growth</th>
                  </tr>
                </thead>
                <tbody>
                  {projection.points
                    .filter(
                      (p) =>
                        projection.points.length <= 25 ||
                        p.monthIndex === 0 ||
                        p.monthIndex % 6 === 0 ||
                        p.monthIndex === projection.points.length - 1,
                    )
                    .map((p) => (
                      <tr key={p.monthIndex}>
                        <td>{p.month}</td>
                        <td className="num">{fmt(p.nominalBalance)}</td>
                        <td className="num">{fmt(p.realBalance)}</td>
                        <td className="num">
                          {fmt(p.cumulativeContributions)}
                        </td>
                        <td className="num ok-text">
                          {fmt(p.cumulativeInterest)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Savings goals</h2>
          <div className="row-actions">
            {goals.some((g) => g.archived) && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => setShowArchived((s) => !s)}
              >
                {showArchived ? "Hide archived" : "Archived"}
              </button>
            )}
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                setEditingGoal(null);
                setGoalFormOpen((v) => !v);
              }}
            >
              + Goal
            </button>
          </div>
        </div>

        <div className="card-body">
          {goalFormOpen && (
            <form
              style={{
                marginBottom: 20,
                paddingBottom: 20,
                borderBottom: "1px solid var(--border)",
              }}
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError("");
                const f = new FormData(e.currentTarget);
                try {
                  if (!online) throw Error("Reconnect before saving");
                  const payload = {
                    name: String(f.get("name") || "").trim(),
                    target_amount: toMinor(
                      String(f.get("target_amount") || "0"),
                    ),
                    current_amount: toMinor(
                      String(f.get("current_amount") || "0"),
                    ),
                    monthly_contribution: toMinor(
                      String(f.get("monthly_contribution") || "0"),
                    ),
                    annual_yield_bps: Math.round(
                      Number(f.get("annual_yield") || 0) * 100,
                    ),
                    target_date: String(f.get("target_date") || "") || null,
                    account_id: String(f.get("account_id") || "") || null,
                    notes: String(f.get("notes") || ""),
                    ...(editingGoal
                      ? { archived: f.get("archived") === "on" }
                      : {}),
                  };
                  if (editingGoal) {
                    await api(
                      `/projections/goals/${editingGoal.id}/update`,
                      payload,
                    );
                    setNotice("Goal updated.");
                  } else {
                    await api("/projections/goals", payload);
                    setNotice("Goal created.");
                  }
                  setGoalFormOpen(false);
                  setEditingGoal(null);
                  await loadProjections();
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <div className="form-grid">
                <label>
                  Name
                  <input
                    name="name"
                    required
                    defaultValue={editingGoal?.name || ""}
                  />
                </label>
                <label>
                  Target amount
                  <input
                    name="target_amount"
                    type="number"
                    step="0.01"
                    required
                    defaultValue={
                      editingGoal
                        ? (editingGoal.target_amount / 100).toFixed(2)
                        : ""
                    }
                  />
                </label>
                <label>
                  Current saved
                  <input
                    name="current_amount"
                    type="number"
                    step="0.01"
                    required
                    defaultValue={
                      editingGoal
                        ? (editingGoal.current_amount / 100).toFixed(2)
                        : "0"
                    }
                  />
                </label>
                <label>
                  Monthly contribution
                  <input
                    name="monthly_contribution"
                    type="number"
                    step="0.01"
                    required
                    defaultValue={
                      editingGoal
                        ? (editingGoal.monthly_contribution / 100).toFixed(2)
                        : "0"
                    }
                  />
                </label>
                <label>
                  Yield (%)
                  <input
                    name="annual_yield"
                    type="number"
                    step="0.1"
                    min="0"
                    max="100"
                    defaultValue={
                      editingGoal
                        ? (editingGoal.annual_yield_bps / 100).toFixed(1)
                        : "3.0"
                    }
                  />
                </label>
                <label>
                  Target date
                  <input
                    name="target_date"
                    type="date"
                    defaultValue={editingGoal?.target_date || ""}
                  />
                </label>
                <label>
                  Linked account
                  <select
                    name="account_id"
                    defaultValue={editingGoal?.account_id || ""}
                  >
                    <option value="">Manual</option>
                    {activeAccounts.map((a: Row) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({fmt(a.balance)})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Notes
                  <input name="notes" defaultValue={editingGoal?.notes || ""} />
                </label>
              </div>
              {editingGoal && (
                <label className="checkbox">
                  <input
                    type="checkbox"
                    name="archived"
                    defaultChecked={editingGoal.archived}
                  />
                  Archive goal
                </label>
              )}
              <div className="row-actions">
                <button disabled={busy || !online}>
                  {editingGoal ? "Update" : "Create"}
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    setGoalFormOpen(false);
                    setEditingGoal(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <p className="hint">Loading…</p>
          ) : visibleGoals.length ? (
            <div className="card-grid-2">
              {visibleGoals.map((g) => {
                const linkedAcct = g.account_id
                  ? (data.accounts || []).find(
                      (a: Row) => a.id === g.account_id,
                    )
                  : null;
                const ev = evaluateGoal(
                  g,
                  today.slice(0, 7),
                  linkedAcct ? linkedAcct.balance : undefined,
                );
                return (
                  <article className="acc-card" key={g.id}>
                    <div className="acc-card-top">
                      <div>
                        <h3>{g.name}</h3>
                        <span className="cell-sub">
                          {linkedAcct ? linkedAcct.name : "Manual"} · +
                          {fmt(g.monthly_contribution)}/mo
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn-text btn-sm"
                        onClick={() => {
                          setEditingGoal(g);
                          setGoalFormOpen(true);
                        }}
                      >
                        Edit
                      </button>
                    </div>
                    <div
                      className="row-actions"
                      style={{ justifyContent: "space-between" }}
                    >
                      <strong>{fmt(ev.currentAmount)}</strong>
                      <span className="cell-sub">
                        of {fmt(g.target_amount)} ({ev.progressPct}%)
                      </span>
                    </div>
                    <div className="progress wide">
                      <i style={{ width: `${ev.progressPct}%` }} />
                    </div>
                    <div
                      className="row-actions"
                      style={{ justifyContent: "space-between" }}
                    >
                      <span className="cell-sub">
                        {ev.remaining === 0
                          ? "Reached"
                          : ev.projectedMonth
                            ? `Est. ${ev.projectedMonth}`
                            : "Add contribution"}
                      </span>
                      {g.target_date && ev.onTrack !== null && (
                        <span className={`pill ${ev.onTrack ? "ok" : "warn"}`}>
                          {ev.onTrack ? "On track" : "Behind"}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="empty">
              <h3>No goals yet</h3>
              <p>Create a savings target to track progress over time.</p>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
