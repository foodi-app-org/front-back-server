import { cashRounding, computeCartTotals } from 'exact-cart-totals'
import type { PricingRow } from '@modules/status_order/application/sale-pricing'
import { cents, money } from '@modules/status_order/application/sale-pricing-policy'

import {
 type CatalogStatus, type NewVersion, type SoldSale, unitKey
} from '../../domain/correction-work'
import {
 type ContentDraft, type CorrectionQuote, type Disposition, ensure, type Notice, type Rounding, type SideView
} from '../../domain/sale-correction'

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

/**
 * Lo que sigue en la venta y hoy no se puede registrar: la versión nueva exige productos y complementos activos.
 * Nombra cada uno, para resolverlos todos de una vez.
 */
export function unavailableUnits (lines: readonly VersionLine[], catalog: ReadonlyMap<string, CatalogStatus>): Notice[] {
  const found = new Map<string, Notice>()

  for (const { productId, name, extras } of lines) {
    const product = catalog.get(unitKey({ unitType: 'PRODUCT', unitId: productId }))

    if (product?.state !== 1) {
      const message = product?.state === 0
        ? `«${name}» está desactivado y no puede seguir en la venta corregida. Restáuralo o quítalo de la venta.`
        : `«${name}» ya no está en el catálogo y no puede seguir en la venta corregida. Quítalo de la venta.`

      found.set(productId, { code: 'CORRECTION_PRODUCT_UNAVAILABLE', message, productId })
    }
    for (const extra of extras) {
      const status = catalog.get(unitKey({ unitType: 'EXTRA', unitId: extra.extraId }))
      // Primero la pertenencia: restaurar el complemento de otro producto no lo devuelve a este.
      const own = status?.productId === productId

      if (own && status?.state === 1) continue
      const message = own && status?.state === 0
        ? `El complemento «${extra.name}» de «${name}» está eliminado y no puede seguir en la venta corregida. Restáuralo o quítalo de la venta.`
        : `El complemento «${extra.name}» ya no pertenece a «${name}» en el catálogo. Quítalo de la venta.`

      found.set(`${productId}:${extra.extraId}`, { code: 'CORRECTION_EXTRA_UNAVAILABLE', message, productId, extraId: extra.extraId })
    }
  }

  return [...found.values()]
}

/**
 * Un impuesto fijo por unidad (bolsa plástica) se causa aunque el producto se regale, y el motor de devoluciones no sabe
 * repartir esa venta: la versión corregida no se podría volver a corregir, devolver ni cancelar.
 */
export function courtesyUnitTaxes (lines: readonly VersionLine[]): Notice[] {
  const taxed = lines.filter(({ free, terms }) => free && terms?.tax?.kind === 'PER_UNIT' && Number(terms.tax.amountPerUnit ?? 0) > 0)

  return [...new Map(taxed.map(({ productId, name }) => [productId, {
    code: 'CORRECTION_COURTESY_UNIT_TAX', message: `«${name}» tiene un impuesto fijo por unidad y no puede quedar de cortesía en la venta corregida. Cóbralo o quítalo de la venta.`, productId
  }])).values()]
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

/** Todo lo que queda es cortesía: se entregó mercancía sin cobrarla. Un total en cero por descuento no cuenta. */
export const isAllCourtesy = (lines: readonly VersionLine[]): boolean =>
  lines.some(line => line.free) && lines.every(line => amountOf(line, line.terms!.unitPrice) === 0n)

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

/** Mismas unidades y cantidades. Lo autorizado sin `unit` (guardado antes de tenerlo) se compara por nombre. */
export const sameInventory = (approved: CorrectionQuote['inventory'], moved: CorrectionQuote['inventory']): boolean => {
  const byUnit = approved.every(row => row.unit)
  const key = (rows: CorrectionQuote['inventory']): string => JSON.stringify(rows.map(row => JSON.stringify([byUnit ? row.unit : row.name, row.delta])).sort())

  return key(approved) === key(moved)
}

export const sameContent = (sale: SoldSale, draft: ContentDraft): boolean => {
  const extrasKey = (extras: ReadonlyArray<{ extraId: string, quantity: number }>): string => JSON.stringify([...extras].map(e => [e.extraId, e.quantity]).sort())
  const byId = new Map(sale.lines.map(line => [line.lineId, line]))
  const discount = (value: SoldSale['discount']): string => value && value.value > 0 ? `${value.type}:${value.value}` : ''

  return !draft.added.length && !draft.removed.length && discount(sale.discount) === discount(draft.discount) && draft.kept.length === sale.lines.length &&
    draft.kept.every(kept => { const line = byId.get(kept.lineId)

 return line?.quantity === kept.quantity && line.free === kept.free && extrasKey(line.extras) === extrasKey(kept.extras) })
}
