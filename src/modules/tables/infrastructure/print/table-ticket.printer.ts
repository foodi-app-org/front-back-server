import { EscposNetworkPrinterAdapter } from '@modules/pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter'
import { storeReceiptLayout } from '@modules/pos_print_core/infrastructure/adapters/helpers/store-receipt-layout'
import { loadReceiptSettings } from '@modules/pos_print_core/infrastructure/receipt-settings.reader'
import { StoreServicesTenantFactory } from '@modules/store/main/factories/store-services.factory'

import type { tableTicket } from '../../domain/table-ticket'

const printer = new EscposNetworkPrinterAdapter()

/**
 * Sends a table document to the store's thermal printer with the SAME printer,
 * receipt settings (paper width, header, footer, logo) and layout as sale tickets.
 * Kitchen orders print a single copy; pre-bills honor the configured copies.
 */
export async function printTableTicket (storeId: string, document: ReturnType<typeof tableTicket>): Promise<boolean> {
  const store = await StoreServicesTenantFactory(storeId).findById.execute(storeId)
  const settings = await loadReceiptSettings(storeId)
  const layout = await storeReceiptLayout(storeId, settings)
  const kitchen = document.totals === null

  return printer.print({ ...document, date: new Date(), store, client: null }, {
    ...layout,
    copies: kitchen ? 1 : layout.copies,
    role: kitchen ? 'kitchen' : 'receipt'
  })
}
