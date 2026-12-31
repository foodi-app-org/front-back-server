/**
 * @file login-user.use-case.ts
 * @description UseCase responsible for authenticating a user.
 */

import { User } from '../../../user'
import { UserRepository } from '../../../user/domain/repositories/user.repository'
import { Encrypter } from '../../domain/interfaces/encrypter.interface'
import { TokenGenerator } from '../../domain/interfaces/token-generator.interface'
import type { UserSecurityRepository } from '../../domain/repositories/user-security.repository'

/**
 * LoginUserUseCase handles the user authentication logic.
 */
export class LoginUserUseCase {
  constructor(
    private readonly userRepository: UserRepository,
    private readonly tokenService: TokenGenerator,
    private readonly encrypter: Encrypter,
    /** When provided, only passwords chosen by the user are accepted. */
    private readonly security?: UserSecurityRepository
  ) { }

  /**
   * Executes the user login flow.
   * @param email - User email.
   * @param password - Raw password.
   * @returns A token if login succeeds or throws an error.
   * @throws Error if credentials are invalid or user doesn't exist.
   */
  async execute(email: string, password: string): Promise<{ token: string, user: Partial<User> }> {
    try {

      if (!email || !password) {
        throw new Error('Email and password are required.')
      }

      const user = await this.userRepository.findByEmail(email)

      if (!user) {
        throw new Error('Invalid credentials.')
      }
      const isPasswordValid = await this.encrypter.compare(password, user.password)

      if (!isPasswordValid) {
        throw new Error('Invalid credentials.')
      }
      // Legacy Google accounts store a hash of their Google id as password:
      // it was never chosen by the user and must not open a session.
      const state = this.security ? await this.security.get(String(user.id)) : null

      if (state && !state.passwordSetAt) {
        throw new Error('Invalid credentials.')
      }
      const token = this.tokenService.generate({
        sub: user.id,
        email: user.email,
        name: user.name,
        av: state?.authVersion ?? 0
      })
      // Exclude password from user object
      // Repositories may return a Sequelize instance: spreading it copies the
      // instance internals instead of the columns (the id was lost).
      const plain = typeof (user as unknown as { get?: unknown }).get === 'function'
        ? (user as unknown as { get: (options: { plain: true }) => User }).get({ plain: true })
        : user
      const { password: _, ...userWithoutPassword } = plain

      return {
        token,
        user: userWithoutPassword
      }
    }
    catch (e) {
      const message = e instanceof Error ? e.message : 'Unexpected error'

      throw new Error(`[UserModule] ${message}`)
    }
  }
}
