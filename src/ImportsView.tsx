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
  for (let i = 0; i < clean.length && rows.length < 5; i++) {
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
  if ((cell.length > 0 || row.length > 0) && rows.length < 5) {
    row.push(cell);
    if (row.some((c) => c.trim() !== "")) rows.push(row);
  }
  return {
    headers: (rows[0] || []).map((h) => h.trim()),
    sampleRows: rows.slice(1, 4),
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
          .slice(0, 3)
          .map((item: Row) => headers.map((h) => String(item?.[h] ?? "")));
        return { format: "json" as const, delimiter: ",", headers, sampleRows };
      }
    } catch {
      // fall back to CSV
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

  // Mapping fields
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

  // Local feedback for async steps (so errors stay visible next to action buttons)
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  // Review state
  const [review, setReview] = useState<Row | null>(null);
  const [decisions, setDecisions] = useState<Record<number, string>>({});
  const [rowCategories, setRowCategories] = useState<Record<number, string>>(
    {},
  );
  const [rowKinds, setRowKinds] = useState<Record<number, string>>({});
  const [rowDestinations, setRowDestinations] = useState<
    Record<number, string>
  >({});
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
      guessHeader(detectedHeaders, [
        /^data.?valuta$/i,
        /^data.?operazione$/i,
        /date/i,
        /posted/i,
        /time/i,
        /\bdata\b/i,
      ]) ||
        detectedHeaders[0] ||
        "",
    );
    setPayeeCol(
      guessHeader(detectedHeaders, [
        /^descrizione.?completa$/i,
        /payee/i,
        /merchant/i,
        /descrizione/i,
        /description/i,
        /name/i,
        /narrative/i,
      ]) ||
        detectedHeaders[1] ||
        "",
    );
    const debit = guessHeader(detectedHeaders, [
      /^uscite$/i,
      /addebit/i,
      /debit/i,
      /outflow/i,
    ]);
    const credit = guessHeader(detectedHeaders, [
      /^entrate$/i,
      /accredit/i,
      /credit/i,
      /inflow/i,
    ]);
    const amt = guessHeader(detectedHeaders, [
      /amount/i,
      /importo/i,
      /value/i,
      /total/i,
    ]);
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
    setCategoryCol(
      guessHeader(detectedHeaders, [
        /moneymap/i,
        /categori/i,
        /category/i,
        /envelope/i,
      ]),
    );
    setKindCol(guessHeader(detectedHeaders, [/^type$/i, /^kind$/i]));
    setExternalCol(
      guessHeader(detectedHeaders, [/id$/i, /reference/i, /txid/i]),
    );
    setMemoCol(
      guessHeader(detectedHeaders, [/^descrizione$/i, /memo/i, /note/i]),
    );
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

  const applyPreset = (
    preset: "generic" | "eu" | "fineco" | "card" | "json",
  ) => {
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
    } else if (preset === "fineco") {
      setFormat("csv");
      setDelimiter(",");
      setDateFormat("DD/MM/YYYY");
      setDecimal(".");
      setThousands(",");
      setSign("negative-expense");
      if (headers.includes("Data_Valuta")) setDateCol("Data_Valuta");
      if (headers.includes("Descrizione_Completa"))
        setPayeeCol("Descrizione_Completa");
      if (headers.includes("Descrizione")) setMemoCol("Descrizione");
      if (headers.includes("Uscite") && headers.includes("Entrate")) {
        setAmountMode("split");
        setDebitCol("Uscite");
        setCreditCol("Entrate");
        setAmountCol("");
      }
      if (headers.includes("Moneymap")) setCategoryCol("Moneymap");
    } else if (preset === "card") {
      setFormat("csv");
      setDelimiter(",");
      setDateFormat("MM/DD/YYYY");
      setDecimal(".");
      setThousands(",");
      setSign("positive-expense");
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
    const nextDests: Record<number, string> = {};
    for (const r of v.rows as Row[]) {
      if (r.decision) nextDecisions[r.row_number] = r.decision;
      if (r.parsed?.splits?.[0]?.category_id) {
        nextCats[r.row_number] = r.parsed.splits[0].category_id;
      }
      if (!r.decision && r.parsed?.suggested_transfer) {
        nextKinds[r.row_number] = "transfer";
        nextDests[r.row_number] = r.parsed.suggested_transfer.destination_id;
      } else if (r.parsed?.kind) {
        nextKinds[r.row_number] = r.parsed.kind;
      }
    }
    setDecisions(nextDecisions);
    setRowCategories(nextCats);
    setRowKinds(nextKinds);
    setRowDestinations(nextDests);
    setStep(3);
    if (repeated) {
      setNotice("Existing batch loaded for this file and mapping.");
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    const lower = file.name.toLowerCase();
    const isExcel = lower.endsWith(".xlsx") || lower.endsWith(".xls");
    if (!isExcel && file.size > 1500000) {
      const msg = "File exceeds 1.5 MB";
      setLocalError(msg);
      setError(msg);
      return;
    }
    if (isExcel && file.size > 6000000) {
      const msg = "Excel file exceeds 6 MB";
      setLocalError(msg);
      setError(msg);
      return;
    }
    setLocalError("");
    setError("");
    setNotice("");

    if (isExcel) {
      setLocalBusy(true);
      try {
        if (!online) throw Error("Reconnect before uploading Excel files");
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(Error("Could not read Excel file"));
          reader.readAsDataURL(file);
        });
        const extracted = await api("/imports/extract", {
          filename: file.name,
          content_base64: base64,
        });
        setRawText(extracted.csv);
        setFilename(file.name);
        setDateFormat(extracted.detectedDateFormat || "YYYY-MM-DD");
        const dec: "." | "," = extracted.detectedDecimal === "," ? "," : ".";
        setDecimal(dec);
        setThousands(dec === "," ? "." : ",");
        applyDetectedHeaders(
          extracted.headers,
          "csv",
          ",",
          extracted.sampleRows,
          file.name,
        );
        if (extracted.skippedRows > 0) {
          setNotice(
            `Loaded Excel sheet "${extracted.sheetName}" (skipped ${extracted.skippedRows} header rows).`,
          );
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Could not parse Excel file";
        setRawText("");
        setLocalError(msg);
        setError(msg);
      } finally {
        setLocalBusy(false);
      }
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
        const msg = "File must be valid UTF-8.";
        setRawText("");
        setLocalError(msg);
        setError(msg);
      });
  };

  const previewWithProfile = async (selectedProfileId: string) => {
    if (!accountId) throw Error("Choose an account first");
    if (!rawText) throw Error("Choose a file first");
    setLocalBusy(true);
    setLocalError("");
    try {
      const r = await api("/imports/preview", {
        account_id: accountId,
        profile_id: selectedProfileId,
        filename,
        csv: rawText,
      });
      await refresh();
      await loadReviewBatch(r.id, Boolean(r.repeated));
    } finally {
      setLocalBusy(false);
    }
  };

  const saveMappingAndPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError("");
    setError("");
    setLocalBusy(true);
    try {
      if (!online) throw Error("Reconnect before importing");
      if (!accountId) throw Error("Choose an account first");
      if (!rawText) throw Error("Upload a file first");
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
      const msg =
        err instanceof Error ? err.message : "Failed to map and preview";
      setLocalError(msg);
      setError(msg);
    } finally {
      setLocalBusy(false);
    }
  };

  const reviewStats = useMemo(() => {
    if (!review) return null;
    const rows = review.rows as Row[];
    return {
      total: rows.length,
      ready: rows.filter((r) => !r.error && !r.duplicate).length,
      duplicates: rows.filter((r) => r.duplicate).length,
      errors: rows.filter((r) => r.error).length,
    };
  }, [review]);

  const colField = (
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
          <option value="">{required ? "Select column…" : "None"}</option>
          {headers.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
      ) : (
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required={required}
          placeholder="Column name"
        />
      )}
    </label>
  );

  return (
    <>
      <div className="wizard-steps">
        <div className="seg" role="tablist" aria-label="Import steps">
          <button
            type="button"
            className={step === 1 ? "active" : ""}
            onClick={() => setStep(1)}
          >
            1. Upload
          </button>
          <button
            type="button"
            className={step === 2 ? "active" : ""}
            disabled={!rawText}
            onClick={() => setStep(2)}
          >
            2. Map fields
          </button>
          <button
            type="button"
            className={step === 3 ? "active" : ""}
            disabled={!review}
            onClick={() => setStep(3)}
          >
            3. Review
          </button>
        </div>
      </div>

      {step === 1 && (
        <div className="card">
          <div className="card-head">
            <h2>Import transactions (CSV, Excel, or JSON)</h2>
          </div>
          <div className="card-body">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setLocalError("");
                setError("");
                if (profileId && rawText) {
                  previewWithProfile(profileId).catch((err) => {
                    const msg = (err as Error).message;
                    setLocalError(msg);
                    setError(msg);
                  });
                } else {
                  setStep(2);
                }
              }}
            >
              <div className="form-grid">
                <label>
                  Account
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    required
                  >
                    <option value="">Select account…</option>
                    {activeAccounts.map((a: Row) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.type})
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  File (CSV, Excel .xlsx/.xls, or JSON)
                  <input
                    type="file"
                    accept=".csv,.tsv,.json,.xlsx,.xls,text/csv,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                    onChange={(e) => void handleFileChange(e.target.files?.[0])}
                    required={!rawText}
                  />
                </label>
              </div>

              {profiles.length > 0 && (
                <label>
                  Saved mapping (optional)
                  <select
                    value={profileId}
                    onChange={(e) => setProfileId(e.target.value)}
                  >
                    <option value="">Map columns in next step…</option>
                    {profiles.map((p: Row) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.config.source})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {headers.length > 0 && (
                <p className="hint">
                  Detected {format.toUpperCase()} · {headers.join(", ")}
                </p>
              )}

              {localError && (
                <div className="alert err" role="alert">
                  {localError}
                </div>
              )}

              <div className="row-actions">
                <button
                  type="submit"
                  disabled={busy || localBusy || !online || !rawText}
                >
                  {localBusy
                    ? "Loading…"
                    : profileId
                      ? "Preview import →"
                      : "Map fields →"}
                </button>
                {profileId && rawText && (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => setStep(2)}
                  >
                    Create new mapping
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="card">
          <div className="card-head">
            <h2>Map fields · {filename}</h2>
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => setStep(1)}
            >
              ← Back
            </button>
          </div>
          <div className="card-body">
            {sampleRows.length > 0 && (
              <div className="table-scroll" style={{ marginBottom: 18 }}>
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

            <form onSubmit={saveMappingAndPreview}>
              <div className="form-grid">
                <label>
                  Mapping name
                  <input
                    required
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                  />
                </label>
                <label>
                  Source ID (e.g. chase-checking)
                  <input
                    required
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                    pattern="[a-zA-Z0-9._-]+"
                  />
                </label>
                {colField("Date column", dateCol, setDateCol, true)}
                {colField("Payee column", payeeCol, setPayeeCol, true)}
                <label>
                  Amount style
                  <select
                    value={amountMode}
                    onChange={(e) =>
                      setAmountMode(e.target.value as "signed" | "split")
                    }
                  >
                    <option value="signed">Single amount column</option>
                    <option value="split">Separate Debit / Credit</option>
                  </select>
                </label>
                {amountMode === "signed" ? (
                  colField("Amount column", amountCol, setAmountCol, true)
                ) : (
                  <>
                    {colField("Debit column", debitCol, setDebitCol, true)}
                    {colField("Credit column", creditCol, setCreditCol, true)}
                  </>
                )}
                <label>
                  Default expense envelope
                  <select
                    value={defaultCategory}
                    onChange={(e) => setDefaultCategory(e.target.value)}
                  >
                    <option value="">Assign during review</option>
                    {activeCategories.map((c: Row) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <details className="collapse-box">
                <summary>Format presets & optional columns</summary>
                <div className="row-actions" style={{ marginBottom: 14 }}>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => applyPreset("generic")}
                  >
                    Standard CSV
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => applyPreset("eu")}
                  >
                    EU Semicolon (;)
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => applyPreset("fineco")}
                  >
                    Fineco (Excel)
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => applyPreset("card")}
                  >
                    Card (+ Expense)
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => applyPreset("json")}
                  >
                    JSON ISO
                  </button>
                </div>
                <div className="form-grid">
                  <label>
                    Format
                    <select
                      value={format}
                      onChange={(e) =>
                        setFormat(e.target.value as "csv" | "json")
                      }
                    >
                      <option value="csv">CSV / TSV</option>
                      <option value="json">JSON</option>
                    </select>
                  </label>
                  {format === "csv" && (
                    <label>
                      Delimiter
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
                        <option value={"\t"}>Tab</option>
                      </select>
                    </label>
                  )}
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
                      <option value="ISO">ISO timestamp</option>
                    </select>
                  </label>
                  <label>
                    Amount sign
                    <select
                      value={sign}
                      onChange={(e) =>
                        setSign(
                          e.target.value as
                            "negative-expense" | "positive-expense",
                        )
                      }
                    >
                      <option value="negative-expense">
                        Negative = expense
                      </option>
                      <option value="positive-expense">
                        Positive = expense
                      </option>
                    </select>
                  </label>
                  <label>
                    Decimal
                    <select
                      value={decimal}
                      onChange={(e) => setDecimal(e.target.value as "." | ",")}
                    >
                      <option value=".">Dot (.)</option>
                      <option value=",">Comma (,)</option>
                    </select>
                  </label>
                  <label>
                    Thousands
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
                  {colField("Category column", categoryCol, setCategoryCol)}
                  {colField("Type column", kindCol, setKindCol)}
                  {colField("External ID column", externalCol, setExternalCol)}
                  {colField("Memo column", memoCol, setMemoCol)}
                  {colField("Currency column", currencyCol, setCurrencyCol)}
                </div>
                <label className="checkbox" style={{ marginTop: 12 }}>
                  <input
                    type="checkbox"
                    checked={stripCurrency}
                    onChange={(e) => setStripCurrency(e.target.checked)}
                  />
                  Strip currency symbols (€, $, £, EUR, USD)
                </label>
              </details>

              {localError && (
                <div className="alert err" role="alert">
                  {localError}
                </div>
              )}

              <div className="row-actions">
                <button disabled={busy || localBusy || !online || !rawText}>
                  {localBusy ? "Previewing…" : "Preview rows →"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {step === 3 && review && (
        <div className="card">
          <div className="card-head">
            <div>
              <h2>{review.batch.filename}</h2>
              {reviewStats && (
                <span className="cell-sub">
                  {reviewStats.total} rows · {reviewStats.ready} ready ·{" "}
                  {reviewStats.duplicates} duplicates · {reviewStats.errors}{" "}
                  needs attention
                </span>
              )}
            </div>
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => {
                setReview(null);
                setStep(1);
              }}
            >
              Close
            </button>
          </div>

          {review.batch.status !== "complete" && (
            <div className="card-foot">
              <div className="row-actions">
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => {
                    const next: Record<number, string> = { ...decisions };
                    for (const r of review.rows as Row[]) {
                      const k = rowKinds[r.row_number] || r.parsed?.kind;
                      const resolvedCatErr =
                        r.error === "Choose an expense category" &&
                        (Boolean(rowCategories[r.row_number]) ||
                          (k === "transfer" &&
                            Boolean(rowDestinations[r.row_number])) ||
                          k === "income");
                      if (
                        r.duplicate === "exact" ||
                        (r.error && !resolvedCatErr)
                      ) {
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
                  Auto-decide ready
                </button>
                <select
                  aria-label="Bulk envelope"
                  style={{ width: "auto", padding: "5px 8px", fontSize: 12 }}
                  value={bulkCategory}
                  onChange={(e) => setBulkCategory(e.target.value)}
                >
                  <option value="">Bulk envelope…</option>
                  {activeCategories.map((c: Row) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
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
                  <th>Date</th>
                  <th>Payee</th>
                  <th>Envelope / Type</th>
                  <th className="num">Amount</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {review.rows.map((r: Row) => {
                  const currentKind = rowKinds[r.row_number] || r.parsed?.kind;
                  const currentCat =
                    rowCategories[r.row_number] ||
                    r.parsed?.splits?.[0]?.category_id ||
                    "";
                  const currentDest = rowDestinations[r.row_number] || "";
                  const needsCat = ["expense", "refund"].includes(currentKind);
                  const needsDest = currentKind === "transfer";
                  const catResolvedError =
                    r.error === "Choose an expense category" &&
                    (Boolean(currentCat) ||
                      (needsDest && Boolean(currentDest)) ||
                      currentKind === "income");
                  const effectiveError = catResolvedError
                    ? null
                    : needsDest && !currentDest
                      ? "Choose destination account"
                      : r.error;

                  return (
                    <tr key={r.row_number}>
                      <td>{r.parsed.date || "—"}</td>
                      <td>
                        <span className="cell-main">
                          {r.parsed.payee || "Unparsed row"}
                        </span>
                        {r.parsed.external_id && (
                          <span className="cell-sub">
                            {r.parsed.external_id}
                          </span>
                        )}
                        {r.parsed.suggested_transfer && (
                          <span className="cell-sub ok-text">
                            {r.parsed.suggested_transfer.reason}
                          </span>
                        )}
                        {r.parsed.duplicate_hint && (
                          <span className="cell-sub warn-text">
                            {r.parsed.duplicate_hint}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="inline-controls">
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
                            {activeAccounts.length >= 2 && (
                              <option value="transfer">Transfer</option>
                            )}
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
                          {needsDest && (
                            <select
                              aria-label={"Destination for row " + r.row_number}
                              disabled={review.batch.status === "complete"}
                              value={currentDest}
                              onChange={(e) =>
                                setRowDestinations({
                                  ...rowDestinations,
                                  [r.row_number]: e.target.value,
                                })
                              }
                            >
                              <option value="">To account…</option>
                              {activeAccounts
                                .filter(
                                  (a: Row) => a.id !== review.batch.account_id,
                                )
                                .map((a: Row) => (
                                  <option key={a.id} value={a.id}>
                                    → {a.name}
                                  </option>
                                ))}
                            </select>
                          )}
                        </div>
                      </td>
                      <td className="num">
                        {currentKind === "expense"
                          ? "−"
                          : currentKind === "transfer"
                            ? "⇄ "
                            : "+"}
                        {fmt(r.parsed.amount || 0)}
                      </td>
                      <td>
                        {effectiveError ? (
                          <span className="pill warn">{effectiveError}</span>
                        ) : r.duplicate === "exact" ? (
                          <span className="pill bad">Exact duplicate</span>
                        ) : r.duplicate === "probable" ? (
                          <span className="pill warn">Probable duplicate</span>
                        ) : currentKind === "transfer" ? (
                          <span className="pill ok">Transfer</span>
                        ) : (
                          <span className="pill ok">Ready</span>
                        )}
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
                          <option value="">Choose…</option>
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
                          <option value="skip">Skip</option>
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {review.batch.status !== "complete" && (
            <div className="card-foot">
              <span>All accepted rows post atomically.</span>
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
                      const dest = rowDestinations[r.row_number];
                      return {
                        row_number: r.row_number,
                        decision,
                        ...(decision !== "skip" && kind ? { kind } : {}),
                        ...(decision !== "skip" &&
                        ["expense", "refund"].includes(kind) &&
                        cat
                          ? { category_id: cat }
                          : {}),
                        ...(decision !== "skip" && kind === "transfer" && dest
                          ? { destination_id: dest }
                          : {}),
                      };
                    }),
                  })
                    .then(async () => {
                      await refresh();
                      await loadReviewBatch(review.batch.id);
                      setNotice("Import committed.");
                    })
                    .catch((e) => setError((e as Error).message));
                }}
              >
                Confirm import
              </button>
            </div>
          )}
        </div>
      )}

      {data.batches.length > 0 && (
        <details className="collapse-box">
          <summary>Import history ({data.batches.length})</summary>
          {data.batches.map((r: Row) => (
            <div className="list-row" key={r.id}>
              <div>
                <span className="cell-main">{r.filename}</span>
                <span className="cell-sub">
                  {r.accepted_count}/{r.row_count} posted ·{" "}
                  {new Date(r.created_at).toLocaleDateString()}
                </span>
              </div>
              <div className="row-actions">
                <span className="pill">{r.status}</span>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() =>
                    loadReviewBatch(r.id).catch((e) =>
                      setError((e as Error).message),
                    )
                  }
                >
                  Open
                </button>
              </div>
            </div>
          ))}
        </details>
      )}
    </>
  );
}
