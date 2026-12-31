import type { WalletEnvironment } from '../domain/wallet-payment'

/**
 * Apagado por defecto. QA solo contra una base desechable (`POS_DB_ISOLATION_ROOT`, que la conexión hace cumplir): un pago
 * de pruebas nunca puede cerrar una venta real; tampoco con `NODE_ENV=production`. Producción exige además la autorización explícita tras la certificación.
 */
export function walletEnvironment (env: NodeJS.ProcessEnv = process.env): WalletEnvironment | null {
  if (env.POS_NEQUI_ENVIRONMENT === 'PRODUCTION') return env.POS_NEQUI_ALLOW_PRODUCTION === 'true' ? 'PRODUCTION' : null

  return env.POS_NEQUI_ENVIRONMENT === 'QA' && env.POS_DB_ISOLATION_ROOT && env.NODE_ENV !== 'production' ? 'QA' : null
}
