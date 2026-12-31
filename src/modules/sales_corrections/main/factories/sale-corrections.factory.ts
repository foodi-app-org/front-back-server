import type { Actor } from '@modules/cash_management/application/use-cases/cash-operations'
import { policyOf } from '@modules/cash_management/domain/services/cash-state'
import { CASH_ACCESS_CONFIG } from '@modules/cash_management/infrastructure/validators/cash-access'
import { revealRefundCashBalance } from '@modules/sales_refunds/domain/refund-cash-eligibility'

import { ManageSaleCorrectionsUseCase } from '../../application/use-cases/manage-sale-corrections.usecase'
import type { OwnerVerifier } from '../../domain/correction-work'
import { SequelizeCorrectionsRepository } from '../../infrastructure/repositories/sequelize-corrections.repository'
import { verifyOwner as defaultVerifier } from '../../infrastructure/services/owner-verifier'

export function SaleCorrectionsFactory (actor: Actor, verifyOwner: OwnerVerifier = defaultVerifier): ManageSaleCorrectionsUseCase {
  return new ManageSaleCorrectionsUseCase(new SequelizeCorrectionsRepository(actor.storeId), actor, verifyOwner, {
    revealBalance: session => revealRefundCashBalance(session.openedBy === actor.id, policyOf(session).blindCountRequired, CASH_ACCESS_CONFIG.enforceBlindCount)
  })
}
