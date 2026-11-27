CREATE TABLE households(
  id TEXT PRIMARY KEY,
  owner TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL CHECK(length(currency)=3 AND currency=upper(currency)),
  timezone TEXT NOT NULL,
  starting_funds INTEGER NOT NULL DEFAULT 0 CHECK(starting_funds BETWEEN -9007199254740991 AND 9007199254740991),
  demo INTEGER NOT NULL DEFAULT 0 CHECK(demo IN (0,1))
);

CREATE TABLE accounts(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('checking','savings','cash','credit')),
  opening_date TEXT NOT NULL,
  opening_balance INTEGER NOT NULL CHECK(opening_balance BETWEEN -9007199254740991 AND 9007199254740991),
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
  UNIQUE(household_id, id)
);

CREATE TABLE categories(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  rollover INTEGER NOT NULL DEFAULT 1 CHECK(rollover IN (0,1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
  UNIQUE(household_id, id)
);

CREATE TABLE targets(
  household_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  year INTEGER NOT NULL CHECK(year BETWEEN 2000 AND 2200),
  amount INTEGER NOT NULL CHECK(amount BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY(household_id, category_id, year),
  FOREIGN KEY(household_id, category_id) REFERENCES categories(household_id, id)
);

CREATE TABLE allocations(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  month TEXT NOT NULL CHECK(length(month)=10 AND substr(month,9,2)='01'),
  amount INTEGER NOT NULL CHECK(amount BETWEEN -9007199254740991 AND 9007199254740991),
  FOREIGN KEY(household_id, category_id) REFERENCES categories(household_id, id)
);

CREATE TABLE transactions(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  kind TEXT NOT NULL CHECK(kind IN ('income','expense','refund','transfer')),
  date TEXT NOT NULL,
  payee TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
  source TEXT NOT NULL DEFAULT 'manual',
  external_id TEXT,
  source_account TEXT NOT NULL,
  original_id TEXT,
  voided INTEGER NOT NULL DEFAULT 0 CHECK(voided IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(household_id, id),
  FOREIGN KEY(household_id, source_account) REFERENCES accounts(household_id, id),
  FOREIGN KEY(household_id, original_id) REFERENCES transactions(household_id, id)
);

CREATE UNIQUE INDEX source_identity ON transactions(source_account, source, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE entries(
  household_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount<>0 AND amount BETWEEN -9007199254740991 AND 9007199254740991),
  PRIMARY KEY(transaction_id, account_id),
  FOREIGN KEY(household_id, transaction_id) REFERENCES transactions(household_id, id),
  FOREIGN KEY(household_id, account_id) REFERENCES accounts(household_id, id)
);

CREATE TABLE splits(
  household_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY(transaction_id, category_id),
  FOREIGN KEY(household_id, transaction_id) REFERENCES transactions(household_id, id),
  FOREIGN KEY(household_id, category_id) REFERENCES categories(household_id, id)
);

CREATE TABLE profiles(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE(household_id, id)
);

CREATE TABLE batches(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  account_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  settings TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  settings_hash TEXT NOT NULL,
  filename TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'review' CHECK(status IN ('review','complete')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT,
  UNIQUE(household_id, account_id, content_hash, settings_hash),
  UNIQUE(household_id, id),
  FOREIGN KEY(household_id, account_id) REFERENCES accounts(household_id, id),
  FOREIGN KEY(household_id, profile_id) REFERENCES profiles(household_id, id)
);

CREATE TABLE import_rows(
  household_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  row_number INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  parsed TEXT NOT NULL,
  error TEXT,
  duplicate TEXT,
  decision TEXT CHECK(decision IN ('accept','skip','not_duplicate')),
  transaction_id TEXT,
  PRIMARY KEY(batch_id, row_number),
  FOREIGN KEY(household_id, batch_id) REFERENCES batches(household_id, id),
  FOREIGN KEY(household_id, transaction_id) REFERENCES transactions(household_id, id)
);

CREATE TABLE idempotency(
  household_id TEXT NOT NULL REFERENCES households(id),
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  hash TEXT NOT NULL,
  response TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(household_id, operation, key)
);

CREATE TABLE audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  household_id TEXT NOT NULL REFERENCES households(id),
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE reconciliations(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  account_id TEXT NOT NULL,
  date TEXT NOT NULL,
  statement INTEGER NOT NULL CHECK(statement BETWEEN -9007199254740991 AND 9007199254740991),
  calculated INTEGER NOT NULL CHECK(calculated BETWEEN -9007199254740991 AND 9007199254740991),
  difference INTEGER NOT NULL CHECK(difference BETWEEN -9007199254740991 AND 9007199254740991),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(household_id, account_id) REFERENCES accounts(household_id, id)
);

CREATE TABLE app_meta(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX transaction_household_date ON transactions(household_id, date DESC);
CREATE INDEX entry_household_account ON entries(household_id, account_id);
CREATE INDEX allocation_household_month ON allocations(household_id, month, category_id);
CREATE INDEX audit_household_time ON audit(household_id, created_at DESC);

-- Financial rows are append-only. Voids are the only transaction update.
CREATE TRIGGER immutable_entries_update BEFORE UPDATE ON entries BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;
CREATE TRIGGER immutable_entries_delete BEFORE DELETE ON entries BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;

CREATE TRIGGER immutable_splits_update BEFORE UPDATE ON splits BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;
CREATE TRIGGER immutable_splits_delete BEFORE DELETE ON splits BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;

CREATE TRIGGER immutable_allocations_update BEFORE UPDATE ON allocations BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;
CREATE TRIGGER immutable_allocations_delete BEFORE DELETE ON allocations BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;

CREATE TRIGGER immutable_audit_update BEFORE UPDATE ON audit BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;
CREATE TRIGGER immutable_audit_delete BEFORE DELETE ON audit BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;

CREATE TRIGGER immutable_reconciliations_update BEFORE UPDATE ON reconciliations BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;
CREATE TRIGGER immutable_reconciliations_delete BEFORE DELETE ON reconciliations BEGIN
  SELECT RAISE(ABORT, 'Immutable financial record');
END;

CREATE TRIGGER immutable_transaction_delete BEFORE DELETE ON transactions BEGIN
  SELECT RAISE(ABORT, 'Use a void or reversal');
END;

CREATE TRIGGER immutable_transaction_update BEFORE UPDATE ON transactions BEGIN
  SELECT CASE
    WHEN OLD.voided = 1 THEN RAISE(ABORT, 'Financial records are immutable')
    WHEN (
      NEW.id IS NOT OLD.id OR
      NEW.household_id IS NOT OLD.household_id OR
      NEW.kind IS NOT OLD.kind OR
      NEW.date IS NOT OLD.date OR
      NEW.payee IS NOT OLD.payee OR
      NEW.memo IS NOT OLD.memo OR
      NEW.amount IS NOT OLD.amount OR
      NEW.source IS NOT OLD.source OR
      NEW.external_id IS NOT OLD.external_id OR
      NEW.source_account IS NOT OLD.source_account OR
      NEW.original_id IS NOT OLD.original_id OR
      NEW.created_at IS NOT OLD.created_at
    ) THEN RAISE(ABORT, 'Financial records are immutable')
    WHEN EXISTS(
      SELECT 1 FROM reconciliations r
      JOIN entries e ON e.account_id = r.account_id
      WHERE e.transaction_id = OLD.id
        AND r.household_id = OLD.household_id
        AND r.difference = 0
        AND r.date >= OLD.date
    ) THEN RAISE(ABORT, 'Reconciled transaction cannot be voided')
  END;
END;

CREATE TRIGGER protect_reconciled_period BEFORE INSERT ON entries BEGIN
  SELECT CASE
    WHEN EXISTS(
      SELECT 1 FROM reconciliations r
      JOIN transactions t ON t.id = NEW.transaction_id
      WHERE r.household_id = NEW.household_id
        AND r.account_id = NEW.account_id
        AND r.difference = 0
        AND r.date >= t.date
    ) THEN RAISE(ABORT, 'Reconciled periods require current-date adjustments')
  END;
END;

CREATE TRIGGER preserve_category_rule BEFORE UPDATE ON categories BEGIN
  SELECT CASE
    WHEN NEW.rollover IS NOT OLD.rollover OR NEW.household_id IS NOT OLD.household_id
    THEN RAISE(ABORT, 'Create a replacement category for a new rollover rule')
  END;
END;
