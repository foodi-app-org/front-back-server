import { PubSub } from 'graphql-subscriptions'
import { accountingResolvers } from '@modules/accounting/interfaces/graphql/resolvers/accounting.resolver'
import { appConfigurationResolvers } from '@modules/app_configurations/interfaces/graphql/resolvers/app-configuration.resolver'
import { cashManagementResolvers } from '@modules/cash_management/interfaces/graphql/resolvers/cash.resolver'
import { sessionPaymentPolicyResolvers } from '@modules/cash_management/interfaces/graphql/resolvers/session-payment-policy.resolver'
import { dataBackupsResolvers } from '@modules/data_backups/interfaces/graphql/data-backups.resolver'
import { deliveryResolvers } from '@modules/delivery/interfaces/graphql/resolvers/delivery.resolver'
import { devicePairingResolvers } from '@modules/device_pairing/interfaces/graphql/device-pairing.resolver'
import { employeesResolvers } from '@modules/employees/interfaces/graphql/resolvers/employees.resolver'
import { geolocationsResolvers } from '@modules/geolocations/interfaces/graphql/resolvers/geolocations.resolver'
import { licenseResolvers } from '@modules/licensing/interfaces/graphql/license.resolver'
import { LicensingServices } from '@modules/licensing/main/licensing.factory'
import { merchantLegalResolvers } from '@modules/merchant_legal/interfaces/graphql/resolvers/merchant-legal.resolver'
import { paymentMethodResolvers } from '@modules/payment_method/interfaces/graphql/resolvers/payment-method.resolver'
import { paymentActorResolvers } from '@modules/payments/interfaces/graphql/resolvers/payment-actor.resolver'
import { paymentsResolvers } from '@modules/payments/interfaces/graphql/resolvers/payments.resolver'
import { printResolvers } from '@modules/pos_print_core/interfaces/graphql/resolvers/pos_print_core.resolver'
import { previewReceiptTicket, printReceiptSample } from '@modules/pos_print_core/interfaces/graphql/resolvers/receipt-preview.resolver'
import { printManagerResolvers } from '@modules/pos_print_manager/interfaces/graphql/resolvers/print-manager.resolver'
import { rewardsFeatureAccessChecker } from '@modules/rewards/infrastructure/feature-access'
import { rewardsResolvers } from '@modules/rewards/interfaces/graphql/rewards.resolver'
import { rolesResolvers } from '@modules/roles/interfaces/graphql/resolvers/roles.resolver'
import { saleCancellationResolvers } from '@modules/sales_cancellations/interfaces/graphql/resolvers/sale-cancellations.resolver'
import {  salesReconciliationResolvers } from '@modules/sales_reconciliation/interfaces/graphql/reconciliation.resolver'
import { saleRefundResolvers } from '@modules/sales_refunds/interfaces/graphql/resolvers/sale-refunds.resolver'
import { orderBoardHistoryResolvers } from '@modules/status_order/interfaces/graphql/resolvers/order-board-history.resolver'
import { storeSetupResolvers } from '@modules/store_setup/interfaces/graphql/store-setup.resolver'
import { taxesResolvers } from '@modules/taxes/interfaces/graphql/resolvers/taxes.resolver'
import { walletPaymentsResolvers } from '@modules/wallet_payments/interfaces/graphql/wallet-payments.resolver'
import { whatsappSessionsResolvers } from '@modules/whatsapp_sessions/interfaces/graphql/resolvers/whatsapp-sessions.resolver'
import { registerFeatureAccessChecker } from '@shared/infrastructure/authorization/feature-gates'
import { registerLicenseWriteChecker } from '@shared/infrastructure/authorization/license-gate'

import { authResolvers } from '../../../modules/auth/interfaces/graphql/resolvers/auth.resolver'
import { catalogImagesResolvers } from '../../../modules/catalog_images/interfaces/graphql/catalog-images.resolver'
import { categoryProductResolvers } from '../../../modules/category_products/interfaces/graphql/resolvers/category_products.resolver'
import { categoryStoreResolvers } from '../../../modules/category_store/interfaces/graphql/resolvers/category_store.resolver'
import { clientResolvers } from '../../../modules/clients/interfaces/graphql/resolvers/clients.resolver'
import { dashboardResolvers } from '../../../modules/dashboard/interfaces/graphql/resolvers/dashboard.resolver'
import { dashboardCommercialResolvers } from '../../../modules/dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver'
import { deviceUserResolvers } from '../../../modules/devices/interfaces/graphql/resolvers/devices.resolver'
import { electronicInvoicingResolvers } from '../../../modules/electronic_invoicing/interfaces/graphql/electronic-invoicing.resolver'
import { expensesResolvers } from '../../../modules/expenses/interfaces/graphql/resolvers/expenses.resolver'
import { filterConfigResolvers } from '../../../modules/filter_config/interfaces/graphql/resolvers/filter-config.resolver'
import { mediaSourcesResolvers } from '../../../modules/media_sources/interfaces/graphql/media-sources.resolver'
import { modulesResolvers } from '../../../modules/modules/interfaces/graphql/resolvers/modules.resolver'
import { orderNotesResolvers } from '../../../modules/order_notes/interfaces/graphql/resolvers/order-notes.resolver'
import { orderNotificationsResolvers } from '../../../modules/order_notifications/interfaces/graphql/resolvers/order-notifications.resolver'
import { orderWorkflowResolvers } from '../../../modules/order_workflow/interfaces/graphql/resolvers/order-workflow.resolver'
import { pendingSalesResolvers } from '../../../modules/pending_sales/interfaces/graphql/resolvers/pending-sales.resolver'
import { productExtraResolvers } from '../../../modules/product_extra/interfaces/graphql/resolvers/product-extra.resolver'
import { productImportsResolvers } from '../../../modules/product_imports/interfaces/graphql/resolvers/product-imports.resolver'
import { productOptionalExtraResolvers } from '../../../modules/product_optional_extra/interfaces/graphql/resolvers/product_optional_extra.resolver'
import { productSubOptionalExtraResolvers } from '../../../modules/product_sub_optional_extra/interfaces/graphql/resolvers/product_optional_extra.resolver'
import { productResolvers } from '../../../modules/products/interfaces/graphql/resolvers/products.resolver'
import { productAvailableResolvers } from '../../../modules/products/interfaces/graphql/resolvers/products-available.resolver'
import { purchasesResolvers } from '../../../modules/purchases/interfaces/graphql/resolvers/purchases.resolver'
import { recipesResolvers } from '../../../modules/recipes/interfaces/graphql/resolvers/recipes.resolver'
import { reportsResolvers } from '../../../modules/reports/interfaces/graphql/resolvers/reports.resolver'
import { salesResolvers } from '../../../modules/sales/interfaces/graphql/resolvers/sales.resolver'
import { saleCorrectionsResolvers } from '../../../modules/sales_corrections/interfaces/graphql/resolvers/sale-corrections.resolver'
import { scheduleStoreResolvers } from '../../../modules/schedule_store/interfaces/graphql/resolvers/schedule_store.resolver'
import { shoppingResolvers } from '../../../modules/shopping/interfaces/graphql/resolvers/shopping.resolver'
import { orderResolvers } from '../../../modules/status_order/interfaces/graphql/resolvers/order.resolver'
import { statusOrderTypesResolvers } from '../../../modules/status_order_types/interfaces/graphql/resolvers/status_order_types.resolver'
import { inventoryAvailabilityResolvers } from '../../../modules/stock/interfaces/graphql/resolvers/inventory-availability.resolver'
import { stockResolvers } from '../../../modules/stock/interfaces/graphql/resolvers/stock.resolver'
import { storeResolvers } from '../../../modules/store/interfaces/graphql/resolvers/store.resolver'
import { supplierImportsResolvers } from '../../../modules/supplier_imports/interfaces/graphql/resolvers/supplier-imports.resolver'
import { tableSessionsResolvers } from '../../../modules/tables/interfaces/graphql/resolvers/table-sessions.resolver'
import { tableResolvers } from '../../../modules/tables/interfaces/graphql/resolvers/tables.resolver'
import { tagsResolvers } from '../../../modules/tags/interfaces/graphql/resolvers/tags.resolver'
import { thirdPartiesResolvers } from '../../../modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver'
import { userResolvers } from '../../../modules/user/interfaces/graphql/resolvers/user.resolver'
import { dateTimeScalar } from './scalars/date-time.scalar'
import { moneyScalar } from './scalars/money.scalar'
import { uploadScalar } from './scalars/upload.scalar'

// Commercial availability (Rewards entitlements) is checked after RBAC for the operations in FEATURE_GATES.
registerFeatureAccessChecker(rewardsFeatureAccessChecker)
// A store without a plan may read and finish what was open, but not create or change anything.
registerLicenseWriteChecker(async (idStore, mutation) => await LicensingServices.license.writeBlock(idStore, mutation))

const pubsub = new PubSub() // create a PubSub instance with correct type
let currentNumber = 0

function incrementNumber () {
  currentNumber++
  void pubsub.publish('NUMBER_INCREMENTED', { numberIncremented: currentNumber })
  setTimeout(incrementNumber, 1000)
}

export default {
    ...orderResolvers.Type,
    ...modulesResolvers.Type,
    ...userResolvers.Type,
    ...storeResolvers.Type,
    ...categoryProductResolvers.Type,
    ...paymentMethodResolvers.Type,
    ...deliveryResolvers.Type,
    // StoreOrders gets fields from several modules: merge them instead of letting
    // the last spread win (cancellationSummary was silently dropped before).
    FiscalDocument: electronicInvoicingResolvers.FiscalDocument,
    FiscalIntent: electronicInvoicingResolvers.FiscalIntent,
    OrderBoardMoveResult: orderNotificationsResolvers.OrderBoardMoveResult,
    SalePaymentEvidence: paymentActorResolvers,
    OrderBoardHistoryItem: orderBoardHistoryResolvers,
    StoreOrders: {
        ...orderResolvers.Type.StoreOrders,
        ...saleCancellationResolvers.Type.StoreOrders,
        ...salesResolvers.Type.StoreOrders
    },
    ProductFood: {
        ...productResolvers.ProductFood,
        ...inventoryAvailabilityResolvers.ProductFood,
        ...taxesResolvers.ProductFood
    },
    ExtProductFood: inventoryAvailabilityResolvers.ExtProductFood,
    SaleRefundView: saleRefundResolvers.SaleRefundView,
    SaleCorrection: saleCorrectionsResolvers.SaleCorrection,
    StoreTaxProfile: taxesResolvers.StoreTaxProfile,
    StoreLegalProfileView: merchantLegalResolvers.StoreLegalProfileView,
    StoreTaxProfileVersion: merchantLegalResolvers.StoreTaxProfileVersion,
    TableSessionItem: tableSessionsResolvers.TableSessionItem,

    Query: {
        ...userResolvers.Query,
        ...authResolvers.Query,
        ...storeResolvers.Query,
        ...categoryStoreResolvers.Query,
        ...categoryProductResolvers.Query,
        ...catalogImagesResolvers.Query,
        ...mediaSourcesResolvers.Query,
        ...scheduleStoreResolvers.Query,
        ...statusOrderTypesResolvers.Query,
        ...shoppingResolvers.Query,
        ...productResolvers.Query,
        ...orderResolvers.Query,
        ...modulesResolvers.Query,
        ...tableResolvers.Query,
        ...salesResolvers.Query,
        ...orderWorkflowResolvers.Query,
        ...electronicInvoicingResolvers.Query,
        ...orderNotificationsResolvers.Query,
        ...orderNotesResolvers.Query,
        ...thirdPartiesResolvers.Query,
        ...purchasesResolvers.Query,
        ...expensesResolvers.Query,
        ...productImportsResolvers.Query,
        ...supplierImportsResolvers.Query,
        ...saleCorrectionsResolvers.Query,
        ...recipesResolvers.Query,
        ...tableSessionsResolvers.Query,
        ...pendingSalesResolvers.Query,
        ...inventoryAvailabilityResolvers.Query,
        ...dashboardResolvers.Query,
        ...deviceUserResolvers.Query,
        ...tagsResolvers.Query,
        ...productOptionalExtraResolvers.Query,
        ...printManagerResolvers.Query,
        ...storeSetupResolvers.Query,
        ...licenseResolvers.Query,
        ...devicePairingResolvers.Query,
        ...dataBackupsResolvers.Query,
        previewReceiptTicket,
        ...productSubOptionalExtraResolvers.Query,
        ...productExtraResolvers.Query,
        ...productAvailableResolvers.Query,
        ...clientResolvers.Query,
        ...paymentMethodResolvers.Query,
        ...geolocationsResolvers.Query,
        ...merchantLegalResolvers.Query,
        ...filterConfigResolvers.Query,
        ...stockResolvers.Query,
        ...dashboardCommercialResolvers.Query,
        ...reportsResolvers.Query,
        ...appConfigurationResolvers.Query,
        ...deliveryResolvers.Query,
        ...salesReconciliationResolvers.Query,
        ...cashManagementResolvers.Query,
        ...accountingResolvers.Query,
        ...paymentsResolvers.Query,
        ...walletPaymentsResolvers.Query,
        ...sessionPaymentPolicyResolvers.Query,
        ...saleRefundResolvers.Query,
        ...saleCancellationResolvers.Query,
        ...rolesResolvers.Query,
        ...employeesResolvers.Query,
        ...whatsappSessionsResolvers.Query,
        ...taxesResolvers.Query,
        ...rewardsResolvers.Query,

        currentNumber: async () => {
            setTimeout(incrementNumber, 1000)
            void pubsub.publish('NUMBER_INCREMENTED', { numberIncremented: currentNumber })

            return 1
        }

    },
    Mutation: {
        ...rewardsResolvers.Mutation,
        ...userResolvers.Mutation,
        ...authResolvers.Mutation,
        ...storeResolvers.Mutation,
        ...categoryStoreResolvers.Mutation,
        ...categoryProductResolvers.Mutation,
        ...catalogImagesResolvers.Mutation,
        ...mediaSourcesResolvers.Mutation,
        ...scheduleStoreResolvers.Mutation,
        ...statusOrderTypesResolvers.Mutation,
        ...shoppingResolvers.Mutation,
        ...productResolvers.Mutation,
        ...orderResolvers.Mutation,
        ...modulesResolvers.Mutation,
        ...tableResolvers.Mutation,
        ...salesResolvers.Mutation,
        ...orderWorkflowResolvers.Mutation,
        ...electronicInvoicingResolvers.Mutation,
        ...orderNotificationsResolvers.Mutation,
        ...orderNotesResolvers.Mutation,
        ...thirdPartiesResolvers.Mutation,
        ...purchasesResolvers.Mutation,
        ...expensesResolvers.Mutation,
        ...productImportsResolvers.Mutation,
        ...supplierImportsResolvers.Mutation,
        ...saleCorrectionsResolvers.Mutation,
        ...recipesResolvers.Mutation,
        ...tableSessionsResolvers.Mutation,
        ...pendingSalesResolvers.Mutation,
        ...inventoryAvailabilityResolvers.Mutation,
        ...dashboardResolvers.Mutation,
        ...deviceUserResolvers.Mutation,
        ...tagsResolvers.Mutation,
        ...productOptionalExtraResolvers.Mutation,
        ...productSubOptionalExtraResolvers.Mutation,
        ...productExtraResolvers.Mutation,
        ...productAvailableResolvers.Mutation,
        ...printResolvers.Mutation,
        printReceiptSample,
        ...printManagerResolvers.Mutation,
        ...paymentMethodResolvers.Mutation,
        ...clientResolvers.Mutation,
        ...geolocationsResolvers.Mutation,
        ...filterConfigResolvers.Mutation,
        ...stockResolvers.Mutation,
        ...reportsResolvers.Mutation,
        ...appConfigurationResolvers.Mutation,
        ...merchantLegalResolvers.Mutation,
        ...deliveryResolvers.Mutation,
        ...cashManagementResolvers.Mutation,
        ...accountingResolvers.Mutation,
        ...paymentsResolvers.Mutation,
        ...walletPaymentsResolvers.Mutation,
        ...sessionPaymentPolicyResolvers.Mutation,
        ...saleRefundResolvers.Mutation,
        ...saleCancellationResolvers.Mutation,
        ...rolesResolvers.Mutation,
        ...employeesResolvers.Mutation,
        ...whatsappSessionsResolvers.Mutation,
        ...storeSetupResolvers.Mutation,
        ...licenseResolvers.Mutation,
        ...devicePairingResolvers.Mutation,
        ...dataBackupsResolvers.Mutation

    },
    Subscription: {
     numberIncremented: {
        subscribe: () => (pubsub as any).asyncIterator(['NUMBER_INCREMENTED'])
    },
     ...productImportsResolvers.Subscription,
     ...supplierImportsResolvers.Subscription
    },
    DateTime: dateTimeScalar,
    Money: moneyScalar,
    Upload: uploadScalar
}
