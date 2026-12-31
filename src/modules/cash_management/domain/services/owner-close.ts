/** Marca del motivo con el que el propietario tomó el cierre del turno de otra persona. Va siempre primero en `reason`. */
const OWNER_CLOSE_PREFIX = '[CIERRE POR EL PROPIETARIO] '
const SEPARATOR = ' | '

export const OWNER_CLOSE_REASON_MAX = 500

/** El separador de motivos no puede venir dentro del texto: el resto del motivo se leería como otra nota. */
export const ownerCloseNote = (reason: string): string => `${OWNER_CLOSE_PREFIX}${reason.replace(/\|/g, '/')}`

/** Nota guardada en el turno, o null si nadie lo tomó. */
export const ownerCloseNoteOf = (reason: string | null): string | null =>
  reason?.startsWith(OWNER_CLOSE_PREFIX) ? reason.split(SEPARATOR)[0] : null

export const joinReasons = (...reasons: Array<string | null | undefined>): string | null =>
  reasons.filter(Boolean).join(SEPARATOR) || null

/** Notas escritas al abrir: no pueden hacerse pasar por la marca del propietario. */
export const withoutOwnerCloseMark = (notes: string): string => {
  let clean = notes.trim()

  while (clean.startsWith(OWNER_CLOSE_PREFIX.trim())) clean = clean.slice(OWNER_CLOSE_PREFIX.trim().length).trim()

  return clean
}
