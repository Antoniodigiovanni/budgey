import test from "node:test";
import assert from "node:assert/strict";
import { parseBrokerCsv } from "../server/wealth-imports.js";

test("parseBrokerCsv handles European formats, currency symbols, flexible activity names, and prices", () => {
  const csv = [
    "Date;Type;Ticker;Qty;Total;Fee;UnitPrice",
    "15/01/2026;Deposit;;;€1.000,00;;",
    "16/01/2026;Acquisto;VWCE;4,5;€450,00;€2,50;€100,00",
    "17/01/2026;Dividendo;; ;€12,30;;",
    "18/01/2026;Sell;VWCE;1;€110,00;€1,00;€110,00",
  ].join("\n");

  const rows = parseBrokerCsv(csv, {
    date: "Date",
    kind: "Type",
    amount: "Total",
    security: "Ticker",
    units: "Qty",
    fees: "Fee",
    price: "UnitPrice",
    dateFormat: "DD/MM/YYYY",
    delimiter: ";",
    decimal: ",",
    thousands: ".",
  });

  assert.equal(rows.length, 4);
  assert.equal(rows[0].error, null);
  assert.equal(rows[0].parsed.kind, "deposit");
  assert.equal(rows[0].parsed.amount, 100000);

  assert.equal(rows[1].error, null);
  assert.equal(rows[1].parsed.kind, "buy");
  assert.equal(rows[1].parsed.security, "VWCE");
  assert.equal(rows[1].parsed.units, "4.5");
  assert.equal(rows[1].parsed.amount, 45000);
  assert.equal(rows[1].parsed.fees, 250);
  assert.equal(rows[1].parsed.price, 10000);

  assert.equal(rows[2].error, null);
  assert.equal(rows[2].parsed.kind, "dividend");
  assert.equal(rows[2].parsed.amount, 1230);

  assert.equal(rows[3].error, null);
  assert.equal(rows[3].parsed.kind, "sell");
});

test("parseBrokerCsv marks missing security or invalid units as row errors", () => {
  const csv = [
    "Date,Action,Security,Units,Amount,Fees",
    "2026-01-10,buy,,2,100.00,0",
    "2026-01-11,sell,AAPL,0,100.00,0",
  ].join("\n");
  const rows = parseBrokerCsv(csv, {
    date: "Date",
    kind: "Action",
    amount: "Amount",
    security: "Security",
    units: "Units",
    fees: "Fees",
  });
  assert.ok(rows[0].error);
  assert.ok(rows[1].error);
});
