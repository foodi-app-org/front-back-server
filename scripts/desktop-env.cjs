#!/usr/bin/env node
/* eslint-disable no-console, @typescript-eslint/no-require-imports -- Node CommonJS build script */
/**
 * Configuración del backend de ESCRITORIO (binario pkg) sin secretos.
 *
 * El binario se distribuye a cada comercio: nada de lo que viaja dentro puede ser secreto. Antes se empaquetaba el
 * `.env` del desarrollador completo (JWT, base de datos, Twilio, correo, VAPID privada…). Este script escribe
 * `config/desktop.env` (empaquetado por `config/**` en pkg.assets) SOLO con claves de una lista permitida, tomadas
 * del `.env` local si existe y, encima, del entorno del proceso (CI). Lo secreto llega en tiempo de ejecución:
 * Electron deriva JWT/OTP por instalación. Una clave nueva no viaja hasta que se agregue aquí a propósito.
 *
 * Nunca imprime valores: solo nombres de claves.
 */
const fs = require('node:fs')
const path = require('node:path')

/** Claves NO secretas que el backend de escritorio lee en tiempo de ejecución. */
const ALLOWED = [
  'DIALECT_DB', 'PATH_EXTERNAL_OS', 'REGION', 'DEFAULT_CATEGORY', 'LANGUAGE',
  'JWT_EXPIRY', 'REFRESH_TOKEN_EXPIRY', 'TRIAL_DAYS', 'PRICE_MONTHLY', 'PRICE_YEAR', 'BUSSINESS_TITLE',
  'URL_ADMIN_SERVER', 'URL_ADMIN_SERVER_SOCKET', 'MAIN_URL_BASE', 'URL_BASE', 'LOCAL_SALES_STORE', 'WEB_CLIENT', 'WEB_ADMIN_STORE',
  'NEXT_PUBLIC_SESSION_NAME', 'VAPID_SUBJECT', 'VAPID_PUBLIC_KEY',
  'POS_CASH_ALLOW_SELF_APPROVAL', 'POS_CASH_VALIDATE_PERMISSIONS', 'POS_CASH_VALIDATE_STORES', 'POS_CASH_ENFORCE_BLIND_COUNT',
  'AUTH_BROKER_ENABLED', 'AUTH_BROKER_URL', 'AUTH_BROKER_SIGNING_PUBLIC_KEY'
]
/** Sin estas el backend de escritorio no arranca correctamente (SQLite, carpeta de datos, país y categoría por defecto). */
const REQUIRED = ['DIALECT_DB', 'PATH_EXTERNAL_OS', 'REGION', 'DEFAULT_CATEGORY']

/**
 * Suscripciones: servicio de PRODUCCIÓN y su llave pública. Fijas aquí a propósito y nunca leídas del `.env` ni del
 * entorno: con la configuración de pruebas exportada en la terminal, el instalador cobraría en el sandbox.
 * ENFORCE: sin plan elegido no se crea ni se vende nada; con la prueba o el plan vencidos manda el modo que firma billing. Al rotar la llave de firma, publicar antes un instalador con la nueva junto a la actual.
 */
const BILLING_BASE = 'https://pos-billing-production.onrender.com'
const BILLING = {
  POS_BILLING_URL: `${BILLING_BASE}/api/v1/billing`,
  POS_BILLING_ISSUER: BILLING_BASE,
  POS_BILLING_JWKS: JSON.stringify({ keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'w3XazI5wWSLtWUgoYGVW6UUg2kMhJ8OXFmXimnqzBBs', kid: 'production-1', alg: 'EdDSA', use: 'sig' }] }),
  POS_LICENSING_MODE: 'ENFORCE'
}
/** JSON entre comillas simples: dotenv no deshace \" dentro de comillas dobles. */
const billingEnv = () => Object.entries(BILLING).map(([key, value]) => `${key}='${value}'`).join('\n') + '\n'

/** Valor de una clave; las `POS_*` también se aceptan con el prefijo que tenían antes de ser neutro. */
const readKey = (source, key) => {
  if (source?.[key] !== undefined || !key.startsWith('POS_')) return source?.[key]
  const suffix = key.slice('POS'.length)
  const legacy = Object.keys(source ?? {}).find(name => name.endsWith(suffix) && /^[A-Z]+$/.test(name.slice(0, -suffix.length)))
  return legacy === undefined ? undefined : source[legacy]
}

const quote = (value) => /^[\w@%+=:,./-]*$/.test(value) ? value : JSON.stringify(value)

/** Pura: decide qué viaja. `sources` en orden de menor a mayor prioridad. */
function desktopEnv (...sources) {
  const merged = {}
  for (const source of sources) {
    for (const key of ALLOWED) {
      const value = readKey(source, key)
      if (typeof value === 'string' && value.trim() !== '') merged[key] = value.trim()
    }
  }
  const missing = REQUIRED.filter(key => merged[key] === undefined)
  const excluded = [...new Set(sources.flatMap(source => Object.keys(source ?? {})))].filter(key => !ALLOWED.includes(key)).sort()
  const content = '# Generado por scripts/desktop-env.cjs: configuración NO secreta del backend de escritorio. No editar.\n' +
    Object.keys(merged).sort().map(key => `${key}=${quote(merged[key])}`).join('\n') + '\n'
  return { values: merged, content, missing, excluded }
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..')
  const envFile = path.join(root, '.env')
  const local = fs.existsSync(envFile) ? require('dotenv').parse(fs.readFileSync(envFile)) : {}
  const { content, missing, values } = desktopEnv(local, process.env)
  if (missing.length) {
    console.error(`[desktop-env] faltan claves obligatorias para el backend de escritorio: ${missing.join(', ')}`)
    process.exit(1)
  }
  fs.mkdirSync(path.join(root, 'config'), { recursive: true })
  fs.writeFileSync(path.join(root, 'config', 'desktop.env'), content + billingEnv(), { mode: 0o644 })
  console.log(`[desktop-env] suscripciones: ${BILLING_BASE} (${BILLING.POS_LICENSING_MODE})`)
  console.log(`[desktop-env] config/desktop.env con ${Object.keys(values).length} claves no secretas: ${Object.keys(values).sort().join(', ')}`)
}

module.exports = { billingEnv, desktopEnv, ALLOWED, REQUIRED }
