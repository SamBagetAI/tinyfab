import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brief TEXT NOT NULL,
  station TEXT NOT NULL,
  state TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  station_attempts INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT,
  lease_until TEXT,
  feedback TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  found_in INTEGER REFERENCES tasks(id),
  title TEXT
);
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  station TEXT NOT NULL,
  n INTEGER NOT NULL,
  agent_id TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  outputs_index_json TEXT,
  evidence_json TEXT,
  cost_usd REAL,
  tokens_in INTEGER,
  tokens_out INTEGER
);
CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id),
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  score REAL,
  output TEXT,
  run_by TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  idx INTEGER NOT NULL DEFAULT 0,
  role TEXT,
  lease_until TEXT,
  private_output TEXT
);
CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  station TEXT NOT NULL,
  decision TEXT NOT NULL,
  note TEXT,
  actor TEXT NOT NULL,
  via_agent_id TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id),
  check_id INTEGER,
  cause TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  connected_at TEXT NOT NULL,
  last_seen TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  task_id INTEGER,
  type TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload_json TEXT
);
CREATE INDEX IF NOT EXISTS events_task ON events(task_id, id);
CREATE INDEX IF NOT EXISTS tasks_queue ON tasks(state, station, priority);
CREATE INDEX IF NOT EXISTS attempts_task ON attempts(task_id, station);
CREATE INDEX IF NOT EXISTS checks_attempt ON checks(attempt_id);
CREATE TABLE IF NOT EXISTS factory_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  hash TEXT NOT NULL,
  content TEXT NOT NULL,
  reason TEXT
);
CREATE TABLE IF NOT EXISTS learnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  station TEXT NOT NULL,
  text TEXT NOT NULL,
  norm TEXT NOT NULL,
  state TEXT NOT NULL,
  source TEXT NOT NULL,
  task_id INTEGER NOT NULL REFERENCES tasks(id),
  seen INTEGER NOT NULL DEFAULT 1,
  task_ids_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS learnings_open ON learnings(state, station, norm);
`;

export type Db = DatabaseSync;

/** Opens (and creates) the store. Use ":memory:" in tests. */
export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** How long a read waits when the server is writing or checkpointing, instead of failing with SQLITE_BUSY. */
export const READ_BUSY_TIMEOUT_MS = 2000;

/**
 * Opens an existing store for reading only: no schema changes, never a change to the database file.
 * With no server running, and when `canOpenImmutable()` is true, it also creates no files (no `-wal`,
 * no touched `-shm`). On older Node versions SQLite may create an empty `-wal` and a `-shm` next to it.
 */
export function openDbReadOnly(path: string): Db {
  // A running server keeps the `-wal` file while it has the store open. Without one, nobody else is
  // writing, so open the file as immutable: SQLite then creates no `-wal` and touches no `-shm`.
  const db = (!existsSync(`${path}-wal`) && openImmutable(path)) || new DatabaseSync(path, { readOnly: true });
  // A PRAGMA, not the constructor option, so it works on every Node version with node:sqlite.
  // It changes only this connection, never the file.
  db.exec(`PRAGMA busy_timeout = ${READ_BUSY_TIMEOUT_MS}`);
  return db;
}

let uriSupport: boolean | undefined;

/**
 * Whether this Node can open SQLite `file:` URIs, and so open the store as immutable. Node 22.15 and
 * later can; Node 22.13 and 22.14 take the URI as a plain file name. The probe opens an in-memory
 * database, so it creates no file anywhere. The answer is cached.
 */
export function canOpenImmutable(): boolean {
  if (uriSupport === undefined) {
    try {
      const probe = new DatabaseSync("file::memory:", { readOnly: true });
      try {
        // Without URI support the name is a file in the working folder; only an in-memory database has no file.
        uriSupport = (probe.prepare("PRAGMA database_list").get() as { file: string }).file === "";
      } finally {
        probe.close();
      }
    } catch {
      uriSupport = false;
    }
  }
  return uriSupport;
}

/** Opens the store as an immutable file, or returns null when this Node cannot. */
function openImmutable(path: string): Db | null {
  if (!canOpenImmutable()) return null;
  const url = pathToFileURL(resolve(path));
  url.searchParams.set("immutable", "1");
  let db: Db | undefined;
  try {
    db = new DatabaseSync(url.href, { readOnly: true });
    db.prepare("SELECT 1 FROM tasks LIMIT 1").get();
    return db;
  } catch {
    db?.close();
    return null;
  }
}

/** Adds columns introduced after 0.1 to existing databases. */
function migrate(db: Db) {
  const cols = new Set((db.prepare("PRAGMA table_info(checks)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("idx")) db.exec("ALTER TABLE checks ADD COLUMN idx INTEGER NOT NULL DEFAULT 0");
  if (!cols.has("role")) db.exec("ALTER TABLE checks ADD COLUMN role TEXT");
  if (!cols.has("lease_until")) db.exec("ALTER TABLE checks ADD COLUMN lease_until TEXT");
  if (!cols.has("private_output")) db.exec("ALTER TABLE checks ADD COLUMN private_output TEXT");
  if (!cols.has("claimed_at")) db.exec("ALTER TABLE checks ADD COLUMN claimed_at TEXT");
  if (!cols.has("measured_usd")) db.exec("ALTER TABLE checks ADD COLUMN measured_usd REAL");
  if (!cols.has("measured_tokens_json")) db.exec("ALTER TABLE checks ADD COLUMN measured_tokens_json TEXT");
  if (!cols.has("measured_note")) db.exec("ALTER TABLE checks ADD COLUMN measured_note TEXT");
  const taskCols = new Set((db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name));
  if (!taskCols.has("found_in")) db.exec("ALTER TABLE tasks ADD COLUMN found_in INTEGER REFERENCES tasks(id)");
  if (!taskCols.has("title")) db.exec("ALTER TABLE tasks ADD COLUMN title TEXT");
  const agentCols = new Set((db.prepare("PRAGMA table_info(agents)").all() as { name: string }[]).map((c) => c.name));
  if (!agentCols.has("client_session")) db.exec("ALTER TABLE agents ADD COLUMN client_session TEXT");
  const attemptCols = new Set((db.prepare("PRAGMA table_info(attempts)").all() as { name: string }[]).map((c) => c.name));
  if (!attemptCols.has("measured_usd")) db.exec("ALTER TABLE attempts ADD COLUMN measured_usd REAL");
  if (!attemptCols.has("measured_tokens_json")) db.exec("ALTER TABLE attempts ADD COLUMN measured_tokens_json TEXT");
  if (!attemptCols.has("measured_note")) db.exec("ALTER TABLE attempts ADD COLUMN measured_note TEXT");
}
