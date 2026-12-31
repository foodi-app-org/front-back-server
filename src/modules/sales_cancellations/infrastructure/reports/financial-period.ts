import { getRefundSettlementLedger } from '@modules/sales_refunds/infrastructure/repositories/refund-settlement-ledger.repository'
import { QueryTypes, type Sequelize } from 'sequelize'

import { msOf,saleViewsForTenant } from '../../../status_order/infrastructure/persistence/sale-history.views'
import {
dateAtUtc, decimalToMinor, localDateOf
} from '../../domain/financial-money'
export { amountToCop, dateAtUtc, decimalToMinor, localDateOf } from '../../domain/financial-money'

interface SaleRow {
  saleId:string; saleReference:string; createdAt:string; netTotal:string|number|null
  gross:string|number|null; paymentMethod:string|null; collections:number|string|null
  tip:string|number|null; delivery:string|number|null
}
export interface FinancialActivity {
  saleCount:number
  originalMerchandiseMinor:string
  refundsConfirmedMinor:string
  netMerchandiseMinor:string
  byDay:Array<{day:string;sales:number;originalMinor:string;refundedMinor:string;netMinor:string}>
  byPaymentMethod:Array<{paymentMethod:string;sales:number;originalMinor:string;refundedMinor:string;netMinor:string}>
  /** Explicit warning: provider verification is separate from internal accounting verification. */
  providerUnverifiedRefunds:number
}
interface Bucket {sales:number;original:bigint;refunded:bigint}
const empty=():Bucket=>({ sales:0,original:0n,refunded:0n })
const accumulate=(m:Map<string,Bucket>,k:string,sale:bigint,refund:bigint,isSale:boolean=false) => {
  const b=m.get(k)??empty()

b.original+=sale;b.refunded+=refund;b.sales+=isSale?1:0;m.set(k,b)
}
const output=(m:Map<string,Bucket>,field:'day'|'paymentMethod')=>[...m].sort((a,b)=>a[0].localeCompare(b[0]))
  .map(([key,b])=>({ [field]:key,sales:b.sales,originalMinor:b.original.toString(),
    refundedMinor:b.refunded.toString(),netMinor:(b.original-b.refunded).toString() }))

/**
 * Query service (infrastructure: it reads the sale tables with Sequelize). Has no production caller
 * today; kept for the period report and its integration test.
 *
 * Authoritative, FAIL-CLOSED period view. Refunds belong to their confirmation date,
 * including refunds of sales from earlier periods. No SQL SUM over decimal money.
 * Historical products sold remain historical, NOT net stock delivered.
 */
export async function financialPeriodActivity(input:{
  db:Sequelize;tenant:string;storeId:string;startAt:string;endAt:string;timezone:string
}):Promise<FinancialActivity> {
  const { db,tenant,storeId,timezone }=input

  if(!/^tenant_[a-zA-Z0-9_-]+$/.test(tenant)||!storeId)throw Error('REPORT_INVALID_TENANT')
  const table=(name:string)=>db.getDialect()==='sqlite'?`"${tenant}.${name}"`:`"${tenant}"."${name}"`
  const start=dateAtUtc(input.startAt),end=dateAtUtc(input.endAt)

  if(start>=end)throw Error('REPORT_INVALID_RANGE')
  // H7: the method is the one of the sale's CONFIRMED collection (sale_payments), same rule as the
  // salesByPaymentMethod report; the header payId is only the legacy fallback for sales without any
  // sale_payments row. Refunds below are already attributed to their original payment's method.
  const sales=await db.query<SaleRow>(`
    SELECT o."stPId" AS "saleId",o."pCodeRef" AS "saleReference",o."createdAt" AS "createdAt",
           o."netTotal",o."totalProductsPrice" AS "gross",o."tip" AS "tip",o."valueDelivery" AS "delivery",COALESCE(pm."name",'Sin registrar') AS "paymentMethod",
           sp."collections" AS "collections"
    FROM ${(await saleViewsForTenant(tenant)).orders} o
    JOIN ${table('order_status_types')} st ON st."idStatus"=o."idStatus"
    LEFT JOIN (SELECT p."saleId",MIN(p."payId") AS "payId",COUNT(DISTINCT p."payId") AS "collections" FROM ${table('sale_payments')} p
      WHERE p."idStore"=:store AND p."direction"='COLLECTION' AND p."status"='CONFIRMED' GROUP BY p."saleId") sp ON sp."saleId"=o."stPId"
    LEFT JOIN ${table('payment_methods')} pm ON pm."payId"=CASE WHEN sp."saleId" IS NOT NULL THEN sp."payId"
      WHEN NOT EXISTS (SELECT 1 FROM ${table('sale_payments')} x WHERE x."saleId"=o."stPId") THEN o."payId" END
    WHERE o."idStore"=:store AND st."state"=4
      AND o."createdAtMs" >= ${msOf(':startAt')} AND o."createdAtMs" < ${msOf(':endAt')}
    ORDER BY o."createdAt",o."stPId" LIMIT 50001`,
    { type:QueryTypes.SELECT,replacements:{ store:storeId,startAt:input.startAt,endAt:input.endAt } })

  if(sales.length>50000)throw Error('REPORT_SALES_LIMIT')
  // Mixed sale: its merchandise is attributed to its payments in the same order refunds use (cash first, then by id), so a
  // full refund leaves every method at zero.
  // H13: `collections` counts DISTINCT methods, so a legacy duplicate of the same method is not a split: its
  // method is unique and the amount still comes from the sale header (one row per sale, never doubled).
  const mixedIds=sales.filter(sale=>Number(sale.collections??0)>1).map(sale=>sale.saleId)
  const parts:Array<{saleId:string;methodName:string|null;amountMinor:string|number}>=[]

  for(let i=0;i<mixedIds.length;i+=500)parts.push(...await db.query<typeof parts[number]>(`
    SELECT p."saleId",COALESCE(pm."name",p."methodNameSnapshot") AS "methodName",p."amountAppliedMinor" AS "amountMinor"
    FROM ${table('sale_payments')} p LEFT JOIN ${table('payment_methods')} pm ON pm."payId"=p."payId"
    WHERE p."idStore"=:store AND p."direction"='COLLECTION' AND p."status"='CONFIRMED' AND p."saleId" IN (:ids)
    ORDER BY p."saleId",CASE WHEN p."paymentKind"='CASH' THEN 0 ELSE 1 END,p."id"`,
    { type:QueryTypes.SELECT,replacements:{ store:storeId,ids:mixedIds.slice(i,i+500) } }))
  const refund=await getRefundSettlementLedger(db,tenant,storeId,start,end)

  if(refund.rows.some(row=>!row.accountingVerified))throw Error('REPORT_UNVERIFIED_REFUND_EVIDENCE')
  let original=0n,refunded=0n
  const byDay=new Map<string,Bucket>(),byMethod=new Map<string,Bucket>()

  for(const sale of sales){
    const amount=decimalToMinor(sale.netTotal??sale.gross)

    original+=amount
    accumulate(byDay,localDateOf(sale.createdAt,timezone),amount,0n,true)
    let left=amount
    const own=parts.filter(item=>item.saleId===sale.saleId)

    // Los cobros deben sumar exactamente mercancía + propina + domicilio; si no, no se adivina el reparto.
    if(own.length&&own.reduce((sum,part)=>sum+BigInt(String(part.amountMinor)),0n)!==amount+decimalToMinor(sale.tip??0)+decimalToMinor(sale.delivery??0))
      throw Error('REPORT_SPLIT_PAYMENT_MISMATCH')
    for(const part of own){
      const share=BigInt(String(part.amountMinor))<left?BigInt(String(part.amountMinor)):left

      left-=share
      accumulate(byMethod,part.methodName??'Sin registrar',share,0n,true)
    }
    if(Number(sale.collections??0)>1){if(left!==0n)throw Error('REPORT_SPLIT_PAYMENT_MISMATCH')}
    else accumulate(byMethod,sale.paymentMethod??'Sin registrar',amount,0n,true)
  }
  // Match refund to its ORIGINAL method, not the method used to execute an administrative transfer.
  const ids=refund.rows.map(r=>r.refundId)
  const methodRows=ids.length?await db.query<{refundId:string;methodName:string|null;amountMinor:string|number}>(`
    SELECT r."id" AS "refundId",COALESCE(g."amountMinor",r."amountMinor") AS "amountMinor",COALESCE(pm."name",'Sin registrar') AS "methodName"
    FROM ${table('sale_refunds')} r
    LEFT JOIN ${table('sale_refund_legs')} g ON g."refundId"=r."id" AND g."idStore"=r."idStore"
    JOIN ${table('sale_payments')} op ON op."id"=COALESCE(g."originalPaymentId",r."originalPaymentId") AND op."idStore"=r."idStore"
    LEFT JOIN ${table('payment_methods')} pm ON pm."payId"=op."payId"
    WHERE r."idStore"=:store AND r."id" IN (:ids)`,
    { type:QueryTypes.SELECT,replacements:{ store:storeId,ids } }):[]

  if(new Set(methodRows.map(row=>row.refundId)).size!==ids.length)throw Error('REPORT_REFUND_PAYMENT_LOOKUP_INCOMPLETE')
  for(const row of refund.rows){
    if(!row.confirmedAt)throw Error('REPORT_REFUND_CONFIRMATION_MISSING')
    const amount=BigInt(row.amountMinor)

    refunded+=amount
    accumulate(byDay,localDateOf(row.confirmedAt,timezone),0n,amount)
    for(const part of methodRows.filter(item=>item.refundId===row.refundId))accumulate(byMethod,part.methodName??'Sin registrar',0n,BigInt(String(part.amountMinor)))
  }
  if(original>BigInt(Number.MAX_SAFE_INTEGER)||refunded>BigInt(Number.MAX_SAFE_INTEGER))throw Error('REPORT_AMOUNT_UNSAFE')

  return { saleCount:sales.length,originalMerchandiseMinor:original.toString(),
    refundsConfirmedMinor:refunded.toString(),netMerchandiseMinor:(original-refunded).toString(),
    byDay:output(byDay,'day') as FinancialActivity['byDay'],
    byPaymentMethod:output(byMethod,'paymentMethod') as FinancialActivity['byPaymentMethod'],
    providerUnverifiedRefunds:refund.rows.filter(row=>row.providerVerified===false).length }
}
