export const DUPLICATE_BARCODE_MESSAGE =
  'Ya existe un producto con este código de barras en tu tienda. Usa otro código o edita el producto existente.'

/**
 * Raised when the per-store unique barcode index rejects a write, typically
 * because two requests passed the "check then insert" validation at once.
 */
export class DuplicateBarcodeError extends Error {
  constructor () {
    super(DUPLICATE_BARCODE_MESSAGE)
    this.name = 'DuplicateBarcodeError'
  }
}
