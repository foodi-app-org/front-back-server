import { Op } from 'sequelize'

import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { CategoryTaxInput } from '../domain/resolve-line-tax'

/**
 * R5.01/R5.02: impuesto y actividad (CIIU) de las categorías de la tienda con dato fiscal, en dos
 * consultas (categorías del tenant + catálogo público de actividades). Clave: carProId.
 */
export const loadCategoryTaxes = async (storeId: string): Promise<Map<string, CategoryTaxInput>> => {
  const rows = await models.CategoryProduct.schema(getTenantName(storeId)).findAll({
    where: { [Op.or]: [{ taxCode: { [Op.ne]: null } }, { eaId: { [Op.ne]: null } }] },
    attributes: ['carProId', 'taxCode', 'eaId'],
    raw: true
  }) as Array<{ carProId: string, taxCode?: string | null, eaId?: string | null }>
  const eaIds = [...new Set(rows.map(row => row.eaId).filter((id): id is string => Boolean(id)))]
  const activities = eaIds.length
    ? await models.EconomicActivity.schema(MigrationFolder.Public).findAll({ where: { eaId: eaIds }, attributes: ['eaId', 'eaCode'], raw: true }) as Array<{ eaId: string, eaCode: string }>
    : []
  const codeById = new Map(activities.map(activity => [activity.eaId, activity.eaCode]))
  return new Map(rows.map(row => [row.carProId, { taxCode: row.taxCode ?? null, activityCode: row.eaId ? codeById.get(row.eaId) ?? null : null }]))
}
