import {
 CASH_CLOSE_GRANTS, CASH_OPEN_GRANTS, CASH_READ_GRANTS, CASH_REPORT_GRANTS
} from './cash-shift'
import type { PermissionAction } from './permission-catalog'

/**
 * Authorization policy of every root GraphQL operation.
 *
 * Deny by default: an operation missing from this table is rejected at
 * runtime and fails the coverage test (operation-policies.test.ts).
 *
 * - public:        no session required (login, public catalogs, invitations).
 * - authenticated: valid session; when a store header is sent the user must
 *                  belong to it.
 * - member:        valid session + membership in the active store.
 * - permission:    membership + at least one of the (view, action) pairs.
 * - owner:         only the store owner.
 * - deny:          platform-level operation, not exposed to tenants.
 */
export type Grant = readonly [view: string, action: PermissionAction]

export type OperationPolicy =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'member' }
  | { kind: 'permission', anyOf: readonly Grant[] }
  | { kind: 'owner' }
  | { kind: 'deny' }
  | { kind: 'account' }

const PUBLIC: OperationPolicy = { kind: 'public' }
const AUTHENTICATED: OperationPolicy = { kind: 'authenticated' }
/** Session required, independent of any store (onboarding). */
const ACCOUNT: OperationPolicy = { kind: 'account' }
const MEMBER: OperationPolicy = { kind: 'member' }
const OWNER: OperationPolicy = { kind: 'owner' }
const DENY: OperationPolicy = { kind: 'deny' }
const can = (...anyOf: Grant[]): OperationPolicy => ({ kind: 'permission', anyOf })
/** Quien importa (crea o edita productos) y quien ya puede ver costos. */
const IMPORT_READ: Grant[] = [['products', 'create'], ['products', 'update'], ['inventory', 'read'], ['purchases', 'read'], ['finance', 'read']]
const fill = (names: string[], policy: OperationPolicy): Record<string, OperationPolicy> =>
  Object.fromEntries(names.map(name => [name, policy]))

/* ------------------------------------------------------------------ */
/* Shared grants                                                       */
/* ------------------------------------------------------------------ */

const SELLING = ['orders', 'create'] as const
const ORDERS_READ = ['orders', 'read'] as const
const PRODUCT_CATALOG = can(['products', 'read'], SELLING, ['inventory', 'read'])
const CATEGORY_CATALOG = can(['categories', 'read'], ['products', 'read'], SELLING)

export const QUERY_POLICIES: Record<string, OperationPolicy> = {
  // catalog_images (per entity type read permission checked in the resolver)
  catalogImages: can(['products', 'read'], ['categories', 'read']),
  catalogUnitCards: can(['products', 'read'], ['purchases', 'read'], ['suppliers', 'read'], ['inventory', 'read'], ['orders', 'read'], ['dashboard', 'read'], ['finance', 'read']),
  // media_sources: fotos de Instagram para quien edita el catálogo (galería reutilizable)
  ...fill(['mediaSourceConnection', 'mediaSourceItems'], can(['products', 'create'], ['products', 'update'], ['categories', 'update'])),
  // accounting
  ...fill(['accountingAccounts', 'journalEntries', 'journalEntry', 'trialBalance', 'generalLedger', 'moneyAlerts', 'profitAndLoss'], can(['finance', 'read'])),

  // app_configurations (feature flags consumed by the whole UI)
  ...fill(['getConfiguration', 'getConfigurations', 'getResolvedConfiguration'], MEMBER),
  getConfigurationEvents: can(['settings', 'read']),
  // store_setup (first-run checklist shown to whoever can configure the store)
  storeSetupStatus: can(['settings', 'read']),
  // The cashier is reminded when the invoice is issued in another system.
  buyerDocument: MEMBER,
  // Everyone in the store sees whether sales are blocked; billing details are owner-only in the resolver.
  licenseStatus: MEMBER,
  // device_pairing: whoever configures the store manages its devices
  pairedDevices: can(['settings', 'read']),
  mainComputer: can(['settings', 'read']),
  // Realtime: employees of the store signing in (who and from which device).
  employeeSignedIn: can(['employees', 'read']),
  // Realtime: a pairing code of the store was redeemed (hide it on screen).
  devicePaired: can(['settings', 'read']),
  // Also for whoever issues employee temporary access: the QR carries a pairing code when required.
  devicePairingSettings: can(['settings', 'read'], ['employees', 'update']),
  // data_backups: the copy holds the data of the whole installation; changes also require the main computer (resolver).
  dataBackupStatus: OWNER,
  licensePlans: OWNER,
  licenseCheckoutAttempt: OWNER,
  licenseRenewal: OWNER,
  // Printer status for cashiers and admins (workstation print manager).
  printerOverview: can(['settings', 'read'], ORDERS_READ),
  previewReceiptTicket: can(['settings', 'read']),

  // taxes: catálogo fiscal (formulario de producto) y perfil fiscal de la tienda
  // (POS/checkout lo necesita igual que los feature flags de configuración).
  taxCategories: PRODUCT_CATALOG,
  storeTaxProfile: MEMBER,
  // Perfil fiscal completo (régimen declarado, versiones, motivos): solo el propietario, como su edición.
  storeLegalProfile: OWNER,
  // TAX-2.7: reporte fiscal = reporte contable (misma política que trialBalance/generalLedger).
  taxReport: can(['finance', 'read']),
  simulateRewardsSalesRule: can(['finance', 'read']),
  evaluatePublishedRewardsChallenge: can(['finance', 'read']),
  rewardsChallengeProgress: can(['finance', 'read']),
  ...fill(['rewardsCoinGrants', 'rewardsSyncInstallations'], can(['settings', 'update'])),
  ...fill(['rewardsProgramDraft', 'previewRewardsProgram'], can(['settings', 'update'])),
  rewardsCampaignOperations: can(['settings', 'update']),
  rewardsProfile: can(['settings', 'read']),
  // Commercial availability of gated features: any member must see why WhatsApp or invitations are locked.
  rewardsFeatureAccess: MEMBER,
  ...fill(['rewardsWalletAccess', 'rewardsMerchantLevel', 'rewardsCoinBalance', 'rewardsCoinHistory', 'rewardsRedemptionCatalog', 'rewardsRedemptions'], can(['settings', 'read'])),
  ...fill(['rewardsXpBalance', 'rewardsXpHistory'], can(['settings', 'read'])),
  ...fill(['rewardsChallenges', 'rewardsChallengeVersions'], can(['settings', 'read'])),
  // R10.03: simulación del cambio de perfil fiscal (pantalla de configuración general).
  taxProfileImpact: can(['settings', 'read']),

  // cash_management
  getPreviousCashFloat: can(...CASH_READ_GRANTS),
  ...fill(['cashSchemaStatus', 'getCashUnlinkedSales'], can(['finance', 'read'])),
  getSessionPaymentPolicy: can(['finance', 'read'], SELLING, ['cash', 'read'], ['cash', 'create']),
  // Selling needs to know whether a cash session is open.
  ...fill(['cashManagementContext', 'getCashRegisters', 'getCurrentCashSession'], can(...CASH_READ_GRANTS)),
  // With `cash` only the own shifts: ownership is enforced in the resolver.
  ...fill(['getCashSessions', 'getCashSession', 'getCashMovements', 'getCashSessionReconciliation'], can(...CASH_REPORT_GRANTS)),
  getSalePaymentEvidence: can(ORDERS_READ, ['finance', 'read']),

  // category_products
  ...fill([
    'getcatProducts', 'catProducts', 'catProductsOne', 'catProductsAll', 'catProductsPaginated',
    'getCatProductsWithProduct', 'getCatProductsWithProductClient', 'catProductsLogis'
  ], CATEGORY_CATALOG),

  // category_store (global business categories, used during onboarding)
  ...fill(['getAllCatStore', 'getAllCatStoreRecommended', 'getOneCatStore'], PUBLIC),

  // clients
  ...fill(['getOneClients', 'getAllClients'], can(['clients', 'read'], SELLING)),

  // dashboard
  getLocalBackendIp: MEMBER,
  ...fill(['dashboardComponents', 'dashboardComponent'], can(['dashboard', 'read'])),

  // dashboard_commercial
  ...fill([
    'getProductSalesByMonth', 'getDashboardSummary', 'getDashboardSalesTrend', 'getDashboardSalesByCategory',
    'getDashboardTopProducts', 'getDashboardRecentOrders', 'getDashboardMetricCatalog', 'getDashboardProfitability',
    'getProductProfitability', 'getProductOriginProfitability', 'getProductProfitabilityTrend', 'getUnprofitableProducts'
  ], can(['dashboard', 'read'])),

  // delivery
  getDeliveryMethods: can(['settings', 'read'], ORDERS_READ),
  quoteSaleDelivery: can(SELLING, ['orders', 'update']),
  getSaleDelivery: can(ORDERS_READ),

  // devices
  ...fill(['getDeviceUser', 'getDeviceUsers'], AUTHENTICATED),

  // filter_config (per-user UI preferences)
  ...fill(['filterConfigs', 'filterConfig'], MEMBER),

  // geolocations (global catalogs)
  ...fill([
    'cities', 'getCities', 'getAllCities', 'departments', 'department', 'getOneDepartment',
    'getAllDepartments', 'countries', 'getOneCountry', 'road', 'economicActivities', 'searchMunicipalities'
  ], PUBLIC),

  // modules (the resolver filters by the effective permissions)
  ...fill(['getAllModules', 'modules', 'module', 'subModules', 'subModule'], MEMBER),

  // order_workflow
  getOrderNotes: can(ORDERS_READ),
  // third_parties (proveedores y clientes con documento); las compras también leen proveedores.
  ...fill(['thirdParties', 'thirdParty', 'thirdPartyTaxProfiles'], can(['suppliers', 'read'], ['purchases', 'read'])),
  // purchases (roadmap 07 F3+)
  ...fill(['purchaseOrders', 'purchaseOrder', 'purchaseOrderSummary'], can(['purchases', 'read'])),
  purchaseTrend: can(['purchases', 'read'], ['reports', 'read']),
  supplierProducts: can(['purchases', 'read'], ['suppliers', 'read'], ['inventory', 'read']),
  supplierProductCounts: can(['purchases', 'read'], ['suppliers', 'read']),
  supplierProductCandidates: can(['purchases', 'update'], ['suppliers', 'update']),
  ...fill(['goodsReceipts', 'goodsReceipt', 'goodsReceiptsSummary', 'goodsReceiptMovements'], can(['purchases', 'read'])),
  inventoryEntryContext: can(['inventory', 'read'], ['inventory', 'create']),
  inventoryValuations: can(['purchases', 'read'], ['inventory', 'read'], ['finance', 'read']),
  productRecipe: can(['products', 'read'], ['inventory', 'read']),
  // product_imports: filas, resumen y reporte traen costos y márgenes; leer el catálogo no basta.
  ...fill(['productImportTemplate', 'productImport', 'productImportRows', 'productImports', 'productImportFailedRows', 'productImportReportFile'], can(...IMPORT_READ)),
  // Política de socket de la suscripción de progreso de una importación.
  productImportProgress: can(...IMPORT_READ),
  ...fill(['supplierImportTemplate', 'supplierImport', 'supplierImportRows', 'supplierImports', 'supplierImportFailedRows', 'supplierImportReportFile', 'supplierImportProgress'], can(['suppliers', 'create'], ['suppliers', 'update'])),
  // Prepara un pago desde la caja: mismo permiso que pagar.
  supplierSettlementQuote: can(['finance', 'create']),
  ...fill(['supplierInvoices', 'supplierInvoice', 'supplierInvoiceSummary', 'pendingReceiptLines', 'supplierPayments', 'supplierPaymentSettlement', 'supplierPayables', 'supplierCreditNotes'], can(['purchases', 'read'], ['finance', 'read'])),
  // Vista previa tributaria del registro de facturas: mismo permiso que registrar.
  supplierInvoiceTaxPreview: can(['purchases', 'approve']),
  // expenses (plan de proveedores, fase 1)
  ...fill(['expenseCategories', 'expenses', 'expense', 'expenseSummary'], can(['purchases', 'read'], ['finance', 'read'])),
  getOrderWorkflow: can(ORDERS_READ, ['settings', 'read']),
  // wallet_payments: la caja sigue sus cobros con QR; las incidencias son de quien administra el dinero.
  walletPaymentSetup: can(SELLING, ['settings', 'read'], ['finance', 'read']),
  ...fill(['walletCheckout', 'walletPendingCheckouts'], can(SELLING, ['finance', 'create'])),
  walletIncidents: can(['finance', 'read']),
  inspectWalletQr: OWNER,
  // electronic_invoicing: configuración y numeración con settings; documentos con finanzas o pedidos. El XML lleva datos del cliente.
  ...fill(['fiscalSettings', 'fiscalReadiness', 'fiscalRanges', 'fiscalAttention'], can(['settings', 'read'], ['finance', 'read'])),
  ...fill(['fiscalDocuments', 'fiscalDocumentXml', 'fiscalDocumentPackage', 'fiscalIntents', 'fiscalStatusCounts', 'fiscalPeriodSummary'], can(['finance', 'read'])),
  // Datos personales del cliente: los ve quien puede atenderlo, no todo el que lee pedidos.
  fiscalCustomer: can(['clients', 'read'], ['orders', 'create']),
  fiscalEnabled: can(ORDERS_READ, ['orders', 'create'], ['clients', 'read'], ['finance', 'read']),
  readReceivedFiscalDocument: can(['purchases', 'create']),
  ...fill(['fiscalDocument', 'fiscalRepresentation', 'fiscalSaleState'], can(ORDERS_READ, ['finance', 'read'])),
  // order_notifications: `orderNotificationsChanged` is the realtime subscription (invalidations only)
  ...fill(['orderNotificationSettings', 'orderNotificationChannel'], can(ORDERS_READ, ['settings', 'read'])),
  ...fill(['orderNotificationStatuses', 'orderNotificationHistory', 'orderNotificationPreview', 'orderNotificationsChanged'], can(ORDERS_READ)),

  // payment_method / payments
  ...fill(['getPaymentMethod', 'getAllPaymentMethods'], can(ORDERS_READ, ['settings', 'read'], ['finance', 'read'])),
  getFinancialPaymentMethods: can(...CASH_READ_GRANTS),

  // product_optional_extra
  ...fill([
    'ExtProductFoodsOne', 'ExtProductFoodsAll', 'ExtProductFoodsDeleted', 'ExtProductFoodsOptionalDeleted', 'ExtProductFoodsInStock', 'ExtProductFoodsLogis',
    'ExtProductFoodsOptionalAll', 'ExtProductFoodsOptionalOne', 'ExtProductFoodsSubOptionalAll',
    'ExtProductFoodsSubOptionalOne'
  ], PRODUCT_CATALOG),

  // products
  ...fill([
    'features', 'areas', 'getAreas', 'getAllAvailableProduct', 'typeFeatures', 'getProductFoods',
    'productFoods', 'productFoodsOne', 'priceMin', 'priceMax', 'orderBy', 'productFoodsLogis',
    'getMinPrice', 'findProductByBarcode', 'productFoodsAll', 'productTaxChanges', 'unclassifiedProducts',
    'productInventorySummary'
  ], PRODUCT_CATALOG),

  // reports
  ...fill(['getAvailableReports', 'getRecentReportRequests', 'getReportJobStatus'], can(['reports', 'read'])),
  ...fill(['downloadReport', 'reportFile'], can(['reports', 'export'])),

  // roles (the employees screen needs the role list)
  ...fill(['getRole', 'getRoles'], can(['roles', 'read'], ['employees', 'read'])),

  // sales
  // Totales del comercio: quien solo vende ve sus pedidos, no cuánto se ha vendido.
  ...fill(['getTodaySales', 'getSalesAmountToday', 'getSalesIndicators'], can(['dashboard', 'read'], ['reports', 'read'], ['finance', 'read'])),
  getFinancialActivity: can(['finance', 'read'], ['dashboard', 'read']),

  // sales_cancellations / reconciliation / refunds
  ...fill(['getSaleCancellation', 'getSaleCancellationLedger', 'getSaleCancellationFollowUps'], can(['refunds', 'read'], ORDERS_READ)),
  getSalesReconciliation: can(['finance', 'read']),
  ...fill(['getSaleRefundPreview', 'getSaleRefunds', 'getPendingSaleRefunds', 'getSaleRefundKardexAudit', 'quoteSaleRefundCash', 'quoteSaleRefund', 'getRefundCashOptions', 'getSaleRefundByKey'], can(['refunds', 'read'])),
  // sales_corrections: quien puede devolver arma la corrección; autorizarla exige además la clave del propietario.
  ...fill(['saleForCorrection', 'quoteSaleCorrection'], can(['refunds', 'create'])),
  saleCorrections: can(['refunds', 'read']),
  // El detalle del pedido enlaza la venta corregida con la vigente: lo ve quien ve pedidos.
  saleVersionLinks: can(['refunds', 'read'], ORDERS_READ),
  ...fill(['getSaleRefundAccounting', 'getRefundSettlementLedger'], can(['refunds', 'read'], ['finance', 'read'])),

  // schedule_store (open/closed state is shown everywhere)
  ...fill(['getStoreSchedules', 'getOneStoreSchedules'], MEMBER),

  // shopping (POS cart)
  getAllShoppingCart: can(SELLING, ORDERS_READ),

  // status_order
  ...fill(['getOneSalesStore', 'getAllSalesStore', 'getSalesStoreBoard', 'getOrderBoardColumns', 'getOrderBoardHistory'], can(ORDERS_READ)),

  // status_order_types
  ...fill(['getAllOrderStatusTypes', 'getOrderStatusTypeById'], can(ORDERS_READ, ['settings', 'read'])),

  // stock
  ...fill([
    'getTopProductsMovements', 'totalSales', 'getTotalSalesSold', 'getTotalProductsSold',
    'getTotalProductsInStock', 'getManagedUnitsInStock', 'getStockMovementsByDay',
    'getStockMovementWeeklyComparison'
  ], can(['inventory', 'read'], ['dashboard', 'read'])),

  // store (profile is needed before the store exists: onboarding)
  ...fill(['getStore', 'getAllStore'], AUTHENTICATED),

  // POS waitlist (parked sales), shared by every device of the store.
  // `pendingSalesActivity` is its realtime subscription (checked per event).
  ...fill(['pendingSales', 'pendingSalesActivity'], can(SELLING)),
  // tables
  ...fill(['storeTables'], can(ORDERS_READ, ['settings', 'read'], ['tables', 'read'])),
  // table sessions (floor). `tableActivity` is the realtime subscription (checked per event).
  ...fill(['tableFloor', 'tableSession', 'tableSessionHistory', 'tableActivity'], can(['tables', 'read'])),
  // Assignment candidates: same grant as assignTableSession (only who can reassign needs the list).
  tableSessionAssignees: can(['tables', 'update']),
  // Realtime availability (sellers, floor staff and inventory) and who commits a unit.
  ...fill(['inventoryAvailability'], can(SELLING, ['inventory', 'read'], ['tables', 'read'])),
  ...fill(['inventoryCommitments'], can(['inventory', 'read'], ['tables', 'read'])),
  // "N en pedidos" in the POS: sellers too; per-origin access is decided by the use case.
  ...fill(['inventoryCommitmentLocator'], can(SELLING, ['inventory', 'read'], ['tables', 'read'])),
  // Vista previa del diálogo de desactivar producto (solo lectura).
  productDisableImpact: can(['products', 'update'], ['products', 'delete']),
  // Los costos y proveedores de estas lecturas exigen además compras, inventario o finanzas (se decide en el resolver).
  ...fill(['productStockMovements', 'productStockMovementsByMonth', 'inventoryLots', 'inventoryMovements', 'inactiveInventory'], can(['inventory', 'read'], ['products', 'read'])),
  // R7.01: conciliación kardex vs stock.
  ...fill(['stockReconciliation', 'inventoryOriginReport'], can(['inventory', 'read'])),
  saleInventoryLots: can(['inventory', 'read'], ['orders', 'read']),
  // Socket policy of the legacy `newStoreOrder` subscription (it had no authorization).
  newStoreOrder: can(ORDERS_READ),

  // tags
  ...fill(['getAllTags', 'getOneTags'], PRODUCT_CATALOG),

  // user
  getUser: AUTHENTICATED,

  // employees / access (this module)
  myAccess: AUTHENTICATED,
  myStores: AUTHENTICATED,
  // Must answer precisely when membership is gone (suspended/removed).
  myAccessStatus: ACCOUNT,
  myPendingInvitations: ACCOUNT,
  myPendingInvitationsPage: ACCOUNT,
  permissionCatalog: MEMBER,
  ...fill(['employees', 'employee', 'employeeInvitations', 'employeeActivity', 'employeeSalesAnalytics'], can(['employees', 'read'])),
  ...fill(['employeeCashSessions', 'employeeCashSession'], can(['finance', 'read'])),
  employeeInvitationPreview: PUBLIC,
  // temporary access QR
  employeeAccessPreview: PUBLIC,
  employeeAccessStatus: can(['employees', 'update']),

  // whatsapp sessions (ownership is enforced in the use case)
  // `whatsappSessionChanged` is the realtime subscription (scope checked per event).
  ...fill(['whatsappSenders', 'whatsappSession', 'whatsappSessionChanged'], MEMBER),
  // Reads the store's address book: managers only (the use case also requires clients:create).
  storeWhatsappContacts: can(['whatsapp', 'update'] as const),
  // Recipient picker: managers of the store's WhatsApp; CLIENTS also needs clients:read (checked in the use case).
  whatsappRecipients: can(['whatsapp', 'update'] as const),

  // demo subscription helper
  currentNumber: PUBLIC
}

export const MUTATION_POLICIES: Record<string, OperationPolicy> = {
  // store_setup: "Configurar después" (any user who can configure the store, not only the owner)
  dismissStoreSetup: can(['settings', 'update']),
  setStoreUsesRecipes: can(['settings', 'update']),
  // Legal statement about the business: only the owner signs it.
  declareBuyerDocument: OWNER,
  ...fill(['startDataBackup', 'setDataBackupFolder', 'removeDataBackupFolder'], OWNER),
  startLicenseCheckout: OWNER,
  setLicenseRenewal: OWNER,
  refreshLicense: OWNER,
  reconcileRewardsChallenge: OWNER,
  redeemRewardsCatalogItem: OWNER,
  ...fill(['registerRewardsSyncInstallation', 'revokeRewardsSyncInstallation'], can(['settings', 'update'])),
  ...fill(['publishRewardsProgram', 'revokeRewardsEntitlement'], can(['settings', 'update'])),
  ...fill([
    'createRewardsBudget', 'closeRewardsBudget', 'createRewardsCampaign', 'activateRewardsCampaign',
    'pauseRewardsCampaign', 'endRewardsCampaign', 'createRewardsExternalCatalogItem', 'retryRewardsDelivery'
  ], can(['settings', 'update'])),
  refreshRewardsProgress: can(['settings', 'read']),
  acknowledgeRewardsNotification: MEMBER,
  ...fill(['publishRewardsLevels', 'requestRewardsCoinGrant', 'approveRewardsCoinGrant', 'createRewardsCatalogItem', 'deactivateRewardsCatalogItem', 'resolveRewardsRedemption'], can(['settings', 'update'])),
  ...fill(['createRewardsChallenge', 'updateRewardsChallenge', 'publishRewardsChallenge'], can(['settings', 'update'])),
  // app_configurations
  // Scope-aware: USER preferences (theme…) for any member; STORE needs
  // settings:update (checked in the resolver).
  ...fill(['upsertConfiguration', 'upsertConfigurations', 'resetConfiguration'], MEMBER),

  // auth
  ...fill(['registerUser', 'loginUser'], PUBLIC),

  // cash_management
  saveCashRegister: can(['finance', 'update']),
  ...fill(['openCashSession', 'recordCashMovement', 'recordDeliveryCashPayout'], can(...CASH_OPEN_GRANTS)),
  reverseCashMovement: can(['finance', 'update']),
  ...fill(['beginCashClose', 'submitCashCount', 'recountCashClose', 'finalizeCashClose'], can(...CASH_CLOSE_GRANTS)),
  // R7.10: mapeos contables y reclasificación de 2815 (asientos futuros / ajuste, nunca edita el diario).
  ...fill(['updateAccountingMapping', 'reclassifyUnclassifiedCharges'], can(['finance', 'update'])),
  approveCashClose: can(['finance', 'approve']),

  // category_products
  // catalog_images: products/complements need products.update, categories need
  // categories.update — checked per entity type in the resolver (requirePermission).
  ...fill(['addCatalogImages', 'removeCatalogImage', 'reorderCatalogImages', 'setCatalogImageCover'],
    can(['products', 'update'], ['categories', 'update'])),
  // media_sources: vincular una cuenta externa es configuración del comercio
  ...fill(['startMediaSourceConnection', 'completeMediaSourceConnection', 'disconnectMediaSource'], can(['settings', 'update'])),
  updatedProducts: can(['categories', 'create'], ['categories', 'update']),
  // Replacing/removing the image of an existing category is an edit.
  ...fill(['editOneCategoryProduct', 'updatedCatWithProducts', 'setImageCategoryProduct', 'removeImageCategoryProduct', 'restoreCategoryProduct'], can(['categories', 'update'])),
  archiveCategoryProduct: can(['categories', 'delete']),
  ...fill(['deleteCatOfProducts', 'deleteCatFinalOfProducts'], can(['categories', 'delete'])),

  // category_store (platform catalog)
  ...fill(['registerCategoryStore', 'desCategoryStore'], DENY),

  // clients
  createClients: can(['clients', 'create'], SELLING),
  editOneClient: can(['clients', 'update']),
  // Desactivar/reactivar conserva el registro: se autoriza como edición, no como borrado.
  setClientStatus: can(['clients', 'update']),
  deleteClient: can(['clients', 'delete']),

  // dashboard
  ...fill(['createDashboardComponent', 'updateDashboardComponent', 'deleteDashboardComponent'], can(['dashboard', 'update'])),

  // delivery
  ...fill(['createDeliveryMethod', 'updateDeliveryMethod'], can(['settings', 'update'])),
  updateSaleDeliveryStatus: can(['orders', 'update']),

  // devices
  newRegisterDeviceUser: AUTHENTICATED,

  // filter_config
  createFilterConfig: MEMBER,

  // geolocations (platform catalog)
  ...fill([
    'createCity', 'editMunicipalities', 'createDepartments', 'editDepartments',
    'createCountry', 'editCountries', 'deleteCountries'
  ], DENY),

  // modules (menu structure is platform-managed; ordering is a store setting)
  updateModuleOrder: can(['settings', 'update']),
  ...fill(['registerModule', 'editModule', 'deleteOneModule', 'createModule', 'deleteModule', 'createSubModule', 'deleteSubModule'], DENY),

  // order_workflow
  addOrderNote: can(SELLING, ['orders', 'update']),
  createThirdParty: can(['suppliers', 'create']),
  ...fill(['updateThirdParty', 'scheduleThirdPartyTaxProfile', 'restoreThirdParty'], can(['suppliers', 'update'])),
  archiveThirdParty: can(['suppliers', 'delete']),
  ...fill(['createPurchaseOrder', 'updatePurchaseOrder'], can(['purchases', 'create'])),
  approvePurchaseOrder: can(['purchases', 'approve']),
  ...fill(['cancelPurchaseOrder', 'closePurchaseOrder', 'reverseGoodsReceipt', 'voidSupplierInvoice'], can(['purchases', 'cancel'])),
  // La factura crea deuda (2205) e IVA descontable: requiere aprobar compras.
  ...fill(['registerSupplierInvoice', 'registerDirectPurchase', 'registerSupplierCreditNote'], can(['purchases', 'approve'])),
  registerExpense: can(['purchases', 'approve'], ['finance', 'create']),
  payExpense: can(['finance', 'create']),
  voidExpense: can(['purchases', 'cancel'], ['finance', 'update']),
  // Devolver mercancía no facturada saca unidades al costo de compra.
  returnGoodsToSupplier: can(['purchases', 'cancel']),
  // Pagar a proveedores mueve dinero (caja o banco): acto de tesorería.
  ...fill(['paySupplier', 'applySupplierAdvance'], can(['finance', 'create'])),
  voidSupplierPayment: can(['finance', 'approve']),
  // Recibir mercancía mueve inventario y contabiliza (Dr 1435 / Cr 220510).
  receiveGoods: can(['purchases', 'update']),
  saveProductRecipe: can(['products', 'update']),
  // product_imports: el borrador no escribe en el catálogo; compras e inventario se validan al confirmar.
  ...fill(['createProductImport', 'appendProductImportRows', 'validateProductImport', 'updateProductImportRows', 'bulkUpdateProductImportRows', 'setProductImportDocuments', 'discardProductImport', 'confirmProductImport', 'cancelProductImport', 'retryProductImport'], can(['products', 'create'], ['products', 'update'])),
  // supplier_imports: el borrador no escribe en el directorio; al confirmar se exige crear o actualizar según las filas.
  ...fill(['createSupplierImport', 'appendSupplierImportRows', 'validateSupplierImport', 'updateSupplierImportRows', 'bulkUpdateSupplierImportRows', 'discardSupplierImport', 'confirmSupplierImport', 'cancelSupplierImport', 'retrySupplierImport'], can(['suppliers', 'create'], ['suppliers', 'update'])),
  // Margen objetivo del comercio: configuración STORE (mismo criterio que app_configurations).
  setProductImportTargetMargin: can(['settings', 'update']),
  removeProductRecipe: can(['products', 'update']),
  // Apertura valorada: asiento contra patrimonio (360510); acto contable, no de compras.
  openInventoryValuation: can(['finance', 'approve']),
  ...fill(['upsertSupplierProduct', 'removeSupplierProduct'], can(['purchases', 'update'], ['suppliers', 'update'])),
  saveOrderWorkflow: can(['settings', 'update']),
  // order_notifications: automations send from the store's number, so the resolver also requires whatsapp:update;
  // a manual notice also requires whatsapp:read (same rule as sending a receipt).
  // wallet_payments: quién recibe el dinero lo decide solo el propietario; un reverso o una incidencia, quien aprueba finanzas.
  ...fill(['saveWalletAccount', 'retireWalletAccount', 'testWalletAccount', 'saveWalletManualAccount', 'setWalletManualActive', 'retireWalletManualAccount', 'saveWalletSettings'], OWNER),
  ...fill(['startWalletCheckout', 'nextWalletQr', 'refreshWalletCheckout', 'releaseWalletCheckout', 'retryWalletSettlement', 'confirmWalletManualPayment'], can(SELLING, ['finance', 'create'])),
  ...fill(['requestWalletReversal', 'resolveWalletIncident'], can(['finance', 'approve'])),
  // electronic_invoicing: activar, numerar y conciliar consecutivos comprometen fiscalmente al comercio: solo el propietario.
  ...fill(['setFiscalEnabled', 'updateFiscalSettings', 'createFiscalRange', 'closeFiscalRange', 'reconcileFiscalRange', 'authorizeFiscalCredential'], OWNER),
  setFiscalCustomer: can(['clients', 'update'], ['orders', 'create']),
  ...fill(['retryFiscalIntent', 'reissueFiscalDocument'], can(['finance', 'approve'])),
  // Con orders:read solo sale al correo registrado en el documento; otro destino exige finance:read (lo valida el resolver),
  // porque el ZIP lleva el XML que fiscalDocumentXml/Package reservan a finanzas.
  sendFiscalDocument: can(ORDERS_READ, ['finance', 'read']),
  ...fill(['setOrderNotificationsEnabled', 'updateOrderNotificationStage'], can(['settings', 'update'])),
  ...fill(['sendOrderNotification', 'sendOrderNotificationNow', 'cancelOrderNotification', 'setOrderNotificationOptOut'], can(['orders', 'update'])),

  // payment_method / payments
  ...fill(['createPaymentMethod', 'updatePaymentMethod', 'deletePaymentMethod'], can(['settings', 'update'])),
  setPaymentFinancialKind: can(['finance', 'update']),

  // pos_print_core
  printSaleTicket: can(ORDERS_READ),
  printReceiptSample: can(['settings', 'update']),
  // Printer administration (workstation config.json). Reading is needed by cashiers to see printer status.
  refreshPrinters: can(['settings', 'read'], ORDERS_READ),
  ...fill(['savePrinterSettings', 'resetPrinterSettings', 'setDefaultPrinter', 'assignPrinterRole', 'printTestTicket', 'clearPrinterQueue', 'removePrinter', 'setPrinterHidden'], can(['settings', 'update'])),
  sendSaleReceiptWhatsapp: can(ORDERS_READ),

  // product_optional_extra
  ...fill([
    'updateExtProductFoods', 'updateMultipleExtProduct', 'editExtProductFoods', 'deleteExtraProduct',
    'editExtraProductFoods', 'DeleteExtProductFoodsOptional', 'updateExtProductOptional',
    'updateExtProductSubOptional', 'DeleteExtFoodSubsOptional', 'editExtFoodSubsOptional',
    'editExtProductFoodOptional', 'setImageExtraProduct', 'removeImageExtraProduct'
  ], can(['products', 'update'])),

  // products
  ...fill(['createFeature', 'createArea', 'createFeatureType'], can(['products', 'create'])),
  updateProductFoods: can(['products', 'create'], ['products', 'update']),
  ...fill([
    'registerAvailableProduct', 'updateAvailableProduct', 'editAvailableProduct', 'setImageProducts',
    'updateMultipleProducts', 'editProductFoods', 'registerTagToProduct', 'updateProductCategory',
    'updateStatusProduct'
  ], can(['products', 'update'])),
  deleteProductFoods: can(['products', 'delete']),

  // reports
  ...fill(['requestReportExport', 'cancelReportJob', 'retryReportJob'], can(['reports', 'export'])),

  // roles
  createRoleMutation: can(['roles', 'create']),
  ...fill(['updateRoleMutation', 'updateRolesPriority'], can(['roles', 'update'])),
  removeRoles: can(['roles', 'delete']),

  // sales_cancellations
  ...fill(['recoverStuckSaleCancellation', 'confirmExternalSaleCancellation', 'verifyCancellationProviderSettlement',
    'registerCancellationCreditNote'], can(['refunds', 'approve'])),
  cancelUnpaidSaleOrder: can(['orders', 'cancel']),
  ...fill(['requestCancellationManualReview', 'requestFullSaleCancellation'], can(['refunds', 'create'], ['orders', 'cancel'])),
  withdrawPendingSaleCancellation: can(['refunds', 'cancel']),

  // sales_corrections
  ...fill(['requestSaleCorrection', 'approveSaleCorrection', 'rejectSaleCorrection', 'applySaleCorrection'], can(['refunds', 'create'])),
  // sales_refunds
  requestSaleRefund: can(['refunds', 'create']),
  confirmExternalSaleRefund: can(['refunds', 'approve']),
  cancelSaleRefund: can(['refunds', 'cancel']),

  // schedule_store
  ...fill(['setStoreScheduleReserve', 'setStoreSchedule'], can(['schedules', 'update'])),

  // shopping / status_order
  registerShoppingCart: can(SELLING),
  ...fill(['registerSalesStore', 'createOrder'], can(SELLING)),
  ...fill(['moveOrderBoardStatus', 'deleteOneItem'], can(['orders', 'update'])),

  // status_order_types
  ...fill(['createOrderStatusType', 'updateOrderStatusType', 'deleteOrderStatusType', 'updateOrderStatusPriorities', 'setOrderBoardColumnSort'], can(['settings', 'update'])),

  // stock
  updateManageStock: can(['inventory', 'update']),
  restockProduct: can(['inventory', 'create']),
  // COUNT also needs inventory.update and OPENING finance.approve (checked in the use case).
  registerInventoryEntry: can(['inventory', 'create']),

  // store
  ...fill(['registerBanner', 'deleteOneBanner', 'registerLogo', 'deleteALogoStore'], can(['settings', 'update'])),
  upsertGoal: can(['settings', 'update'], ['dashboard', 'update']),
  updateStoreInfo: can(['settings', 'update']),
  ...fill(['setScheduleOpenAll', 'createDeliveryTime'], can(['schedules', 'update'])),
  deleteStore: OWNER,
  // R4.02 (D-4): solo el propietario cambia el perfil fiscal (régimen, franquicia, nombre comercial).
  updateStoreLegalProfile: OWNER,
  cancelScheduledTaxProfileVersion: OWNER,
  newRegisterStore: ACCOUNT,

  // POS waitlist: whoever can sell can park, resume, cancel or delete parked sales.
  ...fill(['savePendingSale', 'claimPendingSale', 'setPendingSaleStatus', 'setPendingSaleReference', 'deletePendingSale'],
    can(SELLING)),
  // tables
  ...fill(['updateStoreTable', 'storeTablesCreate', 'saveFloorLayout'], can(['settings', 'update'])),
  // Physical count / waste. Going below committed units additionally needs inventory.approve (checked in the use case).
  adjustInventoryStock: can(['inventory', 'update']),
  holdInventoryLot: can(['inventory', 'update']),
  // Disable a product with its inventory: products update/delete (WRITE_OFF also needs inventory.update, checked in the resolver).
  disableProductWithInventory: can(['products', 'update'], ['products', 'delete']),
  // Anomaly release: inventory.update here; ALL scope on tables AND orders is checked in the use case.
  releaseAnomalousCommitments: can(['inventory', 'update']),
  openTableSession: can(['tables', 'create']),
  ...fill(['addTableSessionItems', 'updateTableSession', 'requestTableBill', 'reopenTableSession', 'transferTableSession', 'assignTableSession'],
    can(['tables', 'update'])),
  // Unificar mesas / separar: rearranges open tabs (no stock, no money moves); the service checks who handles each tab.
  ...fill(['joinTables', 'unlinkTable', 'moveTableSessionItems'], can(['tables', 'update'])),
  // Removing consumption or changing its price affects what is charged: supervisor only (audited).
  ...fill(['voidTableSessionItem', 'repriceTableSession'], can(['tables', 'approve'])),
  // Printing a pre-bill or a kitchen order does not change the tab.
  ...fill(['printTableBill', 'printTableOrder'], can(['tables', 'read'])),
  // A tab with consumption additionally needs tables.approve (checked in the resolver).
  cancelTableSession: can(['tables', 'cancel'], ['tables', 'approve']),

  // tags
  ...fill(['registerTag', 'registerTagName', 'registerMultipleTags', 'EditTags'], can(['products', 'update'])),
  deleteOneTag: can(['products', 'delete']),

  // user (accounts are created through registerUser / invitations)
  createUser: DENY,

  // employees (this module)
  ...fill(['inviteEmployee', 'resendEmployeeInvitation'], can(['employees', 'create'])),
  ...fill(['revokeEmployeeInvitation', 'updateEmployeeRole', 'suspendEmployees', 'reactivateEmployees'], can(['employees', 'update'])),
  removeEmployees: can(['employees', 'delete']),
  unlockEmployeeAccess: OWNER,
  acceptEmployeeInvitation: PUBLIC,
  acceptMyInvitation: ACCOUNT,
  transferStoreOwnership: OWNER,
  ...fill(['generateEmployeeAccess', 'revokeEmployeeAccess'], can(['employees', 'update'])),
  // device_pairing: the code is also issued with an employee's temporary access
  createDevicePairingCode: can(['settings', 'update'], ['employees', 'update']),
  ...fill(['renamePairedDevice', 'revokePairedDevice', 'setDevicePairingRequired'], can(['settings', 'update'])),
  ...fill(['startEmployeeAccessChallenge', 'redeemEmployeeAccess'], PUBLIC),
  requestPasswordSetupLink: ACCOUNT,

  // whatsapp sessions (scope ownership is enforced in the use case)
  ...fill(['linkWhatsappSession', 'disconnectWhatsappSession', 'cancelWhatsappLink', 'reconnectWhatsappSession'], MEMBER),
  // Manual sends from the store's number: whatsapp:update re-checked in the use case.
  ...fill(['sendStoreWhatsappMessage', 'sendStoreWhatsappCampaign', 'importStoreWhatsappContacts'], can(['whatsapp', 'update'] as const))
}
