import React, { useMemo, useState } from "react";

type Row = Record<string, any>;

function parseCsvSample(
  text: string,
  delimiter: string,
): { headers: string[]; sampleRows: string[][] } {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length && rows.length < 6; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if ((cell.length > 0 || row.length > 0) && rows.length < 6) {
    row.push(cell);
    if (row.some((c) => c.trim() !== "")) rows.push(row);
  }
  return {
    headers: (rows[0] || []).map((h) => h.trim()),
    sampleRows: rows.slice(1, 5),
  };
}

function detectFilePreview(raw: string, name: string) {
  const trimmed = raw.replace(/^\uFEFF/, "").trimStart();
  if (
    name.toLowerCase().endsWith(".json") ||
    trimmed.startsWith("[") ||
    trimmed.startsWith("{")
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed?.transactions || parsed?.rows || parsed?.data;
      if (Array.isArray(arr) && arr.length > 0 && typeof arr[0] === "object") {
        const headers = Object.keys(arr[0]);
        const sampleRows = arr
          .slice(0, 4)
          .map((item: Row) => headers.map((h) => String(item?.[h] ?? "")));
        return { format: "json" as const, delimiter: ",", headers, sampleRows };
      }
    } catch {
      // fall through to CSV detection
    }
  }
  const firstLine = trimmed.split(/\r?\n/)[0] || "";
  const counts = [",", ";", "\t"].map((d) => ({
    d,
    n: firstLine.split(d).length,
  }));
  const delimiter = counts.sort((a, b) => b.n - a.n)[0]?.d || ",";
  const { headers, sampleRows } = parseCsvSample(trimmed, delimiter);
  return { format: "csv" as const, delimiter, headers, sampleRows };
}

function guessHeader(headers: string[], patterns: RegExp[]): string {
  for (const p of patterns) {
    const match = headers.find((h) => p.test(h));
    if (match) return match;
  }
  return "";
}

export default function Imports({
  data,
  api,
  refresh,
  fmt,
  busy,
  online,
  setError,
  setNotice,
}: {
  data: Row;
  api: (path: string, body?: unknown) => Promise<any>;
  refresh: () => Promise<void>;
  fmt: (n: number) => string;
  busy: boolean;
  online: boolean;
  setError: (msg: string) => void;
  setNotice: (msg: string) => void;
}) {
  const activeAccounts = (data.accounts || []).filter((a: Row) => !a.archived);
  const activeCategories = (data.categories || []).filter(
    (c: Row) => !c.archived,
  );
  const profiles = (data.profiles || []) as Row[];

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [accountId, setAccountId] = useState<string>(
    activeAccounts[0]?.id || "",
  );
  const [profileId, setProfileId] = useState<string>("");
  const [rawText, setRawText] = useState("");
  const [filename, setFilename] = useState("");
  const [sampleRows, setSampleRows] = useState<string[][]>([]);
  const [headers, setHeaders] = useState<string[]>([]);

  // Field mapping state
  const [profileName, setProfileName] = useState("");
  const [source, setSource] = useState("");
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [delimiter, setDelimiter] = useState<"," | ";" | "\t">(",");
  const [dateCol, setDateCol] = useState("");
  const [payeeCol, setPayeeCol] = useState("");
  const [amountMode, setAmountMode] = useState<"signed" | "split">("signed");
  const [amountCol, setAmountCol] = useState("");
  const [debitCol, setDebitCol] = useState("");
  const [creditCol, setCreditCol] = useState("");
  const [categoryCol, setCategoryCol] = useState("");
  const [kindCol, setKindCol] = useState("");
  const [externalCol, setExternalCol] = useState("");
  const [memoCol, setMemoCol] = useState("");
  const [currencyCol, setCurrencyCol] = useState("");
  const [defaultCategory, setDefaultCategory] = useState("");
  const [dateFormat, setDateFormat] = useState("YYYY-MM-DD");
  const [decimal, setDecimal] = useState<"." | ",">(".");
  const [thousands, setThousands] = useState<"," | "." | " " | "">(",");
  const [sign, setSign] = useState<"negative-expense" | "positive-expense">(
    "negative-expense",
  );
  const [stripCurrency, setStripCurrency] = useState(true);

  // Batch review state
  const [review, setReview] = useState<Row | null>(null);
  const [decisions, setDecisions] = useState<Record<number, string>>({});
  const [rowCategories, setRowCategories] = useState<Record<number, string>>(
    {},
  );
  const [rowKinds, setRowKinds] = useState<Record<number, string>>({});
  const [bulkCategory, setBulkCategory] = useState("");

  const applyDetectedHeaders = (
    detectedHeaders: string[],
    detectedFormat: "csv" | "json",
    detectedDelimiter: string,
    detectedSample: string[][],
    fileBase: string,
  ) => {
    setHeaders(detectedHeaders);
    setFormat(detectedFormat);
    if (
      detectedDelimiter === "," ||
      detectedDelimiter === ";" ||
      detectedDelimiter === "\t"
    ) {
      setDelimiter(detectedDelimiter);
    }
    setSampleRows(detectedSample);
    setDateCol(
      guessHeader(detectedHeaders, [/date/i, /posted/i, /time/i]) ||
        detectedHeaders[0] ||
        "",
    );
    setPayeeCol(
      guessHeader(detectedHeaders, [
        /payee/i,
        /merchant/i,
        /description/i,
        /name/i,
        /narrative/i,
      ]) ||
        detectedHeaders[1] ||
        "",
    );
    const debit = guessHeader(detectedHeaders, [
      /debit/i,
      /outflow/i,
      /withdrawal/i,
    ]);
    const credit = guessHeader(detectedHeaders, [
      /credit/i,
      /inflow/i,
      /deposit/i,
    ]);
    const amt = guessHeader(detectedHeaders, [/amount/i, /value/i, /total/i]);
    if (debit && credit) {
      setAmountMode("split");
      setDebitCol(debit);
      setCreditCol(credit);
      setAmountCol("");
    } else {
      setAmountMode("signed");
      setAmountCol(amt || detectedHeaders[2] || "");
      setDebitCol("");
      setCreditCol("");
    }
    setCategoryCol(guessHeader(detectedHeaders, [/category/i, /envelope/i]));
    setKindCol(guessHeader(detectedHeaders, [/^type$/i, /^kind$/i]));
    setExternalCol(
      guessHeader(detectedHeaders, [/id$/i, /reference/i, /fitid/i, /txid/i]),
    );
    setMemoCol(guessHeader(detectedHeaders, [/memo/i, /note/i, /details/i]));
    setCurrencyCol(guessHeader(detectedHeaders, [/currency/i, /ccy/i]));
    if (!source) {
      setSource(
        fileBase
          .replace(/\.[^.]+$/, "")
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40) || "bank-csv",
      );
    }
    if (!profileName) {
      setProfileName(
        fileBase.replace(/\.[^.]+$/, "").slice(0, 60) || "Bank import",
      );
    }
  };

  const applyPreset = (preset: "generic" | "eu" | "card" | "wise" | "json") => {
    if (preset === "generic") {
      setFormat("csv");
      setDelimiter(",");
      setDateFormat("YYYY-MM-DD");
      setDecimal(".");
      setThousands(",");
      setSign("negative-expense");
    } else if (preset === "eu") {
      setFormat("csv");
      setDelimiter(";");
      setDateFormat("DD/MM/YYYY");
      setDecimal(",");
      setThousands(".");
      setSign("negative-expense");
    } else if (preset === "card") {
      setFormat("csv");
      setDelimiter(",");
      setDateFormat("MM/DD/YYYY");
      setDecimal(".");
      setThousands(",");
      setSign("positive-expense");
    } else if (preset === "wise") {
      setFormat("csv");
      setDelimiter(",");
      setDateFormat("ISO");
      setDecimal(".");
      setThousands(",");
      setSign("negative-expense");
    } else if (preset === "json") {
      setFormat("json");
      setDateFormat("ISO");
      setDecimal(".");
      setThousands("");
      setSign("negative-expense");
    }
  };

  const loadReviewBatch = async (id: string, repeated = false) => {
    const v = await api("/imports/" + id);
    setReview(v);
    const nextDecisions: Record<number, string> = {};
    const nextCats: Record<number, string> = {};
    const nextKinds: Record<number, string> = {};
    for (const r of v.rows as Row[]) {
      if (r.decision) nextDecisions[r.row_number] = r.decision;
      if (r.parsed?.splits?.[0]?.category_id) {
        nextCats[r.row_number] = r.parsed.splits[0].category_id;
      }
      if (r.parsed?.kind) {
        nextKinds[r.row_number] = r.parsed.kind;
      }
    }
    setDecisions(nextDecisions);
    setRowCategories(nextCats);
    setRowKinds(nextKinds);
    setStep(3);
    if (repeated) {
      setNotice(
        "This exact file and mapping already have a batch. Showing the original result.",
      );
    }
  };

  const handleFileChange = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1500000) {
      setError("File exceeds 1.5 MB");
      return;
    }
    file
      .arrayBuffer()
      .then((buffer) =>
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          buffer,
        ),
      )
      .then((s) => {
        setError("");
        setRawText(s);
        setFilename(file.name);
        const detected = detectFilePreview(s, file.name);
        applyDetectedHeaders(
          detected.headers,
          detected.format,
          detected.delimiter,
          detected.sampleRows,
          file.name,
        );
      })
      .catch(() => {
        setRawText("");
        setError(
          "The file must be valid UTF-8. Convert its encoding before importing.",
        );
      });
  };

  const previewWithProfile = async (selectedProfileId: string) => {
    if (!accountId) throw Error("Choose a destination account first");
    if (!rawText) throw Error("Choose a CSV or JSON file first");
    const r = await api("/imports/preview", {
      account_id: accountId,
      profile_id: selectedProfileId,
      filename,
      csv: rawText,
    });
    await refresh();
    await loadReviewBatch(r.id, Boolean(r.repeated));
  };

  const saveMappingAndPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      if (!online) throw Error("Reconnect before importing");
      if (!accountId) throw Error("Create or choose an account first");
      if (!rawText) throw Error("Upload a CSV or JSON file first");
      const created = await api("/profiles", {
        name: profileName.trim(),
        config: {
          format,
          date: dateCol.trim(),
          payee: payeeCol.trim(),
          amount: amountMode === "signed" ? amountCol.trim() : "",
          debit: amountMode === "split" ? debitCol.trim() : "",
          credit: amountMode === "split" ? creditCol.trim() : "",
          external: externalCol.trim(),
          memo: memoCol.trim(),
          currency: currencyCol.trim(),
          categoryColumn: categoryCol.trim(),
          kindColumn: kindCol.trim(),
          source: source.trim(),
          dateFormat,
          decimal,
          thousands,
          delimiter,
          sign,
          stripCurrency,
          ...(defaultCategory ? { category: defaultCategory } : {}),
        },
      });
      setProfileId(created.id);
      await previewWithProfile(created.id);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to map and preview",
      );
    }
  };

  const reviewStats = useMemo(() => {
    if (!review) return null;
    const rows = review.rows as Row[];
    return {
      total: rows.length,
      ready: rows.filter((r) => !r.error && !r.duplicate).length,
      probable: rows.filter((r) => !r.error && r.duplicate === "probable")
        .length,
      exact: rows.filter((r) => r.duplicate === "exact").length,
      errors: rows.filter((r) => r.error).length,
    };
  }, [review]);

  const headerFieldSelect = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    required = false,
  ) => (
    <label>
      {label}
      {headers.length > 0 ? (
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required={required}
        >
          <option value="">{required ? "Choose column…" : "None"}</option>
          {headers.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
      ) : (
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required={required}
          placeholder="Exact column name"
        />
      )}
    </label>
  );

  return (
    <>
      <div className="wizard-steps" role="tablist" aria-label="Import steps">
        {[
          [1, "01 · Source & File"],
          [2, "02 · Map Fields"],
          [3, "03 · Review & Post"],
        ].map(([n, label]) => (
          <button
            key={n}
            type="button"
            className={step === n ? "chosen" : ""}
            disabled={n === 3 && !review}
            onClick={() => setStep(n as 1 | 2 | 3)}
          >
            {label}
          </button>
        ))}
      </div>

      {step === 1 && (
        <div className="import-grid">
          <section className="panel padded">
            <small className="eyebrow">01 / LOAD FROM ANY SOURCE</small>
            <h2>Upload bank, card, or wallet export</h2>
            <p className="hint">
              Supports UTF-8 CSV, TSV, semicolon exports, and JSON transaction
              arrays up to 1.5 MB / 5,000 rows.
            </p>
            <div className="form-stack">
              <label>
                Target account
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                >
                  <option value="">Choose account…</option>
                  {activeAccounts.map((a: Row) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.type})
                    </option>
                  ))}
                </select>
              </label>

              <label>
                File (CSV, TSV, or JSON)
                <input
                  type="file"
                  accept=".csv,.tsv,.json,text/csv,application/json"
                  onChange={(e) => handleFileChange(e.target.files?.[0])}
                />
              </label>

              {headers.length > 0 && (
                <div className="notice">
                  Detected <b>{format.toUpperCase()}</b> · {headers.length}{" "}
                  fields: {headers.join(" · ")}
                </div>
              )}

              {profiles.length > 0 && (
                <label>
                  Use existing saved mapping (optional)
                  <select
                    value={profileId}
                    onChange={(e) => setProfileId(e.target.value)}
                  >
                    <option value="">
                      Create or customize mapping in Step 2…
                    </option>
                    {profiles.map((p: Row) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.config.source} · {p.config.format || "csv"}
                        )
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="inline-actions">
                <button
                  type="button"
                  disabled={!rawText}
                  onClick={() => setStep(2)}
                >
                  Map fields →
                </button>
                {profileId && rawText && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || !online || !accountId}
                    onClick={() => {
                      previewWithProfile(profileId).catch((e) =>
                        setError((e as Error).message),
                      );
                    }}
                  >
                    Preview with saved mapping →
                  </button>
                )}
              </div>
            </div>
          </section>

          <section className="panel padded">
            <small className="eyebrow">SAVED SOURCE MAPPINGS</small>
            <h2>Your import profiles</h2>
            {profiles.length ? (
              profiles.map((p: Row) => (
                <div className="profile" key={p.id}>
                  <div>
                    <b>{p.name}</b>
                    <small>
                      {p.config.source} ·{" "}
                      {(p.config.format || "csv").toUpperCase()} · v{p.version}
                    </small>
                    <p>
                      {p.config.date} / {p.config.payee} /{" "}
                      {p.config.amount ||
                        `${p.config.debit}+${p.config.credit}`}{" "}
                      · {p.config.dateFormat}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setProfileId(p.id);
                      if (rawText && accountId) {
                        previewWithProfile(p.id).catch((e) =>
                          setError((e as Error).message),
                        );
                      } else {
                        setNotice(
                          `Selected "${p.name}". Choose your file and click Preview.`,
                        );
                      }
                    }}
                  >
                    Select
                  </button>
                </div>
              ))
            ) : (
              <p className="empty">
                No saved mappings yet. Upload any export on the left to map its
                columns visually.
              </p>
            )}
          </section>
        </div>
      )}

      {step === 2 && (
        <section className="panel padded">
          <div className="panel-heading">
            <div>
              <small className="eyebrow">02 / MAP SOURCE FIELDS</small>
              <h2>Map columns for {filename || "your export"}</h2>
              <p>
                Match your bank or wallet columns to Budgey’s ledger fields.
                Mappings are saved as immutable profiles for future exports.
              </p>
            </div>
            <button
              type="button"
              className="secondary"
              onClick={() => setStep(1)}
            >
              ← Back to file
            </button>
          </div>

          {sampleRows.length > 0 && (
            <div className="table-scroll sample-preview">
              <table>
                <thead>
                  <tr>
                    {headers.map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sampleRows.map((row, idx) => (
                    <tr key={idx}>
                      {headers.map((_, cIdx) => (
                        <td key={cIdx}>{row[cIdx] ?? ""}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="preset-bar">
            <span>Quick presets:</span>
            <button
              type="button"
              className="secondary small-btn"
              onClick={() => applyPreset("generic")}
            >
              Generic Bank CSV
            </button>
            <button
              type="button"
              className="secondary small-btn"
              onClick={() => applyPreset("eu")}
            >
              European Semicolon (;)
            </button>
            <button
              type="button"
              className="secondary small-btn"
              onClick={() => applyPreset("card")}
            >
              Credit Card (+ Expense)
            </button>
            <button
              type="button"
              className="secondary small-btn"
              onClick={() => applyPreset("wise")}
            >
              Wise / Revolut ISO
            </button>
            <button
              type="button"
              className="secondary small-btn"
              onClick={() => applyPreset("json")}
            >
              JSON Export
            </button>
          </div>

          <form onSubmit={saveMappingAndPreview} className="mapping-form">
            <div className="form-grid">
              <label>
                Profile name
                <input
                  required
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                />
              </label>
              <label>
                Source namespace (e.g. chase-checking)
                <input
                  required
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  pattern="[a-zA-Z0-9._-]+"
                />
              </label>
              <label>
                Format
                <select
                  value={format}
                  onChange={(e) => {
                    const f = e.target.value as "csv" | "json";
                    setFormat(f);
                  }}
                >
                  <option value="csv">CSV / TSV</option>
                  <option value="json">JSON</option>
                </select>
              </label>
              {format === "csv" && (
                <label>
                  CSV delimiter
                  <select
                    value={delimiter}
                    onChange={(e) => {
                      const d = e.target.value as "," | ";" | "\t";
                      setDelimiter(d);
                      if (rawText) {
                        const parsed = parseCsvSample(rawText, d);
                        setHeaders(parsed.headers);
                        setSampleRows(parsed.sampleRows);
                      }
                    }}
                  >
                    <option value=",">Comma (,)</option>
                    <option value=";">Semicolon (;)</option>
                    <option value={"\t"}>Tab (\t)</option>
                  </select>
                </label>
              )}
            </div>

            <div className="form-grid">
              {headerFieldSelect("Date column", dateCol, setDateCol, true)}
              {headerFieldSelect(
                "Payee / Description column",
                payeeCol,
                setPayeeCol,
                true,
              )}
              <label>
                Amount representation
                <select
                  value={amountMode}
                  onChange={(e) =>
                    setAmountMode(e.target.value as "signed" | "split")
                  }
                >
                  <option value="signed">Single signed amount column</option>
                  <option value="split">Separate Debit & Credit columns</option>
                </select>
              </label>
              {amountMode === "signed" ? (
                headerFieldSelect(
                  "Amount column",
                  amountCol,
                  setAmountCol,
                  true,
                )
              ) : (
                <>
                  {headerFieldSelect(
                    "Debit column",
                    debitCol,
                    setDebitCol,
                    true,
                  )}
                  {headerFieldSelect(
                    "Credit column",
                    creditCol,
                    setCreditCol,
                    true,
                  )}
                </>
              )}
              {headerFieldSelect(
                "Category column (optional)",
                categoryCol,
                setCategoryCol,
              )}
              {headerFieldSelect(
                "Transaction type column (optional)",
                kindCol,
                setKindCol,
              )}
              {headerFieldSelect(
                "Stable ID column (dedup)",
                externalCol,
                setExternalCol,
              )}
              {headerFieldSelect("Memo / Notes column", memoCol, setMemoCol)}
              {headerFieldSelect(
                "Currency column",
                currencyCol,
                setCurrencyCol,
              )}
              <label>
                Default expense envelope
                <select
                  value={defaultCategory}
                  onChange={(e) => setDefaultCategory(e.target.value)}
                >
                  <option value="">Assign per-row during review</option>
                  {activeCategories.map((c: Row) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="form-grid">
              <label>
                Date format
                <select
                  value={dateFormat}
                  onChange={(e) => setDateFormat(e.target.value)}
                >
                  <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                  <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                  <option value="MM/DD/YYYY">MM/DD/YYYY</option>
                  <option value="DD.MM.YYYY">DD.MM.YYYY</option>
                  <option value="YYYY/MM/DD">YYYY/MM/DD</option>
                  <option value="ISO">ISO timestamp (YYYY-MM-DD...)</option>
                </select>
              </label>
              <label>
                Amount sign
                <select
                  value={sign}
                  onChange={(e) =>
                    setSign(
                      e.target.value as "negative-expense" | "positive-expense",
                    )
                  }
                >
                  <option value="negative-expense">Negative = expense</option>
                  <option value="positive-expense">Positive = expense</option>
                </select>
              </label>
              <label>
                Decimal separator
                <select
                  value={decimal}
                  onChange={(e) => setDecimal(e.target.value as "." | ",")}
                >
                  <option value=".">Dot (.)</option>
                  <option value=",">Comma (,)</option>
                </select>
              </label>
              <label>
                Thousands separator
                <select
                  value={thousands}
                  onChange={(e) =>
                    setThousands(e.target.value as "," | "." | " " | "")
                  }
                >
                  <option value=",">Comma (,)</option>
                  <option value=".">Dot (.)</option>
                  <option value=" ">Space</option>
                  <option value="">None</option>
                </select>
              </label>
            </div>

            <label className="checkbox">
              <input
                type="checkbox"
                checked={stripCurrency}
                onChange={(e) => setStripCurrency(e.target.checked)}
              />
              Strip currency symbols/codes (€, $, £, EUR, USD) from amount cells
            </label>

            <div className="inline-actions">
              <button disabled={busy || !online || !rawText}>
                Save mapping & preview rows →
              </button>
            </div>
          </form>
        </section>
      )}

      {step === 3 && review && (
        <section className="panel">
          <div className="panel-heading">
            <div>
              <small className="eyebrow">
                03 / REVIEW & CATEGORIZE EVERY ROW
              </small>
              <h2>{review.batch.filename}</h2>
              <p>
                {review.batch.status === "complete"
                  ? "Completed batch · decisions preserved"
                  : "Review duplicates, assign envelopes, and decide every row before posting."}
              </p>
            </div>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setReview(null);
                setStep(1);
              }}
            >
              Close
            </button>
          </div>

          {reviewStats && (
            <div className="review-summary">
              <span>Total: {reviewStats.total}</span>
              <span className="positive">Ready: {reviewStats.ready}</span>
              {reviewStats.probable > 0 && (
                <span className="warning">
                  Probable duplicates: {reviewStats.probable}
                </span>
              )}
              {reviewStats.exact > 0 && (
                <span className="warning">
                  Exact ID duplicates: {reviewStats.exact}
                </span>
              )}
              {reviewStats.errors > 0 && (
                <span className="warning">
                  Needs attention: {reviewStats.errors}
                </span>
              )}
            </div>
          )}

          {review.batch.status !== "complete" && (
            <div className="bulk-toolbar">
              <button
                type="button"
                className="secondary small-btn"
                onClick={() => {
                  const next: Record<number, string> = { ...decisions };
                  for (const r of review.rows as Row[]) {
                    const needsCatOnly =
                      r.error === "Choose an expense category" &&
                      Boolean(rowCategories[r.row_number]);
                    if (r.duplicate === "exact" || (r.error && !needsCatOnly)) {
                      next[r.row_number] = "skip";
                    } else if (r.duplicate === "probable") {
                      if (!next[r.row_number]) next[r.row_number] = "skip";
                    } else {
                      next[r.row_number] = "accept";
                    }
                  }
                  setDecisions(next);
                }}
              >
                Auto-decide ready & skip duplicates/errors
              </button>
              <div className="bulk-cat">
                <select
                  aria-label="Bulk envelope"
                  value={bulkCategory}
                  onChange={(e) => setBulkCategory(e.target.value)}
                >
                  <option value="">Bulk assign envelope…</option>
                  {activeCategories.map((c: Row) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="secondary small-btn"
                  disabled={!bulkCategory}
                  onClick={() => {
                    const nextCats = { ...rowCategories };
                    for (const r of review.rows as Row[]) {
                      const k = rowKinds[r.row_number] || r.parsed?.kind;
                      if (
                        ["expense", "refund"].includes(k) &&
                        !nextCats[r.row_number]
                      ) {
                        nextCats[r.row_number] = bulkCategory;
                      }
                    }
                    setRowCategories(nextCats);
                  }}
                >
                  Fill missing
                </button>
              </div>
            </div>
          )}

          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>ROW / DATE</th>
                  <th>PAYEE</th>
                  <th>TYPE & ENVELOPE</th>
                  <th>AMOUNT</th>
                  <th>STATUS</th>
                  <th>DECISION</th>
                </tr>
              </thead>
              <tbody>
                {review.rows.map((r: Row) => {
                  const currentKind = rowKinds[r.row_number] || r.parsed?.kind;
                  const currentCat =
                    rowCategories[r.row_number] ||
                    r.parsed?.splits?.[0]?.category_id ||
                    "";
                  const needsCat = ["expense", "refund"].includes(currentKind);
                  const catResolvedError =
                    r.error === "Choose an expense category" &&
                    Boolean(currentCat);
                  const effectiveError = catResolvedError ? null : r.error;

                  return (
                    <tr key={r.row_number}>
                      <td>
                        {r.row_number}
                        <small>{r.parsed.date}</small>
                      </td>
                      <td>
                        {r.parsed.payee || "Unparsed row"}
                        <small>
                          {r.parsed.external_id || "No stable source ID"}
                          {r.parsed.source_category
                            ? ` · Source cat: ${r.parsed.source_category}`
                            : ""}
                        </small>
                      </td>
                      <td>
                        <div className="inline-cell-controls">
                          <select
                            aria-label={"Type for row " + r.row_number}
                            disabled={
                              review.batch.status === "complete" ||
                              (Boolean(r.error) && !catResolvedError)
                            }
                            value={currentKind || "expense"}
                            onChange={(e) =>
                              setRowKinds({
                                ...rowKinds,
                                [r.row_number]: e.target.value,
                              })
                            }
                          >
                            <option value="expense">Expense</option>
                            <option value="income">Income</option>
                            <option value="refund">Refund</option>
                          </select>
                          {needsCat && (
                            <select
                              aria-label={"Envelope for row " + r.row_number}
                              disabled={review.batch.status === "complete"}
                              value={currentCat}
                              onChange={(e) =>
                                setRowCategories({
                                  ...rowCategories,
                                  [r.row_number]: e.target.value,
                                })
                              }
                            >
                              <option value="">Envelope…</option>
                              {activeCategories.map((c: Row) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </td>
                      <td>
                        {currentKind === "expense" ? "−" : "＋"}
                        {fmt(r.parsed.amount || 0)}
                      </td>
                      <td
                        className={
                          effectiveError || r.duplicate ? "warning" : ""
                        }
                      >
                        {effectiveError ||
                          (r.duplicate === "exact"
                            ? "Exact source ID duplicate"
                            : r.duplicate === "probable"
                              ? "Probable duplicate"
                              : "Ready")}
                      </td>
                      <td>
                        <select
                          aria-label={"Decision for row " + r.row_number}
                          disabled={review.batch.status === "complete"}
                          value={decisions[r.row_number] || ""}
                          onChange={(e) =>
                            setDecisions({
                              ...decisions,
                              [r.row_number]: e.target.value,
                            })
                          }
                        >
                          <option value="">Review…</option>
                          {!effectiveError && r.duplicate !== "exact" && (
                            <option
                              value={
                                r.duplicate === "probable"
                                  ? "not_duplicate"
                                  : "accept"
                              }
                            >
                              {r.duplicate === "probable"
                                ? "Keep as distinct"
                                : "Accept"}
                            </option>
                          )}
                          <option value="skip">Skip explicitly</option>
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {review.batch.status !== "complete" && (
            <div className="panel-footer">
              <span>
                All accepted rows post atomically inside one SQLite transaction.
              </span>
              <button
                disabled={
                  busy ||
                  !online ||
                  review.rows.some((r: Row) => !decisions[r.row_number])
                }
                onClick={() => {
                  setError("");
                  api("/imports/" + review.batch.id + "/commit", {
                    decisions: review.rows.map((r: Row) => {
                      const decision = decisions[r.row_number];
                      const kind = rowKinds[r.row_number] || r.parsed?.kind;
                      const cat =
                        rowCategories[r.row_number] ||
                        r.parsed?.splits?.[0]?.category_id;
                      return {
                        row_number: r.row_number,
                        decision,
                        ...(decision !== "skip" && kind ? { kind } : {}),
                        ...(decision !== "skip" &&
                        ["expense", "refund"].includes(kind) &&
                        cat
                          ? { category_id: cat }
                          : {}),
                      };
                    }),
                  })
                    .then(async () => {
                      await refresh();
                      await loadReviewBatch(review.batch.id);
                      setNotice(
                        "Import committed. Decisions and provenance saved.",
                      );
                    })
                    .catch((e) => setError((e as Error).message));
                }}
              >
                Confirm import
              </button>
            </div>
          )}
        </section>
      )}

      <section className="panel">
        <div className="panel-heading">
          <h2>Import history</h2>
        </div>
        {data.batches.length ? (
          data.batches.map((r: Row) => (
            <button
              className="history-row"
              key={r.id}
              onClick={() => {
                loadReviewBatch(r.id).catch((e) =>
                  setError((e as Error).message),
                );
              }}
            >
              <b>
                {r.filename}
                <small>
                  {r.row_count} rows · {r.accepted_count} posted
                </small>
              </b>
              <span>{new Date(r.created_at).toLocaleString()}</span>
              <span className="balance-pill">{r.status}</span>
              <span>Review →</span>
            </button>
          ))
        ) : (
          <div className="empty">Your import history will appear here.</div>
        )}
      </section>
    </>
  );
}
