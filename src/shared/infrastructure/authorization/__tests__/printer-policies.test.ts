/** @jest-environment node */
import { MUTATION_POLICIES, QUERY_POLICIES } from '../operation-policies'

const SETTINGS_READ_OR_ORDERS = { kind: 'permission', anyOf: [['settings', 'read'], ['orders', 'read']] }
const SETTINGS_UPDATE = { kind: 'permission', anyOf: [['settings', 'update']] }

describe('Políticas de administración de impresoras', () => {
  it('estado de impresoras: ajustes (leer) o pedidos (leer) para cajeros', () => {
    expect(QUERY_POLICIES.printerOverview).toEqual(SETTINGS_READ_OR_ORDERS)
    expect(MUTATION_POLICIES.refreshPrinters).toEqual(SETTINGS_READ_OR_ORDERS)
  })

  it('previsualizar la plantilla exige ajustes (leer)', () => {
    expect(QUERY_POLICIES.previewReceiptTicket).toEqual({ kind: 'permission', anyOf: [['settings', 'read']] })
  })

  it.each(['savePrinterSettings', 'resetPrinterSettings', 'setDefaultPrinter', 'assignPrinterRole', 'printTestTicket', 'printReceiptSample'])(
    '%s exige solo ajustes (actualizar)', name => {
      expect(MUTATION_POLICIES[name]).toEqual(SETTINGS_UPDATE)
    })
})
