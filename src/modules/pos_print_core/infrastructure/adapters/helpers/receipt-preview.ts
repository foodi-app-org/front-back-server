import { safeText } from '@modules/pos_print_manager/domain/validation'
import { monoToPng, qrToMono } from '@modules/pos_print_manager/infrastructure/images'
import { FONT_A_DOTS, PosPrinter } from '@modules/pos_print_manager/main/client'

import { type ReceiptLayout,ReceiptPrinter } from './receipt-printer'

interface PreviewLine {
  text?: string
  image?: string
  kind: 'text' | 'logo' | 'qr' | 'space'
  alignment: 'left' | 'center' | 'right'
  bold: boolean
  doubleHeight: boolean
  lines?: number
  imageWidthDots?: number
}

/** Interpret only the commands emitted by ReceiptPrinter, without sending any job. */
export function receiptPreview(sale: unknown, layout: ReceiptLayout & { width: number }): PreviewLine[] {
  const printer = new PosPrinter()

  new ReceiptPrinter(printer, layout).printDocument(sale)

  const rows: PreviewLine[] = []
  let alignment: PreviewLine['alignment'] = 'left'
  let bold = false
  let doubleHeight = false
  const widthDots = layout.width * FONT_A_DOTS

  for (const { type, payload } of printer.body().payload) {
    switch (type) {
      case 'justify':
        alignment = payload === 'justifyCenter' ? 'center' : payload === 'justifyRight' ? 'right' : 'left'
        break
      case 'setEmphasis':
        bold = payload === true
        break
      case 'selectPrintMode':
        doubleHeight = payload === 'MODE_DOUBLE_HEIGHT'
        bold = payload === 'MODE_EMPHASIZED'
        break
      case 'text':
        rows.push({ kind: 'text', text: safeText(payload).replace(/\n$/, ''), alignment, bold, doubleHeight })
        break
      case 'feed':
        rows.push({ kind: 'space', lines: Number(payload ?? 1), alignment, bold, doubleHeight })
        break
      case 'printBase64Image': {
        const image = String(payload)
        // Store logos are prepared as a PNG. Its IHDR stores the width at byte 16.
        const imageWidthDots = Math.min(widthDots, Buffer.from(image.slice(0, 32), 'base64').readUInt32BE(16))

        rows.push({ kind: 'logo', image, imageWidthDots, alignment, bold, doubleHeight })
        break
      }
      case 'qrCode': {
        const qr = payload as { content: string, size: number }
        const raster = qrToMono(qr.content, qr.size, widthDots)

        rows.push({ kind: 'qr', image: monoToPng(raster).toString('base64'), imageWidthDots: raster.width, alignment, bold, doubleHeight })
        break
      }
    }
  }

  return rows
}
