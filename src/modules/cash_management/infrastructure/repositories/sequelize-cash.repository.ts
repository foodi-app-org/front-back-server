import { QueryTypes, type Sequelize,Transaction } from 'sequelize'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import { sqlSaleRecords } from '../../../status_order/infrastructure/queries/sale-records.sql'
import type {
 CashRepository, Row,TransactionPort
} from '../../domain/repositories/cash.repository'
import { cashDialect, schemaPort } from '../db/sequelize/migrations/cash-migration-port'
import { type Dialect,table } from '../db/sequelize/migrations/cash-schema'
import { inspectCashSchema } from '../db/sequelize/migrations/cash-schema-health'
import { scheduleCashSignal } from '../realtime/cash-signals'
const sqliteTail = new WeakMap<Sequelize,Promise<unknown>>()

function enqueue<T>(db:Sequelize,fn:()=>Promise<T>):Promise<T>{
 const previous=sqliteTail.get(db)??Promise.resolve();const task=previous.catch(()=>undefined).then(fn)

sqliteTail.set(db,task)

 return task.finally(()=>{if(sqliteTail.get(db)===task)sqliteTail.delete(db)})
}
export class SequelizeCashRepository implements CashRepository {
 private readonly schema:string

 private readonly dialect:Dialect

 constructor(readonly idStore:string,private readonly db:Sequelize=connect()) {this.schema=getTenantName(idStore);this.dialect=cashDialect(db);table(this.dialect,this.schema,'cash_registers')}

 bind(transaction:unknown):TransactionPort {
  if(!transaction)throw new Error('CASH_TRANSACTION_REQUIRED')
  const tx=transaction as Transaction
  const name=(n:string)=>table(this.dialect,this.schema,n)

  return { sales:sqlSaleRecords,transaction:tx,table:name,query:async<T=Row>(sql:string,params:Row={})=>await this.db.query(sql,{ replacements:params as any,type:QueryTypes.SELECT,transaction:tx }) as T[],exec:async(sql,params={})=>{await this.db.query(sql,{ replacements:params as any,transaction:tx })},markCashChanged:(...topics)=>scheduleCashSignal(tx,this.idStore,...topics) }
 }

 private run<T>(write:boolean,fn:(tx:TransactionPort, transaction:Transaction)=>Promise<T>):Promise<T>{const launch=()=>this.db.transaction(this.dialect==='sqlite'?{ type:write?Transaction.TYPES.IMMEDIATE:Transaction.TYPES.DEFERRED }:{ isolationLevel:write?Transaction.ISOLATION_LEVELS.READ_COMMITTED:Transaction.ISOLATION_LEVELS.REPEATABLE_READ },tx=>fn(this.bind(tx),tx))

return this.dialect==='sqlite'?enqueue(this.db,launch):launch()}

 /** The Sequelize transaction is also handed over, for repositories that read and write through models in the same unit of work. */
 transaction<T>(fn:(tx:TransactionPort, transaction:Transaction)=>Promise<T>):Promise<T>{return this.run(true,fn)}

 read<T>(fn:(tx:TransactionPort, transaction:Transaction)=>Promise<T>):Promise<T>{return this.run(false,fn)}

 private async hasOperationalShift(tx:TransactionPort, operatorFilter:string, params:Row):Promise<boolean>{
  const exists=this.dialect==='sqlite'
   ? await tx.query('SELECT 1 FROM sqlite_master WHERE type = \'table\' AND name = :name',{ name:`${this.schema}.cash_sessions` })
   : await tx.query('SELECT 1 FROM information_schema.tables WHERE table_schema = :schema AND table_name = \'cash_sessions\'',{ schema:this.schema })

  if(!exists.length)return false
  const sessions=await tx.query(`SELECT s."id" FROM ${tx.table('cash_sessions')} s WHERE s."idStore"=:store AND s."status"<>'CLOSED' AND ${operatorFilter} LIMIT 1`,{ ...params,store:this.idStore })

  return sessions.length>0
 }

 async beforeEmployeeAccessChange<T>(
  employeeId:string,userId:string,apply:(transaction:Transaction)=>Promise<T>,onActiveShift:()=>never
 ):Promise<T>{
  return this.run(true,async(tx,transaction)=>{
   await tx.exec(`UPDATE ${tx.table('employees')} SET "eState"="eState" WHERE "eId"=:employeeId AND "idStore"=:store`,{ employeeId,store:this.idStore })
   if(await this.hasOperationalShift(tx,'s."openedBy"=:userId',{ userId }))onActiveShift()

   return apply(transaction)
  })
 }

 async roleHasOperationalShift(roleId:string,transaction:Transaction):Promise<boolean>{
  const tx=this.bind(transaction)

  return this.hasOperationalShift(tx,`EXISTS (
   SELECT 1 FROM ${tx.table('employees')} e
   WHERE e."idStore"=s."idStore" AND e."idUser"=s."openedBy" AND e."idRole"=:roleId AND e."status"='ACTIVE'
  )`,{ roleId })
 }

 schemaStatus(){const launch=()=>this.db.transaction(this.dialect==='sqlite'?{ type:Transaction.TYPES.DEFERRED }:{ isolationLevel:Transaction.ISOLATION_LEVELS.REPEATABLE_READ },tx=>inspectCashSchema(schemaPort(this.db,tx),this.dialect,this.schema))

return this.dialect==='sqlite'?enqueue(this.db,launch):launch()}
}
