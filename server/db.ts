import "dotenv/config";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, backup, type SQLInputValue } from "node:sqlite";

export function resolveDbPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SQLITE_PATH?.trim()) return env.SQLITE_PATH.trim();
  if (
    env.DATABASE_URL?.trim() &&
    !env.DATABASE_URL.trim().startsWith("postgresql://") &&
    !env.DATABASE_URL.trim().startsWith("postgres://")
  ) {
    return env.DATABASE_URL.trim().replace(/^sqlite:(\/\/)?/, "");
  }
  return "./data/budgey.sqlite";
}

export function openDb(path = resolveDbPath()): DatabaseSync {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  if (path !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
  }
  return db;
}

export function all<T = Record<string, unknown>>(
  db: DatabaseSync,
  sql: string,
  params: SQLInputValue[] = [],
): T[] {
  return db.prepare(sql).all(...params) as T[];
}

export function get<T = Record<string, unknown>>(
  db: DatabaseSync,
  sql: string,
  params: SQLInputValue[] = [],
): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

export function run(
  db: DatabaseSync,
  sql: string,
  params: SQLInputValue[] = [],
) {
  return db.prepare(sql).run(...params);
}

export function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn();
    db.exec("COMMIT;");
    return result;
  } catch (e) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback error if transaction already rolled back by SQLite
    }
    throw e;
  }
}

export function migrate(
  db: DatabaseSync,
  migrationsDir = "migrations",
): string[] {
  const applied: string[] = [];
  inTransaction(db, () => {
    db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));",
    );
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const f of files) {
      const exists = get<{ ok: number }>(
        db,
        "SELECT 1 AS ok FROM schema_migrations WHERE name = ?",
        [f],
      );
      if (!exists) {
        const sql = readFileSync(join(migrationsDir, f), "utf8");
        db.exec(sql);
        run(db, "INSERT INTO schema_migrations(name) VALUES(?)", [f]);
        applied.push(f);
      }
    }
  });
  return applied;
}

export async function exportBackup(db: DatabaseSync, destPath: string) {
  mkdirSync(dirname(destPath), { recursive: true });
  await backup(db, destPath);
}

let sharedDb: DatabaseSync | null = null;
export function getDb(): DatabaseSync {
  if (!sharedDb) sharedDb = openDb();
  return sharedDb;
}
export function closeDb() {
  if (sharedDb) {
    sharedDb.close();
    sharedDb = null;
  }
}
