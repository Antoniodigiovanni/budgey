import { randomUUID } from "node:crypto";
import { openDb, migrate, inTransaction, run } from "./db.js";
import { post } from "./ledger.js";

// Never seeds an existing household, never allowed in production, and requires explicit opt-in.
if (
  process.env.APP_ENV !== "development" ||
  process.env.SEED_DEMO !== "yes" ||
  !process.env.DEV_IDENTITY
) {
  throw Error("Requires APP_ENV=development, DEV_IDENTITY and SEED_DEMO=yes");
}

const db = openDb();
try {
  migrate(db);
  inTransaction(db, () => {
    const actor = process.env.DEV_IDENTITY!.toLowerCase();
    const h = randomUUID();
    run(
      db,
      "INSERT INTO households(id,owner,name,currency,timezone,starting_funds,demo) VALUES(?,?,'Demo household','EUR','Europe/Rome',320000,1)",
      [h, actor],
    );
    const now = new Date();
    const year = now.getFullYear();
    const month = `${year}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const opening = `${year}-01-01`;

    const checkingId = randomUUID();
    const savingsId = randomUUID();
    const cashId = randomUUID();
    const creditId = randomUUID();

    run(
      db,
      "INSERT INTO accounts(id,household_id,name,type,opening_date,opening_balance) VALUES(?,?,'Everyday account','checking',?,320000)",
      [checkingId, h, opening],
    );
    run(
      db,
      "INSERT INTO accounts(id,household_id,name,type,opening_date,opening_balance) VALUES(?,?,'Rainy day fund','savings',?,150000)",
      [savingsId, h, opening],
    );
    run(
      db,
      "INSERT INTO accounts(id,household_id,name,type,opening_date,opening_balance) VALUES(?,?,'Cash wallet','cash',?,18500)",
      [cashId, h, opening],
    );
    run(
      db,
      "INSERT INTO accounts(id,household_id,name,type,opening_date,opening_balance) VALUES(?,?,'Everyday card','credit',?,-24500)",
      [creditId, h, opening],
    );

    for (const [name, target, allocation, expense] of [
      ["Home & bills", 1800000, 150000, 82500],
      ["Groceries", 480000, 40000, 15280],
      ["Little joys", 180000, 15000, 4250],
      ["Travel & adventures", 240000, 20000, 0],
      ["Health & wellbeing", 120000, 10000, 3280],
    ] as const) {
      const cat = randomUUID();
      run(
        db,
        "INSERT INTO categories(id,household_id,name,rollover) VALUES(?,?,?,1)",
        [cat, h, name],
      );
      run(
        db,
        "INSERT INTO targets(household_id,category_id,year,amount) VALUES(?,?,?,?)",
        [h, cat, year, target],
      );
      run(
        db,
        "INSERT INTO allocations(id,household_id,category_id,month,amount) VALUES(?,?,?,?,?)",
        [randomUUID(), h, cat, month + "-01", allocation],
      );
      if (expense) {
        post(
          db,
          h,
          actor,
          {
            kind: "expense",
            date: month + "-02",
            payee:
              name === "Groceries"
                ? "The corner market"
                : name === "Little joys"
                  ? "Sunday coffee"
                  : name === "Home & bills"
                    ? "Home, sweet home"
                    : "Pharmacy",
            account_id: name === "Little joys" ? cashId : checkingId,
            amount: expense,
            splits: [{ category_id: cat, amount: expense }],
          },
          "demo",
        );
      }
    }

    run(
      db,
      "INSERT INTO savings_goals(id,household_id,name,target_amount,current_amount,monthly_contribution,annual_yield_bps,target_date,account_id,notes) VALUES(?,?,?,?,?,?,?,?,?,?)",
      [
        randomUUID(),
        h,
        "Emergency cushion (6 months)",
        1200000,
        450000,
        50000,
        350,
        `${year + 1}-12-31`,
        savingsId,
        "Target 6 months of essential living expenses",
      ],
    );
    run(
      db,
      "INSERT INTO savings_goals(id,household_id,name,target_amount,current_amount,monthly_contribution,annual_yield_bps,target_date,account_id,notes) VALUES(?,?,?,?,?,?,?,?,?,?)",
      [
        randomUUID(),
        h,
        "Summer travel reserve",
        300000,
        110000,
        25000,
        200,
        `${year}-07-01`,
        null,
        "Flights and accommodation fund",
      ],
    );
  });
  console.log(
    "Created explicitly labeled DEMO household. Never use this database for production.",
  );
} finally {
  db.close();
}
