import { findDuplicateOption, StateProductSubOptionalExtra } from '../../domain/entities/product-sub-optional-extra.entity'
import { IProductSubOptionalExtraRepo } from '../../domain/repositories/product-optional-extra.repository'


interface DeleteProductOptionalInput {
    code: string
    state?: StateProductSubOptionalExtra
    isCustomSubOpExPid?: boolean
}

export interface UseCaseResponse<T = unknown> {
    success: boolean
    message: string
    data?: T | null
    errors?: { message: string; path?: string }[]
}


/**
 * Use case for creating or updating optional product extras
 */
export class DeleteExtFoodSubsOptionalUseCase {
    constructor(
        private readonly repo: IProductSubOptionalExtraRepo
    ) { }

    async execute(input: DeleteProductOptionalInput): Promise<UseCaseResponse> {
        try {
            // Un estado ausente no puede restaurar algo eliminado.
            if (input.state !== StateProductSubOptionalExtra.ACTIVE && input.state !== StateProductSubOptionalExtra.INACTIVE) {
                return { success: false, message: 'Indica si quieres eliminar o restaurar la opción.', data: null }
            }
            const code = String(input.code)

            // Igual que en la edición: exCode primero, luego clave primaria (el flag no es fiable).
            const existing = await this.repo.findByExCode(code) ?? await this.repo.finByopSubExPid(code)

            if (!existing) {
                return { success: false, message: 'No se encontró la opción.', data: null }
            }

            const active = StateProductSubOptionalExtra.ACTIVE
            const nextState = input.state === active
                ? StateProductSubOptionalExtra.INACTIVE
                : active

            // Restaurar no puede dejar dos opciones iguales activas en el mismo grupo.
            if (nextState === active) {
                const siblings = await this.repo.getAllByExtraCode(String(existing.exCodeOptionExtra ?? '')) ?? []
                if (findDuplicateOption(siblings, String(existing.OptionalSubProName ?? ''), String(existing.opSubExPid))) {
                    return { success: false, message: `«${existing.OptionalSubProName}» ya está activa en este grupo; no se puede restaurar otra igual.`, data: null }
                }
            }

            const updated = await this.repo.updateByOpSubExPid(String(existing.opSubExPid), {
                updatedAt: new Date(),
                state: nextState
            })
            if (!updated) {
                return { success: false, message: 'No fue posible eliminar la opción.', data: null }
            }

            const message = input.state === active ? 'Opción eliminada.' : 'Opción activada.'

            return { success: true, message, data: updated }
        } catch (err) {
            return { success: false, message: err instanceof Error ? err.message : 'Unexpected error' }
        }
    }
}
