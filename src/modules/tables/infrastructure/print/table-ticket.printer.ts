import { receiptLineWidth } from '@modules/pos_print_core/domain/receipt-settings'
import { EscposNetworkPrinterAdapter } from '@modules/pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter'
import { loadLogoBase64, loadReceiptSettings } from '@modules/pos_print_core/infrastructure/receipt-settings.reader'
import { StoreServicesTenantFactory } from '@modules/store/main/factories/store-services.factory'
import { convertTimezone } from '@shared/utils/convert-time-zone'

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
  const logoBase64 = settings.showLogo ? await loadLogoBase64((store as { Image?: string } | null)?.Image) : null

  return printer.print({ ...document, date: convertTimezone(new Date()), store, client: null }, {
    width: receiptLineWidth(settings.paperSize),
    header: settings.header,
    footer: settings.footer,
    logoBase64,
    copies: document.totals === null ? 1 : settings.copies
  })
}
