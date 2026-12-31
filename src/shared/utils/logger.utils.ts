/* eslint-disable no-console */
import { types } from 'node:util'

import * as enum_ from '../constants/core-enum'

type Loose = Record<string, unknown>

const MAX_DEPTH = 6
const NESTED = ['original', 'parent', 'originalError', 'cause', 'errors'] as const
const isError = (value: unknown): value is Error => types.isNativeError(value) || value instanceof Error
const isRecord = (value: unknown): value is Loose => typeof value === 'object' && value !== null
/** Business values a database error carries: literals inlined in its SQL, bound parameters and the rejected value. */
const valuesOf = (error: Loose): string[] => {
  const found = new Set<string>()
  const collect = (value: unknown, depth = 0): void => {
    if (['string', 'number', 'bigint'].includes(typeof value)) found.add(String(value))
    else if (isRecord(value) && depth < 3 && !(value instanceof Date)) for (const item of Object.values(value)) collect(item, depth + 1)
  }

  for (const [, literal] of typeof error.sql === 'string' ? error.sql.matchAll(/'((?:[^']|'')*)'/g) : []) found.add(literal.replaceAll('\'\'', '\''))
  for (const source of [error, ...NESTED.flatMap(key => error[key]).filter(isRecord)]) for (const key of ['parameters', 'bind', 'value']) collect(source[key])

  // Very short values would mangle the text without protecting anyone.
  return [...found].filter(value => value.length > 2).sort((a, b) => b.length - a.length)
}
/** The driver quotes the rejected value in a few messages (`"x" is not a valid integer`, `invalid input syntax …: "x"`). */
const redactText = (text: string, values: readonly string[]): string =>
  values.reduce((clean, value) => clean.replaceAll(value, '…'), text)
    .replace(/"(?:[^"\\]|\\.)*"(?= is not a valid)/g, '…')
    .replace(/(invalid input [^:\n]*: )"[^\n]*"/g, '$1…')
const redactError = (error: Error, values: readonly string[], seen: Set<unknown>, depth: number): Error => {
  const source = error as unknown as Loose
  const all = [...new Set([...values, ...valuesOf(source)])]
  const message = redactText(String(error.message), all)
  const clean = new Error(message)
  const code = source.code ?? (isRecord(source.extensions) ? source.extensions.code : undefined)

  // Own and non-enumerable, as in any error: the console prints the stack once and then `code` and what is nested.
  Object.defineProperty(clean, 'name', { value: String(error.name), configurable: true, writable: true })
  // Only the header repeats the message; the frames are code and stay intact.
  const stack = String(error.stack ?? '')
  const frames = stack.search(/\n\s+at /)

  clean.stack = `${error.name}: ${message}${frames < 0 ? '' : stack.slice(frames)}`
  if (typeof code === 'string' || typeof code === 'number') Object.assign(clean, { code })
  for (const key of NESTED) {
    const nested = source[key]

    if (nested === undefined || nested === null || seen.has(nested)) continue
    const value = Array.isArray(nested) ? nested.map(item => redactNested(item, all, seen, depth + 1)) : redactNested(nested, all, seen, depth + 1)

    if (!Array.isArray(value) || value.length) Object.assign(clean, { [key]: value })
  }

  return clean
}
/** Something nested in an error: another error, or an item of a validation (`message` and `code`, never its value or record). */
const redactNested = (value: unknown, values: readonly string[], seen: Set<unknown>, depth: number): unknown => {
  if (!isRecord(value) || seen.has(value) || depth > MAX_DEPTH) return '[…]'
  seen.add(value)
  if (isError(value)) return redactError(value, values, seen, depth)
  const { name, code, message } = value

  return Object.fromEntries(Object.entries({ name, code, message: message === undefined ? undefined : redactText(String(message), values) }).filter(([, item]) => item !== undefined))
}

/**
 * The backend output is kept in a file that the customer hands to support. Errors leave only `name`, `code`, `message`
 * and `stack`, also when nested: a Sequelize error carries the SQL, its parameters and the row (names, documents, addresses).
 */
export const redactForLog = (value: unknown, seen: Set<unknown> = new Set(), depth = 0): unknown => {
  if (!isRecord(value)) return value
  if (seen.has(value) || depth > MAX_DEPTH) return '[…]'
  if (isError(value)) { seen.add(value)

 return redactError(value, [], seen, depth) }
  // A model instance is a row of the business.
  if ('dataValues' in value) return `[${value.constructor?.name ?? 'Model'}]`
  const plain = Array.isArray(value) || [Object.prototype, null].includes(Object.getPrototypeOf(value))

  if (!plain) return value
  seen.add(value)
  const result = Array.isArray(value)
    ? value.map(item => redactForLog(item, seen, depth + 1))
    : Object.fromEntries(Object.entries(value).filter(([key]) => !('sql' in value && ['sql', 'parameters', 'bind', 'value', 'instance'].includes(key))).map(([key, item]) => [key, redactForLog(item, seen, depth + 1)]))

  seen.delete(value)

  return result
}

let guarded = false

/** Single exit of the log: whatever any module prints with `console` goes through `redactForLog`. Installed once, at startup. */
export const guardConsole = (): void => {
  if (guarded) return
  guarded = true
  for (const method of ['error', 'warn', 'log', 'info', 'debug', 'trace'] as const) {
    const write = console[method].bind(console)

    console[method] = (...args: unknown[]) => { write(...args.map(arg => redactForLog(arg))) }
  }
}

/**
 * Formats a message to a string.
 * @param msg - The message to format.
 * @returns The formatted message.
 */
const formatMessage = (msg: unknown): string =>
  typeof msg === 'object'
    ? JSON.stringify(redactForLog(msg), (_key, value) => isError(value) ? { ...value, name: value.name, message: value.message, stack: value.stack } : value, 2)
    : String(msg)

/**
 * Gets the current timestamp in CO time (UTC-5).
 * @returns The formatted timestamp.
 */
export const getCOTimestamp = (now: Date = new Date()): string => {
  // getTime() ya es UTC: se resta el desfase fijo de Colombia (sin horario de verano). Antes se sumaba también
  // getTimezoneOffset(), y en un equipo configurado en Bogotá el registro mostraba la hora UTC con la etiqueta -05:00.
  const COffset = 5 * 60 * 60 * 1000

  return new Date(now.getTime() - COffset).toISOString().replace('Z', '-05:00')
}

/**
 * Logs a message with a given type.
 * @param logType - The log type (e.g., SUCCESS, INFO).
 * @param logColor - The log color from enum_.
 * @param msg - The message to log.
 */
export const logMessage = (logType: string, logColor: string, msg: unknown): void => {
  const timestamp = getCOTimestamp()

  console.log(logColor, `${timestamp} ${logType}: ${formatMessage(msg)}`)
}

export const LogSuccess = (msg: unknown): void =>
  logMessage('SUCCESS', enum_.GREEN_LOG, msg)

export const LogInfo = (msg: unknown): void =>
  logMessage('INFO', enum_.CYAN_LOG, msg)

export const LogWarning = (msg: unknown): void =>
  logMessage('WARNING', enum_.YELLOW_LOG, msg)

export const LogDanger = (msg: unknown): void =>
  logMessage('DANGER', enum_.RED_LOG, msg)

/**
 * Builds a response object.
 * @param status - The response status.
 * @param code - The response code.
 * @param message - The response message.
 * @param data - The response data.
 * @returns The response object.
 */
export const responseService = async (
  status: string,
  success: boolean,
  message: string,
  data: {
    [key: string]: unknown
  }
): Promise<{ status: string; message: string; success: boolean, data: { data: unknown } }> => ({
    status,
    success,
    message,
    data: {
      data
    }
  })
