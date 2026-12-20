import path from 'node:path'
import dotenv from 'dotenv'

/**
 * Backend de escritorio (binario pkg): carga la configuración NO secreta generada al empaquetar
 * (`config/desktop.env`, ver scripts/desktop-env.cjs). El `.env` del desarrollador ya no viaja en el binario.
 * Las variables del proceso (las que entrega Electron, incluidos los secretos por instalación) siempre ganan:
 * dotenv no sobrescribe lo ya definido. Fuera del binario no hace nada.
 */
export const desktopEnvPath = (dirname: string = __dirname): string => path.join(dirname, '..', '..', 'config', 'desktop.env')

export const loadDesktopEnv = (packaged: boolean = Boolean((process as unknown as { pkg?: unknown }).pkg)): boolean => {
  if (!packaged) return false

  return !dotenv.config({ path: desktopEnvPath() }).error
}
