import { Router } from 'express'

import authRoutes from '../../../../modules/auth/interfaces/res/routes/auth.routes'
import devicePairingRoutes from '../../../../modules/device_pairing/interfaces/http/device-pairing.routes'
import mediaSourcesRoutes from '../../../../modules/media_sources/interfaces/http/media-sources.routes'
import rewardsSyncRoutes from '../../../../modules/rewards/interfaces/rest/sync.routes'

const router = Router()

// Before /auth: device pairing has its own limits and no session.
router.use('/auth/devices', devicePairingRoutes)
router.use('/auth', authRoutes)
router.use('/media-sources', mediaSourcesRoutes)
router.use('/rewards/sync', rewardsSyncRoutes)

export default router
