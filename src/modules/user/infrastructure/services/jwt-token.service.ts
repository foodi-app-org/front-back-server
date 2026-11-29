/**
 * Single JWT implementation for the whole backend (hardened in the auth
 * module: pinned algorithm, typed access/refresh tokens, separate refresh
 * secret, mandatory secret in production). Kept as a re-export for the
 * modules that import it from here.
 */
export { JwtTokenService } from '../../../auth/infrastructure/services/jwt-token.service'
