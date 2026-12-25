import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { NumberingFence } from '../../domain/ports'

/**
 * Marca de agua de consecutivos fuera de la base. Restaurar un respaldo devuelve `nextNumber` a un valor ya usado: si el
 * siguiente consecutivo no supera la marca, no se expide hasta que una persona concilie con la DIAN.
 */
export class FileNumberingFence implements NumberingFence {
  private readonly directory: string

  constructor (storeId: string, base = path.join(os.homedir(), String(process.env.PATH_EXTERNAL_OS), 'fiscal')) {
    this.directory = path.join(base, storeId.replace(/[^\w-]/g, '_'))
  }

  private file (key: string): string {
    if (!/^[\w-]{1,64}$/.test(key)) throw new Error('Numeración inválida')

    return path.join(this.directory, `${key}.seq`)
  }

  last (key: string): bigint | null {
    try {
      const value = fs.readFileSync(this.file(key), 'utf8').trim()

      // Ilegible equivale a ausente: no se expide y al conciliar se vuelve a escribir.
      return /^\d+$/.test(value) ? BigInt(value) : null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  advance (key: string, number: bigint): void {
    const current = this.last(key)

    if (current !== null && current >= number) return
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const file = this.file(key)
    const draft = `${file}.${process.pid}.tmp`
    const handle = fs.openSync(draft, 'w', 0o600)

    try { fs.writeSync(handle, number.toString()); fs.fsyncSync(handle) } finally { fs.closeSync(handle) }
    fs.renameSync(draft, file)
  }
}
