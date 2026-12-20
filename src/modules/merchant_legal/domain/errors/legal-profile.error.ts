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

/** Guardado basado en una versión del perfil fiscal que ya no rige (otra sesión lo cambió). */
export const TAX_PROFILE_CHANGED_MESSAGE = 'El perfil fiscal cambió en otra sesión. Recarga la página para ver la versión vigente y vuelve a aplicar tu cambio.'
