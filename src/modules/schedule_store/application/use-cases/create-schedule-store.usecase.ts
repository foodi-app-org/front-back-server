import { ScheduleStore } from '../../domain/entities/schedule_store.entity'
import { ScheduleStoreRepository } from '../../domain/repositories/schedule_store.repository'
import { findNeighborConflict, resolveRange } from '../../domain/schedule-time'

/**
 * Input DTO to create a new Schedule Store
 */
export interface CreateScheduleStoreDTO {
  schId?: string
  idStore: string
  id?: string
  schDay: number
  schHoSta: string
  schHoEnd: string
  schState: number
  createdAt?: Date
  updatedAt?: Date
}

/**
 * Output DTO after creating a schedule store
 */
export interface CreateScheduleStoreResponse {
  success: boolean
  message: string
  data?: ScheduleStore
}

/**
 * Use case to create a new ScheduleStore
 */
export class CreateScheduleStoreUseCase {
  constructor(
    private readonly scheduleRepository: ScheduleStoreRepository
  ) { }

  /**
   * Executes the creation of a ScheduleStore entity
   * @param schedule - Data to create a schedule store
   * @returns The created ScheduleStore entity
   * @throws Error if mandatory fields are missing or invalid
   */
  async execute(schedule: CreateScheduleStoreDTO): Promise<CreateScheduleStoreResponse> {
    // Un horario activo debe ser un rango real; schState 0 marca el día como cerrado y conserva las horas.
    if (Number(schedule.schState) === 1 && resolveRange(schedule.schHoSta, schedule.schHoEnd) === null) {
      return {
        success: false,
        message: 'La apertura y el cierre no pueden ser iguales. Para atender todo el día usa 00:00 a 24:00.',
        data: undefined
      }
    }

    const day = Number(schedule.schDay)
    const [existing, previous, next] = await Promise.all([
      this.scheduleRepository.findByDay(day),
      this.scheduleRepository.findByDay((day + 6) % 7),
      this.scheduleRepository.findByDay((day + 1) % 7)
    ])
    const conflict = findNeighborConflict(
      { schDay: day, schHoSta: schedule.schHoSta, schHoEnd: schedule.schHoEnd, schState: Number(schedule.schState) },
      previous === null ? null : { schDay: Number(previous.schDay), schHoSta: previous.schHoSta, schHoEnd: previous.schHoEnd, schState: Number(previous.schState) },
      next === null ? null : { schDay: Number(next.schDay), schHoSta: next.schHoSta, schHoEnd: next.schHoEnd, schState: Number(next.schState) }
    )

    if (conflict !== null) {
      return { success: false, message: conflict, data: undefined }
    }

    if (existing) {
      // 2️⃣ Si existe, actualizar
      const updated = await this.scheduleRepository.update(existing.schId, {
        schHoSta: schedule.schHoSta,
        schHoEnd: schedule.schHoEnd,
        schState: schedule.schState,
        // Who edited it: the seed leaves id null, so /setup can tell real schedules apart.
        ...(schedule.id ? { id: schedule.id } : {}),
        updatedAt: new Date()
      })

      if (!updated) {
        return {
          success: false,
          message: 'Error al actualizar el horario',
          data: undefined
        }
      }

      return {
        success: true,
        message: 'Horario actualizado correctamente',
        data: updated ?? undefined
      }
    }

    const scheduleData = new ScheduleStore(
      schedule.schId,
      schedule.idStore,
      schedule.id ?? '',
      schedule.schDay,
      schedule.schHoSta,
      schedule.schHoEnd,
      schedule.schState,
      schedule.createdAt ?? new Date(),
      schedule.updatedAt
    )
    // ✅ Persist in repository
    const created = await this.scheduleRepository.create(scheduleData)

    return {
      success: true,
      message: 'Horario creado correctamente',
      data: created ?? undefined
    }
  }
}
