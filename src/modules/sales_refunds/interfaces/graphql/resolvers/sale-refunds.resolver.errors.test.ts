/** @jest-environment node */
import { AccountingError } from '../../../../accounting/domain/journal'
import { RefundError } from '../../../domain/refund-math'
import { asGraphql } from './sale-refunds.resolver'

const fail = (error: unknown) => asGraphql(() => Promise.reject(error)).catch((e: unknown) => e)
const dbError = (name: string, code: string, message: string) => Object.assign(new Error(message), { name, parent: { code, message } })

describe('asGraphql: mapeo de errores de devoluciones', () => {
  it('AccountingError conserva su código ACCOUNTING_*', async () => {
    expect(await fail(new AccountingError('ACCOUNTING_UNBALANCED', 'Asiento descuadrado')))
      .toMatchObject({ message: 'Asiento descuadrado', extensions: { code: 'ACCOUNTING_UNBALANCED' } })
  })
  it('RefundError sigue igual', async () => {
    expect(await fail(new RefundError('REFUND_NOTHING_LEFT', 'Nada'))).toMatchObject({ extensions: { code: 'REFUND_NOTHING_LEFT' } })
  })
  it.each([
    ['UNIQUE SQLite', dbError('SequelizeUniqueConstraintError', 'SQLITE_CONSTRAINT', 'SQLITE_CONSTRAINT: UNIQUE constraint failed: sale_refunds.idempotencyKey')],
    ['UNIQUE PostgreSQL', dbError('SequelizeDatabaseError', '23505', 'duplicate key value violates unique constraint')],
    ['deadlock', dbError('SequelizeDatabaseError', '40P01', 'deadlock detected')],
    ['serialización', dbError('SequelizeDatabaseError', '40001', 'could not serialize access')],
    ['SQLITE_BUSY', dbError('SequelizeTimeoutError', 'SQLITE_BUSY', 'SQLITE_BUSY: database is locked')]
  ])('%s → REFUND_RETRYABLE sin SQL', async (_label, error) => {
    const mapped = await fail(error) as { message: string; extensions: { code: string } }

    expect(mapped.extensions.code).toBe('REFUND_RETRYABLE')
    expect(mapped.message).not.toMatch(/SQLITE|constraint|deadlock|serialize|sale_refunds/i)
  })
  // D6: un UNIQUE de dato repetido se repite siempre; reintentar con la misma llave sería un bucle.
  const pgUnique = (column: string) => Object.assign(dbError('SequelizeUniqueConstraintError', '23505', 'duplicate key value violates unique constraint'),
    { fields: { [column]: 'x' }, parent: { code: '23505', message: `duplicate key value violates unique constraint "sale_refunds_${column}_key"`,
      constraint: `sale_refunds_${column}_key`, detail: `Key ("${column}")=(x) already exists.`, table: 'sale_refunds' } })
  const pgRaw = (column: string) => Object.assign(dbError('SequelizeDatabaseError', '23505', 'duplicate key value violates unique constraint'),
    { parent: { code: '23505', message: 'duplicate key value violates unique constraint', constraint: `sale_refunds_${column}_key` } })
  const sqliteUnique = (column: string) => dbError('SequelizeUniqueConstraintError', 'SQLITE_CONSTRAINT', `SQLITE_CONSTRAINT: UNIQUE constraint failed: sale_refunds.${column}`)

  it.each([
    ['PostgreSQL (fields)', pgUnique('externalReference')],
    ['PostgreSQL (solo constraint)', pgRaw('externalReference')],
    ['SQLite', sqliteUnique('externalReference')]
  ])('UNIQUE de externalReference %s → REFUND_EXTERNAL_REFERENCE_DUPLICATE sin SQL', async (_label, error) => {
    const mapped = await fail(error) as { message: string; extensions: { code: string } }

    expect(mapped).toMatchObject({ message: 'Ese comprobante externo ya está registrado en otra devolución',
      extensions: { code: 'REFUND_EXTERNAL_REFERENCE_DUPLICATE' } })
  })
  it.each(['confirmationKey', 'cancelKey', 'paymentId'].flatMap(column => [
    [`${column} PostgreSQL (fields)`, pgUnique(column)], [`${column} PostgreSQL (solo constraint)`, pgRaw(column)], [`${column} SQLite`, sqliteUnique(column)]
  ]))('UNIQUE de %s → REFUND_IDEMPOTENCY_CONFLICT definitivo sin SQL', async (_label, error) => {
    const mapped = await fail(error) as { message: string; extensions: { code: string } }

    expect(mapped.extensions.code).toBe('REFUND_IDEMPOTENCY_CONFLICT')
    expect(mapped.message).not.toMatch(/SQLITE|constraint|sale_refunds|duplicate/i)
  })
  it.each([
    ['PostgreSQL', pgUnique('idempotencyKey')],
    ['SQLite', sqliteUnique('idempotencyKey')]
  ])('UNIQUE de idempotencyKey %s sigue siendo REFUND_RETRYABLE', async (_label, error) => {
    expect(await fail(error)).toMatchObject({ extensions: { code: 'REFUND_RETRYABLE' } })
  })
  // R1: la misma columna UNIQUE en otra tabla (cash_movements."paymentId", cash-schema.ts) no es de la devolución.
  it.each([
    ['PostgreSQL con table', Object.assign(dbError('SequelizeUniqueConstraintError', '23505', 'Validation error'), { fields: { paymentId: 'p' },
      parent: { code: '23505', message: 'duplicate key value violates unique constraint "cash_movements_paymentId_key"',
        constraint: 'cash_movements_paymentId_key', detail: 'Key ("paymentId")=(p) already exists.', table: 'cash_movements' } })],
    ['PostgreSQL sin tabla identificable', Object.assign(dbError('SequelizeUniqueConstraintError', '23505', 'Validation error'), { fields: { paymentId: 'p' },
      parent: { code: '23505', message: 'duplicate key value violates unique constraint', detail: 'Key ("paymentId")=(p) already exists.' } })],
    ['SQLite', Object.assign(sqliteUnique('x'), { message: 'SQLITE_CONSTRAINT: UNIQUE constraint failed: cash_movements.paymentId', fields: ['paymentId'],
      parent: { code: 'SQLITE_CONSTRAINT', message: 'SQLITE_CONSTRAINT: UNIQUE constraint failed: cash_movements.paymentId' } })]
  ])('UNIQUE de paymentId fuera de sale_refunds (%s) sigue siendo REFUND_RETRYABLE', async (_label, error) => {
    expect(await fail(error)).toMatchObject({ extensions: { code: 'REFUND_RETRYABLE' } })
  })
  it('originalPaymentId no se confunde con paymentId', async () => {
    expect(await fail(sqliteUnique('originalPaymentId'))).toMatchObject({ extensions: { code: 'REFUND_RETRYABLE' } })
  })
  it('una FK u otro error no se oculta como reintentable', async () => {
    const fk = dbError('SequelizeForeignKeyConstraintError', 'SQLITE_CONSTRAINT', 'SQLITE_CONSTRAINT: FOREIGN KEY constraint failed')

    expect(await fail(fk)).toBe(fk)
    const other = new Error('boom')

    expect(await fail(other)).toBe(other)
  })
})
