import Printer, { JustifyModes, PrinterImagesModes, PrinterModes } from 'esc-pos-printer';
import { renderTable, ColDef, Row } from './escpos-usb-printer.helpers';
import { numberFormat } from '@shared/utils/number-format';
import { printClientData } from './escpos-usb-printer.client.helpers';
import { wrapReceiptText } from '../../../domain/receipt-settings';

export interface ReceiptLayout {
  /** Characters per line (58 mm → 32, 80 mm → 48). */
  width?: number;
  /** Owner text under the store data (NIT, address, legal note). */
  header?: string;
  /** Closing message. */
  footer?: string;
  /** Store logo already downloaded as base64 (null: no logo). */
  logoBase64?: string | null;
}

export class ReceiptPrinter {
  private readonly printer: Printer;
  private readonly formatter: (amount: number) => string;
  private readonly width: number;
  private readonly layout: ReceiptLayout;

  constructor(printer: Printer, layout: ReceiptLayout = {}) {
    this.printer = printer;
    this.formatter = (amount: number) => String(numberFormat(amount));
    this.width = layout.width && layout.width >= 24 ? layout.width : 32;
    this.layout = layout;
  }

  private rule(): string {
    return '-'.repeat(this.width);
  }

  /** Product table: quantity | name (flexible) | amount. */
  private productColumns(): ColDef[] {
    return [
      { width: 4, align: 'left' },
      { width: this.width - 14, align: 'left' },
      { width: 10, align: 'right' },
    ];
  }

  private printWrapped(text: string) {
    for (const line of wrapReceiptText(text, this.width)) this.printLine(line);
  }

  formatMoney(amount: number = 0): string {
    return this.formatter(amount);
  }
  printHeader(sale: any) {
    const store = sale.store ?? {};
    const {
      storeName = 'Comercio',
      description,
      addressStore,
      emailStore,
      storePhone,
      NitStore,
      siteWeb
    } = store;

    this.printer.feed();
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

    this.printer.selectPrintMode(PrinterModes.MODE_EMPHASIZED);

    this.printer.text(storeName);
    this.printer.feed();

    this.printer.selectPrintMode(PrinterModes.MODE_FONT_A);

    if (description) this.printLine(description);
    if (addressStore) this.printLine(addressStore);
    if (storePhone) this.printLine(`Tel: ${storePhone}`);
    if (emailStore) this.printLine(emailStore);
    if (NitStore) this.printLine(`NIT: ${NitStore}`);
    if (siteWeb) this.printLine(siteWeb);

    // Owner header (Configuración › Recibos e impresión › Encabezado).
    if (this.layout.header?.trim()) {
      this.printer.feed();
      this.printWrapped(this.layout.header);
    }

    this.printer.justify(JustifyModes.justifyLeft);
    this.printer.feed();
  }
  // -------------------------------------------------------------------
  printProducts(shopping: any[]) {
    const cols = this.productColumns();

    // Header
    this.printLine(
      renderTable({ cols, totalWidth: this.width, rows: [['CANT', 'PRODUCTO', 'TOTAL']] })
    );
    this.printLine(this.rule());

    // Shopping products
    for (const shop of shopping) {

      const qty = Number(shop.cantProducts)
      const rowComment: Row[] = [['', shop.comments, '']];
      // Construimos las filas del producto con wrap
      const prod = shop.products
      const name = prod.pName
      const subtotal = this.formatMoney(prod.ProPrice * qty);
      const rows: Row[] = [[`(${qty})`, name, subtotal]]
      const tableString = renderTable({ cols, totalWidth: this.width, rows });
      this.printLine(tableString)

      const tableComment = renderTable({ cols, totalWidth: this.width, rows: rowComment });

      // Extras
      const extras = prod.dataExtra || []
      if (Array.isArray(extras) && extras.length > 0) {
        this.printExtras(extras, cols);
      }
      // Optional extras
      const optionalExtras = prod.dataOptional || []
      if (Array.isArray(optionalExtras) && optionalExtras.length > 0) {
        this.printOptionalExtras(optionalExtras, cols)
      }
      if (shop.comments && shop.comments.length > 0) {
        this.printLine(tableComment);
      }
      this.printLine(this.rule());
    }
  }

  // Extras con sangría y wrap
  printExtras(extras: any[], cols: ColDef[]) {
    for (const ext of extras) {
      const extSubtotal = this.formatMoney(Number(ext.quantity) * ext.extraPrice);
      const rows: Row[] = [[
        `(${ext.quantity})`, // CANT vacío
        `+${ext.extraName} `, // Producto con sangría + nombre
        extSubtotal
      ]];
      const tableString = renderTable({ cols, totalWidth: this.width, rows })
      this.printLine(tableString)
    }
  }
  /**
   * Prints optional extras and their sub-optional items with indentation.
   * @param {any[]} optionalExtras - Parent optional extras returned by Sequelize.
   * @param {ColDef[]} cols - Column definition for fixed-width rendering.
   * @returns {void}
   */
  printOptionalExtras = (optionalExtras: any[], cols: ColDef[]): void => {
    if (!Array.isArray(optionalExtras) || optionalExtras.length === 0) {
      this.printLine('No extras')
      return
    }

    for (const extra of optionalExtras) {
      try {
        const parentName = extra?.OptionalProName ?? 'Unknown extra';
        const rowsParent: Row[] = [[
          '',
          `•${parentName}`,
          this.formatMoney(0)
        ]];

        const parentTable = renderTable({
          cols,
          totalWidth: this.width,
          rows: rowsParent
        });

        this.printLine(parentTable);

        // ---------- SUB OPTIONALS ----------
        const subItems = extra?.ExtProductFoodsSubOptionalAll ?? [];

        if (Array.isArray(subItems) && subItems.length > 0) {
          for (const sub of subItems) {
            const childName = sub?.OptionalSubProName ?? 'Unknown sub extra';
            const rowsSub: Row[] = [[
              '',
              `-${childName}`,
              this.formatMoney(0)
            ]];

            const subTable = renderTable({
              cols,
              totalWidth: this.width,
              rows: rowsSub
            });

            this.printLine(subTable);
          }
        }

      } catch (err: any) {
        this.printLine(`Error printing extras: ${err?.message ?? 'unknown error'}`);
      }
    }
  }


  printClient(sale: any) {
    printClientData(this.printer, sale);
    this.printer.feed();
  }

  // ------------------------- SALE INFO -------------------------
  printSaleInfo(sale: any) {
    this.printer.selectPrintMode(PrinterModes.MODE_EMPHASIZED);
    // Sales keep their title; other documents (table pre-bill, kitchen order) pass their own.
    this.printer.text(sale?.info?.title ?? 'DETALLES DE LA VENTA');
    this.printer.feed();
    this.printer.selectPrintMode(PrinterModes.MODE_FONT_A);
    this.printLine(`Fecha: ${sale.date}`);
    if (!sale?.info?.title) this.printLine(`Fecha factura: ${new Date().toLocaleDateString()}`);
    for (const line of (sale?.info?.lines ?? []) as string[]) this.printLine(line);
    // bold
    this.printer.selectPrintMode(PrinterModes.MODE_EMPHASIZED);
    if (sale?.info?.pCodeRef) this.printLine(`${sale?.info?.referenceLabel ?? 'Venta N°'}: ${sale.info.pCodeRef}`);
    this.printer.selectPrintMode(PrinterModes.MODE_FONT_A);
    this.printLine(this.rule());
    this.printer.feed();
  }


  /**
   * Prints the sale totals section in a clean, well-aligned table format.
   *
   * @param {object} sale - Sale totals and metadata.
   * @param {number} [sale.subtotal=0] - Subtotal before extras, VAT, and discounts.
   * @param {number} [sale.totalExtras=0] - Additional charges applied to the sale.
   * @param {number} [sale.totalVat=0] - VAT total.
   * @param {number} [sale.totalDiscounts=0] - Total discounts applied per item.
   * @param {number} [sale.globalDiscountValue=0] - Value discounted globally (e.g. 5%).
   * @param {number} [sale.grandTotalAfterGlobalDiscount=0] - Final total after global discount.
   * @param {string} [sale.paymentMethod='N/A'] - Payment method description.
   * @param {number|string|null} [sale.change=null] - Change given to the customer.
   * @returns {void}
   * @throws {Error} If printing or formatting fails.
   */
  printTotals = (sale: any = {}): void => {
    try {
      const {
        subtotal = 0,
        totalExtras = 0,
        totalVat = 0,
        totalDiscounts = 0,
        globalDiscountPercent = 0,
        globalDiscountValue = 0,
        grandTotalAfterGlobalDiscount = 0,
        paymentMethod = 'N/A',
        change = null
      } = sale;

      const cols: ColDef[] = [
        { width: this.width - 12, align: 'right' },
        { width: 12, align: 'right' }
      ];

      this.printLine(this.rule());

      const rows: Row[] = [];

      /** -----------------------------
       *  Subtotal
       * ----------------------------- */
      rows.push([
        'Subtotal:',
        this.formatMoney(subtotal)
      ]);

      /** -----------------------------
       *  Extras (optional)
       * ----------------------------- */
      if (Number(totalExtras) > 0) {
        rows.push([
          'Extras:',
          this.formatMoney(totalExtras)
        ]);
      }

      /** -----------------------------
       *  VAT
       * ----------------------------- */
      rows.push([
        'IVA:',
        this.formatMoney(totalVat)
      ]);

      /** -----------------------------
       *  Item Discounts
       * ----------------------------- */
      if (Number(totalDiscounts) > 0) {
        rows.push([
          'Descuentos:',
          `-${this.formatMoney(totalDiscounts)}`
        ]);
      }

      // % APLICADO:
      if (globalDiscountPercent && globalDiscountPercent > 0) {
        rows.push([
          'Descuento aplicado (%):',
          `${(globalDiscountPercent ?? 0)}%`
        ])
      }

      /** -----------------------------
       *  Global Discount (5% for example)
       * ----------------------------- */
      if (Number(globalDiscountValue) > 0) {
        rows.push([
          'Descuento global:',
          `-${this.formatMoney(globalDiscountValue)}`
        ])
      }



      /** -----------------------------
       *  Payment Method
       * ----------------------------- */
      rows.push([
        'Método pago:',
        paymentMethod
      ]);

      /** -----------------------------
       *  Change (optional)
       * ----------------------------- */
      if (change !== null && change !== '' && !isNaN(Number(change))) {
        rows.push([
          'Cambio:',
          this.formatMoney(Number(change))
        ]);
      }

      /** -----------------------------
       *  Savings (optional)
       * ----------------------------- */
      if (Number(globalDiscountValue) > 0 || Number(totalDiscounts) > 0) {
        const totalSavings = Number(globalDiscountValue) + Number(totalDiscounts);
        rows.push([
          '¡Usted ahorró!:',
          this.formatMoney(totalSavings)
        ]);
      }

      /** -----------------------------
 *  Total to Pay
 * ----------------------------- */
      rows.push([
        'Total a pagar:',
        this.formatMoney(grandTotalAfterGlobalDiscount)
      ]);


      this.printLine(renderTable({ cols, totalWidth: this.width, rows }));
      this.printer.feed(2);

    } catch (err: any) {
      this.printLine(
        `Error printing totals: ${err?.message ?? 'unknown error'}`
      );
    }
  };


  printFooter(pCodeRef?: string | null) {
    this.printer.justify(JustifyModes.justifyCenter);
    this.printer.feed();
    if (pCodeRef) {
      this.printer.qrCode(`${pCodeRef}`, 6);
      this.printer.feed();
    }
    const footer = this.layout.footer?.trim();
    if (footer) this.printWrapped(footer);
    this.printer.feed(5);
  }
  // Línea helper
  printLine(text: string) {
    // el printer espera cada línea
    for (const line of text.split('\n')) {
      this.printer.text(line);
      this.printer.feed();
    }
  }
}
