import { Router } from 'express'

import { AuthController } from '../controllers/auth.controller'

const router = Router()
const authController = new AuthController()

router.post('/', (req, res) => authController.login(req, res))
router.post('/password', (req, res) => authController.loginWithPassword(req, res))
router.post('/register', (req, res) => authController.register(req, res))
router.post('/refresh', (req, res) => authController.refresh(req, res))
router.post('/logout', (req, res) => authController.logout(req, res))

export default router
