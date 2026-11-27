import { openDb, migrate } from "./db.js";

const db = openDb();
try {
  const applied = migrate(db);
  if (applied.length) {
    console.log("Applied", applied.join(", "));
  } else {
    console.log("Migrations up to date");
  }
} finally {
  db.close();
}
