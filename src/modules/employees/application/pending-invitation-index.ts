import { SequelizePendingInvitationModel } from '../infrastructure/db/sequelize/models/sequelize-pending-invitation.model'

/**
 * Maintains the public "pending invitations by email" index.
 * Index only: failures are logged and never undo the tenant command, and
 * every read re-validates the invitation against the tenant.
 */
export const indexPendingInvitation = async (
  input: { email?: string | null, idStore: string, eId: string, expiresAt: Date }
): Promise<void> => {
  const email = (input.email ?? '').trim().toLowerCase()

  if (!email) return

  try {
    const index = SequelizePendingInvitationModel.schema('public')
    const existing = await index.findOne({ where: { idStore: input.idStore, eId: input.eId } })

    if (existing) {
      await existing.update({ email, expiresAt: input.expiresAt })
    } else {
      await index.create({ email, idStore: input.idStore, eId: input.eId, expiresAt: input.expiresAt })
    }
  } catch (error) {
    console.error('[EmployeeInvitation] pending_invitations index not updated:', error instanceof Error ? error.message : error)
  }
}

export const unindexPendingInvitation = async (idStore: string, eId: string): Promise<void> => {
  try {
    await SequelizePendingInvitationModel.schema('public').destroy({ where: { idStore, eId } })
  } catch (error) {
    console.error('[EmployeeInvitation] pending_invitations index not cleaned:', error instanceof Error ? error.message : error)
  }
}
