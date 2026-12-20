/* eslint-disable no-console */
import * as enum_ from '../constants/core-enum'

/**
 * Formats a message to a string.
 * @param msg - The message to format.
 * @returns The formatted message.
 */
const formatMessage = (msg: unknown): string =>
  typeof msg === 'object' ? JSON.stringify(msg, null, 2) : String(msg)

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
): Promise<{ status: string; message: string; success: boolean, data: { data: unknown } }> => {
  return {
    status,
    success,
    message,
    data: {
      data
    }
  }
}
