import { GraphQLError } from 'graphql'

import type { GraphQLContext } from '../../types/context'

/**
 * Mutations that keep working in a store without a plan (never chosen, trial over or unpaid). Everything else is
 * rejected, so a new mutation needs a plan until it is listed here on purpose. Reads are never gated.
 */
export const OPEN_WITHOUT_PLAN: ReadonlySet<string> = new Set([
  // Choosing the plan, session, saved preferences (upsertConfiguration also reaches the STORE scope) and this device.
  'startLicenseCheckout', 'setLicenseRenewal', 'refreshLicense', 'newRegisterStore', 'requestPasswordSetupLink', 'newRegisterDeviceUser',
  'upsertConfiguration', 'upsertConfigurations', 'resetConfiguration', 'createFilterConfig', 'dismissStoreSetup', 'declareBuyerDocument',
  'acknowledgeRewardsNotification', 'refreshRewardsProgress', 'refreshPrinters', 'clearPrinterQueue',
  // They decide by themselves (SaleGate): a new sale is rejected. An open order takes more items only if opened before
  // the cutoff and within the grace, so never in a store that did not activate a plan; there it may only be charged.
  'registerSalesStore', 'startWalletCheckout', 'savePendingSale', 'openTableSession', 'addTableSessionItems',
  // Finishing what was already open: tabs, parked orders, deliveries.
  'claimPendingSale', 'setPendingSaleStatus', 'setPendingSaleReference', 'deletePendingSale',
  'updateTableSession', 'requestTableBill', 'reopenTableSession', 'transferTableSession', 'assignTableSession',
  'joinTables', 'unlinkTable', 'moveTableSessionItems', 'voidTableSessionItem', 'repriceTableSession', 'cancelTableSession',
  'moveOrderBoardStatus', 'updateSaleDeliveryStatus', 'addOrderNote', 'cancelOrderNotification', 'setOrderNotificationOptOut',
  'printSaleTicket', 'printTableBill', 'printTableOrder', 'sendSaleReceiptWhatsapp',
  // Cash count and close (opening a new session needs a plan, or orders still to be charged: `LicenseService.writeBlock`).
  'recordCashMovement', 'reverseCashMovement', 'recordDeliveryCashPayout',
  'beginCashClose', 'submitCashCount', 'recountCashClose', 'finalizeCashClose', 'approveCashClose',
  // Money owed to customers and tax duties of sales already made.
  'requestSaleRefund', 'confirmExternalSaleRefund', 'cancelSaleRefund', 'cancelUnpaidSaleOrder',
  'requestFullSaleCancellation', 'requestCancellationManualReview', 'withdrawPendingSaleCancellation',
  'recoverStuckSaleCancellation', 'confirmExternalSaleCancellation', 'verifyCancellationProviderSettlement', 'registerCancellationCreditNote',
  'setFiscalCustomer', 'retryFiscalIntent', 'reissueFiscalDocument', 'sendFiscalDocument', 'reconcileFiscalRange', 'authorizeFiscalCredential',
  // A verified QR charge already shown to a customer: follow it, release it, register its sale or reverse it.
  'confirmWalletManualPayment', 'setWalletManualActive', 'retireWalletManualAccount', 'nextWalletQr', 'refreshWalletCheckout', 'releaseWalletCheckout', 'retryWalletSettlement', 'requestWalletReversal', 'resolveWalletIncident', 'retireWalletAccount',
  // The merchant's own data, and withdrawing access.
  'requestReportExport', 'cancelReportJob', 'retryReportJob', 'startDataBackup', 'setDataBackupFolder', 'removeDataBackupFolder',
  'revokeEmployeeInvitation', 'suspendEmployees', 'removeEmployees', 'revokeEmployeeAccess', 'unlockEmployeeAccess',
  'revokePairedDevice', 'disconnectWhatsappSession', 'cancelWhatsappLink', 'disconnectMediaSource', 'revokeRewardsSyncInstallation',
  'transferStoreOwnership', 'deleteStore'
])

/** Message for the user when the store may not create or change anything, else null. */
export type LicenseWriteChecker = (idStore: string, mutation: string) => Promise<string | null>

let checker: LicenseWriteChecker | null = null

/** The licensing module registers the implementation; without one nothing is gated. */
export const registerLicenseWriteChecker = (next: LicenseWriteChecker | null): void => { checker = next }

/** Runs after the RBAC policy, which loads `access`: operations without an active store are not gated. */
export const enforceLicenseGate = async (mutation: string, context: GraphQLContext): Promise<void> => {
  const idStore = context?.access?.idStore

  if (!checker || !idStore || OPEN_WITHOUT_PLAN.has(mutation)) return
  const message = await checker(idStore, mutation)

  if (message) throw new GraphQLError(message, { extensions: { code: 'LICENSE_REQUIRED' } })
}
