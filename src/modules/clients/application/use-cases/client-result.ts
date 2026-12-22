/** Códigos estables de resultado: el frontend decide mensaje y acción según el código. */
export type ClientErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'DUPLICATE_DOCUMENT'
  | 'HAS_HISTORY'
  | 'HAS_OPEN_ORDERS'
  | 'DEFAULT_CLIENT'
  | 'CREATE_KEY_REUSED'
  | 'INVALID_STATUS'
  | 'UNEXPECTED'

export type ClientResult<T = undefined> =
  | { success: true, message: string, data: T }
  | { success: false, code: ClientErrorCode, message: string, errors?: string[] }

/** Dos clientes no pueden compartir documento (ni identificador): se decide por el tipo de error, no por su texto. */
export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Error && error.name === 'SequelizeUniqueConstraintError'

export const ok = <T>(message: string, data: T): ClientResult<T> => ({ success: true, message, data })

export const fail = (code: ClientErrorCode, message: string, errors?: string[]): ClientResult<never> => ({
  success: false,
  code,
  message,
  ...(errors ? { errors } : {})
})
