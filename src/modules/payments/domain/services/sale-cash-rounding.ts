import type { SalePayment } from '../entities/sale-payment.entity'

type RoundingPayment = Pick<SalePayment, 'paymentKind' | 'direction' | 'status' | 'amountAppliedMinor' | 'settlementAmountMinor' | 'roundingDeltaMinor'>

/** Redondeo de efectivo de una venta, para mostrarlo junto a la venta (getOneSalesStore). */
export interface SaleCashRoundingView {
  /** true si se cobró en efectivo un valor distinto al total (redondeo aceptado por el cajero). */
  applied: boolean
  /** Total aplicado a la venta (no cambia con el redondeo), en unidades menores. */
  saleTotalMinor: string
  /** Efectivo que entró a la caja, en unidades menores. */
  collectedMinor: string
  /** collected − total: negativo si lo absorbió el comercio (a favor del cliente), positivo si el cliente pagó de más (a favor del comercio). Cuenta 5395. */
  roundingMinor: string
  /** Explicación lista para mostrar, o null si no hubo redondeo. */
  message: string | null
}

const INTEGER = /^-?(0|[1-9]\d*)$/
const toMinor = (value: string): bigint => {
  if (!INTEGER.test(value)) throw new Error(`Importe en unidades menores inválido: ${value}`)

  return BigInt(value)
}

/** $ 10.020 o $ 10.020,50 (unidades menores con 2 decimales). */
export const formatPesos = (minorUnits: bigint): string => {
  const sign = minorUnits < 0n ? '-' : ''
  const abs = minorUnits < 0n ? -minorUnits : minorUnits
  const units = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const cents = abs % 100n

  return `${sign}$ ${units}${cents === 0n ? '' : `,${cents.toString().padStart(2, '0')}`}`
}

/**
 * Resume el redondeo de efectivo de los cobros confirmados de una venta.
 * Solo cuentan los cobros (COLLECTION) confirmados en efectivo; las devoluciones
 * no cambian lo que se cobró originalmente.
 * @param payments Pagos de la venta (sale_payments).
 * @returns Resumen, o null si la venta no tiene cobros confirmados en efectivo.
 */
export function saleCashRounding (payments: readonly RoundingPayment[]): SaleCashRoundingView | null {
  const cash = payments.filter(p => p.paymentKind === 'CASH' && p.direction === 'COLLECTION' && p.status === 'CONFIRMED')

  if (cash.length === 0) return null
  let total = 0n
  let collected = 0n
  let rounding = 0n

  for (const p of cash) {
    total += toMinor(p.amountAppliedMinor)
    collected += toMinor(p.settlementAmountMinor)
    rounding += toMinor(p.roundingDeltaMinor)
  }
  if (collected - total !== rounding) throw new Error('El redondeo registrado no cuadra con lo aplicado y lo cobrado')
  const applied = rounding !== 0n

  return {
    applied,
    saleTotalMinor: total.toString(),
    collectedMinor: collected.toString(),
    roundingMinor: rounding.toString(),
    message: applied
      ? `Hubo redondeo de efectivo ${rounding < 0n ? 'a favor del cliente' : 'a favor del comercio'}: la venta es de ${formatPesos(total)} y se cobraron ${formatPesos(collected)} en efectivo. La diferencia (${formatPesos(rounding < 0n ? -rounding : rounding)}) se registró como redondeo de efectivo (cuenta 5395).`
      : null
  }
}
