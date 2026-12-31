import { type Dialect, table } from '@modules/cash_management/infrastructure/db/sequelize/migrations/cash-schema'
import type { QueryInterface } from 'sequelize'

/** Lo que vio y firmó cada persona: no cambia en ningún estado. */
const EVIDENCE = ['id', 'idStore', 'saleId', 'saleReference', 'kind', 'draft', 'quote', 'quoteHash', 'reasonCode', 'reason', 'requestedBy', 'requestedAt', 'sessionId', 'originalSessionId', 'originalPaymentId', 'soldBy', 'idempotencyKey']

/**
 * La base también exige el recorrido: nace solicitada, solo se aplica lo que estaba autorizado (con la misma autorización) y
 * la evidencia queda fija desde el principio. `soldBy`: quien cobró la venta la primera vez.
 */
export function freezeCorrectionsDDL (d: Dialect, schema: string): string[] {
  const corrections = table(d, schema, 'sale_corrections')
  const name = (value: string): string => d === 'sqlite' ? `"${schema}.${value}"` : `"${value}"`
  const differs = (column: string): string => d === 'sqlite' ? `NEW."${column}" IS NOT OLD."${column}"` : `NEW."${column}" IS DISTINCT FROM OLD."${column}"`
  const changed = `${EVIDENCE.map(differs).join(' OR ')} OR (NEW."status"='APPLIED' AND (OLD."status"<>'APPROVED' OR ${differs('approvedBy')} OR ${differs('approvedAt')}))`
  const born = 'NEW."status"<>\'REQUESTED\' OR NEW."approvedBy" IS NOT NULL OR NEW."appliedBy" IS NOT NULL'

  if (d === 'sqlite') {
    const abort = 'BEGIN SELECT RAISE(ABORT, \'SALE_CORRECTION_IMMUTABLE\'); END'

    return [
      `DROP TRIGGER IF EXISTS ${name('sale_corrections_evidence')}`,
      `CREATE TRIGGER ${name('sale_corrections_evidence')} BEFORE UPDATE ON ${corrections} WHEN ${changed} ${abort}`,
      `DROP TRIGGER IF EXISTS ${name('sale_corrections_born')}`,
      `CREATE TRIGGER ${name('sale_corrections_born')} BEFORE INSERT ON ${corrections} WHEN ${born} ${abort}`
    ]
  }
  const fn = `"${schema}"."sale_correction_immutable"`

  return [
    `DROP TRIGGER IF EXISTS "sale_corrections_evidence" ON ${corrections}`,
    `CREATE TRIGGER "sale_corrections_evidence" BEFORE UPDATE ON ${corrections} FOR EACH ROW WHEN (${changed}) EXECUTE FUNCTION ${fn}()`,
    `DROP TRIGGER IF EXISTS "sale_corrections_born" ON ${corrections}`,
    `CREATE TRIGGER "sale_corrections_born" BEFORE INSERT ON ${corrections} FOR EACH ROW WHEN (${born}) EXECUTE FUNCTION ${fn}()`
  ]
}

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  const dialect: Dialect = qi.sequelize.getDialect() === 'postgres' ? 'postgres' : 'sqlite'
  const corrections = table(dialect, schema, 'sale_corrections')
  const present = dialect === 'postgres'
    ? (await qi.sequelize.query('SELECT 1 FROM information_schema.columns WHERE table_schema=:schema AND table_name=\'sale_corrections\' AND column_name=\'soldBy\'', { replacements: { schema } }))[0].length > 0
    : ((await qi.sequelize.query(`PRAGMA table_info(${corrections})`))[0] as Array<{ name: string }>).some(column => column.name === 'soldBy')

  if (!present) await qi.sequelize.query(`ALTER TABLE ${corrections} ADD COLUMN "soldBy" VARCHAR(100)`)
  for (const statement of freezeCorrectionsDDL(dialect, schema)) await qi.sequelize.query(statement)
}

export async function down (): Promise<void> {
  throw new Error('SALE_CORRECTIONS_FORWARD_ONLY: la evidencia de las correcciones no se elimina')
}
