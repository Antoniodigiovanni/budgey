import { formatWealthMoney } from "./wealth";
import React, { useEffect, useId, useRef, useState } from "react";
import type { WealthData, balanceSheet } from "./wealth";

type Snapshot = ReturnType<typeof balanceSheet>;
type State = {
  data: WealthData;
  snapshot: Snapshot;
  history: Snapshot[];
  transfers?: {
    id: string;
    portfolio_name: string;
    account_name: string;
    direction: string;
    date: string;
    amount: number;
  }[];
};
type Api = (path: string, body?: unknown) => Promise<any>;
type SimpleRow = {
  id: string;
  name: string;
  type?: string;
  archived?: boolean;
};

function cents(value: FormDataEntryValue | null) {
  const s = String(value ?? "");
  if (!/^\d+(\.\d{1,2})?$/.test(s))
    throw Error(
      "Amount requires a nonnegative number with at most two decimals",
    );
  const [a, b = ""] = s.split(".");
  const n = BigInt(a) * 100n + BigInt(b.padEnd(2, "0"));
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("Amount too large");
  return Number(n);
}

function detectBrokerCsv(raw: string) {
  const clean = raw.replace(/^\uFEFF/, "").trimStart();
  const first = clean.split(/\r?\n/)[0] || "";
  const counts = [",", ";", "\t"].map((d) => ({ d, n: first.split(d).length }));
  const delimiter = (counts.sort((a, b) => b.n - a.n)[0]?.d || ",") as
    "," | ";" | "\t";
  const headers = first
    .split(delimiter)
    .map((h) => h.replace(/^"|"$/g, "").trim())
    .filter(Boolean);
  return { delimiter, headers };
}

function guessCol(headers: string[], patterns: RegExp[]) {
  for (const p of patterns) {
    const m = headers.find((h) => p.test(h));
    if (m) return m;
  }
  return "";
}

export default function Wealth({
  tab,
  today,
  currency,
  api,
  online,
  accounts = [],
  categories = [],
  onBudgetChange,
}: {
  tab: string;
  today: string;
  currency: string;
  api: Api;
  online: boolean;
  accounts?: SimpleRow[];
  categories?: SimpleRow[];
  onBudgetChange?: () => Promise<void>;
}) {
  const [date, setDate] = useState(today),
    [state, setState] = useState<State | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [activeForm, setActiveForm] = useState<string>(""),
    [eventKind, setEventKind] = useState("buy"),
    [transferDir, setTransferDir] = useState<"to_portfolio" | "from_portfolio">(
      "to_portfolio",
    );

  // Broker CSV import state
  const [impPortfolioId, setImpPortfolioId] = useState(""),
    [impCsv, setImpCsv] = useState(""),
    [impHeaders, setImpHeaders] = useState<string[]>([]),
    [impDelimiter, setImpDelimiter] = useState<"," | ";" | "\t">(","),
    [impDateFormat, setImpDateFormat] = useState("YYYY-MM-DD"),
    [impDecimal, setImpDecimal] = useState<"." | ",">("."),
    [impThousands, setImpThousands] = useState<"," | "." | " " | "">(","),
    [impDateCol, setImpDateCol] = useState(""),
    [impKindCol, setImpKindCol] = useState(""),
    [impAmountCol, setImpAmountCol] = useState(""),
    [impSecurityCol, setImpSecurityCol] = useState(""),
    [impUnitsCol, setImpUnitsCol] = useState(""),
    [impFeesCol, setImpFeesCol] = useState(""),
    [impPriceCol, setImpPriceCol] = useState(""),
    [impRecordPrices, setImpRecordPrices] = useState(true),
    [impPreview, setImpPreview] = useState<any[] | null>(null),
    [impSelected, setImpSelected] = useState<Record<number, boolean>>({});

  const instanceId = useId();
  const fieldId = (form: string, name: string) =>
    `${instanceId}-${form}-${name}`;
  const guard = useRef(false);
  const request = useRef(0);

  async function refresh() {
    const version = ++request.current;
    setError("");
    setLoading(true);
    try {
      const s = await api("/wealth?date=" + date);
      if (version === request.current) setState(s);
    } catch (e) {
      if (version === request.current) setError((e as Error).message);
    } finally {
      if (version === request.current) setLoading(false);
    }
  }

  useEffect(() => {
    setError("");
    setActiveForm("");
    void refresh();
    return () => {
      request.current++;
    };
  }, [date, tab]);

  const fmt = (n: number | null) =>
    n === null ? "Missing" : formatWealthMoney(n, currency);

  const activeAccounts = accounts.filter((a) => !a.archived);
  const activeCategories = categories.filter((c) => !c.archived);

  const input = (
    scope: string,
    label: string,
    name: string,
    type = "text",
    value?: string,
  ) => (
    <label htmlFor={fieldId(scope, name)}>
      {label}
      <input
        id={fieldId(scope, name)}
        name={name}
        type={type}
        defaultValue={value}
        required
        step={type === "number" ? "0.01" : undefined}
      />
    </label>
  );

  const select = (
    scope: string,
    label: string,
    name: string,
    rows: { id: string; name: string }[],
  ) => (
    <label htmlFor={fieldId(scope, name)}>
      {label}
      <select required name={name} id={fieldId(scope, name)}>
        <option value="">Choose…</option>
        {rows.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
    </label>
  );

  function renderInlineForm(
    key: string,
    title: string,
    path: string,
    fields: React.ReactNode,
    body: (f: FormData) => unknown,
    onDone?: () => Promise<void>,
  ) {
    if (activeForm !== key) return null;
    return (
      <div className="card">
        <div className="card-head">
          <h2>{title}</h2>
          <button
            type="button"
            className="btn-text btn-sm"
            onClick={() => setActiveForm("")}
          >
            Cancel
          </button>
        </div>
        <div className="card-body">
          <form
            aria-label={title}
            onSubmit={async (e) => {
              e.preventDefault();
              if (guard.current) return;
              guard.current = true;
              setBusy(true);
              setError("");
              setNotice("");
              const form = e.currentTarget;
              try {
                if (!online) throw Error("Reconnect before saving");
                await api("/wealth/" + path, body(new FormData(form)));
                form.reset();
                setActiveForm("");
                setNotice(title + " saved.");
                await refresh();
                if (onDone) await onDone();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                guard.current = false;
                setBusy(false);
              }
            }}
          >
            {fields}
            <div>
              <button disabled={busy || !online}>Save</button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const colPicker = (
    label: string,
    val: string,
    onChange: (v: string) => void,
    required = false,
  ) => (
    <label>
      {label}
      {impHeaders.length > 0 ? (
        <select
          value={val}
          onChange={(e) => onChange(e.target.value)}
          required={required}
        >
          <option value="">{required ? "Select…" : "None"}</option>
          {impHeaders.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
      ) : (
        <input
          value={val}
          onChange={(e) => onChange(e.target.value)}
          required={required}
          placeholder="Column name"
        />
      )}
    </label>
  );

  const d = state?.data;

  return (
    <section aria-label={tab}>
      {error && (
        <div className="alert err" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn-text"
            onClick={() => void refresh()}
          >
            Retry
          </button>
        </div>
      )}
      {notice && (
        <div className="alert ok" role="status">
          <span>{notice}</span>
          <button
            type="button"
            className="btn-text"
            onClick={() => setNotice("")}
          >
            Dismiss
          </button>
        </div>
      )}

      {loading && <p className="hint">Loading…</p>}

      {state && !loading && (
        <>
          {tab === "Balance sheet" ? (
            <>
              <section className="metrics">
                <article className="metric">
                  <span className="metric-label">Assets</span>
                  <strong className="metric-val">
                    {fmt(state.snapshot.assets)}
                  </strong>
                </article>
                <article className="metric">
                  <span className="metric-label">Liabilities</span>
                  <strong className="metric-val">
                    {fmt(state.snapshot.liabilities)}
                  </strong>
                </article>
                <article className="metric">
                  <span className="metric-label">Net Worth</span>
                  <strong className="metric-val">
                    {fmt(state.snapshot.knownNetWorth)}
                  </strong>
                  {!state.snapshot.complete && (
                    <span className="metric-sub warn-text">
                      Some valuations missing
                    </span>
                  )}
                </article>
              </section>

              <div
                className="row-actions"
                style={{ justifyContent: "space-between", marginBottom: 16 }}
              >
                <input
                  aria-label="As of date"
                  type="date"
                  style={{ width: "auto", padding: "6px 10px" }}
                  value={date}
                  min="1900-01-01"
                  max="2200-12-31"
                  onChange={(e) => {
                    if (e.target.value) setDate(e.target.value);
                  }}
                />
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() =>
                      setActiveForm(activeForm === "asset" ? "" : "asset")
                    }
                  >
                    + Asset / Debt
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() =>
                      setActiveForm(
                        activeForm === "valuation" ? "" : "valuation",
                      )
                    }
                  >
                    + Valuation
                  </button>
                </div>
              </div>

              {renderInlineForm(
                "asset",
                "Add asset or debt",
                "assets",
                <div className="form-grid">
                  {input("assets", "Name", "name")}
                  <label htmlFor={fieldId("assets", "kind")}>
                    Type
                    <select name="kind" id={fieldId("assets", "kind")}>
                      {[
                        "property",
                        "vehicle",
                        "other_asset",
                        "loan",
                        "mortgage",
                        "other_liability",
                      ].map((k) => (
                        <option key={k} value={k}>
                          {k.replaceAll("_", " ")}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>,
                (f) => ({ name: f.get("name"), kind: f.get("kind") }),
              )}

              {renderInlineForm(
                "valuation",
                "Record valuation",
                "valuations",
                <div className="form-grid-3">
                  {select("valuations", "Asset or debt", "asset_id", d!.assets)}
                  {input("valuations", "Date", "date", "date", date)}
                  {input("valuations", "Value", "amount", "number")}
                </div>,
                (f) => ({
                  asset_id: f.get("asset_id"),
                  date: f.get("date"),
                  amount: cents(f.get("amount")),
                }),
              )}

              <div className="card">
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Account / Asset</th>
                        <th>Type</th>
                        <th>Valuation Date</th>
                        <th className="num">Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.snapshot.rows.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <span className="cell-main">{r.name}</span>
                          </td>
                          <td>{r.source.replaceAll("_", " ")}</td>
                          <td>
                            {r.valuation_date
                              ? r.valuation_date < date
                                ? `${r.valuation_date} (carried)`
                                : r.valuation_date
                              : r.source.startsWith("Brokerage")
                                ? "By holding"
                                : "Missing"}
                          </td>
                          <td
                            className={`num ${(r.value ?? 0) < 0 ? "bad-text" : ""}`}
                          >
                            {fmt(r.value)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!state.snapshot.rows.length && (
                    <div className="empty">
                      <p>No assets or accounts yet.</p>
                    </div>
                  )}
                </div>
              </div>

              {(d!.valuations.length > 0 || state.history.length > 0) && (
                <details className="collapse-box">
                  <summary>Valuation log & monthly net worth history</summary>
                  {state.history.length > 0 && (
                    <div className="table-scroll" style={{ marginBottom: 16 }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th className="num">Net Worth</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {state.history.map((h) => (
                            <tr key={h.date}>
                              <td>{h.date}</td>
                              <td className="num">{fmt(h.knownNetWorth)}</td>
                              <td>
                                <span
                                  className={`pill ${h.complete ? "ok" : "warn"}`}
                                >
                                  {h.complete ? "Complete" : "Partial"}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {d!.valuations.length > 0 && (
                    <div className="table-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Record</th>
                            <th>Date</th>
                            <th className="num">Value</th>
                          </tr>
                        </thead>
                        <tbody>
                          {d!.valuations.map((v) => (
                            <tr key={v.id}>
                              <td>
                                {
                                  d!.assets.find((a) => a.id === v.asset_id)
                                    ?.name
                                }
                              </td>
                              <td>{v.date}</td>
                              <td className="num">{fmt(v.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </details>
              )}
            </>
          ) : (
            <>
              <div
                className="row-actions"
                style={{ justifyContent: "space-between", marginBottom: 16 }}
              >
                <input
                  aria-label="As of date"
                  type="date"
                  style={{ width: "auto", padding: "6px 10px" }}
                  value={date}
                  min="1900-01-01"
                  max="2200-12-31"
                  onChange={(e) => {
                    if (e.target.value) setDate(e.target.value);
                  }}
                />
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() =>
                      setActiveForm(
                        activeForm === "portfolio" ? "" : "portfolio",
                      )
                    }
                  >
                    + Portfolio
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() =>
                      setActiveForm(
                        activeForm === "instrument" ? "" : "instrument",
                      )
                    }
                  >
                    + Security
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() =>
                      setActiveForm(activeForm === "price" ? "" : "price")
                    }
                  >
                    + Price
                  </button>
                  {d!.portfolios.length > 0 && activeAccounts.length > 0 && (
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() =>
                        setActiveForm(
                          activeForm === "transfer" ? "" : "transfer",
                        )
                      }
                    >
                      + Transfer
                    </button>
                  )}
                  {d!.portfolios.length > 0 && (
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() => {
                        if (!impPortfolioId && d!.portfolios[0]) {
                          setImpPortfolioId(d!.portfolios[0].id);
                        }
                        setActiveForm(activeForm === "import" ? "" : "import");
                      }}
                    >
                      Import CSV
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() =>
                      setActiveForm(activeForm === "event" ? "" : "event")
                    }
                  >
                    + Trade / Cash
                  </button>
                </div>
              </div>

              {renderInlineForm(
                "portfolio",
                "Create portfolio",
                "portfolios",
                <div className="form-grid-3">
                  {input("portfolios", "Name", "name")}
                  {input(
                    "portfolios",
                    "Opening date",
                    "opening_date",
                    "date",
                    date,
                  )}
                  {input(
                    "portfolios",
                    "Opening cash",
                    "opening_cash",
                    "number",
                    "0",
                  )}
                </div>,
                (f) => ({
                  name: f.get("name"),
                  opening_date: f.get("opening_date"),
                  opening_cash: cents(f.get("opening_cash")),
                }),
              )}

              {renderInlineForm(
                "instrument",
                "Create security",
                "instruments",
                input("instruments", "Security name", "name"),
                (f) => ({ name: f.get("name") }),
              )}

              {renderInlineForm(
                "price",
                "Record price",
                "prices",
                <div className="form-grid-3">
                  {select(
                    "prices",
                    "Security",
                    "instrument_id",
                    d!.instruments,
                  )}
                  {input("prices", "Date", "date", "date", date)}
                  {input("prices", "Price per unit", "amount", "number")}
                </div>,
                (f) => ({
                  instrument_id: f.get("instrument_id"),
                  date: f.get("date"),
                  amount: cents(f.get("amount")),
                }),
              )}

              {renderInlineForm(
                "transfer",
                "Linked bank-to-brokerage transfer",
                "transfers",
                <div className="form-grid-3">
                  <label>
                    Direction
                    <select
                      value={transferDir}
                      onChange={(e) =>
                        setTransferDir(
                          e.target.value as "to_portfolio" | "from_portfolio",
                        )
                      }
                    >
                      <option value="to_portfolio">Bank → Portfolio</option>
                      <option value="from_portfolio">Portfolio → Bank</option>
                    </select>
                  </label>
                  {select(
                    "transfer",
                    "Portfolio",
                    "portfolio_id",
                    d!.portfolios,
                  )}
                  {select(
                    "transfer",
                    "Bank / cash account",
                    "account_id",
                    activeAccounts,
                  )}
                  {transferDir === "to_portfolio" &&
                    select(
                      "transfer",
                      "Budget envelope",
                      "category_id",
                      activeCategories,
                    )}
                  {input("transfer", "Date", "date", "date", date)}
                  {input("transfer", "Amount", "amount", "number")}
                  <label>
                    Memo (optional)
                    <input name="memo" placeholder="Monthly ETF funding" />
                  </label>
                </div>,
                (f) => ({
                  direction: transferDir,
                  portfolio_id: f.get("portfolio_id"),
                  account_id: f.get("account_id"),
                  ...(transferDir === "to_portfolio"
                    ? { category_id: f.get("category_id") }
                    : {}),
                  date: f.get("date"),
                  amount: cents(f.get("amount")),
                  memo: String(f.get("memo") || ""),
                }),
                onBudgetChange,
              )}

              {activeForm === "import" && (
                <div className="card">
                  <div className="card-head">
                    <h2>Import broker CSV</h2>
                    <button
                      type="button"
                      className="btn-text btn-sm"
                      onClick={() => {
                        setActiveForm("");
                        setImpPreview(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="card-body">
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setBusy(true);
                        setError("");
                        try {
                          const res = await api("/wealth/import/preview", {
                            portfolio_id: impPortfolioId,
                            csv: impCsv,
                            config: {
                              date: impDateCol,
                              kind: impKindCol,
                              amount: impAmountCol,
                              security: impSecurityCol,
                              units: impUnitsCol,
                              fees: impFeesCol,
                              price: impPriceCol,
                              dateFormat: impDateFormat,
                              delimiter: impDelimiter,
                              decimal: impDecimal,
                              thousands: impThousands,
                            },
                          });
                          setImpPreview(res.rows);
                          const sel: Record<number, boolean> = {};
                          for (const r of res.rows) {
                            sel[r.row_number] =
                              !r.error && !r.probable_duplicate;
                          }
                          setImpSelected(sel);
                        } catch (err) {
                          setError((err as Error).message);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <div className="form-grid">
                        <label>
                          Portfolio
                          <select
                            value={impPortfolioId}
                            onChange={(e) => setImpPortfolioId(e.target.value)}
                            required
                          >
                            <option value="">Choose…</option>
                            {d!.portfolios.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Broker CSV file
                          <input
                            type="file"
                            accept=".csv,.tsv,text/csv"
                            required={!impCsv}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              file.text().then((txt) => {
                                setImpCsv(txt);
                                setImpPreview(null);
                                const det = detectBrokerCsv(txt);
                                setImpDelimiter(det.delimiter);
                                setImpHeaders(det.headers);
                                setImpDateCol(
                                  guessCol(det.headers, [/date/i, /time/i]) ||
                                    det.headers[0] ||
                                    "",
                                );
                                setImpKindCol(
                                  guessCol(det.headers, [
                                    /type/i,
                                    /kind/i,
                                    /action/i,
                                    /activity/i,
                                  ]) ||
                                    det.headers[1] ||
                                    "",
                                );
                                setImpSecurityCol(
                                  guessCol(det.headers, [
                                    /symbol/i,
                                    /ticker/i,
                                    /security/i,
                                    /instrument/i,
                                    /asset/i,
                                  ]),
                                );
                                setImpUnitsCol(
                                  guessCol(det.headers, [
                                    /unit/i,
                                    /qty/i,
                                    /quantity/i,
                                    /share/i,
                                  ]),
                                );
                                setImpAmountCol(
                                  guessCol(det.headers, [
                                    /amount/i,
                                    /total/i,
                                    /value/i,
                                  ]),
                                );
                                setImpFeesCol(
                                  guessCol(det.headers, [/fee/i, /comm/i]),
                                );
                                setImpPriceCol(
                                  guessCol(det.headers, [/price/i]),
                                );
                              });
                            }}
                          />
                        </label>
                      </div>

                      {impHeaders.length > 0 && (
                        <>
                          <div className="form-grid-3">
                            {colPicker(
                              "Date column",
                              impDateCol,
                              setImpDateCol,
                              true,
                            )}
                            {colPicker(
                              "Activity column",
                              impKindCol,
                              setImpKindCol,
                              true,
                            )}
                            {colPicker(
                              "Amount column",
                              impAmountCol,
                              setImpAmountCol,
                              true,
                            )}
                            {colPicker(
                              "Security column",
                              impSecurityCol,
                              setImpSecurityCol,
                            )}
                            {colPicker(
                              "Units column",
                              impUnitsCol,
                              setImpUnitsCol,
                            )}
                            {colPicker(
                              "Fees column",
                              impFeesCol,
                              setImpFeesCol,
                            )}
                            {colPicker(
                              "Price column (optional)",
                              impPriceCol,
                              setImpPriceCol,
                            )}
                          </div>
                          <details className="collapse-box">
                            <summary>CSV format options</summary>
                            <div className="form-grid-4">
                              <label>
                                Date format
                                <select
                                  value={impDateFormat}
                                  onChange={(e) =>
                                    setImpDateFormat(e.target.value)
                                  }
                                >
                                  <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                                  <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                                  <option value="MM/DD/YYYY">MM/DD/YYYY</option>
                                  <option value="DD.MM.YYYY">DD.MM.YYYY</option>
                                  <option value="ISO">ISO</option>
                                </select>
                              </label>
                              <label>
                                Delimiter
                                <select
                                  value={impDelimiter}
                                  onChange={(e) =>
                                    setImpDelimiter(
                                      e.target.value as "," | ";" | "\t",
                                    )
                                  }
                                >
                                  <option value=",">Comma</option>
                                  <option value=";">Semicolon</option>
                                  <option value={"\t"}>Tab</option>
                                </select>
                              </label>
                              <label>
                                Decimal
                                <select
                                  value={impDecimal}
                                  onChange={(e) =>
                                    setImpDecimal(e.target.value as "." | ",")
                                  }
                                >
                                  <option value=".">Dot (.)</option>
                                  <option value=",">Comma (,)</option>
                                </select>
                              </label>
                              <label>
                                Thousands
                                <select
                                  value={impThousands}
                                  onChange={(e) =>
                                    setImpThousands(
                                      e.target.value as "," | "." | " " | "",
                                    )
                                  }
                                >
                                  <option value=",">Comma (,)</option>
                                  <option value=".">Dot (.)</option>
                                  <option value=" ">Space</option>
                                  <option value="">None</option>
                                </select>
                              </label>
                            </div>
                          </details>
                        </>
                      )}

                      <div>
                        <button disabled={busy || !online || !impCsv}>
                          Preview broker rows
                        </button>
                      </div>
                    </form>

                    {impPreview && (
                      <div style={{ marginTop: 18 }}>
                        <div className="table-scroll">
                          <table>
                            <thead>
                              <tr>
                                <th>Include</th>
                                <th>Date</th>
                                <th>Activity</th>
                                <th>Security</th>
                                <th className="num">Units</th>
                                <th className="num">Amount</th>
                                <th className="num">Fees</th>
                                <th>Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {impPreview.map((r) => (
                                <tr key={r.row_number}>
                                  <td>
                                    <input
                                      type="checkbox"
                                      style={{ width: "auto" }}
                                      disabled={Boolean(r.error)}
                                      checked={Boolean(
                                        impSelected[r.row_number],
                                      )}
                                      onChange={(e) =>
                                        setImpSelected({
                                          ...impSelected,
                                          [r.row_number]: e.target.checked,
                                        })
                                      }
                                    />
                                  </td>
                                  <td>{r.parsed.date || "—"}</td>
                                  <td>{r.parsed.kind || "—"}</td>
                                  <td>
                                    {r.parsed.security || "—"}{" "}
                                    {r.instrument_status === "new" && (
                                      <span className="pill">New</span>
                                    )}
                                  </td>
                                  <td className="num">
                                    {r.parsed.units || "0"}
                                  </td>
                                  <td className="num">
                                    {r.parsed.amount
                                      ? fmt(r.parsed.amount)
                                      : "—"}
                                  </td>
                                  <td className="num">
                                    {r.parsed.fees ? fmt(r.parsed.fees) : "—"}
                                  </td>
                                  <td>
                                    {r.error ? (
                                      <span className="pill bad">
                                        {r.error}
                                      </span>
                                    ) : r.probable_duplicate ? (
                                      <span className="pill warn">
                                        Duplicate?
                                      </span>
                                    ) : (
                                      <span className="pill ok">Ready</span>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <div
                          className="row-actions"
                          style={{
                            justifyContent: "space-between",
                            marginTop: 12,
                          }}
                        >
                          <label className="checkbox">
                            <input
                              type="checkbox"
                              checked={impRecordPrices}
                              onChange={(e) =>
                                setImpRecordPrices(e.target.checked)
                              }
                            />
                            Also save unit prices from trades
                          </label>
                          <button
                            type="button"
                            disabled={
                              busy ||
                              !online ||
                              !impPreview.some((r) => impSelected[r.row_number])
                            }
                            onClick={async () => {
                              setBusy(true);
                              setError("");
                              try {
                                const rowsToCommit = impPreview
                                  .filter((r) => impSelected[r.row_number])
                                  .map((r) => ({
                                    row_number: r.row_number,
                                    date: r.parsed.date,
                                    kind: r.parsed.kind,
                                    security: r.parsed.security ?? null,
                                    amount: r.parsed.amount,
                                    units: r.parsed.units || "0",
                                    fees: r.parsed.fees || 0,
                                    price: r.parsed.price ?? null,
                                  }));
                                const res = await api("/wealth/import/commit", {
                                  portfolio_id: impPortfolioId,
                                  record_prices: impRecordPrices,
                                  rows: rowsToCommit,
                                });
                                setActiveForm("");
                                setImpPreview(null);
                                setNotice(
                                  `Imported ${res.imported} broker event(s).`,
                                );
                                await refresh();
                              } catch (err) {
                                setError((err as Error).message);
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            Import selected
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {renderInlineForm(
                "event",
                "Record investment activity",
                "events",
                <>
                  <div className="form-grid-3">
                    {select(
                      "events",
                      "Portfolio",
                      "portfolio_id",
                      d!.portfolios,
                    )}
                    <label htmlFor={fieldId("events", "kind")}>
                      Activity
                      <select
                        name="kind"
                        id={fieldId("events", "kind")}
                        value={eventKind}
                        onChange={(e) => setEventKind(e.target.value)}
                      >
                        {[
                          "buy",
                          "sell",
                          "dividend",
                          "fee",
                          "deposit",
                          "withdrawal",
                        ].map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                    </label>
                    {input("events", "Date", "date", "date", date)}
                    {input("events", "Amount", "amount", "number")}
                    {["buy", "sell"].includes(eventKind) && (
                      <>
                        {select(
                          "events",
                          "Security",
                          "instrument_id",
                          d!.instruments,
                        )}
                        {input("events", "Units", "units")}
                        {input("events", "Fees", "fees", "number", "0")}
                      </>
                    )}
                  </div>
                </>,
                (f) => ({
                  portfolio_id: f.get("portfolio_id"),
                  kind: eventKind,
                  date: f.get("date"),
                  amount: cents(f.get("amount")),
                  instrument_id: ["buy", "sell"].includes(eventKind)
                    ? f.get("instrument_id")
                    : null,
                  units: ["buy", "sell"].includes(eventKind)
                    ? f.get("units")
                    : "0",
                  fees: ["buy", "sell"].includes(eventKind)
                    ? cents(f.get("fees"))
                    : 0,
                }),
              )}

              {!state.snapshot.portfolios.length ? (
                <div className="card">
                  <div className="empty">
                    <h3>No portfolios yet</h3>
                    <p>Create a portfolio to track cash and holdings.</p>
                  </div>
                </div>
              ) : (
                state.snapshot.portfolios.map((p) => (
                  <div className="card" key={p.id}>
                    <div className="card-head">
                      <div>
                        <h2>{p.name}</h2>
                        <span className="cell-sub">
                          Cash {fmt(p.cash)} · Basis {fmt(p.cost_basis)} ·
                          Realized {fmt(p.realized_gain)} · Dividends{" "}
                          {fmt(p.dividends)}
                        </span>
                      </div>
                      <div className="row-actions">
                        {p.unrealized_gain !== null && (
                          <span
                            className={`pill ${p.unrealized_gain >= 0 ? "ok" : "bad"}`}
                          >
                            {p.unrealized_gain >= 0 ? "+" : ""}
                            {fmt(p.unrealized_gain)}
                            {p.unrealized_gain_pct !== null
                              ? ` (${p.unrealized_gain_pct}%)`
                              : ""}
                          </span>
                        )}
                        <strong>{fmt(p.value)}</strong>
                      </div>
                    </div>
                    <div className="table-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Security</th>
                            <th className="num">Units</th>
                            <th className="num">Avg Cost</th>
                            <th className="num">Cost Basis</th>
                            <th className="num">Value</th>
                            <th className="num">Unrealized P&amp;L</th>
                            <th>Price Date</th>
                          </tr>
                        </thead>
                        <tbody>
                          {p.holdings.map((h) => (
                            <tr key={h.instrument_id}>
                              <td>
                                {
                                  d!.instruments.find(
                                    (i) => i.id === h.instrument_id,
                                  )?.name
                                }
                              </td>
                              <td className="num">{h.units}</td>
                              <td className="num">{fmt(h.avg_cost)}</td>
                              <td className="num">{fmt(h.cost_basis)}</td>
                              <td className="num">{fmt(h.value)}</td>
                              <td className="num">
                                {h.unrealized_gain === null ? (
                                  "—"
                                ) : (
                                  <span
                                    className={`pill ${h.unrealized_gain >= 0 ? "ok" : "bad"}`}
                                  >
                                    {h.unrealized_gain >= 0 ? "+" : ""}
                                    {fmt(h.unrealized_gain)}
                                    {h.unrealized_gain_pct !== null
                                      ? ` (${h.unrealized_gain_pct}%)`
                                      : ""}
                                  </span>
                                )}
                              </td>
                              <td>{h.price_date || "Missing"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {!p.holdings.length && (
                        <div className="empty">
                          <p>No holdings in this portfolio.</p>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}

              {(d!.events.length > 0 ||
                d!.prices.length > 0 ||
                (state.transfers && state.transfers.length > 0)) && (
                <details className="collapse-box">
                  <summary>
                    Trade log, linked transfers &amp; price history
                  </summary>
                  {state.transfers && state.transfers.length > 0 && (
                    <div className="table-scroll" style={{ marginBottom: 16 }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Direction</th>
                            <th>Bank Account</th>
                            <th>Portfolio</th>
                            <th className="num">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {state.transfers.map((tr) => (
                            <tr key={tr.id}>
                              <td>{tr.date}</td>
                              <td>
                                {tr.direction === "to_portfolio"
                                  ? "Bank → Portfolio"
                                  : "Portfolio → Bank"}
                              </td>
                              <td>{tr.account_name}</td>
                              <td>{tr.portfolio_name}</td>
                              <td className="num">{fmt(tr.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {d!.events.filter((e) => e.date <= date).length > 0 && (
                    <div className="table-scroll" style={{ marginBottom: 16 }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Portfolio</th>
                            <th>Type</th>
                            <th>Security</th>
                            <th className="num">Units</th>
                            <th className="num">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {d!.events
                            .filter((e) => e.date <= date)
                            .map((e) => (
                              <tr key={e.id}>
                                <td>{e.date}</td>
                                <td>
                                  {
                                    d!.portfolios.find(
                                      (p) => p.id === e.portfolio_id,
                                    )?.name
                                  }
                                </td>
                                <td>{e.kind}</td>
                                <td>
                                  {d!.instruments.find(
                                    (i) => i.id === e.instrument_id,
                                  )?.name || "—"}
                                </td>
                                <td className="num">{e.units}</td>
                                <td className="num">{fmt(e.amount)}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {d!.prices.length > 0 && (
                    <div className="table-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Security</th>
                            <th>Date</th>
                            <th className="num">Price</th>
                          </tr>
                        </thead>
                        <tbody>
                          {d!.prices.map((p) => (
                            <tr key={p.id}>
                              <td>
                                {
                                  d!.instruments.find(
                                    (i) => i.id === p.instrument_id,
                                  )?.name
                                }
                              </td>
                              <td>{p.date}</td>
                              <td className="num">{fmt(p.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </details>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
