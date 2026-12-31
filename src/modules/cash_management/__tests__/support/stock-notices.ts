/**
 * Existencias avisadas en tiempo real (evento de disponibilidad) por lo que se ejecute dentro, ya con los envíos terminados.
 * @param store Comercio del sandbox.
 * @param run Operación a observar.
 * @returns Resultado de la operación y las unidades avisadas, en orden.
 */
export const stockNoticesOf = async <T>(store: string, run: () => Promise<T>): Promise<{ result: T, notices: Array<{ unitId: string, onHand: number, available: number }> }> => {
  const { eventBus } = require('@shared/infrastructure/event-bus')
  const { INVENTORY_AVAILABILITY_EVENT, settleInventoryFlushes } = require('@modules/stock/infrastructure/outbox/inventory-outbox.relay')

  await settleInventoryFlushes()
  const publish = jest.spyOn(eventBus, 'publish')

  try {
    const result = await run()

    await settleInventoryFlushes()
    const events = publish.mock.calls.map(([event]) => event as { name: string, payload: { storeId: string, units: Array<{ unitId: string, onHand: number, available: number }> } })

    return {
      result,
      notices: events.filter(event => event.name === INVENTORY_AVAILABILITY_EVENT && event.payload.storeId === store)
        .flatMap(event => event.payload.units.map(({ unitId, onHand, available }) => ({ unitId, onHand, available })))
    }
  } finally {
    publish.mockRestore()
  }
}
