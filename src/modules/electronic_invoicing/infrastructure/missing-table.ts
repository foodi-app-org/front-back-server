/** Comercio sin las tablas del módulo: su migración no ha corrido o falló. */
export const missingTable = (error: unknown): boolean => /no such table|(relation|schema) \S+ does not exist/i.test(error instanceof Error ? error.message : String(error))
