import {
 type CommitmentRow, type CommitmentViewer, locateCommitments
} from './commitment-locator'

const row = (overrides: Partial<CommitmentRow> = {}): CommitmentRow => ({
  sessionId: 's-1',
  sourceType: 'TABLE_SESSION_ITEM',
  tableId: 't-1',
  tableName: 'Mesa 1',
  outstanding: 1,
  reservedBy: 'waiter-1',
  createdAt: '2026-11-30T10:00:00.000Z',
  sessionStatus: 'OPEN',
  sessionOpenedBy: 'waiter-1',
  sessionAssignedTo: 'waiter-1',
  sessionOpenedAt: '2026-11-30T09:59:00.000Z',
  pendingCreatedBy: null,
  pendingClaimedBy: null,
  pendingTicket: null,
  pendingCustomerName: null,
  pendingReference: null,
  pendingStatus: null,
  ...overrides
})
const waitlist = (overrides: Partial<CommitmentRow> = {}): CommitmentRow => row({
  sessionId: 'order_1',
  sourceType: 'PENDING_SALE_LINE',
  tableId: 'POS_WAITLIST',
  tableName: null,
  sessionStatus: null,
  sessionOpenedBy: null,
  sessionAssignedTo: null,
  sessionOpenedAt: null,
  reservedBy: 'cashier-1',
  pendingCreatedBy: 'cashier-1',
  pendingTicket: 'ESP-1',
  pendingCustomerName: 'Ana',
  pendingStatus: 'PENDING',
  ...overrides
})
const own = (userId: string): CommitmentViewer => ({ userId, scopes: { tables: 'OWN', orders: 'OWN' } })
const all = (userId: string): CommitmentViewer => ({ userId, scopes: { tables: 'ALL', orders: 'ALL' } })

describe('locateCommitments', () => {
  it('mesa: el responsable asignado la ve; quien solo la abrió ya no', () => {
    const reassigned = row({ sessionAssignedTo: 'waiter-2' })

    expect(locateCommitments([reassigned], own('waiter-2'))[0]).toMatchObject({ access: 'ALLOWED', reason: 'HANDLER', anomaly: null })
    expect(locateCommitments([reassigned], own('waiter-1'))[0]).toMatchObject({ access: 'DENIED', reason: 'OTHER_HANDLER', detail: null })
    // Sin assignedTo (filas antiguas): responde quien la abrió.
    expect(locateCommitments([row({ sessionAssignedTo: null })], own('waiter-1'))[0]).toMatchObject({ access: 'ALLOWED' })
  })

  it('cargar una reserva en una cuenta ajena no da acceso', () => {
    const entry = locateCommitments([row(), row({ reservedBy: 'waiter-2', createdAt: '2026-11-30T10:05:00.000Z' })], own('waiter-2'))[0]

    expect(entry).toMatchObject({ access: 'DENIED', outstanding: 2, detail: null })
  })

  it('alcance por vista: ALL en mesas no abre los pendientes', () => {
    const entries = locateCommitments([row({ sessionAssignedTo: 'w9' }), waitlist({ pendingCreatedBy: 'c9' })], { userId: 'm1', scopes: { tables: 'ALL', orders: 'OWN' } })

    expect(entries.map(entry => [entry.source, entry.access, entry.reason])).toEqual([['TABLE', 'ALLOWED', 'FULL_ACCESS'], ['WAITLIST', 'DENIED', 'OTHER_HANDLER']])
  })

  it('anomalías: huérfana, mesa cerrada, venta concluida, referencia inválida y dueño desconocido', () => {
    const cases: Array<[CommitmentRow, string]> = [
      [row({ sessionStatus: null }), 'ORPHAN_RESERVATION'],
      [row({ sessionStatus: 'CANCELLED' }), 'CLOSED_TABLE_WITH_ACTIVE_RESERVATIONS'],
      [waitlist({ pendingStatus: 'COMPLETED' }), 'COMPLETED_SALE_WITH_ACTIVE_RESERVATIONS'],
      [waitlist({ pendingStatus: null }), 'ORPHAN_RESERVATION'],
      [waitlist({ pendingStatus: 'CANCELLED' }), 'INVALID_RESERVATION_REFERENCE'],
      [row({ sessionAssignedTo: 'system', sessionOpenedBy: 'migration' }), 'UNKNOWN_OWNER']
    ]

    for (const [input, anomaly] of cases) {
      // El responsable nominal tampoco la ve como propia: requiere revisión con alcance completo
      // (ANOMALY_REVIEW, nunca OTHER_HANDLER).
      expect(locateCommitments([input], own('waiter-1'))[0]).toMatchObject({ anomaly, access: 'DENIED', reason: 'ANOMALY_REVIEW', detail: null })
      expect(locateCommitments([input], all('owner'))[0]).toMatchObject({ anomaly, access: 'ALLOWED', reason: 'FULL_ACCESS' })
    }
  })

  it('pendiente: el creador lo ve aunque otro lo tenga tomado; quien lo tomó también; un tercero no', () => {
    const sale = waitlist({ pendingClaimedBy: 'cashier-2', pendingStatus: 'IN_PROGRESS' })

    expect(locateCommitments([sale], own('cashier-1'))[0]).toMatchObject({ access: 'ALLOWED', reason: 'CREATOR' })
    expect(locateCommitments([sale], own('cashier-2'))[0]).toMatchObject({ access: 'ALLOWED', reason: 'HANDLER' })
    expect(locateCommitments([sale], own('cashier-3'))[0]).toMatchObject({ access: 'DENIED', detail: null })
    expect(locateCommitments([sale], all('owner'))[0].detail?.handlerIds).toEqual(['cashier-2', 'cashier-1'])
  })

  it('agrupa por origen, ignora saldos en 0, ordena por antigüedad y usa keys opacas', () => {
    const entries = locateCommitments([
      waitlist({ createdAt: '2026-11-30T11:00:00.000Z' }),
      row({ outstanding: 2 }),
      row({ outstanding: 3, createdAt: '2026-11-30T12:00:00.000Z' }),
      row({ sessionId: 's-2', outstanding: 0 })
    ], own('waiter-1'))

    expect(entries.map(entry => [entry.key, entry.outstanding])).toEqual([['TABLE:1', 5], ['WAITLIST:2', 1]])
    expect(entries.some(entry => entry.key.includes('order_1') || entry.key.includes('s-1'))).toBe(false)
  })
})
