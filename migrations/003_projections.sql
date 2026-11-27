CREATE TABLE savings_goals(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  target_amount INTEGER NOT NULL CHECK(target_amount BETWEEN 1 AND 9007199254740991),
  current_amount INTEGER NOT NULL DEFAULT 0 CHECK(current_amount BETWEEN 0 AND 9007199254740991),
  monthly_contribution INTEGER NOT NULL DEFAULT 0 CHECK(monthly_contribution BETWEEN 0 AND 9007199254740991),
  annual_yield_bps INTEGER NOT NULL DEFAULT 0 CHECK(annual_yield_bps BETWEEN 0 AND 10000),
  target_date TEXT,
  account_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(household_id, account_id) REFERENCES accounts(household_id, id)
);

CREATE TABLE projection_scenarios(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  months INTEGER NOT NULL DEFAULT 36 CHECK(months BETWEEN 1 AND 600),
  monthly_income INTEGER NOT NULL CHECK(monthly_income BETWEEN 0 AND 9007199254740991),
  monthly_expenses INTEGER NOT NULL CHECK(monthly_expenses BETWEEN 0 AND 9007199254740991),
  annual_return_bps INTEGER NOT NULL DEFAULT 300 CHECK(annual_return_bps BETWEEN 0 AND 10000),
  annual_inflation_bps INTEGER NOT NULL DEFAULT 200 CHECK(annual_inflation_bps BETWEEN 0 AND 5000),
  starting_savings INTEGER CHECK(starting_savings IS NULL OR starting_savings BETWEEN -9007199254740991 AND 9007199254740991),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX savings_goals_household ON savings_goals(household_id, archived, created_at);
CREATE INDEX projection_scenarios_household ON projection_scenarios(household_id, created_at DESC);
