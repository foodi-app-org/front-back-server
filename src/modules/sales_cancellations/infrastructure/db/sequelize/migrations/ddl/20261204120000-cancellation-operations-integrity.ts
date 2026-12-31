import { createHash, randomUUID } from 'node:crypto'
import {
 DataTypes, type QueryInterface, QueryTypes, type Sequelize
} from 'sequelize'

import { isExpectedDdlConflict } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/lock-retry'
import { ensureUniqueIndex, type UniqueIndexSpec } from '../../../../../../../shared/infrastructure/db/sequelize/migrations/unique-index'
import { LogDanger } from '../../../../../../../shared/utils/logger.utils'

const OPERATIONS = 'sale_cancellation_operations'
const EVENTS = 'sale_cancellation_events'

export const ACTIVE_CANCELLATION_INDEX = 'uq_sale_cancellation_active_sale'

/** Columnas de evidencia: conciliación con el proveedor y nota crédito. */
const COLUMNS = {
  providerReference: { type: DataTypes.STRING(200), allowNull: true },
  providerAmountMinor: { type: DataTypes.STRING(30), allowNull: true },
  providerSettledAt: { type: DataTypes.DATE, allowNull: true },
  providerVerifiedBy: { type: DataTypes.STRING(100), allowNull: true },
  providerVerifiedAt: { type: DataTypes.DATE, allowNull: true },
  fiscalIssuedAt: { type: DataTypes.DATE, allowNull: true },
  fiscalIssuedBy: { type: DataTypes.STRING(100), allowNull: true }
} as const

/*
 * Dominios congelados en esta migración (no importados del dominio): una migración ya aplicada no cambia
 * de significado si el código evoluciona; una fase nueva exige una migración nueva que amplíe el CHECK.
 * `cancellation-integrity.migration.test.ts` verifica que coinciden con el dominio actual.
 */
export const MIGRATION_PHASES = ['PREPARED', 'PENDING_EXTERNAL', 'RECORDED_CASH', 'OPERATOR_CONFIRMED', 'PROVIDER_VERIFIED',
  'ORDER_REJECTED', 'NEEDS_REVIEW', 'WITHDRAWN', 'RECOVERY_REQUIRED'] as const
export const MIGRATION_FINAL_PHASES = ['RECORDED_CASH', 'PROVIDER_VERIFIED', 'ORDER_REJECTED', 'WITHDRAWN'] as const
export const MIGRATION_KINDS = ['PAID_REFUND', 'UNPAID_ORDER', 'MANUAL_REVIEW'] as const
export const MIGRATION_FISCAL_STATUSES = ['NOT_EVALUATED', 'NOT_REQUIRED', 'CREDIT_NOTE_PENDING', 'CREDIT_NOTE_ISSUED'] as const
const CREDIT_NOTE_REQUIRED_EVENT = 'SALE_CANCELLATION_CREDIT_NOTE_REQUIRED'
const list = (values: readonly string[]): string => values.map(v => `'${v}'`).join(',')

/**
 * Una sola operación activa (no retirada) por venta. Hoy lo garantiza el código con SELECT bajo el bloqueo
 * de la fila de la orden; el índice lo hace cierto también si un camino nuevo olvida ese bloqueo.
 * Runbook ante `CANCELLATION_DUPLICATE_ACTIVE`: revisar las operaciones listadas con contabilidad, retirar la
 * sobrante con `recoverStuckSaleCancellation` (nunca DELETE) y ejecutar `npm run repair:unique-indexes`.
 */
export const activeCancellationUniqueSpec = (db: Sequelize, schema: string): UniqueIndexSpec => {
  const sqlite = db.getDialect() === 'sqlite'
  const table = sqlite ? `"${schema}.${OPERATIONS}"` : `"${schema}"."${OPERATIONS}"`
  const sqliteName = `${schema}.${ACTIVE_CANCELLATION_INDEX}`

  return {
    schema,
    table: OPERATIONS,
    index: ACTIVE_CANCELLATION_INDEX,
    sqliteName,
    createSql: `CREATE UNIQUE INDEX "${sqlite ? sqliteName : ACTIVE_CANCELLATION_INDEX}" ON ${table} ("idStore","saleId") WHERE "phase" <> 'WITHDRAWN'`,
    duplicatesSql: `SELECT "saleId", COUNT(*) AS "n" FROM ${table} WHERE "phase" <> 'WITHDRAWN'
      GROUP BY "idStore","saleId" HAVING COUNT(*) > 1 ORDER BY "saleId" LIMIT 50`,
    describe: row => `${String(row.saleId)} x${Number(row.n)}`,
    code: 'CANCELLATION_DUPLICATE_ACTIVE'
  }
}

async function tableExists (qi: QueryInterface, schema: string, table: string): Promise<boolean> {
  if (qi.sequelize.getDialect() === 'sqlite') {
    const rows = await qi.sequelize.query<{ name: string }>('SELECT name FROM sqlite_master WHERE type=\'table\' AND name=:name',
      { replacements: { name: `${schema}.${table}` }, type: QueryTypes.SELECT })

    return rows.length > 0
  }
  const rows = await qi.sequelize.query<{ n: string }>('SELECT 1 AS n FROM information_schema.tables WHERE table_schema=:schema AND table_name=:table',
    { replacements: { schema, table }, type: QueryTypes.SELECT })

  return rows.length > 0
}

async function addMissingColumns (qi: QueryInterface, schema: string): Promise<void> {
  const target = { tableName: OPERATIONS, schema }
  const current = await qi.describeTable(target)

  for (const [name, spec] of Object.entries(COLUMNS)) {
    if (!(name in current)) await qi.addColumn(target, name, spec)
  }
}

/** Cierres anteriores a esta migración: la obligación fiscal se hace explícita y se anuncia una sola vez. */
async function backfillFiscal (qi: QueryInterface, schema: string): Promise<void> {
  const sqlite = qi.sequelize.getDialect() === 'sqlite'
  const t = (name: string) => sqlite ? `"${schema}.${name}"` : `"${schema}"."${name}"`
  // Fuera de la transacción: en SQLite una consulta en otra conexión bloquearía la transacción abierta.
  const outbox = await tableExists(qi, schema, 'outbox_events')

  await qi.sequelize.transaction(async transaction => {
    const closed = await qi.sequelize.query<{ id: string; idStore: string; saleId: string; saleReference: string; refundId: string | null }>(
      `SELECT "id","idStore","saleId","saleReference","refundId" FROM ${t(OPERATIONS)}
       WHERE "phase" IN ('RECORDED_CASH','PROVIDER_VERIFIED') AND "fiscalStatus"='NOT_EVALUATED'`,
      { type: QueryTypes.SELECT, transaction })
    const at = new Date().toISOString()

    for (const row of closed) {
      await qi.sequelize.query(`UPDATE ${t(OPERATIONS)} SET "fiscalStatus"='CREDIT_NOTE_PENDING' WHERE "id"=:id AND "fiscalStatus"='NOT_EVALUATED'`,
        { replacements: { id: row.id }, transaction })
      if (outbox) {
        await qi.sequelize.query(`INSERT INTO ${t('outbox_events')} ("eventId","idStore","type","payload","createdAt","publishedAt","attempts")
          VALUES (:id,:store,:type,:payload,:at,NULL,0)`, {
          replacements: {
            id: randomUUID(), store: row.idStore, type: CREDIT_NOTE_REQUIRED_EVENT, at,
            payload: JSON.stringify({ operationId: row.id, saleId: row.saleId, saleReference: row.saleReference, refundId: row.refundId, backfill: true })
          },
          transaction
        })
      }
    }
    await qi.sequelize.query(`UPDATE ${t(OPERATIONS)} SET "fiscalStatus"='NOT_REQUIRED'
      WHERE "phase" IN ('WITHDRAWN','ORDER_REJECTED') AND "fiscalStatus"='NOT_EVALUATED'`, { transaction })
  })
}

/**
 * SQLite no admite ADD CONSTRAINT: los mismos invariantes van como triggers (RAISE ABORT).
 * - fase/tipo/estado fiscal dentro de su dominio;
 * - una fase final no cambia; las operaciones no se borran;
 * - eventos enlazados a una operación existente y de solo inserción.
 */
function sqliteGuards (schema: string): string[] {
  const ops = `"${schema}.${OPERATIONS}"`
  const events = `"${schema}.${EVENTS}"`
  const name = (n: string) => `"${schema}.${n}"`
  const domain = `NEW."phase" NOT IN (${list(MIGRATION_PHASES)}) OR NEW."kind" NOT IN (${list(MIGRATION_KINDS)})
    OR NEW."fiscalStatus" NOT IN (${list(MIGRATION_FISCAL_STATUSES)})`

  return [
    `CREATE TRIGGER IF NOT EXISTS ${name('trg_sco_domain_insert')} BEFORE INSERT ON ${ops}
      WHEN ${domain} BEGIN SELECT RAISE(ABORT, 'CANCELLATION_DOMAIN_INVALID'); END`,
    `CREATE TRIGGER IF NOT EXISTS ${name('trg_sco_domain_update')} BEFORE UPDATE ON ${ops}
      WHEN ${domain} BEGIN SELECT RAISE(ABORT, 'CANCELLATION_DOMAIN_INVALID'); END`,
    `CREATE TRIGGER IF NOT EXISTS ${name('trg_sco_final_phase')} BEFORE UPDATE OF "phase" ON ${ops}
      WHEN OLD."phase" IN (${list(MIGRATION_FINAL_PHASES)}) AND NEW."phase" <> OLD."phase"
      BEGIN SELECT RAISE(ABORT, 'CANCELLATION_FINAL_PHASE_IMMUTABLE'); END`,
    `CREATE TRIGGER IF NOT EXISTS ${name('trg_sco_no_delete')} BEFORE DELETE ON ${ops}
      BEGIN SELECT RAISE(ABORT, 'CANCELLATION_EVIDENCE_IMMUTABLE'); END`,
    `CREATE TRIGGER IF NOT EXISTS ${name('trg_sce_operation_fk')} BEFORE INSERT ON ${events}
      WHEN NOT EXISTS (SELECT 1 FROM ${ops} WHERE "id" = NEW."operationId")
      BEGIN SELECT RAISE(ABORT, 'CANCELLATION_EVENT_ORPHAN'); END`,
    `CREATE TRIGGER IF NOT EXISTS ${name('trg_sce_append_only_update')} BEFORE UPDATE ON ${events}
      BEGIN SELECT RAISE(ABORT, 'CANCELLATION_EVIDENCE_IMMUTABLE'); END`,
    `CREATE TRIGGER IF NOT EXISTS ${name('trg_sce_append_only_delete')} BEFORE DELETE ON ${events}
      BEGIN SELECT RAISE(ABORT, 'CANCELLATION_EVIDENCE_IMMUTABLE'); END`
  ]
}

/** Postgres: CHECK y FK `NOT VALID` + `VALIDATE` (no bloquean escrituras al crearse) y triggers plpgsql. */
function postgresGuards (schema: string): Array<{ sql: string; validate?: string }> {
  const ops = `"${schema}"."${OPERATIONS}"`
  const events = `"${schema}"."${EVENTS}"`
  const fn = (n: string) => `"${schema}"."${n}"`
  const check = (name: string, expr: string) => ({
    sql: `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
      WHERE n.nspname='${schema}' AND c.conname='${name}') THEN
      ALTER TABLE ${ops} ADD CONSTRAINT "${name}" CHECK (${expr}) NOT VALID; END IF; END $$`,
    validate: `ALTER TABLE ${ops} VALIDATE CONSTRAINT "${name}"`
  })

  return [
    check('ck_sco_phase', `"phase" IN (${list(MIGRATION_PHASES)})`),
    check('ck_sco_kind', `"kind" IN (${list(MIGRATION_KINDS)})`),
    check('ck_sco_fiscal_status', `"fiscalStatus" IN (${list(MIGRATION_FISCAL_STATUSES)})`),
    {
      sql: `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
        WHERE n.nspname='${schema}' AND c.conname='fk_sce_operation') THEN
        ALTER TABLE ${events} ADD CONSTRAINT "fk_sce_operation" FOREIGN KEY ("operationId") REFERENCES ${ops}("id")
          ON UPDATE RESTRICT ON DELETE RESTRICT NOT VALID; END IF; END $$`,
      validate: `ALTER TABLE ${events} VALIDATE CONSTRAINT "fk_sce_operation"`
    },
    {
      sql: `CREATE OR REPLACE FUNCTION ${fn('sco_guard')}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'CANCELLATION_EVIDENCE_IMMUTABLE'; END IF;
          IF OLD."phase" IN (${list(MIGRATION_FINAL_PHASES)}) AND NEW."phase" <> OLD."phase" THEN
            RAISE EXCEPTION 'CANCELLATION_FINAL_PHASE_IMMUTABLE';
          END IF;
          RETURN NEW;
        END $$`
    },
    { sql: `DROP TRIGGER IF EXISTS "trg_sco_guard" ON ${ops}` },
    { sql: `CREATE TRIGGER "trg_sco_guard" BEFORE UPDATE OR DELETE ON ${ops} FOR EACH ROW EXECUTE FUNCTION ${fn('sco_guard')}()` },
    {
      sql: `CREATE OR REPLACE FUNCTION ${fn('sce_append_only')}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'CANCELLATION_EVIDENCE_IMMUTABLE'; END $$`
    },
    { sql: `DROP TRIGGER IF EXISTS "trg_sce_append_only" ON ${events}` },
    { sql: `CREATE TRIGGER "trg_sce_append_only" BEFORE UPDATE OR DELETE ON ${events} FOR EACH ROW EXECUTE FUNCTION ${fn('sce_append_only')}()` }
  ]
}

/** Estado de los invariantes del esquema (diagnóstico; no escribe). */
export async function cancellationGuardsMissing (db: Sequelize, schema: string): Promise<string[]> {
  if (!await tableExists(db.getQueryInterface(), schema, OPERATIONS)) return []
  if (db.getDialect() === 'sqlite') {
    const rows = await db.query<{ name: string }>('SELECT name FROM sqlite_master WHERE type=\'trigger\' AND name LIKE :prefix',
      { replacements: { prefix: `${schema}.trg_sc%` }, type: QueryTypes.SELECT })
    const present = new Set(rows.map(r => r.name))

    return ['trg_sco_domain_insert', 'trg_sco_domain_update', 'trg_sco_final_phase', 'trg_sco_no_delete',
      'trg_sce_operation_fk', 'trg_sce_append_only_update', 'trg_sce_append_only_delete']
      .filter(n => !present.has(`${schema}.${n}`))
  }
  const rows = await db.query<{ name: string; valid: boolean }>(`SELECT c.conname AS "name", c.convalidated AS "valid"
    FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname=:schema
      AND c.conname IN ('ck_sco_phase','ck_sco_kind','ck_sco_fiscal_status','fk_sce_operation')`,
  { replacements: { schema }, type: QueryTypes.SELECT })
  const valid = new Set(rows.filter(r => r.valid).map(r => r.name))

  return ['ck_sco_phase', 'ck_sco_kind', 'ck_sco_fiscal_status', 'fk_sce_operation'].filter(n => !valid.has(n))
}

export async function ensureCancellationGuards (db: Sequelize, schema: string): Promise<void> {
  if (db.getDialect() === 'sqlite') {
    for (const sql of sqliteGuards(schema)) await db.query(sql)

    return
  }
  for (const step of postgresGuards(schema)) {
    await db.query(step.sql)
    if (!step.validate) continue
    try {
      await db.query(step.validate)
    } catch (error) {
      // Filas históricas fuera de dominio: la restricción queda NOT VALID (protege lo nuevo) y se reporta.
      LogDanger(`[migration] CANCELLATION_CONSTRAINT_NOT_VALID: ${schema}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/**
 * Integridad de cancelaciones (aditiva e idempotente):
 * 1. columnas de evidencia de proveedor y nota crédito;
 * 2. relleno fiscal de cierres existentes (+ evento outbox);
 * 3. UNIQUE parcial de operación activa por venta;
 * 4. invariantes de dominio, fase final inmutable y eventos append-only.
 */
export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  if (!await tableExists(qi, schema, OPERATIONS)) return
  await addMissingColumns(qi, schema)
  await backfillFiscal(qi, schema)
  try {
    await ensureUniqueIndex(qi.sequelize, activeCancellationUniqueSpec(qi.sequelize, schema), 'migration')
  } catch (error) {
    if (!isExpectedDdlConflict(error)) throw error
    LogDanger(`[migration] CANCELLATION_ACTIVE_INDEX_PENDING: ${schema}: ${error instanceof Error ? error.message : String(error)}. Ejecutar \`npm run repair:unique-indexes -- --schema ${schema}\``)
  }
  await ensureCancellationGuards(qi.sequelize, schema)
  // Varios consumidores leen outbox_events por tipo: índice (type, publishedAt, createdAt).
  if (await tableExists(qi, schema, 'outbox_events')) {
    const outbox = { tableName: 'outbox_events', schema }
    const indexes = await qi.showIndex(outbox) as Array<{ name: string }>
    const name = `outbox_type_pending_${createHash('sha256').update(schema).digest('hex').slice(0, 12)}`

    if (!indexes.some(ix => ix.name === name || ix.name === `${schema}.${name}`)) {
      await qi.addIndex(outbox, ['type', 'publishedAt', 'createdAt'], { name })
    }
  }
}

/** Forward-only: la evidencia comercial y sus garantías no se retiran por rollback. */
export async function down (): Promise<void> {
  throw new Error('CANCELLATION_FORWARD_ONLY: la evidencia comercial no se elimina mediante rollback')
}
