import { spawn } from 'node:child_process'

import { childEnv } from '@shared/utils/child-env'

import { PrintError } from '../domain/types'

/**
 * Runs a fixed executable with an argument array (never a shell). Data goes through stdin.
 * When `input` is given (a print), a timeout or broken stdin is reported as uncertain delivery.
 * OS error text is never returned to HTTP callers.
 */
export async function run(command: string, args: string[], input?: Buffer, timeout = 12000, emptyOnError?: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...childEnv(), LC_ALL: 'C', LANG: 'C' } })
    const out: Buffer[] = []
    let size = 0, settled = false, stderr = ''
    const printing = input !== undefined
    const finish = (error?: Error, value?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error); else resolve(value ?? '')
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(new PrintError(504, 'DRIVER_TIMEOUT', printing ? 'Driver timed out; delivery is uncertain' : 'Driver timed out', printing))
    }, timeout)

    child.stdout.on('data', (b: Buffer) => {
      size += b.length
      if (size > 1024 * 1024) { child.kill(); finish(new PrintError(502, 'DRIVER_OUTPUT_LIMIT', 'Driver output too large', printing)) } else out.push(b)
    })
    child.stderr.on('data', (b: Buffer) => { if (stderr.length < 4096) stderr = (stderr + b.toString('utf8')).slice(0, 4096) })
    child.on('error', () => finish(new PrintError(503, 'DRIVER_UNAVAILABLE', 'Print driver unavailable (spooler tools not installed?)')))
    child.on('close', code => {
      if (code === 0) return finish(undefined, Buffer.concat(out).toString('utf8'))
      if (code === 1 && emptyOnError?.test(stderr.trim())) return finish(undefined, '')
      // Non-zero exit: the spooler rejected the request (lp/PowerShell did not create the job).
      finish(new PrintError(502, 'DRIVER_FAILED', 'Print driver failed; check the operating system queue', printing && /partial/i.test(stderr)))
    })
    child.stdin.on('error', () => {
      child.kill()
      finish(new PrintError(502, 'DRIVER_INPUT_FAILED', 'Print driver did not accept input; delivery is uncertain', printing))
    })
    child.stdin.end(input)
  })
}
