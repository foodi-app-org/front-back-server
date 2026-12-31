import type { Request, Response } from 'express'

import { AccountSecurityError } from '../../../application/use-cases/account-security.use-case'
import { AuthServices } from '../../../infrastructure/services'
import { requireAccountSession, sendLinkError } from './auth.controller'

const answer = async (req: Request, res: Response, work: (userId: string, body: Record<string, unknown>) => Promise<unknown>): Promise<void> => {
  try {
    const userId = await requireAccountSession(req)

    res.status(200).json({ success: true, data: await work(userId, (req.body ?? {}) as Record<string, unknown>) })
  } catch (error) {
    if (error instanceof AccountSecurityError) {
      res.status(error.status).json({ success: false, code: error.code, error: error.message })

      return
    }
    sendLinkError(res, error)
  }
}

/** Seguridad de la propia cuenta: siempre la de la sesión, nunca otra. */
export class AccountSecurityController {
  /** GET /api/auth/account/security */
  view = async (req: Request, res: Response): Promise<void> => {
    await answer(req, res, async userId => await AuthServices.accountSecurity.view(userId))
  }

  /** POST /api/auth/account/password-token { proof | password } → token de un solo uso para /password/reset. */
  issuePasswordToken = async (req: Request, res: Response): Promise<void> => {
    await answer(req, res, async (userId, { proof, password }) => await AuthServices.accountSecurity.issuePasswordToken(userId, { proof, password }, req.ip ?? null))
  }
}
