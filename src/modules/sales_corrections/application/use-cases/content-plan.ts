import { cashRounding, computeCartTotals } from 'exact-cart-totals'

import type { PricingRow } from '@modules/status_order/application/sale-pricing'
import { cents, money } from '@modules/status_order/application/sale-pricing-policy'

import type { NewVersion, SoldSale } from '../../domain/correction-work'
import { type ContentDraft, type Disposition, ensure, type Rounding, type SideView } from '../../domain/sale-correction'

export type VersionLine = NewVersion['lines'][number] & { name: string }
/** Una línea vendida: cuántas unidades y complementos siguen en la venta, y a dónde va lo que se quita. */
export interface LineSplit { lineId: string, productId: string, sold: number, kept: number, removed: Disposition, /** Complementos que ya estaban y siguen. */ extras: Array<{ extraId: string, quantity: number }>, /** Se quitó algo, unidades o complementos. */ reduced: boolean }

/**
 * Arma las líneas de la versión nueva: lo que ya estaba conserva precio, impuesto y complementos cobrados; lo agregado
 * llega con el precio de hoy. `catalog` resuelve lo que no viene de la venta.
 */
export async function buildVersion (sale: SoldSale, draft: ContentDraft, catalog: {
  extras: (productId: string, extras: Array<{ extraId: string, quantity: number }>) => Promise<VersionLine['extras']>
  line: (line: ContentDraft['added'][number]) => Promise<{ name: string, terms: NonNullable<VersionLine['terms']>, extras: VersionLine['extras'] }>
}): Promise<{ lines: VersionLine[], splits: LineSplit[] }> {
  const byId = new Map(sale.lines.map(line => [line.lineId, line]))
  const named = new Set([...draft.kept, ...draft.removed].map(line => line.lineId))

  ensure([...named].every(id => byId.has(id)), 'CORRECTION_LINE_NOT_FOUND', 'Una de las líneas no pertenece a esta venta')
  ensure(sale.lines.every(line => named.has(line.lineId)), 'CORRECTION_INCOMPLETE', 'Falta indicar qué pasa con todos los productos de la venta')
  const lines: VersionLine[] = []
  const splits: LineSplit[] = []

  for (const kept of draft.kept) {
    const line = byId.get(kept.lineId)!

    ensure(kept.quantity <= line.quantity, 'CORRECTION_QUANTITY', `«${line.name}»: para vender más unidades agrégalas como producto nuevo, al precio de hoy`)
    const before = new Map(line.extras.map(extra => [extra.extraId, extra]))
    const fresh = kept.extras.filter(extra => !before.has(extra.extraId))
    const more = kept.extras.filter(extra => extra.quantity > (before.get(extra.extraId)?.quantity ?? Infinity))
    const priced = new Map((fresh.length + more.length ? await catalog.extras(line.productId, [...fresh, ...more]) : []).map(extra => [extra.extraId, extra]))

    for (const extra of more) {
      const known = before.get(extra.extraId)!

      ensure(priced.get(extra.extraId)?.unitPrice === known.unitPrice, 'CORRECTION_EXTRA_PRICE', `«${known.name}» cambió de precio desde esta venta: para llevar más, agrega «${line.name}» como producto nuevo con ese complemento`)
    }
    lines.push({
      fromLineId: line.lineId, name: line.name, productId: line.productId, quantity: kept.quantity, free: kept.free, comments: line.comments, optionals: line.optionals, terms: line.terms,
      extras: kept.extras.map(extra => {
        const known = before.get(extra.extraId) ?? priced.get(extra.extraId)

        ensure(known, 'CORRECTION_EXTRA_NOT_FOUND', `Un complemento de «${line.name}» ya no existe en el catálogo`)

        return { ...known, quantity: extra.quantity }
      })
    })
    const extras = line.extras.map(({ extraId, quantity }) => ({ extraId, quantity: Math.min(quantity, kept.extras.find(extra => extra.extraId === extraId)?.quantity ?? 0), sold: quantity }))

    splits.push({
      lineId: line.lineId, productId: line.productId, sold: line.quantity, kept: kept.quantity, removed: kept.removed, extras: extras.filter(extra => extra.quantity > 0).map(({ extraId, quantity }) => ({ extraId, quantity })),
      reduced: kept.quantity < line.quantity || extras.some(extra => extra.quantity < extra.sold)
    })
  }
  for (const gone of draft.removed) {
    const line = byId.get(gone.lineId)!

    splits.push({ lineId: line.lineId, productId: line.productId, sold: line.quantity, kept: 0, removed: gone.removed, extras: [], reduced: true })
  }
  for (const added of draft.added) {
    const { name, terms, extras } = await catalog.line(added)

    lines.push({ fromLineId: null, name, productId: added.productId, quantity: added.quantity, free: added.free, comments: null, optionals: [], extras, terms })
  }

  return { lines, splits }
}

const FATE: Record<Disposition, string> = { RESTOCK: 'vuelve al inventario', DAMAGED: 'se dañó, no vuelve al inventario', NO_STOCK: 'no vuelve al inventario' }

/** Lo que cambia frente a la venta cobrada, en frases cortas y con el destino de cada cosa que se quita. */
export function describeChanges (sale: SoldSale, draft: ContentDraft, lines: readonly VersionLine[], withoutStock: ReadonlyMap<string, string>): string[] {
  const fate = (unitId: string, removed: Disposition): string => removed === 'RESTOCK' ? withoutStock.get(unitId) ?? FATE.RESTOCK : FATE[removed]
  const byId = new Map(sale.lines.map(line => [line.lineId, line]))
  const changes = draft.removed.map(gone => {
    const line = byId.get(gone.lineId)!
    const extras = line.extras.map(extra => `${extra.quantity} × ${extra.name}: ${fate(extra.extraId, gone.removed)}`).join('; ')

    return `Quita ${line.quantity} × ${line.name}: ${fate(line.productId, gone.removed)}${extras ? ` (con ${extras})` : ''}`
  })

  for (const [index, kept] of draft.kept.entries()) {
    const line = byId.get(kept.lineId)!

    if (kept.quantity < line.quantity) changes.push(`Quita ${line.quantity - kept.quantity} × ${line.name}: ${fate(line.productId, kept.removed)}`)
    if (kept.free !== line.free) changes.push(kept.free ? `${line.name} pasa a cortesía` : `${line.name} deja de ser cortesía`)
    const names = new Map([...line.extras, ...lines[index].extras].map(extra => [extra.extraId, extra.name]))

    for (const [extraId, name] of names) {
      const was = line.extras.find(extra => extra.extraId === extraId)?.quantity ?? 0
      const now = kept.extras.find(extra => extra.extraId === extraId)?.quantity ?? 0

      if (was !== now) changes.push(`${name} en ${line.name}: ${was} → ${now}${now < was ? `, lo quitado ${fate(extraId, kept.removed)}` : ''}`)
    }
  }
  for (const line of lines.slice(draft.kept.length)) changes.push(`Agrega ${line.quantity} × ${line.name}${line.free ? ' de cortesía' : ''}${line.extras.map(extra => ` + ${extra.quantity} × ${extra.name}`).join('')}`)
  const discount = (value: SoldSale['discount']): string => !value || value.value === 0 ? 'sin descuento' : value.type === 'PERCENT' ? `${value.value} %` : `$ ${value.value.toLocaleString('es-CO')}`

  if (discount(sale.discount) !== discount(draft.discount)) changes.push(`Descuento: ${discount(sale.discount)} → ${discount(draft.discount)}`)

  return changes
}

const amountOf = (line: { quantity: number, free: boolean, extras: VersionLine['extras'] }, unitPrice: number): bigint =>
  (line.free ? 0n : cents(unitPrice, 'precio') * BigInt(line.quantity)) + line.extras.reduce((sum, extra) => sum + cents(extra.unitPrice, 'complemento') * BigInt(extra.quantity), 0n)

/** Totales de la versión nueva con el mismo motor y las mismas opciones con las que se cobra una venta. */
export function priceVersion (lines: readonly VersionLine[], discount: ContentDraft['discount']): { netMinor: bigint, taxMinor: bigint, discountMinor: bigint } {
  const rows = lines.map((line, index) => ({
    shoppingCartId: `v-${index}`, idStore: 'v', priceProduct: line.free ? 0 : line.terms!.unitPrice, cantProducts: line.quantity, free: line.free,
    ...(line.terms!.tax ? { tax: line.terms!.tax } : {}),
    products: { ProPrice: line.terms!.unitPrice, free: line.free, dataExtra: line.extras.map(extra => ({ exPid: extra.extraId, extraPrice: extra.unitPrice, quantity: extra.quantity })) }
  })) as unknown as PricingRow[]
  const { exact } = computeCartTotals(rows, { pricingMode: 'pos', fractionPolicy: 'half-up', includeExtras: true, includeLines: true, globalDiscount: discount, delivery: 0, tip: 0, lang: 'es' })
  const tax = exact as { taxIncluded?: string, taxAdded?: string }

  return {
    netMinor: cents(money(exact.netTotal, 'netTotal'), 'netTotal'), discountMinor: cents(money(exact.discountAmount, 'discountAmount'), 'discountAmount'),
    taxMinor: cents(tax.taxIncluded ?? '0', 'taxIncluded') + cents(tax.taxAdded ?? '0', 'taxAdded')
  }
}

export const linesView = (lines: ReadonlyArray<{ name: string, quantity: number, free: boolean, extras: VersionLine['extras'], terms: VersionLine['terms'] }>): SideView['lines'] => lines.map(line => ({
  name: line.name, quantity: line.quantity, free: line.free, extras: line.extras.map(extra => `${extra.quantity} × ${extra.name}`), amountMinor: amountOf(line, line.terms!.unitPrice).toString()
}))

/** Efectivo que se mueve por `amountMinor` con la moneda mínima del turno, y las opciones si no es exacto. */
export function cashFor (amountMinor: bigint, unitMinor: bigint, rounding: Rounding | null): { settledMinor: bigint | null, options: { lowerMinor: string, upperMinor: string } | null } {
  const result = cashRounding(amountMinor, unitMinor)

  if (result.representable) return { settledMinor: amountMinor, options: null }
  const options = { lowerMinor: result.lowerMinor.toString(), upperMinor: result.upperMinor.toString() }

  if (!rounding || (rounding === 'DOWN' && result.lowerMinor <= 0n)) return { settledMinor: null, options }

  return { settledMinor: rounding === 'DOWN' ? result.lowerMinor : result.upperMinor, options }
}

export const sameContent = (sale: SoldSale, draft: ContentDraft): boolean => {
  const extrasKey = (extras: ReadonlyArray<{ extraId: string, quantity: number }>): string => JSON.stringify([...extras].map(e => [e.extraId, e.quantity]).sort())
  const byId = new Map(sale.lines.map(line => [line.lineId, line]))
  const discount = (value: SoldSale['discount']): string => value && value.value > 0 ? `${value.type}:${value.value}` : ''

  return !draft.added.length && !draft.removed.length && discount(sale.discount) === discount(draft.discount) && draft.kept.length === sale.lines.length &&
    draft.kept.every(kept => { const line = byId.get(kept.lineId); return line?.quantity === kept.quantity && line.free === kept.free && extrasKey(line.extras) === extrasKey(kept.extras) })
}
