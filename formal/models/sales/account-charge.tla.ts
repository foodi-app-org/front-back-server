/**
 * Una mesa o un pedido en espera que se cobra con QR mientras otro equipo lo cambia.
 *
 * Transcrito: `start` (ensayo y apertura son transacciones distintas; la apertura bloquea la cuenta y compara su versión:
 * wallet_payments/infrastructure/account-lock), el cambio de la cuenta (la bloquea y se niega si hay un QR abierto:
 * tables `write`, pending_sales `assertNotCharging`), confirmar, registrar la venta (exige la versión leída) y soltar el QR.
 *
 * Cotas: una cuenta, dos cajas, hasta tres cambios. Fuera del modelo: precios del catálogo (un cambio de precio sí puede rechazar el
 * registro: queda SETTLE_FAILED y se reintenta), vencimiento por inactividad y dinero que llega después de soltar.
 */
type Till = 'a' | 'b'

let version: 0 | 1 | 2 | 3 = 0
/** Versión que ensayó cada caja; -1: ninguna. */
let readA: -1 | 0 | 1 | 2 | 3 = -1
let readB: -1 | 0 | 1 | 2 | 3 = -1
let charging: 'none' | Till = 'none'
let chargedVersion: 0 | 1 | 2 | 3 = 0
let paid = false
let sales = 0
let refused = false

const readOf = (till: Till): -1 | 0 | 1 | 2 | 3 => till === 'a' ? readA : readB

export function rehearse (till: Till) {
  if (sales > 0 || charging === till) return
  if (till === 'a') readA = version
  else readB = version
}

/** Sin dinero recibido, el cobro de la otra caja se reemplaza en la misma transacción. */
export function open (till: Till) {
  const read = readOf(till)
  if (sales > 0 || read === -1 || charging === till || paid || read !== version) return
  charging = till
  chargedVersion = read
}

export function edit () {
  if (sales > 0 || charging !== 'none') return
  if (version === 0) version = 1
  else if (version === 1) version = 2
  else if (version === 2) version = 3
}

/** El cliente paga y una persona, o Nequi, lo confirma. */
export function confirm () {
  if (charging === 'none' || paid) return
  paid = true
}

/** @fair */
export function settle () {
  if (!paid || sales > 0) return
  if (chargedVersion !== version) { refused = true; return }
  sales += 1
  charging = 'none'
}

export function release () {
  if (charging === 'none' || paid) return
  charging = 'none'
}

/** @invariant */
export const paidSaleIsNeverRefused = () => !refused
/** @invariant */
export const accountIsSoldOnce = () => sales <= 1
/** @invariant */
export const theOpenChargeMatchesTheAccount = () => charging === 'none' || chargedVersion === version
