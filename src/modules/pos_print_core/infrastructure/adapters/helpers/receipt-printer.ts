import type Printer from 'esc-pos-printer';
import { JustifyModes, PrinterImagesModes, PrinterModes } from 'esc-pos-printer';
import { receiptCourtesySavings, resolveReceiptLine, type ReceiptLineDetail } from '../../../domain/services/receipt-lines';
import type { ReceiptFiscalDocument } from '@modules/electronic_invoicing/application/receipt-document';
import { formatMoneyAmount, formatDecimalQuantity, CURRENCY_LOCALES, toFiniteNumber } from '@shared/utils/money-format';
import { DEFAULT_RECEIPT_SETTINGS, NON_FISCAL_RECEIPT_LEGEND, wrapReceiptText, wrapProductName, type ReceiptAppearance, type ReceiptRegionalSettings } from '../../../domain/receipt-settings';

/** Public command API of esc-pos-printer; also implemented by pos_print_manager's PosPrinter. */
export type PrinterLike = Pick<Printer, 'text' | 'feed' | 'justify' | 'selectPrintMode' | 'qrCode' | 'printBase64Image' | 'cut' | 'close' | 'setEmphasis' | 'barcode'>;

export interface ReceiptLayout extends Partial<ReceiptRegionalSettings & ReceiptAppearance> {
  /** Characters per line in Font A (58 mm → 32, 80 mm → 48; 42/44 on 180-dpi printers). */
  width?: number;
  /** Owner text under the store data (NIT, address, legal note). */
  header?: string;
  /** Closing message. */
  footer?: string;
  /** Store logo already downloaded as base64 (null: no logo). */
  logoBase64?: string | null;
  /** ISO currency of the store (Configuración › Regional › Moneda). */
  currency?: string;
}

export type { ReceiptLineDetail, ReceiptLineTax } from '../../../domain/services/receipt-lines';

export interface ReceiptPayment {
  method: string;
  amount: number;
  tendered?: number | null;
  change?: number | null;
  reference?: string | null;
}

export interface ProductPrintOptions {
  /** false for kitchen orders: quantities, names, options and notes only. */
  prices?: boolean;
  /** Line financials aligned with `shopping` (same order). */
  lines?: ReadonlyArray<ReceiptLineDetail | undefined>;
}

const num = toFiniteNumber;
const LOCALES = CURRENCY_LOCALES;

export class ReceiptPrinter {
  private readonly printer: PrinterLike;
  private readonly width: number;
  private readonly layout: ReceiptLayout;
  private readonly currency: string;
  private readonly numberLocale: string;
  private readonly dateFormatter: Intl.DateTimeFormat;

  constructor(printer: PrinterLike, layout: ReceiptLayout = {}) {
    this.printer = printer;
    this.width = layout.width && Number.isFinite(layout.width) && layout.width >= 10 ? Math.floor(layout.width) : 32;
    this.layout = layout;
    this.currency = layout.currency && /^[A-Z]{3}$/.test(layout.currency) ? layout.currency : 'COP';
    this.numberLocale = layout.numberFormat ?? LOCALES[this.currency] ?? 'es-CO';
    const dateOptions: Intl.DateTimeFormatOptions = {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    };
    try {
      this.dateFormatter = new Intl.DateTimeFormat('en-GB', { ...dateOptions, timeZone: layout.timezone ?? DEFAULT_RECEIPT_SETTINGS.timezone });
    } catch {
      this.dateFormatter = new Intl.DateTimeFormat('en-GB', { ...dateOptions, timeZone: DEFAULT_RECEIPT_SETTINGS.timezone });
    }
  }

  // ------------------------------------------------------------------ format

  /** "$20.000" (COP) / "$1,234.50" (USD). Item prices can request two decimal places even for whole pesos. */
  formatMoney(amount: number = 0, showCents = false): string {
    return formatMoneyAmount(amount, { currency: this.currency, numberLocale: this.numberLocale }, showCents);
  }

  private formatQuantity(value: number): string {
    return formatDecimalQuantity(value, this.numberLocale);
  }

  private formatDate(value: Date): string {
    if (!Number.isFinite(value.getTime())) return '';
    const parts = new Map(this.dateFormatter.formatToParts(value).map(part => [part.type, part.value]));
    const year = parts.get('year');
    const month = parts.get('month');
    const day = parts.get('day');
    const format = this.layout.dateFormat ?? DEFAULT_RECEIPT_SETTINGS.dateFormat;
    const date = format === 'YYYY-MM-DD' ? `${year}-${month}-${day}`
      : format === 'MM/DD/YYYY' ? `${month}/${day}/${year}` : `${day}/${month}/${year}`;
    return `${date} ${parts.get('hour')}:${parts.get('minute')}`;
  }

  private rule(char = this.layout.divider === 'dot' ? '.' : '-'): string {
    return char.repeat(this.width);
  }

  /** Reserves two columns between the description and an intact right-aligned amount. */
  private row(left: string, right = '', indent = 0, prefix = '', productName = false): void {
    const start = ' '.repeat(indent) + prefix;
    const continuationIndent = start.length;
    const available = this.width - continuationIndent;
    const text = left.trim().replace(/\s+/g, ' ');
    const inlineWidth = available - right.length - 2;
    const inline = right.length > 0 && inlineWidth >= Math.min(text.split(' ', 1)[0].length, available);
    const firstWidth = inline ? inlineWidth : available;
    const balanced = productName ? wrapProductName(text, firstWidth, available) : [];
    const first = balanced[0] ?? wrapReceiptText(text, firstWidth)[0];

    if (first) {
      const line = start + first;
      this.printLine(inline ? line.padEnd(this.width - right.length) + right : line);
      const continuations = balanced.length ? balanced.slice(1) : wrapReceiptText(text.slice(first.length).trimStart(), available);
      for (const continuation of continuations) {
        this.printLine(' '.repeat(continuationIndent) + continuation);
      }
    }
    if (right && (!inline || !first)) {
      const lines = right.length > this.width ? wrapReceiptText(right, this.width) : [right];
      for (const line of lines) this.printLine(line.padStart(this.width));
    }
  }

  private printWrapped(text: string) {
    for (const line of wrapReceiptText(text, this.width)) this.printLine(line);
  }

  /** Shared by the preview and the physical printer. */
  printDocument(sale: any): void {
    const hasPrices = sale.totals !== null;
    this.printHeader(sale);
    this.printSaleInfo(sale);
    if (this.layout.showClient !== false) this.printClient(sale);
    this.printProducts(sale.products, { prices: hasPrices, lines: sale.totals?.lines });
    if (hasPrices) this.printTotals(sale.totals);
    const fiscal: ReceiptFiscalDocument | null = hasPrices ? sale.fiscal ?? null : null;
    if (fiscal) this.printFiscalDocument(fiscal);
    // One QR only: with an electronic document it is the DIAN verification code.
    this.printFooter(sale.info?.pCodeRef, !fiscal && (!hasPrices || this.layout.showQr !== false), hasPrices && !fiscal?.official);
  }

  // ------------------------------------------------------------------ header

  printHeader(sale: any) {
    const store = sale?.store ?? {};
    const { storeName = 'Comercio', description, addressStore, emailStore, storePhone, NitStore, siteWeb } = store;

    this.printer.justify(JustifyModes.justifyCenter);
    // Logo first (only when enabled in the settings and downloadable).
    if (this.layout.logoBase64) {
      try {
        this.printer.printBase64Image(this.layout.logoBase64, PrinterImagesModes.IMG_DEFAULT);
        this.printer.feed();
      } catch {
        // A logo the printer cannot render must not block the ticket.
      }
    }

    // Double height keeps the column count, so long names still fit.
    this.printer.selectPrintMode(PrinterModes.MODE_DOUBLE_HEIGHT);
    this.printer.setEmphasis(true);
    this.printWrapped(String(storeName).toUpperCase());
    this.printer.setEmphasis(false);
    this.printer.selectPrintMode();

    if (NitStore) this.printWrapped(`NIT ${NitStore}`);
    if (description && String(description).trim().toUpperCase() !== String(storeName).trim().toUpperCase()) {
      this.printWrapped(String(description));
    }
    if (addressStore) this.printWrapped(String(addressStore));
    if (storePhone) this.printWrapped(`Tel. ${storePhone}`);
    if (emailStore) this.printWrapped(String(emailStore));
    if (siteWeb) this.printWrapped(String(siteWeb));

    // Owner header (Configuración › Recibos e impresión › Encabezado).
    if (this.layout.header?.trim()) {
      this.printer.feed();
      this.printWrapped(this.layout.header);
    }
    this.printer.justify(JustifyModes.justifyLeft);
  }

  printClient(sale: any) {
    const client = sale?.client;
    if (!client) return;
    const { clientName, clientLastName, clientNumber, clientAddress, email, ccClient } = client;
    const name = `${clientName ?? ''} ${clientLastName ?? ''}`.trim();
    if (!name && !ccClient && !clientNumber && !email && !clientAddress) return;
    this.printLine(this.rule());
    this.printer.setEmphasis(true);
    this.printLine('CLIENTE');
    this.printer.setEmphasis(false);
    if (name) this.row(name);
    if (ccClient) this.row(`Doc: ${ccClient}`);
    if (clientNumber) this.row(`Tel: ${clientNumber}`);
    if (email) this.row(String(email));
    if (clientAddress) this.row(`Dir: ${clientAddress}`);
  }

  printSaleInfo(sale: any) {
    const info = sale?.info ?? {};
    const kitchen = sale?.totals === null;
    this.printLine(this.rule());
    this.printer.justify(JustifyModes.justifyCenter);
    if (kitchen) this.printer.selectPrintMode(PrinterModes.MODE_DOUBLE_HEIGHT);
    this.printer.setEmphasis(true);
    // Sales keep their title; other documents (table pre-bill, kitchen order) pass their own.
    this.printWrapped(String(info.title ?? 'COMPROBANTE DE VENTA'));
    if (kitchen) this.printer.selectPrintMode();
    this.printer.setEmphasis(false);
    if (info.pCodeRef) this.printWrapped(`${info.referenceLabel ?? 'Venta N°'} ${info.pCodeRef}`);
    this.printer.justify(JustifyModes.justifyLeft);
    const date = sale?.date instanceof Date ? this.formatDate(sale.date) : sale?.date;
    if (date) this.row('Fecha:', String(date));
    for (const line of (info.lines ?? []) as string[]) this.row(String(line));
  }

  // ---------------------------------------------------------------- products

  printProducts(shopping: any[], options: ProductPrintOptions = {}) {
    const prices = options.prices !== false;
    const items = (Array.isArray(shopping) ? shopping : []).map((shop, index) => resolveReceiptLine(shop, options.lines?.[index]));
    const quantityLabels = items.map(line => this.formatQuantity(line.quantity));
    const quantityWidth = quantityLabels.reduce((width, label) => Math.max(width, label.length), 1);
    const descriptionIndent = Math.min(quantityWidth + 3, Math.floor(this.width / 3));

    this.printLine(this.rule());
    this.printer.setEmphasis(true);
    this.row('PRODUCTOS', prices ? 'IMPORTE' : '');
    this.printer.setEmphasis(false);

    items.forEach((line, index) => {
      const qtyLabel = `${quantityLabels[index]} x `;

      if (index > 0 && this.layout.density !== 'compact') this.printer.feed();
      this.printer.setEmphasis(true);
      const amount = prices ? this.formatMoney(line.gross, true) : '';
      if (qtyLabel.length <= descriptionIndent) {
        this.row(line.name, amount, 0, qtyLabel.padStart(descriptionIndent), true);
      } else {
        this.printWrapped(qtyLabel.trim());
        this.row(line.name, amount, descriptionIndent, '', true);
      }
      this.printer.setEmphasis(false);
      if (prices && line.sku) this.row(`Ref. ${line.sku}`, '', descriptionIndent);
      if (prices && this.layout.showUnitPrice !== false && line.quantity !== 1 && line.unitPrice > 0 && !line.free) this.row(`${this.formatMoney(line.unitPrice, true)} c/u`, '', descriptionIndent);

      // Courtesy tag.
      if (line.free) {
        this.printer.setEmphasis(true);
        this.row(prices && line.courtesyOriginal > 0 ? `[CORTESÍA] antes ${this.formatMoney(line.courtesyOriginal, true)}` : '[CORTESÍA]', '', descriptionIndent);
        this.printer.setEmphasis(false);
      }

      // Optional choices (not priced) and their sub-choices, as the order detail lists them.
      for (const option of line.options) {
        this.row(`• ${option.name}${option.choices.length ? ':' : ''}`, '', descriptionIndent);
        for (const choice of option.choices) this.row(choice, '', descriptionIndent + 2, '- ');
      }

      // Paid extras with their own amount.
      for (const extra of line.extras) {
        const label = `+ ${extra.name}${extra.quantity !== 1 ? ` x${this.formatQuantity(extra.quantity)}` : ''}`;
        this.row(label, prices ? (extra.gross > 0 ? this.formatMoney(extra.gross, true) : 'Incluido') : '', descriptionIndent);
      }

      if (line.note) {
        this.printer.setEmphasis(!prices);
        this.row(line.note, '', descriptionIndent, 'Nota: ');
        this.printer.setEmphasis(false);
      }

      if (!prices) return;
      // Settlement of the line, in the order the order detail explains it:
      // gross (+ extras) - commercial discount (+ tax charged on top) = net of the line.
      if (line.discount > 0) {
        this.row(line.discountPercent > 0 ? `[DESCUENTO ${this.formatQuantity(line.discountPercent)}%]` : '[DESCUENTO]', `-${this.formatMoney(line.discount, true)}`, descriptionIndent);
      }
      for (const tax of line.taxes) this.row(`+ ${tax.label}`, this.formatMoney(tax.amount, true), descriptionIndent);
      // Only when it adds information: a plain line already printed its amount in the header.
      if (line.netTotal !== null) {
        this.printer.setEmphasis(true);
        this.row('Neto línea', this.formatMoney(line.netTotal, true), descriptionIndent);
        this.printer.setEmphasis(false);
      }
    });
    this.printLine(this.rule());
    const units = items.reduce((sum, line) => sum + line.quantity, 0);
    this.row('Artículos', this.formatQuantity(units));
  }

  // ------------------------------------------------------------------ totals

  /**
   * Persisted totals (TAX-2.6): every amount comes from the verified sale financials; the
   * breakdown never recomputes the charged total.
   */
  printTotals = (sale: any = {}): void => {
    const {
      subtotal = 0, totalVat = 0, taxAddedRows = null, globalDiscountPercent = 0, globalDiscountValue = 0,
      grandTotalAfterGlobalDiscount = 0, delivery = 0, tip = 0, externalDelivery = 0, customerTotal = null, deliveryCourtesy = false, taxLines = [], pricesIncludeTax = false, merchandiseNet = null,
      totalDiscounts = 0, payments = [], change = null, lines = []
    } = sale ?? {};
    const details: Array<ReceiptLineDetail | undefined> = Array.isArray(lines) ? lines : [];
    const courtesy = receiptCourtesySavings(details);

    if (this.layout.density !== 'compact') this.printer.feed();
    this.row('Subtotal cobrable', this.formatMoney(subtotal));
    if (num(totalDiscounts) > 0) this.row('Descuentos', `-${this.formatMoney(totalDiscounts)}`);
    if (num(globalDiscountValue) > 0) {
      const pct = num(globalDiscountPercent);
      this.row(pct > 0 ? `Descuento comercial (${this.formatQuantity(pct)}%)` : 'Descuento comercial', `-${this.formatMoney(globalDiscountValue)}`);
    }
    if (merchandiseNet !== null && merchandiseNet !== undefined && (num(globalDiscountValue) > 0 || num(totalDiscounts) > 0)) {
      this.row('Neto de mercancía', this.formatMoney(num(merchandiseNet)));
    }
    // Excluded tax charged on top, labelled by family ("IVA", "INC"); legacy sales add none.
    if (Array.isArray(taxAddedRows) && taxAddedRows.length > 0) {
      for (const taxRow of taxAddedRows) this.row(String(taxRow.label).replace(/:$/, ''), this.formatMoney(taxRow.amount));
    } else if (num(totalVat) > 0) {
      this.row('Impuestos', this.formatMoney(totalVat));
    }
    if (num(delivery) > 0) this.row('Domicilio', this.formatMoney(delivery));
    else if (deliveryCourtesy) this.row('Domicilio', 'Cortesía del comercio');
    if (num(tip) > 0) this.row('Propina', this.formatMoney(tip));

    this.printLine(this.rule('='));
    this.printer.selectPrintMode(PrinterModes.MODE_DOUBLE_HEIGHT);
    this.printer.setEmphasis(true);
    this.row('TOTAL', this.formatMoney(grandTotalAfterGlobalDiscount));
    this.printer.selectPrintMode();
    this.printer.setEmphasis(false);
    this.printExternalDelivery(num(externalDelivery), customerTotal);

    this.printPayments(Array.isArray(payments) ? payments : [], change);

    // The sale-level discount already contains every line's commercial discount (own + allocated global):
    // adding the per-line amounts again would count the same saving twice.
    const savings = num(globalDiscountValue) + num(totalDiscounts) + courtesy;
    if (savings > 0) {
      this.printer.feed();
      this.printer.justify(JustifyModes.justifyCenter);
      this.printer.setEmphasis(true);
      this.printWrapped(`¡Ahorraste ${this.formatMoney(savings)}!`);
      this.printer.setEmphasis(false);
      this.printer.justify(JustifyModes.justifyLeft);
    }
    this.printTaxSummary(taxLines, pricesIncludeTax);
  };

  /**
   * Delivery the customer pays directly to the provider: informative only. It is not part of the
   * TOTAL (the amount the cashier collects) and generates no entry for the merchant.
   */
  private printExternalDelivery (external: number, customerTotal: unknown): void {
    if (!(external > 0)) return;
    this.printLine(this.rule());
    this.row('Domicilio externo', this.formatMoney(external));
    this.printWrapped('El cliente paga este importe directamente al proveedor. No se incluye en el cobro del comercio.');
    if (customerTotal !== null && customerTotal !== undefined) this.row('Costo total para el cliente', this.formatMoney(num(customerTotal)));
  }

  /** Confirmed collections from sale_payments; legacy sales only have the header change. */
  printPayments(payments: ReceiptPayment[], change: unknown = null) {
    if (payments.length) {
      this.printLine(this.rule());
      this.printer.setEmphasis(true);
      this.printLine(payments.length > 1 ? 'PAGOS' : 'PAGO');
      this.printer.setEmphasis(false);
      for (const p of payments) {
        this.row(p.method || 'Pago', this.formatMoney(p.amount));
        if (num(p.tendered) > 0) this.row('Recibido', this.formatMoney(num(p.tendered)), 2);
        if (num(p.change) > 0) this.row('Cambio', this.formatMoney(num(p.change)), 2);
        if (p.reference) this.row(`Ref: ${p.reference}`, '', 2);
      }
      return;
    }
    if (change !== null && change !== '' && num(change, NaN) > 0) this.row('Cambio', this.formatMoney(num(change)));
  }

  /** Persisted per-rate breakdown (sale_tax_lines): one line per rate with base and tax. */
  printTaxSummary(taxLines: Array<{ label: string; base: number; tax: number }> = [], pricesIncludeTax = false) {
    if (!Array.isArray(taxLines) || taxLines.length === 0) return;
    this.printLine(this.rule());
    this.printer.setEmphasis(true);
    this.printLine(pricesIncludeTax ? 'IMPUESTOS INCLUIDOS' : 'DETALLE DE IMPUESTOS');
    this.printer.setEmphasis(false);
    for (const line of taxLines) {
      this.row(String(line.label), this.formatMoney(line.tax));
      this.row('Base', this.formatMoney(line.base), 2);
    }
  }

  /** Electronic document of the sale. With it the ticket is its printed representation. */
  private printFiscalDocument(fiscal: ReceiptFiscalDocument): void {
    this.printLine(this.rule());
    this.printer.justify(JustifyModes.justifyCenter);
    this.printer.setEmphasis(true);
    this.printWrapped(fiscal.title);
    this.printWrapped(fiscal.number);
    this.printer.setEmphasis(false);
    this.printWrapped(fiscal.notice);
    this.printer.justify(JustifyModes.justifyLeft);
    for (const { label, value } of fiscal.details) this.printWrapped(`${label}: ${value}`);
    if (fiscal.adjustments.length) this.printWrapped(`Ajustado por: ${fiscal.adjustments.join(', ')}`);
    // The code has no spaces: split it at the paper width instead of letting the printer cut it.
    this.printLine(`${fiscal.codeName}:`);
    for (let at = 0; at < fiscal.code.length; at += this.width) this.printLine(fiscal.code.slice(at, at + this.width));
    this.printer.justify(JustifyModes.justifyCenter);
    this.printer.feed();
    this.printer.qrCode(fiscal.verificationUrl, 5);
    this.printWrapped('Verifica este documento en la DIAN');
    this.printer.justify(JustifyModes.justifyLeft);
  }

  printFooter(pCodeRef?: string | null, showQr = true, nonFiscal = false) {
    if (nonFiscal) {
      this.printLine(this.rule());
      // R2.09 (UX-9): conservar la leyenda provisional en todo comprobante.
      this.printWrapped(NON_FISCAL_RECEIPT_LEGEND);
    }
    this.printer.justify(JustifyModes.justifyCenter);
    if (nonFiscal || pCodeRef && showQr || this.layout.footer?.trim()) this.printer.feed();
    if (pCodeRef && showQr) {
      this.printer.qrCode(`${pCodeRef}`, 6);
      this.printWrapped(String(pCodeRef));
      this.printer.feed();
    }
    const footer = this.layout.footer?.trim();
    if (footer) this.printWrapped(footer);
    this.printer.justify(JustifyModes.justifyLeft);
    this.printer.feed(4);
  }

  /** One text command per line (keeps long jobs far below the print manager's command limit). */
  printLine(text: string) {
    for (const line of String(text).split('\n')) this.printer.text(`${line}\n`);
  }
}
