import { receiptLineWidth, type ReceiptSettings } from '../../../domain/receipt-settings'
import { loadLogoBase64 } from '../../receipt-settings.reader'

export async function storeReceiptLayout(idStore: string, settings: ReceiptSettings) {
  return {
    width: receiptLineWidth(settings.paperSize),
    header: settings.header,
    footer: settings.footer,
    logoBase64: settings.showLogo ? await loadLogoBase64(idStore) : null,
    copies: settings.copies,
    currency: settings.currency,
    numberFormat: settings.numberFormat,
    dateFormat: settings.dateFormat,
    timezone: settings.timezone,
    density: settings.density,
    divider: settings.divider,
    showClient: settings.showClient,
    showUnitPrice: settings.showUnitPrice,
    showQr: settings.showQr
  }
}
