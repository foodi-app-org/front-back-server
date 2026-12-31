import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'

/**
 * Reads sales from the light history tables (ADR-P10) and returns them in the shapes the current
 * repositories return (sale header row; cart lines with `products`, `dataExtra`, `dataOptional`
 * and `ExtProductFoodsSubOptionalAll`), so the GraphQL layer and the use cases do not change.
 *
 * A sale is located through `sale_index` (one lookup), then read from its partition by primary
 * key and indexes: never by scanning partitions.
 */
export interface SaleLocation { saleId: string, pCodeRef: string, partitionKey: string, saleNo: number }

type Row = Record<string, unknown>

const fromMs = (value: unknown): Date | null => (value == null ? null : new Date(Number(value)))

export class SaleHistoryReader {
  constructor (private readonly idStore: string) {}

  async locate (sql: SqlPort, by: { pCodeRef?: string, saleId?: string }): Promise<SaleLocation | null> {
    const [field, value] = by.saleId ? ['saleId', by.saleId] : ['pCodeRef', by.pCodeRef]

    if (!value) return null
    const [row] = await sql.query<Row>(`SELECT "saleId","pCodeRef","partitionKey","saleNo" FROM ${sql.table('sale_index')} WHERE "${field}" = :value`, { value })

    return row ? { saleId: String(row.saleId), pCodeRef: String(row.pCodeRef), partitionKey: String(row.partitionKey), saleNo: Number(row.saleNo) } : null
  }

  /** The sale header in the shape of the former `orders_statuses` row (state comes from sale_index). */
  async header (sql: SqlPort, by: { pCodeRef?: string, saleId?: string }): Promise<Row | null> {
    const location = await this.locate(sql, by)

    if (!location) return null
    const sale = await partitionRouter.forKey(sql, 'sale', location.partitionKey)
    const [row] = await sql.query<Row>(`SELECT s.*, i."idStatus", i."boardStatusId", i."pSState", i."updatedAtMs"
      FROM ${sale} s JOIN ${sql.table('sale_index')} i ON i."saleId" = s."saleId" WHERE s."saleNo" = :saleNo`, { saleNo: location.saleNo })

    if (!row) return null

    return toHeader(row, this.idStore)
  }

  /** Lines of a sale with their add-ons, in the shape of the former cart lines. */
  async lines (sql: SqlPort, location: SaleLocation): Promise<Row[]> {
    const [line, extra, optional, sub] = await Promise.all(['sale_line', 'sale_line_extra', 'sale_line_optional', 'sale_line_sub_optional']
      .map(logical => partitionRouter.forKey(sql, logical, location.partitionKey)))
    const [header] = await sql.query<Row>(`SELECT "shoppingCartRefCode","pCodeRef","createdAtMs" FROM ${await partitionRouter.forKey(sql, 'sale', location.partitionKey)} WHERE "saleNo" = :saleNo`, { saleNo: location.saleNo })
    const lines = await sql.query<Row>(`SELECT * FROM ${line} WHERE "saleNo" = :saleNo ORDER BY "lineNo"`, { saleNo: location.saleNo })

    if (lines.length === 0) return []
    const lineNos = lines.map(row => Number(row.lineNo))
    const extras = await sql.query<Row>(`SELECT * FROM ${extra} WHERE "lineNo" IN (:lineNos) ORDER BY "extraNo"`, { lineNos })
    const optionals = await sql.query<Row>(`SELECT * FROM ${optional} WHERE "lineNo" IN (:lineNos) ORDER BY "optionalNo"`, { lineNos })
    const subs = optionals.length
      ? await sql.query<Row>(`SELECT * FROM ${sub} WHERE "optionalNo" IN (:optionalNos) ORDER BY "subOptionalNo"`, { optionalNos: optionals.map(row => Number(row.optionalNo)) })
      : []
    const at = fromMs(header?.createdAtMs)
    const group = <K extends string>(rows: Row[], key: K): Map<number, Row[]> => {
      const map = new Map<number, Row[]>()

      for (const row of rows) map.set(Number(row[key]), [...(map.get(Number(row[key])) ?? []), row])

      return map
    }
    const extrasByLine = group(extras, 'lineNo')
    const optionalsByLine = group(optionals, 'lineNo')
    const subsByOptional = group(subs, 'optionalNo')
    const common = { idStore: this.idStore, pCodeRef: String(header?.pCodeRef ?? location.pCodeRef), createdAt: at, updatedAt: at }

    return lines.map(row => {
      const lineId = String(row.lineId)
      const products = {
        ...common,
        pId: lineId,
        optionalProductId: row.productId,
        carProId: row.categoryId,
        pName: row.name,
        pCode: row.code,
        ProBarCode: row.barcode,
        itemType: row.itemType,
        ProPrice: row.catalogPrice ?? row.unitPrice,
        ProQuantity: row.quantity,
        free: Number(row.free),
        discount: row.discount,
        vat: row.vat,
        taxCode: row.taxCode,
        priceIncludesTax: row.priceIncludesTax,
        taxRate: row.taxRate,
        taxIncluded: row.taxIncluded,
        taxBase: row.taxBase,
        taxAmount: row.taxAmount,
        taxKind: row.taxKind,
        taxAmountPerUnit: row.taxAmountPerUnit,
        eaId: row.eaId,
        taxFamily: row.taxFamily,
        taxDianCode: row.taxDianCode,
        taxSource: row.taxSource,
        pState: 1,
        dataExtra: (extrasByLine.get(Number(row.lineNo)) ?? []).map(item => ({
          ...common, exPid: String(item.extraNo), pId: lineId, originalExPid: item.extraId, extraName: item.name,
          extraPrice: item.unitPrice, quantity: item.quantity, required: item.required, exState: 1
        })),
        dataOptional: (optionalsByLine.get(Number(row.lineNo)) ?? []).map(item => ({
          ...common, opExPid: String(item.optionalNo), pId: lineId, originalExtraId: item.optionalId, OptionalProName: item.name,
          code: item.code, required: item.required, numbersOptionalOnly: item.maxChoices, numbersOptionalMin: item.minChoices, state: 1,
          ExtProductFoodsSubOptionalAll: (subsByOptional.get(Number(item.optionalNo)) ?? []).map(choice => ({
            ...common, opSubExPid: String(choice.subOptionalNo), opExPid: String(item.optionalNo), pId: lineId, optionalSubExtraId: choice.subOptionalId,
            OptionalSubProName: choice.name, exCodeOptionExtra: choice.groupCode, exCode: choice.code, state: 1
          }))
        }))
      }

      return {
        ...common,
        shoppingCartId: lineId,
        pId: lineId,
        idUser: row.sellerId,
        shoppingCartRefCode: header?.shoppingCartRefCode,
        refCodePid: row.refCodePid,
        priceProduct: row.unitPrice,
        cantProducts: row.quantity,
        free: Number(row.free) === 1,
        comments: row.comments,
        sState: 1,
        products
      }
    })
  }
}

/** Header row with the former column names. Mutable state (status, board, line state) comes from sale_index. */
export function toHeader (row: Row, idStore: string): Row {
  const createdAt = fromMs(row.createdAtMs)

  return {
    stPId: row.saleId,
    id: row.clientId,
    idStore,
    idStatus: row.idStatus,
    boardStatusId: row.boardStatusId ?? null,
    pSState: row.pSState,
    pCodeRef: row.pCodeRef,
    shoppingCartRefCode: row.shoppingCartRefCode,
    tableId: row.tableId,
    tableSessionId: row.tableSessionId,
    tableNameSnapshot: row.tableNameSnapshot,
    tableSectionSnapshot: row.tableSectionSnapshot,
    locationUser: row.locationUser,
    totalProductsPrice: row.totalProductsPrice,
    discount: null,
    discountType: row.discountType,
    discountValue: row.discountValue,
    discountAmount: row.discountAmount,
    discountAppliedBy: row.discountAppliedBy,
    netTotal: row.netTotal,
    valueDelivery: row.valueDelivery,
    tip: row.tip,
    change: row.change,
    taxEngineVersion: row.taxEngineVersion,
    taxIncludedTotal: row.taxIncludedTotal,
    taxAddedTotal: row.taxAddedTotal,
    taxDeliveryTotal: row.taxDeliveryTotal,
    taxDeliveryCode: row.taxDeliveryCode,
    payId: row.payId,
    pickUp: row.pickUp,
    channel: row.channel,
    createdAt,
    updatedAt: fromMs(row.updatedAtMs) ?? createdAt
  }
}
