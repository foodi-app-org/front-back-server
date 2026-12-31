import { randomUUID } from 'node:crypto'
import { cashRounding,type SaleSettlement } from 'exact-cart-totals'

import { recordSaleCollection } from '../../../accounting/application/record-operations'
import type { Actor } from '../../../cash_management/application/use-cases/cash-operations'
import {
eqRequest,find,fingerprint,insert,lockSession,normalize,now,postMovement
} from '../../../cash_management/application/use-cases/cash-operations'
import type { CashSession } from '../../../cash_management/domain/entities/cash.entity'
import type { TransactionPort } from '../../../cash_management/domain/repositories/cash.repository'
import {
asMinor,CASH_ROUNDING_DIRECTIONS,cashPayment,type CashRoundingDirection,decimalMinor,id,nonnegative,requireRule,text,ZERO
} from '../../../cash_management/domain/services/cash-money'
import { assertOpen,policyOf } from '../../../cash_management/domain/services/cash-state'
import { salesOf } from '../../../status_order/domain/ports/sale-records.port'
import {
PAYMENT_KINDS,type PaymentKind,type SalePayment,type SalePaymentInput
} from '../../domain/entities/sale-payment.entity'
export type PreparedPayment={session:CashSession;input:SalePaymentInput;method:{payId:string;name:string;financialKind:PaymentKind};actor:Actor;hash:string;/** PAY-5: referencia de autorización del datáfono o de la transferencia (opcional: vacía se guarda null). */reference?:string|null}
export async function assertSaleReplay(tx:TransactionPort,actor:Actor,saleId:string,request:unknown,input?:SalePaymentInput|null){
 requireRule(input,'PAYMENT_EVIDENCE_REQUIRED','La venta anterior no se puede confirmar sin evidencia de pago');const p=await find<SalePayment>(tx,'sale_payments',actor.storeId,'idempotencyKey',id(input.idempotencyKey))

requireRule(p&&p.saleId===saleId&&p.status==='CONFIRMED','IDEMPOTENCY_CONFLICT','La referencia ya existe con otro pago');eqRequest(p,fingerprint({ request,actor:actor.id }))

return normalize(p)
}
export async function preparePayment(tx:TransactionPort,actor:Actor,sessionId:unknown,methodId:unknown,input:SalePaymentInput|undefined|null,request:unknown):Promise<PreparedPayment>{
 requireRule(input&&input.confirmed===true,'PAYMENT_CONFIRMATION_REQUIRED','Confirma que recibiste el pago');requireRule(input.methodId===methodId,'PAYMENT_METHOD_MISMATCH','Medio de pago inconsistente');id(input.idempotencyKey);decimalMinor(input.amountApplied)
 const session=await lockSession(tx,actor.storeId,id(sessionId))

assertOpen(session);requireRule(session.openedBy===actor.id,'SESSION_OPERATOR_MISMATCH','La caja pertenece a otro operador; realiza un cierre y una apertura')
 const previous=await find<SalePayment>(tx,'sale_payments',actor.storeId,'idempotencyKey',input.idempotencyKey)

requireRule(!previous,'IDEMPOTENCY_CONFLICT','El pago ya se encuentra registrado; consulta la referencia original')
 await tx.exec(`UPDATE ${tx.table('payment_methods')} SET "financialKind"="financialKind" WHERE "payId"=:pay`,{ pay:id(methodId) })
 const method=(await tx.query<PreparedPayment['method']>(`SELECT "payId","name","financialKind" FROM ${tx.table('payment_methods')} WHERE "payId"=:pay AND "state"='active'`,{ pay:id(methodId) }))[0]

requireRule(method,'PAYMENT_METHOD_NOT_FOUND','El medio de pago no existe o está inactivo; actualiza la lista de medios');requireRule(PAYMENT_KINDS.includes(method.financialKind)&&method.financialKind!=='UNKNOWN','PAYMENT_KIND_UNKNOWN','Clasifica el medio de pago antes de cobrar')
 // PAY-5: opcional en todos los medios (no toda transferencia trae referencia); vacía se guarda null.
 const reference=typeof input.authorizationReference==='string'&&input.authorizationReference.trim()?text(input.authorizationReference,100):null

 return { session,input,method,actor,hash:fingerprint({ request,actor:actor.id }),reference }
}
export async function recordPayment(tx:TransactionPort,prepared:PreparedPayment,saleId:string,checkoutTotal:unknown,headerChange:unknown,settlement:SaleSettlement){
 const amount=decimalMinor(checkoutTotal)

requireRule(amount===decimalMinor(prepared.input.amountApplied),'PAYMENT_AMOUNT_MISMATCH','El importe aplicado no coincide con la venta')
 const p=await insertPayment(tx,prepared,saleId,amount,headerChange)

 // The payment is the single source of the sale's revenue entry (SALE_CASH is not posted again).
 await recordSaleCollection(tx,prepared.actor.storeId,p,settlement)

 return p
}
/**
 * PAY-3: pago mixto. Un sale_payment por medio; la suma aplicada es el total cobrable; el redondeo
 * de efectivo solo actúa sobre la porción en efectivo; un único asiento con un débito por pago
 * (los impuestos se acreditan una sola vez).
 */
export async function recordSplitPayments(tx:TransactionPort,prepared:readonly PreparedPayment[],saleId:string,checkoutTotal:unknown,headerChange:unknown,settlement:SaleSettlement){
 requireRule(prepared.length>=2,'PAYMENT_SPLIT_INVALID','Un pago mixto requiere al menos dos medios')
 const amounts=prepared.map(x=>decimalMinor(x.input.amountApplied))

requireRule(amounts.every(a=>a>ZERO),'INVALID_ZERO_PAYMENT','Cada medio de un pago mixto debe aplicar un importe mayor que cero')
 requireRule(amounts.reduce((sum,a)=>sum+a,ZERO)===decimalMinor(checkoutTotal),'PAYMENT_AMOUNT_MISMATCH','La suma de los pagos no coincide con la venta')
 requireRule(new Set(prepared.map(x=>x.method.payId)).size===prepared.length&&new Set(prepared.map(x=>x.input.idempotencyKey)).size===prepared.length,'PAYMENT_METHOD_DUPLICATED','Usa cada medio de pago una sola vez')
 const cashCount=prepared.filter(x=>x.method.financialKind==='CASH').length

requireRule(cashCount<=1,'PAYMENT_CASH_SPLIT','Solo un medio en efectivo por venta')
 requireRule(cashCount===1||decimalMinor(headerChange??0)===ZERO,'NON_CASH_CHANGE','Un pago no efectivo no tiene vuelto')
 const payments:SalePayment[]=[]

for(const [i,x] of prepared.entries())payments.push(await insertPayment(tx,x,saleId,amounts[i],x.method.financialKind==='CASH'?headerChange:0))
 await recordSaleCollection(tx,prepared[0].actor.storeId,payments,settlement)

 return payments
}
/**
 * Sentido del redondeo consentido en el pago. `cashRounding` manda; `cashRoundDown` es el contrato
 * anterior (equivale a DOWN). Un valor desconocido o dos consentimientos contradictorios se rechazan.
 */
export function roundingConsent(input:Pick<SalePaymentInput,'cashRounding'|'cashRoundDown'>):CashRoundingDirection|null{
 const explicit=input.cashRounding??null

 requireRule(explicit===null||CASH_ROUNDING_DIRECTIONS.includes(explicit as CashRoundingDirection),'INVALID_CASH_ROUNDING','Sentido de redondeo de efectivo inválido')
 requireRule(explicit!=='UP'||input.cashRoundDown!==true,'INVALID_CASH_ROUNDING','El redondeo de efectivo indica dos sentidos a la vez')
 if(explicit!==null)return explicit as CashRoundingDirection

 return input.cashRoundDown===true?'DOWN':null
}
async function insertPayment(tx:TransactionPort,prepared:PreparedPayment,saleId:string,amount:bigint,headerChange:unknown){
 const { session,input,method,actor,hash }=prepared;const cash=method.financialKind==='CASH',sessionPolicy=policyOf(session).rounding
 // Redondeo solo con consentimiento explícito del cajero en ESTA venta, en el sentido que eligió:
 // DOWN (a favor del cliente) o UP (a favor del comercio). La regla aplicada queda en policySnapshot para auditoría.
 const direction=roundingConsent(input)
 const policy=cash&&direction!==null&&!cashRounding(amount,nonnegative(sessionPolicy.unitMinor)).representable?{ ...sessionPolicy,rule:direction }:sessionPolicy;let amounts:{amountAppliedMinor:string;settlementAmountMinor:string;cashTenderedMinor:string|null;cashChangeMinor:string|null;roundingDeltaMinor:string}

 if(cash){const tender=amount===ZERO?decimalMinor(input.cashTendered??'0'):decimalMinor(input.cashTendered)

amounts=cashPayment(amount,tender,policy);requireRule(amount!==ZERO||tender===ZERO,'INVALID_ZERO_PAYMENT','No recibas efectivo en una venta sin costo');requireRule(decimalMinor(input.expectedChange??'0')===nonnegative(amounts.cashChangeMinor)&&decimalMinor(headerChange??0)===nonnegative(amounts.cashChangeMinor),'CHANGE_MISMATCH','El vuelto no coincide');requireRule(nonnegative(amounts.cashChangeMinor)<=nonnegative(session.expectedBalanceMinor),'CHANGE_UNAVAILABLE','La caja no dispone del saldo esperado necesario para entregar el vuelto')}
 else{requireRule(input.cashTendered==null&&input.expectedChange==null&&decimalMinor(headerChange??0)===ZERO,'NON_CASH_CHANGE','Un pago no efectivo no tiene vuelto');amounts={ amountAppliedMinor:asMinor(amount),settlementAmountMinor:asMinor(amount),cashTenderedMinor:null,cashChangeMinor:null,roundingDeltaMinor:'0' }}
 const at=now();const p:SalePayment={ ...amounts,id:randomUUID(),idStore:actor.storeId,saleId:id(saleId),sessionId:session.id,payId:method.payId,paymentKind:method.financialKind,methodNameSnapshot:text(method.name),direction:'COLLECTION',status:'CONFIRMED',confirmationSource:amount===ZERO?'ZERO_DUE':'MANUAL_OPERATOR',originalPaymentId:null,externalReference:prepared.reference??null,idempotencyKey:input.idempotencyKey,requestHash:hash,actorId:actor.id,confirmedAt:at,createdAt:at,policySnapshot:JSON.stringify(policy) }

await insert(tx,'sale_payments',p)
 if(cash&&nonnegative(p.settlementAmountMinor)>ZERO)await postMovement(tx,session,actor,{ type:'SALE_CASH',direction:'IN',amountMinor:p.settlementAmountMinor,paymentId:p.id,idempotencyKey:`payment:${p.id}`,reason:'Cobro de venta confirmado',reference:saleId },hash)

 return p
}
export async function listPaymentEvidence(tx: TransactionPort, store: string, reference: string) {
  const saleId = await salesOf(tx).saleIdByReference(tx, store, reference)

  if (!saleId) return []
  const payments = await tx.query<SalePayment & {
    registerId: string | null
    registerName: string | null
    sessionOpenedAt: string | null
  }>(
    `SELECT p.*, s."registerId", s."openedAt" AS "sessionOpenedAt", r."name" AS "registerName"
     FROM ${tx.table('sale_payments')} p
     LEFT JOIN ${tx.table('cash_sessions')} s ON s."id"=p."sessionId" AND s."idStore"=p."idStore"
     LEFT JOIN ${tx.table('cash_registers')} r ON r."id"=s."registerId" AND r."idStore"=p."idStore"
     WHERE p."saleId"=:sale AND p."idStore"=:store ORDER BY p."createdAt", p."id" LIMIT 101`,
    { sale: saleId, store }
  )

  return payments.map(normalize)
}
