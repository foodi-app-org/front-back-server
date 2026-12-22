/**
 * Modelo TLA-ts de la transacción de una venta o reserva: dos cajas y dos comercios sobre 2 unidades por comercio.
 * Parte la operación en bloquear → leer → escribir → confirmar, con caída en cualquier punto y reintento con la misma clave.
 * `LOCKED = false` reproduce la condición de carrera (sobreventa): sirve para comprobar que el modelo la detecta.
 *
 * Traza al código: bloqueo `InventoryLedger.lock` / `lockProducts`; lectura `decrementStock`; clave `pCodeRef` / `requestKey`.
 * Fuera del modelo: el motor SQL. Que SQLite serialice escritores y Postgres bloquee la fila es un supuesto.
 */
const LOCKED = true

type Register = 'a' | 'b'
type Store = 'x' | 'y'
type Step = 'idle' | 'locked' | 'read' | 'written'

let stockX = 2
let stockY = 2
let soldX = 0
let soldY = 0
/** Dueño del bloqueo de cada comercio. */
let lockX: Register | '' = ''
let lockY: Register | '' = ''
/** Cada caja: comercio, paso, existencia leída y cantidad; `done` = su clave ya quedó registrada. */
let aStore: Store = 'x'
let aStep: Step = 'idle'
let aSeen = 0
let aQty = 0
let aDone = false
let bStore: Store = 'x'
let bStep: Step = 'idle'
let bSeen = 0
let bQty = 0
let bDone = false

const stepOf = (who: Register): Step => who === 'a' ? aStep : bStep
const storeOf = (who: Register): Store => who === 'a' ? aStore : bStore
const setStep = (who: Register, step: Step): void => { if (who === 'a') aStep = step; else bStep = step }
const unlock = (who: Register): void => { if (lockX === who) lockX = ''; if (lockY === who) lockY = '' }

export const begin = (who: Register, store: Store, qty: 1 | 2) => {
  if (stepOf(who) !== 'idle') return
  // El reintento de una clave registrada devuelve el resultado anterior: conserva su cantidad y no escribe.
  if (who === 'a' ? aDone : bDone) return
  if (LOCKED && (store === 'x' ? lockX : lockY) !== '') return
  if (LOCKED) { if (store === 'x') lockX = who; else lockY = who }
  if (who === 'a') { aStore = store; aQty = qty } else { bStore = store; bQty = qty }
  setStep(who, 'locked')
}
export const readStock = (who: Register) => {
  if (stepOf(who) !== 'locked') return
  const seen = storeOf(who) === 'x' ? stockX : stockY
  if (who === 'a') aSeen = seen; else bSeen = seen
  setStep(who, 'read')
}
export const write = (who: Register) => {
  if (stepOf(who) !== 'read') return
  if ((who === 'a' ? aSeen : bSeen) < (who === 'a' ? aQty : bQty)) { unlock(who); setStep(who, 'idle'); return }
  setStep(who, 'written')
}
/** Existencias, venta y clave se confirman juntas. */
export const commit = (who: Register) => {
  if (stepOf(who) !== 'written') return
  const [seen, qty] = who === 'a' ? [aSeen, aQty] : [bSeen, bQty]
  if (storeOf(who) === 'x') { stockX = seen - qty; soldX += qty } else { stockY = seen - qty; soldY += qty }
  if (who === 'a') aDone = true; else bDone = true
  unlock(who)
  setStep(who, 'idle')
}
/** Se cae el proceso o la conexión: la base revierte y suelta el bloqueo; el cliente puede reintentar. */
export const crash = (who: Register) => {
  if (stepOf(who) === 'idle') return
  unlock(who)
  setStep(who, 'idle')
}

export const neverNegative = () => stockX >= 0 && stockY >= 0
/** Lo vendido y lo que queda suman siempre lo inicial: sin sobreventa ni venta duplicada. */
export const conserved = () => stockX + soldX === 2 && stockY + soldY === 2
/** Lo que ocurre en un comercio no cambia al otro. */
export const isolated = () => soldX === (aDone && aStore === 'x' ? aQty : 0) + (bDone && bStore === 'x' ? bQty : 0) &&
  soldY === (aDone && aStore === 'y' ? aQty : 0) + (bDone && bStore === 'y' ? bQty : 0)
