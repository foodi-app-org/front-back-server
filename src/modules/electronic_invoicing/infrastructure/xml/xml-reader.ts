/**
 * Lector XML estricto para respuestas de la DIAN y documentos de proveedores (entrada no confiable). Rechaza DOCTYPE y
 * entidades propias (XXE, expansión), y limita tamaño, profundidad y número de nodos. Los nombres se comparan sin prefijo.
 */
export interface XmlElement { name: string, attributes: Record<string, string>, children: XmlElement[], text: string }
export class XmlReadError extends Error {}

const MAX_BYTES = 10 * 1024 * 1024
const MAX_DEPTH = 64
const MAX_NODES = 200_000
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }
const decode = (value: string): string => value.replace(/&([^;&]{1,10});|&/g, (_all, entity: string | undefined) => {
  if (entity && Object.prototype.hasOwnProperty.call(ENTITIES, entity)) return ENTITIES[entity]
  const code = /^#(?:x([0-9a-fA-F]{1,6})|(\d{1,7}))$/.exec(entity ?? '')
  const point = code ? parseInt(code[1] ?? code[2], code[1] ? 16 : 10) : NaN

  if (!(point > 0 && point <= 0x10FFFF)) throw new XmlReadError('Entidad XML no admitida')

  return String.fromCodePoint(point)
})
const local = (name: string): string => name.slice(name.indexOf(':') + 1)

export function readXml (source: string): XmlElement {
  if (Buffer.byteLength(source) > MAX_BYTES) throw new XmlReadError('XML demasiado grande')
  const root: XmlElement = { name: '', attributes: {}, children: [], text: '' }
  const stack: XmlElement[] = [root]
  const names: string[] = []
  let at = source.charCodeAt(0) === 0xFEFF ? 1 : 0
  let nodes = 0
  const until = (token: string, from: number): number => {
    const end = source.indexOf(token, from)

    if (end < 0) throw new XmlReadError('XML incompleto')

    return end
  }

  while (at < source.length) {
    const current = stack[stack.length - 1]

    if (source[at] !== '<') {
      const end = source.indexOf('<', at)
      const chunk = source.slice(at, end < 0 ? source.length : end)

      if (stack.length > 1) current.text += decode(chunk)
      else if (chunk.trim()) throw new XmlReadError('Texto fuera del documento')
      at += chunk.length
    } else if (source.startsWith('<!--', at)) at = until('-->', at + 4) + 3
    else if (source.startsWith('<![CDATA[', at)) {
      const end = until(']]>', at)

      if (stack.length === 1) throw new XmlReadError('Texto fuera del documento')
      current.text += source.slice(at + 9, end)
      at = end + 3
    } else if (source.startsWith('<?', at)) at = until('?>', at) + 2
    else if (source.startsWith('<!', at)) throw new XmlReadError('DOCTYPE no admitido')
    else if (source.startsWith('</', at)) {
      const end = until('>', at)

      if (stack.length === 1 || names.pop() !== source.slice(at + 2, end).trim()) throw new XmlReadError('Etiqueta de cierre inesperada')
      stack.pop()
      at = end + 1
    } else {
      const tag = /<([^\s/>=<]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y

      tag.lastIndex = at
      const match = tag.exec(source)

      if (!match) throw new XmlReadError('Etiqueta XML inválida')
      if (++nodes > MAX_NODES || stack.length > MAX_DEPTH) throw new XmlReadError('XML demasiado complejo')
      if (stack.length === 1 && root.children.length) throw new XmlReadError('Más de un elemento raíz')
      const attributes: Record<string, string> = Object.create(null)

      for (const pair of match[2].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attributes[pair[1].startsWith('xmlns') ? pair[1] : local(pair[1])] = decode(pair[2] ?? pair[3])
      const node: XmlElement = { name: local(match[1]), attributes, children: [], text: '' }

      current.children.push(node)
      if (!match[3]) { stack.push(node); names.push(match[1]) }
      at = tag.lastIndex
    }
  }
  if (stack.length !== 1 || !root.children.length) throw new XmlReadError('XML incompleto')

  return root.children[0]
}

/** Primer descendiente por ruta de hijos directos ("Header/Security"). */
export const child = (node: XmlElement | null | undefined, path: string): XmlElement | null => {
  let current: XmlElement | null = node ?? null

  for (const name of path.split('/')) current = current?.children.find(item => item.name === name) ?? null

  return current
}
export const childrenOf = (node: XmlElement | null | undefined, name: string): XmlElement[] => node?.children.filter(item => item.name === name) ?? []
export const textOf = (node: XmlElement | null | undefined, path: string): string | null => child(node, path)?.text.trim() || null
/** Primer descendiente con ese nombre, a cualquier profundidad. */
export const find = (node: XmlElement, name: string): XmlElement | null => {
  if (node.name === name) return node
  for (const item of node.children) {
    const found = find(item, name)

    if (found) return found
  }

  return null
}
