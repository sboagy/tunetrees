/**
 * Select tables for genre refresh and protect pending practice uploads
 * using the generated distinction between catalog and personal replicas.
 */

import { SYNCABLE_TABLES, TABLE_REGISTRY } from "@sync-schema/table-meta";

// A genre change invalidates the catalog, never the complete personal replicas.
export function catalogTables() {
  return SYNCABLE_TABLES.filter((name) => !TABLE_REGISTRY[name].rowSync);
}
export function protectedOutboxTables() {
  return SYNCABLE_TABLES.filter((name) => TABLE_REGISTRY[name].rowSync);
}
