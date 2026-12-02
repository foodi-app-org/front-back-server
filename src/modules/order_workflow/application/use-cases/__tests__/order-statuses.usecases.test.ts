import { UniqueConstraintError } from 'sequelize'

import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'

import { ManageOrderStatusesUseCase } from '../order-statuses.usecases'

/** A concurrent create commits the same name between our check and our write: the DB unique decides. */
const racingTx = (rows: unknown[]) => ({
  table: (name: string) => name,
  query: async () => rows,
  exec: async (sql: string) => {
    if (/^\s*(INSERT|UPDATE)/i.test(sql) && !/"updatedAt"="updatedAt"/.test(sql)) throw new UniqueConstraintError({ message: 'Validation error' })
  }
}) as unknown as TransactionPort

const useCase = (rows: unknown[]) => new ManageOrderStatusesUseCase('store-1', async work => await work(racingTx(rows)), () => false)

describe('ManageOrderStatusesUseCase — carrera contra el unique de name', () => {
  it('create: el unique violado se informa como WORKFLOW_STATUS_NAME_TAKEN', async () => {
    await expect(useCase([]).create({ name: 'Doble' })).rejects.toMatchObject({ code: 'WORKFLOW_STATUS_NAME_TAKEN' })
  })

  it('update: el unique violado al renombrar se informa como WORKFLOW_STATUS_NAME_TAKEN', async () => {
    const row = { idStatus: 's1', name: 'UNO', description: null, color: null, backgroundColor: null, state: 2, priority: 1, active: true }
    await expect(useCase([row]).update({ idStatus: 's1', name: 'Dos' })).rejects.toMatchObject({ code: 'WORKFLOW_STATUS_NAME_TAKEN' })
  })

  it('otros errores de BD no se disfrazan', async () => {
    const tx = { ...racingTx([]), exec: async () => { throw new Error('connection lost') } } as unknown as TransactionPort
    const uc = new ManageOrderStatusesUseCase('store-1', async work => await work(tx), () => false)
    await expect(uc.create({ name: 'Otro' })).rejects.toThrow('connection lost')
  })
})
