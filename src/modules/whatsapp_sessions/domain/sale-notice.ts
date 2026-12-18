/**
 * Aviso de venta al WhatsApp del comercio: el propio número del comercio se
 * envía el código y el total de cada venta registrada. Puro: sin I/O.
 */

import { formatMoneyAmount } from '@shared/utils/money-format'

/** Clave en StoreSettings (Configuración general › Ventas). Ausente = apagado. */
export const SALE_NOTICE_SETTING = 'whatsappSaleNotice'

export interface SaleNoticeFormat {
  currency: string
  numberFormat: 'es-CO' | 'en-US'
}

export interface SaleNotice {
  pCodeRef: string
  /** Total cobrado (decimal en la moneda del comercio). */
  total: string
}

/** Total exacto (centavos incluidos cuando los tiene), con la misma regla que el ticket. */
export const formatSaleNoticeMoney = (value: string, format: SaleNoticeFormat): string =>
  formatMoneyAmount(value, { currency: format.currency, numberLocale: format.numberFormat })

/** El código va solo en su línea: el aviso de mensajes recibidos lo reconoce como venta. */
export const buildSaleNoticeText = (sale: SaleNotice, format: SaleNoticeFormat): string =>
  `Nueva venta registrada\nVenta: ${sale.pCodeRef}\nTotal: ${formatSaleNoticeMoney(sale.total, format)}`
