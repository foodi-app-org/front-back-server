import { randomUUID } from 'node:crypto'

import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { frozenTaxCategory, soldLineTax, type SoldTaxSnapshot } from '@modules/taxes/domain/sale-tax-snapshot'
import type { GroupTables, SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import type { TaxSummaryRow } from 'exact-cart-totals'
import type { Transaction } from 'sequelize'

import type { PricingRow } from '../../application/sale-pricing'
import { money, positiveQuantity } from '../../application/sale-pricing-policy'
import { SALE_HISTORY_GROUP } from './sale-history.partitions'
import { SALE_INDEX_AMOUNT_COLUMNS, saleIndexAmountSql } from './sale-index-amounts'

/**
 * Writes a sale into the light history tables (ADR-P10) through the seams RegisterSaleUseCase
 * already has (cart, catalog.readSoldRows, taxes, orders.create). The use case is unchanged.
 *
 * The use case writes lines first and the header last (the header needs the totals of the lines),
 * while a line references its sale by `saleNo`. So the first line of a transaction opens a draft
 * header row (same transaction, same partition) and `createHeader` completes it and registers the
 * sale in `sale_index`. Nothing is visible outside the transaction until it commits; a rollback
 * removes the draft with everything else.
 *
 * One writer per tenant and process; the draft state is keyed by the transaction object.
 */
interface Draft {
  sql: SqlPort
  tables: GroupTables
  saleNo: number
  saleId: string
  pCodeRef: string
  cartRef: string
  createdAt: Date
  /** lineId → lineNo */
  lines: Map<string, number>
  /** extraNo → id the use case gave the sold extra (it re-reads extras by that id to verify them). */
  extraIds: Map<number, string>
}

export interface SaleLineInput {
  pId: string
  shoppingCartRefCode: string
  pCodeRef: string
  priceProduct: unknown
  /** Precio de catálogo con el que se vendió (corrección de una venta); por defecto, el vigente. */
  catalogPrice?: unknown
  free?: boolean
  cantProducts: unknown
  idUser?: string | null
  comments?: string | null
  refCodePid?: string | null
}

export interface CatalogSnapshot {
  pName: string
  pCode: string
  ProPrice: unknown
  carProId: string | null
  ProBarCode: string | null
  itemType: string | null
  vat: unknown
  taxCode: string | null
  priceIncludesTax: unknown
}

export interface SoldExtraInput { pId: string, exPid?: string, originalExPid: string, extraName: string, extraPrice: unknown, quantity: unknown }

export interface SoldOptionalInput {
  pId: string
  opExPid: string
  OptionalProName: string
  code?: string | null
  numbersOptionalOnly?: number | null
  numbersOptionalMin?: number | null
  required?: number | boolean | null
  ExtProductFoodsSubOptionalAll?: Array<{ opSubExPid: string, OptionalSubProName: string, exCodeOptionExtra: string, exCode: string }> | null
}

export class SaleHistoryWriteError extends Error {
  constructor (message: string, readonly code: string) {
    super(message)
    this.name = 'SaleHistoryWriteError'
  }
}

const bool = (value: unknown): number => (value === true || value === 1 || value === '1' ? 1 : 0)

export class SaleHistoryWriter {
  private readonly drafts = new WeakMap<object, Draft>()

  constructor (
    private readonly idStore: string,
    /** Reads the catalog product inside the sale transaction (the price was already locked). */
    private readonly catalogProduct: (pId: string, transaction: Transaction) => Promise<CatalogSnapshot | null>,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** The open draft of this transaction, created by its first line. */
  private async draft (transaction: Transaction, pCodeRef: string, cartRef: string): Promise<Draft> {
    const existing = this.drafts.get(transaction)

    if (existing) {
      if (existing.pCodeRef !== pCodeRef) throw new SaleHistoryWriteError('Una transacción solo registra una venta', 'SALE_DRAFT_MISMATCH')

      return existing
    }
    const sql = sequelizeSqlPort(this.idStore, transaction)
    const createdAt = this.now()
    const tables = await partitionRouter.forWrite(sql, SALE_HISTORY_GROUP, createdAt)
    const saleId = randomUUID()

    // A committed sale with this reference makes this INSERT fail with a unique violation: the use
    // case then resolves the retry exactly as it did with the old header table.
    await sql.exec(`INSERT INTO ${tables.sale} ("saleId","pCodeRef","shoppingCartRefCode","createdAtMs","totalProductsPrice")
      VALUES (:saleId, :pCodeRef, :cartRef, :at, 0)`, { saleId, pCodeRef, cartRef, at: createdAt.getTime() })
    const [row] = await sql.query<{ saleNo: number | string }>(`SELECT "saleNo" FROM ${tables.sale} WHERE "saleId" = :saleId`, { saleId })
    const draft: Draft = { sql, tables, saleNo: Number(row.saleNo), saleId, pCodeRef, cartRef, createdAt, lines: new Map(), extraIds: new Map() }

    this.drafts.set(transaction, draft)

    return draft
  }

  private current (transaction: Transaction): Draft {
    const draft = this.drafts.get(transaction)

    if (!draft) throw new SaleHistoryWriteError('No hay una venta en curso en esta transacción', 'SALE_DRAFT_MISSING')

    return draft
  }

  private lineNo (draft: Draft, lineId: string): number {
    const lineNo = draft.lines.get(lineId)

    if (lineNo === undefined) throw new SaleHistoryWriteError(`La línea ${lineId} no pertenece a la venta`, 'SALE_LINE_UNKNOWN')

    return lineNo
  }

  /** Copies the catalog product as it is now into a sold line. Returns the line id as both cart id and sold id. */
  async createLine (line: SaleLineInput, transaction: Transaction): Promise<{ success: boolean, message?: string, data: Record<string, unknown> | null }> {
    const draft = await this.draft(transaction, String(line.pCodeRef), String(line.shoppingCartRefCode))
    const product = await this.catalogProduct(String(line.pId), transaction)

    if (!product) throw new SaleHistoryWriteError(`Product with pId=${line.pId} not found`, 'SALE_PRODUCT_NOT_FOUND')
    const lineId = randomUUID()

    await draft.sql.exec(`INSERT INTO ${draft.tables.sale_line} ("saleNo","lineId","refCodePid","productId","categoryId","sellerId","name","code","barcode","itemType",
        "unitPrice","catalogPrice","quantity","free","comments")
      VALUES (:saleNo,:lineId,:refCodePid,:productId,:categoryId,:sellerId,:name,:code,:barcode,:itemType,:unitPrice,:catalogPrice,:quantity,:free,:comments)`, {
      saleNo: draft.saleNo, lineId, refCodePid: line.refCodePid ?? null, productId: String(line.pId), categoryId: product.carProId ?? null,
      sellerId: line.idUser ?? null, name: String(product.pName ?? ''), code: String(product.pCode ?? ''), barcode: product.ProBarCode ?? null,
      itemType: product.itemType ?? null, unitPrice: money(line.priceProduct, 'line.priceProduct'), catalogPrice: money(line.catalogPrice ?? product.ProPrice ?? 0, 'line.catalogPrice'),
      quantity: positiveQuantity(line.cantProducts, 'line.quantity'), free: bool(line.free), comments: line.comments ?? null
    })
    // Fiscal fields are written only by recordLineTaxes (the snapshot the sale was charged with); a sale
    // without taxes keeps them empty, exactly as before.
    const [row] = await draft.sql.query<{ lineNo: number | string }>(`SELECT "lineNo" FROM ${draft.tables.sale_line} WHERE "lineId" = :lineId`, { lineId })

    draft.lines.set(lineId, Number(row.lineNo))

    return { success: true, data: { ...line, pId: lineId, shoppingCartId: lineId } }
  }

  async createSoldExtras (rows: readonly SoldExtraInput[], transaction: Transaction): Promise<{ success: boolean, message?: string }> {
    const draft = this.current(transaction)

    for (const extra of rows) {
      const lineNo = this.lineNo(draft, String(extra.pId))

      await draft.sql.exec(`INSERT INTO ${draft.tables.sale_line_extra} ("lineNo","extraId","name","unitPrice","quantity")
        VALUES (:lineNo,:extraId,:name,:unitPrice,:quantity)`, {
        lineNo, extraId: String(extra.originalExPid), name: String(extra.extraName),
        unitPrice: money(extra.extraPrice, 'extra.price'), quantity: positiveQuantity(extra.quantity, 'extra.quantity')
      })
      const [row] = await draft.sql.query<{ extraNo: number | string }>(
        `SELECT max("extraNo") AS "extraNo" FROM ${draft.tables.sale_line_extra} WHERE "lineNo" = :lineNo`, { lineNo })

      draft.extraIds.set(Number(row.extraNo), String(extra.exPid ?? extra.originalExPid))
    }

    return { success: true }
  }

  /** Optional groups and the sub-options chosen, as the POS sent them (same rule as before). */
  async createSoldOptionals (rows: readonly SoldOptionalInput[], transaction: Transaction): Promise<{ success: boolean, message?: string }> {
    const draft = this.current(transaction)

    for (const optional of rows) {
      const lineNo = this.lineNo(draft, String(optional.pId))
      const required = bool(optional.required)

      await draft.sql.exec(`INSERT INTO ${draft.tables.sale_line_optional} ("lineNo","optionalId","code","name","required","maxChoices","minChoices")
        VALUES (:lineNo,:optionalId,:code,:name,:required,:maxChoices,:minChoices)`, {
        lineNo, optionalId: String(optional.opExPid), code: optional.code ?? null, name: String(optional.OptionalProName), required,
        maxChoices: optional.numbersOptionalOnly ?? null, minChoices: optional.numbersOptionalMin ?? (required === 1 ? 1 : 0)
      })
      const [row] = await draft.sql.query<{ optionalNo: number | string }>(
        `SELECT max("optionalNo") AS "optionalNo" FROM ${draft.tables.sale_line_optional} WHERE "lineNo" = :lineNo`, { lineNo })

      for (const sub of optional.ExtProductFoodsSubOptionalAll ?? []) {
        await draft.sql.exec(`INSERT INTO ${draft.tables.sale_line_sub_optional} ("optionalNo","subOptionalId","code","groupCode","name")
          VALUES (:optionalNo,:subOptionalId,:code,:groupCode,:name)`, {
          optionalNo: Number(row.optionalNo), subOptionalId: String(sub.opSubExPid), code: String(sub.exCode),
          groupCode: String(sub.exCodeOptionExtra), name: String(sub.OptionalSubProName)
        })
      }
    }

    return { success: true }
  }

  /** TAX-2.3 fiscal snapshot of each line. */
  async recordLineTaxes (lines: ReadonlyArray<{ soldPid: string, pCodeRef: string, snapshot: SoldTaxSnapshot }>, transaction: Transaction): Promise<void> {
    const draft = this.current(transaction)

    for (const { soldPid, snapshot } of lines) {
      this.lineNo(draft, soldPid)
      await draft.sql.exec(`UPDATE ${draft.tables.sale_line} SET "taxCode"=:taxCode,"taxKind"=:taxKind,"taxRate"=:taxRate,"taxIncluded"=:taxIncluded,
          "taxBase"=:taxBase,"taxAmount"=:taxAmount,"taxAmountPerUnit"=:taxAmountPerUnit,"eaId"=:eaId,"taxFamily"=:taxFamily,"taxDianCode"=:taxDianCode,"taxSource"=:taxSource
        WHERE "lineId"=:lineId`, {
        lineId: soldPid, taxCode: snapshot.taxCode, taxKind: snapshot.taxKind, taxRate: snapshot.taxRate, taxIncluded: bool(snapshot.taxIncluded),
        taxBase: snapshot.taxBase, taxAmount: snapshot.taxAmount, taxAmountPerUnit: snapshot.taxAmountPerUnit ?? null, eaId: snapshot.eaId ?? null,
        taxFamily: snapshot.taxFamily ?? null, taxDianCode: snapshot.taxDianCode ?? null, taxSource: snapshot.taxSource ?? null
      })
    }
  }

  /** The persisted lines of the sale in progress, in the shape the pricing verification reads. */
  async readSoldRows (_cartRef: string, pCodeRef: string, transaction: Transaction): Promise<PricingRow[]> {
    const draft = this.current(transaction)

    if (draft.pCodeRef !== pCodeRef) throw new SaleHistoryWriteError('La relectura no corresponde a la venta en curso', 'SALE_DRAFT_MISMATCH')
    const lines = await draft.sql.query<Record<string, unknown>>(
      `SELECT * FROM ${draft.tables.sale_line} WHERE "saleNo" = :saleNo ORDER BY "lineNo"`, { saleNo: draft.saleNo })
    const extras = await draft.sql.query<Record<string, unknown>>(
      `SELECT e.* FROM ${draft.tables.sale_line_extra} e JOIN ${draft.tables.sale_line} l ON l."lineNo" = e."lineNo"
       WHERE l."saleNo" = :saleNo ORDER BY e."extraNo"`, { saleNo: draft.saleNo })
    const extrasByLine = new Map<number, Array<Record<string, unknown>>>()

    for (const extra of extras) extrasByLine.set(Number(extra.lineNo), [...(extrasByLine.get(Number(extra.lineNo)) ?? []), extra])

    return lines.map(line => {
      const tax = soldLineTax(line)

      return {
        shoppingCartId: String(line.lineId), idStore: this.idStore,
        priceProduct: money(line.unitPrice, 'sold.priceProduct'),
        cantProducts: positiveQuantity(line.quantity, 'sold.cantProducts'),
        free: bool(line.free) === 1,
        ...(tax ? { tax } : {}),
        products: {
          ProPrice: money(line.catalogPrice ?? line.unitPrice, 'sold.ProPrice'), free: bool(line.free),
          dataExtra: (extrasByLine.get(Number(line.lineNo)) ?? []).map(extra => ({
            exPid: draft.extraIds.get(Number(extra.extraNo)) ?? String(extra.extraId), extraPrice: money(extra.unitPrice, 'sold.extraPrice'), quantity: positiveQuantity(extra.quantity, 'sold.extra.quantity')
          }))
        }
      } as unknown as PricingRow
    })
  }

  /** Completes the draft header and registers the sale in sale_index. Echoes the header like the old create. */
  async createHeader (value: Record<string, unknown>, transaction: Transaction): Promise<{ success: boolean, message?: string, data: Record<string, unknown> | null }> {
    const draft = this.current(transaction)

    if (String(value.pCodeRef) !== draft.pCodeRef) throw new SaleHistoryWriteError('La cabecera no corresponde a la venta en curso', 'SALE_DRAFT_MISMATCH')
    const createdAt = value.createdAt instanceof Date ? value.createdAt : draft.createdAt

    await draft.sql.exec(`UPDATE ${draft.tables.sale} SET "clientId"=:clientId,"createdAtMs"=:at,"channel"=:channel,"pickUp"=:pickUp,"payId"=:payId,
        "tableId"=:tableId,"tableSessionId"=:tableSessionId,"tableNameSnapshot"=:tableName,"tableSectionSnapshot"=:tableSection,"locationUser"=:locationUser,
        "totalProductsPrice"=:totalProductsPrice,"discountType"=:discountType,"discountValue"=:discountValue,"discountAmount"=:discountAmount,
        "discountAppliedBy"=:discountAppliedBy,"netTotal"=:netTotal,"valueDelivery"=:valueDelivery,"tip"=:tip,"change"=:change,
        "taxEngineVersion"=:taxEngineVersion,"taxIncludedTotal"=:taxIncludedTotal,"taxAddedTotal"=:taxAddedTotal,"taxDeliveryTotal"=:taxDeliveryTotal,"taxDeliveryCode"=:taxDeliveryCode
      WHERE "saleNo"=:saleNo`, {
      saleNo: draft.saleNo, clientId: value.id ?? null, at: createdAt.getTime(), channel: value.channel ?? 0, pickUp: value.pickUp ?? 0, payId: value.payId ?? null,
      tableId: value.tableId ?? null, tableSessionId: value.tableSessionId ?? null, tableName: value.tableNameSnapshot ?? null, tableSection: value.tableSectionSnapshot ?? null,
      locationUser: value.locationUser ?? null, totalProductsPrice: value.totalProductsPrice ?? 0, discountType: value.discountType ?? null,
      discountValue: value.discountValue ?? null, discountAmount: value.discountAmount ?? null, discountAppliedBy: value.discountAppliedBy ?? null,
      netTotal: value.netTotal ?? null, valueDelivery: value.valueDelivery ?? 0, tip: value.tip ?? 0, change: value.change ?? 0,
      taxEngineVersion: value.taxEngineVersion ?? null, taxIncludedTotal: value.taxIncludedTotal ?? null, taxAddedTotal: value.taxAddedTotal ?? null,
      taxDeliveryTotal: value.taxDeliveryTotal ?? null, taxDeliveryCode: value.taxDeliveryCode ?? null
    })
    // Amounts come from the header just written (one definition, sale-index-amounts.ts): the sale
    // counters (sale-totals.ts) add them in this same transaction.
    const postgres = draft.sql.dialect === 'postgres'
    const amounts = saleIndexAmountSql('o', postgres ? 'postgres' : 'sqlite')

    await draft.sql.exec(`INSERT INTO ${draft.sql.table('sale_index')} ("saleId","pCodeRef","partitionKey","saleNo","createdAtMs","channel","tableId","netTotal","idStatus","boardStatusId","pSState","updatedAtMs",${SALE_INDEX_AMOUNT_COLUMNS.map(c => `"${c}"`).join(',')})
      SELECT :saleId,:pCodeRef,:partitionKey,:saleNo,:at,:channel,:tableId,:netTotal,:idStatus,:boardStatusId,:pSState,:at,${SALE_INDEX_AMOUNT_COLUMNS.map(c => amounts[c]).join(',')}
      FROM ${draft.tables.sale} o WHERE o."saleNo" = :saleNo`, {
      saleId: draft.saleId, pCodeRef: draft.pCodeRef, partitionKey: draft.tables.partitionKey, saleNo: draft.saleNo, at: createdAt.getTime(),
      channel: value.channel ?? 0, tableId: value.tableId ?? null, netTotal: value.netTotal ?? null, idStatus: String(value.idStatus),
      boardStatusId: value.boardStatusId ?? null, pSState: String(value.pSState ?? '1')
    })
    // INSERT … SELECT writes nothing if the header were missing: never register a sale without it.
    const [{ inserted }] = await draft.sql.query<{ inserted: number }>(postgres
      ? `SELECT COUNT(*) AS "inserted" FROM ${draft.sql.table('sale_index')} WHERE "saleId" = :saleId`
      : 'SELECT changes() AS "inserted"', { saleId: draft.saleId })

    if (Number(inserted) !== 1) throw new SaleHistoryWriteError('La venta no quedó registrada en el índice', 'SALE_INDEX_NOT_WRITTEN')

    return { success: true, message: 'Sale registered', data: { ...value, stPId: draft.saleId, idStore: this.idStore, createdAt, updatedAt: createdAt } }
  }

  /** TAX-2.3 per-rate breakdown. The primary key (sale, code, kind, rate) rejects a duplicate on retry. */
  async recordSaleTaxLines (input: { saleId: string, rows: ReadonlyArray<TaxSummaryRow & { eaId?: string | null }> }, transaction: Transaction): Promise<void> {
    const draft = this.current(transaction)

    if (input.saleId !== draft.saleId) throw new SaleHistoryWriteError('El desglose no corresponde a la venta en curso', 'SALE_DRAFT_MISMATCH')
    for (const row of input.rows) {
      const { taxFamily, taxDianCode } = frozenTaxCategory(row.code)

      await draft.sql.exec(`INSERT INTO ${draft.tables.sale_tax} ("saleNo","taxCode","taxKind","rate","base","tax","lineCount","eaId","family","dianCode")
        VALUES (:saleNo,:taxCode,:taxKind,:rate,:base,:tax,:lineCount,:eaId,:family,:dianCode)`, {
        saleNo: draft.saleNo, taxCode: row.code, taxKind: row.kind, rate: row.rate, base: row.base, tax: row.tax, lineCount: row.lines,
        eaId: row.eaId ?? null, family: taxFamily, dianCode: taxDianCode
      })
    }
  }
}
