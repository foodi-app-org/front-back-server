import { SALE_COST_LINE } from '@modules/inventory_valuation/infrastructure/persistence/sale-cost-line.partition'
import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { saleHistoryViewsFor } from '@modules/status_order/infrastructure/persistence/sale-history.views'
import { type DiagnosticCheck, withReadOnly } from '@modules/taxes/infrastructure/tax-diagnostics'
import { assertSafeSchema } from '@shared/infrastructure/db/sequelize/migrations/unique-index'
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'
import type { Sequelize } from 'sequelize'

import { refundCostSourceId } from '../domain/purchase-posting-rules'

/**
 * Integridad contable de un comercio, SOLO LECTURA (auditoría 2026-12, C-01 y B-01). Complementa los chequeos de
 * `tax-diagnostics` y `reconcileSaleCost`: compras y proveedores, costo de ventas, cuenta, tercero y periodo de cada
 * asiento, asientos equilibrados duplicados, devoluciones por encima de lo vendido, kardex contra existencias y
 * saldos de dinero (banco negativo, fondos pendientes de liquidar). Fuente independiente del motor: lee documentos
 * fuente y el diario con SQL propio y nunca repara ni escribe. SQL plano: consultas de conciliación entre módulos
 * (agregaciones y subconsultas correlacionadas) sobre tablas de varios módulos; columnas explícitas.
 */
export type IntegrityQuery = (sql: string, replacements?: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>

export interface AccountingIntegrityReport {
  documentsWithoutEntry: string[]
  duplicatedEconomicEntries: string[]
  salesWithoutCost: string[]
  costAmountMismatch: string[]
  revenueMismatch: string[]
  wrongThirdParty: string[]
  wrongPeriod: string[]
  overRefunded: string[]
  kardexMismatch: string[]
  inventoryValueMismatch: string[]
}

export const EMPTY_INTEGRITY: AccountingIntegrityReport = {
  documentsWithoutEntry: [], duplicatedEconomicEntries: [], salesWithoutCost: [], costAmountMismatch: [], revenueMismatch: [],
  wrongThirdParty: [], wrongPeriod: [], overRefunded: [], kardexMismatch: [], inventoryValueMismatch: []
}

const OWN_ID = 'd."id"=e."sourceId"'
/**
 * Documento que respalda cada tipo de asiento repetible: [tabla, condición] sobre el documento `d` y el asiento `e`.
 * Un tipo ausente no se puede repetir con las mismas líneas (la venta va en ellas) o no tiene documento propio (ADJUSTMENT).
 */
const OWN_DOCUMENT: Record<string, ReadonlyArray<readonly [string, string]>> = {
  REFUND_PAYMENT: [['sale_refunds', 'd."paymentId"=e."sourceId" AND d."status"=\'COMPLETED\'']],
  PURCHASE_RECEIPT: [['goods_receipts', OWN_ID]],
  SUPPLIER_INVOICE: [['supplier_invoices', OWN_ID]],
  SUPPLIER_CREDIT_NOTE: [['supplier_credit_notes', OWN_ID]],
  SUPPLIER_PAYMENT: [['supplier_payments', OWN_ID]],
  ADVANCE_APPLICATION: [['supplier_payment_applications', 'd."entrySourceId"=e."sourceId"']],
  PURCHASE_RETURN: [['purchase_returns', OWN_ID]],
  SALE_CORRECTION: [['sale_corrections', `${OWN_ID} AND d."status"='APPLIED' AND d."kind"='PAYMENT'`]],
  EXPENSE_DOCUMENT: [['expenses', OWN_ID]],
  EXPENSE_PAYMENT: [['expense_payments', OWN_ID]],
  WALLET_RECEIPT: [['wallet_receipts', OWN_ID]],
  CASH_MOVEMENT: [['cash_movements', OWN_ID]],
  CASH_OPENING: [['cash_sessions', OWN_ID]],
  CASH_CLOSING_VARIANCE: [['cash_sessions', OWN_ID]],
  // Baja (kardex), sobrante y preparación (entrada de inventario) con prefijo; apertura valorada sin él.
  INVENTORY_VALUATION: [
    ['stock_history', 'e."sourceId" LIKE \'writeoff:%\' AND d."id"=SUBSTR(e."sourceId", 10) AND d."delta" < 0'],
    ['inventory_entries', 'd."id"=CASE WHEN e."sourceId" LIKE \'surplus:%\' THEN SUBSTR(e."sourceId", 9) WHEN e."sourceId" LIKE \'production:%\' THEN SUBSTR(e."sourceId", 12) ELSE e."sourceId" END'],
    ['inventory_openings', OWN_ID]
  ]
}
const bogotaDay = (value: unknown): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' })
  .format(new Date(String(value).includes('T') || String(value).endsWith('Z') ? String(value) : `${String(value).replace(' ', 'T')}Z`))

/**
 * Los diez controles de integridad (SQLite). `T` cita una tabla del comercio; `views` son las proyecciones del
 * historial ligero de ventas (ADR-P10) con los nombres anteriores.
 */
export async function accountingIntegrityChecks (q: IntegrityQuery, T: (name: string) => string, views: { orders: string, carts: string, sold: string }, store: string): Promise<AccountingIntegrityReport> {
  const ids = async (sql: string): Promise<string[]> => (await q(sql, { store })).map(row => String(row.id)).sort()
  const mapped = (concept: string) => `(SELECT m."accountId" FROM ${T('accounting_mappings')} m WHERE m."idStore"=:store AND m."concept" ${concept})`
  // 1. Documento contable sin su asiento (o con más de uno del mismo tipo).
  const documentsWithoutEntry = await ids(`
    SELECT 'receipt:' || r."id" AS id FROM ${T('goods_receipts')} r WHERE r."idStore"=:store
      AND (SELECT COUNT(e."id") FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='PURCHASE_RECEIPT' AND e."sourceId"=r."id") <> 1
    UNION SELECT 'invoice:' || i."id" AS id FROM ${T('supplier_invoices')} i WHERE i."idStore"=:store AND i."status"='POSTED' AND i."totalMinor" > 0
      AND (SELECT COUNT(e."id") FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType" IN ('SUPPLIER_INVOICE','PURCHASE_RECEIPT') AND e."sourceId"=i."id") <> 1
    UNION SELECT 'payment:' || p."id" AS id FROM ${T('supplier_payments')} p WHERE p."idStore"=:store AND p."status"='POSTED'
      AND (SELECT COUNT(e."id") FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='SUPPLIER_PAYMENT' AND e."sourceId"=p."id") <> 1
    UNION SELECT 'credit-note:' || n."id" AS id FROM ${T('supplier_credit_notes')} n WHERE n."idStore"=:store
      AND (SELECT COUNT(e."id") FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='SUPPLIER_CREDIT_NOTE' AND e."sourceId"=n."id") <> 1
    UNION SELECT 'correction:' || k."id" AS id FROM ${T('sale_corrections')} k WHERE k."idStore"=:store AND k."status"='APPLIED' AND k."kind"='PAYMENT'
      AND (SELECT COUNT(e."id") FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='SALE_CORRECTION' AND e."sourceId"=k."id") <> 1
    UNION SELECT 'refund-payment:' || p."id" AS id FROM ${T('sale_payments')} p WHERE p."idStore"=:store AND p."direction"='REFUND' AND p."status"='CONFIRMED' AND (p."amountAppliedMinor" > 0 OR p."settlementAmountMinor" > 0)
      AND (SELECT COUNT(e."id") FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='REFUND_PAYMENT' AND e."sourceId"=p."id") <> 1
      -- Venta mixta: un solo asiento por devolución, identificado por el pago del primer tramo.
      AND NOT EXISTS (SELECT 1 FROM ${T('sale_refund_legs')} g WHERE g."paymentId"=p."id" AND g."position">0)
    -- Los demás tramos van dentro de ese asiento: exactamente uno los menciona y ninguno es suyo.
    UNION SELECT 'refund-leg:' || p."id" AS id FROM ${T('sale_payments')} p INNER JOIN ${T('sale_refund_legs')} g ON g."paymentId"=p."id" AND g."position">0
      WHERE p."idStore"=:store AND p."direction"='REFUND' AND p."status"='CONFIRMED' AND (p."amountAppliedMinor" > 0 OR p."settlementAmountMinor" > 0)
      AND ((SELECT COUNT(DISTINCT l."entryId") FROM ${T('journal_entry_lines')} l INNER JOIN ${T('journal_entries')} e ON e."id"=l."entryId" WHERE e."idStore"=:store AND e."sourceType"='REFUND_PAYMENT' AND l."paymentId"=p."id") <> 1
        OR EXISTS (SELECT 1 FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='REFUND_PAYMENT' AND e."sourceId"=p."id"))`)
  // 2. Dos asientos con el mismo tipo y exactamente las mismas líneas (cuenta, importes, venta, tercero): equilibrados pero duplicados.
  const signatures = await q(`SELECT e."id" AS id, e."sourceType" AS st, l."accountId" AS a, l."debitMinor" AS d, l."creditMinor" AS c, l."saleId" AS s, l."thirdPartyId" AS tp
    FROM ${T('journal_entries')} e JOIN ${T('journal_entry_lines')} l ON l."entryId"=e."id" WHERE e."idStore"=:store AND e."reversalOf" IS NULL ORDER BY e."id", l."lineNo"`, { store })
  const byEntry = new Map<string, string[]>()

  for (const r of signatures) byEntry.set(String(r.id), [...(byEntry.get(String(r.id)) ?? []), `${String(r.st)}|${String(r.a)}|${String(r.d)}|${String(r.c)}|${String(r.s)}|${String(r.tp)}`])
  // Líneas de costo congelado de TODAS las particiones (cada venta vive en la de su trimestre).
  const costPort = { query: q as SqlPort['query'], exec: async () => { throw new Error('Diagnóstico de solo lectura') }, table: T } as SqlPort
  let costRows: Array<Record<string, unknown>> = []

  for (const part of await partitionRouter.forRange(costPort, SALE_COST_LINE, null, null)) {
    // concat y no push(...): un trimestre con cientos de miles de costos desborda la pila.
    costRows = costRows.concat(await q(`SELECT c."saleId" AS sale, c."kind" AS kind, c."docRef" AS doc, c."unitId" AS unit, CAST(c."costMinor" AS TEXT) AS cost FROM ${String(part)} c WHERE c."saleId" IS NOT NULL`))
  }
  // Hechos repetibles (dos devoluciones, mermas, recepciones o pagos iguales) son asientos distintos solo si cada uno
  // apunta a su propio documento existente. Sin documento propio, el segundo es un duplicado.
  const groups = new Map<string, string[]>()

  for (const [id, lines] of byEntry) {
    const key = lines.slice().sort().join('#')

    groups.set(key, [...(groups.get(key) ?? []), id])
  }
  const repeated = [...groups.values()].filter(group => group.length > 1)
  const typeOf = new Map(signatures.map(row => [String(row.id), String(row.st)]))
  const documented = new Set<string>()

  for (const st of new Set(repeated.map(([first]) => typeOf.get(first) ?? ''))) {
    if (st === 'REFUND_COST') {
      const returned = new Set(costRows.filter(row => row.kind === 'RETURN').map(row => refundCostSourceId(String(row.doc), String(row.unit))))

      for (const row of await q(`SELECT e."id" AS id, e."sourceId" AS source FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='REFUND_COST'`, { store })) {
        if (returned.has(String(row.source))) documented.add(String(row.id))
      }
    } else if (OWN_DOCUMENT[st]) {
      const exists = OWN_DOCUMENT[st].map(([table, condition]) => `EXISTS (SELECT 1 FROM ${T(table)} d WHERE ${condition})`).join(' OR ')

      for (const row of await q(`SELECT e."id" AS id FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"=:st AND (${exists})`, { store, st })) documented.add(String(row.id))
    }
  }
  const duplicatedEconomicEntries = repeated.flatMap(([first, ...rest]) => rest.filter(id => !documented.has(first) || !documented.has(id)).map(id => `${first}=${id}`))
  // 3/4. Costo de ventas: venta con costo conocido (sale_cost_line) sin asiento SALE_COST, o importe distinto. Las líneas
  // de costo desconocido (null) no llevan asiento: solo son hallazgo si la unidad controlaba inventario (consulta siguiente).
  const soldCost = new Map<string, bigint>()
  const knownUnits = new Set<string>()

  for (const row of costRows) {
    if (row.kind !== 'SALE' || row.cost == null) continue
    soldCost.set(String(row.sale), (soldCost.get(String(row.sale)) ?? 0n) + BigInt(String(row.cost)))
    knownUnits.add(`${String(row.sale)}|${String(row.unit)}`)
  }
  const posted = new Map((await q(`SELECT l."saleId" AS sale, CAST(SUM(l."debitMinor") - SUM(l."creditMinor") AS TEXT) AS cost FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId"
    WHERE e."idStore"=:store AND e."sourceType"='SALE_COST' AND l."accountId" IN ${mapped('=\'COST_OF_SALES\'')} GROUP BY l."saleId"`, { store })).map(r => [String(r.sale), BigInt(String(r.cost))]))
  const salesWithoutCost: string[] = []
  const costAmountMismatch: string[] = []

  for (const [sale, cost] of soldCost) {
    if (!posted.has(sale)) { if (cost !== 0n) salesWithoutCost.push(sale) } else if (posted.get(sale) !== cost) costAmountMismatch.push(sale)
  }
  // Venta cobrada que sacó unidades del inventario (salida en el kardex, propia o de la receta) sin costo conocido.
  for (const row of await q(`
    SELECT DISTINCT o."stPId" AS sale, h."pId" AS unit FROM ${views.orders} o JOIN ${T('sale_payments')} p ON p."saleId"=o."stPId" AND p."direction"='COLLECTION' AND p."status"='CONFIRMED'
      JOIN ${T('stock_history')} h ON h."sourceDocType"='SALE' AND h."sourceDocId"=o."pCodeRef" AND h."delta" < 0
    WHERE o."idStore"=:store
      AND NOT EXISTS (SELECT 1 FROM ${T('journal_entries')} e JOIN ${T('journal_entry_lines')} l ON l."entryId"=e."id" WHERE e."sourceType"='SALE_COST' AND l."saleId"=o."stPId")`, { store })) {
    if (!knownUnits.has(`${String(row.sale)}|${String(row.unit)}`)) salesWithoutCost.push(String(row.sale))
  }

  // 5. Ingreso + impuesto acreditados en los asientos de cobro de una venta = neto de la mercancía de la venta (cabecera)
  // + impuestos que no salen de la mercancía: el del domicilio propio (se resta de su ingreso) y el fijo por unidad de
  // las cortesías (lo asume el comercio), los dos leídos de la venta y no del asiento.
  const revenueMismatch = await ids(`
    SELECT o."stPId" AS id FROM ${views.orders} o
      LEFT JOIN (SELECT c."pCodeRef" AS ref, SUM(ROUND(c."taxAmount" * 100)) AS "taxMinor" FROM ${views.sold} c WHERE c."free"=1 AND c."taxKind"='PER_UNIT' GROUP BY c."pCodeRef") g ON g.ref=o."pCodeRef"
    WHERE o."idStore"=:store AND EXISTS (SELECT 1 FROM ${T('sale_payments')} p WHERE p."saleId"=o."stPId" AND p."direction"='COLLECTION' AND p."status"='CONFIRMED')
      AND ROUND(o."netTotal" * 100) + CASE WHEN o."taxEngineVersion" >= 1 THEN ROUND(COALESCE(o."taxDeliveryTotal",0) * 100)
        + COALESCE(g."taxMinor",0) ELSE 0 END
        <> (SELECT COALESCE(SUM(l."creditMinor"),0) - COALESCE(SUM(l."debitMinor"),0) FROM ${T('journal_entry_lines')} l JOIN ${T('journal_entries')} e ON e."id"=l."entryId"
        WHERE e."sourceType"='SALE_PAYMENT' AND l."saleId"=o."stPId" AND l."accountId" IN ${mapped('IN (\'SALES_REVENUE\',\'TAX_PAYABLE_VAT\',\'TAX_PAYABLE_INC\')')})`)
  // 6. Tercero: la línea de proveedores del asiento debe llevar el tercero del documento.
  const wrongThirdParty = await ids(`
    SELECT 'invoice:' || i."id" AS id FROM ${T('supplier_invoices')} i JOIN ${T('journal_entries')} e ON e."sourceType"='SUPPLIER_INVOICE' AND e."sourceId"=i."id"
      JOIN ${T('journal_entry_lines')} l ON l."entryId"=e."id" AND l."accountId" IN ${mapped('=\'ACCOUNTS_PAYABLE\'')}
    WHERE i."idStore"=:store AND (l."thirdPartyId" IS NULL OR l."thirdPartyId"<>i."thirdPartyId")
    UNION SELECT 'payment:' || p."id" AS id FROM ${T('supplier_payments')} p JOIN ${T('journal_entries')} e ON e."sourceType"='SUPPLIER_PAYMENT' AND e."sourceId"=p."id"
      JOIN ${T('journal_entry_lines')} l ON l."entryId"=e."id" AND l."accountId" IN ${mapped('=\'ACCOUNTS_PAYABLE\'')}
    WHERE p."idStore"=:store AND (l."thirdPartyId" IS NULL OR l."thirdPartyId"<>p."thirdPartyId")
    UNION SELECT 'credit-note:' || n."id" AS id FROM ${T('supplier_credit_notes')} n JOIN ${T('journal_entries')} e ON e."sourceType"='SUPPLIER_CREDIT_NOTE' AND e."sourceId"=n."id"
      JOIN ${T('journal_entry_lines')} l ON l."entryId"=e."id" AND l."accountId" IN ${mapped('=\'ACCOUNTS_PAYABLE\'')}
    WHERE n."idStore"=:store AND (l."thirdPartyId" IS NULL OR l."thirdPartyId"<>n."thirdPartyId")`)
  // 7. Periodo: la fecha contable del asiento = la del documento (proveedores) o el día de Bogotá del cobro/reembolso.
  const wrongPeriod = await ids(`
    SELECT 'doc:' || e."id" AS id FROM ${T('journal_entries')} e
      LEFT JOIN ${T('goods_receipts')} r ON e."sourceType"='PURCHASE_RECEIPT' AND r."id"=e."sourceId"
      LEFT JOIN ${T('supplier_invoices')} i ON e."sourceType"='SUPPLIER_INVOICE' AND i."id"=e."sourceId"
      LEFT JOIN ${T('supplier_payments')} p ON e."sourceType"='SUPPLIER_PAYMENT' AND p."id"=e."sourceId"
      LEFT JOIN ${T('supplier_credit_notes')} n ON e."sourceType"='SUPPLIER_CREDIT_NOTE' AND n."id"=e."sourceId"
    WHERE e."idStore"=:store AND COALESCE(r."accountingDate", i."accountingDate", p."accountingDate", n."accountingDate") IS NOT NULL
      AND e."accountingDate" <> COALESCE(r."accountingDate", i."accountingDate", p."accountingDate", n."accountingDate")`)

  for (const row of await q(`SELECT e."id" AS id, e."accountingDate" AS day, p."confirmedAt" AS at FROM ${T('journal_entries')} e JOIN ${T('sale_payments')} p ON p."id"=e."sourceId"
    WHERE e."idStore"=:store AND e."sourceType" IN ('SALE_PAYMENT','REFUND_PAYMENT') AND p."confirmedAt" IS NOT NULL`, { store })) {
    if (bogotaDay(row.at) !== String(row.day)) wrongPeriod.push(`payment:${String(row.id)}`)
  }

  // 8. Devoluciones completadas por encima del neto de la venta.
  const overRefunded = await ids(`
    SELECT o."stPId" AS id FROM ${views.orders} o WHERE o."idStore"=:store
      AND (SELECT COALESCE(SUM(f."amountMinor"),0) FROM ${T('sale_refunds')} f WHERE f."saleId"=o."stPId" AND f."status"='COMPLETED') > ROUND(o."netTotal" * 100)
    UNION SELECT 'refund:' || f."id" AS id FROM ${T('sale_refunds')} f WHERE f."idStore"=:store AND f."status"='COMPLETED'
      AND (SELECT COUNT(p."id") FROM ${T('sale_payments')} p WHERE p."direction"='REFUND' AND p."status"='CONFIRMED' AND p."id"=f."paymentId") <> 1
    UNION SELECT 'legs:' || f."id" AS id FROM ${T('sale_refunds')} f JOIN ${T('sale_refund_legs')} g ON g."refundId"=f."id"
      LEFT JOIN ${T('sale_payments')} p ON p."id"=g."paymentId" AND p."direction"='REFUND' AND p."status"='CONFIRMED' AND p."originalPaymentId"=g."originalPaymentId"
      WHERE f."idStore"=:store AND f."status"='COMPLETED' GROUP BY f."id", f."amountMinor" HAVING COALESCE(SUM(p."amountAppliedMinor"),0) <> f."amountMinor"
    UNION SELECT 'shared-payment:' || f."paymentId" AS id FROM ${T('sale_refunds')} f WHERE f."idStore"=:store AND f."status"='COMPLETED' AND f."paymentId" IS NOT NULL
      GROUP BY f."paymentId" HAVING COUNT(f."id") > 1
    UNION SELECT 'line:' || i."shoppingCartId" AS id FROM ${T('sale_refund_items')} i JOIN ${T('sale_refunds')} f ON f."id"=i."refundId" AND f."status"='COMPLETED'
      JOIN ${views.carts} c ON c."shoppingCartId"=i."shoppingCartId"
      WHERE f."idStore"=:store GROUP BY i."shoppingCartId", c."cantProducts" HAVING SUM(i."quantity") > c."cantProducts"`)
  // 9. Kardex: suma de movimientos = existencias del producto; capa valorada = existencias.
  // Una sola agregación del kardex (por producto recorría todo el historial). CAST: "pId" es UUID, de afinidad numérica en
  // SQLite, y sin él el cruce con texto no usa índice.
  let kardexMismatch = await ids(`
    SELECT 'stock:' || pm."pId" AS id FROM ${T('product_models')} pm
      LEFT JOIN (SELECT "pId",SUM("delta") AS qty FROM ${T('stock_history')} GROUP BY "pId") h ON h."pId"=CAST(pm."pId" AS TEXT)
    WHERE pm."idStore"=:store AND pm."manageStock"=1 AND pm."stock" <> COALESCE(h.qty,0)
    UNION SELECT 'layer:' || pm."pId" AS id FROM ${T('product_models')} pm JOIN ${T('inventory_cost_layers')} c ON c."unitType"='PRODUCT' AND c."unitId"=pm."pId"
    WHERE pm."idStore"=:store AND pm."manageStock"=1 AND c."qtyOnHand" <> pm."stock"
    UNION SELECT 'layer:' || x."exPid" AS id FROM ${T('products_extras')} x JOIN ${T('inventory_cost_layers')} c ON c."unitType"='EXTRA' AND c."unitId"=x."exPid"
    WHERE x."idStore"=:store AND x."manageStock"=1 AND c."qtyOnHand" <> x."stock"`)

  // Procedencia: Σ lotes = existencia física. Solo unidades que ya tienen lotes (una sin movimientos aún se concilia sola).
  if ((await q('SELECT name FROM sqlite_master WHERE type=\'table\' AND name=:name', { name: T('inventory_lots').replace(/["`]/g, '') })).length > 0) {
    kardexMismatch = kardexMismatch.concat(await ids(`
      SELECT 'lots:' || pm."pId" AS id FROM ${T('product_models')} pm JOIN (SELECT "unitId",SUM("qtyOnHand") AS qty FROM ${T('inventory_lots')} WHERE "unitType"='PRODUCT' GROUP BY "unitId") l ON l."unitId"=pm."pId"
      WHERE pm."idStore"=:store AND pm."manageStock"=1 AND l.qty <> MAX(0,pm."stock")
      UNION SELECT 'lots:' || x."exPid" AS id FROM ${T('products_extras')} x JOIN (SELECT "unitId",SUM("qtyOnHand") AS qty FROM ${T('inventory_lots')} WHERE "unitType"='EXTRA' GROUP BY "unitId") l ON l."unitId"=x."exPid"
      WHERE x."idStore"=:store AND x."manageStock"=1 AND l.qty <> MAX(0,x."stock")
      UNION SELECT 'lot-overcommitted:' || l."id" AS id FROM ${T('inventory_lots')} l WHERE l."qtyOnHand">0 AND l."blockedQty"+(SELECT COALESCE(SUM(a."qty"),0) FROM ${T('inventory_lot_allocations')} a
        JOIN ${T('inventory_reservations')} r ON r."reservationId"=a."reservationId" AND r."status"='ACTIVE' WHERE a."lotId"=l."id") > l."qtyOnHand"
      UNION SELECT 'reservation-lots:' || a."reservationId" AS id FROM ${T('inventory_lot_allocations')} a JOIN ${T('inventory_reservations')} r ON r."reservationId"=a."reservationId" AND r."status"='ACTIVE'
        GROUP BY a."reservationId",r."quantity",r."consumedQty",r."releasedQty" HAVING SUM(a."qty") > r."quantity"-r."consumedQty"-r."releasedQty"`))
  }

  // 10. Valor: la suma de las capas es el saldo de 1435, sin tolerancia. Una unidad sin costo (null) no está ni en la
  // capa ni en el libro; la que controlaba inventario y dejó de hacerlo conserva las dos.
  const [valued] = await q(`SELECT CAST(COALESCE(SUM(c."valueMinor"),0) AS TEXT) AS value FROM ${T('inventory_cost_layers')} c WHERE c."idStore"=:store`, { store })
  const layersMinor = BigInt(String(valued?.value ?? '0'))
  const inventoryMinor = (await conceptBalance(q, T, store, 'INVENTORY')).balanceMinor
  const inventoryValueMismatch = layersMinor === inventoryMinor ? [] : [`capas=${layersMinor};libro=${inventoryMinor}`]

  return {
    documentsWithoutEntry, duplicatedEconomicEntries: duplicatedEconomicEntries.sort(), salesWithoutCost: [...new Set(salesWithoutCost)].sort(),
    costAmountMismatch: costAmountMismatch.sort(), revenueMismatch, wrongThirdParty, wrongPeriod: wrongPeriod.sort(), overRefunded, kardexMismatch, inventoryValueMismatch
  }
}

/** Saldo (débito − crédito, centavos exactos) de la cuenta mapeada a un concepto. */
async function conceptBalance (q: IntegrityQuery, T: (name: string) => string, store: string, concept: string): Promise<{ code: string | null, balanceMinor: bigint }> {
  const [row] = await q(`SELECT a."code" AS code, CAST(COALESCE(SUM(l."debitMinor"),0) AS TEXT) AS debit, CAST(COALESCE(SUM(l."creditMinor"),0) AS TEXT) AS credit
    FROM ${T('accounting_mappings')} m JOIN ${T('accounting_accounts')} a ON a."id"=m."accountId"
    LEFT JOIN ${T('journal_entry_lines')} l ON l."accountId"=a."id" AND l."idStore"=:store
    WHERE m."idStore"=:store AND m."concept"=:concept GROUP BY a."code"`, { store, concept })

  if (!row) return { code: null, balanceMinor: 0n }

  return { code: String(row.code), balanceMinor: BigInt(String(row.debit ?? 0)) - BigInt(String(row.credit ?? 0)) }
}

/**
 * B-01: saldos de dinero tal como están en el libro, sin interpretarlos como dinero disponible.
 * - `bankNegative`: la cuenta de banco (concepto BANK_ACCOUNT) con saldo acreedor. Hoy la aplicación solo la acredita
 *   (pagos a proveedores y gastos por banco); no hay vía para registrar su saldo inicial ni su ingreso (decisión pendiente).
 * - `pendingSettlement`: cobros no efectivo aún en la cuenta puente (COLLECTION_BANK_TRANSFER). No existe liquidación.
 */
export async function moneyBalanceChecks (q: IntegrityQuery, T: (name: string) => string, store: string): Promise<{ bank: { code: string | null, balanceMinor: string, negative: boolean }, pendingSettlement: { code: string | null, balanceMinor: string, oldestCollection: string | null } }> {
  const bank = await conceptBalance(q, T, store, 'BANK_ACCOUNT')
  const pending = await conceptBalance(q, T, store, 'COLLECTION_BANK_TRANSFER')
  const [oldest] = await q(`SELECT MIN(e."accountingDate") AS day FROM ${T('journal_entries')} e WHERE e."idStore"=:store AND e."sourceType"='SALE_PAYMENT'
    AND EXISTS (SELECT 1 FROM ${T('journal_entry_lines')} l JOIN ${T('accounting_mappings')} m ON m."accountId"=l."accountId" AND m."idStore"=:store
      WHERE l."entryId"=e."id" AND m."concept"='COLLECTION_BANK_TRANSFER' AND l."debitMinor">0)`, { store })

  return {
    bank: { code: bank.code, balanceMinor: bank.balanceMinor.toString(), negative: bank.balanceMinor < 0n },
    pendingSettlement: { code: pending.code, balanceMinor: pending.balanceMinor.toString(), oldestCollection: pending.balanceMinor === 0n ? null : (oldest?.day ? String(oldest.day) : null) }
  }
}

export interface AccountingDiagnosticsReport { schema: string, idStore: string, dialect: string, generatedAt: string, checks: DiagnosticCheck[] }

const SAMPLE = 50
const REQUIRED = ['journal_entries', 'journal_entry_lines', 'accounting_accounts', 'accounting_mappings', 'sale_index', 'partition_registry']

/** Diagnóstico contable del comercio en solo lectura (`withReadOnly`: PRAGMA query_only en SQLite). Nunca repara. */
export async function runAccountingDiagnostics (db: Sequelize, input: { schema: string, idStore: string }): Promise<AccountingDiagnosticsReport> {
  const { schema, idStore } = input

  assertSafeSchema(schema)
  const dialect = db.getDialect()
  const generatedAt = new Date().toISOString()

  if (dialect !== 'sqlite') {
    return { schema, idStore, dialect, generatedAt, checks: [{ key: 'accountingIntegrity', status: 'SKIPPED', count: 0, detail: 'Solo SQLite: usa el historial ligero de ventas y las particiones de costo locales.' }] }
  }
  const T = (name: string) => `"${schema}.${name}"`

  return await withReadOnly(db, async select => {
    const q: IntegrityQuery = async (sql, replacements = {}) => await select<Record<string, unknown>>(sql, replacements)
    const existing = new Set((await q('SELECT name FROM sqlite_master WHERE type IN (\'table\', \'view\')')).map(row => String(row.name)))
    const missing = REQUIRED.filter(name => !existing.has(`${schema}.${name}`))

    if (missing.length > 0) return { schema, idStore, dialect, generatedAt, checks: [{ key: 'accountingIntegrity', status: 'SKIPPED' as const, count: 0, detail: `tablas faltantes: ${missing.join(', ')}` }] }
    const views = await saleHistoryViewsFor(idStore, select as never, T)
    const report = await accountingIntegrityChecks(q, T, views, idStore)
    const checks: DiagnosticCheck[] = Object.entries(report).map(([key, ids]) => ({ key, status: ids.length > 0 ? 'WARN' : 'OK', count: ids.length, detail: ids.slice(0, SAMPLE) }))
    const money = await moneyBalanceChecks(q, T, idStore)

    checks.push({ key: 'bankNegative', status: money.bank.negative ? 'WARN' : 'OK', count: money.bank.negative ? 1 : 0, detail: money.bank })
    // R-01: devoluciones externas pendientes (no vencen ni crean pasivo: sin regla aprobada); se informan con su antigüedad.
    const [pending] = existing.has(`${schema}.sale_refunds`)
      ? await q(`SELECT COUNT("id") AS n, CAST(COALESCE(SUM("amountMinor"),0) AS TEXT) AS amount, MIN("requestedAt") AS oldest FROM ${T('sale_refunds')} WHERE "idStore"=:store AND "status"='PENDING_EXTERNAL'`, { store: idStore })
      : [{ n: 0, amount: '0', oldest: null }]
    const pendingCount = Number(pending?.n ?? 0)

    checks.push({ key: 'pendingRefunds', status: pendingCount > 0 ? 'WARN' : 'OK', count: pendingCount, detail: { amountMinor: String(pending?.amount ?? '0'), oldestRequestedAt: pending?.oldest ? String(pending.oldest) : null } })
    checks.push({ key: 'pendingSettlement', status: money.pendingSettlement.balanceMinor !== '0' ? 'WARN' : 'OK', count: money.pendingSettlement.balanceMinor !== '0' ? 1 : 0, detail: money.pendingSettlement })

    return { schema, idStore, dialect, generatedAt, checks }
  })
}
