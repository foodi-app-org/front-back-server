import type { PubSub } from 'graphql-subscriptions'
import { fingerprint } from '@modules/cash_management/application/use-cases/cash-operations'
import { SecretVault } from '@modules/electronic_invoicing/infrastructure/security/secret-vault'

import { WalletCheckoutService } from '../application/wallet-checkout.service'
import type { WalletGateway } from '../domain/ports'
import { WalletError } from '../domain/wallet-payment'
import { accountUnchanged } from '../infrastructure/account-lock'
import { advanceBook } from '../infrastructure/advance-book'
import { walletEnvironment } from '../infrastructure/environment'
import { NequiGateway } from '../infrastructure/nequi/nequi-gateway'
import { stockHold } from '../infrastructure/stock-hold'
import { WalletRepository } from '../infrastructure/wallet.repository'
import {
 methodIsWallet, ownsOpenSession, saleSettler
} from './sale-settler'
import { scheduleWallet } from './wallet-schedule'

export { walletEnvironment }

let gateway: WalletGateway = new NequiGateway()
let pubsub: PubSub | undefined

/** El proceso de fondo registra ventas sin petición: necesita el mismo canal de avisos que la API. */
export const configureWallet = (options: { gateway?: WalletGateway, pubsub?: PubSub }): void => {
  gateway = options.gateway ?? gateway
  pubsub = options.pubsub ?? pubsub
}

/** La misma clave maestra del equipo; el nombre del secreto impide usar un sobre fiscal como credencial de cobro. */
const walletVault = (storeId: string): { available: boolean, seal: (name: string, value: string) => string, open: (name: string, sealed: string) => string } => {
  const vault = new SecretVault(storeId)
  const guard = (work: () => string): string => {
    try { return work() } catch { throw new WalletError('WALLET_VAULT_UNAVAILABLE', 'Este equipo no puede abrir las credenciales del comercio: configúralas de nuevo desde el computador principal') }
  }

  return { available: vault.available, seal: (name, value) => guard(() => vault.seal(name, value)), open: (name, sealed) => guard(() => vault.open(name, sealed)) }
}

export function walletContext (storeId: string) {
  const repository = new WalletRepository(storeId)
  const vault = walletVault(storeId)
  const [stock, advances] = [stockHold(storeId), advanceBook(storeId, repository)]
  const service = new WalletCheckoutService({
    repository, gateway, vault, fingerprint, stock, advances, environment: walletEnvironment, settler: saleSettler({ storeId, repository, environment: walletEnvironment, stock, advances, pubsub }),
    methodIsWallet: async payId => await methodIsWallet(storeId, payId), accountUnchanged: async (command, transaction) => await accountUnchanged(storeId, command, transaction),
    ownsOpenSession: async (sessionId, actorId, transaction) => await ownsOpenSession(storeId, sessionId, actorId, transaction), wake: atMs => { scheduleWallet(storeId, atMs) }
  })

  return { repository, service, vaultAvailable: vault.available }
}
