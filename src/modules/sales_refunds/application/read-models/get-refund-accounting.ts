import { tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { CashRepository, TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import { decimalMinor } from '../../../cash_management/domain/services/cash-money'
import { salesOf } from '../../../status_order/domain/ports/sale-records.port'
import { MAX_SALE_LINES } from '../../../status_order/domain/sale-limits'
import { classifyRefundOrder, projectRefundOrderLines } from '../../domain/order-refund-projection'
import {
 reconcileRefundFinancials, type RefundLedgerRow, type RefundPaymentEvidence
} from '../../domain/reconcile-refund-financials'
import {
 expectedRestocksForSale, type RefundInventoryLine, type SoldInventoryLine
} from '../../domain/refund-kardex-reconciliation'
import { auditRefundKardexQuantitative } from '../../infrastructure/repositories/refund-kardex-reconciliation'

type RefundItem = RefundInventoryLine & { amountMinor:string }
const units = (n:unknown):number => { const x=Number(n)

if(!Number.isSafeInteger(x)||x<0)throw Error('REFUND_INVALID_SOLD_QUANTITY')

return x }

/** Complete sale-date accounting statement, read-only and scoped to original immutable snapshots. */
export class GetRefundAccounting {
  constructor(private readonly repo: CashRepository) {}

  execute(saleReference:string) {
    if(!saleReference || saleReference.length>100)throw Error('REFUND_INVALID_REFERENCE')
    const read = async(tx:TransactionPort) => {
      const sales=salesOf(tx)
      const sale=await sales.headerByReference(tx,this.repo.idStore,saleReference)

      if(!sale||sale.netTotal==null)throw Error('REFUND_SALE_NOT_FOUND_OR_UNRECONCILED')
      const refunds=(await tx.query<RefundLedgerRow>(`SELECT "id","saleId","status","amountMinor","confirmedAt","paymentId"
        FROM ${tx.table('sale_refunds')} WHERE "idStore"=:store AND "saleId"=:saleId ORDER BY "requestedAt","id" LIMIT 10001`,
        { store:this.repo.idStore,saleId:sale.stPId })).map(r=>({ ...r,amountMinor:String(r.amountMinor),confirmedAt:r.confirmedAt==null?null:String(r.confirmedAt) }))

      if(refunds.length>10000)throw Error('REFUND_DETAIL_LIMIT')
      const payments=(await tx.query<RefundPaymentEvidence>(`SELECT "id","saleId","direction","status","amountAppliedMinor"
        FROM ${tx.table('sale_payments')} WHERE "idStore"=:store AND "saleId"=:saleId LIMIT 10001`,
        { store:this.repo.idStore,saleId:sale.stPId })).map(p=>({ ...p,amountAppliedMinor:String(p.amountAppliedMinor) }))

      if(payments.length>10000)throw Error('REFUND_DETAIL_LIMIT')
      // Varios cobros = venta mixta: solo entonces hay tramos que leer.
      if(refunds.length&&payments.filter(p=>p.direction==='COLLECTION'&&p.status==='CONFIRMED').length>1){
        const legs=await tx.query<{refundId:string;paymentId:string|null;amountMinor:string}>(`SELECT "refundId","paymentId","amountMinor"
          FROM ${tx.table('sale_refund_legs')} WHERE "idStore"=:store AND "refundId" IN (:ids) ORDER BY "refundId","position"`,
          { store:this.repo.idStore,ids:refunds.map(r=>r.id) })

        for(const refund of refunds)refund.legs=legs.filter(leg=>leg.refundId===refund.id).map(leg=>({ paymentId:leg.paymentId,amountMinor:String(leg.amountMinor) }))
      }
      const financial = reconcileRefundFinancials(sale.stPId,decimalMinor(String(sale.netTotal)).toString(),refunds,payments)
      const sold=await sales.soldLines(tx,this.repo.idStore,sale,MAX_SALE_LINES+1)

      if(sold.length>MAX_SALE_LINES)throw Error('REFUND_DETAIL_LIMIT')
      const soldPids=sold.map(s=>s.soldProductId)
      const extras=await sales.soldExtras(tx,this.repo.idStore,sale.pCodeRef,soldPids,10001)
      const inventory:SoldInventoryLine[]=sold.map(s=>({ shoppingCartId:s.shoppingCartId,productId:s.catalogProductId,
        soldQuantity:units(s.soldQuantity),extras:extras.filter(e=>e.soldProductId===s.soldProductId)
          .map(e=>({ extraId:e.catalogExtraId,soldQuantity:units(e.quantity) })) }))
      const returned=await tx.query<RefundItem>(`SELECT i."id" AS "itemId",i."refundId",i."shoppingCartId",i."quantity",i."disposition",i."amountMinor",
        r."status",r."requestedAt" FROM ${tx.table('sale_refund_items')} i JOIN ${tx.table('sale_refunds')} r
        ON r."id"=i."refundId" AND r."idStore"=i."idStore"
        WHERE r."saleId"=:saleId AND r."idStore"=:store ORDER BY r."requestedAt",r."id",i."id" LIMIT 10001`,
        { saleId:sale.stPId,store:this.repo.idStore })

      if(returned.length>10000)throw Error('REFUND_DETAIL_LIMIT')
      const items=returned.map(r=>({ ...r,quantity:units(r.quantity),requestedAt:String(r.requestedAt) }))
      // Base e impuesto devueltos (confirmados) por tarifa. Las columnas fiscales solo existen tras la migración TAX-2.5:
      // se sondean antes de nombrarlas (una consulta fallida abortaría la transacción); sin ellas el desglose queda vacío.
      const taxColumns=['taxCode','taxRate','taxBaseMinor','taxAmountMinor']
      const probe={ dialect:connect().getDialect(),schema:getTenantName(this.repo.idStore),query:(sql:string,params?:unknown)=>tx.query(sql,params as never) }
      const confirmedTaxes=await tableHasColumns(probe as never,'sale_refund_items',taxColumns as never)
        ? await (async () => {
          const rows=await tx.query<{taxCode:string;taxRate:unknown;taxBaseMinor:unknown;taxAmountMinor:unknown}>(`SELECT i."taxCode",i."taxRate",i."taxBaseMinor",i."taxAmountMinor"
            FROM ${tx.table('sale_refund_items')} i JOIN ${tx.table('sale_refunds')} r ON r."id"=i."refundId" AND r."idStore"=i."idStore"
            WHERE r."saleId"=:saleId AND r."idStore"=:store AND r."status"='COMPLETED' AND i."taxCode" IS NOT NULL LIMIT 10001`,
            { saleId:sale.stPId,store:this.repo.idStore })

          if(rows.length>10000)throw Error('REFUND_DETAIL_LIMIT')
          const groups=new Map<string,{taxCode:string;rate:string;baseMinor:bigint;taxMinor:bigint}>()

          for(const row of rows){
            const rate=String(row.taxRate??'')
            const key=`${row.taxCode}|${rate}`
            const group=groups.get(key)??{ taxCode:row.taxCode,rate,baseMinor:0n,taxMinor:0n }

            group.baseMinor+=BigInt(String(row.taxBaseMinor??0))
            group.taxMinor+=BigInt(String(row.taxAmountMinor??0))
            groups.set(key,group)
          }

          return [...groups.values()].map(g=>({ taxCode:g.taxCode,rate:g.rate,baseMinor:g.baseMinor.toString(),taxMinor:g.taxMinor.toString() }))
        })()
        : []
      const stockIssues:string[]=[]

      try {expectedRestocksForSale(inventory,items)} catch(e){stockIssues.push(e instanceof Error?e.message:'REFUND_STOCK_UNVERIFIED')}
      const completedRefunds=refunds.filter(r=>r.status==='COMPLETED')

      if(completedRefunds.length>50)throw Error('REFUND_AUDIT_COUNT_LIMIT')
      const audits=[]

      for (const refund of completedRefunds) {
        const audit=await auditRefundKardexQuantitative(tx,refund.id,this.repo.idStore)

        // @ts-ignore
        audits.push(audit)
        if(!audit.verified)stockIssues.push('REFUND_KARDEX_MISMATCH:'+refund.id)
      }
      const baseLines=sold.map(s=>{
        const q=units(s.soldQuantity)
        const affected=items.filter(i=>i.shoppingCartId===s.shoppingCartId&&i.status!=='CANCELLED')
        const confirmed=affected.filter(i=>i.status==='COMPLETED').reduce((n,i)=>n+i.quantity,0)
        const pending=affected.filter(i=>i.status==='PENDING_EXTERNAL').reduce((n,i)=>n+i.quantity,0)
        const remaining=q-confirmed-pending

        if(remaining<0)stockIssues.push('REFUND_OVER_REFUNDED')

        return { shoppingCartId:s.shoppingCartId,soldProductId:s.soldProductId,catalogProductId:s.catalogProductId,
          productName:s.productName,soldQuantity:q,returnedQuantity:confirmed,reservedQuantity:pending,
          remainingQuantity:Math.max(remaining,0) }
      })
      const productIds=[...new Set(sold.map(s=>s.catalogProductId))]
      const extraIds=[...new Set(extras.map(e=>e.catalogExtraId))]

      type CatalogRow = { pId?:string; exPid?:string; stock:number|string|null; manageStock:unknown }
      const productCatalog=productIds.length?await tx.query<CatalogRow>(`SELECT "pId","stock","manageStock"
        FROM ${tx.table('product_models')} WHERE "idStore"=:store AND "pId" IN (:ids)`,
        { store:this.repo.idStore,ids:productIds }):[]
      const extrasCatalog=extraIds.length?await tx.query<CatalogRow>(`SELECT "exPid","stock","manageStock"
        FROM ${tx.table('products_extras')} WHERE "idStore"=:store AND "exPid" IN (:ids)`,
        { store:this.repo.idStore,ids:extraIds }):[]
      const state=(x:unknown):boolean|null => x===true||x===1||x==='1'?true:x===false||x===0||x==='0'?false:null
      const stock=(x:unknown):number|null => {
        if(x===null||x===undefined)return null
        const n=Number(x)

        if(!Number.isSafeInteger(n)||n<0)throw Error('REFUND_CURRENT_STOCK_INVALID')

        return n
      }
      const lines=projectRefundOrderLines({
        lines:baseLines,
        extras:extras.map(e=>({ soldProductId:e.soldProductId,catalogExtraId:e.catalogExtraId,
          extraName:e.extraName,quantity:units(e.quantity) })),
        items:items.map(i=>({ itemId:i.itemId,shoppingCartId:i.shoppingCartId,quantity:i.quantity,
          status:i.status,disposition:i.disposition })),
        audits,
        productStocks:productCatalog.map(p=>({ id:String(p.pId),stock:stock(p.stock),manageStock:state(p.manageStock) })),
        extraStocks:extrasCatalog.map(p=>({ id:String(p.exPid),stock:stock(p.stock),manageStock:state(p.manageStock) }))
      })
      const kardexVerified=stockIssues.length===0&&lines.every(line=>line.restockVerified&&line.extras.every(x=>x.restockVerified))
      const commercialStatus=classifyRefundOrder({ originalMerchandiseMinor:financial.originalMerchandiseMinor,
        confirmedRefundMinor:financial.confirmedRefundMinor,pendingRefundMinor:financial.pendingRefundMinor,
        verified:financial.verified,kardexVerified,lines })

        // @ts-ignore
      return { saleId:sale.stPId,saleReference:sale.pCodeRef,originalGrossMinor:sale.totalProductsPrice==null?null:decimalMinor(String(sale.totalProductsPrice)).toString(),
        ...financial,confirmedTaxes,commercialStatus,lines,stockIssues,kardexVerified,kardexAudits:audits }
    }

    return this.repo.read?this.repo.read(read):this.repo.transaction(read)
  }
}
