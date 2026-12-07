/**
 * Floripa Code's default data directory.
 *
 * Floripa Code forked from T3 Code and used to share its default home, `~/.t3`.
 * The apps' database migrations diverge at id 61, so whichever app opened the
 * shared `statev2.sqlite` after the other refused to start. Floripa Code now
 * defaults to `~/.floripacode`, and moves its own data out of `~/.t3` once,
 * leaving anything T3 Code wrote there alone.
 *
 * @module floripaHome
 */
// @effect-diagnostics nodeBuiltinImport:off - Runs synchronously before any Effect runtime, in Electron's pre-ready startup too.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

export const FLORIPA_HOME_DIRNAME = ".floripacode";
export const LEGACY_HOME_DIRNAME = ".t3";

// Worktrees stay behind: threads and git record their absolute paths.
const MOVABLE_ENTRIES = ["caches", "tools"] as const;

/** Whether this database was migrated by Floripa Code, not T3 Code. */
function isFloripaDatabase(dbPath: string): boolean {
  if (!NodeFS.existsSync(dbPath)) return false;
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    // Id 61 is the first migration where the two apps differ.
    const row = db
      .prepare("SELECT 1 FROM effect_sql_migrations WHERE migration_id = 61 AND name = ?")
      .get("ThreadEmbeddings");
    return row !== undefined;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

function isLegacyServerRunning(userdataDir: string): boolean {
  try {
    const { pid } = JSON.parse(
      NodeFS.readFileSync(NodePath.join(userdataDir, "server-runtime.json"), "utf8"),
    ) as { pid?: unknown };
    if (typeof pid !== "number" || pid <= 0 || pid === process.pid) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The default home: `~/.floripacode`, unless Floripa Code's data still lives
 * in `~/.t3` because it could not be moved yet. Never writes.
 */
export function resolveDefaultFloripaHome(homeDirectory: string): string {
  const home = NodePath.join(homeDirectory, FLORIPA_HOME_DIRNAME);
  if (NodeFS.existsSync(NodePath.join(home, "userdata"))) return home;
  const legacy = NodePath.join(homeDirectory, LEGACY_HOME_DIRNAME);
  return isFloripaDatabase(NodePath.join(legacy, "userdata", "statev2.sqlite")) ? legacy : home;
}

/**
 * Moves Floripa Code's data from `~/.t3` to `~/.floripacode` when it is there
 * and no server is using it, then returns the default home. Production startup
 * calls this; development and explicit homes never move anything.
 */
export function adoptLegacyFloripaHome(homeDirectory: string): string {
  const legacy = NodePath.join(homeDirectory, LEGACY_HOME_DIRNAME);
  if (resolveDefaultFloripaHome(homeDirectory) !== legacy) {
    return NodePath.join(homeDirectory, FLORIPA_HOME_DIRNAME);
  }
  if (isLegacyServerRunning(NodePath.join(legacy, "userdata"))) return legacy;
  const home = NodePath.join(homeDirectory, FLORIPA_HOME_DIRNAME);
  try {
    NodeFS.mkdirSync(home, { recursive: true });
    NodeFS.renameSync(NodePath.join(legacy, "userdata"), NodePath.join(home, "userdata"));
  } catch {
    // Another volume or a permission problem: keep running from `~/.t3`.
    return legacy;
  }
  for (const entry of MOVABLE_ENTRIES) {
    try {
      NodeFS.renameSync(NodePath.join(legacy, entry), NodePath.join(home, entry));
    } catch {
      // Caches and downloaded tools rebuild themselves.
    }
  }
  return home;
}
