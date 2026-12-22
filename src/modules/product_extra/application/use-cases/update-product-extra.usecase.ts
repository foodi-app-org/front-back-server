import { IProductExtraRepo } from '../../domain/repositories/product-optional-extra.repository'


interface DeleteProductExtraInput {
    exPid: string
    extraName?: string,
    extraPrice?: number
    manageStock?: boolean
    stock?: number
    /** Valores que vio quien edita; ausentes = cliente anterior, gana el último. */
    expected?: { extraName?: string | null, extraPrice?: number | null }
}

interface DeleteProductUseCaseResponse<T = any> {
    success: boolean
    message: string
    data?: T | null
    errors?: { message: string; path?: string[]; type?: string }[]
}


/**
 * Use case for creating or updating optional product extras
 */
export class UpdateProductOptionalUseCase {
    constructor(
        private readonly repo: IProductExtraRepo
    ) { }

    /** Con `transaction` lee y escribe dentro de ella: quien llama ya bloqueó el complemento. */
    async execute(input: DeleteProductExtraInput, transaction?: unknown): Promise<DeleteProductUseCaseResponse | null> {
        try {

            const existing = await this.repo.findById(String(input.exPid), transaction)
            if (!existing) {
                return {
                    success: false,
                    message: 'No existe el producto',
                    data: null
                }
            }

            // Base catalog fields always updated.
            const patch: Record<string, unknown> = {
                updatedAt: new Date(),
                ...(input.extraName !== undefined ? { extraName: String(input.extraName) } : {}),
                ...(input.extraPrice !== undefined ? { extraPrice: input.extraPrice } : {})
            }

            // Otra persona lo cambió desde la lectura: no se pisa. Si ya quedó como se pide (doble envío), sigue.
            const nameChanged = input.expected?.extraName != null && input.extraName !== undefined &&
                String(existing.extraName) !== input.expected.extraName && String(existing.extraName) !== String(input.extraName)
            const priceChanged = input.expected?.extraPrice != null && input.extraPrice !== undefined &&
                Number(existing.extraPrice) !== Number(input.expected.extraPrice) && Number(existing.extraPrice) !== Number(input.extraPrice)
            if (nameChanged || priceChanged) {
                const now = [
                    nameChanged ? `el nombre ahora es «${existing.extraName}»` : '',
                    priceChanged ? `el precio ahora es $ ${Number(existing.extraPrice).toLocaleString('es-CO')}` : ''
                ].filter(Boolean).join(' y ')
                return {
                    success: false,
                    message: `Otra persona cambió este complemento mientras lo editabas: ${now}. No se guardó nada. Revisa y guarda de nuevo.`,
                    data: null,
                    errors: [{ type: 'EXTRA_CHANGED', message: 'El complemento cambió' }]
                }
            }

            // manageStock is a catalog flag; persist it when provided so an
            // operator can enable/disable inventory control for the complement.
            const manageStockProvided = input.manageStock !== undefined
            if (manageStockProvided) {
                patch.manageStock = Boolean(input.manageStock)
            }

            // Stock is NOT written here directly. When the complement manages
            // stock and a target `stock` is provided, the caller (resolver)
            // applies the change via the inventory service so the stock column
            // and the kardex (stock_history) stay consistent with exactly one
            // movement. We only compute and surface the previous/target values.
            const previousStock = Number(existing.stock ?? 0)
            const willManageStock = manageStockProvided
                ? Boolean(input.manageStock)
                : Boolean(existing.manageStock)
            const targetStock = input.stock !== undefined ? Number(input.stock) : undefined

            // Editing can only RAISE the stock (an inventory entry recorded in the
            // kardex). Lowering it here would bypass sales/adjustments, the stock
            // history and accounting, so it is rejected instead of silently ignored.
            // Also when stock control is being turned on: the stored stock column
            // is the base, so only an entry (target >= current) is accepted.
            if (
                willManageStock &&
                targetStock !== undefined &&
                Number.isFinite(targetStock) &&
                targetStock < previousStock
            ) {
                return {
                    success: false,
                    message: `No puedes bajar el stock de ${previousStock} a ${targetStock} desde la edición. Para disminuirlo registra una venta o un ajuste de inventario.`,
                    data: null
                }
            }

            const updated = await this.repo.update(String(existing.exPid), patch, transaction)

            if (!updated) {
                return {
                    success: false,
                    message: 'No se pudo actualizar el producto',
                    data: null
                }
            }


            return {
                success: true,
                message: 'Producto actualizado correctamente',
                data: updated,
                // Inventory hint for the caller to apply the stock movement.
                stockChange: {
                    exPid: String(existing.exPid),
                    manageStock: willManageStock,
                    // Lets the caller sync table-tab reservations when stock control is switched.
                    managementChanged: willManageStock !== Boolean(existing.manageStock),
                    previousStock,
                    targetStock
                }
            } as DeleteProductUseCaseResponse & { stockChange: unknown }
        } catch (err) {
            return {
                success: false,
                message: err instanceof Error ? err.message : 'Unexpected error',
                data: null
            }
        }
    }
}
