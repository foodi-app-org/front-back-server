/**
 * Aviso de venta al WhatsApp del comercio: el propio número del comercio se
 * envía el código y el total de cada venta registrada. Puro: sin I/O.
 */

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

const ZERO_DECIMALS = new Set(['COP'])

export const formatSaleNoticeMoney = (value: string, format: SaleNoticeFormat): string => {
  const amount = Number(value)
  const digits = ZERO_DECIMALS.has(format.currency) ? 0 : 2
  return new Intl.NumberFormat(format.numberFormat, {
    style: 'currency',
    currency: format.currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }).format(Number.isFinite(amount) ? amount : 0).replace(/ /g, ' ')
}

/** El código va solo en su línea: el aviso de mensajes recibidos lo reconoce como venta. */
export const buildSaleNoticeText = (sale: SaleNotice, format: SaleNoticeFormat): string =>
  `Nueva venta registrada\nVenta: ${sale.pCodeRef}\nTotal: ${formatSaleNoticeMoney(sale.total, format)}`
