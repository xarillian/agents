import { constants } from "node:sqlite";
import { maskSecrets } from "./mask.mjs";

/** Sessions and events are append-only logs; ad-hoc SQL queries may only modify fact tables. */
const WRITABLE = /^(facts|fact_sources|fact_changes|facts_fts(_\w+)?)$/;
/** Allow cascading deletes from `accesses` when deleting a fact, but deny direct inserts or edits. */
const DELETABLE = "accesses";
const WRITES = new Set([constants.SQLITE_INSERT, constants.SQLITE_UPDATE, constants.SQLITE_DELETE]);
const ALLOWED = new Set([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE,
]);
/** FTS5 requires `data_version` during queries; the rest support schema inspection. */
const READABLE_PRAGMAS = new Set(["data_version", "table_info", "table_xinfo", "foreign_key_list", "index_list"]);

export function runQuery(log, sql) {
  log.exec("PRAGMA foreign_keys = ON");
  try {
    let statement = guarded(log, sql);
    if (statement.writes) {
      const [masked] = maskSecrets([sql]);
      if (masked !== sql) statement = guarded(log, masked);
    }
    const { prepared, writes } = statement;
    if (prepared.columns().length > 0) return { rows: prepared.all(), wrote: writes };
    return { changes: Number(prepared.run().changes), wrote: writes };
  } finally {
    log.setAuthorizer(null);
  }
}

function guarded(log, sql) {
  let writes = false;
  log.setAuthorizer((action, table) => {
    if (ALLOWED.has(action)) return constants.SQLITE_OK;
    if (action === constants.SQLITE_PRAGMA && READABLE_PRAGMAS.has(table)) return constants.SQLITE_OK;
    if ((WRITES.has(action) && WRITABLE.test(table ?? "")) || (action === constants.SQLITE_DELETE && table === DELETABLE)) {
      writes = true;
      return constants.SQLITE_OK;
    }
    return constants.SQLITE_DENY;
  });
  const prepared = log.prepare(sql);
  return { prepared, writes };
}
