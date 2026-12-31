import { PRODUCT_SUB_OPTIONAL_EXTRA, SequelizeProductSubOptionalExtra } from '../../../../../modules/product_sub_optional_extra/infrastructure/db/sequelize/models/sequelize-product-sub-optional-extra.model'
import { PRODUCT_SUB_OPTIONAL_EXTRA_SOLD_MODEL } from '../../../../../modules/product_sub_optional_extra/infrastructure/db/sequelize/models/sequelize-product-sub-optional-extra-sold.model'
import { PRODUCT_AVAILABLE, SequelizeProductAvailableModel } from '../../../../../modules/products/infrastructure/db/sequelize/models/sequelize-available-product.model'
import { PRODUCT_MODEL, SequelizeProductModel } from '../../../../../modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { PRODUCT_MODEL_SOLD } from '../../../../../modules/products/infrastructure/db/sequelize/models/sequelize-product-sold.model'
import { ROLE_MODEL, SequelizeRoleModel } from '../../../../../modules/roles/infrastructure/db/sequelize/models/sequelize-roles.model'
import { SCHEDULE_MODEL, SequelizeScheduleStoreModel } from '../../../../../modules/schedule_store/infrastructure/db/sequelize/models/sequelize-schedule-store.model'
import { SHOPPING_CART_MODEL } from '../../../../../modules/shopping/infrastructure/db/sequelize/models/sequelize-shopping-cart.model'
import { SALE_TAX_LINE_MODEL } from '../../../../../modules/status_order/infrastructure/db/sequelize/models/sequelize-sale-tax-line.model'
import { STATUS_ORDER_MODEL } from '../../../../../modules/status_order/infrastructure/db/sequelize/models/sequelize-status_orders.model'
import { ORDER_STATUS_TYPE_MODEL, SequelizeStatusOrderTypesModel } from '../../../../../modules/status_order_types/infrastructure/db/sequelize/models/sequelize-status_orders_types.model'
import { SequelizeStockMovementModel, STOCK_MOVEMENT_NAME } from '../../../../../modules/stock/infrastructure/db/sequelize/models/sequelize-stock.model'
import { SequelizeStoreModel, STORE_MODEL } from '../../../../../modules/store/infrastructure/db/sequelize/models/sequelize-model'
import { SequelizeTableModel, STORE_TABLES } from '../../../../../modules/tables/infrastructure/db/sequelize/models/sequelize-table.model'
import { SequelizeTagProductModel, TAGS_PRODUCT_MODEL_NAME } from '../../../../../modules/tags/infrastructure/db/sequelize/models/sequelize-tags.model'
import { SequelizeUserModel, USER_MODEL } from '../../../../../modules/user/infrastructure/db/sequelize/models/sequelize-user.model'
import { EXTRA_PRODUCT_MODEL_SOLD } from '../../../../../modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra-sold.model'
import SequelizePaymentMethod from '@modules/payment_method/infrastructure/db/sequelize/models/sequelize-payment_method.model'
import SequelizeStockHistory from '@modules/stock/infrastructure/db/sequelize/models/sequelize-stock-history.model'
import { SequelizeCitiesModel } from '@modules/geolocations/infrastructure/db/sequelize/models/sequelize-cities.model'
import { SequelizeCountriesModel } from '@modules/geolocations/infrastructure/db/sequelize/models/sequelize-countries.model'
import { SequelizeDepartmentsModel } from '@modules/geolocations/infrastructure/db/sequelize/models/sequelize-deparments.model'
import { SequelizeTypeRoadModel } from '@modules/geolocations/infrastructure/db/sequelize/models/sequelize-type-road.model'
import { SequelizeEconomicActivityModel } from '@modules/merchant_legal/infrastructure/db/sequelize/models/sequelize-economic-activity.model'
import { SequelizeStoreEconomicActivityModel, SequelizeStoreLegalProfileModel } from '@modules/merchant_legal/infrastructure/db/sequelize/models/sequelize-store-legal-profile.model'
import { SequelizeStoreTaxProfileVersionModel } from '@modules/merchant_legal/infrastructure/db/sequelize/models/sequelize-store-tax-profile-version.model'
import { FILTER_CONFIG_MODEL, SequelizeFilterConfigModel } from '../../../../../modules/filter_config/infrastructure/repositories/sequelize-filter-config.model'
import SequelizeReportJobModel, { REPORT_JOB_MODEL } from '../../../../../modules/reports/infrastructure/db/sequelize/models/sequelize-report-job.model'
import { REFRESH_TOKEN_MODEL, SequelizeRefreshTokenModel } from '../../../../../modules/auth/infrastructure/db/sequelize/models/sequelize-refresh-token.model'
import SequelizeAppConfigurationModel from '@modules/app_configurations/infrastructure/db/sequelize/models/sequelize-app-configuration.model'
import SequelizeConfigurationEventModel from '@modules/app_configurations/infrastructure/db/sequelize/models/sequelize-configuration-event.model'
import { SequelizeEmployeeInvitationModel, SequelizeEmployeeModel } from '@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model'
import { SequelizeSecurityEventModel, SequelizeTemporarySessionModel } from '@modules/auth/infrastructure/db/sequelize/models/sequelize-session-audit.models'
import { SequelizeEmployeeAccessCodeModel } from '@modules/employees/infrastructure/db/sequelize/models/sequelize-employee-access.model'
import { SequelizeMediaSourceConnectionModel } from '@modules/media_sources/infrastructure/db/sequelize/models/sequelize-media-source-connection.model'
import { SequelizeLicenseStateModel } from '@modules/licensing/infrastructure/db/sequelize/license-state.model'
import {
  SequelizeDevicePairingCodeModel,
  SequelizeDevicePairingSettingsModel,
  SequelizePairedDeviceModel,
  SequelizePairedDeviceSessionModel
} from '@modules/device_pairing/infrastructure/db/sequelize/device-pairing.models'
import { SequelizePasswordResetModel, SequelizeUserIdentityModel, SequelizeUserSecurityModel } from '@modules/auth/infrastructure/db/sequelize/models/sequelize-auth-security.models'
import { SequelizeStoreMembershipModel } from '@modules/employees/infrastructure/db/sequelize/models/sequelize-store-membership.model'
import  SequelizeSessionPaymentPolicyModel, { MODEL_SESSION_PAYMENT_POLICY_NAME } from '@modules/cash_management/infrastructure/db/sequelize/models/cash_session_payment_policy'

import { SequelizeInventoryEntryModel } from '@modules/stock/infrastructure/db/sequelize/models/sequelize-inventory-entry.model'
import { SequelizeRecipeLineModel, SequelizeRecipeModel } from '@modules/recipes/infrastructure/recipe.models'
import { SequelizeCostLayerModel } from '@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model'
import { SequelizeGoodsReceiptLineModel, SequelizeGoodsReceiptModel, SequelizeInventoryOpeningModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-goods-receipt.models'
import { SequelizePurchaseReturnModel, SequelizeSupplierCreditNoteLineModel, SequelizeSupplierCreditNoteModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-credit-note.models'
import { SequelizePaymentApplicationModel, SequelizeSupplierPaymentModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-payment.models'
import { SequelizeSupplierInvoiceLineModel, SequelizeSupplierInvoiceModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-invoice.models'
import { SequelizePurchaseCounterModel, SequelizePurchaseOrderLineModel, SequelizePurchaseOrderModel, SequelizeSupplierProductModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-purchase-order.models'
import { SequelizeThirdPartyModel, SequelizeThirdPartyTaxProfileModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import { SequelizeProductImportJobModel, SequelizeProductImportRowModel } from '@modules/product_imports/infrastructure/db/sequelize/models/sequelize-product-import.models'
import { SequelizeSupplierImportJobModel, SequelizeSupplierImportRowModel } from '@modules/supplier_imports/infrastructure/db/sequelize/models/sequelize-supplier-import.models'
import { PRODUCT_OPTIONAL_EXTRA_SOLD_MODEL } from '../../../../../modules/product_optional_extra/infrastructure/db/sequelize/models/sequelize-product-optional-extra-sold.model'
import { PRODUCT_OPTIONAL_EXTRA_MODEL, SequelizeProductOptionalExtra } from '../../../../../modules/product_optional_extra/infrastructure/db/sequelize/models/sequelize-product-optional-extra.model'
import { EXTRA_PRODUCT_MODEL, SequelizeProductExtra } from '../../../../../modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { SequelizeSubmoduleModel, SUB_MODULES_MODEL } from '../../../../../modules/modules/infrastructure/db/sequelize/models/sequelize-sub-modules.model'
import { MODULES_MODEL, SequelizeModuleModel } from '../../../../../modules/modules/infrastructure/db/sequelize/models/sequelize-modules.model'
import { SequelizeDeviceModel, USER_DEVICE_MODEL } from '../../../../../modules/devices/infrastructure/db/sequelize/models/sequelize-model'
import { DASHBOARD_COMPONENTS, SequelizeDashboardComponentsModel } from '../../../../../modules/dashboard/infrastructure/db/sequelize/models/sequelize-dashboard-components.model'
import { CLIENTS_TABLE, SequelizeClientModel } from '../../../../../modules/clients/infrastructure/db/sequelize/models/sequelize-table.model'
import { CATEGORY_PRODUCT_MODEL, SequelizeCategoryProductModel } from '../../../../../modules/category_products/infrastructure/db/sequelize/models/sequelize-model'
import { MODEL_CAT_STORE_NAME, SequelizeCategoryStoreModel } from '../../../../../modules/category_store/infrastructure/repositories/sequelize-model'

export const models = {
  User: SequelizeUserModel,
  Store: SequelizeStoreModel,
  CategoryStore: SequelizeCategoryStoreModel,
  CategoryProduct: SequelizeCategoryProductModel,
  ScheduleStore: SequelizeScheduleStoreModel,
  StatusOrderTypes: SequelizeStatusOrderTypesModel,
  Product: SequelizeProductModel,
  Device: SequelizeDeviceModel,
  Module: SequelizeModuleModel,
  Submodule: SequelizeSubmoduleModel,
  Role: SequelizeRoleModel,
  Table: SequelizeTableModel,
  StockMovement: SequelizeStockMovementModel,
  TagProduct: SequelizeTagProductModel,
  Client: SequelizeClientModel,
  DashboardComponents: SequelizeDashboardComponentsModel,
  ProductOptionalExtra: SequelizeProductOptionalExtra,
  ProductSubOptionalExtra: SequelizeProductSubOptionalExtra,
  ProductExtra: SequelizeProductExtra,
  AvailableProduct: SequelizeProductAvailableModel,
  // SOLD MODELS

  // PaymentMethod
  PaymentMethod: SequelizePaymentMethod,

  StockHistory: SequelizeStockHistory,

  // Countries: SequelizeCountriesModel
  Countries: SequelizeCountriesModel,
  Cities: SequelizeCitiesModel,
  Departments: SequelizeDepartmentsModel,
  TypeRoad: SequelizeTypeRoadModel,

  // Merchant legal (vinculación)
  EconomicActivity: SequelizeEconomicActivityModel,
  StoreLegalProfile: SequelizeStoreLegalProfileModel,
  StoreEconomicActivity: SequelizeStoreEconomicActivityModel,
  StoreTaxProfileVersion: SequelizeStoreTaxProfileVersionModel,

  // FilterConfig
  FilterConfig: SequelizeFilterConfigModel,

  // Reports
  ReportJob: SequelizeReportJobModel,

  // Auth
  RefreshToken: SequelizeRefreshTokenModel,

  // AppConfiguration
  AppConfiguration: SequelizeAppConfigurationModel,
  //ConfigurationEvent
  ConfigurationEvent: SequelizeConfigurationEventModel,
  SequelizeSessionPaymentPolicyModel: SequelizeSessionPaymentPolicyModel,
  // Employees & memberships
  Employee: SequelizeEmployeeModel,
  EmployeeInvitation: SequelizeEmployeeInvitationModel,
  StoreMembership: SequelizeStoreMembershipModel,
  // Global identity security
  UserSecurity: SequelizeUserSecurityModel,
  UserIdentity: SequelizeUserIdentityModel,
  PasswordReset: SequelizePasswordResetModel,
  TemporarySession: SequelizeTemporarySessionModel,
  SecurityEvent: SequelizeSecurityEventModel,
  EmployeeAccessCode: SequelizeEmployeeAccessCodeModel,
  LicenseState: SequelizeLicenseStateModel,
  // Galerías externas (Instagram)
  MediaSourceConnection: SequelizeMediaSourceConnectionModel,
  // Vinculación de dispositivos (public)
  DevicePairingCode: SequelizeDevicePairingCodeModel,
  PairedDevice: SequelizePairedDeviceModel,
  PairedDeviceSession: SequelizePairedDeviceSessionModel,
  DevicePairingSettings: SequelizeDevicePairingSettingsModel,
  // Terceros (proveedores)
  ThirdParty: SequelizeThirdPartyModel,
  ThirdPartyTaxProfile: SequelizeThirdPartyTaxProfileModel,
  // Compras
  SupplierProduct: SequelizeSupplierProductModel,
  PurchaseOrder: SequelizePurchaseOrderModel,
  PurchaseOrderLine: SequelizePurchaseOrderLineModel,
  PurchaseCounter: SequelizePurchaseCounterModel,
  GoodsReceipt: SequelizeGoodsReceiptModel,
  GoodsReceiptLine: SequelizeGoodsReceiptLineModel,
  InventoryOpening: SequelizeInventoryOpeningModel,
  InventoryCostLayer: SequelizeCostLayerModel,
  InventoryEntry: SequelizeInventoryEntryModel,
  ProductRecipe: SequelizeRecipeModel,
  ProductRecipeLine: SequelizeRecipeLineModel,
  SupplierInvoice: SequelizeSupplierInvoiceModel,
  SupplierInvoiceLine: SequelizeSupplierInvoiceLineModel,
  SupplierPayment: SequelizeSupplierPaymentModel,
  SupplierPaymentApplication: SequelizePaymentApplicationModel,
  SupplierCreditNote: SequelizeSupplierCreditNoteModel,
  SupplierCreditNoteLine: SequelizeSupplierCreditNoteLineModel,
  PurchaseReturn: SequelizePurchaseReturnModel,
  // Importación masiva de productos
  ProductImportJob: SequelizeProductImportJobModel,
  ProductImportRow: SequelizeProductImportRowModel,
  SupplierImportJob: SequelizeSupplierImportJobModel,
  SupplierImportRow: SequelizeSupplierImportRowModel
}

export const models_names = {
  User: USER_MODEL,
  Store: STORE_MODEL,
  CategoryStore: MODEL_CAT_STORE_NAME,
  CategoryProduct: CATEGORY_PRODUCT_MODEL,
  ScheduleStore: SCHEDULE_MODEL,
  StatusOrderTypes: ORDER_STATUS_TYPE_MODEL,
  statusOrder: STATUS_ORDER_MODEL,
  ShoppingCart: SHOPPING_CART_MODEL,
  Product: PRODUCT_MODEL,
  Device: USER_DEVICE_MODEL,
  Module: MODULES_MODEL,
  Submodule: SUB_MODULES_MODEL,
  Role: ROLE_MODEL,
  Table: STORE_TABLES,
  StockMovement: STOCK_MOVEMENT_NAME,
  TagProduct: TAGS_PRODUCT_MODEL_NAME,
  Client: CLIENTS_TABLE,
  DashboardComponents: DASHBOARD_COMPONENTS,
  ProductOptionalExtra: PRODUCT_OPTIONAL_EXTRA_MODEL,
  ProductSubOptionalExtra: PRODUCT_SUB_OPTIONAL_EXTRA,
  ProductExtra: EXTRA_PRODUCT_MODEL,
  AvailableProduct: PRODUCT_AVAILABLE,
  ProductOptionalExtraSold: PRODUCT_OPTIONAL_EXTRA_SOLD_MODEL,
  ProductSubOptionalExtraSold: PRODUCT_SUB_OPTIONAL_EXTRA_SOLD_MODEL,
  ProductSold: PRODUCT_MODEL_SOLD,
  SaleTaxLine: SALE_TAX_LINE_MODEL,
  ExtraProductSold: EXTRA_PRODUCT_MODEL_SOLD,
  FilterConfig: FILTER_CONFIG_MODEL,
  ReportJob: REPORT_JOB_MODEL,
  RefreshToken: REFRESH_TOKEN_MODEL,
  SequelizeSessionPaymentPolicyModel: MODEL_SESSION_PAYMENT_POLICY_NAME
}
