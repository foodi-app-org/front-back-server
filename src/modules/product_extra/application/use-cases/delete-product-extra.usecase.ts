import { StateProductExtra } from '../../domain/entities/product-optional-extra.entity'
import { ExtraInOpenAccountsError, IProductExtraRepo } from '../../domain/repositories/product-optional-extra.repository'


interface DeleteProductExtraInput {
    id: string
    state: StateProductExtra
    /** La persona aceptó que las cuentas que lo llevan no se podrán cobrar. */
    confirmOpenAccounts?: boolean
    /** Permiso `inventory.approve`, el mismo que exige desactivar un producto comprometido. */
    canApprove?: boolean
}

interface DeleteProductUseCaseResponse<T = any> {
    success: boolean
    message: string
    data?: T | null
    errors?: { message: string; path?: string | string[]; type?: string }[]
}


/**
 * Use case for creating or updating optional product extras
 */
export class DeleteProductExtraUseCase {
    constructor(
        private readonly repo: IProductExtraRepo
    ) { }

    async execute(input: DeleteProductExtraInput): Promise<DeleteProductUseCaseResponse | null> {
        try {
            // Solo 1 elimina y 0 restaura: un estado ausente o ajeno no puede reactivar un complemento eliminado.
            if (input.state !== StateProductExtra.ACTIVE && input.state !== StateProductExtra.INACTIVE) {
                return { success: false, message: 'Indica si quieres eliminar o restaurar el complemento.', data: null }
            }

            const existing = await this.repo.findById(String(input.id))
            if (!existing) {
                return {
                    success: false, 
                    message: 'No existe el producto', 
                    data: null
                }
            }

            const active = StateProductExtra.ACTIVE

            const updated = input.state === active
                ? await this.repo.deactivateIfEmpty(String(existing.exPid), input.canApprove === true && input.confirmOpenAccounts === true)
                : await this.repo.update(String(existing.exPid), { updatedAt: new Date(), exState: active })

            // Eliminarlo dejaría su valor en la cuenta de inventario sin unidades que lo respalden.
            if (!updated && input.state === active) {
                return {
                    success: false,
                    message: `«${existing.extraName}» tiene existencias en inventario. Véndelas o registra la merma (con su inventario activado) antes de eliminarlo.`,
                    data: null
                }
            }

            if (!updated) {
                return {
                    success: false,
                    message: 'No se pudo actualizar el estado del producto',
                    data: null
                }
            }

            const message = input.state === active ? 'Producto Eliminado' : 'Producto Activado'

            return {
                success: true,
                message,
                data: updated
            }
        } catch (err) {
            if (err instanceof ExtraInOpenAccountsError) {
                const message = input.canApprove
                    ? `Está en ${err.message}. Si lo eliminas, no se podrán cobrar hasta restaurarlo o anular la línea.`
                    : `Está en ${err.message}. Cóbralos o quítalo de la cuenta antes de eliminarlo, o pide a un responsable que lo autorice.`
                return { success: false, message, data: null, errors: [{ type: input.canApprove ? 'EXTRA_CONFIRM_OPEN_ACCOUNTS' : 'EXTRA_IN_OPEN_ACCOUNTS', message, path: ['id'] }] }
            }
            return {
                success: false,
                message: err instanceof Error ? err.message : 'Unexpected error',
                data: null
            }
        }
    }
}
