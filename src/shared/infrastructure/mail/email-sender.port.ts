/** Outgoing email (single port for invitations, password resets…). */
export interface EmailSenderPort {
  send (input: { to: string, subject: string, html: string }): Promise<void>
}
