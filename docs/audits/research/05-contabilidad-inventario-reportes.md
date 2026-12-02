# 05 — Contabilidad, inventario y reportes (secciones 15, 16 y 17)

Rama: `feat/tax-engine` (back y admin). Fecha: 2026-12-01. Base: `/Users/juvinao/app_data/database.sqlite` (solo lectura), tenant `f672483e…` (22 ventas, 22 asientos, 23 pagos). El tenant `64dadcc9…` está vacío.
Tests ejecutados: `npx jest src/modules/accounting src/modules/taxes` → 15 suites / 114 tests OK.
Rutas abreviadas: `B/` = `front-back-server/src/modules/`, `L/` = `front-back-server/src/api/lib/`, `A/` = `front-admin-storev2/src/`.

## Clasificación

**Categoría 3: integrado con contabilidad, y solo en el ciclo de ingresos y caja.** No llega a la 4 (contable formal).

- **Por qué es 3:**
  - Cada cobro, devolución, movimiento, apertura o cierre de caja genera un asiento de partida doble en la misma transacción (`B/accounting/application/record-operations.ts:25-127`).
  - El asiento tiene cuadre obligatorio (`B/accounting/domain/journal.ts:66-67`) y es idempotente por SHA-256 (`B/accounting/application/ledger.ts:101`).
  - Es inmutable por trigger (`B/accounting/infrastructure/accounting-schema.ts:75-89`) y tiene reversión enlazada.
  - Hay libro diario, mayor y balance de comprobación en el admin (`A/container/finance/accounting/*`).
  - Los impuestos van al pasivo.
  - En local, el balance de comprobación cuadra: Σ débitos = Σ créditos = 86.130.700 minor.
- **Por qué no es 4:**
  - No hay costo de ventas, compras, CxC ni CxP originadas.
  - No hay liquidación de tarjetas ni comisiones.
  - No hay cierre de periodos, ni asientos manuales o de ajuste, ni estados financieros (P&G y balance general).
  - No hay factura electrónica ni documento equivalente POS DIAN.
  - El plan de cuentas no se puede editar por API.

**Códigos PUC:**
- La lógica contabiliza contra **conceptos**, no contra códigos (`B/accounting/domain/chart.ts:1-43`).
- Los códigos están **hardcodeados solo como semilla** (`chart.ts:52-79`) y se copian a las tablas `accounting_accounts` y `accounting_mappings` de cada tenant, que tienen `UNIQUE(idStore, code)`.
- Son configurables por tenant **solo a nivel de datos**: no hay mutation ni UI para cambiar cuentas o mapeos (TAREAS: «Reclasificar `UNCLASSIFIED_CHARGES` y editar mapeos/cuentas» sigue pendiente).
- 2495 (INC) sigue pendiente de validar con el contador.

## Hechos verificados en la base local

| Hecho | Valor |
|---|---|
| T-51033020 | Dr 1345 899 / Cr 4135 832,41 / Cr 2495 66,59. `taxIncludedTotal`=66,59, `accountingDate`=2026-11-30 (Bogotá). `createdAt`=2026-12-01 04:41 UTC |
| Ingreso en el diario vs. ventas | 4135 (144.390,41) + 2495 (66,59) = 144.457 = Σ `netTotal` = Σ `amountAppliedMinor` de los pagos. Concilia |
| Pagos sin asiento | 4, todos de $0 (ventas gratis, omitidas por diseño en `record-operations.ts:17-28`) |
| Devolución `PENDING_EXTERNAL` de $7.000 (T-18344145) | Sin asiento y sin pasivo; la venta sigue concluida |
| 1345 «Fondos por liquidar» | 27.558 acumulados, sin regla de liquidación; nunca se vacía |
| 5315 «Faltantes» | 309.850 en un solo cierre (dato de prueba, pero sin tope ni alerta) |
| 4175 «Devoluciones» | Tiene `normalSide=CREDIT` con saldo deudor: en el balance de comprobación aparece negativa |
| Kardex | Los **23 de 23** productos con `manageStock` tienen `stock` ≠ Σ `stock_history.delta` |
| «Hoy» (2026-12-01 en Bogotá) | Dashboard (`getSalesAmountToday`) = 0 y detalle por Bogotá = 0: **coincide**. Una consulta por día UTC daría 3 ventas por $899 |
| `sales.byDay` (UTC) vs. día civil | UTC: 30-nov 19 ventas / 143.558 y 01-dic 3 / 899. Bogotá: 29-nov 4 / 28.000 y 30-nov 18 / 116.457. **No coinciden** |
| `pSState` | Las 22 ventas tienen `pSState=1`. El legado filtra `pSState=4` y devuelve 0 |
| Compras y proveedores | No existe ninguna tabla de compras, facturas de proveedor ni proveedores en los tenants |

## Matriz

Leyenda de estado: OK · PARCIAL · FALLA · NO EXISTE.

### Sección 15 — Contabilidad y reconocimiento de ingresos

#### ACC-1 · Bruto, neto e impuestos · PARCIAL · P1
- **Esperado:** el ingreso se registra por la base, el impuesto como pasivo y el bruto se puede derivar.
- **Actual:**
  - Las ventas con motor v1 hacen Cr 4135 por la base y Cr 2408/2495 por el impuesto. Las ventas sin versión registran todo como ingreso.
  - El dashboard llama «Ingreso neto» a `netTotal`, que **incluye el impuesto**.
- **Evidencia:** `B/accounting/domain/posting-rules.ts:96-115`; `B/sales/infrastructure/repositories/sequelize-sales-facts.repository.ts:35-39`; `TAREAS.md` (tarjeta «Ingreso neto»).
- **Impacto:** el KPI de ingreso sobrestima los ingresos en la tarifa (8 % o 19 %) frente a la contabilidad.
- **Solución:** que el dashboard y `sales.summary` muestren «Ventas con impuesto», «Impuesto» e «Ingreso (base)» desde `sale_tax_lines`, o reetiquetar el KPI.
- **Prueba:** venta INC de $899 → KPI de ingreso = 832,41.

#### ACC-2 · Venta vs. recaudo · OK (por diseño) · P3
- **Esperado:** si hay ventas a crédito, separar venta de recaudo.
- **Actual:** el asiento nace del pago (`SALE_PAYMENT`). `checkoutTotal` debe ser igual al pago aplicado: una venta = un pago completo. No hay venta a crédito ni pago parcial.
- **Evidencia:** `posting-rules.ts:78-85`; `B/payments/application/use-cases/register-sale-payment.ts:33`.
- **Impacto:** venta y recaudo coinciden siempre. No hay forma de registrar una venta pendiente de cobro.
- **Solución:** cuando exista crédito, contabilizar Dr 1305 en la venta y Cr 1305 en el recaudo.
- **Prueba:** test de que ninguna venta concluida queda sin pago ni asiento (salvo $0).

#### ACC-3 · Caja vs. ingreso · OK · P3
- **Esperado:** la apertura, los traslados y la base de caja no son ingreso.
- **Actual:**
  - La apertura desde tesorería es Dr 1105 / Cr 110510.
  - `MANUAL_IN`/`OUT` van a 110595 (en traslado). La diferencia de apertura va a 5315.
- **Evidencia:** `posting-rules.ts:196-288`.
- **Impacto:** ninguno.
- **Prueba:** ya cubierto por `accounting.integration.test.ts` (Caja contable == saldo esperado).

#### ACC-4 · Utilidad vs. flujo · FALLA · P1
- **Esperado:** P&G con ingreso, costo y gasto separado del flujo de caja.
- **Actual:**
  - No hay costo de ventas ni estado de resultados.
  - El reporte `financial.profit` no está implementado: cae en el `default` de `build()`, que lanza «Report not implemented».
  - El balance de comprobación existe, pero un P&G sin costo de ventas solo muestra ingreso menos gasto de caja.
- **Evidencia:** `B/reports/application/data/report-data.service.ts:150-177`; `B/reports/domain/catalog/report-catalog.ts:358`.
- **Impacto:** no se puede medir la utilidad; los ingresos se confunden con margen.
- **Solución:** implementar el costo de ventas (INV-8) y el P&G desde el diario agrupado por tipo de cuenta.
- **Prueba:** P&G del periodo = Σ INCOME − Σ COST − Σ EXPENSE del diario.

#### ACC-5 · Facturación vs. liquidación · NO EXISTE · P0
- **Esperado:** un documento fiscal (factura electrónica o documento equivalente POS) con CUFE/CUDE por venta, y liquidación de la pasarela.
- **Actual:**
  - `billing.invoices` está deshabilitado con `PENDING_NO_MODEL`.
  - El documento equivalente POS electrónico está en el backlog P0.
  - No hay liquidación de tarjetas: 1345 crece indefinidamente.
- **Evidencia:** `report-catalog.ts:322-333`; `SPEC-IMPUESTOS.md §4`; `TAREAS.md` («Liquidación de tarjetas… pendiente»).
- **Impacto:**
  - Cobrar INC o IVA sin documento soporte electrónico es un incumplimiento fiscal.
  - 1345 no refleja el saldo real por cobrar al adquirente.
- **Solución:** integrar con un proveedor tecnológico DIAN; agregar el flujo `CARD_SETTLEMENT` (Dr 1110, Dr 5305 / Cr 1345).
- **Prueba:** una venta genera un documento con CUDE; la liquidación deja 1345 = 0 para el lote.

#### ACC-6 · Costo de venta vs. gasto · NO EXISTE · P1
- **Esperado:** Dr 6135 / Cr 1435 al vender, y gastos en la clase 5.
- **Actual:**
  - Las cuentas 6135 y 1435 se siembran, pero no existe ningún concepto `COGS`/`INVENTORY` en `CONCEPTS` ni ninguna regla.
  - El gasto de caja (`EXPENSE`) va todo a 5195 sin subclasificar.
- **Evidencia:** `chart.ts:16-42, 59, 74`; `posting-rules.ts:196-208`.
- **Impacto:** margen bruto imposible; el inventario contable está siempre en 0.
- **Solución:** ver INV-8. Agregar categorías de gasto.
- **Prueba:** una venta con costo congelado genera la línea Dr 6135.

#### ACC-7 · Impuestos como pasivo · OK (v1) / PARCIAL (legado) · P2
- **Esperado:** el IVA en 2408, el INC en 2495 y las devoluciones revierten el pasivo.
- **Actual:**
  - Funciona para ventas con `taxEngineVersion ≥ 1`. Las devoluciones revierten desde `sale_refund_items`.
  - Las ventas sin versión no generan pasivo.
  - El INC de bolsas (`INC_BOLSA`, familia INC) se mezcla en 2495 con el INC de restaurantes.
  - `taxEnabled` es `false` por defecto: si no se activa, nada genera impuesto.
- **Evidencia:** `posting-rules.ts:41-58, 156-165`; `record-operations.ts:48-81`; en local, 2495 = 66,59 = `taxIncludedTotal`.
- **Impacto:** las ventas previas al motor tienen el ingreso sobrestimado. Las bolsas no se separan para el formulario 310.
- **Solución:** crear un concepto `TAX_PAYABLE_BAG`; agregar una alerta si una tienda RESPONSABLE vende con `taxEnabled=false`.
- **Prueba:** una venta con bolsa produce una línea de pasivo separada.

#### ACC-8 · IVA descontable y no recuperable · NO EXISTE · P1
- **Esperado:** cuenta 2408 débito (descontable) en compras, IVA no recuperable al costo, y prorrateo.
- **Actual:** no hay compras ni facturas de proveedor (caso 15). El catálogo marca `deductible`, pero solo como dato de venta.
- **Evidencia:** no existen tablas de compras; `L/types/bills.gql:141-156` es solo schema, sin resolvers; `chart.ts:16-42`.
- **Impacto:** el reporte fiscal solo muestra el IVA generado. El IVA a pagar está sobrestimado para los responsables de IVA.
- **Solución:** módulo de compras (INV-1) con concepto `TAX_RECEIVABLE_VAT` y costo + IVA no descontable.
- **Prueba:** una compra con IVA 19 % reduce el neto del `taxReport`.

#### ACC-9 · Impuestos en el costo · NO EXISTE · P2
- **Esperado:** el INC pagado (no descontable) y el IVA no recuperable forman parte del costo.
- **Actual:** no hay costo.
- **Evidencia:** igual que ACC-8.
- **Impacto:** el margen no puede incluir el impuesto no recuperable.
- **Solución:** que la compra calcule `unitCost` incluyendo el impuesto no descontable.
- **Prueba:** el costo unitario es igual a base + INC.

#### ACC-10 · Propinas (caso 9) · OK / PARCIAL · P2
- **Esperado:** la propina es pasivo (2380), nunca base gravable, y se paga a empleados.
- **Actual:**
  - Cr `TIPS_PAYABLE` 2380 al cobrar ✓, y no es base del impuesto (motor) ✓.
  - **No existe un movimiento de pago de propinas.** Pagarlas en efectivo usa `MANUAL_OUT` → 110595 (traslado) y deja 2380 sin cancelar.
- **Evidencia:** `posting-rules.ts:121, 196-208`; `A/container/finance/cash/index.tsx:35`.
- **Impacto:** el pasivo de propinas crece sin bajar. El retiro queda contabilizado como traslado.
- **Solución:** movimiento `TIP_PAYOUT` → Dr 2380 / Cr 1105.
- **Prueba:** pagar propinas deja 2380 = 0.

#### ACC-11 · Comisiones de pasarela (caso 10) · NO EXISTE · P1
- **Esperado:** Dr 5305 por la comisión al liquidar.
- **Actual:** la cuenta 5305 `CARD_FEES` se siembra, pero no tiene concepto ni regla. Las tarjetas y transferencias van a 1345 y no se liquidan.
- **Evidencia:** `chart.ts:76, 84-88`; `TAREAS.md` (pendiente).
- **Impacto:**
  - Gasto financiero omitido y utilidad sobrestimada.
  - 1345 está inflado (en local, 27.558).
- **Solución:** ver ACC-5.
- **Prueba:** un lote de $100.000 con 3 % de comisión queda Dr 1110 97.000, Dr 5305 3.000 / Cr 1345 100.000.

#### ACC-12 · Descuentos · PARCIAL · P3
- **Esperado:** descuento no condicionado restado de la base (art. 454 ET), y opcionalmente reportado aparte.
- **Actual:** el motor descuenta antes de calcular el impuesto ✓. Contablemente el ingreso queda neto: no hay una cuenta de descuentos, así que el bruto contable no es visible.
- **Evidencia:** `SPEC-IMPUESTOS.md §2`; `posting-rules.ts:96`.
- **Impacto:** menor: el bruto sale de `totalProductsPrice`, no del diario.
- **Solución:** opcional: línea 4175/530535 de descuentos si el contador la exige.
- **Prueba:** —

#### ACC-13 · Devoluciones · PARCIAL · P2
- **Esperado:** se reconocen en la fecha de confirmación; las pendientes como pasivo.
- **Actual:**
  - Una devolución `COMPLETED` hace Dr 4175 + Dr 2408/2495 / Cr caja, con fecha de confirmación (Bogotá) ✓.
  - Una devolución `PENDING_EXTERNAL` no tiene asiento ni pasivo (en local, $7.000).
  - 4175 tiene `normalSide=CREDIT` y aparece negativa en el balance.
- **Evidencia:** `posting-rules.ts:145-180`; `chart.ts:71`; base: `sale_refunds` T-18344145.
- **Impacto:** el pasivo por reembolsos comprometidos se omite. Presentación confusa.
- **Solución:** Dr 4175 / Cr 2810 (reembolso por pagar) al aprobar y cancelar al pagar; 4175 con `normalSide=DEBIT` (contra-ingreso).
- **Prueba:** una devolución pendiente genera el pasivo; al confirmar queda en 0.

#### ACC-14 · Anticipos · NO EXISTE · P2
- **Esperado:** abono → 2805; al facturar se aplica.
- **Actual:** la cuenta 2805 se siembra, pero no tiene concepto ni flujo (backlog P1 de la spec).
- **Evidencia:** `chart.ts:66`; `SPEC-IMPUESTOS.md §4`.
- **Impacto:** los abonos de mesa o los pedidos con anticipo no tienen dónde registrarse.
- **Solución:** flujo de anticipo.
- **Prueba:** —

#### ACC-15 · CxC · NO EXISTE · P2
- **Esperado:** venta a crédito → 1305.
- **Actual:** la cuenta 1305 se siembra sin concepto; toda venta exige pago completo.
- **Evidencia:** `chart.ts:58`; `posting-rules.ts:82-85`.
- **Impacto:** no hay crédito a clientes ni cartera.
- **Solución:** agregar el concepto `ACCOUNTS_RECEIVABLE`.
- **Prueba:** —

#### ACC-16 · CxP · FALLA · P1
- **Esperado:** compra → Cr 2205; pago → Dr 2205.
- **Actual:** solo existe `SUPPLIER_PAYMENT` → Dr 2205 / Cr 1105. Ninguna operación acredita 2205, así que el pasivo queda **con saldo deudor**.
- **Evidencia:** `posting-rules.ts:201-202`; `A/container/finance/cash/index.tsx:262`.
- **Impacto:** el balance muestra proveedores con saldo a favor y el pago a proveedor no queda ligado a una compra.
- **Solución:** módulo de compras o, mientras tanto, mapear `SUPPLIER_PAYMENT` a costo/gasto con soporte.
- **Prueba:** un pago sin compra previa debe rechazarse o pedir clasificación.

#### ACC-17 · Diferencias de caja · OK · P3
- **Esperado:** faltante o sobrante aprobado → 5315.
- **Actual:** se contabiliza al cierre (solo al finalizar) y en la apertura desde la sesión previa.
- **Evidencia:** `posting-rules.ts:263-315`.
- **Impacto:** ninguno. (Tope o alerta de montos atípicos: en local, 309.850.)
- **Solución:** umbral de aprobación por monto.
- **Prueba:** ya cubierto.

#### ACC-18 · Libro auxiliar · PARCIAL · P2
- **Esperado:** auxiliar por cuenta y tercero (NIT), con documento soporte.
- **Actual:**
  - El libro mayor tiene dimensiones `saleId`, `paymentId`, `sessionId`, `movementId`, `registerId`.
  - **No tiene tercero (NIT/cliente/proveedor)** ni centro de costo.
- **Evidencia:** columnas de `journal_entry_lines`; `B/accounting/application/accounting-queries.ts`.
- **Impacto:** no sirve como auxiliar por tercero para exógena ni retenciones.
- **Solución:** columna `thirdPartyId` en las líneas.
- **Prueba:** —

#### ACC-19 · Partida doble balanceada · OK · P3
- **Esperado:** Σ débitos = Σ créditos por asiento y en total.
- **Actual:** cuadre obligatorio por asiento, `CHECK` de una sola columna (débito o crédito) por línea, enteros en minor. En local la suma total cuadra.
- **Evidencia:** `journal.ts:66-67`; `accounting-schema.ts:20, 62`; base: 86.130.700 = 86.130.700.
- **Impacto:** ninguno.
- **Prueba:** ya cubierto.

#### ACC-20 · Reconstrucción · PARCIAL · P2
- **Esperado:** cualquier asiento se puede reconstruir desde la operación con el mismo hash; las tiendas con historial tienen asiento de apertura.
- **Actual:**
  - Idempotencia por `(sourceType, sourceId)` + hash ✓, y la regla usa el snapshot persistido ✓.
  - **No hay replay masivo ni apertura contable** para tiendas con historial previo (pendiente en TAREAS).
  - No hay cierre de periodo, así que un periodo cerrado se puede alterar con reversiones fechadas después.
  - Solo verificado en SQLite, no en Postgres.
- **Evidencia:** `ledger.ts:56-102, 147-150`; `TAREAS.md` Incremento 2.
- **Impacto:** las tiendas antiguas tienen el diario incompleto y el balance no representa la realidad.
- **Solución:** comando de replay por rango, asiento de apertura y bloqueo de periodo.
- **Prueba:** borrar el diario de una tienda de prueba → replay → mismo hash en cada asiento.

### Sección 16 — Compras, proveedores, inventario y costo de ventas

#### INV-1 · Compras y facturas de compra · NO EXISTE · P1
- **Esperado:** documento de compra con proveedor, número, fecha, líneas, costo e impuestos.
- **Actual:**
  - Ninguna tabla de compras en los tenants.
  - `bills.gql` y `suppliers.gql` declaran queries y mutations **sin resolvers** (schema muerto).
  - `purchases.list` está deshabilitado (`PENDING_NO_MODEL`).
  - Las «Entradas» del admin solo reutilizan `InventoryC`.
- **Evidencia:** `L/types/bills.gql:141-156`; `L/types/suppliers.gql:27-41`; `report-catalog.ts:286-297`; `A/app/inventory/entries/page.tsx`.
- **Impacto:** no hay costo, IVA descontable ni CxP. El schema expone operaciones que fallan.
- **Solución:** módulo `purchases`, y eliminar `bills.gql`/`suppliers.gql`.
- **Prueba:** una compra crea un RESTOCK con `unitCost`, un asiento Dr 1435 + Dr 2408 / Cr 2205.

#### INV-2 · Proveedores · PARCIAL · P2
- **Esperado:** maestro de terceros con NIT.
- **Actual:** el legado tiene `Providers` (`getAllProviders`, `registerProviders`), pero la tabla no existe en los tenants locales y no se liga a nada.
- **Evidencia:** `L/resolvers/Providers/providers.js:6-60`; `L/models/Providers/providers.js:11`.
- **Impacto:** el maestro está huérfano.
- **Solución:** unificar en un maestro de terceros.
- **Prueba:** —

#### INV-3 · Costo con y sin impuestos · NO EXISTE · P1
- **Esperado:** `unitCost` en base y con el impuesto no descontable.
- **Actual:** ni `product_models` ni `shopping_carts` ni `product_models_sold` tienen ninguna columna de costo. La búsqueda `cost|unitCost|averageCost` solo encuentra la cuenta 6135.
- **Evidencia:** esquema de `product_models`/`product_models_sold`; `chart.ts:74`.
- **Impacto:** margen imposible.
- **Solución:** `unitCost` en el producto y en el movimiento.
- **Prueba:** —

#### INV-4 · IVA descontable (caso 15) · NO EXISTE · P1
- **Esperado:** IVA de compras en 2408 débito y restado en el reporte fiscal.
- **Actual:** no existe.
- **Evidencia:** ver ACC-8.
- **Impacto:** el IVA a pagar está sobrestimado.
- **Solución:** ver INV-1.

#### INV-5 · Descuentos y devoluciones a proveedor · NO EXISTE · P2
- **Esperado:** nota crédito de proveedor y salida del kardex al costo.
- **Actual:** no existe; solo hay `ADJUST` con motivo.
- **Evidencia:** `B/stock/application/use-cases/adjust-inventory.usecase.ts:32-71`.
- **Impacto:** las devoluciones al proveedor quedan como ajuste sin valor.
- **Solución:** tipos `PURCHASE_RETURN`, `SUPPLIER_DISCOUNT`.

#### INV-6 · Fletes, mermas y vencidos · PARCIAL · P2
- **Esperado:** el flete se suma al costo; la merma y los vencidos salen a gasto con motivo.
- **Actual:**
  - No hay fletes.
  - Mermas y vencidos solo como `ADJUST` (motivo libre, sin tipo ni valor y sin asiento).
  - Kardex: tipos `RESERVE`, `RELEASE`, `DECREMENT`, `RESTOCK`, `ADJUST`.
- **Evidencia:** `B/stock/domain/ports/IProductRepository.ts:39`; `B/stock/domain/stock-movement.ts:8, 48-49`.
- **Impacto:** las pérdidas no se cuantifican.
- **Solución:** tipos `WASTE`/`EXPIRED` con costo → Dr gasto / Cr 1435.

#### INV-7 · Retiros, autoconsumo y transferencias · NO EXISTE · P2
- **Esperado:** autoconsumo al costo (y gravado si aplica); transferencia entre bodegas.
- **Actual:** existe `stock_locations` (tabla), pero no hay transferencias. No hay autoconsumo: la cortesía es venta en $0 con impuesto 0.
- **Evidencia:** tabla `stock_locations`; `SPEC-IMPUESTOS.md §3.1` (cortesía).
- **Impacto:** el consumo interno no queda registrado ni valorado.
- **Solución:** tipos `INTERNAL_USE`, `TRANSFER`.

#### INV-8 · Costo de ventas y método de valoración · NO EXISTE · P1
- **Esperado:** promedio ponderado (o PEPS) y Dr 6135 / Cr 1435 por venta.
- **Actual:** no hay método ni costo. TAREAS: «Costo de mercancía vendida (solo si hay costo histórico confiable; hoy no lo hay)».
- **Evidencia:** `TAREAS.md` Incremento 2.
- **Impacto:** sin utilidad bruta.
- **Solución:** promedio ponderado móvil en el RESTOCK de compra y asiento en `recordSaleCollection`.
- **Prueba:** comprar 10 a $100 y 10 a $200, vender 5 → 6135 = 750.

#### INV-9 · Recetas y materias primas · NO EXISTE · P1
- **Esperado:** un producto de restaurante descuenta insumos por receta.
- **Actual:** el stock es por producto terminado o extra. Sin BOM ni conversión de unidades.
- **Evidencia:** `B/stock/infrastructure/reservations/inventory-ledger.ts:130-131` (solo PRODUCT/EXTRA).
- **Impacto:** un restaurante (INC) no puede costear platos ni controlar insumos.
- **Solución:** tabla `recipes(productId, ingredientId, qty, unit)` y descuento por explosión.

#### INV-10 · Margen sin impuestos · NO EXISTE · P1
- **Esperado:** margen = base − costo (sin impuesto).
- **Actual:** no hay costo. Los reportes por producto usan el ingreso con impuesto.
- **Evidencia:** `report-data.service.ts:381-400`.
- **Impacto:** no hay rentabilidad por producto.
- **Solución:** después de INV-3 y INV-8.

#### INV-11 · Costo congelado por venta · NO EXISTE · P1
- **Esperado:** `unitCost` en el snapshot de la línea vendida.
- **Actual:** el snapshot congela precio e impuesto (`taxBase`, `taxAmount`), pero no el costo.
- **Evidencia:** columnas de `product_models_sold`.
- **Impacto:** costos históricos irreproducibles.
- **Solución:** `unitCostMinor` en `product_models_sold`/`shopping_carts`.

#### INV-12 · Kardex conciliable · FALLA · P1
- **Esperado:** stock actual = Σ movimientos desde un saldo inicial.
- **Actual:** **23 de 23** productos gestionados descuadran (`stock` ≠ Σ `delta`). El stock inicial al crear el producto no se registra (solo 7 filas con `meta.initial`). Hay saldos de kardex negativos (−1, −3) con stock 0.
- **Evidencia:** consulta en la base; `stock-movement.ts:49`; `B/stock/infrastructure/repositories/sequelize.controller.repository.ts:85-105, 498-500`.
- **Impacto:** el kardex no sirve como auditoría ni para valorar inventario.
- **Solución:** RESTOCK `initial` obligatorio al crear o activar `manageStock`, migración de saldo de apertura y job de conciliación.
- **Prueba:** test de invariante `stock == Σ delta` tras cada operación.

#### INV-13 · Stock físico, disponible, reservado, comprometido y vendido · PARCIAL · P2
- **Esperado:** disponible = físico − reservado; comprometido = reservas activas de mesa; vendido = DECREMENT.
- **Actual:**
  - `inventory_reservations` (ACTIVE 4, CONSUMED 12, RELEASED 73) con `consumedQty`/`releasedQty`.
  - La disponibilidad tiene su propio resolver.
  - La cancelación sin cobro con líneas falla (`CANCELLATION_UNPAID_INVENTORY_UNVERIFIED`): no libera reservas.
  - El físico no se distingue de `stock` (no hay conteo físico).
- **Evidencia:** `B/stock/domain/inventory-reservation.ts`; `B/stock/interfaces/graphql/resolvers/inventory-availability.resolver.ts`; `TAREAS.md:59`.
- **Impacto:** reservas huérfanas bloquean disponibilidad.
- **Solución:** integrar la liberación en la cancelación y agregar el conteo físico como documento.

### Sección 17 — Reportes financieros y tributarios

#### Inventario de fuentes

| Fuente | Tipo | Base de fecha | Resta devoluciones | Estado |
|---|---|---|---|---|
| `getTodaySales` / `getSalesAmountToday` / `getSalesIndicators` (`B/sales/interfaces/graphql/resolvers/sales.resolver.ts:113-131`) | GraphQL | `createdAt` en el día del negocio (`normalizeDashboardFilter`, Bogotá) | Sí (`COMPLETED`, por `confirmedAt`) | OK |
| Dashboard comercial (`B/dashboard_commercial/infrastructure/repositories/sequelize.dashboard.repository.ts:139-221, 366-530`) | GraphQL | Bogotá | Sí | OK. El KPI de ingreso incluye impuesto (ACC-1) |
| `getAllSalesStore` (módulo, `B/status_order/.../order.resolver.ts:535-570`) | GraphQL | `fromDate`/`toDate` con zona obligatoria | No (detalle) | OK. Choca de nombre con el legado |
| Legado `getAllSalesStore` / `getAllSalesStoreTotal` / `getAllSalesStoreStatistic` (`L/resolvers/users/foodorder.js:31-140`) | GraphQL | `pDatCre` (no existe en la tabla), sin fecha en Total | No | FALLA |
| Legado `getReportDay` / `getReportBydateRange` (`L/resolvers/reports/index.resolver.js:12-130`) | GraphQL | `DateRange` del servidor, `pSState:4` | No | FALLA |
| `sales.summary` | XLSX/CSV | Bogotá | Sí | OK |
| `sales.detail` | XLSX/CSV | Bogotá | No | No suma igual que el summary |
| `sales.byDay` | XLSX/CSV | **Día UTC** (`SUBSTR(createdAt,1,10)`) | No | FALLA |
| `sales.byPaymentMethod` | XLSX/CSV | Bogotá, `o.payId` | No | PARCIAL |
| `sales.byProduct` / `topProducts` | XLSX/CSV | Bogotá | Sí (líneas devueltas) | OK |
| `sales.cancelled` | XLSX/CSV | Bogotá | — | OK |
| `products.*` / `inventory.current` / `inventory.movements` | XLSX/CSV | — | — | Sin valorización |
| `financial.taxes` / query `taxReport` (`B/taxes/infrastructure/tax-report.query.ts:44-110`) | GraphQL + XLSX/CSV | Días civiles de Bogotá; venta por `createdAt`, devolución por `confirmedAt` | Sí | Auxiliar |
| `purchases.list`, `cash.summary`, `expenses.list`, `billing.invoices` | — | — | — | Deshabilitados (`PENDING_NO_MODEL`) |
| `financial.profit` | — | — | — | No implementado |
| Diario, mayor y balance (`A/container/finance/accounting/*`) | GraphQL | `accountingDate` en Bogotá | Sí | OK |
| PDF | Solo recibo y orden (`A/container/orders/utils/exportOrderPdf.ts`) | — | — | No hay PDF de reportes |

#### Métricas

| Métrica | ¿Se puede obtener? | Desde dónde |
|---|---|---|
| Ventas brutas (antes de descuento) | Sí | `sales.summary` (`totalProductsPrice`), dashboard «Ventas brutas» |
| Descuentos | Sí | `sales.summary`, `sales.detail` |
| Ventas netas (con impuesto) | Sí | Dashboard, `getSalesAmountToday`, `sales.summary` |
| Ingreso sin impuestos (base) | Parcial | Diario 4135 o `taxReport` (solo ventas v1). No sale en dashboard ni reportes de ventas |
| Impuestos por tarifa | Sí (v1) | `taxReport`, `financial.taxes`, diario 2408/2495 |
| Devoluciones | Sí | Dashboard, `sales.summary`, `taxReport`, diario 4175 |
| Cancelaciones | Sí | `sales.cancelled`, `/finance/cancellations` |
| Propinas | Parcial | `sales.summary`/`sales.detail` (`tip`), diario 2380. No hay reporte de pago de propinas |
| Domicilios propio / tercero | Parcial | Diario 4235/2335. No sale en reportes de ventas |
| Recaudo por medio de pago | Parcial | `sales.byPaymentMethod` (por `payId` de cabecera); conciliación de caja `byPayment` (por `sale_payments`, fuente correcta) |
| Caja (esperado / contado / diferencia) | Sí en pantalla | `/finance/cash`; reporte `cash.summary` deshabilitado |
| Ticket promedio / número de ventas | Sí | Dashboard / indicadores |
| Por categoría, por producto, top | Sí | Dashboard y `sales.byProduct` (restan devoluciones) |
| Por día / hora | Por día sí (con FALLA de zona horaria, ver RPT-5); por hora en la tendencia del dashboard | `sales.byDay`, `getSalesTrend` |
| Costo de ventas, margen, utilidad | No | INV-8, ACC-4 |
| Compras, IVA descontable, gastos por categoría | No | Gasto solo como movimiento de caja 5195 |
| Inventario valorizado | No | Solo unidades |

#### RPT-1 · ¿«Hoy» coincide con el detalle? · OK (módulo) / FALLA (legado) · P2
- **Esperado:** el total de hoy del dashboard es igual a la suma del detalle de hoy.
- **Actual:**
  - Base: hoy (01-12 en Bogotá) el dashboard da 0 y el detalle por Bogotá también.
  - El legado `getAllSalesStoreTotal` no filtra fecha y filtra `pSState=4`, que nunca se cumple (todas tienen 1), así que devuelve 0.
  - `getAllSalesStoreStatistic` usa `pDatCre`, columna inexistente: error tragado.
- **Evidencia:** `sales.resolver.ts:113-123`; `sequelize-sales-facts.repository.ts:118-155`; `L/resolvers/users/foodorder.js:79-140`.
- **Impacto:** cualquier consumidor del legado ve 0 o un error. `useReport` de pkg-hook todavía lo consulta.
- **Solución:** eliminar las queries legadas (`foodorder.js` Total/Statistic, `reports/index.resolver.js`) y los hooks de pkg-hook.
- **Prueba:** test que compare `getSalesAmountToday` con Σ del detalle del mismo rango.

#### RPT-2 · ¿Se excluyen las ventas no perfeccionadas? · OK · P3
- **Esperado:** solo cuentan las concluidas (`state=4`), no las pendientes ni las rechazadas.
- **Actual:** el módulo, los reportes y `taxReport` filtran `order_status_types.state = 4`. Las ventas por cobrar de mesa no se registran hasta el pago.
- **Evidencia:** `report-data.service.ts:54, 231`; `tax-report.query.ts:53`.
- **Impacto:** ninguno.

#### RPT-3 · ¿Las devoluciones caen en el periodo correcto? · OK (resumen) / FALLA (detalle) · P2
- **Esperado:** se imputan por `confirmedAt` y se restan en todos los reportes de monto.
- **Actual:**
  - El dashboard, `sales.summary`, `byProduct` y `taxReport` restan por `confirmedAt` ✓.
  - `sales.detail`, `sales.byDay` y `sales.byPaymentMethod` **no restan**: Σ detalle ≠ summary cuando hay devoluciones (en local, 7.000).
- **Evidencia:** `report-data.service.ts:267-297, 322-362` vs. `:240-260`.
- **Impacto:** el mismo periodo da cifras distintas según el reporte.
- **Solución:** filas negativas de devolución en detail, byDay y byPaymentMethod, o al menos una nota y una columna «devuelto».
- **Prueba:** Σ(`sales.byDay`) = neto de `sales.summary`.

#### RPT-4 · Reproducibilidad · PARCIAL · P2
- **Esperado:** el mismo rango produce el mismo resultado siempre; las ventas son inmutables.
- **Actual:**
  - Venta y snapshot fiscal inmutables, y diario inmutable ✓.
  - Los reportes leen tablas operativas vivas (estado de la orden y categoría actual como respaldo, `catCat`).
  - Una devolución tardía cambia el «periodo de comparación» (está mitigado con «read as it closed»).
  - No hay cierre de periodo.
- **Evidencia:** `sequelize.dashboard.repository.ts:386-387, 518-521`.
- **Impacto:** un reporte histórico puede variar.
- **Solución:** cierre mensual con snapshot de agregados.

#### RPT-5 · Zona horaria y límites de fecha · FALLA · P1
- **Esperado:** todos los cortes por día civil en America/Bogota con rangos semiabiertos `[start, end)`.
- **Actual:**
  - `sales.byDay` agrupa por `SUBSTR(createdAt, 1, 10)`, que es el **día UTC**, aunque la nota dice «zona horaria X».
  - Base: UTC da 30-nov 19 / 143.558 y 01-dic 3 / 899. Bogotá da 29-nov 4 / 28.000 y 30-nov 18 / 116.457.
  - T-51033020 tiene asiento 30-nov, pero en `byDay` cae el 01-dic.
  - El módulo de ventas, el dashboard, `taxReport` y la contabilidad usan Bogotá ✓.
  - El legado `getAllSalesStore`/`Statistic` concatena `' 23:59:59'` sin zona.
- **Evidencia:** `report-data.service.ts:322-343`; `L/resolvers/users/foodorder.js:61, 124`.
- **Impacto:** ventas entre las 19:00 y las 24:00 en Bogotá (horario pico de restaurante) aparecen en el día siguiente.
- **Solución:** agrupar con un desplazamiento de zona (`date(createdAt, '-5 hours')` o bucketing en JS con `Intl`) como hace la tendencia.
- **Prueba:** una venta a las 23:30 en Bogotá → `byDay` con el mismo día que el asiento.

#### RPT-6 · Cambios de mes y de año · FALLA · P1
- **Esperado:** el 31-dic a las 21:00 en Bogotá pertenece a diciembre y al año en curso.
- **Actual:** por RPT-5, `sales.byDay` lo pone el 1-ene. Si se usa para el cierre mensual o anual, mueve ingresos de periodo fiscal. El diario y `taxReport` lo hacen bien, así que **los reportes no cuadran con la contabilidad en el cambio de periodo**.
- **Evidencia:** igual que RPT-5.
- **Impacto:** descuadre entre periodos, mensual o anual.
- **Solución:** igual que RPT-5.
- **Prueba:** fixture del 31-dic a las 21:00 en Bogotá.

#### RPT-7 · ¿Excel, CSV, PDF y GraphQL coinciden? · PARCIAL · P2
- **Esperado:** el mismo dataset en todos los formatos.
- **Actual:**
  - XLSX y CSV salen del mismo `build()` ✓.
  - **No hay PDF de reportes** (solo recibo y orden).
  - El GraphQL de dashboard y summary resta devoluciones; los exportables detail, byDay y byPaymentMethod no.
  - `taxReport` (GraphQL) y `financial.taxes` usan la misma función ✓.
- **Evidencia:** `report-catalog.ts:23`; `A/container/reports/AnalyticsExport/reports.types.ts:12`; `report-data.service.ts:186-198`.
- **Impacto:** cifras distintas entre pantalla y exportable.
- **Solución:** ver RPT-3.
- **Prueba:** test de igualdad: Σ export = KPI.

#### RPT-8 · ¿Duplicados por joins (varias filas en `sale_tax_lines` o varios pagos)? · OK / PARCIAL · P2
- **Esperado:** no duplicar cabeceras al unir con detalle.
- **Actual:**
  - Los reportes de ventas no unen con `sale_tax_lines` ni con `sale_payments`.
  - `taxReport` agrega `sale_tax_lines` con `COUNT(DISTINCT saleId)` ✓.
  - Las uniones con `product_models_sold` son 1:1 (PK `pId` por línea vendida; local 35/35) ✓.
  - `byPaymentMethod` atribuye por `orders_statuses.payId` (un medio por venta). Hoy hay un solo pago por venta (ACC-2); si se permite pago mixto, la atribución será incorrecta.
- **Evidencia:** `tax-report.query.ts:45-56`; `report-data.service.ts:347-362`; `sequelize.dashboard.repository.ts:579-588`.
- **Impacto:** el riesgo es latente: con pagos divididos.
- **Solución:** que `byPaymentMethod` agrupe `sale_payments` (`CONFIRMED`, neto de REFUND).
- **Prueba:** venta 50/50 efectivo/tarjeta → dos filas.

#### RPT-9 · Escalabilidad · PARCIAL · P2
- **Esperado:** agregación en SQL con índices por `(idStore, createdAt)` y `confirmedAt`, y exportes asíncronos.
- **Actual:**
  - Exportes en cola (`report-queue.service.ts`) ✓.
  - El dashboard trae los eventos de venta y devolución a memoria (`loadRevenueEvents`) y agrega en JS.
  - `cohort()` hace una subconsulta correlacionada sobre `shopping_carts` por venta.
  - Los montos se agregan sobre DECIMAL convertidos con `ROUND(100*…)` (D-01, columnas *Minor, pendiente).
- **Evidencia:** `sequelize.dashboard.repository.ts:213-221`; `sequelize-sales-facts.repository.ts:76-81`; `TAREAS.md:80`.
- **Impacto:** con rangos anuales y muchas ventas, latencia y memoria.
- **Solución:** agregados SQL con `GROUP BY` e índices compuestos; D-01.
- **Prueba:** benchmark con 100 mil ventas.

#### RPT-10 · Trazabilidad · PARCIAL · P2
- **Esperado:** de cada cifra se puede llegar a la venta, el pago y el asiento.
- **Actual:** las líneas del diario tienen `saleId`, `paymentId`, `sessionId` y `movementId` ✓, pero los reportes de venta no muestran el número de asiento. `taxReport` no lista las ventas que componen cada tarifa.
- **Evidencia:** columnas de `journal_entry_lines`.
- **Impacto:** auditar exige SQL.
- **Solución:** drill-down de tarifa → ventas → asiento.

#### RPT-11 · ¿El reporte fiscal (`taxReport`) sirve para declarar? · AUXILIAR · P1
- **Esperado:** soporte suficiente para el formulario 300 (IVA, bimestral o cuatrimestral) y el 310 (INC).
- **Actual:** **Es auxiliar.** No sirve para declarar por sí solo, por estas razones:
  1. Solo incluye ventas con `taxEngineVersion ≥ 1` (las previas quedan fuera).
  2. No tiene IVA descontable (no hay compras), así que el 300 queda incompleto.
  3. No tiene documentos electrónicos (factura o POS con CUDE): la DIAN cruza contra facturación electrónica.
  4. Imputa la venta por `orders_statuses.createdAt` y el diario por `payment.confirmedAt`. Hoy coinciden (pago síncrono), pero no hay conciliación automática con 2408/2495.
  5. Mezcla bolsas con INC de consumo en la familia (los totales por familia suman `INC_BOLSA` con `INC_8`).
  6. No tiene retenciones (reteIVA, reteICA).
  7. El periodo es libre: no hay bimestre o cuatrimestre ni cierre.
  8. La propia UI advierte `refundsIncluded=false` cuando aplica.
  
  Sí cuadra con el diario en local: 66,59 = 2495.
- **Evidencia:** `tax-report.query.ts:1-20, 44-110`; `B/taxes/domain/tax-report.ts:30-35`; `A/container/finance/taxes/index.tsx:115`; `SPEC-IMPUESTOS.md §4-5`.
- **Impacto:** si el usuario lo usa como declaración, omite el descontable y las ventas antiguas.
- **Solución:** etiquetarlo «Auxiliar de impuestos generados»; conciliar contra saldos 2408/2495 del diario; separar `INC_BOLSA`; agregar periodos fiscales; integrar el descontable.
- **Prueba:** Σ `netTax` del periodo = movimiento neto de 2408 + 2495 en el diario.

#### RPT-12 · Legado `src/api` que calcula montos por separado · FALLA · P2
- **Esperado:** una sola fuente de verdad (`SalesIndicators`).
- **Actual:**
  - `getAllSalesStoreTotal` hace `SUM(COALESCE(netTotal, totalProductsPrice))` con `pSState=4`, sin fecha ni devoluciones, y en error devuelve 0 en silencio.
  - `getReportDay`/`getReportBydateRange` usan `pSState:4`.
  - `getAllSalesStore` está registrado dos veces (legado y módulo): cuál gana depende del orden de merge.
  - `bills.gql`/`suppliers.gql` no tienen resolver.
- **Evidencia:** `L/resolvers/users/foodorder.js:79-115, 166-170`; `L/resolvers/reports/index.resolver.js:12-30, 86-103`; `L/types/storepedidos.gql:147-149`.
- **Impacto:** resultados en 0 o con error, y riesgo de que un consumidor nuevo los use.
- **Solución:** retirar las queries legadas y dejar los alias apuntando al caso de uso del módulo.
- **Prueba:** test de schema: ningún `Query` sin resolver; nombres únicos.

## Resumen de gravedad

Total: 45 filas (20 ACC, 13 INV, 12 RPT).

| Gravedad | Cantidad | Hallazgos |
|---|---|---|
| P0 | 1 | ACC-5 |
| P1 | 17 | ACC-1, ACC-4, ACC-6, ACC-8, ACC-11, ACC-16, INV-1, INV-3, INV-4, INV-8, INV-9, INV-10, INV-11, INV-12, RPT-5, RPT-6, RPT-11 |
| P2 | 21 | ACC-7, ACC-9, ACC-10, ACC-13, ACC-14, ACC-15, ACC-18, ACC-20, INV-2, INV-5, INV-6, INV-7, INV-13, RPT-1, RPT-3, RPT-4, RPT-7, RPT-8, RPT-9, RPT-10, RPT-12 |
| P3 | 6 | ACC-2, ACC-3, ACC-12, ACC-17, ACC-19, RPT-2 |
