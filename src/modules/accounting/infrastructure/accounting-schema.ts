import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { CONCEPTS, DEFAULT_ACCOUNTS, DEFAULT_MAPPINGS, normalSide } from '../domain/chart'

export type Dialect = 'sqlite' | 'postgres'

const MAX = '9007199254740991'
const q = (name: string) => `"${name}"`

/**
 * Accounting tables of one tenant. Every statement is idempotent
 * (IF NOT EXISTS), so the same DDL serves new stores (migration) and existing
 * stores (verified on first use).
 */
export function accountingDDL (d: Dialect, schema: string, t: (name: string) => string): string[] {
  const date = d === 'postgres' ? 'TIMESTAMPTZ' : 'TEXT'
  const idx = (name: string) => q(d === 'sqlite' ? `${schema}.${name}` : name)
  const amount = (name: string) =>
    `${q(name)} BIGINT NOT NULL CHECK (${d === 'sqlite' ? `typeof(${q(name)})='integer' AND ` : ''}${q(name)} BETWEEN 0 AND ${MAX})`
  const accounts = t('accounting_accounts')
  const mappings = t('accounting_mappings')
  const entries = t('journal_entries')
  const lines = t('journal_entry_lines')
  const counters = t('accounting_counters')
  return [
    `CREATE TABLE IF NOT EXISTS ${accounts} (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL, "idStore" VARCHAR(36) NOT NULL,
      "code" VARCHAR(20) NOT NULL, "name" VARCHAR(120) NOT NULL,
      "type" VARCHAR(16) NOT NULL CHECK ("type" IN ('ASSET','LIABILITY','EQUITY','INCOME','COST','EXPENSE')),
      "normalSide" VARCHAR(6) NOT NULL CHECK ("normalSide" IN ('DEBIT','CREDIT')),
      "systemKey" VARCHAR(40), "active" BOOLEAN NOT NULL DEFAULT TRUE,
      "createdAt" ${date} NOT NULL, "updatedAt" ${date} NOT NULL,
      UNIQUE ("idStore","code"), UNIQUE ("idStore","systemKey"))`,
    `CREATE TABLE IF NOT EXISTS ${mappings} (
      "idStore" VARCHAR(36) NOT NULL, "concept" VARCHAR(40) NOT NULL,
      "accountId" VARCHAR(36) NOT NULL REFERENCES ${accounts}("id") ON DELETE RESTRICT,
      "updatedAt" ${date} NOT NULL, PRIMARY KEY ("idStore","concept"))`,
    `CREATE TABLE IF NOT EXISTS ${counters} (
      "idStore" VARCHAR(36) PRIMARY KEY NOT NULL,
      "nextNumber" INTEGER NOT NULL CHECK ("nextNumber" > 0))`,
    `CREATE TABLE IF NOT EXISTS ${entries} (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL, "idStore" VARCHAR(36) NOT NULL,
      "number" INTEGER NOT NULL CHECK ("number" > 0),
      "sourceType" VARCHAR(40) NOT NULL, "sourceId" VARCHAR(120) NOT NULL,
      "requestHash" CHAR(64) NOT NULL, "accountingDate" CHAR(10) NOT NULL,
      "description" VARCHAR(300) NOT NULL,
      "currency" CHAR(3) NOT NULL CHECK ("currency"='COP'),
      "status" VARCHAR(16) NOT NULL CHECK ("status" IN ('POSTED')),
      "reversalOf" VARCHAR(36) REFERENCES ${entries}("id") ON DELETE RESTRICT,
      "createdBy" VARCHAR(100) NOT NULL, "createdAt" ${date} NOT NULL, "postedAt" ${date} NOT NULL,
      UNIQUE ("idStore","sourceType","sourceId"), UNIQUE ("idStore","number"), UNIQUE ("reversalOf"))`,
    `CREATE TABLE IF NOT EXISTS ${lines} (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL, "idStore" VARCHAR(36) NOT NULL,
      "entryId" VARCHAR(36) NOT NULL REFERENCES ${entries}("id") ON DELETE RESTRICT,
      "lineNo" INTEGER NOT NULL CHECK ("lineNo" > 0),
      "accountId" VARCHAR(36) NOT NULL REFERENCES ${accounts}("id") ON DELETE RESTRICT,
      ${amount('debitMinor')}, ${amount('creditMinor')},
      "memo" VARCHAR(1000),
      "sessionId" VARCHAR(36), "registerId" VARCHAR(36), "paymentId" VARCHAR(36),
      "movementId" VARCHAR(36), "saleId" VARCHAR(36),
      CHECK (("debitMinor" > 0 AND "creditMinor" = 0) OR ("creditMinor" > 0 AND "debitMinor" = 0)),
      UNIQUE ("entryId","lineNo"))`,
    `CREATE INDEX IF NOT EXISTS ${idx('journal_entries_date')} ON ${entries}("idStore","accountingDate","number")`,
    `CREATE INDEX IF NOT EXISTS ${idx('journal_lines_account')} ON ${lines}("accountId","entryId")`,
    `CREATE INDEX IF NOT EXISTS ${idx('journal_lines_session')} ON ${lines}("sessionId")`,
    ...immutability(d, schema, entries, lines)
  ]
}

/** Posted entries are append-only: corrections are reversals, never edits. */
function immutability (d: Dialect, schema: string, entries: string, lines: string): string[] {
  if (d === 'sqlite') {
    const trigger = (table: string, name: string, op: 'UPDATE' | 'DELETE') =>
      `CREATE TRIGGER IF NOT EXISTS ${q(`${schema}.${name}`)} BEFORE ${op} ON ${table}
       BEGIN SELECT RAISE(ABORT, 'JOURNAL_IMMUTABLE'); END`
    return [
      trigger(entries, 'journal_entries_no_update', 'UPDATE'),
      trigger(entries, 'journal_entries_no_delete', 'DELETE'),
      trigger(lines, 'journal_lines_no_update', 'UPDATE'),
      trigger(lines, 'journal_lines_no_delete', 'DELETE')
    ]
  }
  const fn = `${q(schema)}."journal_immutable"`
  return [
    `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
     BEGIN RAISE EXCEPTION 'JOURNAL_IMMUTABLE'; END $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS "journal_entries_immutable" ON ${entries}`,
    `CREATE TRIGGER "journal_entries_immutable" BEFORE UPDATE OR DELETE ON ${entries} FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    `DROP TRIGGER IF EXISTS "journal_lines_immutable" ON ${lines}`,
    `CREATE TRIGGER "journal_lines_immutable" BEFORE UPDATE OR DELETE ON ${lines} FOR EACH ROW EXECUTE FUNCTION ${fn}()`
  ]
}

/** Seeds the default chart, its concept mappings and the entry counter, only where missing. */
async function seed (tx: TransactionPort, schema: string, newId: () => string): Promise<void> {
  const store = removeTenantPrefix(schema)
  const at = new Date().toISOString()
  const accounts = tx.table('accounting_accounts')
  for (const account of DEFAULT_ACCOUNTS) {
    await tx.exec(
      `INSERT INTO ${accounts} ("id","idStore","code","name","type","normalSide","systemKey","active","createdAt","updatedAt")
       SELECT :id,:store,:code,:name,:type,:side,:key,TRUE,:at,:at
       WHERE NOT EXISTS (SELECT 1 FROM ${accounts} WHERE "idStore"=:store AND "systemKey"=:key)
         AND NOT EXISTS (SELECT 1 FROM ${accounts} WHERE "idStore"=:store AND "code"=:code)`,
      { id: newId(), store, code: account.code, name: account.name, type: account.type, side: normalSide(account.type), key: account.key, at }
    )
  }
  const mappings = tx.table('accounting_mappings')
  for (const concept of CONCEPTS) {
    await tx.exec(
      `INSERT INTO ${mappings} ("idStore","concept","accountId","updatedAt")
       SELECT :store,:concept,a."id",:at FROM ${accounts} a
       WHERE a."idStore"=:store AND a."systemKey"=:key
         AND NOT EXISTS (SELECT 1 FROM ${mappings} WHERE "idStore"=:store AND "concept"=:concept)`,
      { store, concept, key: DEFAULT_MAPPINGS[concept], at }
    )
  }
  const counters = tx.table('accounting_counters')
  await tx.exec(
    `INSERT INTO ${counters} ("idStore","nextNumber") SELECT :store,1
     WHERE NOT EXISTS (SELECT 1 FROM ${counters} WHERE "idStore"=:store)`,
    { store }
  )
}

async function tablesExist (tx: TransactionPort, d: Dialect, schema: string): Promise<boolean> {
  const rows = d === 'sqlite'
    ? await tx.query<{ n: number }>(
      `SELECT COUNT(*) AS "n" FROM sqlite_master WHERE type='table' AND name IN (:a,:b)`,
      { a: `${schema}.journal_entry_lines`, b: `${schema}.accounting_mappings` })
    : await tx.query<{ n: number }>(
      `SELECT COUNT(*) AS "n" FROM information_schema.tables
       WHERE table_schema=:schema AND table_name IN ('journal_entry_lines','accounting_mappings')`,
      { schema })
  return Number(rows[0]?.n ?? 0) === 2
}

/**
 * Creates (if needed) and seeds the accounting tables of a tenant inside the
 * caller's transaction. Deliberately not cached in memory: if the caller's
 * transaction rolls back, the DDL rolls back with it, and the next call must
 * see that. The check costs one or two indexed reads.
 */
export async function ensureAccountingSchema (tx: TransactionPort, d: Dialect, schema: string, newId: () => string): Promise<void> {
  if (!(await tablesExist(tx, d, schema))) {
    for (const sql of accountingDDL(d, schema, tx.table)) await tx.exec(sql)
  }
  const store = removeTenantPrefix(schema)
  const mapped = await tx.query<{ n: number }>(
    `SELECT COUNT(*) AS "n" FROM ${tx.table('accounting_mappings')} WHERE "idStore"=:store`, { store })
  if (Number(mapped[0]?.n ?? 0) < CONCEPTS.length) await seed(tx, schema, newId)
}
