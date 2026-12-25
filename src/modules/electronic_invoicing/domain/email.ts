/** Ancho de la columna y del campo; se comprueba antes de la expresión, que es cuadrática en textos largos. */
const MAX_LENGTH = 200
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/

/** El correo sin espacios alrededor, o null si no se le puede enviar. Único criterio para guardar y para entregar. */
export function emailOf (value: string | null | undefined): string | null {
  const email = value?.trim() ?? ''

  return email.length <= MAX_LENGTH && EMAIL.test(email) ? email : null
}

/** j***@dominio.co: para quien no puede ver los datos del cliente. */
export const maskEmail = (value: string): string => {
  const at = value.lastIndexOf('@')

  return at < 1 ? '***' : `${value.slice(0, 1)}***${value.slice(at)}`
}
