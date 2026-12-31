import { DataTypes, type QueryInterface } from 'sequelize'

/**
 * D6: schemas de tenant cuyo DROP falló DESPUÉS de borrar la tienda (la parte pública ya se confirmó).
 * Registro consultable para reintentar el borrado; una fila por tenant (upsert por tenantName).
 * Aditiva e idempotente: crea la tabla y el índice único solo si faltan.
 */
export const PENDING_SCHEMA_DROPS_TABLE = 'pending_schema_drops'
const UNIQUE_INDEX = 'pending_schema_drops_tenant_unique'

export const up = async (qi: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: PENDING_SCHEMA_DROPS_TABLE, schema: schemaName }
  let exists = true

  try {
    await qi.describeTable(table)
  } catch {
    exists = false
  }
  if (!exists) {
    await qi.createTable(table, {
      id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
      tenantName: { type: DataTypes.STRING(100), allowNull: false },
      idStore: { type: DataTypes.STRING(36), allowNull: false },
      lastError: { type: DataTypes.TEXT, allowNull: true },
      attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
      createdAt: { type: DataTypes.DATE, allowNull: false },
      updatedAt: { type: DataTypes.DATE, allowNull: false }
    })
  }
  const indexes = await qi.showIndex(table) as Array<{ name?: string }>

  if (!indexes.some(index => index?.name === UNIQUE_INDEX)) {
    await qi.addIndex(table, ['tenantName'], { unique: true, name: UNIQUE_INDEX })
  }
}

export const down = async (): Promise<void> => {
  throw new Error('PENDING_SCHEMA_DROPS_FORWARD_ONLY: el registro de schemas huérfanos no se elimina por rollback')
}
