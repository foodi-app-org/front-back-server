import { GraphQLError } from 'graphql'
import { assertValidConfigurationValue } from '@modules/app_configurations/domain/configuration-schema'
import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { activePrintManager } from '@modules/pos_print_manager/main/runtime'
import { StoreServicesTenantFactory } from '@modules/store/main/factories/store-services.factory'
import type { GraphQLContext } from '@shared/types/context'

import {
 normalizeReceiptSettings, RECEIPT_SETTINGS_COMPONENT, type ReceiptSettings
} from '../../../domain/receipt-settings'
import { columnsFor, EscposNetworkPrinterAdapter } from '../../../infrastructure/adapters/escpos-usb-printer.adapter'
import { receiptPreview } from '../../../infrastructure/adapters/helpers/receipt-preview'
import { storeReceiptLayout } from '../../../infrastructure/adapters/helpers/store-receipt-layout'
import { loadReceiptSettings } from '../../../infrastructure/receipt-settings.reader'

const fields = {
  receiptPaperSize: 'paperSize',
  receiptDensity: 'density',
  receiptDivider: 'divider',
  receiptShowClient: 'showClient',
  receiptShowUnitPrice: 'showUnitPrice',
  receiptShowQr: 'showQr',
  receiptShowLogo: 'showLogo',
  receiptCopies: 'copies',
  receiptHeader: 'header',
  receiptFooter: 'footer'
} as const satisfies Record<string, keyof ReceiptSettings>
const storeOf = (context: GraphQLContext): string => {
  const idStore = context.access?.idStore ?? context.restaurant

  if (!idStore) throw new GraphQLError('Selecciona un comercio para usar la plantilla de la tirilla.')

  return idStore
}
const loadStore = (idStore: string) => StoreServicesTenantFactory(idStore).findById.execute(idStore)

function sampleSale(store: Awaited<ReturnType<typeof loadStore>>) {
  return {
    store,
    date: new Date('2026-12-01T19:35:00Z'),
    info: { title: 'COMPROBANTE DE MUESTRA', pCodeRef: 'MUESTRA-001' },
    client: { clientName: 'Cliente de ejemplo', ccClient: '000000' },
    products: [
      { cantProducts: 2, comments: 'Sin cebolla', products: {
        pName: 'Hamburguesa artesanal con queso y cebolla caramelizada',
        ProPrice: 19650,
        dataExtra: [{ extraName: 'Papas rústicas', extraPrice: 4200 }]
      } },
      { cantProducts: 1, products: { pName: 'Limonada de coco', ProPrice: 7500 } }
    ],
    totals: {
      subtotal: 51000,
      grandTotalAfterGlobalDiscount: 51000,
      // Muestra del domicilio que el cliente paga directamente al proveedor: no suma al cobro.
      externalDelivery: 5000,
      customerTotal: 56000,
      payments: [{ method: 'Efectivo', amount: 51000, tendered: 60000, change: 9000 }]
    }
  }
}

export const previewReceiptTicket = async (
  _: unknown,
  { printer, draft }: { printer?: string | null, draft?: Partial<Record<keyof typeof fields, unknown>> | null },
  context: GraphQLContext
) => {
  const idStore = storeOf(context)
  const changes = Object.entries(draft ?? {})

  for (const [key, value] of changes) {
    assertValidConfigurationValue({ scope: ConfigurationScope.STORE, componentName: RECEIPT_SETTINGS_COMPONENT, key, value })
  }
  const settings = await loadReceiptSettings(idStore)
  const saved = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, settings[field]]))
  const effective = normalizeReceiptSettings(
    [...Object.entries({
      ...saved,
      currency: settings.currency,
      numberFormat: settings.numberFormat,
      dateFormat: settings.dateFormat,
      timezone: settings.timezone
    }), ...changes].map(([key, value]) => ({ key, value }))
  )
  const [layout, store] = await Promise.all([
    storeReceiptLayout(idStore, effective),
    loadStore(idStore)
  ])
  const active = activePrintManager()
  const target = printer ?? active?.store?.get().roles.receipt ?? (await active?.manager.list().catch(() => []))?.[0]
  const width = target ? await columnsFor(target, layout.width) : layout.width

  return {
    width,
    settings: saved,
    lines: receiptPreview(sampleSale(store), { ...layout, width })
  }
}

export const printReceiptSample = async (
  _: unknown,
  { printer }: { printer: string },
  context: GraphQLContext
) => {
  const idStore = storeOf(context)

  if (!printer.trim()) throw new GraphQLError('Selecciona la impresora para enviar la muestra.')

  const [settings, store] = await Promise.all([loadReceiptSettings(idStore), loadStore(idStore)])
  const layout = await storeReceiptLayout(idStore, settings)
  const success = await new EscposNetworkPrinterAdapter().print(sampleSale(store), {
    ...layout, printer, copies: 1
  })

  return {
    success,
    message: success ? 'Muestra enviada a la impresora.'
      : 'No se pudo confirmar el envío de la muestra. Revisa la impresora antes de repetir.'
  }
}
