/**
 * Mensajes de seguimiento: texto del comercio con variables permitidas. Puro, sin I/O.
 * Las variables se sustituyen en una sola pasada: un valor nunca se interpreta como plantilla.
 */
export const TEMPLATE_VARIABLES = [
  { key: 'nombre_cliente', label: 'Nombre del cliente', sample: 'Ana' },
  { key: 'codigo_pedido', label: 'Código del pedido', sample: 'T-12345678' },
  { key: 'nombre_comercio', label: 'Nombre del comercio', sample: 'Tu comercio' },
  { key: 'nombre_etapa', label: 'Etapa del pedido', sample: 'En proceso' }
] as const

export type TemplateVariable = typeof TEMPLATE_VARIABLES[number]['key']
export type TemplateValues = Record<TemplateVariable, string | null | undefined>

export const MAX_TEMPLATE_LENGTH = 700
const MAX_VALUE_LENGTH = 80
const KEYS = new Set<string>(TEMPLATE_VARIABLES.map(variable => variable.key))
const PLACEHOLDER = /\{([^{}]*)\}/g

export class TemplateError extends Error {
  constructor (readonly code: 'TEMPLATE_EMPTY' | 'TEMPLATE_TOO_LONG' | 'TEMPLATE_UNKNOWN_VARIABLE', message: string) {
    super(message)
    this.name = 'TemplateError'
  }
}

/**
 * Quita caracteres de control y los que cambian la dirección del texto o lo ocultan. Conserva
 * saltos de línea y U+200D/U+FE0F, que componen emojis.
 */
const clean = (value: string): string =>
  // eslint-disable-next-line no-control-regex
  value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B\u200E\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, '')
/** Valor de una variable: una línea, sin marcas de formato de WhatsApp (`*_~` y acento grave). */
const cleanValue = (value: string | null | undefined): string =>
  Array.from(clean(String(value ?? '')).replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim()).slice(0, MAX_VALUE_LENGTH).join('')

/** Devuelve la plantilla lista para guardar o lanza TemplateError. */
export function validateTemplate (raw: string): string {
  const template = clean(String(raw ?? '')).replace(/\n{3,}/g, '\n\n').trim()

  if (!template) throw new TemplateError('TEMPLATE_EMPTY', 'Escribe el mensaje que recibirá tu cliente.')
  if (template.length > MAX_TEMPLATE_LENGTH) {
    throw new TemplateError('TEMPLATE_TOO_LONG', `El mensaje admite hasta ${MAX_TEMPLATE_LENGTH} caracteres.`)
  }
  for (const [, key] of template.matchAll(PLACEHOLDER)) {
    if (!KEYS.has(key)) throw new TemplateError('TEMPLATE_UNKNOWN_VARIABLE', `{${key}} no es un dato disponible. Usa los botones para insertar datos del pedido.`)
  }

  return template
}

/** «EN PROCESO» → «En proceso»: las etapas se guardan en mayúsculas. */
export const stageLabel = (name: string): string => {
  const text = cleanValue(name).toLocaleLowerCase('es')

  return text.charAt(0).toLocaleUpperCase('es') + text.slice(1)
}

/** Sin nombre, la frase se cierra sola: «Hola, {nombre_cliente}.» → «Hola.». */
const withoutName = (template: string): string => template
  .replace(/^[ \t]*\{nombre_cliente\}[,:]?[ \t]*(\S?)/gm, (_match, first: string) => first.toLocaleUpperCase('es'))
  .replace(/,?[ \t]*\{nombre_cliente\}/g, '')

export function renderTemplate (template: string, values: TemplateValues): string {
  const name = cleanValue(values.nombre_cliente)
  const source = name ? template : withoutName(template)

  return source.replace(PLACEHOLDER, (match, key: string) => {
    if (!KEYS.has(key)) return match
    if (key === 'nombre_etapa') return stageLabel(String(values.nombre_etapa ?? ''))

    return key === 'nombre_cliente' ? name : cleanValue(values[key as TemplateVariable])
  }).trim()
}

/** Mensaje sugerido según el nombre de la etapa; una etapa desconocida usa el genérico. */
const SUGGESTIONS: ReadonlyArray<{ hint: RegExp, template: string }> = [
  { hint: /list[oa]|termin/, template: '¡Buenas noticias! Tu pedido #{codigo_pedido} está listo. Gracias por comprar en {nombre_comercio}.' },
  { hint: /proces|cocina|prepar|empac/, template: 'Hola, {nombre_cliente}. Estamos preparando tu pedido #{codigo_pedido}. ¡Gracias por elegirnos!' },
  { hint: /acept|confirm/, template: '¡Hola, {nombre_cliente}! Tu pedido #{codigo_pedido} ha sido confirmado. Pronto comenzaremos a prepararlo.' },
  { hint: /espera|recib|nuev|pendiente/, template: 'Hola, {nombre_cliente}. Hemos recibido tu pedido #{codigo_pedido} en {nombre_comercio}.' }
]
const GENERIC = 'Hola, {nombre_cliente}. Tu pedido #{codigo_pedido} ha cambiado de estado a {nombre_etapa}.'

export const defaultTemplate = (stageName: string): string => {
  const name = stageName.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

  return SUGGESTIONS.find(suggestion => suggestion.hint.test(name))?.template ?? GENERIC
}
