import { createHash } from 'node:crypto'

import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * R2.07 (DAT-9/SEC-6/PRF-9): historial por tenant de los cambios de `taxCode`/`priceIncludesTax`
 * del producto (anterior, nuevo, actor, origen). Se escribe en la misma transacción que el producto.
 * Aditiva e idempotente: si la tabla existe no hace nada. Forward-only: la evidencia no se borra.
 */
export const PRODUCT_TAX_CHANGES_TABLE = 'product_tax_changes'

const exists = async (qi: QueryInterface, table: { tableName: string, schema: string }): Promise<boolean> => {
  try {
    await qi.describeTable(table)

    return true
  } catch {
    return false
  }
}

export async function up (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  const table = { tableName: PRODUCT_TAX_CHANGES_TABLE, schema: schemaName }
  const ix = `ptc_${createHash('sha256').update(schemaName).digest('hex').slice(0, 12)}_by_product`

  if (!(await exists(qi, table))) {
    await qi.createTable(table, {
      id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      pId: { type: DataTypes.STRING(36), allowNull: false },
      field: { type: DataTypes.STRING(32), allowNull: false },
      previousValue: { type: DataTypes.STRING(32), allowNull: true },
      nextValue: { type: DataTypes.STRING(32), allowNull: true },
      actorId: { type: DataTypes.STRING(100), allowNull: true },
      source: { type: DataTypes.STRING(16), allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false }
    })
  }
  // Repara una ejecución caída entre createTable y addIndex: el índice se crea si falta.
  const indexes = await qi.showIndex(table) as Array<{ name?: string }>

  if (!indexes.some(index => index?.name === ix)) {
    await qi.addIndex(table, ['pId', 'createdAt'], { name: ix })
  }
}

export async function down (): Promise<void> {
  throw new Error('PRODUCT_TAX_CHANGES_FORWARD_ONLY: el historial fiscal no se elimina mediante rollback')
}
