import "dotenv/config";
import { openDb, migrate, inTransaction, get, run } from "../server/db.js";
import { createWealth } from "../server/wealth.js";

if (
  process.env.APP_ENV === "production" ||
  process.env.WEALTH_DEMO_SEED !== "yes" ||
  !process.env.DEMO_OWNER
) {
  throw Error(
    "Require nonproduction APP_ENV, WEALTH_DEMO_SEED=yes and DEMO_OWNER",
  );
}

const db = openDb();
try {
  migrate(db);
  inTransaction(db, () => {
    const owner = process.env.DEMO_OWNER!;
    const household = get<{ id: string }>(
      db,
      "SELECT id FROM households WHERE owner=? AND demo=1",
      [owner],
    );
    if (!household)
      throw Error("An existing fictional demo household is required");
    const h = household.id;
    const operation = "seed-wealth-demo-v1";
    const prior = get(
      db,
      "SELECT 1 FROM idempotency WHERE household_id=? AND operation=? AND key=?",
      [h, operation, operation],
    );
    if (prior) {
      console.log("Fictional wealth seed already applied");
      return;
    }
    const day = (offset: number) => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + offset);
      return d.toISOString().slice(0, 10);
    };
    const asset = createWealth(db, h, owner, "assets", {
      name: "Fictional home",
      kind: "property",
    });
    const debt = createWealth(db, h, owner, "assets", {
      name: "Fictional mortgage",
      kind: "mortgage",
    });
    for (const [asset_id, amount] of [
      [asset.id, 28500000],
      [debt.id, 14500000],
    ] as const) {
      createWealth(db, h, owner, "valuations", {
        asset_id,
        date: day(-120),
        amount,
      });
      createWealth(db, h, owner, "valuations", {
        asset_id,
        date: day(-2),
        amount: amount + (asset_id === asset.id ? 500000 : -100000),
      });
    }
    const p = createWealth(db, h, owner, "portfolios", {
      name: "Fictional investments",
      opening_date: day(-120),
      opening_cash: 100000,
    });
    const i = createWealth(db, h, owner, "instruments", {
      name: "Fictional broad market fund",
    });
    for (const [offset, amount] of [
      [-110, 10000],
      [-60, 11000],
      [-2, 12000],
    ]) {
      createWealth(db, h, owner, "prices", {
        instrument_id: i.id,
        date: day(offset),
        amount,
      });
    }
    const events = [
      { kind: "deposit", date: day(-115), amount: 50000 },
      {
        kind: "buy",
        date: day(-110),
        amount: 25000,
        units: "2.5",
        instrument_id: i.id,
        fees: 100,
      },
      {
        kind: "sell",
        date: day(-60),
        amount: 5500,
        units: "0.5",
        instrument_id: i.id,
        fees: 50,
      },
      { kind: "dividend", date: day(-30), amount: 300 },
      { kind: "fee", date: day(-20), amount: 100 },
      { kind: "withdrawal", date: day(-10), amount: 10000 },
    ];
    for (const e of events) {
      createWealth(db, h, owner, "events", { portfolio_id: p.id, ...e });
    }
    run(
      db,
      "INSERT INTO idempotency(household_id,operation,key,hash,response) VALUES(?,?,?,?,?)",
      [h, operation, operation, operation, JSON.stringify({ ok: true })],
    );
    console.log("Fictional wealth seed applied");
  });
} finally {
  db.close();
}
