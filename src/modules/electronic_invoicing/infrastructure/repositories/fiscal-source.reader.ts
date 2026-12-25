import { StateProduct } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { saleHistoryViews } from '@modules/status_order/infrastructure/persistence/sale-history.views'
import { resolveLineTax } from '@modules/taxes/domain/resolve-line-tax'
import { isVatResponsible } from '@modules/taxes/domain/tax-profile'
import { loadCategoryTaxes } from '@modules/taxes/infrastructure/load-category-taxes'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { sequelizeSqlPort, type SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { getTenantName } from '@shared/utils/tenant.utils'
import { Op } from 'sequelize'

import {
 FiscalSourceError, type SaleFacts, type SoldLineFacts
} from '../../domain/build-document'
import type { FiscalParty, TaxSchemeCode } from '../../domain/fiscal-document'
import { minorOf, money } from '../../domain/fiscal-document'
import type { FiscalSourceReader, RefundSource } from '../../domain/ports'
import { FiscalCustomerModel } from '../db/sequelize/models/sequelize-fiscal.models'

type Row = Record<string, string | number | boolean | null>
const flag = (value: unknown): boolean => value === true || value === 1 || value === '1' || value === 'true'
const text = (value: unknown): string | null => value === null || value === undefined || value === '' ? null : String(value)
/** Tabla 13.3.4.2. La tarjeta no distingue débito de crédito y la billetera no tiene código propio: ZZZ («Otro»). */
const MEANS: Readonly<Record<string, string>> = { CASH: '10', BANK_TRANSFER: '47', CARD: 'ZZZ', DIGITAL_WALLET: 'ZZZ', OTHER: 'ZZZ' }

/**
 * Lee la venta congelada. SQL y no modelos: el historial de ventas vive en tablas particionadas por trimestre que
 * solo se consultan por sus proyecciones (sale-history.views); el rango acota la lectura a una partición.
 */
export class SequelizeFiscalSourceReader implements FiscalSourceReader {
  private readonly sql: SqlPort

  constructor (private readonly storeId: string) { this.sql = sequelizeSqlPort(storeId) }

  async sale (saleId: string): Promise<SaleFacts | null> {
    const [anchor] = await this.sql.query<{ createdAtMs: number | string }>(`SELECT "createdAtMs" FROM ${this.sql.table('sale_index')} WHERE "saleId" = :saleId`, { saleId })

    if (!anchor) return null
    const at = Number(anchor.createdAtMs)
    const views = await saleHistoryViews(this.sql, this.storeId, { fromMs: at, toMs: at + 1 })
    const [header] = await this.sql.query<Row>(`SELECT o."stPId", o."pCodeRef", o."id", o."taxEngineVersion", o."totalProductsPrice", o."discountAmount", o."netTotal", o."tip",
        o."valueDelivery", o."taxDeliveryTotal", o."taxDeliveryCode" FROM ${views.orders} o WHERE o."stPId" = :saleId`, { saleId })

    if (!header) return null
    const reference = String(header.pCodeRef)
    const params = { reference, saleId }
    const [sold, extras, payments, delivery] = await Promise.all([
      this.sql.query<Row>(`SELECT p."pId", p."pCode", p."ProBarCode", p."pName", p."ProQuantity", c."priceProduct", p."ProPrice", p."free", p."taxCode", p."taxKind", p."taxRate", p."taxIncluded",
          p."taxBase", p."taxAmount", p."taxAmountPerUnit", p."taxFamily", p."taxDianCode", p."taxSource"
        FROM ${views.sold} p JOIN ${views.carts} c ON c."pId" = p."pId" WHERE p."pCodeRef" = :reference ORDER BY p."pId"`, params),
      this.sql.query<Row>(`SELECT e."pId", e."extraName", e."extraPrice", e."quantity" FROM ${views.extrasSold} e WHERE e."pCodeRef" = :reference ORDER BY e."pId", e."exPid"`, params),
      this.sql.query<Row>(`SELECT "paymentKind", "amountAppliedMinor", "sessionId", "actorId" FROM ${this.sql.table('sale_payments')} WHERE "saleId" = :saleId AND "direction" = 'COLLECTION' AND "status" = 'CONFIRMED'`, params),
      this.sql.query<Row>(`SELECT "merchantRevenueMinor", "thirdPartyPayableMinor", "posChargeMinor" FROM ${this.sql.table('sale_deliveries')} WHERE "saleId" = :saleId`, params)
    ])
    const charged = minorOf(header.valueDelivery as string)

    if (charged > 0n && (!delivery[0] || BigInt(String(delivery[0].posChargeMinor)) !== charged)) {
      throw new FiscalSourceError('DELIVERY_UNCLASSIFIED', 'El domicilio de la venta no indica si es ingreso del comercio o de un tercero')
    }
    const byLine = new Map<string, Row[]>()

    for (const extra of extras) byLine.set(String(extra.pId), [...(byLine.get(String(extra.pId)) ?? []), extra])
    const main = [...payments].sort((a, b) => Number(b.amountAppliedMinor) - Number(a.amountAppliedMinor))[0]
    const deliveryTax = minorOf((header.taxDeliveryTotal as string | null) ?? 0)

    return {
      saleId, reference, createdAtMs: at, clientId: text(header.id), till: await this.till(main), taxEngineVersion: header.taxEngineVersion === null ? null : Number(header.taxEngineVersion),
      totalProductsPrice: header.totalProductsPrice as string, discountAmount: header.discountAmount as string | null, netTotal: header.netTotal as string, tip: (header.tip ?? 0) as string,
      ownDelivery: money(String(delivery[0]?.merchantRevenueMinor ?? '0')), thirdPartyDelivery: money(String(delivery[0]?.thirdPartyPayableMinor ?? '0')), deliveryTaxCode: text(header.taxDeliveryCode),
      deliveryTax: header.taxDeliveryCode ? await this.deliveryTax(views.taxLines, saleId, String(header.taxDeliveryCode), money(String(deliveryTax))) : null,
      paymentMeans: MEANS[String(main?.paymentKind)] ?? 'ZZZ',
      lines: sold.map((row): SoldLineFacts => ({
        lineId: String(row.pId), code: text(row.pCode), barcode: text(row.ProBarCode), name: String(row.pName ?? ''), quantity: Number(row.ProQuantity),
        unitPrice: row.priceProduct as string, catalogPrice: row.ProPrice as string, free: flag(row.free),
        extras: (byLine.get(String(row.pId)) ?? []).map(extra => ({ name: String(extra.extraName ?? ''), quantity: Number(extra.quantity), unitPrice: extra.extraPrice as string })),
        taxCode: text(row.taxCode), taxKind: text(row.taxKind), taxRate: row.taxRate as string | null, taxIncluded: flag(row.taxIncluded), taxBase: row.taxBase as string | null,
        taxAmount: row.taxAmount as string | null, taxAmountPerUnit: row.taxAmountPerUnit as string | null, taxFamily: text(row.taxFamily), taxDianCode: text(row.taxDianCode), taxSource: text(row.taxSource)
      }))
    }
  }

  private async till (payment: Row | undefined): Promise<SaleFacts['till']> {
    if (!payment?.sessionId) return null
    const [register] = await this.sql.query<Row>(`SELECT r."code", r."name" FROM ${this.sql.table('cash_sessions')} s JOIN ${this.sql.table('cash_registers')} r ON r."id" = s."registerId" WHERE s."id" = :sessionId`, { sessionId: payment.sessionId })
    const user = payment.actorId ? await models.User.schema('public').findOne({ where: { id: payment.actorId }, attributes: ['name', 'lastName'], raw: true }) as unknown as { name: string | null, lastName: string | null } | null : null
    const cashier = [user?.name, user?.lastName].filter(Boolean).join(' ').trim()

    return register && cashier !== '' ? { register: String(register.name ?? register.code), cashier } : null
  }

  private async deliveryTax (taxLines: string, saleId: string, code: string, amount: string): Promise<SaleFacts['deliveryTax']> {
    const [row] = await this.sql.query<Row>(`SELECT x."rate", x."dianCode" FROM ${taxLines} x WHERE x."saleId" = :saleId AND x."taxCode" = :code`, { saleId, code })

    if (!row) throw new FiscalSourceError('DELIVERY_TAX', 'El impuesto del domicilio no está en el desglose de la venta')

    if (!row.dianCode && minorOf(amount) > 0n) throw new FiscalSourceError('TAX_WITHOUT_SCHEME', 'El impuesto del domicilio no tiene tributo DIAN')

    return row.dianCode ? { scheme: String(row.dianCode) as TaxSchemeCode, rate: String(row.rate), amount } : null
  }

  async refund (refundId: string): Promise<RefundSource | null> {
    const [refund] = await this.sql.query<Row>(`SELECT "id", "saleId", "saleReference", "status", "amountMinor", "reason", "taxEngineVersion" FROM ${this.sql.table('sale_refunds')} WHERE "id" = :refundId`, { refundId })

    if (!refund) return null
    const items = await this.sql.query<Row>(`SELECT "shoppingCartId", "quantity", "amountMinor", "taxBaseMinor", "taxAmountMinor" FROM ${this.sql.table('sale_refund_items')} WHERE "refundId" = :refundId ORDER BY "shoppingCartId", "id"`, { refundId })

    return {
      refundId, saleId: String(refund.saleId), reference: String(refund.saleReference), completed: refund.status === 'COMPLETED', taxed: refund.taxEngineVersion !== null,
      amountMinor: String(refund.amountMinor), reason: String(refund.reason ?? ''), full: false,
      items: items.map(item => ({
        lineId: String(item.shoppingCartId), quantity: Number(item.quantity), amountMinor: String(item.amountMinor),
        taxBaseMinor: item.taxBaseMinor === null ? null : String(item.taxBaseMinor), taxAmountMinor: item.taxAmountMinor === null ? null : String(item.taxAmountMinor)
      }))
    }
  }

  async vatResponsible (at: Date): Promise<boolean> { return isVatResponsible(await loadTaxProfile(this.storeId, undefined, at)) }

  /**
   * Las ventas de hoy saldrían con su desglose: impuestos activos si el comercio responde por IVA y ningún producto
   * activo que la venta marcaría UNCLASSIFIED (la misma resolución por producto, categoría, actividad y comercio).
   */
  async taxesReady (at: Date): Promise<boolean> {
    const store = await loadTaxProfile(this.storeId, undefined, at)

    if (!store.taxEnabled) return !isVatResponsible(store)
    if (store.defaultTaxCode) return true
    const [rows, categories] = await Promise.all([
      models.Product.schema(getTenantName(this.storeId)).findAll({ where: { pState: StateProduct.ACTIVE, taxCode: { [Op.or]: [null, ''] } }, attributes: ['carProId'], group: ['carProId'], raw: true }) as unknown as Promise<Array<{ carProId: string | null }>>,
      loadCategoryTaxes(this.storeId)
    ])

    return rows.every(({ carProId }) => resolveLineTax({ product: {}, category: carProId ? categories.get(carProId) ?? null : null, store, at }) !== null)
  }

  async customer (clientId: string | null): Promise<FiscalParty | null> {
    if (!clientId || clientId === this.storeId) return null
    const row = await FiscalCustomerModel.schema(getTenantName(this.storeId)).findOne({ where: { clientId }, attributes: ['party'], raw: true }) as { party: string } | null

    return row ? JSON.parse(row.party) as FiscalParty : null
  }

  /**
   * Ventas concluidas y devoluciones confirmadas desde la activación sin intención fiscal: red de seguridad del outbox.
   * Una devolución cuya nota ya se registró a mano no debe otra.
   * Compara contra el índice de ventas en una sola consulta acotada.
   */
  async missing (sinceMs: number, limit = 200): Promise<Array<{ kind: 'SALE' | 'REFUND', id: string, reference: string }>> {
    const t = (name: string): string => this.sql.table(name)
    const sales = await this.sql.query<Row>(`SELECT i."saleId" AS "id", i."pCodeRef" AS "reference" FROM ${t('sale_index')} i JOIN ${t('order_status_types')} s ON s."idStatus" = i."idStatus"
      WHERE s."state" = 4 AND i."createdAtMs" >= :sinceMs AND NOT EXISTS (SELECT 1 FROM ${t('fiscal_intents')} f WHERE f."sourceKind" = 'SALE' AND f."sourceId" = i."saleId") ORDER BY i."createdAtMs" LIMIT :limit`, { sinceMs, limit })
    const refunds = await this.sql.query<Row>(`SELECT r."id" AS "id", r."saleReference" AS "reference" FROM ${t('sale_refunds')} r JOIN ${t('fiscal_intents')} s ON s."sourceKind" = 'SALE' AND s."sourceId" = r."saleId"
      WHERE r."status" = 'COMPLETED' AND NOT EXISTS (SELECT 1 FROM ${t('fiscal_intents')} f WHERE f."sourceKind" = 'REFUND' AND f."sourceId" = r."id")
        AND NOT EXISTS (SELECT 1 FROM ${t('sale_cancellation_operations')} c WHERE c."refundId" = r."id" AND c."fiscalStatus" = 'CREDIT_NOTE_ISSUED') LIMIT :limit`, { limit })

    return [...sales.map(row => ({ kind: 'SALE' as const, id: String(row.id), reference: String(row.reference) })), ...refunds.map(row => ({ kind: 'REFUND' as const, id: String(row.id), reference: String(row.reference) }))]
  }

  /** Cancelaciones que deben nota crédito y ya la tienen validada en producción. Parte de las notas: una cancelación anterior a la activación nunca la tendrá. */
  async cancellationsToClose (limit = 200): Promise<Array<{ operationId: string, fullNumber: string, issuedAtMs: number }>> {
    const t = (name: string): string => this.sql.table(name)
    const rows = await this.sql.query<Row>(`SELECT c."id" AS "operationId", d."fullNumber" AS "fullNumber", d."issuedAtMs" AS "issuedAtMs"
      FROM ${t('sale_cancellation_operations')} c JOIN ${t('fiscal_documents')} d ON d."sourceKind" = 'REFUND' AND d."sourceId" = c."refundId"
      WHERE c."fiscalStatus" = 'CREDIT_NOTE_PENDING' AND d."status" = 'ACCEPTED' AND d."environment" = 'PRODUCTION' LIMIT :limit`, { limit })

    return rows.map(row => ({ operationId: String(row.operationId), fullNumber: String(row.fullNumber), issuedAtMs: Number(row.issuedAtMs) }))
  }
}
