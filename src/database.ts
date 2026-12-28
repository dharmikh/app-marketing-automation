import { DatabaseSync } from 'node:sqlite';

/** Append new migrations; never edit one that has already been released. */
const MIGRATIONS = [
  `CREATE TABLE apps (
     id INTEGER PRIMARY KEY,
     repo_url TEXT NOT NULL UNIQUE,
     name TEXT,
     last_commit TEXT,
     created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
   ) STRICT;
   CREATE TABLE jobs (
     id INTEGER PRIMARY KEY,
     app_id INTEGER REFERENCES apps(id),
     kind TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
     attempts INTEGER NOT NULL DEFAULT 0,
     error TEXT,
     created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
   ) STRICT;
   CREATE TABLE content_items (
     id INTEGER PRIMARY KEY,
     app_id INTEGER NOT NULL REFERENCES apps(id),
     kind TEXT NOT NULL,
     fingerprint TEXT NOT NULL,
     details TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details)),
     created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
     UNIQUE (app_id, fingerprint)
   ) STRICT;
   CREATE TABLE costs (
     id INTEGER PRIMARY KEY,
     job_id INTEGER REFERENCES jobs(id),
     provider TEXT NOT NULL,
     usd REAL NOT NULL CHECK (usd >= 0),
     created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
   ) STRICT;`,
  `ALTER TABLE apps ADD COLUMN branch TEXT;
   ALTER TABLE apps ADD COLUMN is_private INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE apps ADD COLUMN checked_at TEXT;`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    const { user_version: current } = db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (current > SCHEMA_VERSION) throw new Error(`Database version ${current} is newer than this program`);
    for (let v = current; v < SCHEMA_VERSION; v++) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(MIGRATIONS[v]!);
        db.exec(`PRAGMA user_version = ${v + 1}`);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
