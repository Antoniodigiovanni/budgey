import test from "node:test";
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Duplex } from "node:stream";
import type { Express } from "express";
import { openDb, migrate } from "../server/db.js";
import { createApp } from "../server/index.js";

function decodeChunked(buf: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset < buf.length) {
    const lineEnd = buf.indexOf("\r\n", offset, "latin1");
    if (lineEnd === -1) break;
    const sizeHex = buf
      .subarray(offset, lineEnd)
      .toString("ascii")
      .split(";")[0]
      .trim();
    const len = parseInt(sizeHex, 16);
    if (!Number.isFinite(len) || len === 0) break;
    const dataStart = lineEnd + 2;
    parts.push(buf.subarray(dataStart, dataStart + len));
    offset = dataStart + len + 2;
  }
  return Buffer.concat(parts);
}

function dispatch(
  app: Express,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  buffer: Buffer;
  text: () => string;
  json: () => any;
}> {
  return new Promise((resolve, reject) => {
    const rawBody =
      body === undefined
        ? Buffer.alloc(0)
        : Buffer.from(
            typeof body === "string" ? body : JSON.stringify(body),
            "utf8",
          );
    const reqSocket = new Duplex({
      read() {},
      write(_chunk, _enc, cb) {
        cb();
      },
    });
    const req = new IncomingMessage(reqSocket as any);
    req.method = method;
    req.url = path;
    const normalizedHeaders: Record<string, string> = {
      host: "127.0.0.1:3101",
    };
    for (const [k, v] of Object.entries(headers)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }
    if (body !== undefined && !normalizedHeaders["content-length"]) {
      normalizedHeaders["content-length"] = String(rawBody.length);
    }
    req.headers = normalizedHeaders;

    const chunks: Buffer[] = [];
    const resSocket = new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        cb();
      },
    });
    const res = new ServerResponse(req);
    res.assignSocket(resSocket as any);
    res.on("finish", () => {
      const full = Buffer.concat(chunks);
      const raw = full.toString("latin1");
      const sep = raw.indexOf("\r\n\r\n");
      const bodyStart = sep === -1 ? 0 : sep + 4;
      let bodyBuf: Buffer = full.subarray(bodyStart);
      const te = String(res.getHeader("transfer-encoding") || "").toLowerCase();
      if (te.includes("chunked")) {
        bodyBuf = decodeChunked(bodyBuf);
      }
      resolve({
        status: res.statusCode,
        headers: res.getHeaders() as Record<
          string,
          string | string[] | undefined
        >,
        buffer: bodyBuf,
        text: () => bodyBuf.toString("utf8"),
        json: () => JSON.parse(bodyBuf.toString("utf8")),
      });
    });
    res.on("error", reject);
    app(req as any, res as any);
    if (rawBody.length) req.push(rawBody);
    req.push(null);
  });
}

test("header auth mode: identity, origin, setup, idempotency, imports, projections, accounting, and backup", async () => {
  const db = openDb(":memory:");
  migrate(db);
  const base = "http://127.0.0.1:3101";
  const app = await createApp(db, {
    APP_ENV: "test",
    AUTH_MODE: "header",
    TRUSTED_IDENTITY_HEADER: "x-hermes-verified-email",
    ALLOWED_EMAIL: "test@example.com",
    PUBLIC_ORIGIN: base,
  });

  try {
    const headers = {
      "Content-Type": "application/json",
      Origin: base,
      "X-Hermes-Verified-Email": "test@example.com",
    };

    assert.equal((await dispatch(app, "GET", "/healthz")).status, 200);
    assert.equal((await dispatch(app, "GET", "/readyz")).status, 200);
    assert.equal((await dispatch(app, "GET", "/api/state")).status, 401);
    assert.equal(
      (
        await dispatch(app, "GET", "/api/state", {
          "X-Hermes-Verified-Email": "spoof@example.com",
        })
      ).status,
      401,
    );

    const create = async (
      path: string,
      body: unknown,
      key = crypto.randomUUID(),
    ) => {
      const r = await dispatch(
        app,
        "POST",
        "/api" + path,
        { ...headers, "Idempotency-Key": key },
        body,
      );
      return { status: r.status, body: r.json() };
    };

    const setup = await create("/setup", {
      name: "Integration",
      currency: "EUR",
      timezone: "UTC",
      starting_funds: 100000,
    });
    assert.equal(setup.status, 200);

    const checking = await create("/accounts", {
      name: "Bank",
      type: "checking",
      opening_date: "2026-01-01",
      opening_balance: 100000,
    });
    assert.equal(checking.status, 200);

    const cash = await create("/accounts", {
      name: "Wallet",
      type: "cash",
      opening_date: "2026-01-01",
      opening_balance: 10000,
    });
    assert.equal(cash.status, 200);

    const food = await create("/categories", { name: "Food", rollover: true });
    const fun = await create("/categories", { name: "Fun", rollover: true });

    // Envelope allocation & atomic move
    assert.equal(
      (
        await create("/allocations", {
          category_id: food.body.id,
          month: "2026-01-01",
          amount: 50000,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await create("/allocations/move", {
          from_category_id: food.body.id,
          to_category_id: fun.body.id,
          month: "2026-01-01",
          amount: 10000,
        })
      ).status,
      200,
    );

    // Idempotency replay & conflict
    const payload = {
      kind: "expense",
      date: "2026-01-05",
      payee: "Shop",
      amount: 1250,
      account_id: checking.body.id,
      splits: [{ category_id: food.body.id, amount: 1250 }],
    };
    const key = crypto.randomUUID();
    const first = await create("/transactions", payload, key);
    assert.equal(first.status, 200);
    assert.deepEqual(await create("/transactions", payload, key), first);
    assert.equal(
      (await create("/transactions", { ...payload, payee: "Changed" }, key))
        .status,
      409,
    );

    // Multi-source import with probable duplicate & per-row category override
    const profile = await create("/profiles", {
      name: "Bank",
      config: {
        date: "Date",
        payee: "Payee",
        amount: "Amount",
        external: "ID",
        source: "bank",
      },
    });
    assert.equal(profile.status, 200);

    const file = {
      account_id: checking.body.id,
      profile_id: profile.body.id,
      filename: "bank.csv",
      csv: "Date,Payee,Amount,ID\n2026-01-06,Other,-10,stable-1\n2026-01-05,Shop,-12.50,",
    };
    const preview = await create("/imports/preview", file);
    assert.equal(preview.status, 200);
    const detail = (
      await dispatch(app, "GET", "/api/imports/" + preview.body.id, headers)
    ).json();
    assert.equal(detail.rows[1].duplicate, "probable");

    // Fails when probable duplicate is marked accept
    assert.equal(
      (
        await create("/imports/" + preview.body.id + "/commit", {
          decisions: [
            { row_number: 2, decision: "accept", category_id: food.body.id },
            { row_number: 3, decision: "accept", category_id: food.body.id },
          ],
        })
      ).status,
      400,
    );

    // Succeeds with explicit not_duplicate and per-row category assignment
    assert.equal(
      (
        await create("/imports/" + preview.body.id + "/commit", {
          decisions: [
            { row_number: 2, decision: "accept", category_id: fun.body.id },
            {
              row_number: 3,
              decision: "not_duplicate",
              category_id: food.body.id,
            },
          ],
        })
      ).status,
      200,
    );

    const repeated = await create("/imports/preview", file);
    assert.equal(repeated.body.repeated, true);

    // Projections API
    const goal = await create("/projections/goals", {
      name: "Buffer",
      target_amount: 100000,
      current_amount: 20000,
      monthly_contribution: 10000,
      annual_yield_bps: 300,
    });
    assert.equal(goal.status, 200);
    const projRes = (
      await dispatch(app, "GET", "/api/projections", headers)
    ).json();
    assert.equal(projRes.goals.length, 1);

    // Accounting CSV exports & SQLite backup
    const journalCsv = await dispatch(
      app,
      "GET",
      "/api/export/journal",
      headers,
    );
    assert.equal(journalCsv.status, 200);
    assert.match(journalCsv.text(), /"entry_id","date","kind"/);

    const tbCsv = await dispatch(
      app,
      "GET",
      "/api/export/trial-balance",
      headers,
    );
    assert.equal(tbCsv.status, 200);

    const backupRes = await dispatch(app, "GET", "/api/backup/sqlite", headers);
    assert.equal(backupRes.status, 200);
    assert.equal(
      backupRes.buffer.subarray(0, 15).toString("utf8"),
      "SQLite format 3",
    );

    // Origin check rejects foreign origin
    assert.equal(
      (
        await dispatch(
          app,
          "POST",
          "/api/accounts",
          {
            ...headers,
            Origin: "https://evil.example",
            "Idempotency-Key": crypto.randomUUID(),
          },
          {},
        )
      ).status,
      403,
    );
  } finally {
    db.close();
  }
});

test("password auth mode requires login cookie and local mode auto-authenticates", async () => {
  const pwDb = openDb(":memory:");
  migrate(pwDb);
  const pwApp = await createApp(pwDb, {
    APP_ENV: "test",
    AUTH_MODE: "password",
    APP_PASSWORD: "correct-horse-battery",
  });
  try {
    const unauth = await dispatch(pwApp, "GET", "/api/state");
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json().authRequired, true);

    const origin = "http://127.0.0.1:3101";
    const badLogin = await dispatch(
      pwApp,
      "POST",
      "/api/auth/login",
      { "Content-Type": "application/json", Origin: origin },
      { password: "wrong" },
    );
    assert.equal(badLogin.status, 401);

    const goodLogin = await dispatch(
      pwApp,
      "POST",
      "/api/auth/login",
      { "Content-Type": "application/json", Origin: origin },
      { password: "correct-horse-battery" },
    );
    assert.equal(goodLogin.status, 200);
    const setCookie = goodLogin.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie)
      ? setCookie[0].split(";")[0]
      : String(setCookie || "").split(";")[0];
    assert.ok(cookieHeader);

    const authed = await dispatch(pwApp, "GET", "/api/state", {
      Cookie: cookieHeader,
    });
    assert.equal(authed.status, 200);
  } finally {
    pwDb.close();
  }

  const localDb = openDb(":memory:");
  migrate(localDb);
  const localApp = await createApp(localDb, {
    APP_ENV: "test",
    AUTH_MODE: "local",
  });
  try {
    const r = await dispatch(localApp, "GET", "/api/state");
    assert.equal(r.status, 200);
    assert.equal(r.json().authMode, "local");
  } finally {
    localDb.close();
  }
});

test("dual-statement PayPal + Bank import avoids double counting and installments API tracks remaining balance", async () => {
  const db = openDb(":memory:");
  migrate(db);
  const app = await createApp(db, { APP_ENV: "test", AUTH_MODE: "local" });
  const headers = {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:3101",
  };
  const postApi = async (path: string, body: unknown) => {
    const r = await dispatch(
      app,
      "POST",
      "/api" + path,
      { ...headers, "Idempotency-Key": crypto.randomUUID() },
      body,
    );
    return { status: r.status, body: r.json() };
  };

  try {
    await postApi("/setup", {
      name: "Home",
      currency: "EUR",
      timezone: "UTC",
      starting_funds: 100000,
    });
    const bank = await postApi("/accounts", {
      name: "Bank",
      type: "checking",
      opening_date: "2026-01-01",
      opening_balance: 100000,
    });
    const paypal = await postApi("/accounts", {
      name: "PayPal",
      type: "checking",
      opening_date: "2026-01-01",
      opening_balance: 0,
    });
    const cat = await postApi("/categories", {
      name: "Subscriptions",
      rollover: true,
    });

    const ppProfile = await postApi("/profiles", {
      name: "PayPal CSV",
      config: {
        date: "Date",
        payee: "Name",
        amount: "Amount",
        external: "TxID",
        source: "paypal",
        category: cat.body.id,
      },
    });
    const bankProfile = await postApi("/profiles", {
      name: "Bank CSV",
      config: {
        date: "Date",
        payee: "Description",
        amount: "Amount",
        external: "ID",
        source: "bank-main",
      },
    });

    // 1. Import PayPal expense (preserves real merchant name)
    const ppPrev = await postApi("/imports/preview", {
      account_id: paypal.body.id,
      profile_id: ppProfile.body.id,
      filename: "paypal.csv",
      csv: "Date,Name,Amount,TxID\n2026-02-01,Spotify AB,-10.99,pp-1",
    });
    assert.equal(ppPrev.status, 200);
    await postApi(`/imports/${ppPrev.body.id}/commit`, {
      decisions: [{ row_number: 2, decision: "accept" }],
    });

    // 2. Import Bank charge for PayPal -> detects suggested_transfer to PayPal
    const bankPrev = await postApi("/imports/preview", {
      account_id: bank.body.id,
      profile_id: bankProfile.body.id,
      filename: "bank.csv",
      csv: "Date,Description,Amount,ID\n2026-02-02,PAYPAL *SPOTIFY,-10.99,bk-1",
    });
    const bankDetail = (
      await dispatch(app, "GET", `/api/imports/${bankPrev.body.id}`)
    ).json();
    assert.equal(
      bankDetail.rows[0].parsed.suggested_transfer.destination_id,
      paypal.body.id,
    );

    const bankCommit = await postApi(`/imports/${bankPrev.body.id}/commit`, {
      decisions: [
        {
          row_number: 2,
          decision: "accept",
          kind: "transfer",
          destination_id: paypal.body.id,
        },
      ],
    });
    assert.equal(bankCommit.status, 200);

    // 3. Re-importing a PayPal funding credit row matching that transfer is flagged probable duplicate
    const ppCreditPrev = await postApi("/imports/preview", {
      account_id: paypal.body.id,
      profile_id: ppProfile.body.id,
      filename: "paypal-credit.csv",
      csv: "Date,Name,Amount,TxID\n2026-02-02,Bank Deposit,10.99,pp-2",
    });
    const ppCreditDetail = (
      await dispatch(app, "GET", `/api/imports/${ppCreditPrev.body.id}`)
    ).json();
    assert.equal(ppCreditDetail.rows[0].duplicate, "probable");

    let state = (await dispatch(app, "GET", "/api/state")).json();
    const ppBal = state.accounts.find(
      (a: any) => a.id === paypal.body.id,
    ).balance;
    const bankBal = state.accounts.find(
      (a: any) => a.id === bank.body.id,
    ).balance;
    assert.equal(ppBal, 0);
    assert.equal(bankBal, 100000 - 1099);
    assert.equal(
      state.transactions.filter((t: any) => t.kind === "expense").length,
      1,
    );

    // 4. Installments API: Pay-in-3
    const plan = await postApi("/installments", {
      name: "Monitor",
      provider: "PayPal Pay-in-3",
      total_amount: 30000,
      installment_count: 3,
      start_date: "2026-02-05",
      account_id: bank.body.id,
      category_id: cat.body.id,
      pay_first_now: true,
    });
    assert.equal(plan.status, 200);
    assert.equal(plan.body.remaining_amount, 20000);

    const pay2 = await postApi(
      `/installments/payments/${plan.body.next_payment.id}/pay`,
      {},
    );
    assert.equal(pay2.status, 200);

    state = (await dispatch(app, "GET", "/api/state")).json();
    assert.equal(state.installments[0].remaining_amount, 10000);
    assert.equal(state.installments[0].paid_count, 2);
  } finally {
    db.close();
  }
});

test("linked bank-to-brokerage transfers preserve net worth and broker CSV import replays chronologically", async () => {
  const db = openDb(":memory:");
  migrate(db);
  const app = await createApp(db, { APP_ENV: "test", AUTH_MODE: "local" });
  const headers = {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:3101",
  };
  const postApi = async (path: string, body: unknown) => {
    const r = await dispatch(
      app,
      "POST",
      "/api" + path,
      { ...headers, "Idempotency-Key": crypto.randomUUID() },
      body,
    );
    return { status: r.status, body: r.json() };
  };

  try {
    await postApi("/setup", {
      name: "Home",
      currency: "EUR",
      timezone: "UTC",
      starting_funds: 100000,
    });
    const bank = await postApi("/accounts", {
      name: "Bank",
      type: "checking",
      opening_date: "2026-01-01",
      opening_balance: 100000,
    });
    const invCat = await postApi("/categories", {
      name: "Investing",
      rollover: true,
    });
    const port = await postApi("/wealth/portfolios", {
      name: "IBKR",
      opening_date: "2026-01-01",
      opening_cash: 0,
    });

    const beforeWealth = (
      await dispatch(app, "GET", "/api/wealth?date=2026-03-01")
    ).json();
    assert.equal(beforeWealth.snapshot.knownNetWorth, 100000);

    // Bank -> Portfolio transfer of €500.00 keeps Net Worth unchanged at €1,000.00
    const tr = await postApi("/wealth/transfers", {
      portfolio_id: port.body.id,
      account_id: bank.body.id,
      direction: "to_portfolio",
      date: "2026-02-01",
      amount: 50000,
      category_id: invCat.body.id,
      memo: "Monthly ETF funding",
    });
    assert.equal(tr.status, 200);

    // Linked transfer transaction cannot be voided directly
    const voidAttempt = await postApi(
      `/transactions/${tr.body.transaction_id}/void`,
      { reason: "Try void" },
    );
    assert.equal(voidAttempt.status, 400);

    const midWealth = (
      await dispatch(app, "GET", "/api/wealth?date=2026-03-01")
    ).json();
    assert.equal(midWealth.snapshot.knownNetWorth, 100000);
    assert.equal(midWealth.snapshot.portfolios[0].cash, 50000);

    // Overdrawing portfolio on withdrawal rolls back atomically (bank balance untouched)
    const overdraw = await postApi("/wealth/transfers", {
      portfolio_id: port.body.id,
      account_id: bank.body.id,
      direction: "from_portfolio",
      date: "2026-02-02",
      amount: 90000,
    });
    assert.equal(overdraw.status, 400);

    // Broker CSV import in reverse-chronological order auto-creates security, sorts chronologically, records prices
    const csv = [
      "Date,Activity,Security,Units,Amount,Fees,Price",
      "2026-02-10,buy,VWCE,2,210.00,2.00,110.00",
      "2026-02-05,buy,VWCE,2,200.00,2.00,100.00",
    ].join("\n");
    const prev = await postApi("/wealth/import/preview", {
      portfolio_id: port.body.id,
      csv,
      config: {
        date: "Date",
        kind: "Activity",
        amount: "Amount",
        security: "Security",
        units: "Units",
        fees: "Fees",
        price: "Price",
      },
    });
    assert.equal(prev.status, 200);
    assert.equal(prev.body.rows[0].instrument_status, "new");

    const commit = await postApi("/wealth/import/commit", {
      portfolio_id: port.body.id,
      record_prices: true,
      rows: prev.body.rows.map((r: any) => ({
        row_number: r.row_number,
        ...r.parsed,
      })),
    });
    assert.equal(commit.status, 200);
    assert.equal(commit.body.created_instruments, 1);
    assert.equal(commit.body.recorded_prices, 2);

    // Re-preview flags probable duplicates
    const prev2 = await postApi("/wealth/import/preview", {
      portfolio_id: port.body.id,
      csv,
      config: {
        date: "Date",
        kind: "Activity",
        amount: "Amount",
        security: "Security",
        units: "Units",
        fees: "Fees",
        price: "Price",
      },
    });
    assert.equal(prev2.body.rows[0].probable_duplicate, true);

    // Check exact cost basis & unrealized gain:
    // Cash: 50000 - (20000 + 200 + 21000 + 200) = 8600
    // Cost basis: 41400 for 4 units (avg 10350)
    // Latest price on 2026-02-10: 11000 * 4 = 44000 -> unrealized gain +2600
    const afterWealth = (
      await dispatch(app, "GET", "/api/wealth?date=2026-02-15")
    ).json();
    const pSnap = afterWealth.snapshot.portfolios[0];
    assert.equal(pSnap.cash, 8600);
    assert.equal(pSnap.cost_basis, 41400);
    assert.equal(pSnap.unrealized_gain, 2600);
    assert.equal(pSnap.holdings[0].avg_cost, 10350);
    assert.equal(afterWealth.snapshot.knownNetWorth, 50000 + 8600 + 44000);
  } finally {
    db.close();
  }
});

test("copy-previous copies last month allocations across year boundary and skips already-assigned or archived envelopes", async () => {
  const db = openDb(":memory:");
  migrate(db);
  const app = await createApp(db, { APP_ENV: "test", AUTH_MODE: "local" });
  const headers = {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:3101",
  };
  const postApi = async (path: string, body: unknown) => {
    const r = await dispatch(
      app,
      "POST",
      "/api" + path,
      { ...headers, "Idempotency-Key": crypto.randomUUID() },
      body,
    );
    return { status: r.status, body: r.json() };
  };

  try {
    await postApi("/setup", {
      name: "Home",
      currency: "EUR",
      timezone: "UTC",
      starting_funds: 500000,
    });
    const groceries = await postApi("/categories", {
      name: "Groceries",
      rollover: false,
    });
    const rent = await postApi("/categories", {
      name: "Rent",
      rollover: false,
    });
    const oldCat = await postApi("/categories", {
      name: "Old",
      rollover: false,
    });

    await postApi("/allocations", {
      category_id: groceries.body.id,
      month: "2026-12-01",
      amount: 40000,
    });
    await postApi("/allocations", {
      category_id: rent.body.id,
      month: "2026-12-01",
      amount: 100000,
    });
    await postApi("/allocations", {
      category_id: oldCat.body.id,
      month: "2026-12-01",
      amount: 15000,
    });
    await postApi(`/categories/${oldCat.body.id}/settings`, {
      name: "Old",
      archived: true,
    });

    // Pre-assign Rent in January so copy-previous skips it
    await postApi("/allocations", {
      category_id: rent.body.id,
      month: "2027-01-01",
      amount: 90000,
    });

    const res = await postApi("/allocations/copy-previous", {
      month: "2027-01-01",
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.copied, 1);
    assert.equal(res.body.total, 40000);
    assert.equal(res.body.from_month, "2026-12-01");

    const state = (await dispatch(app, "GET", "/api/state")).json();
    const janAllocs = state.allocations.filter(
      (a: any) => a.month === "2027-01-01",
    );
    assert.equal(janAllocs.length, 2);
    assert.equal(
      janAllocs.find((a: any) => a.category_id === groceries.body.id)?.amount,
      40000,
    );
    assert.equal(
      janAllocs.find((a: any) => a.category_id === rent.body.id)?.amount,
      90000,
    );
    assert.equal(
      janAllocs.find((a: any) => a.category_id === oldCat.body.id),
      undefined,
    );

    const dup = await postApi("/allocations/copy-previous", {
      month: "2027-01-01",
    });
    assert.equal(dup.status, 400);
    assert.match(dup.body.error, /already assigned/i);
  } finally {
    db.close();
  }
});

test("categories support one-step yearly setup with target/initial allocation and editing rollover/target", async () => {
  const db = openDb(":memory:");
  migrate(db);
  const app = await createApp(db, { APP_ENV: "test", AUTH_MODE: "local" });
  const headers = {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:3101",
  };
  const postApi = async (path: string, body: unknown) => {
    const r = await dispatch(
      app,
      "POST",
      "/api" + path,
      { ...headers, "Idempotency-Key": crypto.randomUUID() },
      body,
    );
    return { status: r.status, body: r.json() };
  };

  try {
    await postApi("/setup", {
      name: "Home",
      currency: "EUR",
      timezone: "UTC",
      starting_funds: 100000,
    });

    // Create yearly envelope in one step with target and initial monthly share
    const created = await postApi("/categories", {
      name: "Car insurance",
      rollover: true,
      annual_target: 60000,
      target_year: 2026,
      initial_allocation: 5000,
      initial_month: "2026-01-01",
    });
    assert.equal(created.status, 200);
    assert.equal(created.body.rollover, true);

    let state = (await dispatch(app, "GET", "/api/state")).json();
    assert.equal(state.categories[0].rollover, true);
    assert.equal(state.targets[0].amount, 60000);
    assert.equal(state.targets[0].year, 2026);
    assert.equal(state.allocations[0].amount, 5000);

    // Edit rollover, name, and annual_target together
    const updated = await postApi(`/categories/${created.body.id}/settings`, {
      name: "Auto insurance",
      archived: false,
      rollover: false,
      annual_target: 72000,
      target_year: 2026,
    });
    assert.equal(updated.status, 200);

    state = (await dispatch(app, "GET", "/api/state")).json();
    assert.equal(state.categories[0].name, "Auto insurance");
    assert.equal(state.categories[0].rollover, false);
    assert.equal(state.targets[0].amount, 72000);

    // Omitting rollover/target preserves existing values
    const archivedOnly = await postApi(
      `/categories/${created.body.id}/settings`,
      {
        name: "Auto insurance",
        archived: true,
      },
    );
    assert.equal(archivedOnly.status, 200);

    state = (await dispatch(app, "GET", "/api/state")).json();
    assert.equal(state.categories[0].archived, true);
    assert.equal(state.categories[0].rollover, false);
    assert.equal(state.targets[0].amount, 72000);
  } finally {
    db.close();
  }
});

test("delete removes unused envelopes and accounts safely while blocking records with history", async () => {
  const db = openDb(":memory:");
  migrate(db);
  const app = await createApp(db, { APP_ENV: "test", AUTH_MODE: "local" });
  const headers = {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:3101",
  };
  const postApi = async (path: string, body: unknown) => {
    const r = await dispatch(
      app,
      "POST",
      "/api" + path,
      { ...headers, "Idempotency-Key": crypto.randomUUID() },
      body,
    );
    return { status: r.status, body: r.json() };
  };

  try {
    await postApi("/setup", {
      name: "Home",
      currency: "EUR",
      timezone: "UTC",
      starting_funds: 0,
    });

    const unusedAcc = await postApi("/accounts", {
      name: "Typo Bank",
      type: "checking",
      opening_date: "2026-01-01",
      opening_balance: 0,
    });
    const usedAcc = await postApi("/accounts", {
      name: "Main Bank",
      type: "checking",
      opening_date: "2026-01-01",
      opening_balance: 50000,
    });
    const unusedCat = await postApi("/categories", {
      name: "Typo Envelope",
      rollover: true,
      annual_target: 12000,
      target_year: 2026,
      initial_allocation: 1000,
      initial_month: "2026-01-01",
    });
    const usedCat = await postApi("/categories", {
      name: "Groceries",
      rollover: false,
      annual_target: 60000,
      target_year: 2026,
    });

    // Clearing target sets annual_target=0 and deletes target row
    const clearTarget = await postApi(
      `/categories/${usedCat.body.id}/settings`,
      {
        name: "Groceries",
        archived: false,
        rollover: false,
        annual_target: 0,
        target_year: 2026,
      },
    );
    assert.equal(clearTarget.status, 200);

    await postApi("/transactions", {
      kind: "expense",
      date: "2026-01-05",
      payee: "Market",
      amount: 2500,
      account_id: usedAcc.body.id,
      splits: [{ category_id: usedCat.body.id, amount: 2500 }],
    });

    let state = (await dispatch(app, "GET", "/api/state")).json();
    assert.equal(
      state.targets.filter((t: any) => t.category_id === usedCat.body.id)
        .length,
      0,
    );
    assert.equal(
      state.accounts.find((a: any) => a.id === unusedAcc.body.id)?.can_delete,
      true,
    );
    assert.equal(
      state.accounts.find((a: any) => a.id === usedAcc.body.id)?.can_delete,
      false,
    );
    assert.equal(
      state.categories.find((c: any) => c.id === unusedCat.body.id)?.can_delete,
      true,
    );
    assert.equal(
      state.categories.find((c: any) => c.id === usedCat.body.id)?.can_delete,
      false,
    );

    // Category with allocations & target (but no transactions) can be deleted cleanly
    const delCat = await postApi(`/categories/${unusedCat.body.id}/delete`, {});
    assert.equal(delCat.status, 200);
    const delAcc = await postApi(`/accounts/${unusedAcc.body.id}/delete`, {});
    assert.equal(delAcc.status, 200);

    // Used category & account refuse deletion
    const blockedCat = await postApi(
      `/categories/${usedCat.body.id}/delete`,
      {},
    );
    assert.equal(blockedCat.status, 400);
    assert.match(blockedCat.body.error, /archive it instead/i);

    const blockedAcc = await postApi(`/accounts/${usedAcc.body.id}/delete`, {});
    assert.equal(blockedAcc.status, 400);
    assert.match(blockedAcc.body.error, /archive it instead/i);

    state = (await dispatch(app, "GET", "/api/state")).json();
    assert.equal(state.accounts.length, 1);
    assert.equal(state.categories.length, 1);
    assert.equal(state.allocations.length, 0);
  } finally {
    db.close();
  }
});

test("reorder updates persistent envelope sort_order and appends new envelopes at the end", async () => {
  const db = openDb(":memory:");
  migrate(db);
  const app = await createApp(db, { APP_ENV: "test", AUTH_MODE: "local" });
  const headers = {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:3101",
  };
  const postApi = async (path: string, body: unknown) => {
    const r = await dispatch(
      app,
      "POST",
      "/api" + path,
      { ...headers, "Idempotency-Key": crypto.randomUUID() },
      body,
    );
    return { status: r.status, body: r.json() };
  };

  try {
    await postApi("/setup", {
      name: "Home",
      currency: "EUR",
      timezone: "UTC",
      starting_funds: 0,
    });
    const a = await postApi("/categories", { name: "Alpha", rollover: false });
    const b = await postApi("/categories", { name: "Beta", rollover: false });
    const c = await postApi("/categories", { name: "Gamma", rollover: false });

    let state = (await dispatch(app, "GET", "/api/state")).json();
    assert.deepEqual(
      state.categories.map((x: any) => x.name),
      ["Alpha", "Beta", "Gamma"],
    );

    const reordered = await postApi("/categories/reorder", {
      ids: [c.body.id, a.body.id, b.body.id],
    });
    assert.equal(reordered.status, 200);

    state = (await dispatch(app, "GET", "/api/state")).json();
    assert.deepEqual(
      state.categories.map((x: any) => x.name),
      ["Gamma", "Alpha", "Beta"],
    );

    await postApi("/categories", { name: "Delta", rollover: false });
    state = (await dispatch(app, "GET", "/api/state")).json();
    assert.deepEqual(
      state.categories.map((x: any) => x.name),
      ["Gamma", "Alpha", "Beta", "Delta"],
    );
  } finally {
    db.close();
  }
});

test("POST /api/imports/extract unpacks Excel spreadsheet and feeds preview", async () => {
  const XLSX = await import("xlsx");
  const db = openDb(":memory:");
  migrate(db);
  const app = await createApp(db, { APP_ENV: "test", AUTH_MODE: "local" });
  const headers = {
    "Content-Type": "application/json",
    Origin: "http://127.0.0.1:3101",
  };
  const postApi = async (path: string, body: unknown) => {
    const r = await dispatch(
      app,
      "POST",
      "/api" + path,
      { ...headers, "Idempotency-Key": crypto.randomUUID() },
      body,
    );
    return { status: r.status, body: r.json() };
  };

  try {
    await postApi("/setup", {
      name: "Home",
      currency: "EUR",
      timezone: "UTC",
      starting_funds: 0,
    });
    const bank = await postApi("/accounts", {
      name: "Fineco",
      type: "checking",
      opening_date: "2026-01-01",
      opening_balance: 100000,
    });
    const food = await postApi("/categories", {
      name: "Alimentari",
      rollover: false,
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ["Conto Corrente: 6218642"],
      ["Risultati Ricerca"],
      [
        "Data_Operazione",
        "Data_Valuta",
        "Entrate",
        "Uscite",
        "Descrizione",
        "Descrizione_Completa",
        "Stato",
        "Moneymap",
      ],
      [
        "27/11/2026",
        "25/11/2026",
        "",
        -9.98,
        "Pagamento Visa Debit",
        "CRF MKT COR2590",
        "Contabilizzato",
        "Alimentari",
      ],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, "Movimenti");
    const b64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" });

    const ext = await postApi("/imports/extract", {
      filename: "fineco.xlsx",
      content_base64: b64,
    });
    assert.equal(ext.status, 200);
    assert.equal(ext.body.skippedRows, 2);

    const prof = await postApi("/profiles", {
      name: "Fineco",
      config: {
        format: "csv",
        date: "Data_Valuta",
        payee: "Descrizione_Completa",
        debit: "Uscite",
        credit: "Entrate",
        categoryColumn: "Moneymap",
        source: "fineco",
        dateFormat: ext.body.detectedDateFormat,
        decimal: ext.body.detectedDecimal,
        thousands: ",",
        delimiter: ",",
      },
    });
    assert.equal(prof.status, 200);

    const prev = await postApi("/imports/preview", {
      account_id: bank.body.id,
      profile_id: prof.body.id,
      filename: "fineco.xlsx",
      csv: ext.body.csv,
    });
    assert.equal(prev.status, 200);
    const batch = (
      await dispatch(app, "GET", `/api/imports/${prev.body.id}`)
    ).json();
    assert.equal(batch.rows.length, 1);
    assert.equal(batch.rows[0].error, null);
    assert.equal(batch.rows[0].parsed.amount, 998);
    assert.equal(batch.rows[0].parsed.splits[0].category_id, food.body.id);
  } finally {
    db.close();
  }
});
