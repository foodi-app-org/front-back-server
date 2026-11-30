import Printer from 'esc-pos-printer'
import { PrinterPort } from '@modules/pos_print_core/domain/ports/printer.port'
import { MAX_RECEIPT_COPIES } from '../../domain/receipt-settings'
import { ReceiptPrinter, type ReceiptLayout } from './helpers/receipt-printer'

export interface PrintOptions extends ReceiptLayout {
  /** Identical copies, each one cut (1–5). */
  copies?: number
}

export class EscposNetworkPrinterAdapter implements PrinterPort {
  async print(sale: any, options: PrintOptions = {}): Promise<boolean> {
    try {
      const printer = new Printer()
      const printerList = await printer.getPrinters()

      printer.setPrinterName(printerList[0])

      const receipt = new ReceiptPrinter(printer, options)
      const copies = Math.min(Math.max(Math.trunc(options.copies ?? 1), 1), MAX_RECEIPT_COPIES)

      for (let copy = 0; copy < copies; copy++) {
        receipt.printHeader(sale)
        receipt.printClient(sale)
        receipt.printSaleInfo(sale)
        receipt.printProducts(sale.products)
        // A kitchen order has no totals section.
        if (sale.totals !== null) receipt.printTotals(sale.totals)
        receipt.printFooter(sale?.info?.pCodeRef ?? null)
        printer.cut()
      }

      printer.close()
      const { success } = await printer.print()
      if (!success) {
        return false
      }
      return success
    } catch (error) {
      console.error('Error printing receipt:', error)
      return false
    }
  }
}
