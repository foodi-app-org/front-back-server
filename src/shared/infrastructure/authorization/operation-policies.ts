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
  // accounting
  ...fill(['accountingAccounts', 'journalEntries', 'journalEntry', 'trialBalance', 'generalLedger'], can(['finance', 'read'])),

  // app_configurations (feature flags consumed by the whole UI)
  ...fill(['getConfiguration', 'getConfigurations', 'getResolvedConfiguration'], MEMBER),
  getConfigurationEvents: can(['settings', 'read']),

  // cash_management
  ...fill(['getPreviousCashFloat', 'cashSchemaStatus', 'getCashUnlinkedSales'], can(['finance', 'read'])),
  getSessionPaymentPolicy: can(['finance', 'read'], SELLING),
  // Selling needs to know whether a cash session is open.
  ...fill(['cashManagementContext', 'getCashRegisters', 'getCurrentCashSession'], can(['finance', 'read'], SELLING)),
  ...fill(['getCashSessions', 'getCashSession', 'getCashMovements', 'getCashSessionReconciliation'], can(['finance', 'read'])),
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
    'getDashboardSummary', 'getDashboardSalesTrend', 'getDashboardSalesByCategory',
    'getDashboardTopProducts', 'getDashboardRecentOrders'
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
    'getAllDepartments', 'countries', 'getOneCountry', 'road', 'economicActivities'
  ], PUBLIC),

  // modules (the resolver filters by the effective permissions)
  ...fill(['getAllModules', 'modules', 'module', 'subModules', 'subModule'], MEMBER),

  // order_workflow
  getOrderWorkflow: can(ORDERS_READ, ['settings', 'read']),

  // payment_method / payments
  ...fill(['getPaymentMethod', 'getAllPaymentMethods'], can(ORDERS_READ, ['settings', 'read'], ['finance', 'read'])),
  getFinancialPaymentMethods: can(['finance', 'read'], ['settings', 'read']),

  // product_optional_extra
  ...fill([
    'ExtProductFoodsOne', 'ExtProductFoodsAll', 'ExtProductFoodsInStock', 'ExtProductFoodsLogis',
    'ExtProductFoodsOptionalAll', 'ExtProductFoodsOptionalOne', 'ExtProductFoodsSubOptionalAll',
    'ExtProductFoodsSubOptionalOne'
  ], PRODUCT_CATALOG),

  // products
  ...fill([
    'features', 'areas', 'getAreas', 'getAllAvailableProduct', 'typeFeatures', 'getProductFoods',
    'productFoods', 'productFoodsOne', 'priceMin', 'priceMax', 'orderBy', 'productFoodsLogis',
    'getMinPrice', 'findProductByBarcode', 'productFoodsAll'
  ], PRODUCT_CATALOG),

  // reports
  ...fill(['getAvailableReports', 'getRecentReportRequests', 'getReportJobStatus'], can(['reports', 'read'])),
  downloadReport: can(['reports', 'export']),

  // roles (the employees screen needs the role list)
  ...fill(['getRole', 'getRoles'], can(['roles', 'read'], ['employees', 'read'])),

  // sales
  ...fill(['getTodaySales', 'getSalesAmountToday', 'getSalesIndicators'], can(ORDERS_READ, ['dashboard', 'read'])),
  getFinancialActivity: can(['finance', 'read'], ['dashboard', 'read']),

  // sales_cancellations / reconciliation / refunds
  ...fill(['getSaleCancellation', 'getSaleCancellationLedger'], can(['refunds', 'read'], ORDERS_READ)),
  getSalesReconciliation: can(ORDERS_READ),
  ...fill(['getSaleRefundPreview', 'getSaleRefunds', 'getSaleRefundKardexAudit'], can(['refunds', 'read'])),
  ...fill(['getSaleRefundAccounting', 'getRefundSettlementLedger'], can(['refunds', 'read'], ['finance', 'read'])),

  // schedule_store (open/closed state is shown everywhere)
  ...fill(['getStoreSchedules', 'getOneStoreSchedules'], MEMBER),

  // shopping (POS cart)
  getAllShoppingCart: can(SELLING, ORDERS_READ),

  // status_order
  ...fill(['getOneSalesStore', 'getAllSalesStore', 'getOrderBoardColumns', 'getOrderBoardHistory'], can(ORDERS_READ)),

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

  // tables
  ...fill(['storeTables'], can(ORDERS_READ, ['settings', 'read'], ['tables', 'read'])),
  // table sessions (floor). `tableActivity` is the realtime subscription (checked per event).
  ...fill(['tableFloor', 'tableSession', 'tableSessionHistory', 'tableActivity'], can(['tables', 'read'])),
  // Realtime availability (sellers, floor staff and inventory) and who commits a unit.
  ...fill(['inventoryAvailability'], can(SELLING, ['inventory', 'read'], ['tables', 'read'])),
  ...fill(['inventoryCommitments'], can(['inventory', 'read'], ['tables', 'read'])),
  // Socket policy of the legacy `newStoreOrder` subscription (it had no authorization).
  newStoreOrder: can(ORDERS_READ),

  // tags
  ...fill(['getAllTags', 'getOneTags'], PRODUCT_CATALOG),

  // user
  getUser: AUTHENTICATED,
  getUserByEmail: can(['employees', 'read']),

  // employees / access (this module)
  myAccess: AUTHENTICATED,
  myStores: AUTHENTICATED,
  // Must answer precisely when membership is gone (suspended/removed).
  myAccessStatus: ACCOUNT,
  myPendingInvitations: ACCOUNT,
  permissionCatalog: MEMBER,
  ...fill(['employees', 'employee', 'employeeInvitations', 'employeeActivity'], can(['employees', 'read'])),
  employeeInvitationPreview: PUBLIC,
  // temporary access QR
  employeeAccessPreview: PUBLIC,
  employeeAccessStatus: can(['employees', 'update']),

  // whatsapp sessions (ownership is enforced in the use case)
  ...fill(['whatsappSenders', 'whatsappSession'], MEMBER),

  // demo subscription helper
  currentNumber: PUBLIC
}

export const MUTATION_POLICIES: Record<string, OperationPolicy> = {
  // app_configurations
  // Scope-aware: USER preferences (theme…) for any member; STORE needs
  // settings:update (checked in the resolver).
  ...fill(['upsertConfiguration', 'upsertConfigurations', 'resetConfiguration'], MEMBER),

  // auth
  ...fill(['registerUser', 'loginUser'], PUBLIC),

  // cash_management
  ...fill(['saveCashRegister', 'recordDeliveryCashPayout'], can(['finance', 'create'])),
  ...fill(['openCashSession', 'recordCashMovement'], can(['finance', 'create'])),
  ...fill(['reverseCashMovement', 'beginCashClose', 'submitCashCount'], can(['finance', 'update'])),
  ...fill(['recountCashClose', 'approveCashClose', 'finalizeCashClose'], can(['finance', 'approve'])),

  // category_products
  updatedProducts: can(['categories', 'create'], ['categories', 'update']),
  ...fill(['editOneCategoryProduct', 'updatedCatWithProducts'], can(['categories', 'update'])),
  ...fill(['deleteCatOfProducts', 'deleteCatFinalOfProducts'], can(['categories', 'delete'])),

  // category_store (platform catalog)
  ...fill(['registerCategoryStore', 'desCategoryStore'], DENY),

  // clients
  createClients: can(['clients', 'create'], SELLING),
  editOneClient: can(['clients', 'update']),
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
  saveOrderWorkflow: can(['settings', 'update']),

  // payment_method / payments
  ...fill(['createPaymentMethod', 'updatePaymentMethod', 'deletePaymentMethod'], can(['settings', 'update'])),
  setPaymentFinancialKind: can(['finance', 'update']),

  // pos_print_core
  printSaleTicket: can(ORDERS_READ),
  sendSaleReceiptWhatsapp: can(ORDERS_READ),

  // product_optional_extra
  ...fill([
    'updateExtProductFoods', 'updateMultipleExtProduct', 'editExtProductFoods', 'deleteExtraProduct',
    'editExtraProductFoods', 'DeleteExtProductFoodsOptional', 'updateExtProductOptional',
    'updateExtProductSubOptional', 'DeleteExtFoodSubsOptional', 'editExtFoodSubsOptional',
    'editExtProductFoodOptional'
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
  ...fill(['recoverStuckSaleCancellation', 'confirmExternalSaleCancellation'], can(['refunds', 'approve'])),
  cancelUnpaidSaleOrder: can(['orders', 'cancel']),
  ...fill(['requestCancellationManualReview', 'requestFullSaleCancellation'], can(['refunds', 'create'], ['orders', 'cancel'])),
  withdrawPendingSaleCancellation: can(['refunds', 'cancel']),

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
  ...fill(['createOrderStatusType', 'updateOrderStatusType', 'deleteOrderStatusType', 'updateOrderStatusPriorities'], can(['settings', 'update'])),

  // stock
  updateManageStock: can(['inventory', 'update']),
  restockProduct: can(['inventory', 'create']),

  // store
  ...fill(['registerBanner', 'deleteOneBanner', 'registerLogo', 'deleteALogoStore'], can(['settings', 'update'])),
  upsertGoal: can(['settings', 'update'], ['dashboard', 'update']),
  updateStoreInfo: can(['settings', 'update']),
  ...fill(['setScheduleOpenAll', 'createDeliveryTime'], can(['schedules', 'update'])),
  deleteStore: OWNER,
  newRegisterStore: ACCOUNT,

  // tables
  ...fill(['updateStoreTable', 'storeTablesCreate', 'saveFloorLayout'], can(['settings', 'update'])),
  // Physical count / waste. Going below committed units additionally needs inventory.approve (checked in the use case).
  adjustInventoryStock: can(['inventory', 'update']),
  openTableSession: can(['tables', 'create']),
  ...fill(['addTableSessionItems', 'updateTableSession', 'requestTableBill', 'reopenTableSession', 'transferTableSession'],
    can(['tables', 'update'])),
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
  acceptEmployeeInvitation: PUBLIC,
  acceptMyInvitation: ACCOUNT,
  transferStoreOwnership: OWNER,
  ...fill(['generateEmployeeAccess', 'revokeEmployeeAccess'], can(['employees', 'update'])),
  ...fill(['startEmployeeAccessChallenge', 'redeemEmployeeAccess'], PUBLIC),
  requestPasswordSetupLink: ACCOUNT,

  // whatsapp sessions (scope ownership is enforced in the use case)
  ...fill(['linkWhatsappSession', 'disconnectWhatsappSession', 'reconnectWhatsappSession'], MEMBER)
}
