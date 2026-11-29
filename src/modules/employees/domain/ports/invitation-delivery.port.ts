export interface InvitationMessage {
  employeeName: string
  storeName: string
  roleName: string
  url: string
  expiresAt: Date
}

export interface EmailSenderPort {
  send (input: { to: string, subject: string, html: string }): Promise<void>
}
