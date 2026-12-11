import type { Transaction } from 'sequelize'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'

/** Unidad de trabajo compartida: una compra directa hace un único commit. */
export interface PurchaseTransaction { port: TransactionPort, transaction: Transaction }
