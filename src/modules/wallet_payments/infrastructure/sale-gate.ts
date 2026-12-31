import type { Transaction } from 'sequelize'

import { accountKey, cashPaymentInputs } from '../domain/sale-command'
import { requireWallet, spellings } from '../domain/wallet-payment'
import { isInstalled } from './installed'
import { WalletRepository } from './wallet.repository'

/**
 * Última barrera del registro de ventas, dentro de su transacción: un medio con verificación electrónica no se puede dar
 * por cobrado a mano, una venta (o la mesa o el pedido que cobra) con un QR vivo no se cobra por otra vía y una referencia ya
 * acreditada no se reutiliza. `verifiedPayId`: el medio que ya trae su evidencia; los demás de esa venta se comprueban igual.
 */
export async function assertNotWalletSale (storeId: string, command: unknown, transaction: Transaction, verifiedPayId: string | null = null): Promise<void> {
  if (!await isInstalled(storeId, transaction)) return
  const repository = new WalletRepository(storeId)
  const { inputs: all, saleReference } = cashPaymentInputs(command)
  const inputs = all.filter(input => input.methodId !== verifiedPayId)
  const guarded = await repository.guardedMethods(transaction)

  requireWallet(!inputs.some(input => guarded.includes(input.methodId) && Number(input.amountApplied) !== 0), 'WALLET_PAYMENT_UNVERIFIED', 'Este medio se cobra con el QR del comercio: ábrelo y confirma el pago desde ahí. No se registró la venta.')

  if (verifiedPayId === null) {
    const checkout = await repository.latestCheckout(saleReference, transaction)

    requireWallet(checkout?.status !== 'OPEN' && checkout?.status !== 'REVIEW', 'WALLET_CHECKOUT_OPEN', 'Esta venta tiene un cobro electrónico sin resolver. Termínalo o elige «Cobrar de otra forma» antes de usar otro medio.')
    requireWallet(!await repository.openForAccount(accountKey(command), transaction), 'WALLET_CHECKOUT_OPEN', 'Esta cuenta tiene un cobro con QR abierto en otra venta. Termínalo o elige «Cobrar de otra forma» antes de usar otro medio.')
  }
  const references = inputs.flatMap(input => spellings(input.authorizationReference))

  requireWallet(!await repository.referencesUsed(references, transaction), 'WALLET_REFERENCE_USED', 'Esa referencia ya se usó en otro pago confirmado. Verifica el movimiento en la cuenta del comercio.')
}

/** La cuenta tiene un QR abierto: cambiarla dejaría un pago del cliente sin la venta que estaba pagando. */
export async function accountBeingCharged (storeId: string, account: { tableSessionId: string } | { pendingSaleId: string }, transaction: Transaction): Promise<boolean> {
  return await isInstalled(storeId, transaction) && await new WalletRepository(storeId).openForAccount(accountKey(account), transaction) !== null
}

/** Lo que una corrección de venta debe saber del cobro verificado: un cambio a mano no puede afirmar ni borrar un pago del proveedor. */
export async function walletFacts (storeId: string, { payId, saleIds, reference }: { payId: string, saleIds: string[], reference: string | null }, transaction: Transaction): Promise<{ verifiedMethod: boolean, collected: boolean, referenceUsed: boolean }> {
  if (!await isInstalled(storeId, transaction)) return { verifiedMethod: false, collected: false, referenceUsed: false }
  const repository = new WalletRepository(storeId)

  return {
    verifiedMethod: (await repository.guardedMethods(transaction)).includes(payId), collected: await repository.salesCollected(saleIds, transaction),
    referenceUsed: await repository.referencesUsed(spellings(reference), transaction)
  }
}

/** El medio cobra con QR verificado o tiene un cobro abierto: reclasificarlo dejaría ese dinero sin poder registrarse. */
export async function walletMethodInUse (storeId: string, payId: string, transaction: Transaction): Promise<boolean> {
  return await isInstalled(storeId, transaction) && await new WalletRepository(storeId).methodInUse(payId, transaction)
}
