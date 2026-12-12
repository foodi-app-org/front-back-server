import type { PartitionGroup, PartitionTableNames } from '@shared/infrastructure/persistence/partitioning'

import { saleCostLineTable } from '@modules/inventory_valuation/infrastructure/persistence/sale-cost-line.partition'

import { SALE_INDEX_AMOUNT_COLUMNS, saleIndexAmountSql } from './sale-index-amounts'

/**
 * Light history tables of a sale (ADR-P10, text-id variant): one partition group, so a sale and all
 * its parts always live in the same partition and their foreign keys stay inside it.
 *
 * Rules of the layout:
 *  - Integer keys for rows nobody outside references (extras, optionals, sub-options, tax rows):
 *    children point at their parent by that integer, not by a 36-character text.
 *  - Text UUIDs only where other tables or the API reference them (sale id, line id).
 *  - One instant per sale (`createdAtMs`, UTC milliseconds); children do not repeat it.
 *  - No `idStore`: every table already belongs to one tenant.
 *  - Only what is needed to reproduce, refund, account for and audit a sale: no long description,
 *    image, stock levels or logistic flags of the catalog at sale time.
 *  - State that changes after the sale (status, board column) lives in `sale_index`, not here.
 * Money columns keep the exact decimal representation used today (no float conversion).
 */
export const SALE_HISTORY_GROUP = 'sale_history'

/**
 * Keeps sale_index's amounts equal to the header's: any UPDATE of the header's money columns
 * rewrites them for that sale (its row in this partition), which moves the sale counters by
 * difference (sale-totals.ts). SQLite only; Postgres reads the totals live.
 */
function amountsTrigger ({ self, index, key, dialect, global }: PartitionTableNames): string[] {
  if (dialect !== 'sqlite') return []
  const amounts = saleIndexAmountSql('NEW')
  const name = index('amounts')
  return [
    `DROP TRIGGER IF EXISTS "${name}"`,
    `CREATE TRIGGER "${name}" AFTER UPDATE OF "totalProductsPrice", "discountAmount", "netTotal" ON ${self}
      BEGIN UPDATE ${global('sale_index')} SET ${SALE_INDEX_AMOUNT_COLUMNS.map(c => `"${c}" = ${amounts[c]}`).join(', ')}
        WHERE "saleNo" = NEW."saleNo" AND "partitionKey" = '${key}'; END`
  ]
}

export const saleHistoryGroup: PartitionGroup = {
  name: SALE_HISTORY_GROUP,
  templateVersion: 4,
  tables: [
    {
      name: 'sale',
      create: names => [
        `CREATE TABLE IF NOT EXISTS ${names.self} (
          "saleNo" ${names.serialKey},
          "saleId" VARCHAR(36) NOT NULL UNIQUE,
          "pCodeRef" VARCHAR(100) NOT NULL UNIQUE,
          "shoppingCartRefCode" VARCHAR(100) NOT NULL,
          "clientId" VARCHAR(36),
          "createdAtMs" BIGINT NOT NULL,
          "channel" INTEGER NOT NULL DEFAULT 0,
          "pickUp" INTEGER NOT NULL DEFAULT 0,
          "payId" VARCHAR(36),
          "tableId" VARCHAR(36),
          "tableSessionId" VARCHAR(36),
          "tableNameSnapshot" VARCHAR(100),
          "tableSectionSnapshot" VARCHAR(100),
          "locationUser" VARCHAR(255),
          "totalProductsPrice" DECIMAL(14,2) NOT NULL,
          "discountType" VARCHAR(16),
          "discountValue" INTEGER,
          "discountAmount" DECIMAL(14,2),
          "discountAppliedBy" VARCHAR(36),
          "netTotal" DECIMAL(14,2),
          "valueDelivery" DECIMAL(14,2) NOT NULL DEFAULT 0,
          "tip" DECIMAL(14,2) NOT NULL DEFAULT 0,
          "change" DECIMAL(14,2) NOT NULL DEFAULT 0,
          "taxEngineVersion" INTEGER,
          "taxIncludedTotal" DECIMAL(14,2),
          "taxAddedTotal" DECIMAL(14,2),
          "taxDeliveryTotal" DECIMAL(14,2),
          "taxDeliveryCode" VARCHAR(20)
        )`,
        `CREATE INDEX IF NOT EXISTS "${names.index('created')}" ON ${names.self} ("createdAtMs")`,
        `CREATE INDEX IF NOT EXISTS "${names.index('table')}" ON ${names.self} ("tableId", "createdAtMs")`,
        `CREATE INDEX IF NOT EXISTS "${names.index('cart')}" ON ${names.self} ("shoppingCartRefCode")`,
        ...amountsTrigger(names)
      ],
      // v2: sold units of a sale are read by its cart reference (sales indicators); without this
      // index every line of every quarter was scanned per sale (400 k sales: 17 s for today).
      upgrades: {
        2: ({ self, index }) => [`CREATE INDEX IF NOT EXISTS "${index('cart')}" ON ${self} ("shoppingCartRefCode")`],
        // v3: sale_index carries the sale's amounts (sale-index-amounts.ts) for the transactional
        // sale counters; a change of the header's amounts updates them in the same statement.
        3: names => amountsTrigger(names),
        // v4: only adds the sale_cost_line table to the group; the header is unchanged.
        4: () => []
      }
    },
    {
      name: 'sale_line',
      upgrades: { 2: () => [], 3: () => [], 4: () => [] },
      create: ({ self, sibling, index, serialKey }) => [
        `CREATE TABLE IF NOT EXISTS ${self} (
          "lineNo" ${serialKey},
          "saleNo" BIGINT NOT NULL REFERENCES ${sibling('sale')} ("saleNo") ON DELETE RESTRICT,
          "lineId" VARCHAR(36) NOT NULL UNIQUE,
          "refCodePid" VARCHAR(100),
          "productId" VARCHAR(36) NOT NULL,
          "categoryId" VARCHAR(36),
          "sellerId" VARCHAR(36),
          "name" VARCHAR(255) NOT NULL,
          "code" VARCHAR(100) NOT NULL,
          "barcode" VARCHAR(50),
          "itemType" VARCHAR(10),
          "unitPrice" DECIMAL(14,2) NOT NULL,
          "catalogPrice" DECIMAL(14,2),
          "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),
          "free" SMALLINT NOT NULL DEFAULT 0,
          "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
          "comments" VARCHAR(255),
          "vat" DECIMAL(6,2),
          "taxCode" VARCHAR(20),
          "priceIncludesTax" SMALLINT,
          "taxRate" DECIMAL(7,4),
          "taxIncluded" SMALLINT,
          "taxBase" DECIMAL(14,2),
          "taxAmount" DECIMAL(14,2),
          "taxKind" VARCHAR(10),
          "taxAmountPerUnit" DECIMAL(14,2),
          "eaId" VARCHAR(36),
          "taxFamily" VARCHAR(10),
          "taxDianCode" VARCHAR(4),
          "taxSource" VARCHAR(12)
        )`,
        `CREATE INDEX IF NOT EXISTS "${index('sale')}" ON ${self} ("saleNo")`,
        `CREATE INDEX IF NOT EXISTS "${index('product')}" ON ${self} ("productId")`
      ]
    },
    {
      name: 'sale_line_extra',
      upgrades: { 2: () => [], 3: () => [], 4: () => [] },
      create: ({ self, sibling, index, serialKey }) => [
        `CREATE TABLE IF NOT EXISTS ${self} (
          "extraNo" ${serialKey},
          "lineNo" BIGINT NOT NULL REFERENCES ${sibling('sale_line')} ("lineNo") ON DELETE RESTRICT,
          "extraId" VARCHAR(36) NOT NULL,
          "name" VARCHAR(255) NOT NULL,
          "unitPrice" DECIMAL(14,2) NOT NULL DEFAULT 0,
          "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),
          "required" SMALLINT NOT NULL DEFAULT 0
        )`,
        `CREATE INDEX IF NOT EXISTS "${index('line')}" ON ${self} ("lineNo")`,
        `CREATE INDEX IF NOT EXISTS "${index('extra')}" ON ${self} ("extraId")`
      ]
    },
    {
      name: 'sale_line_optional',
      upgrades: { 2: () => [], 3: () => [], 4: () => [] },
      create: ({ self, sibling, index, serialKey }) => [
        `CREATE TABLE IF NOT EXISTS ${self} (
          "optionalNo" ${serialKey},
          "lineNo" BIGINT NOT NULL REFERENCES ${sibling('sale_line')} ("lineNo") ON DELETE RESTRICT,
          "optionalId" VARCHAR(36) NOT NULL,
          "code" VARCHAR(255),
          "name" VARCHAR(255) NOT NULL,
          "required" SMALLINT NOT NULL DEFAULT 0,
          "maxChoices" INTEGER,
          "minChoices" INTEGER NOT NULL DEFAULT 0
        )`,
        `CREATE INDEX IF NOT EXISTS "${index('line')}" ON ${self} ("lineNo")`
      ]
    },
    {
      name: 'sale_line_sub_optional',
      upgrades: { 2: () => [], 3: () => [], 4: () => [] },
      create: ({ self, sibling, index, serialKey }) => [
        `CREATE TABLE IF NOT EXISTS ${self} (
          "subOptionalNo" ${serialKey},
          "optionalNo" BIGINT NOT NULL REFERENCES ${sibling('sale_line_optional')} ("optionalNo") ON DELETE RESTRICT,
          "subOptionalId" VARCHAR(36) NOT NULL,
          "code" VARCHAR(255) NOT NULL,
          "groupCode" VARCHAR(255) NOT NULL,
          "name" VARCHAR(255) NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS "${index('optional')}" ON ${self} ("optionalNo")`
      ]
    },
    {
      name: 'sale_tax',
      upgrades: { 2: () => [], 3: () => [], 4: () => [] },
      create: ({ self, sibling, index }) => [
        `CREATE TABLE IF NOT EXISTS ${self} (
          "saleNo" BIGINT NOT NULL REFERENCES ${sibling('sale')} ("saleNo") ON DELETE RESTRICT,
          "taxCode" VARCHAR(20) NOT NULL,
          "taxKind" VARCHAR(10) NOT NULL,
          "rate" DECIMAL(7,4) NOT NULL,
          "base" DECIMAL(14,2) NOT NULL,
          "tax" DECIMAL(14,2) NOT NULL,
          "lineCount" INTEGER NOT NULL,
          "eaId" VARCHAR(36),
          "family" VARCHAR(10),
          "dianCode" VARCHAR(4),
          PRIMARY KEY ("saleNo", "taxCode", "taxKind", "rate")
        )`,
        `CREATE INDEX IF NOT EXISTS "${index('code')}" ON ${self} ("taxCode")`
      ]
    },
    {
      name: 'sale_board_history',
      upgrades: { 2: () => [], 3: () => [], 4: () => [] },
      create: ({ self, sibling, index, serialKey }) => [
        `CREATE TABLE IF NOT EXISTS ${self} (
          "moveNo" ${serialKey},
          "saleNo" BIGINT NOT NULL REFERENCES ${sibling('sale')} ("saleNo") ON DELETE RESTRICT,
          "fromStatusId" VARCHAR(36) NOT NULL,
          "toStatusId" VARCHAR(36) NOT NULL,
          "movedBy" VARCHAR(36) NOT NULL,
          "atMs" BIGINT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS "${index('sale')}" ON ${self} ("saleNo", "atMs")`
      ]
    },
    // v4: frozen cost of the units of a sale and of its returns (inventory_valuation), in the sale's partition.
    saleCostLineTable
  ]
}
