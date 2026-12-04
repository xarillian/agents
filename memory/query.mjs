import { constants } from "node:sqlite";
import { maskSecrets } from "./mask.mjs";

/**
 * Sessions and events are append-only logs; ad-hoc SQL queries may only insert facts/citations
 * or mark `facts.superseded_by` (plus the resulting FTS5/cache-queue triggers).
 */
const INSERTABLE = new Set(["facts", "fact_sources"]);
const FTS_SHADOW = /^facts_fts(_\w+)?$/;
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
  log.setAuthorizer((action, table, column, _db, trigger) => {
    if (ALLOWED.has(action)) return constants.SQLITE_OK;
    if (action === constants.SQLITE_PRAGMA && READABLE_PRAGMAS.has(table)) return constants.SQLITE_OK;
    if (action === constants.SQLITE_INSERT && INSERTABLE.has(table)) {
      writes = true;
      return constants.SQLITE_OK;
    }
    if (action === constants.SQLITE_UPDATE && table === "facts" && column === "superseded_by") {
      writes = true;
      return constants.SQLITE_OK;
    }
    if (action === constants.SQLITE_INSERT && table === "fact_changes" && trigger === "facts_changed") {
      writes = true;
      return constants.SQLITE_OK;
    }
    if (writes && WRITES.has(action) && FTS_SHADOW.test(table ?? "") && (table !== "facts_fts" || Boolean(trigger))) {
      return constants.SQLITE_OK;
    }
    return constants.SQLITE_DENY;
  });
  const prepared = log.prepare(sql);
  return { prepared, writes };
}
