import { StateProduct } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { TableStateEnum } from '@modules/tables/infrastructure/db/sequelize/models/sequelize-table.model'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'
import { col, Op, where } from 'sequelize'

import { StoreSetupReader, StoreSetupSnapshot } from '../domain/store-setup'
import { readFiscalSetup } from './fiscal-setup.reader'
import { readStoreSetupFlags } from './store-setup-flags'

/** Same rule as the categories module: archived (-1) categories are deleted. */
const NOT_ARCHIVED = { [Op.or]: { [Op.ne]: -1, [Op.is]: null } }
/**
 * Tenant seeds insert 7 open schedules (00:00–23:59) and sample categories with no user (`id` null).
 * Seeded schedules count as configured (open all the time) but are reported as default;
 * rows a user created or edited are recognized by `id`, or by updatedAt past createdAt for
 * edits made before the update stamped `id`. Only categories a user created, or seeded
 * ones the merchant already sells from, count.
 */
const BY_USER = { id: { [Op.ne]: null, [Op.notIn]: [''] } }
const SCHEDULE_BY_USER = { [Op.or]: [BY_USER, where(col('updatedAt'), Op.gt, col('createdAt'))] }
const filled = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0

export class SequelizeStoreSetupReader implements StoreSetupReader {
  async snapshot(idStore: string): Promise<StoreSetupSnapshot> {
    const tenant = getTenantName(idStore)
    const [store, activeSchedules, customSchedules, categories, activeProducts, tables, flags, fiscal] = await Promise.all([
      models.Store.schema('public').findOne({
        attributes: ['scheduleOpenAll', 'Image', 'storePhone', 'addressStore'],
        where: { idStore },
        raw: true
      }) as Promise<{ scheduleOpenAll?: boolean | null, Image?: string | null, storePhone?: string | null, addressStore?: string | null } | null>,
      models.ScheduleStore.schema(tenant).count({ where: { idStore, schState: 1 } }),
      models.ScheduleStore.schema(tenant).count({ where: { idStore, schState: 1, ...SCHEDULE_BY_USER } }),
      this.categories(tenant),
      models.Product.schema(tenant).count({ where: { pState: StateProduct.ACTIVE } }),
      models.Table.schema(tenant).count({ where: { tableState: { [Op.ne]: TableStateEnum.UNAVAILABLE } } }),
      readStoreSetupFlags(idStore),
      readFiscalSetup(idStore)
    ])

    return {
      activeSchedules,
      customSchedules,
      scheduleOpenAll: Boolean(store?.scheduleOpenAll),
      categories,
      activeProducts,
      hasLogo: filled(store?.Image),
      hasPhone: filled(store?.storePhone),
      hasAddress: filled(store?.addressStore),
      tables,
      ...fiscal,
      dismissed: flags.dismissed,
      usesRecipes: flags.usesRecipes
    }
  }

  private async categories(tenant: string): Promise<number> {
    const used = await models.Product.schema(tenant).findAll({
      attributes: ['carProId'],
      where: { pState: StateProduct.ACTIVE },
      group: ['carProId'],
      raw: true
    }) as unknown as Array<{ carProId: string | null }>
    const usedIds = used.map(row => row.carProId).filter((id): id is string => Boolean(id))

    return models.CategoryProduct.schema(tenant).count({
      where: {
        pState: NOT_ARCHIVED,
        [Op.or]: usedIds.length ? [BY_USER, { carProId: { [Op.in]: usedIds } }] : [BY_USER]
      }
    })
  }
}
