/**
 * Available role domain error codes.
 */
export type RoleErrorCode =
  | 'BAD_USER_INPUT'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'ROLE_NOT_FOUND'
  | 'ROLE_NAME_ALREADY_EXISTS'
  | 'ROLE_PROTECTED'
  | 'ROLE_INACTIVE'
  | 'CASH_SHIFT_ACTIVE'
  | 'ROLE_INVALID_PRIORITY'
  | 'ROLE_INVALID_PERMISSIONS'
  | 'ROLE_ALREADY_ASSIGNED'
  | 'ROLE_INVALID_TENANT'
  | 'ROLE_CREATION_FAILED'
  | 'ROLE_UPDATE_FAILED'
  | 'ROLE_DELETE_FAILED'

/**
 * Represents a business error within the roles domain.
 */
export class RoleError extends Error {
  public readonly code: RoleErrorCode

  public readonly details?: Record<string, unknown>

  constructor(
    code: RoleErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message)

    this.name = 'RoleError'
    this.code = code
    this.details = details

    Object.setPrototypeOf(this, new.target.prototype)

    Error.captureStackTrace?.(this, RoleError)
  }
}
