CREATE TABLE wealth_assets(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  kind TEXT NOT NULL CHECK(kind IN ('property','vehicle','other_asset','loan','mortgage','other_liability')),
  UNIQUE(household_id, id)
);

CREATE TABLE wealth_valuations(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount BETWEEN 0 AND 9007199254740991),
  FOREIGN KEY(household_id, asset_id) REFERENCES wealth_assets(household_id, id),
  UNIQUE(asset_id, date)
);

CREATE TABLE wealth_portfolios(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  opening_date TEXT NOT NULL,
  opening_cash INTEGER NOT NULL CHECK(opening_cash BETWEEN 0 AND 9007199254740991),
  UNIQUE(household_id, id)
);

CREATE TABLE wealth_instruments(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  UNIQUE(household_id, id)
);

CREATE TABLE wealth_prices(
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  instrument_id TEXT NOT NULL,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount BETWEEN 0 AND 9007199254740991),
  FOREIGN KEY(household_id, instrument_id) REFERENCES wealth_instruments(household_id, id),
  UNIQUE(instrument_id, date)
);

CREATE TABLE wealth_events(
  id TEXT PRIMARY KEY,
  sequence INTEGER NOT NULL,
  household_id TEXT NOT NULL,
  portfolio_id TEXT NOT NULL,
  instrument_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('buy','sell','deposit','withdrawal','dividend','fee')),
  date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 9007199254740991),
  units TEXT NOT NULL DEFAULT '0',
  fees INTEGER NOT NULL DEFAULT 0 CHECK(fees BETWEEN 0 AND 9007199254740991),
  CHECK(
    (kind IN ('buy','sell') AND instrument_id IS NOT NULL AND CAST(units AS REAL) > 0) OR
    (kind NOT IN ('buy','sell') AND instrument_id IS NULL AND CAST(units AS REAL) = 0 AND fees = 0)
  ),
  CHECK(kind <> 'sell' OR amount >= fees),
  FOREIGN KEY(household_id, portfolio_id) REFERENCES wealth_portfolios(household_id, id),
  FOREIGN KEY(household_id, instrument_id) REFERENCES wealth_instruments(household_id, id)
);

CREATE INDEX wealth_events_history ON wealth_events(household_id, portfolio_id, date, sequence);
CREATE INDEX wealth_value_history ON wealth_valuations(household_id, asset_id, date);
CREATE INDEX wealth_price_history ON wealth_prices(household_id, instrument_id, date);

CREATE TRIGGER immutable_wealth_assets_u BEFORE UPDATE ON wealth_assets BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;
CREATE TRIGGER immutable_wealth_assets_d BEFORE DELETE ON wealth_assets BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;

CREATE TRIGGER immutable_wealth_valuations_u BEFORE UPDATE ON wealth_valuations BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;
CREATE TRIGGER immutable_wealth_valuations_d BEFORE DELETE ON wealth_valuations BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;

CREATE TRIGGER immutable_wealth_portfolios_u BEFORE UPDATE ON wealth_portfolios BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;
CREATE TRIGGER immutable_wealth_portfolios_d BEFORE DELETE ON wealth_portfolios BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;

CREATE TRIGGER immutable_wealth_instruments_u BEFORE UPDATE ON wealth_instruments BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;
CREATE TRIGGER immutable_wealth_instruments_d BEFORE DELETE ON wealth_instruments BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;

CREATE TRIGGER immutable_wealth_prices_u BEFORE UPDATE ON wealth_prices BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;
CREATE TRIGGER immutable_wealth_prices_d BEFORE DELETE ON wealth_prices BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;

CREATE TRIGGER immutable_wealth_events_u BEFORE UPDATE ON wealth_events BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;
CREATE TRIGGER immutable_wealth_events_d BEFORE DELETE ON wealth_events BEGIN SELECT RAISE(ABORT, 'Immutable financial record'); END;
