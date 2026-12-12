import type Printer from 'esc-pos-printer';
import { JustifyModes, PrinterImagesModes, PrinterModes } from 'esc-pos-printer';
import { receiptTaxLabel } from '../../../domain/services/receipt-totals';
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

export interface ReceiptLineTax { code: string; kind: string; rate: number; amount: number; included: boolean }

/** Per-line financials from exact-cart-totals (includeLines). Only the fields the ticket prints. */
export interface ReceiptLineDetail {
  unitPrice?: number;
  quantity?: number;
  free?: boolean;
  originalProductTotal?: number | null;
  courtesyAmount?: number | null;
  productGross?: number;
  /** Gross of the line with its extras (what the customer sees): base of the printed discount %. */
  lineSubtotal?: number;
  commercialDiscountAmount?: number;
  /** Settled line amount (product + extras - discounts + added tax), as the order detail shows it. */
  netTotal?: number;
  /** Tax snapshot of the line; only a tax charged on top is printed per line. */
  tax?: ReceiptLineTax | null;
  /** `tax` only on extras taxed apart: its amount is part of `netTotal`, not of the line `tax`. */
  extras?: ReadonlyArray<{ quantity?: number; gross?: number; tax?: ReceiptLineTax | null }>;
}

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

const num = (value: unknown, fallback = 0): number => {
  const n = typeof value === 'string' ? Number(value.replace(/[, ]+/g, '')) : Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const LOCALES: Record<string, string> = { COP: 'es-CO', USD: 'en-US', MXN: 'es-MX', PEN: 'es-PE', EUR: 'es-ES' };
/** Currencies printed without cents unless the amount has them. */
const ZERO_DECIMALS = new Set(['COP']);
const NUMERIC_PARTS = new Set(['integer', 'group', 'decimal', 'fraction']);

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
    const value = Math.round(num(amount) * 100) / 100;
    const decimals = !showCents && ZERO_DECIMALS.has(this.currency) && Number.isInteger(value) ? 0 : 2;
    try {
      const currencyLocale = LOCALES[this.currency] ?? 'es-CO';
      const parts = new Intl.NumberFormat(currencyLocale, {
        style: 'currency', currency: this.currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals, currencyDisplay: 'narrowSymbol'
      }).formatToParts(value);
      const first = parts.findIndex(part => part.type === 'integer');
      let end = first;
      while (end < parts.length && NUMERIC_PARTS.has(parts[end].type)) end++;
      const digits = new Intl.NumberFormat(this.numberLocale, {
        minimumFractionDigits: decimals, maximumFractionDigits: decimals
      }).format(Math.abs(value));
      return [...parts.slice(0, first).map(part => part.value), digits, ...parts.slice(end).map(part => part.value)].join('').replace(/\s/g, '');
    } catch {
      return value.toFixed(decimals);
    }
  }

  private formatQuantity(value: number): string {
    return new Intl.NumberFormat(this.numberLocale, { maximumFractionDigits: 2 }).format(value);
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
    this.printFooter(sale.info?.pCodeRef, !hasPrices || this.layout.showQr !== false, hasPrices);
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
    const items = Array.isArray(shopping) ? shopping : [];
    const quantities = items.map((shop, index) => num(options.lines?.[index]?.quantity ?? shop?.cantProducts, 1));
    const quantityLabels = quantities.map(quantity => this.formatQuantity(quantity));
    const quantityWidth = quantityLabels.reduce((width, label) => Math.max(width, label.length), 1);
    const descriptionIndent = Math.min(quantityWidth + 3, Math.floor(this.width / 3));

    this.printLine(this.rule());
    this.printer.setEmphasis(true);
    this.row('PRODUCTOS', prices ? 'IMPORTE' : '');
    this.printer.setEmphasis(false);

    items.forEach((shop, index) => {
      const product = shop?.products ?? {};
      const detail = options.lines?.[index];
      const qty = quantities[index];
      const unit = num(detail?.unitPrice ?? product?.ProPrice, 0);
      const flagged = (v: unknown): boolean => v === true || v === 1 || v === '1';
      const free = detail?.free ?? (flagged(shop?.free) || flagged(product?.free));
      const gross = num(detail?.productGross, free ? 0 : unit * qty);
      const qtyLabel = `${quantityLabels[index]} x `;
      const name = String(product?.pName ?? 'Producto');

      if (index > 0 && this.layout.density !== 'compact') this.printer.feed();
      this.printer.setEmphasis(true);
      const amount = prices ? this.formatMoney(gross, true) : '';
      if (qtyLabel.length <= descriptionIndent) {
        this.row(name, amount, 0, qtyLabel.padStart(descriptionIndent), true);
      } else {
        this.printWrapped(qtyLabel.trim());
        this.row(name, amount, descriptionIndent, '', true);
      }
      this.printer.setEmphasis(false);
      const sku = typeof product?.pCode === 'string' ? product.pCode.trim() : '';
      if (prices && sku) this.row(`Ref. ${sku}`, '', descriptionIndent);
      if (prices && this.layout.showUnitPrice !== false && qty !== 1 && unit > 0 && !free) this.row(`${this.formatMoney(unit, true)} c/u`, '', descriptionIndent);

      // Courtesy tag.
      if (free) {
        const original = num(detail?.originalProductTotal ?? detail?.courtesyAmount, unit * qty);
        this.printer.setEmphasis(true);
        this.row(prices && original > 0 ? `[CORTESÍA] antes ${this.formatMoney(original, true)}` : '[CORTESÍA]', '', descriptionIndent);
        this.printer.setEmphasis(false);
      }

      // Optional choices (not priced) and their sub-choices, as the order detail lists them.
      const optionals: any[] = Array.isArray(product?.dataOptional) ? product.dataOptional : [];
      for (const optional of optionals) {
        const subs: any[] = Array.isArray(optional?.ExtProductFoodsSubOptionalAll) ? optional.ExtProductFoodsSubOptionalAll : [];
        const names = subs.map(sub => sub?.OptionalSubProName).filter(Boolean);
        this.row(`• ${optional?.OptionalProName ?? 'Opción'}${names.length ? ':' : ''}`, '', descriptionIndent);
        for (const subName of names) this.row(String(subName), '', descriptionIndent + 2, '- ');
      }

      // Paid extras with their own amount.
      const extras: any[] = Array.isArray(product?.dataExtra) ? product.dataExtra : [];
      extras.forEach((extra, i) => {
        const eqty = num(detail?.extras?.[i]?.quantity ?? extra?.quantity, 1);
        const eGross = num(detail?.extras?.[i]?.gross, num(extra?.newExtraPrice ?? extra?.extraPrice, 0) * eqty);
        const label = `+ ${extra?.extraName ?? 'Extra'}${eqty !== 1 ? ` x${this.formatQuantity(eqty)}` : ''}`;
        this.row(label, prices ? (eGross > 0 ? this.formatMoney(eGross, true) : 'Incluido') : '', descriptionIndent);
      });

      const note = typeof shop?.comments === 'string' ? shop.comments.trim() : '';
      if (note) {
        this.printer.setEmphasis(!prices);
        this.row(note, '', descriptionIndent, 'Nota: ');
        this.printer.setEmphasis(false);
      }

      if (!prices) return;
      // Settlement of the line, in the order the order detail explains it:
      // gross (+ extras) - commercial discount (+ tax charged on top) = net of the line.
      const lineDiscount = num(detail?.commercialDiscountAmount, 0);
      if (lineDiscount > 0) {
        // Own + global discount over the gross the customer sees (product + extras), capped at 100 %.
        const base = num(detail?.lineSubtotal, 0);
        const percent = base > 0 ? Math.min(100, Math.round((lineDiscount / base) * 10000) / 100) : 0;
        this.row(percent > 0 ? `[DESCUENTO ${this.formatQuantity(percent)}%]` : '[DESCUENTO]', `-${this.formatMoney(lineDiscount, true)}`, descriptionIndent);
      }
      const tax = detail?.tax;
      // The engine charges the per-unit tax of a courtesy to the merchant: it is not part of the line.
      const taxCharged = tax && !tax.included && !(free && tax.kind === 'PER_UNIT') && num(tax.amount) > 0;
      if (tax && taxCharged) this.row(`+ ${receiptTaxLabel({ taxCode: tax.code, taxKind: tax.kind, rate: tax.rate })}`, this.formatMoney(num(tax.amount), true), descriptionIndent);
      // Extras taxed apart: the engine always charges their excluded tax (never borne by the merchant) into netTotal.
      for (const extraTax of detail?.extras ?? []) {
        const t = extraTax?.tax;
        if (t && !t.included && num(t.amount) > 0) this.row(`+ ${receiptTaxLabel({ taxCode: t.code, taxKind: t.kind, rate: t.rate })}`, this.formatMoney(num(t.amount), true), descriptionIndent);
      }
      if (detail?.netTotal !== undefined && detail.netTotal !== null) {
        const net = num(detail.netTotal);
        // Only when it adds information: a plain line already printed its amount in the header.
        if (Math.round(net * 100) !== Math.round(gross * 100)) {
          this.printer.setEmphasis(true);
          this.row('Neto línea', this.formatMoney(net, true), descriptionIndent);
          this.printer.setEmphasis(false);
        }
      }
    });
    this.printLine(this.rule());
    const units = quantities.reduce((sum, quantity) => sum + quantity, 0);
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
    const courtesy = details.reduce((n, l) => n + (l?.free ? num(l?.courtesyAmount ?? l?.originalProductTotal, 0) : 0), 0);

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
