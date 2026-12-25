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
 * Quita caracteres de control y los invisibles (los que cambian la dirección del texto o lo ocultan).
 * Conserva saltos de línea y lo que compone emojis: U+200D, U+FE0E/U+FE0F y las etiquetas de una bandera.
 */
const clean = (value: string): string => value.replace(/\r\n?/g, '\n')
  .replace(/(\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F})|(?!\n|\u200D|\uFE0E|\uFE0F)[\p{Cc}\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu, '$1')
/** Valor de una variable: una línea, sin marcas de formato de WhatsApp (`*_~` y acento grave). */
const cleanValue = (value: string | null | undefined): string =>
  Array.from(clean(String(value ?? '')).replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim()).slice(0, MAX_VALUE_LENGTH).join('')
/** Una palabra larga seguida de un dominio en minúsculas o de dos letras, o un dominio conocido. «J.Pérez» y «Ma.Fernanda» no lo son. */
const DOMAIN = /([\p{L}\p{N}-]+)\.(\p{L}{2,24}|xn--[a-z0-9-]+)(?![\p{L}\p{N}])/gu
const KNOWN_DOMAIN = /^(com|net|org|info|biz|app|dev|xyz|site|online|shop|store|link|click|club|live|io|co|me|ly|gg|tv|xn--.+)$/i
const hasLink = (value: string): boolean => {
  const text = value.normalize('NFKC').replace(/。/g, '.')

  return /:\/\/|www\./i.test(text) || Array.from(text.matchAll(DOMAIN)).some(([, label, end]) =>
    KNOWN_DOMAIN.test(end) || (Array.from(label).length > 2 && (end.length === 2 || end === end.toLowerCase())))
}
/** El nombre lo escribe el propio cliente: sin caracteres invisibles, y ausente si lleva un enlace o no tiene letras ni números. */
const customerName = (value: string | null | undefined): string => {
  const name = String(value ?? '').replace(/\p{Default_Ignorable_Code_Point}/gu, '')

  return hasLink(name) || !/[\p{L}\p{N}]/u.test(name) ? '' : cleanValue(name)
}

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
  const name = customerName(values.nombre_cliente)
  const source = name ? template : withoutName(template)

  return source.replace(PLACEHOLDER, (match, key: string) => {
    if (!KEYS.has(key)) return match
    if (key === 'nombre_etapa') return stageLabel(String(values.nombre_etapa ?? ''))

    return key === 'nombre_cliente' ? name : cleanValue(values[key as TemplateVariable])
  }).trim()
}

/**
 * Mensaje sugerido según el nombre de la etapa. Se compara el nombre completo: «Pendiente por confirmar»
 * o «Lista de espera» no afirman que el pedido esté confirmado o listo. Ante la duda, el genérico.
 */
const SUGGESTIONS: ReadonlyArray<{ hint: RegExp, template: string }> = [
  { hint: /^(list|terminad)[oa]s?( para (entregar|entrega|recoger|recogida))?$/, template: '¡Buenas noticias! Tu pedido #{codigo_pedido} está listo. Gracias por comprar en {nombre_comercio}.' },
  { hint: /^(en )?(proceso|cocina|preparacion)$|^(procesando|preparando|empacando)$/, template: 'Hola, {nombre_cliente}. Estamos preparando tu pedido #{codigo_pedido}. ¡Gracias por elegirnos!' },
  { hint: /^(aceptad|confirmad)[oa]s?$/, template: '¡Hola, {nombre_cliente}! Tu pedido #{codigo_pedido} ha sido confirmado. Pronto comenzaremos a prepararlo.' },
  { hint: /^(en )?espera$|^(recibid[oa]|nuev[oa]|pendiente)s?$/, template: 'Hola, {nombre_cliente}. Hemos recibido tu pedido #{codigo_pedido} en {nombre_comercio}.' }
]
const GENERIC = 'Hola, {nombre_cliente}. Tu pedido #{codigo_pedido} ha cambiado de estado a {nombre_etapa}.'

export const defaultTemplate = (stageName: string): string => {
  const name = stageName.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()

  return SUGGESTIONS.find(suggestion => suggestion.hint.test(name))?.template ?? GENERIC
}
