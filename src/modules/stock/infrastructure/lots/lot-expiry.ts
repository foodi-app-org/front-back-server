import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { getTenantName } from '@shared/utils/tenant.utils'
import { col, Op, where } from 'sequelize'

import { SequelizeInventoryLotModel } from '../db/sequelize/models/sequelize-inventory-lot.models'
import { InventoryLedger } from '../reservations/inventory-ledger'
import { lotsReady } from './inventory-lots'
import { storeToday } from './store-today'

/**
 * Aparta lo que venció sin esperar a que alguien intente venderlo, para que el catálogo deje de ofrecerlo. La venta y las
 * reservas lo comprueban por su cuenta: si este barrido no corre, lo vencido tampoco se vende.
 * @returns Productos o complementos revisados.
 */
export const expireStoreLots = async (storeId: string): Promise<number> => {
  if (!await lotsReady(storeId)) return 0
  const today = await storeToday(storeId)
  const rows = await SequelizeInventoryLotModel.schema(getTenantName(storeId)).findAll({
    attributes: ['unitType', 'unitId'], group: ['unitType', 'unitId'], raw: true,
    where: { expiresAt: { [Op.lt]: today }, [Op.and]: where(col('qtyOnHand'), Op.gt, col('blockedQty')) } as never
  }) as unknown as Array<{ unitType: string, unitId: string }>

  for (const row of rows) {
    // `lock` aparta lo vencido y avisa a los demás equipos; una transacción corta por unidad no frena la caja.
    await new SequelizeCashRepository(storeId).transaction(async port => {
      await new InventoryLedger(port, storeId).lock([{ unitType: row.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT', unitId: row.unitId }])
    })
  }

  return rows.length
}
