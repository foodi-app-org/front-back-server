import { Router } from 'express'

import authRoutes from '../../../../modules/auth/interfaces/res/routes/auth.routes'
import rewardsSyncRoutes from '../../../../modules/rewards/interfaces/rest/sync.routes'

const router = Router()

router.use('/auth', authRoutes)
router.use('/rewards/sync', rewardsSyncRoutes)

export default router
