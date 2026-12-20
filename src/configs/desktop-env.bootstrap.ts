/** Efecto de arranque: debe ser el primer import de server.ts (antes de cualquier módulo que lea process.env). */
import { loadDesktopEnv } from './desktop-env'

loadDesktopEnv()
