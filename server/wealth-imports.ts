import { parse } from "csv-parse/sync";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { all, get, run } from "./db.js";
import { InputError, money } from "./domain.js";
import { audit, date } from "./ledger.js";
import { createWealth } from "./wealth.js";
import { quantity } from "../src/wealth.js";

export const brokerMappingSchema = z
  .object({
    date: z.string().min(1),
    kind: z.string().min(1),
    amount: z.string().min(1),
    security: z.string().default(""),
    units: z.string().default(""),
    fees: z.string().default(""),
    price: z.string().default(""),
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
    delimiter: z.enum([",", ";", "\t"]).default(","),
    decimal: z.enum([".", ","]).default("."),
    thousands: z.enum([",", ".", " ", ""]).default(","),
  })
  .refine(
    (m) => m.decimal !== m.thousands,
    "Decimal and thousands separators must differ",
  );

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

function cleanNumericCell(raw: string): string {
  const s = raw.trim();
  const parenNeg = s.startsWith("(") && s.endsWith(")");
  const stripped = (parenNeg ? s.slice(1, -1) : s)
    .replace(/\b(EUR|USD|GBP|CHF|CAD|AUD)\b/gi, "")
    .replace(/[€$£¥]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped) return "";
  return parenNeg && !stripped.startsWith("-") ? "-" + stripped : stripped;
}

function normalizeKind(
  raw: string,
): "buy" | "sell" | "dividend" | "fee" | "deposit" | "withdrawal" {
  const k = raw.trim().toLowerCase();
  if (["buy", "purchase", "acquisto", "bot"].includes(k)) return "buy";
  if (["sell", "sale", "vendita", "sld"].includes(k)) return "sell";
  if (["dividend", "div", "distribution", "dividendo"].includes(k))
    return "dividend";
  if (["fee", "commission", "tax", "custody", "commissioni"].includes(k))
    return "fee";
  if (["deposit", "cash in", "funding", "top up", "deposito"].includes(k))
    return "deposit";
  if (["withdrawal", "cash out", "prelievo"].includes(k)) return "withdrawal";
  throw new InputError(`Unsupported broker activity "${raw}"`);
}

function normalizeUnits(
  raw: string,
  decimal: "." | ",",
  thousands: string,
): string {
  let s = raw.trim();
  if (!s) return "0";
  if (thousands && s.includes(thousands)) {
    s = s.split(thousands).join("");
  }
  if (decimal === ",") s = s.replace(",", ".");
  if (s.startsWith("-")) s = s.slice(1);
  // Trim trailing zeros beyond 6 decimals only if purely zeros, else quantity() rejects
  if (/^\d+\.\d{7,}$/.test(s)) {
    const trimmed = s.replace(/0+$/, "");
    if (/^\d+\.\d{1,6}$/.test(trimmed) || /^\d+$/.test(trimmed)) s = trimmed;
  }
  quantity(s);
  return s;
}

export type ParsedBrokerRow = {
  row_number: number;
  error: string | null;
  parsed: {
    date?: string;
    kind?: "buy" | "sell" | "dividend" | "fee" | "deposit" | "withdrawal";
    security?: string | null;
    amount?: number;
    units?: string;
    fees?: number;
    price?: number | null;
  };
};

export function parseBrokerCsv(
  csv: string,
  config: unknown,
): ParsedBrokerRow[] {
  const m = brokerMappingSchema.parse(config);
  const required = [
    m.date,
    m.kind,
    m.amount,
    m.security,
    m.units,
    m.fees,
    m.price,
  ].filter(Boolean);

  let records: Record<string, string>[];
  try {
    records = parse(csv, {
      columns: (headers: string[]) => {
        if (
          new Set(headers).size !== headers.length ||
          headers.some((h) => !h.trim())
        )
          throw new InputError("CSV headers must be nonempty and unique");
        if (required.some((h) => !headers.includes(h)))
          throw new InputError("Mapped column not found in CSV headers");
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
    throw new InputError("CSV could not be parsed; check delimiter and quotes");
  }

  if (records.length > 5000)
    throw new InputError("Maximum 5,000 rows per import");

  return records.map((r, i) => {
    let error: string | null = null;
    let parsed: ParsedBrokerRow["parsed"] = {};
    try {
      const d = normalizeDate(r[m.date], m.dateFormat);
      if (d < "1900-01-01" || d > "2200-12-31") {
        throw new InputError("Date out of 1900..2200 range");
      }
      const kind = normalizeKind(r[m.kind] || "");
      const amtRaw = cleanNumericCell(r[m.amount] || "");
      const amount = Math.abs(money(amtRaw, m.decimal, m.thousands));
      if (amount <= 0) throw new InputError("Amount must be positive");

      const feesRaw = m.fees ? cleanNumericCell(r[m.fees] || "") : "";
      const fees = feesRaw
        ? Math.abs(money(feesRaw, m.decimal, m.thousands))
        : 0;

      const priceRaw = m.price ? cleanNumericCell(r[m.price] || "") : "";
      const price = priceRaw
        ? Math.abs(money(priceRaw, m.decimal, m.thousands))
        : null;

      const isTrade = kind === "buy" || kind === "sell";
      const security =
        isTrade && m.security ? (r[m.security] || "").trim() : null;
      const units =
        isTrade && m.units
          ? normalizeUnits(r[m.units] || "0", m.decimal, m.thousands)
          : "0";

      if (isTrade) {
        if (!security || security.length > 100)
          throw new InputError("Security name required for trades");
        if (quantity(units) <= 0n)
          throw new InputError("Positive units required for trades");
        if (kind === "sell" && fees > amount)
          throw new InputError("Sale fees cannot exceed proceeds");
      } else if (fees !== 0) {
        throw new InputError("Non-trade activity cannot include trade fees");
      }

      parsed = { date: d, kind, security, amount, units, fees, price };
    } catch (e) {
      error = e instanceof Error ? e.message : "Invalid row";
    }
    return { row_number: i + 2, parsed, error };
  });
}

export function previewBrokerImport(
  db: DatabaseSync,
  h: string,
  input: unknown,
) {
  const b = z
    .object({
      portfolio_id: z.string().uuid(),
      csv: z.string().min(1).max(1500000),
      config: brokerMappingSchema,
    })
    .parse(input);

  const portfolio = get<{ id: string }>(
    db,
    "SELECT id FROM wealth_portfolios WHERE household_id=? AND id=?",
    [h, b.portfolio_id],
  );
  if (!portfolio) throw new InputError("Portfolio missing");

  const instruments = all<{ id: string; name: string }>(
    db,
    "SELECT id,name FROM wealth_instruments WHERE household_id=?",
    [h],
  );
  const instByName = new Map(
    instruments.map((i) => [i.name.trim().toLowerCase(), i]),
  );

  const existingEvents = all<{
    date: string;
    kind: string;
    amount: number;
    units: string;
  }>(
    db,
    "SELECT date,kind,amount,units FROM wealth_events WHERE household_id=? AND portfolio_id=?",
    [h, b.portfolio_id],
  );

  const rows = parseBrokerCsv(b.csv, b.config).map((r) => {
    const p = r.parsed;
    const secKey = p.security ? p.security.trim().toLowerCase() : "";
    const instrument_status = p.security
      ? instByName.has(secKey)
        ? "existing"
        : "new"
      : null;
    const probable_duplicate =
      !r.error &&
      existingEvents.some(
        (e) =>
          e.date === p.date &&
          e.kind === p.kind &&
          e.amount === p.amount &&
          e.units === (p.units || "0"),
      );
    return { ...r, instrument_status, probable_duplicate };
  });

  return { portfolio_id: b.portfolio_id, rows };
}

export function commitBrokerImport(
  db: DatabaseSync,
  h: string,
  actor: string,
  input: unknown,
) {
  const b = z
    .object({
      portfolio_id: z.string().uuid(),
      record_prices: z.boolean().default(true),
      rows: z
        .array(
          z.object({
            row_number: z.number().int(),
            date: date,
            kind: z.enum([
              "buy",
              "sell",
              "dividend",
              "fee",
              "deposit",
              "withdrawal",
            ]),
            security: z
              .string()
              .trim()
              .min(1)
              .max(100)
              .nullable()
              .default(null),
            amount: z.number().int().positive(),
            units: z.string().default("0"),
            fees: z.number().int().nonnegative().default(0),
            price: z.number().int().nonnegative().nullable().default(null),
          }),
        )
        .min(1)
        .max(5000),
    })
    .parse(input);

  const portfolio = get<{ id: string }>(
    db,
    "SELECT id FROM wealth_portfolios WHERE household_id=? AND id=?",
    [h, b.portfolio_id],
  );
  if (!portfolio) throw new InputError("Portfolio missing");

  const instruments = all<{ id: string; name: string }>(
    db,
    "SELECT id,name FROM wealth_instruments WHERE household_id=?",
    [h],
  );
  const instMap = new Map(
    instruments.map((i) => [i.name.trim().toLowerCase(), i.id]),
  );

  // Sort chronologically by date, then deposit/dividend before trades/withdrawals on the same date, then row_number
  const kindOrder: Record<string, number> = {
    deposit: 1,
    dividend: 2,
    buy: 3,
    sell: 4,
    fee: 5,
    withdrawal: 6,
  };
  const sorted = [...b.rows].sort(
    (a, c) =>
      a.date.localeCompare(c.date) ||
      (kindOrder[a.kind] || 9) - (kindOrder[c.kind] || 9) ||
      a.row_number - c.row_number,
  );

  let createdInstruments = 0;
  let recordedPrices = 0;
  const priceSet = new Set(
    all<{ instrument_id: string; date: string }>(
      db,
      "SELECT instrument_id,date FROM wealth_prices WHERE household_id=?",
      [h],
    ).map((x) => `${x.instrument_id}:${x.date}`),
  );

  for (const r of sorted) {
    let instrumentId: string | null = null;
    if (r.kind === "buy" || r.kind === "sell") {
      if (!r.security) throw new InputError("Security required for trades");
      const key = r.security.trim().toLowerCase();
      instrumentId = instMap.get(key) || null;
      if (!instrumentId) {
        const created = createWealth(db, h, actor, "instruments", {
          name: r.security.trim(),
        });
        instrumentId = created.id;
        instMap.set(key, instrumentId);
        createdInstruments++;
      }
    }

    createWealth(db, h, actor, "events", {
      portfolio_id: b.portfolio_id,
      instrument_id: instrumentId,
      kind: r.kind,
      date: r.date,
      amount: r.amount,
      units: r.units,
      fees: r.fees,
    });

    if (b.record_prices && instrumentId && r.price !== null) {
      const pKey = `${instrumentId}:${r.date}`;
      if (!priceSet.has(pKey)) {
        run(
          db,
          "INSERT OR IGNORE INTO wealth_prices(id,household_id,instrument_id,date,amount) VALUES(?,?,?,?,?)",
          [crypto.randomUUID(), h, instrumentId, r.date, r.price],
        );
        priceSet.add(pKey);
        recordedPrices++;
      }
    }
  }

  audit(db, h, actor, "import-wealth", b.portfolio_id, {
    imported: sorted.length,
    created_instruments: createdInstruments,
    recorded_prices: recordedPrices,
  });

  return {
    ok: true,
    imported: sorted.length,
    created_instruments: createdInstruments,
    recorded_prices: recordedPrices,
  };
}
