import { GraphQLError } from 'graphql'

export type EmployeeErrorCode =
  | 'BAD_USER_INPUT'
  | 'FORBIDDEN'
  | 'EMPLOYEE_NOT_FOUND'
  | 'EMPLOYEE_ALREADY_ACTIVE'
  | 'CASH_SHIFT_ACTIVE'
  | 'ROLE_NOT_ASSIGNABLE'
  | 'INVITATION_INVALID'
  | 'INVITATION_EXPIRED'
  | 'INVITATION_ALREADY_USED'
  | 'EMAIL_NOT_VERIFIED'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_EXISTS_WRONG_PASSWORD'
  | 'SENDER_NOT_AVAILABLE'
  | 'EMPLOYEE_NOT_ACTIVE'
  | 'ACCESS_CODE_INVALID'
  | 'ACCESS_CODE_EXPIRED'
  | 'ACCESS_CODE_USED'
  | 'ACCESS_CODE_REVOKED'
  | 'ACCESS_CODE_IN_USE'
  | 'IDENTITY_NOT_VERIFIED'
  | 'IDENTITY_MISMATCH'
  | 'CHALLENGE_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'DEVICE_NOT_PAIRED'

export class EmployeeError extends GraphQLError {
  constructor (code: EmployeeErrorCode, message: string) {
    super(message, { extensions: { code } })
    this.name = 'EmployeeError'
  }
}
