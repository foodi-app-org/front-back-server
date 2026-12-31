import { requireWallet } from './wallet-payment'

export interface CommandPayment { methodId: string, amountApplied: string, authorizationReference?: string | null }
interface Command { pCodeRef?: unknown, cashSessionId?: unknown, paymentInput?: CommandPayment | null, paymentInputs?: CommandPayment[] | null, tableSessionId?: unknown, pendingSaleId?: unknown }

const minorOf = (value: unknown): bigint => {
  const [, whole, cents = ''] = (typeof value === 'string' && /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(value)) || []

  requireWallet(whole !== undefined, 'WALLET_AMOUNT_INVALID', 'El importe del cobro no es válido')

  return BigInt(whole) * BigInt(100) + BigInt(cents.padEnd(2, '0'))
}

export function cashPaymentInputs (command: unknown): { inputs: CommandPayment[], saleReference: string, sessionId: string } {
  const { pCodeRef, cashSessionId, paymentInput, paymentInputs } = (command ?? {}) as Command

  return { inputs: (paymentInputs ?? [paymentInput]).filter((input): input is CommandPayment => Boolean(input)), saleReference: String(pCodeRef ?? '').trim(), sessionId: String(cashSessionId ?? '').trim() }
}

/** Mesa o pedido en espera que cobra la venta: dos ventas distintas no pueden cobrar la misma cuenta a la vez. */
export function accountKey (command: unknown): string | null {
  const { tableSessionId, pendingSaleId } = (command ?? {}) as Command
  const id = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

  if (id(tableSessionId)) return `TABLE:${id(tableSessionId)}`

  return id(pendingSaleId) ? `PENDING:${id(pendingSaleId)}` : null
}

/** Qué parte de la venta cobra el proveedor. El efectivo de un pago mixto queda fuera del QR y conserva su redondeo propio. */
export function walletPortion (command: unknown, payId: string): { walletMinor: bigint, saleMinor: bigint, saleReference: string, sessionId: string } {
  const { inputs, saleReference, sessionId } = cashPaymentInputs(command)
  const own = inputs.filter(input => input.methodId === payId)

  requireWallet(saleReference && saleReference.length <= 100 && sessionId, 'WALLET_SALE_INVALID', 'La venta no tiene referencia o caja')
  requireWallet(own.length === 1, 'WALLET_METHOD_REQUIRED', 'La venta no usa el medio con QR del comercio')
  const walletMinor = minorOf(own[0].amountApplied)

  requireWallet(walletMinor > BigInt(0), 'WALLET_AMOUNT_INVALID', 'No hay un importe por cobrar')

  return { walletMinor, saleMinor: inputs.reduce((sum, input) => sum + minorOf(input.amountApplied), BigInt(0)), saleReference, sessionId }
}
