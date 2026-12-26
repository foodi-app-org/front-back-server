import path from 'node:path'

import { parse } from 'dotenv'

import { buildLicensingPorts } from '../../modules/licensing/main/licensing.factory'

import { desktopEnvPath, loadDesktopEnv } from '../desktop-env'

// eslint-disable-next-line @typescript-eslint/no-require-imports -- script CommonJS de empaquetado
const { billingEnv, desktopEnv, ALLOWED } = require('../../../scripts/desktop-env.cjs') as {
  desktopEnv: (...sources: Array<Record<string, string | undefined>>) => { values: Record<string, string>, content: string, missing: string[], excluded: string[] }
  ALLOWED: string[]
  billingEnv: () => string
}
const SECRETS = {
  JWT_SECRET: 'SENTINEL-JWT', JWT_REFRESH_SECRET: 'SENTINEL-REFRESH', OTP_SECRET: 'SENTINEL-OTP', SESSION_KEY: 'SENTINEL-SESSION',
  PASS_DB: 'SENTINEL-PASS', USER_DB: 'SENTINEL-USER', HOST_DB: 'SENTINEL-HOST', NAME_DB: 'SENTINEL-NAME',
  ACCESS_SID_TWILIO: 'SENTINEL-TWSID', ACCESS_TOKEN_AUTH_TWILIO: 'SENTINEL-TWTOKEN', EMAIL_TRANSPORT_ACCESS: 'SENTINEL-MAIL',
  CLIENT_ID: 'SENTINEL-CID', CLIENT_SECRET: 'SENTINEL-CSECRET', REFRESH_TOKEN: 'SENTINEL-RT', REDIRECT_URL: 'SENTINEL-REDIRECT',
  VAPID_PRIVATE_KEY: 'SENTINEL-VAPID', ID_DECODE_KEY: 'SENTINEL-DECODE', REACT_APP_API_KEY_GOOGLE_MAPS: 'SENTINEL-MAPS',
  ALLOW_UNAUTHENTICATED_DEMO: 'true', PORT: '4000'
}
const DESKTOP = { DIALECT_DB: 'sqlite', PATH_EXTERNAL_OS: 'app_data', REGION: 'region-ficticia', DEFAULT_CATEGORY: 'General', VAPID_PUBLIC_KEY: 'publica' }

describe('configuración del backend de escritorio sin secretos', () => {
  it('solo viajan claves de la lista permitida: ningún secreto ni bandera insegura', () => {
    const { content, values, excluded, missing } = desktopEnv({ ...SECRETS, ...DESKTOP })

    expect(missing).toEqual([])
    expect(Object.keys(values).sort()).toEqual(Object.keys(DESKTOP).sort())
    for (const [key, value] of Object.entries(SECRETS)) {
      expect(content).not.toContain(`${key}=`)
      if (value.startsWith('SENTINEL')) expect(content).not.toContain(value)
    }
    expect(excluded).toEqual(expect.arrayContaining(Object.keys(SECRETS)))
    for (const key of Object.keys(SECRETS)) expect(ALLOWED).not.toContain(key)
  })

  it('el entorno del proceso (CI) prevalece sobre el .env local y las obligatorias faltantes se informan', () => {
    expect(desktopEnv({ ...DESKTOP }, { REGION: 'region-ci' }).values.REGION).toBe('region-ci')
    expect(desktopEnv({ DIALECT_DB: 'sqlite' }).missing).toEqual(['PATH_EXTERNAL_OS', 'REGION', 'DEFAULT_CATEGORY'])
  })

  it('una regla de caja definida con el prefijo anterior viaja con el neutro', () => {
    expect(desktopEnv({ ...DESKTOP, ANTERIOR_CASH_VALIDATE_STORES: 'true' }).values).toMatchObject({ POS_CASH_VALIDATE_STORES: 'true' })
  })

  it('valores con espacios o comillas quedan entre comillas', () => {
    expect(desktopEnv({ ...DESKTOP, BUSSINESS_TITLE: 'Mi "POS" local' }).content).toContain('BUSSINESS_TITLE="Mi \\"POS\\" local"')
  })

  it('las suscripciones salen activas contra producción, sin bloquear ventas ni depender del entorno', () => {
    const env = parse(desktopEnv({ ...DESKTOP, POS_BILLING_URL: 'https://pruebas.example.com' }).content + billingEnv())
    const ports = buildLicensingPorts(env)

    expect(env.POS_BILLING_URL).toBe('https://pos-billing-production.onrender.com/api/v1/billing')
    expect(ports?.config).toMatchObject({ issuer: 'https://pos-billing-production.onrender.com', mode: 'ENFORCE', allowRemoteJwks: false })
    expect(ports?.config.trustedJwks?.keys.map(key => key.kid)).toEqual(['production-1'])
    expect(billingEnv()).not.toMatch(/staging|localhost|"d":/)
  })

  it('fuera del binario no carga nada; empaquetado lee config/desktop.env en la raíz del paquete', () => {
    expect(loadDesktopEnv(false)).toBe(false)
    expect(desktopEnvPath('/snapshot/app/build/configs')).toBe(path.join('/snapshot/app/config/desktop.env'))
  })
})
