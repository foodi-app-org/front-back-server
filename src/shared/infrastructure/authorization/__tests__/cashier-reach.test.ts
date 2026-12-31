/** @jest-environment node */
import {
 buildASTSchema, getNamedType, type GraphQLOutputType, isInterfaceType, isObjectType, isUnionType
} from 'graphql'

import { CASHIER_PERMISSIONS } from '../../../../modules/roles/domain/cashier-role'
import { typeDefs } from '../../graphql/typeDefs'
import { canFinishCashShift, canOpenCashShift } from '../cash-shift'
import {
 MUTATION_POLICIES, type OperationPolicy, QUERY_POLICIES
} from '../operation-policies'
import {
 hasPermission, isActionAllowedForView, type PermissionMap
} from '../permission-catalog'

/** Alcance del rol predefinido «Cajero»: se recorre TODA la tabla de políticas, no una muestra. */
const reach = (policies: Record<string, OperationPolicy>, permissions: PermissionMap): string[] =>
  Object.entries(policies)
    .filter(([, policy]) => policy.kind === 'permission' && policy.anyOf.some(([view, action]) => hasPermission(permissions, view, action)))
    .map(([name]) => name).sort()

describe('alcance del Cajero', () => {
  const queries = reach(QUERY_POLICIES, CASHIER_PERMISSIONS)

  it('usa solo permisos del catálogo y ninguno de finanzas, devoluciones, reportes o configuración', () => {
    for (const [view, actions] of Object.entries(CASHIER_PERMISSIONS)) {
      for (const action of actions) expect(isActionAllowedForView(view, action)).toBe(true)
    }
    expect(Object.keys(CASHIER_PERMISSIONS).sort()).toEqual(['cash', 'categories', 'clients', 'orders', 'products'])
  })

  // Lista cerrada: una mutación nueva al alcance del Cajero obliga a revisarla aquí.
  it('solo ejecuta estas mutaciones con permiso', () => {
    expect(reach(MUTATION_POLICIES, CASHIER_PERMISSIONS)).toEqual([
      'addOrderNote', 'beginCashClose', 'claimPendingSale',
      // QR fijo del comercio: el cajero declara que vio el ingreso. Queda a su nombre y el propietario puede reservarlo a quien aprueba.
      'confirmWalletManualPayment',
      'createClients', 'createOrder', 'deletePendingSale', 'finalizeCashClose',
      // Cobro con QR: el mismo cajero que registra la venta; estas no acreditan dinero, solo Nequi.
      'nextWalletQr',
      'openCashSession', 'printSaleTicket', 'recordCashMovement', 'recordDeliveryCashPayout', 'recountCashClose', 'refreshPrinters', 'refreshWalletCheckout',
      'registerSalesStore', 'registerShoppingCart', 'releaseWalletCheckout', 'retryWalletSettlement', 'savePendingSale', 'sendFiscalDocument', 'sendSaleReceiptWhatsapp', 'setFiscalCustomer',
      'setPendingSaleReference', 'setPendingSaleStatus', 'startWalletCheckout', 'submitCashCount'
    ])
  })

  it('no alcanza contabilidad, reportes, rentabilidad, conciliaciones de otros ni actividad de empleados', () => {
    const forbidden = ['accountingAccounts', 'journalEntries', 'journalEntry', 'trialBalance', 'generalLedger', 'moneyAlerts', 'profitAndLoss', 'taxReport',
      'getCashUnlinkedSales', 'cashSchemaStatus', 'getFinancialActivity', 'getDashboardProfitability', 'getProductProfitability', 'getProductProfitabilityTrend',
      'getUnprofitableProducts', 'getDashboardSummary', 'getAvailableReports', 'downloadReport', 'employeeCashSessions', 'employeeCashSession',
      'inventoryValuations', 'supplierInvoices', 'expenses', 'fiscalDocuments', 'fiscalPeriodSummary', 'inventoryOriginReport']

    expect(forbidden.filter(name => !(name in QUERY_POLICIES))).toEqual([])
    expect(queries.filter(name => forbidden.includes(name))).toEqual([])
  })

  /**
   * Campos con nombre de costo o utilidad en cualquier tipo que devuelva una consulta alcanzable. Cada uno está cerrado
   * en su resolver (cashier-role.integration.test.ts) o no es costo de mercancía; uno nuevo hace fallar la prueba.
   */
  it('ningún tipo compartido agrega costos o utilidad sin revisar', () => {
    const schema = buildASTSchema(typeDefs as never, { assumeValidSDL: true })
    const found = new Set<string>()
    const visit = (type: GraphQLOutputType, seen: Set<string>): void => {
      const named = getNamedType(type)

      if (isUnionType(named)) { named.getTypes().forEach(item => visit(item, seen))

 return }
      if ((!isObjectType(named) && !isInterfaceType(named)) || seen.has(named.name)) return
      seen.add(named.name)
      for (const field of Object.values(named.getFields())) {
        if (/cost|profit|margin|utilidad|ganancia|valuation|bookValue|uncontrolledValue/i.test(field.name)) found.add(named.name)
        visit(field.type, seen)
      }
    }

    for (const [root, names] of [[schema.getQueryType(), queries], [schema.getMutationType(), reach(MUTATION_POLICIES, CASHIER_PERMISSIONS)]] as const) {
      for (const name of names) {
        const field = root?.getFields()[name]

        if (field) visit(field.type, new Set())
      }
    }
    expect([...found].sort()).toEqual([
      // Costo del domicilio que asume el comercio, parte de la venta que se cobra: no es costo de mercancía.
      'DeliveryQuote', 'InactiveInventory', 'InactiveInventoryItem', 'InventoryLot', 'InventoryMovement',
      'Recipe', 'RecipeLine',
      'SaleDelivery', 'SaleFinancialSettlement'
    ])
  })
})

describe('turno de caja con cash o con finance', () => {
  it.each<[PermissionMap, boolean, boolean]>([
    [{ cash: ['read', 'create'] }, true, true],
    [{ cash: ['create'] }, true, true],
    [{ cash: ['read'] }, false, false],
    [{ finance: ['create'] }, true, true],
    [{ finance: ['read', 'update'] }, false, true],
    [{ finance: ['update'] }, false, false],
    [{ finance: ['update'], orders: ['create'] }, false, true],
    [{ finance: ['read', 'approve'] }, false, false],
    [{ orders: ['read', 'create'] }, false, false]
  ])('%j: abre %s, termina %s', (permissions, opens, finishes) => {
    expect(canOpenCashShift(permissions)).toBe(opens)
    expect(canFinishCashShift(permissions)).toBe(finishes)
  })
})
