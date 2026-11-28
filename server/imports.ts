import { parse } from "csv-parse/sync";
import { z } from "zod";
import { money, hash, InputError } from "./domain.js";
import { date } from "./ledger.js";

export const mappingSchema = z
  .object({
    format: z.enum(["csv", "json"]).default("csv"),
    date: z.string().min(1),
    payee: z.string().min(1),
    amount: z.string().default(""),
    debit: z.string().default(""),
    credit: z.string().default(""),
    external: z.string().default(""),
    memo: z.string().default(""),
    currency: z.string().default(""),
    categoryColumn: z.string().default(""),
    kindColumn: z.string().default(""),
    category: z.string().uuid().optional(),
    source: z
      .string()
      .trim()
      .toLowerCase()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9._-]+$/),
    dateFormat: z
      .enum([
        "YYYY-MM-DD",
        "DD/MM/YYYY",
        "MM/DD/YYYY",
        "DD.MM.YYYY",
        "YYYY/MM/DD",
        "ISO",
      ])
      .default("YYYY-MM-DD"),
    decimal: z.enum([".", ","]).default("."),
    thousands: z.enum([",", ".", " ", ""]).default(","),
    delimiter: z.enum([",", ";", "\t"]).default(","),
    sign: z
      .enum(["negative-expense", "positive-expense"])
      .default("negative-expense"),
    stripCurrency: z.boolean().default(true),
  })
  .refine(
    (m) => (m.amount ? !m.debit && !m.credit : Boolean(m.debit && m.credit)),
    "Map either a signed amount or a debit/credit pair",
  )
  .refine(
    (m) => m.decimal !== m.thousands,
    "Decimal and thousands separators must differ",
  );

function cleanAmountCell(raw: string, stripCurrency: boolean): string {
  const s = raw.trim();
  if (!stripCurrency) return s;
  // Preserve leading/trailing minus or parentheses while removing currency codes/symbols
  const parenNeg = s.startsWith("(") && s.endsWith(")");
  const stripped = (parenNeg ? s.slice(1, -1) : s)
    .replace(/\b(EUR|USD|GBP|CHF|CAD|AUD)\b/gi, "")
    .replace(/[€$£¥]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return "";
  return parenNeg && !stripped.startsWith("-") ? "-" + stripped : stripped;
}

function normalizeDate(raw: string | undefined, format: string): string {
  const s = (raw || "").trim();
  if (!s) throw new InputError("Date required");
  if (format === "ISO") {
    const iso = s.slice(0, 10);
    date.parse(iso);
    return iso;
  }
  if (format === "YYYY-MM-DD") {
    date.parse(s);
    return s;
  }
  const sep = format.includes(".") ? "." : "/";
  const p = s.split(sep);
  if (p.length !== 3) throw new InputError("Date does not match mapping");
  let out: string;
  if (format === "DD/MM/YYYY" || format === "DD.MM.YYYY") {
    out = `${p[2]}-${p[1].padStart(2, "0")}-${p[0].padStart(2, "0")}`;
  } else if (format === "MM/DD/YYYY") {
    out = `${p[2]}-${p[0].padStart(2, "0")}-${p[1].padStart(2, "0")}`;
  } else {
    out = `${p[0]}-${p[1].padStart(2, "0")}-${p[2].padStart(2, "0")}`;
  }
  date.parse(out);
  return out;
}

function parseJsonRecords(
  raw: string,
  requiredKeys: string[],
): Record<string, string>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InputError("JSON file could not be parsed");
  }
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>).transactions ||
        (parsed as Record<string, unknown>).rows ||
        (parsed as Record<string, unknown>).data
      : null;
  if (!Array.isArray(arr)) {
    throw new InputError(
      "JSON import must be an array of objects (or { transactions: [...] })",
    );
  }
  if (arr.length > 5000) throw new InputError("Maximum 5,000 rows per import");
  const records: Record<string, string>[] = arr.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new InputError("Each JSON entry must be an object");
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
      out[k] = v === null || v === undefined ? "" : String(v);
    }
    return out;
  });
  if (records.length > 0) {
    const keys = new Set(Object.keys(records[0]));
    if (requiredKeys.some((k) => !keys.has(k))) {
      throw new InputError(
        "Mapped column not found in JSON records; check the profile field names",
      );
    }
  }
  return records;
}

export function parseImport(
  rawText: string,
  config: unknown,
  currency: string,
  categories: { id: string; name: string }[] = [],
) {
  const m = mappingSchema.parse(config);
  const required = [
    m.date,
    m.payee,
    m.amount,
    m.debit,
    m.credit,
    m.external,
    m.memo,
    m.currency,
    m.categoryColumn,
    m.kindColumn,
  ].filter(Boolean);

  let records: Record<string, string>[];
  if (m.format === "json") {
    records = parseJsonRecords(rawText, required);
  } else {
    try {
      records = parse(rawText, {
        columns: (headers: string[]) => {
          if (
            new Set(headers).size !== headers.length ||
            headers.some((h) => !h.trim())
          )
            throw new InputError("CSV headers must be nonempty and unique");
          if (required.some((h) => !headers.includes(h)))
            throw new InputError(
              "Mapped column not found; check the profile header names",
            );
          return headers;
        },
        bom: true,
        skip_empty_lines: true,
        delimiter: m.delimiter,
        relax_column_count: false,
        max_record_size: 20000,
      });
    } catch (e) {
      if (e instanceof InputError) throw e;
      throw new InputError(
        "CSV could not be parsed; check delimiter, quoting and column counts",
      );
    }
  }

  if (records.length > 5000)
    throw new InputError("Maximum 5,000 rows per import");

  const categoryByName = new Map(
    categories.map((c) => [c.name.trim().toLowerCase(), c.id]),
  );

  return records.map((r, i) => {
    let parsed: Record<string, unknown> = {};
    let error: string | null = null;
    try {
      const d = normalizeDate(r[m.date], m.dateFormat);
      if (m.currency && r[m.currency]?.trim() !== currency)
        throw new InputError("Currency does not match household");

      let n: number;
      if (m.amount) {
        n = money(
          cleanAmountCell(r[m.amount] || "", m.stripCurrency),
          m.decimal,
          m.thousands,
        );
      } else {
        const creditRaw = cleanAmountCell(r[m.credit] || "", m.stripCurrency);
        const debitRaw = cleanAmountCell(r[m.debit] || "", m.stripCurrency);
        const credit = creditRaw ? money(creditRaw, m.decimal, m.thousands) : 0;
        const debit = debitRaw ? money(debitRaw, m.decimal, m.thousands) : 0;
        if (credit < 0)
          throw new InputError("Credit column must be nonnegative");
        if (credit !== 0 && debit !== 0)
          throw new InputError(
            "Only one of debit or credit can be populated per row",
          );
        n = credit - Math.abs(debit);
      }

      if (m.amount && m.sign === "positive-expense") n = -n;
      if (!Number.isSafeInteger(n)) throw new InputError("Amount out of range");
      if (n === 0) throw new InputError("Zero amount");

      let kind: "expense" | "income" | "refund" = n < 0 ? "expense" : "income";
      if (m.kindColumn && r[m.kindColumn]) {
        const kRaw = r[m.kindColumn].trim().toLowerCase();
        if (kRaw === "expense" || kRaw === "income" || kRaw === "refund") {
          kind = kRaw;
        }
      }

      const rowCatName = m.categoryColumn
        ? r[m.categoryColumn]?.trim().toLowerCase()
        : "";
      const resolvedCategory =
        (rowCatName && categoryByName.get(rowCatName)) || m.category;

      const absAmount = Math.abs(n);
      const splits =
        ["expense", "refund"].includes(kind) && resolvedCategory
          ? [{ category_id: resolvedCategory, amount: absAmount }]
          : [];

      const payee = r[m.payee]?.trim();
      const memo = m.memo ? r[m.memo] || "" : "";
      const external_id = m.external ? r[m.external]?.trim() || null : null;

      parsed = {
        date: d,
        payee,
        memo,
        amount: absAmount,
        kind,
        external_id,
        splits,
        ...(rowCatName && !categoryByName.has(rowCatName)
          ? { source_category: r[m.categoryColumn]?.trim() }
          : {}),
      };

      if (!payee || payee.length > 200)
        throw new InputError("Payee required (maximum 200 characters)");
      if (memo.length > 2000)
        throw new InputError("Memo exceeds 2,000 characters");
      if (external_id && external_id.length > 500)
        throw new InputError("Source ID exceeds 500 characters");
      if (["expense", "refund"].includes(kind) && !resolvedCategory)
        throw new InputError("Choose an expense category");
    } catch (e) {
      error = e instanceof Error ? e.message : "Invalid row";
    }
    return {
      row_number: i + (m.format === "json" ? 1 : 2),
      parsed,
      error,
      fingerprint: hash(parsed),
    };
  });
}
