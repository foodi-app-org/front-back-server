import type { PartitionedTable, PartitionTableNames } from '@shared/infrastructure/persistence/partitioning'

/**
 * Frozen cost of every unit leaving (SALE) or coming back (RETURN) through a sale, as a logical
 * table of the `sale_history` group (template v4). A row lives in the partition of the ORIGINAL
 * sale (ADR-P2): a refund confirmed months later is stored next to the sale it reverses, while the
 * period where it counts is `recognizedAtMs` (sale: the sale's instant; return: its confirmation).
 *
 * Rules: `costMinor` NULL = unknown cost (never 0); rows are immutable; no foreign key to `sale`
 * (a return of a sale without snapshot, or a row whose sale is not indexed, is still kept).
 * `categoryId` is the category the sold line had (the dish's for a recipe ingredient); null when
 * the catalog had none.
 */
export const SALE_COST_LINE = 'sale_cost_line'
export const SALE_COST_DIRTY = 'sale_cost_rollup_dirty'

/** Same slot as the sale rollup (SALE_SLOT_MS); duplicated here to keep this file free of imports from status_order, asserted equal in tests. */
export const COST_SLOT_MS = 15 * 60 * 1000

/**
 * Marks the 15-minute slot of `recognizedAtMs` dirty (revision bumped) in the same statement that
 * changes a row, so no write path can skip it. SQLite only; Postgres has no partitioned costs.
 * The dirty table is created here too so a partition never exists with triggers pointing nowhere.
 */
function dirtyTriggers ({ self, index, dialect, global }: PartitionTableNames): string[] {
  if (dialect !== 'sqlite') return []
  const dirty = global(SALE_COST_DIRTY)
  const mark = (row: 'NEW' | 'OLD'): string =>
    `INSERT INTO ${dirty} ("slot", "rev") VALUES (CAST(${row}."recognizedAtMs" / ${COST_SLOT_MS} AS INTEGER), 1) ON CONFLICT ("slot") DO UPDATE SET "rev" = "rev" + 1;`
  const name = (suffix: string): string => index(suffix)

  return [
    `CREATE TABLE IF NOT EXISTS ${dirty} ("slot" INTEGER NOT NULL PRIMARY KEY, "rev" INTEGER NOT NULL DEFAULT 1)`,
    `DROP TRIGGER IF EXISTS "${name('dins')}"`,
    `DROP TRIGGER IF EXISTS "${name('dupd')}"`,
    `DROP TRIGGER IF EXISTS "${name('ddel')}"`,
    `CREATE TRIGGER "${name('dins')}" AFTER INSERT ON ${self} BEGIN ${mark('NEW')} END`,
    `CREATE TRIGGER "${name('dupd')}" AFTER UPDATE ON ${self} BEGIN ${mark('OLD')} ${mark('NEW')} END`,
    `CREATE TRIGGER "${name('ddel')}" AFTER DELETE ON ${self} BEGIN ${mark('OLD')} END`
  ]
}

export const saleCostLineTable: PartitionedTable = {
  name: SALE_COST_LINE,
  // A partition created before v4 gets this table the first time it is written (PartitionRouter.forWrite
  // creates the tables a partition lacks) or when the data migration ensures it; nothing to alter in place.
  upgrades: { 2: () => [], 3: () => [], 4: () => [] },
  create: names => [
    `CREATE TABLE IF NOT EXISTS ${names.self} (
      "costNo" ${names.serialKey},
      "saleId" VARCHAR(36),
      "saleRef" VARCHAR(100) NOT NULL,
      "kind" VARCHAR(6) NOT NULL CHECK ("kind" IN ('SALE', 'RETURN')),
      "docRef" VARCHAR(100),
      "unitType" VARCHAR(10) NOT NULL,
      "unitId" VARCHAR(36) NOT NULL,
      "sourceUnitId" VARCHAR(36),
      "categoryId" VARCHAR(36),
      "qty" INTEGER NOT NULL CHECK ("qty" > 0),
      "costMinor" BIGINT,
      "costSource" VARCHAR(12) NOT NULL,
      "createdAtMs" BIGINT NOT NULL,
      "recognizedAtMs" BIGINT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS "${names.index('sale')}" ON ${names.self} ("saleId", "unitType", "unitId")`,
    `CREATE INDEX IF NOT EXISTS "${names.index('ref')}" ON ${names.self} ("saleRef", "kind")`,
    `CREATE INDEX IF NOT EXISTS "${names.index('rec')}" ON ${names.self} ("recognizedAtMs", "kind")`,
    `CREATE INDEX IF NOT EXISTS "${names.index('unit')}" ON ${names.self} ("unitType", "unitId", "recognizedAtMs")`,
    ...dirtyTriggers(names)
  ]
}
