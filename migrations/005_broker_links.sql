CREATE TABLE wealth_transfers(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  portfolio_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  wealth_event_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('to_portfolio','from_portfolio')),
  date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(household_id, portfolio_id) REFERENCES wealth_portfolios(household_id, id),
  FOREIGN KEY(household_id, account_id) REFERENCES accounts(household_id, id),
  FOREIGN KEY(wealth_event_id) REFERENCES wealth_events(id),
  FOREIGN KEY(household_id, transaction_id) REFERENCES transactions(household_id, id)
);

CREATE INDEX wealth_transfers_household ON wealth_transfers(household_id, date DESC);

CREATE TRIGGER immutable_wealth_transfers_u BEFORE UPDATE ON wealth_transfers BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;
CREATE TRIGGER immutable_wealth_transfers_d BEFORE DELETE ON wealth_transfers BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;
