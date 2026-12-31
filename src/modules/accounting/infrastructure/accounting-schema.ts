import { removeTenantPrefix } from '@shared/utils/tenant.utils'

import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import {
 BASE_CONCEPTS, type Concept,
DEFAULT_ACCOUNTS, DEFAULT_MAPPINGS, normalSide, PURCHASE_CONCEPTS, VALUATION_CONCEPTS
} from '../domain/chart'
import { AccountingError } from '../domain/journal'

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
      "movementId" VARCHAR(36), "saleId" VARCHAR(36), "thirdPartyId" VARCHAR(36),
      CHECK (("debitMinor" > 0 AND "creditMinor" = 0) OR ("creditMinor" > 0 AND "debitMinor" = 0)),
      UNIQUE ("entryId","lineNo"))`,
    // R7.10: bitácora de cambios de mapeo (anterior, nuevo, actor, motivo). También delimita las cuentas
    // que tuvo cada concepto: los saldos por concepto suman la cuenta vigente y las anteriores.
    `CREATE TABLE IF NOT EXISTS ${t('accounting_mapping_changes')} (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL, "idStore" VARCHAR(36) NOT NULL, "concept" VARCHAR(40) NOT NULL,
      "previousAccountId" VARCHAR(36) REFERENCES ${accounts}("id") ON DELETE RESTRICT,
      "nextAccountId" VARCHAR(36) NOT NULL REFERENCES ${accounts}("id") ON DELETE RESTRICT,
      "actorId" VARCHAR(100) NOT NULL, "reason" VARCHAR(500) NOT NULL, "createdAt" ${date} NOT NULL)`,
    ...accountingLookupIndexes(d, schema, t),
    ...immutability(d, schema, entries, lines)
  ]
}

/**
 * Lookup indexes of the journal (idempotent). Also applied to existing tenants by
 * `maintenance:read-rollups`: the DDL above only runs when the tables are created.
 */
export function accountingLookupIndexes (d: Dialect, schema: string, t: (name: string) => string): string[] {
  const idx = (name: string) => q(d === 'sqlite' ? `${schema}.${name}` : name)
  const entries = t('journal_entries')
  const lines = t('journal_entry_lines')

  return [
    `CREATE INDEX IF NOT EXISTS ${idx('journal_entries_date')} ON ${entries}("idStore","accountingDate","number")`,
    `CREATE INDEX IF NOT EXISTS ${idx('journal_lines_account')} ON ${lines}("accountId","entryId")`,
    `CREATE INDEX IF NOT EXISTS ${idx('journal_lines_session')} ON ${lines}("sessionId")`,
    // Journal of one sale (saleReference) and of one source document (sourceId without its type).
    `CREATE INDEX IF NOT EXISTS ${idx('journal_lines_sale')} ON ${lines}("saleId")`,
    `CREATE INDEX IF NOT EXISTS ${idx('journal_entries_source')} ON ${entries}("idStore","sourceId")`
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

/** Código PUC preferido; ocupado → `<código>95`, luego `<código>01`…`<código>99`. */
function freeCode (preferred: string, taken: ReadonlySet<string>): string {
  const candidates = [preferred, `${preferred}95`, ...Array.from({ length: 99 }, (_, i) => `${preferred}${String(i + 1).padStart(2, '0')}`)]
  const code = candidates.find(candidate => !taken.has(candidate))

  if (!code) throw new AccountingError('ACCOUNTING_CODE_UNAVAILABLE', `No hay un código libre para la cuenta ${preferred}`)

  return code
}

/** Seeds the default chart, its concept mappings and the entry counter, only where missing. */
async function seed (tx: TransactionPort, schema: string, newId: () => string): Promise<void> {
  const store = removeTenantPrefix(schema)
  const at = new Date().toISOString()
  const accounts = tx.table('accounting_accounts')
  const existing = await tx.query<{ code: string; systemKey: string | null }>(
    `SELECT "code","systemKey" FROM ${accounts} WHERE "idStore"=:store`, { store })
  const taken = new Set(existing.map(row => String(row.code)))
  const keyed = new Set(existing.map(row => row.systemKey).filter(Boolean))
  const missingKeys: string[] = []

  for (const account of DEFAULT_ACCOUNTS) {
    if (keyed.has(account.key)) continue
    // H9: si el código ya lo usa otra cuenta del comercio (sin esta systemKey), la cuenta del sistema
    // toma un subcódigo libre; si no, su concepto quedaría sin mapeo y el seed se repetiría sin fin.
    const code = freeCode(account.code, taken)

    await tx.exec(
      `INSERT INTO ${accounts} ("id","idStore","code","name","type","normalSide","systemKey","active","createdAt","updatedAt")
       SELECT :id,:store,:code,:name,:type,:side,:key,TRUE,:at,:at
       WHERE NOT EXISTS (SELECT 1 FROM ${accounts} WHERE "idStore"=:store AND "systemKey"=:key)
         AND NOT EXISTS (SELECT 1 FROM ${accounts} WHERE "idStore"=:store AND "code"=:code)
       ON CONFLICT DO NOTHING`,
      { id: newId(), store, code, name: account.name, type: account.type, side: normalSide(account.type), key: account.key, at }
    )
    taken.add(code)
    missingKeys.push(account.key)
  }
  // Both unique keys (code and systemKey) can encounter the same concurrent insert.
  // The seed only succeeded if every expected system account now exists.
  if (missingKeys.length > 0) {
    const restored = await tx.query<{ systemKey: string }>(
      `SELECT "systemKey" FROM ${accounts} WHERE "idStore"=:store AND "systemKey" IN (:missingKeys)`, { store, missingKeys })

    if (restored.length !== missingKeys.length) {
      throw new AccountingError('ACCOUNTING_ACCOUNT_SEED_CONFLICT', 'No se pudo completar el plan contable de la tienda')
    }
  }
  const mappings = tx.table('accounting_mappings')

  for (const concept of BASE_CONCEPTS) {
    await tx.exec(
      `INSERT INTO ${mappings} ("idStore","concept","accountId","updatedAt")
       SELECT :store,:concept,a."id",:at FROM ${accounts} a
       WHERE a."idStore"=:store AND a."systemKey"=:key
         AND NOT EXISTS (SELECT 1 FROM ${mappings} WHERE "idStore"=:store AND "concept"=:concept)
       ON CONFLICT ("idStore","concept") DO NOTHING`,
      { store, concept, key: DEFAULT_MAPPINGS[concept], at }
    )
  }
  const counters = tx.table('accounting_counters')

  await tx.exec(
    `INSERT INTO ${counters} ("idStore","nextNumber") SELECT :store,1
     WHERE NOT EXISTS (SELECT 1 FROM ${counters} WHERE "idStore"=:store)
     ON CONFLICT ("idStore") DO NOTHING`,
    { store }
  )
}

/** Leave default accounts with existing or historical owners available to those owners only. */
export async function seedValuationMappings (tx: TransactionPort, store: string): Promise<void> {
  await seedOwnedMappings(tx, store, VALUATION_CONCEPTS)
}

/**
 * Maps each concept to its default account only when neither the concept nor the account is mapped, now or in
 * the mapping history, to something else: an existing store keeps its chart, and an account never ends up
 * carrying two concepts. A concept left unmapped fails where it is posted, never silently.
 */
async function seedOwnedMappings (tx: TransactionPort, store: string, concepts: readonly Concept[]): Promise<void> {
  const accounts = tx.table('accounting_accounts')
  const mappings = tx.table('accounting_mappings')
  const changes = tx.table('accounting_mapping_changes')
  const at = new Date().toISOString()

  for (const concept of concepts) {
    await tx.exec(
      `INSERT INTO ${mappings} ("idStore","concept","accountId","updatedAt")
       SELECT :store,:concept,a."id",:at FROM ${accounts} a
       WHERE a."idStore"=:store AND a."systemKey"=:key AND a."active"=TRUE
         AND NOT EXISTS (SELECT 1 FROM ${mappings} WHERE "idStore"=:store AND ("concept"=:concept OR "accountId"=a."id"))
         AND NOT EXISTS (SELECT 1 FROM ${changes} WHERE "idStore"=:store AND "concept"<>:concept
           AND ("previousAccountId"=a."id" OR "nextAccountId"=a."id"))
       ON CONFLICT ("idStore","concept") DO NOTHING`,
      { store, concept, key: DEFAULT_MAPPINGS[concept], at }
    )
  }
}

async function tablesExist (tx: TransactionPort, d: Dialect, schema: string): Promise<boolean> {
  const rows = d === 'sqlite'
    ? await tx.query<{ n: number }>(
      'SELECT COUNT(*) AS "n" FROM sqlite_master WHERE type=\'table\' AND name IN (:a,:b,:c)',
      { a: `${schema}.journal_entry_lines`, b: `${schema}.accounting_mappings`, c: `${schema}.accounting_mapping_changes` })
    : await tx.query<{ n: number }>(
      `SELECT COUNT(*) AS "n" FROM information_schema.tables
       WHERE table_schema=:schema AND table_name IN ('journal_entry_lines','accounting_mappings','accounting_mapping_changes')`,
      { schema })

  // Tenants anteriores a R7.10 no tienen la bitácora: todo el DDL es idempotente y se vuelve a aplicar.
  return Number(rows[0]?.n ?? 0) === 3
}

/**
 * Creates (if needed) and seeds the accounting tables of a tenant inside the
 * caller's transaction. Deliberately not cached in memory: if the caller's
 * transaction rolls back, the DDL rolls back with it, and the next call must
 * see that. The check costs one or two indexed reads.
 */
export async function ensureAccountingSchema (tx: TransactionPort, d: Dialect, schema: string, newId: () => string, options: { seedValuation?: boolean } = {}): Promise<void> {
  const createTables = !(await tablesExist(tx, d, schema))

  if (createTables) {
    for (const sql of accountingDDL(d, schema, tx.table)) await tx.exec(sql)
  }
  const store = removeTenantPrefix(schema)
  const mapped = await tx.query<{ n: number }>(
    `SELECT COUNT(*) AS "n" FROM ${tx.table('accounting_mappings')} WHERE "idStore"=:store AND "concept" IN (:concepts)`,
    { store, concepts: [...BASE_CONCEPTS] })

  if (Number(mapped[0]?.n ?? 0) < BASE_CONCEPTS.length) await seed(tx, schema, newId)
  if (createTables && options.seedValuation !== false) await seedValuationMappings(tx, store)
  // Compras (roadmap 07 F1): también en comercios existentes. One indexed count when already seeded.
  const purchases = await tx.query<{ n: number }>(
    `SELECT COUNT(*) AS "n" FROM ${tx.table('accounting_mappings')} WHERE "idStore"=:store AND "concept" IN (:concepts)`,
    { store, concepts: [...PURCHASE_CONCEPTS] })

  if (Number(purchases[0]?.n ?? 0) < PURCHASE_CONCEPTS.length) {
    await seed(tx, schema, newId)
    await seedOwnedMappings(tx, store, PURCHASE_CONCEPTS)
  }
}
