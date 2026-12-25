/**
 * Numeración de documentos fiscales: dos trabajadores, fallo de la transacción, caída y restauración de un respaldo.
 *
 * Código real ejecutado: `assertRangeUsable` y `startingNumber` (electronic_invoicing/domain/numbering.ts).
 * Transcrito: `FiscalEngine.expedite` y `FiscalRepository.takeNumber/moveIntent`. `read` = lee rango y marca externa;
 * `commit` = UNA transacción (intención por comparación e intercambio, consecutivo, documento); `fence` = avanza la marca tras el commit;
 * `crash` = muere antes de avanzar la marca; `restore` = la base vuelve a un respaldo sin documentos (la marca queda fuera);
 * `read` también repara la marca (`checkFence`); `recreate` = cerrar el rango y crear otro con los mismos números tras restaurar;
 * `reconcile` = una persona adelanta el consecutivo hasta el que conoce la DIAN.
 *
 * Cotas: dos trabajadores, tres ventas, rango 1..4, una restauración. La DIAN recuerda todo número emitido.
 * Fuera del modelo: vigencia de la resolución (siempre vigente), varios rangos y transmisión.
 */
import { assertRangeUsable, startingNumber } from '../../../src/modules/electronic_invoicing/domain/numbering'
import type { FiscalRange } from '../../../src/modules/electronic_invoicing/domain/ports'

type Worker = 'w1' | 'w2'
type Num = 0 | 1 | 2 | 3 | 4 | 5
const LAST = 4

let next = 1
let fence = 0
/** Ventas ya expedidas en la base actual y mayor número emitido en la historia (lo que la DIAN puede conocer). */
let issued = 0
let highest = 0
let read1: Num = 0
let read2: Num = 0
let commit1: Num = 0
let commit2: Num = 0
let restored = false
/** Un trabajador murió entre el commit y la marca, y después se restauró: la marca no sabe de ese número. */
let unfenced = false
let reused = false

const usable = (): boolean => {
  const range = { id: 'r', active: true, validFrom: '2026-01-01', validTo: '2026-12-31', fromNumber: 1n, toNumber: BigInt(LAST), nextNumber: BigInt(next) } as FiscalRange
  try { assertRangeUsable(range, '2026-06-01', BigInt(fence)); return true } catch { return false }
}

export function read (worker: Worker) {
  if ((worker === 'w1' ? read1 + commit1 : read2 + commit2) !== 0 || issued >= 3 || !usable()) return
  if (next - 1 > fence) fence = next - 1
  if (worker === 'w1') read1 = next as Num
  else read2 = next as Num
}

export function commit (worker: Worker) {
  const number = worker === 'w1' ? read1 : read2
  if (number === 0) return
  if (worker === 'w1') read1 = 0
  else read2 = 0
  if (issued >= 3 || next !== number || number > LAST) return // comparación e intercambio perdida: se revierte todo
  next = number + 1
  issued += 1
  if (number <= highest) reused = true
  else highest = number
  if (worker === 'w1') commit1 = number
  else commit2 = number
}

/** Transacción fallida: ni número ni documento. */
export function rollback (worker: Worker) {
  if (worker === 'w1') read1 = 0
  else read2 = 0
}

export function advanceFence (worker: Worker) {
  const number = worker === 'w1' ? commit1 : commit2
  if (number === 0) return
  if (number > fence) fence = number
  if (worker === 'w1') commit1 = 0
  else commit2 = 0
}

export function crash () {
  if (commit1 !== 0 || commit2 !== 0) unfenced = true
  read1 = 0
  read2 = 0
  commit1 = 0
  commit2 = 0
}

/** Restaurar exige la aplicación detenida. */
export function restore () {
  if (restored || read1 + read2 + commit1 + commit2 !== 0) return
  restored = true
  next = 1
  issued = 0
}

export function reconcile () {
  if (!restored || next > highest) return
  next = highest + 1
}

/** La base restaurada ya no conoce el rango: se registra de nuevo desde 1 y solo la marca recuerda lo emitido. */
export function recreate () {
  if (!restored || read1 + read2 + commit1 + commit2 !== 0) return
  const start = Number(startingNumber(1n, BigInt(fence), []))
  if (start <= LAST) next = start
}

/** Ningún número se emite dos veces, salvo la ventana declarada: caída antes de avanzar la marca y restauración posterior. */
export const numberNeverReused = () => !reused || unfenced
/** Sin restauración no hay ni repetidos ni huecos: los números emitidos son exactamente 1..issued. */
export const consecutiveWithoutGaps = () => restored || (!reused && highest === issued && next === issued + 1)
