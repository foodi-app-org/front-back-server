import { ScheduleStore } from '../../domain/entities/schedule_store.entity'
import { ScheduleStoreRepository } from '../../domain/repositories/schedule_store.repository'
import { CreateScheduleStoreDTO,CreateScheduleStoreUseCase } from './create-schedule-store.usecase'

describe('CreateScheduleStoreUseCase', () => {
  let mockRepository: jest.Mocked<ScheduleStoreRepository>
  let useCase: CreateScheduleStoreUseCase
  const baseDTO: CreateScheduleStoreDTO = {
    idStore: 'store-123',
    schDay: 1,
    schHoSta: '08:00',
    schHoEnd: '17:00',
    schState: 1
  }
  const existingSchedule = new ScheduleStore(
    'sch-001',
    'store-123',
    'id-123',
    1,
    '08:00',
    '12:00',
    1,
    new Date(),
    new Date()
  )

  beforeEach(() => {
    mockRepository = {
      findByDay: jest.fn(),
      update: jest.fn(),
      create: jest.fn()
    } as unknown as jest.Mocked<ScheduleStoreRepository>

    useCase = new CreateScheduleStoreUseCase(mockRepository)
  })

  it('should create a new schedule when no existing schedule is found', async () => {
    mockRepository.findByDay.mockResolvedValue(null)
    const createdSchedule = { ...existingSchedule, schId: 'sch-new' }

    mockRepository.create.mockResolvedValue(createdSchedule as ScheduleStore)

    const result = await useCase.execute(baseDTO)

    expect(mockRepository.findByDay).toHaveBeenCalledWith(1)
    expect(mockRepository.create).toHaveBeenCalled()
    expect(result.success).toBe(true)
    expect(result.message).toBe('Horario creado correctamente')
    expect(result.data).toEqual(createdSchedule)
  })

  it('should update an existing schedule when found', async () => {
    mockRepository.findByDay.mockResolvedValue(existingSchedule)
    const updatedSchedule = { ...existingSchedule, schHoSta: '09:00' }

    mockRepository.update.mockResolvedValue(updatedSchedule as ScheduleStore)

    const result = await useCase.execute({
      ...baseDTO,
      schHoSta: '09:00'
    })

    expect(mockRepository.findByDay).toHaveBeenCalledWith(1)
    expect(mockRepository.update).toHaveBeenCalledWith(existingSchedule.schId, expect.any(Object))
    expect(result.success).toBe(true)
    expect(result.message).toBe('Horario actualizado correctamente')
    expect(result.data).toEqual(updatedSchedule)
  })

  it('stamps the editing user on an existing (seeded) schedule', async () => {
    mockRepository.findByDay.mockResolvedValue(existingSchedule)
    mockRepository.update.mockResolvedValue(existingSchedule)

    await useCase.execute({ ...baseDTO, id: 'user-9' })

    expect(mockRepository.update).toHaveBeenCalledWith(existingSchedule.schId, expect.objectContaining({ id: 'user-9' }))
  })

  it('keeps the stored user when the caller is unknown', async () => {
    mockRepository.findByDay.mockResolvedValue(existingSchedule)
    mockRepository.update.mockResolvedValue(existingSchedule)

    await useCase.execute(baseDTO)

    expect(mockRepository.update.mock.calls[0][1]).not.toHaveProperty('id')
  })

  it('should return error message if update fails', async () => {
    mockRepository.findByDay.mockResolvedValue(existingSchedule)
    mockRepository.update.mockResolvedValue(null)

    const result = await useCase.execute({
      ...baseDTO,
      schHoSta: '09:00'
    })

    expect(result.success).toBe(false)
    expect(result.message).toBe('Error al actualizar el horario')
    expect(result.data).toBeUndefined()
  })

  it('should throw if repository throws an error', async () => {
    mockRepository.findByDay.mockRejectedValue(new Error('DB error'))

    await expect(useCase.execute(baseDTO)).rejects.toThrow('DB error')
  })

  it('rechaza un horario activo con apertura igual al cierre sin tocar el repositorio', async () => {
    const result = await useCase.execute({ ...baseDTO, schHoSta: '08:00', schHoEnd: '08:00' })

    expect(result.success).toBe(false)
    expect(mockRepository.findByDay).not.toHaveBeenCalled()
  })

  it('rechaza un nocturno que invade la apertura del día siguiente', async () => {
    const tuesday = new ScheduleStore('sch-002', 'store-123', 'id-123', 2, '02:00', '10:00', 1, new Date(), new Date())

    mockRepository.findByDay.mockImplementation(async (value: number) => (value === 2 ? tuesday : null))
    const result = await useCase.execute({ ...baseDTO, schHoSta: '22:00', schHoEnd: '03:00' })

    expect(result.success).toBe(false)
    expect(result.message).toMatch(/termina a las 03:00 del martes/)
    expect(mockRepository.create).not.toHaveBeenCalled()
    expect(mockRepository.update).not.toHaveBeenCalled()
  })

  it('guarda 24 horas y segundos sin alterar el texto', async () => {
    mockRepository.findByDay.mockResolvedValue(null)
    mockRepository.create.mockImplementation(async (schedule: ScheduleStore) => schedule)
    await useCase.execute({ ...baseDTO, schHoSta: '00:00', schHoEnd: '24:00' })
    await useCase.execute({ ...baseDTO, schHoSta: '13:45:30', schHoEnd: '18:15:45' })
    expect(mockRepository.create.mock.calls.map(([schedule]) => [schedule.schHoSta, schedule.schHoEnd])).toEqual([['00:00', '24:00'], ['13:45:30', '18:15:45']])
  })
})
