import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'
import { createHourlyLimiter } from '@modules/pos_print_core/application/use-cases/send-sale-receipt-whatsapp.usecase'

import { getTenantName } from '../../../shared/utils/tenant.utils'
import { LogInfo, LogWarning } from '../../../shared/utils/logger.utils'
import { WhatsappSaleNoticeService, type SaleNoticeDeps } from '../application/whatsapp-sale-notice.service'
import { SALE_NOTICE_SETTING, type SaleNoticeFormat } from '../domain/sale-notice'
import { getWhatsappGateway } from './gateway'
import { SequelizeWhatsappSessionModel, WhatsappSessionScope } from './db/sequelize/models/sequelize-whatsapp-session.model'

const STORE_SETTINGS_COMPONENT = 'StoreSettings'
const NOTICES_PER_HOUR = Number(process.env.WHATSAPP_SALE_NOTICES_PER_HOUR ?? 300)

/** StoreSettings rows → whether the notice is on, plus the money format. Pure. */
export const toSaleNoticeSettings = (rows: ReadonlyArray<{ key: string, value: unknown }>): { enabled: boolean } & SaleNoticeFormat => {
  const stored = new Map(rows.map(row => [row.key, row.value]))
  const currency = stored.get('currency')
  return {
    enabled: stored.get(SALE_NOTICE_SETTING) === true,
    currency: typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : 'COP',
    numberFormat: stored.get('numberFormat') === 'en-US' ? 'en-US' : 'es-CO'
  }
}

const deps: SaleNoticeDeps = {
  readSettings: async idStore => {
    const rows = await AppConfigurationServices.getAll.execute({
      scope: ConfigurationScope.STORE,
      ownerId: idStore,
      componentName: STORE_SETTINGS_COMPONENT,
      limit: 200,
      offset: 0
    }) as unknown as Array<{ key: string, value: unknown }>
    return toSaleNoticeSettings(Array.isArray(rows) ? rows : [])
  },
  storeSession: async idStore => {
    const row = await SequelizeWhatsappSessionModel.schema(getTenantName(idStore))
      .findOne({ where: { idStore, scope: WhatsappSessionScope.STORE } })
    return row ? { remoteSessionId: row.remoteSessionId, phone: row.phone } : null
  },
  gateway: {
    status: async id => await getWhatsappGateway().status(id),
    send: async (id, phone, message) => await getWhatsappGateway().send(id, phone, message)
  },
  allow: createHourlyLimiter(Number.isFinite(NOTICES_PER_HOUR) && NOTICES_PER_HOUR > 0 ? NOTICES_PER_HOUR : 300),
  log: (outcome, idStore, pCodeRef, detail) => {
    const line = `[whatsapp] aviso de venta ${pCodeRef} en ${idStore}: ${outcome}${detail ? ` (${detail})` : ''}`
    if (outcome === 'SENT') LogInfo(line)
    else LogWarning(line)
  }
}

const service = new WhatsappSaleNoticeService(deps)

/** Post-commit hook for RegisterSale: never throws, never awaited by the sale. */
export const notifyStoreOfSale = (sale: { idStore: string, pCodeRef: string, total: string }): void => {
  void service.notify(sale.idStore, { pCodeRef: sale.pCodeRef, total: sale.total })
}
