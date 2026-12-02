/**
 * N17: rechazo de negocio del perfil fiscal (validación, perfil o cambio programado inexistente).
 * Su mensaje es para el usuario; cualquier otro error es inesperado y no se expone.
 */
export class LegalProfileError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'LegalProfileError'
  }
}
