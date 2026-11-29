/** @jest-environment node */
import { generateKeyPairSync, type KeyObject } from 'node:crypto'

import jwt from 'jsonwebtoken'

import { GoogleJwksVerifier } from '../infrastructure/services/google-jwks-verifier.service'

const google = generateKeyPairSync('rsa', { modulusLength: 2048 })
const attacker = generateKeyPairSync('rsa', { modulusLength: 2048 })

const AUD = 'venty-client.apps.googleusercontent.com'
const keys: Record<string, KeyObject> = { 'kid-1': google.publicKey }
const verifier = new GoogleJwksVerifier(async kid => keys[kid] ?? null, () => [AUD])

const sign = (claims: Record<string, unknown>, options: { key?: KeyObject, kid?: string, expiresIn?: number } = {}) =>
  jwt.sign(
    { iss: 'https://accounts.google.com', aud: AUD, sub: '1098765', email: 'Ana@Example.com', email_verified: true, name: 'Ana', ...claims },
    options.key ?? google.privateKey,
    { algorithm: 'RS256', keyid: options.kid ?? 'kid-1', expiresIn: options.expiresIn ?? 600 }
  )

const code = async (token: string) => verifier.verify(token).then(() => 'OK', (error: { code?: string }) => error.code)

describe('GoogleJwksVerifier', () => {
  it('acepta un ID token válido y normaliza el correo', async () => {
    await expect(verifier.verify(sign({}))).resolves.toMatchObject({
      subject: '1098765', email: 'ana@example.com', emailVerified: true, name: 'Ana'
    })
  })

  it('rechaza audiencia, emisor, vencimiento y email no verificado', async () => {
    expect(await code(sign({ aud: 'otro-cliente' }))).toBe('GOOGLE_TOKEN_INVALID')
    expect(await code(sign({ iss: 'https://evil.example' }))).toBe('GOOGLE_TOKEN_INVALID')
    expect(await code(sign({}, { expiresIn: -120 }))).toBe('GOOGLE_TOKEN_INVALID')
    expect(await code(sign({ email_verified: false }))).toBe('GOOGLE_EMAIL_NOT_VERIFIED')
    expect(await code(sign({ sub: '' }))).toBe('GOOGLE_TOKEN_INVALID')
  })

  it('rechaza firmas falsas: otra clave, kid desconocido, HS256 y alg none', async () => {
    expect(await code(sign({}, { key: attacker.privateKey }))).toBe('GOOGLE_TOKEN_INVALID')
    expect(await code(sign({}, { kid: 'kid-x' }))).toBe('GOOGLE_TOKEN_INVALID')

    const hs = jwt.sign({ iss: 'https://accounts.google.com', aud: AUD, sub: '1', email: 'a@b.co', email_verified: true },
      'secret', { algorithm: 'HS256', keyid: 'kid-1' })
    expect(await code(hs)).toBe('GOOGLE_TOKEN_INVALID')

    const header = Buffer.from(JSON.stringify({ alg: 'none', kid: 'kid-1' })).toString('base64url')
    const body = Buffer.from(JSON.stringify({ iss: 'accounts.google.com', aud: AUD, sub: '1', email: 'a@b.co', email_verified: true, exp: 9999999999 })).toString('base64url')
    expect(await code(`${header}.${body}.`)).toBe('GOOGLE_TOKEN_INVALID')
  })

  it('sin client id configurado, Google queda deshabilitado', async () => {
    const off = new GoogleJwksVerifier(async () => google.publicKey, () => [])
    await expect(off.verify(sign({}))).rejects.toMatchObject({ code: 'GOOGLE_NOT_CONFIGURED' })
  })
})
