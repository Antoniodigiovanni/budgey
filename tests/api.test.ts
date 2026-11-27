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
