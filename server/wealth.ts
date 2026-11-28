import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { all, get, run } from "./db.js";
import { audit, date, minor, post } from "./ledger.js";
import { InputError } from "./domain.js";
import {
  balanceSheet,
  history,
  validateWealth,
  quantity,
  type WealthData,
} from "../src/wealth.js";

const name = z.string().trim().min(1).max(100);
const id = z.string().uuid();
const dated = {
  date: date.refine(
    (v) => v >= "1900-01-01" && v <= "2200-12-31",
    "Date must be between 1900 and 2200",
  ),
  amount: minor.nonnegative(),
};

const schemas = {
  assets: z
    .object({
      name,
      kind: z.enum([
        "property",
        "vehicle",
        "other_asset",
        "loan",
        "mortgage",
        "other_liability",
      ]),
    })
    .strict(),
  valuations: z.object({ asset_id: id, ...dated }).strict(),
  portfolios: z
    .object({
      name,
      opening_date: dated.date,
      opening_cash: minor.nonnegative(),
    })
    .strict(),
  instruments: z.object({ name }).strict(),
  prices: z.object({ instrument_id: id, ...dated }).strict(),
  events: z
    .object({
      portfolio_id: id,
      instrument_id: id.nullable().default(null),
      kind: z.enum(["buy", "sell", "deposit", "withdrawal", "dividend", "fee"]),
      date: dated.date,
      amount: minor.positive(),
      units: z.string().default("0"),
      fees: minor.nonnegative().default(0),
    })
    .strict()
    .superRefine((v, c) => {
      let n = 0n;
      try {
        n = quantity(v.units);
      } catch (e) {
        c.addIssue({ code: "custom", message: (e as Error).message });
      }
      if (["buy", "sell"].includes(v.kind)) {
        if (!v.instrument_id || n <= 0n)
          c.addIssue({
            code: "custom",
            message: "Trades require a security and positive units",
          });
        if (v.kind === "sell" && v.fees > v.amount)
          c.addIssue({
            code: "custom",
            message: "Sale fees cannot exceed proceeds",
          });
      } else if (v.instrument_id || n !== 0n || v.fees !== 0)
        c.addIssue({
          code: "custom",
          message: "Cash activity must have no security, units or trade fees",
        });
    }),
};

export type WealthResource = keyof typeof schemas;

export function loadWealth(db: DatabaseSync, h: string): WealthData {
  const accounts = all<WealthData["accounts"][number] & { archived?: number }>(
    db,
    "SELECT * FROM accounts WHERE household_id=? ORDER BY name",
    [h],
  ).map((a) => ({ ...a, archived: Boolean(a.archived) }));

  const entries = all<{
    account_id: string;
    amount: number;
    date: string;
    voided: number;
  }>(
    db,
    "SELECT e.account_id,e.amount,t.date,t.voided FROM entries e JOIN transactions t ON t.id=e.transaction_id AND t.household_id=e.household_id WHERE e.household_id=?",
    [h],
  ).map((e) => ({ ...e, voided: Boolean(e.voided) }));

  const data: WealthData = {
    accounts,
    entries,
    assets: all(
      db,
      "SELECT * FROM wealth_assets WHERE household_id=? ORDER BY name,id",
      [h],
    ),
    valuations: all(
      db,
      "SELECT * FROM wealth_valuations WHERE household_id=? ORDER BY date,id",
      [h],
    ),
    portfolios: all(
      db,
      "SELECT * FROM wealth_portfolios WHERE household_id=? ORDER BY name,id",
      [h],
    ),
    instruments: all(
      db,
      "SELECT * FROM wealth_instruments WHERE household_id=? ORDER BY name,id",
      [h],
    ),
    events: all(
      db,
      "SELECT * FROM wealth_events WHERE household_id=? ORDER BY date,sequence",
      [h],
    ),
    prices: all(
      db,
      "SELECT * FROM wealth_prices WHERE household_id=? ORDER BY date,id",
      [h],
    ),
  };
  return data;
}

export function wealthState(db: DatabaseSync, h: string, asOf: unknown) {
  const day = dated.date.parse(asOf);
  const data = loadWealth(db, h);
  const transfers = all<Record<string, unknown>>(
    db,
    `SELECT wt.*, p.name AS portfolio_name, a.name AS account_name
     FROM wealth_transfers wt
     JOIN wealth_portfolios p ON p.id=wt.portfolio_id
     JOIN accounts a ON a.id=wt.account_id
     WHERE wt.household_id=?
     ORDER BY wt.date DESC, wt.created_at DESC`,
    [h],
  );
  try {
    return {
      data,
      snapshot: balanceSheet(data, day),
      history: history(data, day),
      transfers,
    };
  } catch (e) {
    throw new InputError((e as Error).message);
  }
}

export function createWealth(
  db: DatabaseSync,
  h: string,
  actor: string,
  resource: WealthResource,
  input: unknown,
) {
  const b = schemas[resource].parse(input);
  for (const [field, table] of [
    ["asset_id", "assets"],
    ["portfolio_id", "portfolios"],
    ["instrument_id", "instruments"],
  ] as const) {
    if (field in b && b[field as keyof typeof b]) {
      const found = get<{ id: string }>(
        db,
        `SELECT id FROM wealth_${table} WHERE household_id=? AND id=?`,
        [h, (b as Record<string, string>)[field]],
      );
      if (!found)
        throw new InputError(`${table} record missing from this household`);
    }
  }

  const rowId = randomUUID();
  const record: Record<string, string | number | null> = {
    id: rowId,
    household_id: h,
    ...(b as Record<string, string | number | null>),
  };

  if (resource === "events") {
    const seqRow = get<{ next_seq: number }>(
      db,
      "SELECT COALESCE(MAX(sequence), 0) + 1 AS next_seq FROM wealth_events WHERE household_id=?",
      [h],
    )!;
    record.sequence = seqRow.next_seq;
  }

  const fields = Object.keys(record);
  const values = Object.values(record);
  run(
    db,
    `INSERT INTO wealth_${resource}(${fields.join(",")}) VALUES(${fields.map(() => "?").join(",")})`,
    values,
  );

  // Replay the entire timeline, including later activity, before committing a backdated event.
  try {
    const d = loadWealth(db, h);
    validateWealth(d);
  } catch (e) {
    throw new InputError((e as Error).message);
  }

  audit(db, h, actor, "create", "wealth_" + resource + ":" + rowId, b);
  return get<{ id: string }>(
    db,
    `SELECT * FROM wealth_${resource} WHERE id=?`,
    [rowId],
  )!;
}

export const wealthResources = Object.keys(schemas) as WealthResource[];

const transferSchema = z
  .object({
    portfolio_id: id,
    account_id: id,
    direction: z.enum(["to_portfolio", "from_portfolio"]),
    date: dated.date,
    amount: minor.positive(),
    category_id: id.optional(),
    memo: z.string().max(500).default(""),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.direction === "to_portfolio" && !v.category_id) {
      c.addIssue({
        code: "custom",
        message: "Choose an envelope for brokerage funding",
      });
    }
  });

export function createLinkedTransfer(
  db: DatabaseSync,
  h: string,
  actor: string,
  input: unknown,
) {
  const b = transferSchema.parse(input);
  const p = get<{ id: string; name: string }>(
    db,
    "SELECT id,name FROM wealth_portfolios WHERE household_id=? AND id=?",
    [h, b.portfolio_id],
  );
  if (!p) throw new InputError("Portfolio missing");

  const a = get<{ id: string; name: string }>(
    db,
    "SELECT id,name FROM accounts WHERE household_id=? AND id=? AND archived=0",
    [h, b.account_id],
  );
  if (!a) throw new InputError("Account missing or archived");

  const event = createWealth(db, h, actor, "events", {
    portfolio_id: b.portfolio_id,
    kind: b.direction === "to_portfolio" ? "deposit" : "withdrawal",
    date: b.date,
    amount: b.amount,
  });

  const tx = post(
    db,
    h,
    actor,
    {
      kind: b.direction === "to_portfolio" ? "expense" : "income",
      date: b.date,
      payee:
        b.direction === "to_portfolio"
          ? `Transfer to ${p.name}`
          : `Transfer from ${p.name}`,
      memo: b.memo || "Linked brokerage transfer",
      amount: b.amount,
      account_id: b.account_id,
      splits:
        b.direction === "to_portfolio"
          ? [{ category_id: b.category_id!, amount: b.amount }]
          : [],
    },
    "wealth-transfer",
  );

  const transferId = randomUUID();
  run(
    db,
    "INSERT INTO wealth_transfers(id,household_id,portfolio_id,account_id,wealth_event_id,transaction_id,direction,date,amount) VALUES(?,?,?,?,?,?,?,?,?)",
    [
      transferId,
      h,
      b.portfolio_id,
      b.account_id,
      event.id,
      tx.id,
      b.direction,
      b.date,
      b.amount,
    ],
  );

  audit(db, h, actor, "wealth-transfer", "wealth_transfer:" + transferId, {
    ...b,
    wealth_event_id: event.id,
    transaction_id: tx.id,
  });

  return {
    id: transferId,
    wealth_event_id: event.id,
    transaction_id: tx.id,
    direction: b.direction,
    amount: b.amount,
  };
}
