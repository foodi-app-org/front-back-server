import type { CashTopic } from '../events/cash-management-changed.event'
import type { SaleRecordsReader } from '../../../status_order/domain/ports/sale-records.port'
export type Row=Record<string,unknown>
export type TransactionPort={ query<T=Row>(sql:string,params?:Row):Promise<T[]>; exec(sql:string,params?:Row):Promise<void>; table(name:string):string; markCashChanged?(...topics:CashTopic[]):void; /** Read access to persisted sales (owned by status_order), bound by the adapter that opened the transaction. */ sales?:SaleRecordsReader; /** Transacción Sequelize subyacente: permite a los modelos compartir la unidad de trabajo. */ transaction?:unknown }
export interface CashRepository { read?<T>(fn:(tx:TransactionPort)=>Promise<T>):Promise<T>; transaction<T>(fn:(tx:TransactionPort)=>Promise<T>):Promise<T>; bind(transaction:unknown):TransactionPort; readonly idStore:string }
