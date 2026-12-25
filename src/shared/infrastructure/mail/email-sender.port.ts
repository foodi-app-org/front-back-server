export interface EmailAttachment { filename: string, content: Buffer }

/**
 * The message certainly never left: the connection, the name lookup or the login failed before any of it was sent.
 * Any other failure has an unknown outcome and must not be retried automatically.
 */
export class EmailNotSentError extends Error {}

/** Outgoing email (single port for invitations, password resets…). */
export interface EmailSenderPort {
  send (input: { to: string, subject: string, html: string, attachments?: EmailAttachment[] }): Promise<void>
}
