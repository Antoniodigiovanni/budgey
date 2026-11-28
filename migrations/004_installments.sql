CREATE TABLE installment_plans(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  provider TEXT NOT NULL DEFAULT '',
  total_amount INTEGER NOT NULL CHECK(total_amount BETWEEN 1 AND 9007199254740991),
  installment_count INTEGER NOT NULL CHECK(installment_count BETWEEN 2 AND 120),
  start_date TEXT NOT NULL,
  account_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(household_id, id),
  FOREIGN KEY(household_id, account_id) REFERENCES accounts(household_id, id),
  FOREIGN KEY(household_id, category_id) REFERENCES categories(household_id, id)
);

CREATE TABLE installment_payments(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  installment_number INTEGER NOT NULL CHECK(installment_number >= 1),
  due_date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
  transaction_id TEXT,
  UNIQUE(plan_id, installment_number),
  FOREIGN KEY(household_id, plan_id) REFERENCES installment_plans(household_id, id),
  FOREIGN KEY(household_id, transaction_id) REFERENCES transactions(household_id, id)
);

CREATE INDEX installment_plans_household ON installment_plans(household_id, archived, created_at DESC);
CREATE INDEX installment_payments_plan ON installment_payments(household_id, plan_id, installment_number);
