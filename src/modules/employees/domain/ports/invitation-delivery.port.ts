export interface InvitationMessage {
  employeeName: string
  storeName: string
  roleName: string
  url: string
  expiresAt: Date
}

export type { EmailSenderPort } from '../../../../shared/infrastructure/mail/email-sender.port'
