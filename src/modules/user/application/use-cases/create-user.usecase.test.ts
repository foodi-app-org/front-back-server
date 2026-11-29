/**
 * @file create-user.use-case.spec.ts
 * @description Unit test for CreateUserUseCase logic.
 */

import { User } from '../../domain/entities/user.entity'
import { Encrypter } from '../../domain/interfaces/encrypter.interface'
import { TokenGenerator } from '../../domain/interfaces/token-generator.interface'
import { UserRepository } from '../../domain/repositories/user.repository'
import { CreateUserUseCase } from './create-user.usecase'

describe('CreateUserUseCase', () => {
  const mockUserRepo: jest.Mocked<UserRepository> = {
    findByEmail: jest.fn(),
    create: jest.fn(),
    findById: jest.fn(),
    update: jest.fn()
    // si tienes más métodos declarados en la interfaz los agregas como mocks vacíos
  }

  const mockEncrypter: jest.Mocked<Encrypter> = {
    hash: jest.fn(),
    compare: jest.fn()
  }

  const mockTokenService: jest.Mocked<TokenGenerator> = {
    generate: jest.fn(),
    verify: jest.fn(),
    generateRefreshToken: jest.fn()
  }

  const useCase = new CreateUserUseCase(mockUserRepo, mockTokenService, mockEncrypter)

  const name = 'Test User'
  const email = 'test@example.com'
  const password = '123456'
  const hashedPassword = 'hashedPassword123'

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('never issues a session for an existing email (account takeover)', async () => {
    mockUserRepo.findByEmail.mockResolvedValueOnce({ id: 'victim', email } as User)

    await expect(useCase.execute(name, email, password)).rejects.toThrow('No fue posible crear la cuenta')

    expect(mockUserRepo.create).not.toHaveBeenCalled()
    expect(mockTokenService.generate).not.toHaveBeenCalled()
  })

  it('should throw if hashing fails', async () => {
    mockUserRepo.findByEmail.mockResolvedValueOnce(null)
    mockEncrypter.hash.mockRejectedValueOnce(new Error('Hash error'))

    await expect(useCase.execute(name, email, password)).rejects.toThrow('Hash error')

    expect(mockEncrypter.hash).toHaveBeenCalledWith(password)
  })

  it('should throw if token generation fails', async () => {
    mockUserRepo.findByEmail.mockResolvedValueOnce(null)
    mockEncrypter.hash.mockResolvedValueOnce(hashedPassword)
    mockTokenService.generate.mockImplementationOnce(() => {
      throw new Error('Token error')
    })

    await expect(useCase.execute(name, email, password)).rejects.toThrow('Token error')
  })
})
