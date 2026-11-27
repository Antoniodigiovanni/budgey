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
  const [showSchedule, setShowSchedule] = useState(false);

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
      setNotice("Projection scenario saved.");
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

  // Chart geometry
  const chart = useMemo(() => {
    const pts = projection.points;
    const W = 760,
      H = 260,
      padL = 82,
      padR = 20,
      padT = 20,
      padB = 34;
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

    const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
      val: Math.round(minV + t * span),
      y: y(minV + t * span),
    }));

    return {
      W,
      H,
      padL,
      padR,
      padB,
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
    <div className="projections">
      {error && (
        <div className="error" role="alert">
          {error}
          <button className="text-button" onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
          <button className="text-button" onClick={() => setNotice("")}>
            Dismiss
          </button>
        </div>
      )}

      <section className="stats">
        <article className="hero-stat">
          <small>NET LIQUID SAVINGS</small>
          <h2>{fmt(baseline.netLiquid)}</h2>
          <p>
            Cash & bank {fmt(baseline.liquidCash)} · Card debt{" "}
            {fmt(baseline.creditDebt)}
          </p>
        </article>
        <article>
          <small>AVG MONTHLY SAVINGS</small>
          <h2 className={baseline.avgMonthlySavings < 0 ? "negative" : ""}>
            {fmt(baseline.avgMonthlySavings)}
          </h2>
          <p>
            Based on {baseline.monthsAnalyzed || 0} active{" "}
            {baseline.monthsAnalyzed === 1 ? "month" : "months"}
          </p>
        </article>
        <article>
          <small>LEDGER SAVINGS RATE</small>
          <h2>{baseline.savingsRatePct}%</h2>
          <p>
            Avg income {fmt(baseline.avgMonthlyIncome)} · Avg spend{" "}
            {fmt(baseline.avgMonthlyExpenses)}
          </p>
        </article>
        <article>
          <small>EMERGENCY RUNWAY</small>
          <h2>
            {baseline.runwayMonths === null
              ? "—"
              : `${baseline.runwayMonths} mo`}
          </h2>
          <p>Liquid buffer at average spending</p>
        </article>
      </section>

      <section className="panel padded">
        <div className="panel-heading">
          <div>
            <small className="eyebrow">SAVINGS SIMULATOR</small>
            <h2>Compound savings & inflation projection</h2>
            <p>
              Explore how monthly surplus, yield, and inflation compound over
              time.
            </p>
          </div>
          <div className="inline-actions">
            <button
              type="button"
              className="secondary small-btn"
              onClick={resetToBaseline}
            >
              Use ledger averages
            </button>
            <button
              type="button"
              className="secondary small-btn"
              onClick={downloadProjectionCsv}
            >
              Export CSV ↗
            </button>
          </div>
        </div>

        <div className="preset-bar">
          <span>Horizon:</span>
          {[
            [12, "1 year"],
            [36, "3 years"],
            [60, "5 years"],
            [120, "10 years"],
            [240, "20 years"],
          ].map(([m, label]) => (
            <button
              key={m}
              type="button"
              className={`small-btn ${months === Number(m) ? "" : "secondary"}`}
              onClick={() => setMonths(Number(m))}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="form-grid projection-inputs">
          <label>
            Starting savings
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
            Monthly expenses
            <input
              type="number"
              step="0.01"
              min="0"
              value={expenseInput}
              onChange={(e) => setExpenseInput(e.target.value)}
            />
          </label>
          <label>
            Annual return (%)
            <input
              type="number"
              step="0.1"
              min="0"
              max="100"
              value={returnPct}
              onChange={(e) => setReturnPct(e.target.value)}
            />
          </label>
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
            Months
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

        <div className="projection-summary">
          <div>
            <small>MONTHLY SURPLUS</small>
            <strong
              className={projection.netMonthlySavings < 0 ? "negative" : ""}
            >
              {fmt(projection.netMonthlySavings)} ({projection.savingsRatePct}%)
            </strong>
          </div>
          <div>
            <small>PROJECTED NOMINAL ({months}M)</small>
            <strong>{fmt(projection.endNominal)}</strong>
          </div>
          <div>
            <small>INFLATION-ADJUSTED REAL</small>
            <strong>{fmt(projection.endReal)}</strong>
          </div>
          <div>
            <small>COMPOUND GROWTH</small>
            <strong className="positive">
              {fmt(projection.totalInterest)}
            </strong>
          </div>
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
                  stroke="#e4e8df"
                  strokeDasharray="3,3"
                />
                <text
                  x={chart.padL - 8}
                  y={t.y + 4}
                  textAnchor="end"
                  fontSize="10"
                  fill="#7a857e"
                >
                  {fmt(t.val)}
                </text>
              </g>
            ))}
            <path d={chart.areaPath} fill="#234f42" opacity="0.1" />
            <path
              d={chart.contribPath}
              fill="none"
              stroke="#98a092"
              strokeWidth="1.8"
              strokeDasharray="4,4"
            />
            <path
              d={chart.realPath}
              fill="none"
              stroke="#7c9d65"
              strokeWidth="2"
              strokeDasharray="6,3"
            />
            <path
              d={chart.nominalPath}
              fill="none"
              stroke="#234f42"
              strokeWidth="2.5"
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
                  y={chart.H - 10}
                  textAnchor={
                    idx === 0
                      ? "start"
                      : idx === projection.points.length - 1
                        ? "end"
                        : "middle"
                  }
                  fontSize="10"
                  fill="#7a857e"
                >
                  {pt.month}
                </text>
              );
            })}
          </svg>
          <div className="chart-legend">
            <span>
              <i style={{ background: "#234f42" }} /> Nominal balance
            </span>
            <span>
              <i style={{ background: "#7c9d65" }} /> Real (inflation-adjusted)
            </span>
            <span>
              <i style={{ background: "#98a092" }} /> Principal + contributions
            </span>
          </div>
        </div>

        <form onSubmit={saveScenario} className="scenario-save-row">
          <input
            placeholder="Scenario name (e.g. Aggressive 20% saving)"
            value={scenarioName}
            onChange={(e) => setScenarioName(e.target.value)}
            required
          />
          <button disabled={busy || !online}>Save scenario</button>
          <button
            type="button"
            className="secondary"
            onClick={() => setShowSchedule((s) => !s)}
          >
            {showSchedule ? "Hide schedule" : "Show schedule"}
          </button>
        </form>

        {scenarios.length > 0 && (
          <div className="scenario-chips">
            {scenarios.map((s) => (
              <div key={s.id} className="scenario-chip">
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setMonths(s.months);
                    setIncomeInput((s.monthly_income / 100).toFixed(2));
                    setExpenseInput((s.monthly_expenses / 100).toFixed(2));
                    setReturnPct((s.annual_return_bps / 100).toFixed(1));
                    setInflationPct((s.annual_inflation_bps / 100).toFixed(1));
                    if (s.starting_savings !== null) {
                      setStartingInput((s.starting_savings / 100).toFixed(2));
                    }
                    setNotice(`Loaded scenario "${s.name}".`);
                  }}
                >
                  {s.name} ({s.months}m)
                </button>
                <button
                  type="button"
                  aria-label={`Delete scenario ${s.name}`}
                  className="text-button"
                  onClick={() => {
                    api(`/projections/scenarios/${s.id}/delete`, {})
                      .then(() => loadProjections())
                      .catch((e) => setError((e as Error).message));
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        {showSchedule && (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>MONTH</th>
                  <th>NOMINAL BALANCE</th>
                  <th>REAL BALANCE</th>
                  <th>CONTRIBUTIONS</th>
                  <th>COMPOUND GROWTH</th>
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
                      <td>
                        {p.month} <small>Month {p.monthIndex}</small>
                      </td>
                      <td>{fmt(p.nominalBalance)}</td>
                      <td>{fmt(p.realBalance)}</td>
                      <td>{fmt(p.cumulativeContributions)}</td>
                      <td className="positive">{fmt(p.cumulativeInterest)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel padded">
        <div className="panel-heading">
          <div>
            <small className="eyebrow">SAVINGS GOALS</small>
            <h2>Target milestones</h2>
            <p>
              Track progress manually or link a goal directly to a savings
              account balance.
            </p>
          </div>
          <div className="inline-actions">
            <button
              type="button"
              className="secondary small-btn"
              onClick={() => setShowArchived((s) => !s)}
            >
              {showArchived ? "Hide archived" : "Show archived"}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingGoal(null);
                setGoalFormOpen((v) => !v);
              }}
            >
              ＋ New savings goal
            </button>
          </div>
        </div>

        {goalFormOpen && (
          <form
            className="goal-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              const f = new FormData(e.currentTarget);
              try {
                if (!online) throw Error("Reconnect before saving");
                const payload = {
                  name: String(f.get("name") || "").trim(),
                  target_amount: toMinor(String(f.get("target_amount") || "0")),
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
                  setNotice("Savings goal updated.");
                } else {
                  await api("/projections/goals", payload);
                  setNotice("Savings goal created.");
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
                Goal name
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
                Current amount saved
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
                Expected annual yield (%)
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
                Target date (optional)
                <input
                  name="target_date"
                  type="date"
                  defaultValue={editingGoal?.target_date || ""}
                />
              </label>
              <label>
                Link to account balance (optional)
                <select
                  name="account_id"
                  defaultValue={editingGoal?.account_id || ""}
                >
                  <option value="">Track manually</option>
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
                Archive this goal
              </label>
            )}
            <div className="inline-actions">
              <button disabled={busy || !online}>
                {editingGoal ? "Update goal" : "Create goal"}
              </button>
              <button
                type="button"
                className="secondary"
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
          <p>Loading goals…</p>
        ) : visibleGoals.length ? (
          <div className="goal-grid">
            {visibleGoals.map((g) => {
              const linkedAcct = g.account_id
                ? (data.accounts || []).find((a: Row) => a.id === g.account_id)
                : null;
              const ev = evaluateGoal(
                g,
                today.slice(0, 7),
                linkedAcct ? linkedAcct.balance : undefined,
              );
              return (
                <article className="goal-card" key={g.id}>
                  <div className="goal-head">
                    <div>
                      <small>
                        {g.archived ? "ARCHIVED · " : ""}
                        {linkedAcct
                          ? `Linked to ${linkedAcct.name}`
                          : "Manual balance"}
                      </small>
                      <h3>{g.name}</h3>
                    </div>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setEditingGoal(g);
                        setGoalFormOpen(true);
                      }}
                    >
                      Edit
                    </button>
                  </div>
                  <div className="goal-amounts">
                    <b>{fmt(ev.currentAmount)}</b>
                    <span>
                      of {fmt(g.target_amount)} ({ev.progressPct}%)
                    </span>
                  </div>
                  <div className="progress">
                    <i style={{ width: `${ev.progressPct}%` }} />
                  </div>
                  <div className="goal-meta">
                    <span>
                      +{fmt(g.monthly_contribution)}/mo ·{" "}
                      {(g.annual_yield_bps / 100).toFixed(1)}% APY
                    </span>
                    <span>
                      {ev.remaining === 0
                        ? "Goal reached ✓"
                        : ev.projectedMonth
                          ? `Est. completion: ${ev.projectedMonth}`
                          : "Add contribution to reach target"}
                    </span>
                    {g.target_date &&
                      ev.requiredMonthlyForTargetDate !== null && (
                        <span className={ev.onTrack ? "positive" : "warning"}>
                          Target {g.target_date} · Needs{" "}
                          {fmt(ev.requiredMonthlyForTargetDate)}/mo (
                          {ev.onTrack ? "On track ✓" : "Behind"})
                        </span>
                      )}
                    {g.notes && <small>{g.notes}</small>}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="empty">
            <h3>Give future savings a destination.</h3>
            <p>
              Add an emergency fund, down-payment, or travel goal to track
              projected completion dates.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
