import { type Dialect, MAX, table } from '@modules/cash_management/infrastructure/db/sequelize/migrations/cash-schema'
import type { QueryInterface } from 'sequelize'

/**
 * Correcciones de ventas cobradas y su bitácora. La venta original nunca se modifica: aquí queda quién la pidió, quién la
 * autorizó, el antes y el después, y con qué documentos se hizo. Una corrección aplicada o rechazada no cambia más.
 */
export function saleCorrectionsDDL (d: Dialect, schema: string): string[] {
  const corrections = table(d, schema, 'sale_corrections')
  const events = table(d, schema, 'sale_correction_events')
  const date = d === 'postgres' ? 'TIMESTAMPTZ' : 'TEXT'
  const name = (value: string): string => d === 'sqlite' ? `"${schema}.${value}"` : `"${value}"`
  const signed = (column: string): string => `"${column}" BIGINT CHECK ("${column}" IS NULL OR "${column}" BETWEEN -${MAX} AND ${MAX})`
  const statements = [
    `CREATE TABLE IF NOT EXISTS ${corrections} (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL, "idStore" VARCHAR(36) NOT NULL,
      "saleId" VARCHAR(36) NOT NULL, "saleReference" VARCHAR(100) NOT NULL,
      "kind" VARCHAR(12) NOT NULL CHECK ("kind" IN ('PAYMENT','CONTENT')),
      "status" VARCHAR(12) NOT NULL CHECK ("status" IN ('REQUESTED','APPROVED','APPLIED','REJECTED')),
      "draft" TEXT NOT NULL, "quote" TEXT NOT NULL, "quoteHash" CHAR(64) NOT NULL,
      "reasonCode" VARCHAR(24) NOT NULL, "reason" VARCHAR(1000) NOT NULL,
      "requestedBy" VARCHAR(100) NOT NULL, "requestedAt" ${date} NOT NULL, "sessionId" VARCHAR(36) NOT NULL,
      "approvedBy" VARCHAR(100), "approvedAt" ${date}, "approvalExpiresAt" ${date},
      "rejectedBy" VARCHAR(100), "rejectedAt" ${date}, "rejectReason" VARCHAR(500),
      "appliedBy" VARCHAR(100), "appliedAt" ${date},
      "originalSessionId" VARCHAR(36), "originalPaymentId" VARCHAR(36), "newPaymentId" VARCHAR(36), "refundId" VARCHAR(36),
      "resultSaleId" VARCHAR(36), "resultReference" VARCHAR(100),
      ${signed('cashDeltaMinor')}, ${signed('countExplainedMinor')},
      "idempotencyKey" VARCHAR(100) NOT NULL UNIQUE,
      CHECK ("status" <> 'APPLIED' OR ("approvedBy" IS NOT NULL AND "appliedBy" IS NOT NULL AND "appliedAt" IS NOT NULL)),
      CHECK ("status" <> 'APPROVED' OR ("approvedBy" IS NOT NULL AND "approvalExpiresAt" IS NOT NULL)))`,
    `CREATE TABLE IF NOT EXISTS ${events} (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL, "idStore" VARCHAR(36) NOT NULL,
      "correctionId" VARCHAR(36) NOT NULL REFERENCES ${corrections}("id") ON DELETE RESTRICT,
      "event" VARCHAR(16) NOT NULL CHECK ("event" IN ('REQUESTED','APPROVED','REJECTED','APPLIED')),
      "actorId" VARCHAR(100) NOT NULL, "detail" TEXT, "occurredAt" ${date} NOT NULL)`,
    // Una sola corrección en curso por venta, y una sola versión siguiente: garantizado también por la base.
    `CREATE UNIQUE INDEX IF NOT EXISTS ${name('sale_corrections_open')} ON ${corrections}("saleId") WHERE "status" IN ('REQUESTED','APPROVED')`,
    `CREATE UNIQUE INDEX IF NOT EXISTS ${name('sale_corrections_next_version')} ON ${corrections}("saleId") WHERE "status"='APPLIED' AND "kind"='CONTENT'`,
    `CREATE INDEX IF NOT EXISTS ${name('sale_corrections_recent')} ON ${corrections}("idStore","requestedAt")`,
    `CREATE INDEX IF NOT EXISTS ${name('sale_corrections_result')} ON ${corrections}("resultSaleId")`,
    `CREATE INDEX IF NOT EXISTS ${name('sale_corrections_session')} ON ${corrections}("originalSessionId")`,
    `CREATE INDEX IF NOT EXISTS ${name('sale_correction_events_of')} ON ${events}("correctionId","occurredAt")`
  ]

  if (d === 'sqlite') {
    const guard = (trigger: string, on: string, op: string, when = ''): string =>
      `CREATE TRIGGER IF NOT EXISTS ${name(trigger)} BEFORE ${op} ON ${on} ${when} BEGIN SELECT RAISE(ABORT, 'SALE_CORRECTION_IMMUTABLE'); END`

    return [...statements,
      guard('sale_corrections_no_delete', corrections, 'DELETE'),
      guard('sale_corrections_final', corrections, 'UPDATE', 'WHEN OLD."status" IN (\'APPLIED\',\'REJECTED\')'),
      guard('sale_correction_events_no_update', events, 'UPDATE'),
      guard('sale_correction_events_no_delete', events, 'DELETE')
    ]
  }
  const fn = `"${schema}"."sale_correction_immutable"`

  return [...statements,
    `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'SALE_CORRECTION_IMMUTABLE'; END $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS "sale_corrections_no_delete" ON ${corrections}`,
    `CREATE TRIGGER "sale_corrections_no_delete" BEFORE DELETE ON ${corrections} FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    `DROP TRIGGER IF EXISTS "sale_corrections_final" ON ${corrections}`,
    `CREATE TRIGGER "sale_corrections_final" BEFORE UPDATE ON ${corrections} FOR EACH ROW WHEN (OLD."status" IN ('APPLIED','REJECTED')) EXECUTE FUNCTION ${fn}()`,
    `DROP TRIGGER IF EXISTS "sale_correction_events_immutable" ON ${events}`,
    `CREATE TRIGGER "sale_correction_events_immutable" BEFORE UPDATE OR DELETE ON ${events} FOR EACH ROW EXECUTE FUNCTION ${fn}()`
  ]
}

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const dialect: Dialect = qi.sequelize.getDialect() === 'postgres' ? 'postgres' : 'sqlite'

  for (const statement of saleCorrectionsDDL(dialect, schema)) await qi.sequelize.query(statement)
}

export async function down (): Promise<void> {
  throw new Error('SALE_CORRECTIONS_FORWARD_ONLY: la evidencia de las correcciones no se elimina')
}
