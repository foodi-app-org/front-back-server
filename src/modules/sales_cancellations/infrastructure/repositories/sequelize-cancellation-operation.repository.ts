import { randomUUID } from 'node:crypto'

import type { CashRepository, TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'

import { saleViewsOf } from '../../../status_order/infrastructure/persistence/sale-history.views'
import { assertCancellation } from '../../domain/cancellation.policy'
import type {
 CancellationOperation, CancellationOperationPhase, NewCancellationOperation
} from '../../domain/cancellation-operation'
import {
 CREDIT_NOTE_REQUIRED_EVENT, decideTransition, fiscalStatusAfter,
RECOVERABLE_PHASES
} from '../../domain/cancellation-operation'
import type {
  CancellationOperationRepository, CreditNoteEvidence, ExternalNoteClaim, ProviderSettlementEvidence
} from '../../domain/repositories/cancellation-operation.repository'

const iso = (value: unknown): string | null => value == null ? null : new Date(value as string).toISOString()

function safeRows(rows: CancellationOperation[]): CancellationOperation[] {
  return rows.map(row => ({ ...row,
    requestedAt: new Date(row.requestedAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    providerVerified: row.providerVerified === true || (row.providerVerified as unknown) === 1,
    providerReference: row.providerReference ?? null,
    providerAmountMinor: row.providerAmountMinor == null ? null : String(row.providerAmountMinor),
    providerSettledAt: iso(row.providerSettledAt),
    providerVerifiedBy: row.providerVerifiedBy ?? null,
    providerVerifiedAt: iso(row.providerVerifiedAt),
    fiscalIssuedAt: iso(row.fiscalIssuedAt),
    fiscalIssuedBy: row.fiscalIssuedBy ?? null }))
}
const now = () => new Date().toISOString()

/** Uses the existing SequelizeCashRepository transaction port to preserve per-tenant quoting/SQLite serialization. */
export class SequelizeCancellationOperationRepository implements CancellationOperationRepository {
  readonly storeId: string

  constructor(storeId: string, private readonly cash: CashRepository = new SequelizeCashRepository(storeId)) {
    this.storeId = storeId
    assertCancellation(this.cash.idStore === storeId, 'CANCELLATION_TENANT_MISMATCH', 'Comercio incompatible')
  }

  private read<T>(fn: (tx: TransactionPort) => Promise<T>): Promise<T> {
    return this.cash.read ? this.cash.read(fn) : this.cash.transaction(fn)
  }

  async bySaleId(saleId: string): Promise<CancellationOperation[]> {
    return this.read(async tx => safeRows(await tx.query<CancellationOperation>(`
      SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "saleId"=:saleId ORDER BY "requestedAt","id" LIMIT 101`,
      { store:this.storeId,saleId })))
  }

  async byRefundId(refundId: string): Promise<CancellationOperation | null> {
    return this.read(async tx => safeRows(await tx.query<CancellationOperation>(`
      SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "refundId"=:refundId LIMIT 2`,
      { store:this.storeId,refundId }))[0]??null)
  }

  async byKey(key: string): Promise<CancellationOperation | null> {
    return this.read(async tx => safeRows(await tx.query<CancellationOperation>(`
      SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "idempotencyKey"=:key LIMIT 2`,
      { store:this.storeId,key }))[0]??null)
  }

  async byId(operationId: string): Promise<CancellationOperation | null> {
    return this.read(async tx => safeRows(await tx.query<CancellationOperation>(`
      SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "id"=:operationId LIMIT 2`,
      { store:this.storeId,operationId }))[0]??null)
  }

  async stalePrepared(before: string, limit: number): Promise<CancellationOperation[]> {
    return this.read(async tx => safeRows(await tx.query<CancellationOperation>(`
      SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "kind"='PAID_REFUND' AND "phase"='PREPARED'
        AND "refundId" IS NULL AND "updatedAt" < :before
      ORDER BY "updatedAt","id" LIMIT :limit`,
      { store:this.storeId,before,limit })))
  }

  async transitionIf(op:string, from:readonly CancellationOperationPhase[], to:CancellationOperationPhase,
    actor:string, reason:string):Promise<boolean> {
    return this.cash.transaction(async tx=>{
      const rows=await tx.query<CancellationOperation>(`SELECT "phase" FROM ${tx.table('sale_cancellation_operations')}
        WHERE "idStore"=:store AND "id"=:op LIMIT 2`,{ store:this.storeId,op })

      if(rows.length!==1 || !from.includes(rows[0].phase))return false
      await tx.exec(`UPDATE ${tx.table('sale_cancellation_operations')} SET "phase"=:to,"updatedAt"=:when
        WHERE "idStore"=:store AND "id"=:op AND "phase"=:current`,
        { to,when:now(),store:this.storeId,op,current:rows[0].phase })
      await this.event(tx,op,to,actor,reason)

      return true
    })
  }

  async discardWithoutRefund(op:string, actor:string, reason:string):Promise<boolean> {
    return this.cash.transaction(async tx=>{
      const rows=await tx.query<CancellationOperation>(`SELECT * FROM ${tx.table('sale_cancellation_operations')}
        WHERE "idStore"=:store AND "id"=:op LIMIT 2`,{ store:this.storeId,op })

      assertCancellation(rows.length===1,'CANCELLATION_NOT_FOUND','Operación no encontrada')
      const record=rows[0]

      assertCancellation(record.kind==='PAID_REFUND' && record.refundId===null && RECOVERABLE_PHASES.includes(record.phase),
        'CANCELLATION_NOT_RECOVERABLE','La cancelación no está atascada')
      // Same row lock the refund engine takes before writing money: no refund can appear mid-check.
      await tx.exec(`UPDATE ${tx.table('sale_index')} SET "updatedAtMs"="updatedAtMs" WHERE "saleId"=:sale`, { store:this.storeId,sale:record.saleId })
      const refunds=await tx.query<{id:string}>(`SELECT "id" FROM ${tx.table('sale_refunds')}
        WHERE "idStore"=:store AND "idempotencyKey"=:key LIMIT 1`,{ store:this.storeId,key:record.refundKey })

      if(refunds.length)return false
      await tx.exec(`UPDATE ${tx.table('sale_cancellation_operations')} SET "phase"='WITHDRAWN',"fiscalStatus"='NOT_REQUIRED',"updatedAt"=:when
        WHERE "idStore"=:store AND "id"=:op AND "refundId" IS NULL AND "phase"=:phase`,
        { when:now(),store:this.storeId,op,phase:record.phase })
      await this.event(tx,op,'WITHDRAWN',actor,reason)

      return true
    })
  }

  async closeManualReview(op:string, actor:string, reason:string):Promise<void> {
    await this.cash.transaction(async tx=>{
      const row=await this.locked(tx,op)

      assertCancellation(row.kind==='MANUAL_REVIEW' && row.phase==='NEEDS_REVIEW' && row.refundId===null,
        'CANCELLATION_NOT_RECOVERABLE','La revisión ya está cerrada')
      // Compared in code: requestedAt is TEXT in SQLite and TIMESTAMP in Postgres.
      const refunds=await tx.query<{status:string;requestedAt:string|Date}>(`SELECT "status","requestedAt" FROM ${tx.table('sale_refunds')}
        WHERE "idStore"=:store AND "saleId"=:sale AND "status"<>'CANCELLED'`,{ store:this.storeId,sale:row.saleId })
      const opened=new Date(row.requestedAt).getTime()

      assertCancellation(!refunds.some(r=>r.status==='PENDING_EXTERNAL' || new Date(r.requestedAt).getTime()>=opened),
        'CANCELLATION_REVIEW_HAS_EFFECTS','La venta tiene una devolución en curso o hecha después de abrir la revisión: no puede cerrarse como si nada hubiera cambiado')
      await this.move(tx,row,'WITHDRAWN',actor,reason)
    })
  }

  private async event(tx:TransactionPort, id:string, phase:CancellationOperationPhase, actorId:string, reason:string) {
    await tx.exec(`INSERT INTO ${tx.table('sale_cancellation_events')}
      ("id","idStore","operationId","phase","actorId","reason","occurredAt")
      VALUES (:id,:store,:op,:phase,:actor,:reason,:when)`,
      { id:randomUUID(),store:this.storeId,op:id,phase,actor:actorId,reason,when:now() })
    // Every phase change is financial activity: committed, then signalled.
    tx.markCashChanged?.('SALES')
  }

  private async newRecord(tx:TransactionPort, input:NewCancellationOperation):Promise<CancellationOperation> {
    // The order row is the common pessimistic lock protecting concurrent requests for the same sale.
    await tx.exec(`UPDATE ${tx.table('sale_index')} SET "updatedAtMs"="updatedAtMs" WHERE "saleId"=:sale`, { store:this.storeId,sale:input.saleId })
    const existing=await tx.query<CancellationOperation>(`SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "idempotencyKey"=:key LIMIT 2`,{ store:this.storeId,key:input.idempotencyKey })

    if (existing.length) {
      const operation=existing[0]

      assertCancellation(operation.requestHash===input.requestHash && operation.saleId===input.saleId &&
        operation.requestedBy===input.requestedBy && operation.kind===input.kind,
        'CANCELLATION_IDEMPOTENCY_CONFLICT','Clave de idempotencia reutilizada para una operación diferente')

      return safeRows([operation])[0]
    }
    const active=await tx.query<CancellationOperation>(`SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "saleId"=:sale
        AND "phase" NOT IN ('WITHDRAWN') ORDER BY "requestedAt" LIMIT 2`,
      { store:this.storeId,sale:input.saleId })

    assertCancellation(active.length===0,'CANCELLATION_ALREADY_REQUESTED',
      'Existe una cancelación anterior de esta venta; debe resolverse antes de iniciar otra')
    const id=randomUUID(), when=now()
    // Random INTERNAL capability; not derivable from operationId (which GraphQL exposes).
    const refundKey=input.kind==='PAID_REFUND' ? 'sale-cancel-v2:'+randomUUID() : null
    const phase:CancellationOperationPhase = input.kind==='MANUAL_REVIEW'?'NEEDS_REVIEW':'PREPARED'

    await tx.exec(`INSERT INTO ${tx.table('sale_cancellation_operations')}
      ("id","idStore","saleId","saleReference","kind","phase","idempotencyKey","requestHash",
       "refundKey","refundId","reason","requestedBy","requestedAt","updatedAt","externalReference",
       "fiscalDocumentReference","fiscalStatus","providerVerified")
      VALUES (:id,:store,:sale,:reference,:kind,:phase,:key,:hash,:refundKey,NULL,:reason,:actor,
              :when,:when,NULL,NULL,'NOT_EVALUATED',0)`,{
       id,store:this.storeId,sale:input.saleId,reference:input.saleReference,kind:input.kind,phase,
       key:input.idempotencyKey,hash:input.requestHash,refundKey,reason:input.reason,actor:input.requestedBy,when
    })
    await this.event(tx,id,phase,input.requestedBy,input.reason)

    return { id,idStore:this.storeId,saleId:input.saleId,saleReference:input.saleReference,
      kind:input.kind,phase,idempotencyKey:input.idempotencyKey,requestHash:input.requestHash,
      refundKey,refundId:null,reason:input.reason,requestedBy:input.requestedBy,
      requestedAt:when,updatedAt:when,externalReference:null,fiscalDocumentReference:null,
      fiscalStatus:'NOT_EVALUATED',fiscalIssuedAt:null,fiscalIssuedBy:null,providerVerified:false,
      providerReference:null,providerAmountMinor:null,providerSettledAt:null,providerVerifiedBy:null,providerVerifiedAt:null }
  }

  acquire(input:NewCancellationOperation):Promise<CancellationOperation> {
    return this.cash.transaction(tx=>this.newRecord(tx,input))
  }

  /** Fila de la operación bajo el bloqueo de la venta (el mismo que toma el motor de devoluciones). */
  private async locked(tx:TransactionPort, op:string):Promise<CancellationOperation> {
    const rows=await tx.query<CancellationOperation>(`SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "id"=:op LIMIT 2`,{ store:this.storeId,op })

    assertCancellation(rows.length===1,'CANCELLATION_NOT_FOUND','Operación no encontrada')
    await tx.exec(`UPDATE ${tx.table('sale_index')} SET "updatedAtMs"="updatedAtMs" WHERE "saleId"=:sale`, { store:this.storeId,sale:rows[0].saleId })

    // Relectura tras el bloqueo: en Postgres (READ COMMITTED) el primer SELECT pudo ver una fase ya superada.
    return safeRows(await tx.query<CancellationOperation>(`SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND "id"=:op LIMIT 2`,{ store:this.storeId,op }))[0]
  }

  /**
   * Compare-and-set de fase + obligación fiscal derivada, en una transacción. `false` = la operación ya
   * estaba en esa fase o más adelante (reintento): no escribe nada. Fase incompatible → error, nunca retrocede.
   */
  private async move(tx:TransactionPort, row:CancellationOperation, to:CancellationOperationPhase, actor:string, reason:string,
    set:Record<string, unknown> = {}):Promise<boolean> {
    const decision=decideTransition(row.phase,to)

    if(decision==='ALREADY')return false
    assertCancellation(decision==='APPLY','CANCELLATION_PHASE_CONFLICT',
      `La cancelación está en ${row.phase} y no puede pasar a ${to}`)
    const fiscal=fiscalStatusAfter(to,row.fiscalStatus)
    const columns=Object.keys(set).map(k=>`"${k}"=:set_${k}`).join(',')
    const params=Object.fromEntries(Object.entries(set).map(([k,v])=>['set_'+k,v]))

    await tx.exec(`UPDATE ${tx.table('sale_cancellation_operations')}
      SET "phase"=:to,"fiscalStatus"=:fiscal,"updatedAt"=:when${columns ? ','+columns : ''}
      WHERE "idStore"=:store AND "id"=:op AND "phase"=:current`,
      { ...params,to,fiscal,when:now(),store:this.storeId,op:row.id,current:row.phase })
    await this.event(tx,row.id,to,actor,reason)
    if(fiscal==='CREDIT_NOTE_PENDING' && row.fiscalStatus!=='CREDIT_NOTE_PENDING')await this.creditNoteRequired(tx,row)

    return true
  }

  /** Outbox en la misma transacción que el cierre: la obligación fiscal no se pierde si el proceso cae. */
  private async creditNoteRequired(tx:TransactionPort, row:CancellationOperation) {
    await tx.exec(`INSERT INTO ${tx.table('outbox_events')} ("eventId","idStore","type","payload","createdAt","publishedAt","attempts")
      VALUES (:id,:store,:type,:payload,:at,NULL,0)`,{
      id:randomUUID(),store:this.storeId,type:CREDIT_NOTE_REQUIRED_EVENT,at:now(),
      payload:JSON.stringify({ operationId:row.id,saleId:row.saleId,saleReference:row.saleReference,refundId:row.refundId })
    })
  }

  async attachRefund(op:string,refundId:string,phase:CancellationOperationPhase,actor:string):Promise<void> {
    await this.cash.transaction(async tx=>{
      const row=await this.locked(tx,op)

      assertCancellation(row.refundId===null || row.refundId===refundId,
        'CANCELLATION_LINK_CONFLICT','Reembolso incompatible con la operación')
      if(row.refundId===null) {
        // Primer enlace: solo desde PREPARED/RECOVERY_REQUIRED (nunca sobre una operación descartada).
        assertCancellation(RECOVERABLE_PHASES.includes(row.phase) && decideTransition(row.phase,phase)==='APPLY',
          'CANCELLATION_PHASE_CONFLICT',`La cancelación está en ${row.phase} y no admite enlazar un reembolso`)
      }
      await this.move(tx,{ ...row,refundId },phase,actor,'Reembolso enlazado: '+refundId,{ refundId })
    })
  }

  async advance(op:string,from:readonly CancellationOperationPhase[],to:CancellationOperationPhase,actor:string,reason:string,
    externalReference?:string|null):Promise<boolean> {
    return this.cash.transaction(async tx=>{
      const row=await this.locked(tx,op)

      if(decideTransition(row.phase,to)==='APPLY')assertCancellation(from.includes(row.phase),'CANCELLATION_PHASE_CONFLICT',
        `La cancelación está en ${row.phase} y no puede pasar a ${to}`)

      return this.move(tx,row,to,actor,reason,externalReference ? { externalReference } : {})
    })
  }

  async verifyProviderSettlement(op:string,evidence:ProviderSettlementEvidence,actor:string,allowSameActor=false):Promise<boolean> {
    return this.cash.transaction(async tx=>{
      const row=await this.locked(tx,op)

      if(row.phase==='PROVIDER_VERIFIED') {
        assertCancellation(row.providerReference===evidence.reference && row.providerAmountMinor===evidence.amountMinor,
          'CANCELLATION_PROVIDER_ALREADY_VERIFIED','La liquidación ya fue verificada con otra evidencia')

        return false
      }
      assertCancellation(row.phase==='OPERATOR_CONFIRMED','CANCELLATION_PHASE_CONFLICT',
        `La cancelación está en ${row.phase}: solo se verifica una devolución confirmada por el operador`)
      const confirmers=await tx.query<{actorId:string}>(`SELECT "actorId" FROM ${tx.table('sale_cancellation_events')}
        WHERE "idStore"=:store AND "operationId"=:op AND "phase"='OPERATOR_CONFIRMED'`,{ store:this.storeId,op })

      assertCancellation(allowSameActor||!confirmers.some(c=>c.actorId===actor),'CANCELLATION_PROVIDER_SAME_ACTOR',
        'Quien confirmó la devolución no puede verificar su liquidación con el proveedor')

      return this.move(tx,row,'PROVIDER_VERIFIED',actor,'Liquidación verificada: '+evidence.reference,{
        providerVerified:true,providerReference:evidence.reference,providerAmountMinor:evidence.amountMinor,
        providerSettledAt:evidence.settledAt,providerVerifiedBy:actor,providerVerifiedAt:now()
      })
    })
  }

  async registerCreditNote(op:string,evidence:CreditNoteEvidence,actor:string,claim?:ExternalNoteClaim):Promise<boolean> {
    return this.cash.transaction(async tx=>{
      const row=await this.locked(tx,op)

      if(row.fiscalStatus==='CREDIT_NOTE_ISSUED') {
        assertCancellation(row.fiscalDocumentReference===evidence.reference,'CANCELLATION_CREDIT_NOTE_ALREADY_ISSUED',
          'La cancelación ya tiene otra nota crédito registrada')

        return false
      }
      assertCancellation(row.fiscalStatus==='CREDIT_NOTE_PENDING','CANCELLATION_CREDIT_NOTE_NOT_DUE',
        'La nota crédito se registra cuando la cancelación está cerrada financieramente')
      assertCancellation(!claim || !row.refundId || await claim(row.refundId,row.saleReference,tx.transaction),'CANCELLATION_CREDIT_NOTE_AUTOMATIC',
        'La nota crédito de esta venta la expide el sistema: no se registra a mano')
      await tx.exec(`UPDATE ${tx.table('sale_cancellation_operations')}
        SET "fiscalStatus"='CREDIT_NOTE_ISSUED',"fiscalDocumentReference"=:ref,"fiscalIssuedAt"=:issued,
            "fiscalIssuedBy"=:actor,"updatedAt"=:when
        WHERE "idStore"=:store AND "id"=:op AND "fiscalStatus"='CREDIT_NOTE_PENDING'`,
        { ref:evidence.reference,issued:evidence.issuedAt,actor,when:now(),store:this.storeId,op })
      await this.event(tx,op,row.phase,actor,'Nota crédito registrada: '+evidence.reference)

      return true
    })
  }

  async followUps(limit:number):Promise<CancellationOperation[]> {
    return this.read(async tx => safeRows(await tx.query<CancellationOperation>(`
      SELECT * FROM ${tx.table('sale_cancellation_operations')}
      WHERE "idStore"=:store AND ("phase" IN ('PREPARED','RECOVERY_REQUIRED','NEEDS_REVIEW','PENDING_EXTERNAL','OPERATOR_CONFIRMED')
        OR "fiscalStatus"='CREDIT_NOTE_PENDING')
      ORDER BY "requestedAt","id" LIMIT :limit`,{ store:this.storeId,limit })))
  }

  async rejectUnpaidOrder(input:NewCancellationOperation):Promise<CancellationOperation> {
    return this.cash.transaction(async tx=>{
      // Same row lock as newRecord, taken BEFORE reading state and payments: nothing decides on a stale read.
      await tx.exec(`UPDATE ${tx.table('sale_index')} SET "updatedAtMs"="updatedAtMs" WHERE "saleId"=:sale`, { store:this.storeId,sale:input.saleId })
      const sales=await tx.query<{idStatus:string;name:string;state:number|string;shoppingCartRefCode:string|null}>(`
        SELECT o."idStatus",o."shoppingCartRefCode",s."name",s."state"
        FROM ${(await saleViewsOf(tx)).orders} o JOIN ${tx.table('order_status_types')} s ON s."idStatus"=o."idStatus"
        WHERE o."idStore"=:store AND o."stPId"=:sale LIMIT 2`,{ store:this.storeId,sale:input.saleId })

      assertCancellation(sales.length===1,'CANCELLATION_ORDER_NOT_FOUND','Pedido no encontrado')
      assertCancellation([1, 2, 3].includes(Number(sales[0].state)) && sales[0].name!=='CONCLUIDA' && sales[0].name!=='RECHAZADA',
        'CANCELLATION_UNPAID_STATE_INVALID','Solo se permiten pedidos pendientes sin ventas concluidas')
      const payments=await tx.query<{id:string}>(`SELECT "id" FROM ${tx.table('sale_payments')}
        WHERE "idStore"=:store AND "saleId"=:sale LIMIT 1`,{ store:this.storeId,sale:input.saleId })
      const refunds=await tx.query<{id:string}>(`SELECT "id" FROM ${tx.table('sale_refunds')}
        WHERE "idStore"=:store AND "saleId"=:sale LIMIT 1`,{ store:this.storeId,sale:input.saleId })

      assertCancellation(payments.length===0 && refunds.length===0,'CANCELLATION_UNPAID_HAS_MONEY',
        'Pedido con pagos o devoluciones; requiere conciliación, sin modificación automática')
      // ProductCart may have triggered stock changes without a reliable link. Fail closed.
      const carts=sales[0].shoppingCartRefCode?await tx.query<{id:string}>(`
        SELECT "shoppingCartId" AS "id" FROM ${(await saleViewsOf(tx)).carts}
        WHERE "idStore"=:store AND "shoppingCartRefCode"=:ref LIMIT 1`,
        { store:this.storeId,ref:sales[0].shoppingCartRefCode }):[]

      assertCancellation(carts.length===0,'CANCELLATION_UNPAID_INVENTORY_UNVERIFIED',
        'Este pedido tiene productos y no se puede comprobar si ya descontó inventario: no se rechazó ni cambió nada. Pide una revisión manual.')
      const target=await tx.query<{idStatus:string}>(`SELECT "idStatus" FROM ${tx.table('order_status_types')}
        WHERE "name"='RECHAZADA' LIMIT 2`)

      assertCancellation(target.length===1,'CANCELLATION_REJECTED_STATE_MISSING',
        'No existe estado RECHAZADA único en este comercio')
      const op=await this.newRecord(tx,input)

      assertCancellation(op.phase==='PREPARED'||op.phase==='ORDER_REJECTED',
        'CANCELLATION_OPERATION_INVALID','Operación ya procesada')
      if(op.phase==='ORDER_REJECTED')return op
      // Cross-service reference guard: status update only if unchanged under lock.
      // Sale status lives only in sale_index (ADR-P3).
      await tx.exec(`UPDATE ${tx.table('sale_index')}
        SET "idStatus"=:rejected,"updatedAtMs"=:when
        WHERE "saleId"=:sale AND "idStatus"=:previous`,
        { rejected:target[0].idStatus,when:Date.parse(String(now())),sale:input.saleId,previous:sales[0].idStatus })
      await tx.exec(`UPDATE ${tx.table('sale_cancellation_operations')}
        SET "phase"='ORDER_REJECTED',"fiscalStatus"='NOT_REQUIRED',"updatedAt"=:when WHERE "idStore"=:store AND "id"=:op`,
        { when:now(),store:this.storeId,op:op.id })
      await this.event(tx,op.id,'ORDER_REJECTED',input.requestedBy,'Pedido sin cobro rechazado; sin movimientos monetarios')

      return { ...op,phase:'ORDER_REJECTED',fiscalStatus:'NOT_REQUIRED' }
    })
  }
}
