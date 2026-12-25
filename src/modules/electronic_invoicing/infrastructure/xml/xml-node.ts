/**
 * Árbol XML mínimo cuya única salida es la forma canónica (C14N 1.0 sin comentarios), de modo que lo que se firma
 * y lo que se transmite son los mismos bytes. Las pruebas la contrastan con `xmllint --c14n` como oráculo externo.
 */
export interface XmlNode {
  name: string
  attributes: Readonly<Record<string, string>>
  /** Declaraciones propias: prefijo ('' = por defecto) → URI. */
  namespaces: Readonly<Record<string, string>>
  children: ReadonlyArray<XmlNode | string>
}
type Child = XmlNode | string | null | undefined | false

const NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/
// Caracteres que XML 1.0 no admite (controles, sustitutos sueltos y U+FFFE/U+FFFF): se eliminan del texto de origen.
// eslint-disable-next-line no-control-regex -- justamente se buscan los caracteres de control prohibidos
const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

export const el = (name: string, content?: Child | readonly Child[], attributes: Record<string, string | null | undefined> = {}, namespaces: Record<string, string> = {}): XmlNode => {
  if (!NAME.test(name)) throw new Error('Nombre XML inválido')
  const list = Array.isArray(content) ? content as readonly Child[] : [content as Child]

  return {
    name, namespaces,
    attributes: Object.fromEntries(Object.entries(attributes).filter((entry): entry is [string, string] => entry[1] !== null && entry[1] !== undefined)),
    children: list.filter((child): child is XmlNode | string => child !== null && child !== undefined && child !== false && child !== '')
  }
}

const text = (value: string): string => value.replace(INVALID, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;')
const attribute = (value: string): string => value.replace(INVALID, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  .replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;')
const prefixOf = (name: string): string => name.includes(':') ? name.slice(0, name.indexOf(':')) : ''
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0

export interface CanonicalOptions {
  /** Espacios de nombres en alcance por los ancestros del nodo cuando se canonicaliza un fragmento. */
  scope?: Readonly<Record<string, string>>
  /** Exclusiva (WS-Security): solo declara los prefijos que el elemento usa. */
  exclusive?: boolean
}

export function canonicalize (node: XmlNode, { scope = {}, exclusive = false }: CanonicalOptions = {}): string {
  const write = (current: XmlNode, available: Readonly<Record<string, string>>, rendered: Readonly<Record<string, string>>): string => {
    const inScope = { ...available, ...current.namespaces }
    const names = Object.keys(current.attributes)
    const used = new Set([prefixOf(current.name), ...names.map(prefixOf).filter(Boolean)])

    for (const prefix of used) if (prefix && prefix !== 'xml' && !inScope[prefix]) throw new Error(`Prefijo XML sin declarar: ${prefix}`)
    const declared = Object.keys(inScope).filter(prefix => (!exclusive || used.has(prefix)) && (rendered[prefix] ?? '') !== inScope[prefix]).sort(compare)
    const attributes = names.sort((a, b) => compare(prefixOf(a) ? inScope[prefixOf(a)] ?? '' : '', prefixOf(b) ? inScope[prefixOf(b)] ?? '' : '') ||
      compare(a.slice(a.indexOf(':') + 1), b.slice(b.indexOf(':') + 1)))
    const next = { ...rendered, ...Object.fromEntries(declared.map(prefix => [prefix, inScope[prefix]])) }
    const head = declared.map(prefix => ` xmlns${prefix ? `:${prefix}` : ''}="${attribute(inScope[prefix])}"`).join('') +
      attributes.map(name => ` ${name}="${attribute(current.attributes[name])}"`).join('')

    return `<${current.name}${head}>${current.children.map(child => typeof child === 'string' ? text(child) : write(child, inScope, next)).join('')}</${current.name}>`
  }

  return write(node, scope, {})
}

export const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n'
