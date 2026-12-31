import { readFileSync } from 'node:fs'

import { PrinterPort } from '@modules/pos_print_core/domain/ports/printer.port'
import { parseConfig, type Role } from '@modules/pos_print_manager/infrastructure/config-store'
import { FONT_A_DOTS, PosPrinter } from '@modules/pos_print_manager/main/client'
import { loadConfig } from '@modules/pos_print_manager/main/config'
import { activePrintManager } from '@modules/pos_print_manager/main/runtime'

import { type PrintFailure,printFailureOf } from '../../domain/print-failure'
import { MAX_RECEIPT_COPIES } from '../../domain/receipt-settings'
import { type ReceiptLayout,ReceiptPrinter } from './helpers/receipt-printer'

export interface PrintOptions extends ReceiptLayout {
  /** Identical copies, each one cut (1–5). */
  copies?: number
  /** Explicit printer; when absent the print manager's first entry (configured default) is used. Never redirected. */
  printer?: string
  /** Document type: uses the printer assigned to this role in the printer settings, if any. */
  role?: 'receipt' | 'kitchen'
  /** Told why, when `print` is about to answer false. */
  onFailure?: (failure: PrintFailure) => void
}

/**
 * Printer assigned to a role. In process: the live config store. Otherwise (manager in another process) the
 * published config.json, read-only; an unreadable config throws so the document is never redirected.
 */
function assignedPrinter(role: Role): string | undefined {
  const store = activePrintManager()?.store

  if (store) return store.get().roles[role]
  let text: string

  try { text = readFileSync(loadConfig().configFile, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }

  return parseConfig(JSON.parse(text)).roles[role]
}

const KNOWN_WIDTH = ['configured', 'env', 'documented', 'estimated']
const SAFE_COLUMNS = 32

/** A verified printer width takes precedence. Unknown destinations use at most 32 columns. */
export async function columnsFor(target: string, requested: number | undefined): Promise<number> {
  const device = (await activePrintManager()?.manager.resolve(target).catch(() => undefined))?.device
  const columns = device && Math.floor(device.profile.widthDots / FONT_A_DOTS)
  const source = device?.provenance?.widthDots

  if (columns && source && KNOWN_WIDTH.includes(source)) return columns

  return Math.min(requested ?? SAFE_COLUMNS, columns ?? SAFE_COLUMNS, SAFE_COLUMNS)
}

export class EscposNetworkPrinterAdapter implements PrinterPort {
  async print(sale: any, options: PrintOptions = {}): Promise<boolean> {
    try {
      // In-process client: no fixed port 8000 and no global fetch (absent in the node16 packaged build).
      const printer = new PosPrinter()
      const printerList: string[] = await printer.getPrinters()
      // The print manager orders the list deterministically (configured default first) and never lists the virtual printer implicitly.
      const assigned = options.role ? assignedPrinter(options.role) : undefined
      const target = options.printer ?? assigned ?? printerList[0]

      if (!target || !printerList.includes(target)) {
        console.error(`Error printing receipt: ${printerList.length ? 'configured printer not available' : 'no printers available'}`)
        options.onFailure?.(printerList.length || options.printer || assigned ? 'PRINTER_UNAVAILABLE' : 'NO_PRINTER')

        return false
      }
      printer.setPrinterName(target)

      // The store paper size may differ from the role's printer (e.g. 58 mm kitchen printer in an 80 mm store).
      const receipt = new ReceiptPrinter(printer, { ...options, width: await columnsFor(target, options.width) })
      const copies = Math.min(Math.max(Math.trunc(options.copies ?? 1), 1), MAX_RECEIPT_COPIES)

      for (let copy = 0; copy < copies; copy++) {
        receipt.printDocument(sale)
        printer.cut()
      }

      printer.close()
      const { success } = await printer.print()

      if (!success) {
        options.onFailure?.('UNKNOWN')

        return false
      }

      return success
    } catch (error) {
      console.error('Error printing receipt:', error)
      options.onFailure?.(printFailureOf(error))

      return false
    }
  }
}
