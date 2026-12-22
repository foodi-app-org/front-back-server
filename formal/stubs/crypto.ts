// Sustituto de node:crypto para los modelos: tla-ts no carga módulos nativos. Los modelos no dependen de hashes
// ni de identificadores aleatorios; si el código bajo verificación los necesita, el modelo falla en vez de inventarlos.
const unsupported = (name: string): never => { throw new TypeError(`node:crypto.${name} no está disponible en los modelos formales`) }
export const createHash = (): never => unsupported('createHash')
export const randomUUID = (): never => unsupported('randomUUID')
export const randomBytes = (): never => unsupported('randomBytes')
