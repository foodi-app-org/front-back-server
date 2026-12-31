import { createHash,randomUUID } from 'node:crypto'

import {
assertDeliveryFinancialTerms,cashRounding,computeSaleSettlement,type DeliveryMinorSnapshot,
deliveryTermsFromMinor,minor} from 'exact-cart-totals'
import { canOpenCashShift } from '@shared/infrastructure/authorization/cash-shift'
import { normalizePermissionMap } from '@shared/infrastructure/authorization/permission-catalog'

import { lockedTipsPayableMinor } from '../../../accounting/application/accounting-queries'
import {
recordCashClosing,
recordCashMovement,recordCashOpening
} from '../../../accounting/application/record-operations'
import { SUPPLIER_PAYMENT_CONCEPTS } from '../../../accounting/domain/posting-rules'
import type { SalePayment } from '../../../payments/domain/entities/sale-payment.entity'
import { verifyPayments } from '../../../payments/domain/services/payment-verification'
import { formatPesos } from '../../../payments/domain/services/sale-cash-rounding'
import { salesOf } from '../../../status_order/domain/ports/sale-records.port'
import type {
CashCount,CashMovement,CashPolicy,
CashRegister,CashSession
} from '../../domain/entities/cash.entity'
import type {
CashRepository,Row,
TransactionPort
} from '../../domain/repositories/cash.repository'
import {
asMinor, balance,countCash,decimalMinor,DEFAULT_POLICY,type Denomination,
id,integer,nonnegative,requireRule,signedMinor,text,ZERO
} from '../../domain/services/cash-money'
import {
assertOpen,assertVersion,needsApproval,nextBalance,policyOf
} from '../../domain/services/cash-state'
import { assertCloseIntegrity } from '../../domain/services/close-integrity'
import { DOCUMENT_REVERSAL_HINT,documentOfMovement } from '../../domain/services/movement-document'
import {
joinReasons,OWNER_CLOSE_REASON_MAX,
ownerCloseNote,ownerCloseNoteOf,withoutOwnerCloseMark
} from '../../domain/services/owner-close'
import { recordCashChange } from '../../domain/services/record-cash-change'
import { loadRefundOriginalPayments } from './load-refund-original-payments'
import { returnDocumentCash } from './return-document-cash'
import type { ConfigureSessionPaymentPolicyUseCase } from './session-payment-policy.use-cases'
import { unlinkedSales } from './unlinked-sales'
/** `rbac`: effective permissions of the session (RBAC). Absent for sockets/tests. */
export type Actor={id:string;storeId:string;rbac?:{isOwner:boolean;employeeId?:string|null;roleId?:string|null;permissions:Record<string,string[]>}}
/** SUPERADMIN (dueño de la tienda): exento de las reglas de segunda persona; sus acciones quedan auditadas con su id. */
export const isSuperAdmin=(actor:{rbac?:{isOwner:boolean}|undefined}):boolean=>actor.rbac?.isOwner===true
export const now=()=>new Date().toISOString()
export const canonical=(x:unknown):unknown=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])):x
export const fingerprint=(x:unknown)=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex')
export const eqRequest=(row:{requestHash?:string;openingHash?:string;closeHash?:string|null},hash:string)=>requireRule((row.requestHash??row.openingHash??row.closeHash)===hash,'IDEMPOTENCY_CONFLICT','La clave ya pertenece a otra operación')
const columns=(r:Row)=>Object.keys(r).map(k=>{if(!/^[a-zA-Z][a-zA-Z0-9]*$/.test(k))throw Error('Invalid field')

return k})

export async function insert(tx:TransactionPort,table:string,row:Row){const keys=columns(row)

await tx.exec(`INSERT INTO ${tx.table(table)} (${keys.map(k=>`"${k}"`).join(',')}) VALUES (${keys.map(k=>`:${k}`).join(',')})`,row);recordCashChange(tx,table,'insert',row)}
export async function update(tx:TransactionPort,table:string,store:string,pk:string,row:Row){const keys=columns(row)

await tx.exec(`UPDATE ${tx.table(table)} SET ${keys.map(k=>`"${k}"=:${k}`).join(',')} WHERE "id"=:pk AND "idStore"=:store`,{ ...row,pk,store });recordCashChange(tx,table,'update',row)}
export async function find<T>(tx:TransactionPort,table:string,store:string,key:string,value:unknown):Promise<T|null>{requireRule(/^[a-zA-Z][a-zA-Z0-9]*$/.test(key),'INTERNAL','Invalid query')

return (await tx.query<T>(`SELECT * FROM ${tx.table(table)} WHERE "idStore"=:store AND "${key}"=:value LIMIT 1`,{ store,value }))[0]??null}
const bool=(v:unknown)=>v===true||v===1||v==='1'||v===BigInt(1)

export function normalize<T>(r:T):T {if(!r||typeof r!=='object')return r

return Object.fromEntries(Object.entries(r as Row).map(([k,v])=>[k,k.endsWith('Minor')&&v!==null?asMinor(signedMinor(v)):v instanceof Date?v.toISOString():['active','blindCountRequired'].includes(k)?bool(v):typeof v==='bigint'?Number(v):v])) as T}
export async function lockSession(tx:TransactionPort,store:string,key:string):Promise<CashSession>{await tx.exec(`UPDATE ${tx.table('cash_sessions')} SET "version"="version" WHERE "id"=:key AND "idStore"=:store`,{ key,store });const s=await find<CashSession>(tx,'cash_sessions',store,'id',key)

requireRule(s,'SESSION_NOT_FOUND','Sesión no encontrada')

return normalize(s)}
async function lockRegister(tx:TransactionPort,store:string,key:string){await tx.exec(`UPDATE ${tx.table('cash_registers')} SET "revision"="revision" WHERE "id"=:key AND "idStore"=:store`,{ key,store });const r=await find<CashRegister>(tx,'cash_registers',store,'id',key)

requireRule(r,'REGISTER_NOT_FOUND','Caja no encontrada')

return normalize(r)}
// TIP_PAYOUT: pago de propinas a trabajadores (Dr 2380 / Cr 1105), nunca gasto ni traslado.
const MANUAL={ MANUAL_IN:'IN',MANUAL_OUT:'OUT',EXPENSE:'OUT',SUPPLIER_PAYMENT:'OUT',TIP_PAYOUT:'OUT',CASH_DROP:'OUT' } as const

export type ManualType=keyof typeof MANUAL
/** Saca dinero del cajón: exige el permiso de salidas, no solo el de trabajar el turno. */
export const takesCashOut=(type:string):boolean=>(MANUAL as Record<string,'IN'|'OUT'>)[type]==='OUT'
export async function postMovement(tx:TransactionPort,s:CashSession,actor:Actor,input:{type:string;direction:'IN'|'OUT';amountMinor:string;idempotencyKey:string;reason:string;reference?:string|null;paymentId?:string|null;saleDeliveryId?:string|null;originalMovementId?:string|null;accountingConcept?:string|null},hash:string,closing=false){
  const old=await find<CashMovement>(tx,'cash_movements',actor.storeId,'idempotencyKey',input.idempotencyKey)

if(old){eqRequest(old,hash)

return normalize(old)}
  const cashUnit=BigInt(policyOf(s).rounding.unitMinor),nearest=cashRounding(nonnegative(input.amountMinor),cashUnit)

  requireRule(nearest.representable,'CASH_NOT_REPRESENTABLE',`En efectivo solo se pueden mover múltiplos de ${formatPesos(cashUnit)}. Los valores más cercanos son ${nearest.lowerMinor>ZERO?`${formatPesos(nearest.lowerMinor)} y `:''}${formatPesos(nearest.upperMinor)}.`);if(!closing)assertOpen(s);else requireRule(s.status==='CLOSING'||s.status==='PENDING_APPROVAL','INVALID_STATE','Cierre no iniciado')
  const newBalance=nextBalance(s,input.direction,input.amountMinor,closing),sequence=s.movementSequence+1

requireRule(sequence<=2147483647,'SEQUENCE_LIMIT','Límite de movimientos alcanzado')
  // H4: solo los pagos a proveedor llevan clasificación; el resto no escribe la columna (null).
  const { accountingConcept,...data }=input
  const m:CashMovement={ ...data,...(accountingConcept?{ accountingConcept }:{}),id:randomUUID(),idStore:actor.storeId,sessionId:s.id,sequence,currency:'COP',paymentId:input.paymentId??null,saleDeliveryId:input.saleDeliveryId??null,originalMovementId:input.originalMovementId??null,reference:input.reference??null,requestHash:hash,actorId:actor.id,createdAt:now() }

  // Closing transfer may leave negative theoretical remainder after a physical shortage/surplus.
  // Finalization writes CLOSED + projected remainder together; no intermediate invalid state.
  await insert(tx,'cash_movements',m)
  // Same transaction: the movement and its accounting commit together.
  // H4: la regla lee la clasificación persistida en el movimiento (reconstruible).
  await recordCashMovement(tx,actor.storeId,{ ...m,registerId:s.registerId,actorId:actor.id })
  if(!closing)await update(tx,'cash_sessions',actor.storeId,s.id,{ expectedBalanceMinor:asMinor(newBalance),movementSequence:sequence,version:s.version+1 })

  return m
}
/** Parte del faltante o sobrante de un turno cerrado que después explicaron las correcciones de medio de pago, con signo. */
export async function explainedByCorrections(tx:TransactionPort,store:string,sessionId:string):Promise<bigint>{
 const [row]=await tx.query<{total:string|null}>(`SELECT CAST(COALESCE(SUM("countExplainedMinor"),0) AS TEXT) AS "total" FROM ${tx.table('sale_corrections')} WHERE "idStore"=:store AND "originalSessionId"=:session AND "status"='APPLIED'`,{ store,session:sessionId })

 return BigInt(String(row?.total??'0').split('.')[0])
}
export class CashOperations {
 constructor(private readonly repo:CashRepository,private readonly actor:Actor,private readonly allowSelfApproval=false,private readonly configureSessionPaymentPolicy?:ConfigureSessionPaymentPolicyUseCase){requireRule(repo.idStore===actor.storeId,'FORBIDDEN','Comercio inválido');id(actor.id)}

 private get store(){return this.actor.storeId}

 private tx<T>(f:(tx:TransactionPort)=>Promise<T>){return this.repo.transaction(f)}

 private read<T>(f:(tx:TransactionPort)=>Promise<T>){return this.repo.read?this.repo.read(f):this.repo.transaction(f)}

 async registers () {
  return this.read(async tx => {
   type RegisterWithAvailability = CashRegister & { availability: 'AVAILABLE' | 'OWN_SHIFT' | 'OCCUPIED' }
   const rows = await tx.query<RegisterWithAvailability>(`
    SELECT r.*, CASE WHEN s."id" IS NULL THEN 'AVAILABLE'
      WHEN s."openedBy" = :actor THEN 'OWN_SHIFT' ELSE 'OCCUPIED' END AS "availability"
    FROM ${tx.table('cash_registers')} r
    LEFT JOIN ${tx.table('cash_sessions')} s
      ON s."idStore" = r."idStore" AND s."registerId" = r."id" AND s."status" <> 'CLOSED'
    WHERE r."idStore" = :store ORDER BY r."code" LIMIT 500`,
   { store: this.store, actor: this.actor.id })

   return rows.map(normalize)
  })
 }

 async current(registerId:string){return this.read(async tx=>{const r=await find<CashRegister>(tx,'cash_registers',this.store,'id',id(registerId))

requireRule(r,'REGISTER_NOT_FOUND','Caja no encontrada')

return normalize((await tx.query<CashSession>(`SELECT * FROM ${tx.table('cash_sessions')} WHERE "registerId"=:register AND "idStore"=:store AND "status"<>'CLOSED'`,{ register:registerId,store:this.store }))[0]??null)})}

 async previousFloat(registerId:string){return this.read(async tx=>{const r=await find<CashRegister>(tx,'cash_registers',this.store,'id',id(registerId))

requireRule(r,'REGISTER_NOT_FOUND','Caja no encontrada');const prev=normalize((await tx.query<CashSession>(`SELECT * FROM ${tx.table('cash_sessions')} WHERE "registerId"=:reg AND "idStore"=:store AND "status"='CLOSED' ORDER BY "closedAt" DESC,"id" DESC LIMIT 1`,{ reg:registerId,store:this.store }))[0]??null)

return prev?{ id:prev.id,retainedMinor:prev.retainedMinor,closedAt:prev.closedAt }:null})}

 async getSession(sessionId:string){return this.read(async tx=>{const s=await find<CashSession>(tx,'cash_sessions',this.store,'id',id(sessionId))

requireRule(s,'SESSION_NOT_FOUND','Sesión no encontrada')

return normalize(s)})}

 /** `openedBy`: solo los turnos de esa persona, también al paginar. */
 async history(before?:string|null,openedBy?:string|null){return this.read(async tx=>{const cursor=before?await find<CashSession>(tx,'cash_sessions',this.store,'id',id(before)):null

requireRule(!before||cursor&&(!openedBy||cursor.openedBy===openedBy),'INVALID_CURSOR','Sesión de paginación no encontrada')

return (await tx.query<CashSession>(`SELECT * FROM ${tx.table('cash_sessions')} WHERE "idStore"=:store ${openedBy?'AND "openedBy"=:openedBy ':''}${cursor?'AND ("openedAt" < :date OR ("openedAt"=:date AND "id" < :before))':''} ORDER BY "openedAt" DESC,"id" DESC LIMIT 100`,{ store:this.store,...(openedBy?{ openedBy }:{}),...(cursor?{ date:cursor.openedAt,before:cursor.id }:{}) })).map(normalize)})}

 async saveRegister(input:{id?:string|null;expectedRevision?:number|null;code:string;name:string;defaultFloat:string;minimumFloat:string;closingTolerance:string;blindCountRequired:boolean;active:boolean}){
  const values={ code:text(input.code,48),name:text(input.name),defaultFloatMinor:asMinor(decimalMinor(input.defaultFloat)),minimumFloatMinor:asMinor(decimalMinor(input.minimumFloat)),closingToleranceMinor:asMinor(decimalMinor(input.closingTolerance)),blindCountRequired:input.blindCountRequired,active:input.active }

requireRule(typeof values.active==='boolean'&&typeof values.blindCountRequired==='boolean','INVALID_REGISTER','Configuración inválida');requireRule(nonnegative(values.minimumFloatMinor)<=nonnegative(values.defaultFloatMinor),'INVALID_REGISTER','La base mínima no puede ser mayor que la base sugerida.')

  return this.tx(async tx=>{if(input.id){const old=await lockRegister(tx,this.store,id(input.id))

requireRule(old.revision===input.expectedRevision,'REGISTER_CHANGED','La caja cambió');await this.requireFreeCode(tx,values.code,old.id);if(!values.active){const inUse=await tx.query(`SELECT "id" FROM ${tx.table('cash_sessions')} WHERE "registerId"=:reg AND "status"<>'CLOSED'`,{ reg:old.id })

requireRule(!inUse.length,'REGISTER_IN_USE','Cierra la sesión antes de desactivar')};await update(tx,'cash_registers',this.store,old.id,{ ...values,revision:old.revision+1,policyVersion:old.policyVersion+1,updatedAt:now() })

return normalize((await find<CashRegister>(tx,'cash_registers',this.store,'id',old.id))!)}
   await this.requireFreeCode(tx,values.code,null)
   const r:CashRegister={ ...values,id:randomUUID(),idStore:this.store,deviceId:null,currency:'COP',policyVersion:1,revision:1,createdAt:now(),updatedAt:now() }

await insert(tx,'cash_registers',r)

return r})
 }

 /** Código repetido: rechazo de negocio con nombre propio. El índice único sigue siendo la garantía final. */
 private async requireFreeCode(tx:TransactionPort,code:string,self:string|null){const [taken]=await tx.query<{id:string;name:string}>(`SELECT "id","name" FROM ${tx.table('cash_registers')} WHERE "idStore"=:store AND "code"=:code LIMIT 1`,{ store:this.store,code })

requireRule(!taken||taken.id===self,'REGISTER_CODE_TAKEN',`El código ${code} ya identifica a la caja «${taken?.name??''}». Usa otro código.`)}

 private async addCount(tx:TransactionPort,s:CashSession,phase:CashCount['phase'],details:readonly Denomination[],expected:bigint|null,key:string,hash:string,notes:string|null){const counted=countCash(details);const a=await tx.query<{n:string|number}>(`SELECT COUNT(*) AS n FROM ${tx.table('cash_counts')} WHERE "sessionId"=:session AND "phase"=:phase`,{ session:s.id,phase });const c:CashCount={ id:randomUUID(),idStore:this.store,sessionId:s.id,phase,attemptNumber:Number(a[0].n)+1,countedBy:this.actor.id,countedAt:now(),countedMinor:asMinor(counted),expectedMinor:expected===null?null:asMinor(expected),varianceMinor:expected===null?null:asMinor(counted-expected),asOfSequence:s.movementSequence,status:'ACCEPTED',notes,idempotencyKey:key,requestHash:hash }

await insert(tx,'cash_counts',c);for(const d of details)await insert(tx,'cash_count_details',{ countId:c.id,idStore:this.store,...d })

return c}

 async open(input:{registerId:string;details:Denomination[];source:'PREVIOUS_SESSION'|'TREASURY'|'OTHER_DOCUMENTED';previousSessionId?:string|null;reference?:string|null;notes?:string|null;idempotencyKey:string;selectedPaymentMethodIds:string[]}){
  const key=id(input.idempotencyKey),reg=id(input.registerId),amount=countCash(input.details),hash=fingerprint({ input,actor:this.actor.id }),source=input.source

requireRule(['PREVIOUS_SESSION','TREASURY','OTHER_DOCUMENTED'].includes(source),'INVALID_SOURCE','Origen requerido');const notes=withoutOwnerCloseMark(input.notes?text(input.notes,1000):'')||null,reference=input.reference?text(input.reference,200):null

  return this.tx(async tx=>{
   const membership = this.actor.rbac

   if (membership?.employeeId && !membership.isOwner) {
    const scope = { employeeId: membership.employeeId, store: this.store, actor: this.actor.id }
    const where = '"eId"=:employeeId AND "idStore"=:store AND "idUser"=:actor'

    await tx.exec(`UPDATE ${tx.table('employees')} SET "eState"="eState" WHERE ${where}`,scope)
    const [employee] = await tx.query<{ status:string; eState:number; idRole:string }>(`SELECT "status","eState","idRole" FROM ${tx.table('employees')} WHERE ${where}`,scope)

    requireRule(employee?.status==='ACTIVE' && Number(employee.eState)===1 && employee.idRole===membership.roleId,'FORBIDDEN','El acceso del operador cambió. Actualiza la sesión antes de abrir la caja.')
    const roleScope = { roleId: employee.idRole, store: this.store }

    await tx.exec(`UPDATE ${tx.table('roles')} SET "state"="state" WHERE "idRole"=:roleId AND "idStore"=:store`,roleScope)
    const [role] = await tx.query<{ state:number; permissions:unknown }>(`SELECT "state","permissions" FROM ${tx.table('roles')} WHERE "idRole"=:roleId AND "idStore"=:store`,roleScope)

    requireRule(Number(role?.state)===1 && canOpenCashShift(normalizePermissionMap(role?.permissions)),'FORBIDDEN','El rol del operador ya no permite abrir caja.')
   }
   const r=await lockRegister(tx,this.store,reg);const duplicate=await find<CashSession>(tx,'cash_sessions',this.store,'openingKey',key)

if(duplicate){eqRequest(duplicate,hash)

return normalize(duplicate)}
    requireRule(Array.isArray(input.selectedPaymentMethodIds)&&input.selectedPaymentMethodIds.length>0,'PAYMENT_METHODS_REQUIRED','Selecciona al menos un medio de pago para abrir la caja')
    requireRule(this.configureSessionPaymentPolicy,'PAYMENT_POLICY_NOT_AVAILABLE','No está disponible la configuración financiera de la sesión')
    requireRule(r.active,'REGISTER_INACTIVE','Caja inactiva');requireRule(amount>=nonnegative(r.minimumFloatMinor),'BELOW_MINIMUM','La base real es inferior al mínimo');const active=await tx.query(`SELECT "id" FROM ${tx.table('cash_sessions')} WHERE "registerId"=:reg AND "status"<>'CLOSED'`,{ reg })

requireRule(!active.length,'REGISTER_IN_USE','Esta caja física ya tiene un turno operativo. Selecciona otra caja o espera el cierre.');const prev=normalize((await tx.query<CashSession>(`SELECT * FROM ${tx.table('cash_sessions')} WHERE "registerId"=:reg AND "idStore"=:store AND "status"='CLOSED' ORDER BY "closedAt" DESC,"id" DESC LIMIT 1`,{ reg,store:this.store }))[0]??null);let variance:bigint|null=null,previousSessionId:string|null=null

   if(prev&&nonnegative(prev.retainedMinor??'0')>ZERO)requireRule(source==='PREVIOUS_SESSION','PREVIOUS_FLOAT_REQUIRED','Debes conciliar la base retenida anterior')
   if(source==='PREVIOUS_SESSION'){requireRule(prev&&prev.id===input.previousSessionId,'INVALID_PREVIOUS_SESSION','La base anterior no coincide');previousSessionId=prev.id;variance=amount-nonnegative(prev.retainedMinor);requireRule(variance===ZERO||notes,'OPENING_VARIANCE','Justifica la diferencia de custodia')}else{
    // Con base 0 no entra dinero que documentar. Si el turno anterior dejó efectivo, la regla de arriba ya obligó a conciliarlo.
    requireRule(!input.previousSessionId&&(reference||amount===ZERO),'SOURCE_REQUIRED','Documenta el origen del dinero')}
   const policy:CashPolicy={ closingToleranceMinor:r.closingToleranceMinor,blindCountRequired:r.blindCountRequired,minimumFloatMinor:r.minimumFloatMinor,rounding:DEFAULT_POLICY,policyVersion:r.policyVersion };const at=now();const businessDate=new Date(Date.parse(at)-5*3600000).toISOString().slice(0,10)
   const s:CashSession={ id:randomUUID(),idStore:this.store,registerId:r.id,currency:'COP',status:'OPEN',openedBy:this.actor.id,openedAt:at,businessDate,openingMinor:asMinor(amount),openingSource:source,previousSessionId,sourceReference:reference,openingVarianceMinor:variance===null?null:asMinor(variance),expectedBalanceMinor:asMinor(amount),movementSequence:0,version:1,policySnapshot:JSON.stringify(policy),openingKey:key,openingHash:hash,closingCountId:null,expectedAtCountMinor:null,countAtCloseMinor:null,varianceMinor:null,retainedMinor:null,transferredMinor:null,closedBy:null,closedAt:null,approvedBy:null,approvedAt:null,closeKey:null,closeHash:null,reason:notes,closingDestination:null }

await insert(tx,'cash_sessions',s);await recordCashOpening(tx,this.store,s)
    await this.configureSessionPaymentPolicy!.execute({ storeId:this.store,sessionId:s.id,methodIds:input.selectedPaymentMethodIds,transaction:tx })
    await this.addCount(tx,s,'OPENING',input.details,previousSessionId?nonnegative(prev!.retainedMinor):null,`open:${key}`.slice(0,100),hash,notes)

return s})
 }

 async move(input:{sessionId:string;type:ManualType;amount:string;reason:string;reference?:string|null;idempotencyKey:string;accountingConcept?:string|null}){const type=input.type

requireRule(Object.prototype.hasOwnProperty.call(MANUAL,type),'INVALID_MOVEMENT','Tipo no permitido')
  // R7.02: sin compra registrada, el pago a proveedor se clasifica (gasto o anticipo); nunca va a 2205.
  const accountingConcept=type==='SUPPLIER_PAYMENT'?input.accountingConcept??null:null

requireRule(type!=='SUPPLIER_PAYMENT'||SUPPLIER_PAYMENT_CONCEPTS.some(c=>c===accountingConcept),'SUPPLIER_PAYMENT_CLASSIFICATION_REQUIRED','Clasifica el pago a proveedor como gasto o anticipo');const amount=decimalMinor(input.amount),key=id(input.idempotencyKey),ref=input.reference?text(input.reference,200):null

requireRule(type==='MANUAL_IN'||ref,'REFERENCE_REQUIRED','Documenta el destino o soporte')

return this.tx(async tx=>{const s=await lockSession(tx,this.store,id(input.sessionId))

requireRule(s.openedBy===this.actor.id,'SESSION_OPERATOR_MISMATCH','La caja pertenece a otro operador')
   // Nunca se pagan propinas que no se cobraron: tope = saldo de Propinas por pagar (2380), con candado del libro.
   // Un reintento con la misma clave no se vuelve a validar (postMovement devuelve el movimiento original).
   if(type==='TIP_PAYOUT'&&!(await find(tx,'cash_movements',this.store,'idempotencyKey',key)))requireRule(BigInt(asMinor(amount))<=await lockedTipsPayableMinor(tx,this.store),'TIP_PAYOUT_EXCEEDS_PAYABLE','El pago supera las propinas por pagar registradas')

   return postMovement(tx,s,this.actor,{ type,direction:MANUAL[type],amountMinor:asMinor(amount),reason:text(input.reason,1000),reference:ref,idempotencyKey:key,accountingConcept },fingerprint({ input,actor:this.actor.id }))})}

 /** Pay a collected third-party fee in cash, from a real confirmed sale. No payment on delivery-status changes. */
 async payout(input:{sessionId:string;saleReference:string;amount:string;reason:string;reference:string;idempotencyKey:string;confirmed:boolean}){const key=id(input.idempotencyKey),hash=fingerprint({ input,actor:this.actor.id }),amount=decimalMinor(input.amount)

requireRule(input.confirmed===true,'PAYOUT_CONFIRMATION_REQUIRED','Confirma la entrega física')

return this.tx(async tx=>{const s=await lockSession(tx,this.store,id(input.sessionId))

requireRule(s.openedBy===this.actor.id,'SESSION_OPERATOR_MISMATCH','La caja pertenece a otro operador');const old=await find<CashMovement>(tx,'cash_movements',this.store,'idempotencyKey',key)

if(old){eqRequest(old,hash)

return normalize(old)}assertOpen(s);const ref=id(input.saleReference)

await tx.exec(`UPDATE ${tx.table('sale_deliveries')} SET "deliveryStatus"="deliveryStatus" WHERE "saleReference"=:ref AND "idStore"=:store`,{ ref,store:this.store });const snap=(await tx.query<DeliveryMinorSnapshot&{id:string;saleId:string}>(`SELECT * FROM ${tx.table('sale_deliveries')} WHERE "saleReference"=:ref AND "idStore"=:store`,{ ref,store:this.store }))[0]

requireRule(snap,'DELIVERY_NOT_FOUND','No existe snapshot de entrega');const terms=deliveryTermsFromMinor(normalize(snap))

assertDeliveryFinancialTerms(terms);requireRule(terms.mode==='THIRD_PARTY_COLLECTED'&&minor(terms.thirdPartyPayable)>ZERO,'DELIVERY_NOT_PAYABLE','No es un recaudo para terceros');const sale=(await salesOf(tx).charges(tx,this.store,snap.saleId))

requireRule(sale&&decimalMinor(sale.valueDelivery??0)===minor(terms.posCharge),'DELIVERY_MISMATCH','La venta y el domicilio no coinciden');const total=computeSaleSettlement({ merchandiseNet:sale.netTotal,tip:sale.tip??0,deliveryTerms:terms });const payments=(await tx.query<SalePayment>(`SELECT * FROM ${tx.table('sale_payments')} WHERE "saleId"=:sale AND "idStore"=:store LIMIT 101`,{ sale:snap.saleId,store:this.store })).map(normalize)
   // Lo cancelado (el cobro que reemplazó una corrección del medio) no cuenta. Una devolución solo reintegra mercancía: si pasa de ella, se devolvió el domicilio y ya no se le debe a nadie.
   const live=payments.filter(p=>p.status!=='CANCELLED'),collected=live.filter(p=>p.direction==='COLLECTION'),refunded=live.filter(p=>p.direction==='REFUND').reduce((n,p)=>n+nonnegative(p.amountAppliedMinor),ZERO)

   requireRule(payments.length<=100&&collected.length>0&&collected.every(p=>p.status==='CONFIRMED'),'PAYMENT_EVIDENCE_REQUIRED','Recaudo sin evidencia completa');const confirmed=collected.reduce((n,p)=>n+nonnegative(p.amountAppliedMinor),ZERO)

requireRule(confirmed===minor(total.checkoutTotal),'PAYMENT_AMOUNT_MISMATCH','No se verificó el recaudo total');requireRule(refunded<=decimalMinor(sale.netTotal),'DELIVERY_REFUNDED','El domicilio de esta venta ya se devolvió al cliente: no hay nada que pagarle al domiciliario');const prior=await tx.query<{amountMinor:unknown}>(`SELECT "amountMinor" FROM ${tx.table('cash_movements')} WHERE "saleDeliveryId"=:delivery AND "idStore"=:store AND "type"='DELIVERY_PAYOUT' AND NOT EXISTS (SELECT 1 FROM ${tx.table('cash_movements')} r WHERE r."originalMovementId"=${tx.table('cash_movements')}."id") LIMIT 10001`,{ delivery:snap.id,store:this.store })

requireRule(prior.length<=10000,'REPORT_LIMIT','Demasiadas liquidaciones');const paid=prior.reduce((n,p)=>n+nonnegative(p.amountMinor),ZERO)

requireRule(amount>ZERO&&paid+amount<=minor(terms.thirdPartyPayable),'PAYOUT_EXCEEDS_DUE','El pago excede la obligación verificada')

return postMovement(tx,s,this.actor,{ type:'DELIVERY_PAYOUT',direction:'OUT',amountMinor:asMinor(amount),saleDeliveryId:snap.id,idempotencyKey:key,reason:text(input.reason,1000),reference:text(input.reference,200) },hash)})}

 /**
  * Revierte un movimiento escrito a mano o una entrega al domiciliario, una sola vez. Con la caja original abierta, en ella
  * y por quien la abrió; ya cerrada, en la caja abierta de quien corrige (`returnSessionId`), sin tocar el arqueo.
  * Revertir una entrada saca dinero: exige el mismo permiso que un retiro (`canSpend`).
  */
 async reverse(input:{sessionId:string;movementId:string;reason:string;idempotencyKey:string;returnSessionId?:string|null},canSpend=true){
  const key=id(input.idempotencyKey),reason=text(input.reason,1000),{ returnSessionId,...rest }=input,hash=fingerprint({ input:returnSessionId?input:rest,actor:this.actor.id })

return this.tx(async tx=>{
   const s=await lockSession(tx,this.store,id(input.sessionId))

requireRule(s.status==='CLOSED'||s.openedBy===this.actor.id,'SESSION_OPERATOR_MISMATCH','La caja pertenece a otro operador')
   const old=await find<CashMovement>(tx,'cash_movements',this.store,'id',id(input.movementId))

requireRule(old&&old.sessionId===s.id&&(Object.prototype.hasOwnProperty.call(MANUAL,old.type)||old.type==='DELIVERY_PAYOUT'),'INVALID_REVERSAL','Solo se corrigen movimientos manuales de esta sesión')
   requireRule(old.direction!=='IN'||canSpend,'FORBIDDEN','Tu rol no puede sacar dinero de la caja: revertir una entrada lo retira');const document=documentOfMovement(old)

if(document)requireRule(false,'CASH_MOVEMENT_HAS_DOCUMENT',DOCUMENT_REVERSAL_HINT[document])
   const repeated=await find<CashMovement>(tx,'cash_movements',this.store,'idempotencyKey',key)

if(repeated){eqRequest(repeated,hash)

return normalize(repeated)}
   const reversal=await returnDocumentCash(tx,this.actor,{ movementId:old.id,amountMinor:asMinor(nonnegative(old.amountMinor)),originalSessionId:s.id,returnSessionId,direction:old.direction==='IN'?'OUT':'IN',reason,reference:null,idempotencyKey:key },hash)

   requireRule(reversal,'CASH_MOVEMENT_ALREADY_REVERSED','Ese movimiento ya se revirtió')

return reversal
  })
 }

 /**
  * Detiene los cobros y pasa al conteo. El propietario puede tomar el turno de otra persona (el cajero no volvió) con un
  * motivo, también si el cierre ya estaba iniciado: el motivo se guarda aquí y habilita contar y cerrar.
  */
 async begin(sessionId:string,version:number,ownerReason?:string|null){return this.tx(async tx=>{
  const s=await lockSession(tx,this.store,id(sessionId))

if(s.status==='OPEN')await this.requireNoPendingDelivery(tx,s.id)
  if(s.openedBy!==this.actor.id){
   requireRule(isSuperAdmin(this.actor),'SESSION_OPERATOR_MISMATCH','La caja pertenece a otro operador');requireRule(s.status!=='CLOSED','SESSION_CLOSED','La sesión ya está cerrada')
   const given=ownerReason?.trim()

requireRule(given,'OWNER_CLOSE_REASON','Escribe por qué cierras el turno de otra persona')
   const note=ownerCloseNote(text(given,OWNER_CLOSE_REASON_MAX))

if(ownerCloseNoteOf(s.reason)===note&&s.version===version+1)return s
   requireRule(s.status==='OPEN'||!ownerCloseNoteOf(s.reason),'INVALID_STATE','El propietario ya tomó el cierre de este turno');assertVersion(s,version)
   const taken={ status:s.status==='OPEN'?'CLOSING' as const:s.status,reason:joinReasons(note,s.reason),version:s.version+1 }

await update(tx,'cash_sessions',this.store,s.id,taken)

return { ...s,...taken }
  }
  if(s.status==='CLOSING'&&s.version===version+1&&!s.closingCountId)return s;assertOpen(s);assertVersion(s,version);await update(tx,'cash_sessions',this.store,s.id,{ status:'CLOSING',version:s.version+1 })

return { ...s,status:'CLOSING' as const,version:s.version+1 }
 })}

 /** Cuenta y cierra quien abrió el turno, o el propietario que ya lo tomó con motivo. */
 private requireCloser(s:CashSession,message='La caja pertenece a otro operador'){requireRule(s.openedBy===this.actor.id||isSuperAdmin(this.actor)&&ownerCloseNoteOf(s.reason),'SESSION_OPERATOR_MISMATCH',message)}

 async count(input:{sessionId:string;phase:'INTERMEDIATE'|'CLOSING';version:number;details:Denomination[];idempotencyKey:string;notes?:string|null;confirmedZero?:boolean|null}){const key=id(input.idempotencyKey),hash=fingerprint({ input,actor:this.actor.id })

return this.tx(async tx=>{const s=await lockSession(tx,this.store,id(input.sessionId)),old=await find<CashCount>(tx,'cash_counts',this.store,'idempotencyKey',key)

if(old){eqRequest(old,hash)

return normalize(old)}assertVersion(s,input.version);if(input.phase==='INTERMEDIATE')requireRule(s.openedBy===this.actor.id,'SESSION_OPERATOR_MISMATCH','La caja pertenece a otro operador');else this.requireCloser(s);requireRule(input.phase==='INTERMEDIATE'?s.status==='OPEN':input.phase==='CLOSING'&&s.status==='CLOSING'&&!s.closingCountId,'INVALID_STATE','No se puede contar en este estado');requireRule(countCash(input.details)>ZERO||input.confirmedZero===true,'ZERO_COUNT_CONFIRMATION','Confirma expresamente que no hay efectivo físico');const c=await this.addCount(tx,s,input.phase,input.details,signedMinor(s.expectedBalanceMinor),key,hash,input.notes?text(input.notes,1000):null)

if(input.phase==='CLOSING'){const needs=needsApproval(c.varianceMinor,policyOf(s).closingToleranceMinor)

await update(tx,'cash_sessions',this.store,s.id,{ status:needs?'PENDING_APPROVAL':'CLOSING',version:s.version+1,closingCountId:c.id,expectedAtCountMinor:c.expectedMinor,countAtCloseMinor:c.countedMinor,varianceMinor:c.varianceMinor })}

return c})}

 /** Recount before approval/transfer. Prior count rows/details are immutable; selection points to the new attempt. */
 async recount(input:{sessionId:string;version:number;details:Denomination[];reason:string;idempotencyKey:string;confirmedZero?:boolean|null}){
  const key=id(input.idempotencyKey),reason=text(input.reason,1000),hash=fingerprint({ operation:'recount',input,actor:this.actor.id })

return this.tx(async tx=>{
   const s=await lockSession(tx,this.store,id(input.sessionId))

this.requireCloser(s,'Solo el operador responsable puede volver a contar')
   const old=await find<CashCount>(tx,'cash_counts',this.store,'idempotencyKey',key)

if(old){eqRequest(old,hash)

return normalize(old)}
   assertVersion(s,input.version);requireRule((s.status==='PENDING_APPROVAL'||s.status==='CLOSING')&&s.closingCountId&&!s.approvedBy,'INVALID_STATE','Solo se puede volver a contar antes de aprobar o trasladar dinero')
   await this.validateClose(tx,s);requireRule(countCash(input.details)>ZERO||input.confirmedZero===true,'ZERO_COUNT_CONFIRMATION','Confirma expresamente que no hay efectivo físico')
   const c=await this.addCount(tx,s,'CLOSING',input.details,signedMinor(s.expectedBalanceMinor),key,hash,reason);const needs=needsApproval(c.varianceMinor,policyOf(s).closingToleranceMinor)

   await update(tx,'cash_sessions',this.store,s.id,{ status:needs?'PENDING_APPROVAL':'CLOSING',version:s.version+1,closingCountId:c.id,expectedAtCountMinor:c.expectedMinor,countAtCloseMinor:c.countedMinor,varianceMinor:c.varianceMinor,approvedBy:null,approvedAt:null,reason:ownerCloseNoteOf(s.reason) })

return c
  })
 }

 /** Una devolución por confirmar que entrega efectivo de esta caja: cerrarla dejaría el dinero electrónico devuelto y el efectivo sin quién lo entregue. */
 private async requireNoPendingDelivery(tx:TransactionPort,sessionId:string){
  const [pending]=await tx.query<{reference:string}>(`SELECT r."saleReference" AS "reference" FROM ${tx.table('sale_refunds')} r WHERE r."idStore"=:store AND r."cashSessionId"=:session AND r."status"='PENDING_EXTERNAL' ORDER BY r."requestedAt" LIMIT 1`,{ store:this.store,session:sessionId })

  requireRule(!pending,'REFUND_CASH_PENDING',`La devolución de la venta ${pending?.reference??''} espera confirmación y entrega efectivo de esta caja. Confírmala antes de cerrar. Retírala solo si el abono electrónico todavía no se hizo`)
 }

 private async validateClose(tx:TransactionPort,s:CashSession){
  requireRule(s.closingCountId,'CASH_COUNT_MISSING','Falta arqueo de cierre');const c=normalize(await find<CashCount>(tx,'cash_counts',this.store,'id',s.closingCountId))

requireRule(c,'CASH_COUNT_MISSING','No existe el arqueo seleccionado')
  const details=(await tx.query<Denomination>(`SELECT "denominationMinor","quantity" FROM ${tx.table('cash_count_details')} WHERE "idStore"=:store AND "countId"=:count`,{ store:this.store,count:c.id })).map(normalize)
  const movements=(await tx.query<CashMovement>(`SELECT * FROM ${tx.table('cash_movements')} WHERE "idStore"=:store AND "sessionId"=:session ORDER BY "sequence" LIMIT 30001`,{ store:this.store,session:s.id })).map(normalize)

  requireRule(movements.length<=30000,'REPORT_LIMIT','Demasiados movimientos para cierre interactivo');assertCloseIntegrity(s,c,details,movements);const payments=(await tx.query<SalePayment>(`SELECT * FROM ${tx.table('sale_payments')} WHERE "idStore"=:store AND "sessionId"=:session LIMIT 30001`,{ store:this.store,session:s.id })).map(normalize)

requireRule(payments.length<=30000,'REPORT_LIMIT','Demasiados pagos');const audit=verifyPayments(null,payments,movements.filter(m=>m.paymentId!==null),(await loadRefundOriginalPayments(tx,this.store,payments)).map(normalize))

requireRule(!audit.issues.length&&!audit.postingIssues.length,'PAYMENT_POSTING_MISMATCH','Existen pagos o movimientos inconsistentes; revisa conciliación antes de cerrar')

return c
 }

 async approve(input:{sessionId:string;version:number;reason:string;confirmSelfApproval?:boolean|null}){return this.tx(async tx=>{
  const s=await lockSession(tx,this.store,id(input.sessionId));const taken=ownerCloseNoteOf(s.reason)

if(s.status==='CLOSING'&&s.version===input.version+1&&s.approvedBy===this.actor.id&&['[OPERADOR ÚNICO] ','[SUPERVISOR] '].some(prefix=>s.reason===joinReasons(taken,prefix+text(input.reason,1000))))return s;assertVersion(s,input.version);requireRule(s.status==='PENDING_APPROVAL'&&s.closingCountId,'INVALID_STATE','No hay una diferencia pendiente de aprobación');const c=await this.validateClose(tx,s)
  const self=s.openedBy===this.actor.id||c.countedBy===this.actor.id

requireRule(!self||isSuperAdmin(this.actor)||this.allowSelfApproval&&input.confirmSelfApproval===true,'APPROVAL_REQUIRED','Un supervisor distinto debe aprobar; el modo de operador único exige confirmación explícita')
  const reason=joinReasons(taken,(self?'[OPERADOR ÚNICO] ':'[SUPERVISOR] ')+text(input.reason,1000))

await update(tx,'cash_sessions',this.store,s.id,{ status:'CLOSING',approvedBy:this.actor.id,approvedAt:now(),reason,version:s.version+1 })

return normalize((await find<CashSession>(tx,'cash_sessions',this.store,'id',s.id))!)
 })}

 async finalize(input:{sessionId:string;version:number;retained:string;destination?:string|null;confirmedTransfer:boolean;reason?:string|null;idempotencyKey:string}){const key=id(input.idempotencyKey),hash=fingerprint({ input,actor:this.actor.id })

return this.tx(async tx=>{const s=await lockSession(tx,this.store,id(input.sessionId))

if(s.status==='CLOSED'){requireRule(s.closeKey===key,'SESSION_CLOSED','La sesión ya está cerrada');eqRequest({ closeHash:s.closeHash! },hash)

return s}assertVersion(s,input.version);this.requireCloser(s);requireRule(s.status==='CLOSING'&&s.closingCountId&&s.countAtCloseMinor!==null&&s.varianceMinor!==null,'INVALID_STATE','Realiza y aprueba el arqueo primero');await this.validateClose(tx,s);const counted=nonnegative(s.countAtCloseMinor),keep=decimalMinor(input.retained),variance=signedMinor(s.varianceMinor)

requireRule(keep<=counted&&keep%BigInt(DEFAULT_POLICY.unitMinor)===ZERO,'INVALID_DISTRIBUTION','Base retenida inválida');requireRule(!needsApproval(variance,policyOf(s).closingToleranceMinor)||s.approvedBy,'APPROVAL_REQUIRED','Falta aprobación');const closeReason=input.reason?withoutOwnerCloseMark(text(input.reason,1000))||null:null;const reason=s.approvedBy&&s.reason?[s.reason,closeReason?`[CIERRE] ${closeReason}`:null].filter(Boolean).join(' | '):closeReason

requireRule(variance===ZERO||reason,'VARIANCE_REASON','Justifica la diferencia');const transferred=counted-keep,destination=input.destination?text(input.destination,200):null

requireRule(transferred===ZERO||input.confirmedTransfer===true&&destination,'TRANSFER_REQUIRED','Confirma la entrega física y su destino');let sequence=s.movementSequence;let expected=signedMinor(s.expectedBalanceMinor)

if(transferred>ZERO){const m=await postMovement(tx,s,this.actor,{ type:'CLOSING_TRANSFER',direction:'OUT',amountMinor:asMinor(transferred),reason:'Traslado de efectivo confirmado al cierre',reference:destination,idempotencyKey:`close:${key}`.slice(0,100) },hash,true)

sequence=m.sequence;expected-=transferred}await update(tx,'cash_sessions',this.store,s.id,{ status:'CLOSED',version:s.version+1,expectedBalanceMinor:asMinor(expected),movementSequence:sequence,retainedMinor:asMinor(keep),transferredMinor:asMinor(transferred),closedBy:this.actor.id,closedAt:now(),closeKey:key,closeHash:hash,reason:s.approvedBy&&s.reason?reason:joinReasons(ownerCloseNoteOf(s.reason),reason),closingDestination:destination });await recordCashClosing(tx,this.store,{ id:s.id,registerId:s.registerId,varianceMinor:s.varianceMinor,closedBy:this.actor.id,closedAt:now() })

return normalize((await find<CashSession>(tx,'cash_sessions',this.store,'id',s.id))!)})}

 async unlinked(sessionId:string){return this.read(async tx=>{const s=normalize(await find<CashSession>(tx,'cash_sessions',this.store,'id',id(sessionId)))

requireRule(s,'SESSION_NOT_FOUND','Sesión no encontrada');const c=(await tx.query<CashCount>(`SELECT * FROM ${tx.table('cash_counts')} WHERE "idStore"=:store AND "sessionId"=:session AND "phase"='CLOSING' ORDER BY "attemptNumber" LIMIT 1`,{ store:this.store,session:s.id }))[0]

return unlinkedSales(tx,s,c?new Date(c.countedAt).toISOString():s.closedAt??now())})}

 async movements(sessionId:string,after=0){integer(after,2147483647)

return this.read(async tx=>{const s=await find<CashSession>(tx,'cash_sessions',this.store,'id',id(sessionId))

requireRule(s,'SESSION_NOT_FOUND','Sesión no encontrada')

return (await tx.query<CashMovement>(`SELECT * FROM ${tx.table('cash_movements')} WHERE "idStore"=:store AND "sessionId"=:session AND "sequence" > :after ORDER BY "sequence" LIMIT 100`,{ store:this.store,session:sessionId,after })).map(normalize)})}

 async report(sessionId:string){return this.read(async tx=>{const s=normalize(await find<CashSession>(tx,'cash_sessions',this.store,'id',id(sessionId)))

requireRule(s,'SESSION_NOT_FOUND','Sesión no encontrada');const m=(await tx.query<CashMovement>(`SELECT * FROM ${tx.table('cash_movements')} WHERE "idStore"=:store AND "sessionId"=:session ORDER BY "sequence" LIMIT 30001`,{ store:this.store,session:s.id })).map(normalize)

requireRule(m.length<=30000,'REPORT_LIMIT','Demasiados movimientos para reporte interactivo');const reconstructed=balance(s.openingMinor,m),drift=reconstructed-signedMinor(s.expectedBalanceMinor);const byType:Record<string,bigint>={}

for(const item of m)byType[item.type]=(byType[item.type]??ZERO)+(item.direction==='IN'?BigInt(1):-BigInt(1))*nonnegative(item.amountMinor);const counts=(await tx.query<CashCount>(`SELECT * FROM ${tx.table('cash_counts')} WHERE "idStore"=:store AND "sessionId"=:session ORDER BY "countedAt" LIMIT 501`,{ store:this.store,session:s.id })).map(normalize)

requireRule(counts.length<=500,'REPORT_LIMIT','Demasiados conteos');const chosen=counts.find(c=>c.id===s.closingCountId);const countExpected=chosen?balance(s.openingMinor,m.filter(x=>x.sequence<=chosen.asOfSequence)):null;const issues:string[]=[]

if(drift!==ZERO)issues.push('BALANCE_DRIFT');if(m.some((x,i)=>x.sequence!==i+1)||m.length!==s.movementSequence)issues.push('SEQUENCE_GAP');if(chosen&&(countExpected!==signedMinor(s.expectedAtCountMinor)||nonnegative(chosen.countedMinor)-countExpected! !== signedMinor(s.varianceMinor)))issues.push('COUNT_MISMATCH');const payments=(await tx.query<SalePayment>(`SELECT * FROM ${tx.table('sale_payments')} WHERE "idStore"=:store AND "sessionId"=:session LIMIT 30001`,{ store:this.store,session:s.id })).map(normalize)

requireRule(payments.length<=30000,'REPORT_LIMIT','Demasiados pagos');const paymentAudit=verifyPayments(null,payments,m.filter(x=>x.paymentId!==null),(await loadRefundOriginalPayments(tx,this.store,payments)).map(normalize));const byPaymentMap=new Map<string,{applied:bigint;physical:bigint;count:number}>()

for(const p of payments){if(p.status!=='CONFIRMED')continue;const g=byPaymentMap.get(p.paymentKind)??{ applied:ZERO,physical:ZERO,count:0 };const sign=p.direction==='COLLECTION'?BigInt(1):-BigInt(1)

g.applied+=sign*nonnegative(p.amountAppliedMinor);g.physical+=sign*nonnegative(p.settlementAmountMinor);g.count++;byPaymentMap.set(p.paymentKind,g)}issues.push(...paymentAudit.issues,...paymentAudit.postingIssues);if(s.closingCountId&&!chosen)issues.push('COUNT_MISSING');const byPayment=[...byPaymentMap].map(([kind,g])=>({ kind,appliedMinor:asMinor(g.applied),settledMinor:asMinor(g.physical),count:g.count }))

return { physicalRetainedMinor:s.status==='CLOSED'?s.retainedMinor:null, countsHistory:counts.map(c=>({ ...c,selected:c.id===s.closingCountId, superseded:c.phase==='CLOSING'&&c.id!==s.closingCountId })),byPayment,confirmedPayments:paymentAudit.confirmed,roundingMinor:paymentAudit.roundingMinor,paymentPostingVerification:paymentAudit.cashPostingVerification,session:s,reconstructedMinor:asMinor(reconstructed),projectionDriftMinor:asMinor(drift),correctionExplainedMinor:s.status==='CLOSED'&&s.varianceMinor!==null&&signedMinor(s.varianceMinor)!==ZERO?(await explainedByCorrections(tx,this.store,s.id)).toString():'0',byType:Object.entries(byType).map(([type,n])=>({ type,amountMinor:asMinor(n) })),counts,issues,movementCount:m.length }})}
}
