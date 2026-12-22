import { computeLineTax, formatMinor, minor } from 'exact-cart-totals'
import { Op } from 'sequelize'

import { cents } from '@modules/status_order/application/sale-pricing-policy'
import { resolveLineTax, type ResolvedLineTax } from '@modules/taxes/domain/resolve-line-tax'
import { getTaxCategory } from '@modules/taxes/domain/tax-catalog'
import { loadCategoryTaxes } from '@modules/taxes/infrastructure/load-category-taxes'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'

import { assessProductProfitability, type PricingRule } from '../../domain/metrics/profitability-engine'
import type { ProductProfitabilityView } from '../../domain/types'
import { computeProfitability, isStockManaged, type ProfitabilityDeps } from './profitability-reader'

const money = (value: bigint | null): number | null => (value === null ? null : Number(value) / 100)
const big = (value: unknown): bigint | null => (value === null || value === undefined || value === '' ? null : BigInt(String(value).split('.')[0]))

interface ProductRow { pId: string, pName: string | null, ProPrice: string | number | null, taxCode: string | null, priceIncludesTax: boolean | number | null, vat: string | number | null, carProId: string | null, manageStock: unknown }

/** Regla de precio ↔ base con el mismo motor de cobro (`computeLineTax`); sin impuesto, base = precio. */
const taxSpec = (tax: ResolvedLineTax): Parameters<typeof computeLineTax>[1] =>
  ({ code: tax.code, kind: tax.kind, rate: tax.rate, amountPerUnit: tax.amountPerUnit ?? null, included: tax.included })

const pricingRule = (tax: ResolvedLineTax | null): PricingRule => {
  if (!tax) return { baseOf: price => price, guessPrice: base => base }
  const spec = taxSpec(tax)
  const rateBps = BigInt(Math.round(tax.rate * 100))
  const perUnit = tax.amountPerUnit ? minor(String(tax.amountPerUnit), 'amountPerUnit') : 0n

  return {
    baseOf: (price) => {
      try { return computeLineTax(formatMinor(price), spec, 1).baseMinor } catch { return null }
    },
    // Precio incluido: base × (1 + tasa) + impuesto fijo; excluido: el precio es la base.
    guessPrice: base => (tax.included ? (base * (10_000n + rateBps)) / 10_000n + perUnit : base)
  }
}

/**
 * Diagnóstico de rentabilidad de un producto (motor único `profitability-engine`). El resultado realizado sale de
 * `computeProfitability`, la misma computación de la tabla de rentabilidad del tablero, así ambos coinciden.
 * Lecturas con modelos y columnas explícitas; el histórico reutiliza el SQL plano ya justificado del lector.
 */
export async function readProductProfitability (
  deps: ProfitabilityDeps,
  productId: string,
  range: { startAt: string, endAt: string }
): Promise<ProductProfitabilityView | null> {
  const product = await models.Product.schema(deps.tenant).findOne({
    attributes: ['pId', 'pName', 'ProPrice', 'taxCode', 'priceIncludesTax', 'vat', 'carProId', 'manageStock'],
    where: { pId: productId },
    raw: true
  }) as unknown as ProductRow | null

  if (!product) return null

  const [taxProfile, categoryTaxes, layer, links, computation] = await Promise.all([
    loadTaxProfile(deps.storeId),
    loadCategoryTaxes(deps.storeId),
    // (unitType, unitId) es la clave primaria de la capa: a lo sumo una fila, findOne es determinista.
    models.InventoryCostLayer.schema(deps.tenant).findOne({
      attributes: ['qtyOnHand', 'valueMinor', 'costSource'], where: { idStore: deps.storeId, unitType: 'PRODUCT', unitId: productId }, raw: true
    }) as unknown as Promise<{ qtyOnHand: number | string, valueMinor: string | number | null, costSource: string | null } | null>,
    models.SupplierProduct.schema(deps.tenant).findAll({
      attributes: ['thirdPartyId', 'lastCostMinor', 'preferred', 'updatedAt'],
      where: { idStore: deps.storeId, unitType: 'PRODUCT', unitId: productId, lastCostMinor: { [Op.ne]: null } },
      order: [['preferred', 'DESC'], ['updatedAt', 'DESC']],
      limit: 1,
      raw: true
    }) as unknown as Promise<Array<{ thirdPartyId: string, lastCostMinor: string | number }>>,
    computeProfitability(deps, range, 'PRODUCT', productId)
  ])
  // Precio con la misma regla de dinero del cobro (máximo dos decimales); si el cobro lo rechazaría, no hay precio válido.
  let priceMinor: bigint | null = null

  try {
    priceMinor = product.ProPrice === null || product.ProPrice === undefined ? null : cents(product.ProPrice, 'ProPrice')
  } catch {
    priceMinor = null
  }
  // Impuesto de venta con el mismo resolvedor del cobro; un dato fiscal inválido deja la base indeterminada.
  let tax: ResolvedLineTax | null = null
  let taxDetermined = true

  try {
    const category = product.carProId ? categoryTaxes.get(product.carProId) ?? null : null

    // Con `raw: true` SQLite entrega 1/0 y el motor de cobro solo acepta booleanos.
    const priceIncludesTax = product.priceIncludesTax == null ? null : Boolean(product.priceIncludesTax)

    tax = resolveLineTax({ product: { ...product, priceIncludesTax }, category, store: taxProfile, at: new Date() })
  } catch {
    taxDetermined = false
  }
  const pricing = taxDetermined ? pricingRule(tax) : null
  const baseMinor = priceMinor !== null && priceMinor > 0n && pricing ? pricing.baseOf(priceMinor) : null

  if (priceMinor !== null && priceMinor > 0n && baseMinor === null) taxDetermined = false
  let taxMinor: bigint | null = null

  // Impuesto de una unidad con el motor de cobro: también cuando no está incluido en el precio (se agrega al cobrar).
  if (taxDetermined && priceMinor !== null && priceMinor > 0n) {
    try { taxMinor = tax ? computeLineTax(formatMinor(priceMinor), taxSpec(tax), 1).amountMinor : 0n } catch { taxMinor = null }
  }
  const stockManaged = isStockManaged(product.manageStock)

  const row = computation.rows.find(item => item.key === productId) ?? null
  const supplierLink = links[0] ?? null
  const assessment = assessProductProfitability({
    priceMinor,
    baseMinor,
    taxDetermined,
    taxMinor,
    stockManaged,
    pricing,
    layer: layer ? { qtyOnHand: Number(layer.qtyOnHand), valueMinor: big(layer.valueMinor), provisional: layer.costSource === 'PROVISIONAL' } : null,
    supplierLastCostMinor: supplierLink ? big(supplierLink.lastCostMinor) : null,
    history: row
      ? { units: row.units, revenueExTax: row.revenueExTax, cost: row.cost, unknownCostUnits: row.unknownCostUnits, saleUnits: row.saleUnits, saleCost: row.saleCost, taxedPeriod: computation.salesTaxMinor !== 0n }
      : null,
    // Los complementos del catálogo ya van en la fila; los que no tienen dueño podrían ser de este producto: se avisa.
    unattributedExtras: row !== null && computation.unattributedQty > 0,
    targetMarginPct: computation.targetMarginPct
  })
  let supplierName: string | null = null

  if (supplierLink && assessment.replacement) {
    const third = await models.ThirdParty.schema(deps.tenant).findOne({ attributes: ['name'], where: { id: supplierLink.thirdPartyId, idStore: deps.storeId }, raw: true }) as unknown as { name?: string | null } | null

    supplierName = third?.name ?? null
  }

  const { unit, history, replacement } = assessment

  return {
    productId: String(product.pId),
    productName: product.pName,
    verdict: assessment.verdict,
    alert: assessment.alert,
    targetMarginPct: assessment.targetMarginPct,
    taxLabel: tax ? getTaxCategory(tax.code).label : null,
    priceIncludesTax: tax ? tax.included : null,
    unit: {
      price: money(unit.priceMinor),
      base: money(unit.baseMinor),
      tax: money(unit.taxMinor),
      cost: money(unit.costMinor),
      costSource: unit.costSource,
      profit: money(unit.outcome.profit),
      marginPct: unit.outcome.marginPct,
      markupPct: unit.outcome.markupPct,
      verdict: unit.verdict
    },
    history: history
      ? { units: history.units, revenueExTax: money(history.revenueExTax), cost: money(history.cost), profit: money(history.profit), marginPct: history.marginPct, markupPct: history.markupPct, verdict: history.verdict }
      : null,
    replacement: replacement
      ? { cost: Number(replacement.costMinor) / 100, profit: money(replacement.profit), marginPct: replacement.marginPct, verdict: replacement.verdict }
      : null,
    supplierName,
    period: range,
    reasons: assessment.reasons.map(({ amountMinor, ...item }) => ({ ...item, amount: money(amountMinor) })),
    recommendations: assessment.recommendations.map(item => ({ code: item.code, price: money(item.priceMinor), cost: money(item.costMinor) }))
  }
}
