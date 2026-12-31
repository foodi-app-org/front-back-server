/* eslint-disable no-console */
/**
 * Proceso hijo: genera un cobro, recibe la aprobación y muere (SIGKILL) en el punto pedido, sin cierre ordenado.
 * AFTER_RECEIPT: con el dinero ya guardado y la venta sin registrar. BEFORE_RECEIPT: con la respuesta de Nequi en memoria.
 */
import { NequiGateway } from '../infrastructure/nequi/nequi-gateway'
import { configureWallet, walletContext } from '../main/wallet.factory'
import { NequiSimulator } from './nequi-simulator'

const [store, operatorId, command, point] = process.argv.slice(2)
const nequi = new NequiSimulator({ 'client-a': 'secret-a' }, process.pid)

configureWallet({ gateway: new NequiGateway(nequi.transport) })
const { service } = walletContext(store)

void (async () => {
  const opened = await service.start(JSON.parse(command), { id: operatorId, storeId: store, canApproveDiscount: true, tables: 'ALL', orders: 'ALL' })
  const attempt = opened.attempts[0]

  console.log(`QR ${JSON.stringify({ id: opened.checkout.id, qrValue: attempt.qrValue, value: nequi.payments.get(attempt.qrValue!)!.value })}`)
  nequi.pay(attempt.qrValue!, { trnId: `M-${process.pid}` })
  const die = async (): Promise<never> => { process.kill(process.pid, 'SIGKILL')

 return await new Promise(() => undefined) }

  if (point === 'AFTER_RECEIPT') service.settle = die
  else nequi.beforeStatus = die
  await service.check(attempt.id, true)
})().catch(error => { console.log(`ERROR ${String(error)}`); process.exit(3) })
