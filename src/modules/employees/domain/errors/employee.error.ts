import { GraphQLError } from 'graphql'

export type EmployeeErrorCode =
  | 'BAD_USER_INPUT'
  | 'FORBIDDEN'
  | 'EMPLOYEE_NOT_FOUND'
  | 'EMPLOYEE_ALREADY_ACTIVE'
  | 'ROLE_NOT_ASSIGNABLE'
  | 'INVITATION_INVALID'
  | 'INVITATION_EXPIRED'
  | 'INVITATION_ALREADY_USED'
  | 'ACCOUNT_EXISTS_WRONG_PASSWORD'
  | 'SENDER_NOT_AVAILABLE'

export class EmployeeError extends GraphQLError {
  constructor (code: EmployeeErrorCode, message: string) {
    super(message, { extensions: { code } })
    this.name = 'EmployeeError'
  }
}
