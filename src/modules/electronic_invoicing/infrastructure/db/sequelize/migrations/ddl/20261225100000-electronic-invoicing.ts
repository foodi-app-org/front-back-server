import { createHash } from 'node:crypto'

import type { QueryInterface } from 'sequelize'

import { FISCAL_TABLES } from '../../models/sequelize-fiscal.models'

/**
 * Facturación electrónica: tablas nuevas, por comercio e idempotentes. No toca ventas, devoluciones ni contabilidad.
 * Sin filas el módulo está apagado. Los índices únicos son la última barrera contra un consecutivo o código repetido.
 */
export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  // En SQLite los nombres de índice son globales al archivo: llevan la huella del comercio.
  const prefix = `fis_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}`
  const table = (name: string): string => qi.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`

  await qi.sequelize.transaction(async transaction => {
    for (const [tableName, , columns] of FISCAL_TABLES) await qi.createTable({ schema: schemaName, tableName }, { ...columns }, { transaction })
    const index = async (on: string, name: string, columns: string, unique = false, where = ''): Promise<void> => {
      await qi.sequelize.query(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS "${prefix}_${name}" ON ${table(on)} (${columns})${where}`, { transaction })
    }

    await index('fiscal_intents', 'intent_source', '"sourceKind", "sourceId"', true)
    await index('fiscal_intents', 'intent_due', '"status", "nextAttemptAtMs"')
    await index('fiscal_intents', 'intent_reference', '"reference"')
    await index('fiscal_documents', 'doc_source', '"sourceKind", "sourceId"')
    await index('fiscal_documents', 'doc_original', '"originalId"')
    await index('fiscal_documents', 'doc_intent', '"intentId", "revision"', true)
    await index('fiscal_documents', 'doc_number', '"environment", "docType", "fullNumber"', true)
    await index('fiscal_documents', 'doc_code', '"code"', true)
    await index('fiscal_documents', 'doc_due', '"status", "nextAttemptAtMs"')
    await index('fiscal_documents', 'doc_sale', '"saleId"')
    await index('fiscal_documents', 'doc_issued', '"issuedAtMs", "id"')
    await index('fiscal_transmissions', 'tx_doc', '"documentId", "startedAtMs"')
    await index('fiscal_deliveries', 'delivery_doc', '"documentId", "createdAtMs"')
    await index('fiscal_deliveries', 'delivery_auto', '"documentId"', true, ' WHERE "source" = \'AUTO\'')
    await index('fiscal_deliveries', 'delivery_state', '"source", "status", "createdAtMs"')
    await index('fiscal_deliveries', 'delivery_retry', '"nextAttemptAtMs"', false, ' WHERE "nextAttemptAtMs" IS NOT NULL')
    await index('fiscal_documents', 'doc_accepted', '"acceptedAtMs"')
    await index('fiscal_ranges', 'range_key', '"environment", "docType", "resolution", "prefix", "fromNumber"', true, ' WHERE "active"')
  })
}

export async function down (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const [[{ issued }]] = await qi.sequelize.query(`SELECT COUNT(*) AS "issued" FROM ${qi.sequelize.getDialect() === 'postgres' ? `"${schemaName}"."fiscal_documents"` : `"${schemaName}.fiscal_documents"`}`) as unknown as [[{ issued: number | string }]]

  // Los documentos expedidos deben conservarse (art. 632 ET y 46 Ley 962/2005): revertir no puede borrarlos.
  if (Number(issued) > 0) throw new Error('Hay documentos fiscales expedidos: la reversión los borraría')
  for (const [tableName] of [...FISCAL_TABLES].reverse()) await qi.dropTable({ schema: schemaName, tableName })
}
