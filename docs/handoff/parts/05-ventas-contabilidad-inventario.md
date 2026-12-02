## Parte VII — Flujo completo de ventas

Convenciones de esta parte:
- Rutas relativas a `front-back-server/src/modules/` salvo prefijo: `HOOK/` = `pkg-hook/src/hooks/useSales/`, `ADMIN/` = `front-admin-storev2/src/container/`, `SHARED/` = `front-back-server/src/shared/`.
- Importes en COP. Internamente la caja, los pagos y el diario guardan **minor** (centavos, BIGINT, `1 COP = 100 minor`); la cabecera `orders_statuses` guarda DECIMAL.
- "TX" = dentro de la transacción de la venta (`deps.runInTransaction`); "post-commit" = después del commit.
- Nada de esta parte se ejecutó de nuevo al redactarla. La última corrida verde es la del orquestador (2026-12-01: back 202 suites / 1.684 tests, pkg-hook 344, admin 547), siempre sobre SQLite. **PostgreSQL nunca se ejecutó.**

### 22. Venta de punta a punta

#### 22.1 Mapa de capas

| Capa | Pieza | `archivo:línea` | Responsabilidad |
|---|---|---|---|
| UI | Pantalla de venta | `ADMIN/orders/create/index.tsx:412-413` (`useSales({ automaticCashChange: true, … })`), `:749` (`handleSubmit`), `:1218` (`code: null`: la referencia la genera el hook) | Carrito, cliente, mesa, domicilio, propina |
| UI | Modal de cobro | `ADMIN/orders/create/ModalSales/index.jsx:62` (`referenceIssue`), `:63` (`canSubmit`), `:64` (`blocker`), `:67-71` (submit con `running` ref), `:121` (sección propina), `:124-127` (campo de referencia), `:143` (botón "Confirmar venta") | Bloquea el submit si falta referencia, si hay `pendingRecovery`, si `cashCheckout.canSubmit` es falso o si la vista previa no está lista |
| Hook | `useSales` | `HOOK/index.ts:174-177` (`clearCashReceived` ya no borra la referencia, RT-04-01), `:310` (mutation sin caja), `:351` (`REGISTER_SALE_WITH_CASH`), `:352` (`saleSubmissionLock`), `:939` (`readMarker` de `sessionStorage`), `:1248` (`toSaleLineInput`), `:1393` (`paymentGate`), `:1445-1453` (`storeMarker`/borrado del marcador), `:1483-1510` (`executeControlledSale` + `classifySaleResponse`), `:1655-1720` (arma `submittedVariables`, `toExtraInput`, ruta controlada) | Proyección estricta del input, marcador de reintento, compuerta de pago |
| Hook | Helpers | `HOOK/helpers/cash-sale-attempt.ts:12` (`REFERENCE_REQUIRED_KINDS`), `:16-42` (`buildPaymentAttempt`), `:39-40` (referencia obligatoria), `:43-52` (`paymentVariables`, `idempotencyKey: payment:${reference}`), `:53-67` (`readMarker`), `:68-73` (`assertPaymentEvidence`), `:74+` (`classifySaleResponse`); `HOOK/helpers/checkout-readiness.ts:71-76` (`paymentGate`), `:92-94` (`authorizationReferenceIssue`); `HOOK/helpers/extra-input.utils.ts:51` (`toExtraInput`), `:69` (`toSaleLineInput`) | Validación cliente, lista blanca (RT-08-01) |
| GraphQL | `registerSalesStore` | `status_order/interfaces/graphql/mutations/schema.gql:12-45` (args), `status_order/interfaces/graphql/resolvers/order.resolver.ts:605-680` | Tenant de la sesión, actor de caja, permisos, publicación post-commit |
| Fábrica | `RegisterSaleFactory` | `status_order/main/factories/register-sale.factory.ts:184` (`TENANT_SCHEMA_OUTDATED`) | Corta antes del caso de uso si el tenant no migró |
| Caso de uso | `RegisterSaleUseCase.execute` | `status_order/application/register-sale/register-sale.usecase.ts:89-418` | Toda la venta en una TX |
| Precio | `calculateSalePricing`, `assertSoldRows`, `verifySalePricing` | `status_order/application/sale-pricing.ts:6-30`, `:39-62`, `:65-72` | Motor `exact-cart-totals` (`computeCartTotals`, `computePersistedSaleTotals`) |
| Política | `sale-pricing-policy.ts` | `:8-14` (`SaleValidationError`), `:17-32` (`cents`/`money`), `:34-42` (descuento), `:45-47` (`SALE_DISCOUNT_FORBIDDEN`, umbral 10), `:68-80` (`assertDiscountAuthority`), `:96-100` (`PricingMismatchError`) | Validación de dinero en la frontera |
| Pago | `SalePaymentRegistration` | `status_order/application/sale-payment-registration.ts:48` (`SPLIT_PAYMENTS.enabled=false`), `:60-71`, `:80` (`findVerifiedReplay`), `:104-113` (`prepare`), `:115-133` (`authorize`), `:135-147` (`record`) | Autoriza el medio y registra el cobro dentro de la TX |
| Pago | `register-sale-payment.ts` | `payments/application/use-cases/register-sale-payment.ts:17-26` (`preparePayment`), `:27-33` (`recordPayment`), `:39-49` (`recordSplitPayments`), `:50-60` (`insertPayment`) | `sale_payments`, `SALE_CASH`, asiento |
| Contabilidad | `recordSaleCollection` | `accounting/application/record-operations.ts:25-30`, `:50-74` (`loadSaleTaxFacts`) | Asiento `SALE_PAYMENT` |
| Stock | `decrementStock` | `stock/service/index.ts:102-140` | `DECREMENT` en kardex, valida disponible = físico − reservado |

Tablas escritas por una venta: `product_models` (stock), `products_extras` (stock), `stock_history`, `shopping_carts`, `sale_extras`/opcionales, `product_models_sold` (snapshot fiscal por línea), `orders_statuses` (cabecera), `sale_tax_lines`, `sale_deliveries` (si hay domicilio), `table_sessions`/`table_session_items`/`table_session_events`, `pending_sales`, `inventory_reservations`, `outbox_events`, `sale_payments`, `cash_movements`, `cash_sessions` (saldo esperado), `journal_entries`, `journal_entry_lines`, `accounting_counters`, `accounting_mappings` (solo lock).

#### 22.2 Argumentos de `registerSalesStore`

`schema.gql:12-45`: `input: [IShoppingCart]`, `id` (cliente), `tableId`, `tableSessionId`, `expectedTableSessionVersion`, `pendingSaleId`, `discount: DiscountInput {type, value}`, `idStore` (ignorado: el tenant sale de la sesión, `order.resolver.ts:621-622`), `pCodeRef` (referencia única de la venta), `change`, `shoppingCartRefCode`, `payId`, `pickUp`, `totalProductsPrice` (neto de mercancía que calculó el POS: aserción, nunca fuente de precio, `sale-pricing.ts:17-20`), `valueDelivery`, `tip`, `delivery: QuoteSaleDeliveryInput`, `expectedCheckoutTotal`, `idSubArray`, `cashSessionId`, `paymentInput: SalePaymentInput {methodId, amountApplied, cashTendered, expectedChange, idempotencyKey, confirmed, cashRoundDown?, authorizationReference?}`, `paymentInputs` (mixto).

Variables que arma el hook (`HOOK/index.ts:1655-1720`): `input` proyectado con `toSaleLineInput`/`toExtraInput`/`toOptionalInput` (lista blanca: el catálogo trae `reservedStock`/`availableStock` y GraphQL rechazaría la venta completa, RT-08-01), `pCodeRef: code`, `shoppingCartRefCode: REF-<36>`, `tip`, `discount`, `totalProductsPrice: withTaxAdded(audit.net)`, `delivery`/`expectedCheckoutTotal` si hay domicilio; con caja controlada añade `paymentVariables(marker)` (`cashSessionId`, `paymentInput` con `idempotencyKey = payment:<pCodeRef>`).

#### 22.3 Secuencia general (venta directa con caja)

```mermaid
sequenceDiagram
  autonumber
  participant UI as ModalSales
  participant H as useSales
  participant R as order.resolver
  participant F as RegisterSaleFactory
  participant U as RegisterSaleUseCase
  participant DB as BD del tenant
  participant PS as pubsub y outbox
  UI->>H: Confirmar venta (canSubmit)
  H->>H: paymentGate, buildPaymentAttempt, storeMarker en sessionStorage
  H->>R: registerSalesStore(variables + paymentVariables)
  R->>R: validateUserSession, cashEnabled, authorizedCash collect
  R->>F: crear caso de uso
  F-->>R: TENANT_SCHEMA_OUTDATED si el tenant no migró
  R->>U: execute(command, actor con canApproveDiscount)
  U->>U: validaciones previas, mesa sin cortesía ni descuento, assertDiscountAuthority sin elegible
  U->>DB: findVerifiedReplay (lectura, fuera de TX)
  rect rgb(235,245,255)
  Note over U,DB: TX única
  U->>DB: lockProducts ordenado, lockExtras ordenado
  U->>DB: payment.prepare: lockSession, idempotencia, lock payment_methods, PAY-5
  U->>DB: mesa consume / pendiente complete (si aplica)
  U->>DB: delivery.quote (si aplica)
  U->>DB: por línea: getProduct, resolveLineTax, decrementProduct y extras, createLine, extras, opcionales
  U->>U: calculateSalePricing (motor), assertDiscountAuthority con elegible, tope de propina
  U->>DB: recordLineTaxes (product_models_sold)
  U->>DB: readSoldRows, assertSoldRows, verifySalePricing
  U->>DB: orders.create (cabecera, UNIQUE pCodeRef)
  U->>DB: recordSaleTaxLines (sale_tax_lines), recordDelivery
  U->>DB: tableSessions.settle (si mesa)
  U->>DB: recordPayment: sale_payments, cash_movements SALE_CASH, journal SALE_PAYMENT
  U->>DB: outbox_events INVENTORY_AVAILABILITY_CHANGED (desde el ledger)
  end
  U->>PS: publishSale (scheduleInventoryFlush + newStoreOrder)
  U->>PS: publishTableSale (si mesa)
  R->>PS: publishPendingSalesActivity COMPLETED (si pendiente)
  R-->>H: ResponseSalesStore
  H->>H: classifySaleResponse CONFIRMED, REJECTED o UNKNOWN
```

#### 22.4 Paso a paso con `archivo:línea`

| # | Paso | Dónde | TX | Error típico |
|---|---|---|---|---|
| 1 | Volcado de args a `debug/registerSalesStore-args.json` solo en `NODE_ENV=development` | `order.resolver.ts:607-617` | No | Nunca bloquea (ver H-22-01) |
| 2 | Tenant desde la sesión; `cashEnabled(idStore)` | `order.resolver.ts:621-624` | No | `Store not found` |
| 3 | Actor de caja con permiso `collect` y mismo comercio | `order.resolver.ts:630-635` | No | `CashError FORBIDDEN` |
| 4 | Compuerta de migraciones | `register-sale.factory.ts:184`; `SHARED/infrastructure/db/sequelize/migrations/tenant-runner.ts:30` | No | `TENANT_SCHEMA_OUTDATED` (marca en memoria por proceso) |
| 5 | `canApproveDiscount(context.access, idStore)` (D-12) | `order.resolver.ts:652-654` | No | — |
| 6 | Validaciones sin escritura: tienda, input, `pCodeRef`, `shoppingCartRefCode`, propina válida | `register-sale.usecase.ts:116-124` | No | `tip.invalid` |
| 7 | Mesa: exige `tableId`, rechaza cortesías y descuentos | `:125-136` | No | `table.session.free_line`, `table.session.discount` |
| 8 | Con caja: `createPayment` y replay verificado; sin caja: pedido con mismo `pCodeRef` = respuesta existente | `:139-150`, `verifyReplay :103-113` | No (lectura) | `IDEMPOTENCY_CONFLICT` |
| 9 | `prepareLines` (`positiveQuantity`) | `:158`; `sale-pricing-policy.ts:82-87` | No | `SaleValidationError` |
| 10 | D-12 previo: cortesía o `PERCENT` > umbral sin `orders.approve` | `:160-171`; `sale-pricing-policy.ts:68-80` | No | `SALE_DISCOUNT_FORBIDDEN` |
| 11 | Abre TX; lock de productos ordenados por `pId` y de extras ordenados | `:176-184` | Sí | — |
| 12 | `payment.prepare(tx)`: `lockSession`, sesión abierta y del mismo operador, `idempotencyKey` sin usar, lock de `payment_methods`, medio activo y clasificado, referencia PAY-5 | `sale-payment-registration.ts:104-113`; `register-sale-payment.ts:17-26` | Sí | `SESSION_OPERATOR_MISMATCH`, `IDEMPOTENCY_CONFLICT`, `PAYMENT_KIND_UNKNOWN`, `PAYMENT_REFERENCE_REQUIRED`, `PAYMENT_METHOD_NOT_ALLOWED` |
| 13 | Mesa: `findActive`, `consume` (cierra reservas de la cuenta antes del descuento de stock), `groupName`; venta directa en mesa con cuenta abierta → rechazo | `register-sale.usecase.ts:187-201` | Sí | `table.invalid`, `table.session.open` |
| 14 | Pendiente: `PendingSalesService.complete` (lock + CAS + `consumeSession`) | `:205-209`; `pending_sales/application/pending-sales.service.ts:310-335` | Sí | `pendingSale.NOT_FOUND/CLOSED/FORBIDDEN` |
| 15 | Domicilio: `validateQuote`, `quote(tx)`, `assertClientMoney(posCharge)` | `:210-219` | Sí | "Selecciona la modalidad de entrega" |
| 16 | Perfil fiscal una vez por venta (`taxAt = new Date()`) | `:221-225` | Sí (lectura sin lock) | — |
| 17 | Por línea: precio del catálogo bloqueado, `resolveLineTax` (o `NO_GRAVADO` marcado `UNCLASSIFIED`, D-13), reglas de opcionales, `decrementProduct`/`decrementExtra`, `createLine`, extras vendidos con `exPid` nuevo, opcionales | `:226-287` (decremento `:251-252`) | Sí | `InsufficientStockError` → `stock.insufficient`; `TaxResolutionError` |
| 18 | `calculateSalePricing` (motor, `pricingMode:'pos'`, `fractionPolicy:'half-up'`) y aserción del neto del POS | `:289-295`; `sale-pricing.ts:6-30` | Sí | `PricingMismatchError` → `pricing.mismatch`; `Missing checkout totalProductsPrice` |
| 19 | D-12 con elegible del servidor (AMOUNT como % de `discountableSubtotal`) | `:296-298` | Sí | `SALE_DISCOUNT_FORBIDDEN` |
| 20 | Tope de propina `tip ≤ netTotal` | `:299-303` | Sí | `tip.exceeds_net` |
| 21 | Domicilio: `expectedCheckoutTotal` | `:304` | Sí | `checkout.total` |
| 22 | Cabecera fiscal y domicilio gravado (H5) | `:306-321` | Sí | — |
| 23 | Snapshot por línea `recordLineTaxes` | `:322` | Sí | — |
| 24 | Relectura de lo persistido: `readSoldRows`, `assertSoldRows`, `verifySalePricing` | `:324-326`; `sale-pricing.ts:39-72` | Sí | `Error` plano (ver 22.6) |
| 25 | Cabecera, validación, `assertSaleHeader/Discount/TaxHeader`, `orders.create` | `:328-369` | Sí | UNIQUE `pCodeRef` → replay o "Verifica el pago original" |
| 26 | `recordSaleTaxLines` (resumen por tarifa con eaId) | `:370-372` | Sí | — |
| 27 | `recordDelivery` (snapshot de entrega igual a la cotización) | `:373`, `:455-468` | Sí | — |
| 28 | Mesa: `settle` (versión, mismas líneas, precios e impuesto vigentes, `CLOSED`, `saleId`) | `:374-388`; `tables/application/table-sessions.service.ts:773-825` | Sí | `TABLE_SESSION_*` |
| 29 | `payment.record`: `sale_payments`, `SALE_CASH` (solo efectivo > 0), asiento | `:389-393`; `register-sale-payment.ts:27-33`, `:50-60` | Sí | `PAYMENT_AMOUNT_MISMATCH`, `CHANGE_MISMATCH`, `CASH_NOT_REPRESENTABLE`, `CASH_ROUNDING_TO_ZERO`, `CHANGE_UNAVAILABLE`, `AccountingError` |
| 30 | Commit | `:396` | — | Error del commit → ambiguo |
| 31 | `publishSale` = `scheduleInventoryFlush` + `newStoreOrder` `{id,idStore,pCodeRef}` | `:399`; `order.resolver.ts:634-637` | Post-commit | Se registra en log; la venta ya existe |
| 32 | `publishTableSale` | `:402-412`; `order.resolver.ts:643-648` | Post-commit | `try/catch` |
| 33 | `publishPendingSalesActivity COMPLETED` | `order.resolver.ts:657-664` | Post-commit | — |
| 34 | Error no clasificado y nada comprometido para el `pCodeRef` → rechazo definitivo | `order.resolver.ts:666-680` (`nothingCommitted`) | Post-rollback | — |

Eventos y outbox:
- Inventario: cada `reserve`, `close` (RELEASED/CONSUMED), `syncManagement`, `touchSession` y `recordAvailabilityChange` inserta `INVENTORY_AVAILABILITY_CHANGED` en `outbox_events` **dentro de la TX** (`stock/infrastructure/reservations/inventory-ledger.ts:330-337`). El relay lo publica tras `scheduleInventoryFlush`.
- Venta, mesa y pendientes: **sin outbox**. `newStoreOrder`, actividad de mesa y de pendientes se publican en memoria después del commit; si se pierden, el cliente se entera solo con refetch (TBL-8/CON-14, P3).
- Stock en tiempo real: `decrementStock` usa `transaction.afterCommit` (`stock/service/index.ts:134-140`), nunca publica una venta revertida.

#### 22.5 Variantes (diagramas)

Directa sin caja (`financialEnabled=false`):
```mermaid
sequenceDiagram
  participant H as useSales
  participant U as RegisterSale
  participant DB as BD
  H->>U: registerSalesStore sin cashSessionId ni paymentInput
  U->>DB: findByReference(pCodeRef)
  alt ya existe
    U-->>H: venta existente (compatibilidad)
  else nueva
    U->>DB: TX: locks, líneas, stock, cabecera, impuestos
    Note over U,DB: sin sale_payments, sin caja, sin asiento
    U-->>H: success
  end
```
Si llega `cashSessionId`/`paymentInput` con la caja deshabilitada → "Verifica el pago original: la gestión de caja no está habilitada" (`register-sale.usecase.ts:145-147`). Riesgo documentado H9: sin el UNIQUE de `pCodeRef` dos peticiones concurrentes sin caja pueden duplicar (`:151-156`).

Efectivo:
```mermaid
sequenceDiagram
  participant H as useSales
  participant P as preparePayment
  participant I as insertPayment
  participant C as cash_movements
  participant J as journal
  H->>P: amountApplied, cashTendered, expectedChange, cashRoundDown?
  P->>P: lockSession, sesión OPEN del operador, idempotencyKey libre
  I->>I: cashPayment: physicalTotal, recibido múltiplo de 50, recibido mayor o igual al físico
  I->>I: CHANGE_MISMATCH si expectedChange o header.change difieren
  I->>I: CHANGE_UNAVAILABLE si el vuelto supera el saldo esperado
  I->>C: SALE_CASH IN = settlementAmountMinor (físico, sin el vuelto)
  I->>J: SALE_PAYMENT Dr 1105 (físico) y Dr 5395 (redondeo)
```
`register-sale-payment.ts:54-58`; `cash_management/domain/services/cash-money.ts:29-42`. Unidad por defecto `unitMinor=5000` ($50) y regla `REJECT` (`cash-money.ts:28`); `DOWN` solo con consentimiento por venta.

Tarjeta:
```mermaid
sequenceDiagram
  participant M as ModalSales
  participant H as useSales
  participant P as preparePayment
  participant J as journal
  M->>M: referenceIssue bloquea canSubmit si falta la referencia
  H->>H: buildPaymentAttempt exige authorizationReference (CARD, total mayor que 0)
  H->>P: paymentInput sin cashTendered ni expectedChange
  P->>P: método CARD habilitado en la sesión (si no, PAYMENT_METHOD_NOT_ALLOWED)
  P->>P: PAY-5 PAYMENT_REFERENCE_REQUIRED si falta
  P->>J: Dr 1345 Fondos pendientes de liquidación
  Note over P: externalReference = referencia, confirmationSource MANUAL_OPERATOR
```
Sin efectivo: `NON_CASH_CHANGE` si llega vuelto (`register-sale-payment.ts:56`). La tarjeta no toca `cash_movements`.

Transferencia (con referencia): idéntica a tarjeta, `paymentKind=BANK_TRANSFER`, mismo concepto destino 1345 por defecto (`accounting/domain/chart.ts:89`).
```mermaid
sequenceDiagram
  participant H as useSales
  participant B as Back
  H->>H: referencia obligatoria (REFERENCE_REQUIRED_KINDS)
  H->>B: paymentInput.authorizationReference
  B->>B: text(reference, 100), guarda externalReference
  B-->>H: success, Dr 1345
  Note over H,B: total 0 no exige referencia (decimalMinor(amountApplied)=0)
```

Propina:
```mermaid
sequenceDiagram
  participant H as useSales
  participant U as RegisterSale
  participant E as motor
  participant J as journal
  H->>U: tip (por defecto 0, voluntaria)
  U->>U: invalidMoney(tip) antes de la TX
  U->>E: computeCartTotals con tip (fuera de la base)
  U->>U: tip mayor que netTotal → tip.exceeds_net
  U->>J: Cr 2380 TIPS_PAYABLE
```
`register-sale.usecase.ts:122-124`, `:299-303`; `accounting/domain/posting-rules.ts:166`.

Domicilio:
```mermaid
sequenceDiagram
  participant H as useSales
  participant U as RegisterSale
  participant D as delivery
  participant J as journal
  H->>U: delivery (QuoteSaleDeliveryInput), valueDelivery, expectedCheckoutTotal
  U->>D: validateQuote, quote(tx) con expectedRevision
  U->>U: assertClientMoney(posCharge), assertClientMoney(checkoutTotal)
  U->>U: resolveDeliveryTax solo si hay líneas gravadas y deliveryTaxable
  U->>D: recordDelivery (snapshot igual a la cotización)
  U->>J: Cr 4235 (propio, neto de su impuesto), Cr 2335 (terceros), Cr 2815 (legacy sin clasificar)
```
`register-sale.usecase.ts:210-219`, `:306-321`, `:373`; `posting-rules.ts:105-113`, `:132-136`, `:167-170`.

Descuento (D-12):
```mermaid
sequenceDiagram
  participant R as order.resolver
  participant U as RegisterSale
  participant P as assertDiscountAuthority
  R->>U: canApproveDiscount (dueño u orders.approve)
  U->>P: antes de la TX: hasFree, PERCENT contra maxDiscountPercent (default 10)
  P-->>U: SALE_DISCOUNT_FORBIDDEN si excede sin permiso
  U->>U: TX: motor reparte el descuento por mayor residuo
  U->>P: con eligibleMinor: AMOUNT por 10000 contra umbral por elegible
  U->>U: discountAppliedBy = quien guardó el pendiente o quien cobra
```
`register-sale.usecase.ts:160-171`, `:296-298`, `:347-349`; `sale-pricing-policy.ts:68-80`. En pendientes la misma regla al guardar (`pending_sales/interfaces/graphql/resolvers/pending-sales.resolver.ts:42`).

Impuestos:
```mermaid
sequenceDiagram
  participant U as RegisterSale
  participant T as taxes
  participant E as motor
  participant DB as BD
  U->>T: loadProfile(taxAt)
  loop por línea
    U->>T: resolveLineTax(producto bloqueado, categoría, perfil)
    T-->>U: LineTax o NO_GRAVADO UNCLASSIFIED (D-13)
  end
  U->>E: computeCartTotals con tax por línea
  E-->>U: taxSummary, taxIncluded, taxAdded
  U->>DB: product_models_sold tax*, orders_statuses taxEngineVersion y totales, sale_tax_lines
  U->>U: assertSoldRows compara taxKey de cada línea
```
`register-sale.usecase.ts:221-243`, `:306-326`, `:370-372`, `:420-426`; `sale-pricing.ts:32-36`, `:52`.

Mesa:
```mermaid
sequenceDiagram
  participant H as useSales
  participant U as RegisterSale
  participant TS as TableSessionsService
  participant L as InventoryLedger
  H->>U: tableId, tableSessionId, expectedTableSessionVersion
  U->>U: sin cortesías ni descuentos
  U->>TS: consume(sessionId, tableId) lockSession y assertActive
  TS->>L: consumeSession (reservas ACTIVE a CONSUMED)
  U->>U: líneas con decremento de stock real
  U->>TS: settle: versión, sameConsumption, assertCurrentPrices
  TS-->>U: CLOSED con saleId, eventos
  U->>U: commit
  U->>H: publishTableSale post-commit
```

Pedido pendiente:
```mermaid
sequenceDiagram
  participant H as useSales
  participant U as RegisterSale
  participant P as PendingSalesService.complete
  participant L as InventoryLedger
  H->>U: pendingSaleId
  U->>P: lockById (UPDATE version=version)
  P->>P: COMPLETED con la misma referencia → idempotente
  P->>P: no activo → CLOSED, OWN ajeno → FORBIDDEN
  P->>P: UPDATE CAS WHERE status IN PENDING, IN_PROGRESS y relectura
  P->>L: consumeSession
  P-->>U: discountSavedBy
  U->>U: resto de la venta en la misma TX
```
`pending-sales.service.ts:310-335`. Corrige TBL-9/CON-7 (P1 del lote anterior).

Mixto (deshabilitado):
```mermaid
sequenceDiagram
  participant H as cliente
  participant S as SalePaymentRegistration
  H->>S: paymentInputs con 2 a 4 medios
  S-->>H: PAYMENT_SPLIT_NOT_ENABLED (SPLIT_PAYMENTS.enabled=false)
  Note over S: con flag: suma igual al total, a lo sumo un efectivo, un asiento con un débito por pago
```
`sale-payment-registration.ts:48`, `:67-71`; `register-sale-payment.ts:39-49`. El admin no envía `paymentInputs`.

Rechazada:
```mermaid
sequenceDiagram
  participant H as useSales
  participant U as RegisterSale
  participant C as classifyFailure
  H->>U: venta
  alt antes de la TX
    U-->>H: SALE_DISCOUNT_FORBIDDEN, tip.invalid, table.*, TENANT_SCHEMA_OUTDATED (fábrica)
  else dentro de la TX
    U->>U: rollback total
    U->>C: error
    C->>C: verifyReplay (si hay caja)
    C-->>H: pricing.mismatch, SaleValidationError (código propio), stock.insufficient, CashError code, TABLE_SESSION code, tax.resolution, pendingSale code, AccountingError code
    C-->>H: Error no clasificado con caja → "Verifica el pago original"
  end
  H->>H: classifySaleResponse: REJECTED limpia marcador, UNKNOWN deja pendingRecovery
```
`register-sale.usecase.ts:471-560`; `HOOK/helpers/cash-sale-attempt.ts:74+`.

Reintento:
```mermaid
sequenceDiagram
  participant H as useSales
  participant SS as sessionStorage
  participant U as RegisterSale
  participant DB as BD
  H->>SS: storeMarker(PaymentAttempt) antes de enviar
  H->>U: intento 1
  U--xH: respuesta perdida o timeout
  H->>SS: readMarker al recargar → pendingRecovery
  H->>U: reintento con el mismo pCodeRef e idempotencyKey payment:pCodeRef
  U->>DB: findVerifiedReplay: pago CONFIRMED, misma sesión, mismo hash de la petición
  U-->>H: venta existente (replay) sin segundo cobro
  H->>SS: borrar marcador
```
`register-sale.usecase.ts:103-113`, `:141-142`, `:478-490`; `register-sale-payment.ts:14-16` (`assertSaleReplay`, `eqRequest` con `fingerprint`); `HOOK/index.ts:939`, `:1445-1453`, `:1525-1555`. Mismo `pCodeRef` con otra cantidad o medio → "Verifica el pago original" sin filas nuevas (RT-04).

#### 22.6 Dentro y fuera de la transacción

| Dentro de la TX (todo o nada) | Fuera |
|---|---|
| Locks de productos/extras/sesión de caja/`payment_methods`/sesión de mesa/pendiente/`accounting_mappings`/`accounting_counters`; decremento y kardex; líneas, extras y opcionales vendidos; snapshot fiscal; cabecera; `sale_tax_lines`; entrega; cierre de mesa; `pending_sales` COMPLETED; reservas CONSUMED; `outbox_events`; `sale_payments`; `cash_movements` SALE_CASH; `cash_sessions.expectedBalanceMinor`; `journal_entries` + líneas | Antes: sesión/tenant, `TENANT_SCHEMA_OUTDATED`, validaciones de entrada, D-12 sin elegible, `verifyReplay`, lectura de `maxDiscountPercent` y lookups. Después: `publishSale`, `scheduleInventoryFlush`, `publishTableSale`, `publishPendingSalesActivity`, `afterCommit` de stock, `classifyFailure` (corre con la TX ya revertida, `:470`) |

Errores lanzados dentro de la TX como `Error` plano (no `SaleValidationError`): `assertSoldRows` (`sale-pricing.ts:40-60`) y `verifySalePricing` (`:67`). Con caja habilitada caen en la rama "ambigua" de `classifyFailure`; el resolver los convierte en rechazo definitivo solo si `nothingCommitted` (`order.resolver.ts:676-678`). Ver H-22-02.

#### 22.7 Pruebas que cubren el flujo

`status_order/__tests__/rt04-checkout-routes.integration.test.ts` (27 rutas con el payload real del hook), `concurrent-sales.integration.test.ts`, `brief-cases.integration.test.ts`, `sale-taxes.integration.test.ts`, `rt05-fault-injection.integration.test.ts` (16 puntos), `rt05-model-stress.integration.test.ts`, `status_order/application/sale-payment-registration.test.ts`, `tables/__tests__/table-sale*.integration.test.ts`, `pending_sales/__tests__/pending-sales.integration.test.ts`, `HOOK/helpers/cash-sale-attempt.classify.test.ts`, `HOOK/helpers/checkout-readiness.test.ts`, `HOOK/helpers/extra-input.utils.test.ts`, `ADMIN/orders/create/create-sales.integration.test.ts`. Todas SQLite.

#### 22.8 Hallazgos de §22

- **H-22-01 (P3)** `order.resolver.ts:607-617`: en desarrollo escribe todos los args de cada venta (cliente, referencias de pago) en `debug/registerSalesStore-args.json`. No afecta producción; retirar o filtrar antes de compartir entornos.
- **H-22-02 (P3)** `sale-pricing.ts:40-67`: las discrepancias de relectura lanzan `Error` y no `SaleValidationError`; dependen de `nothingCommitted` para no dejar el POS en `pendingRecovery`. Son errores de integridad (no de entrada), así que el comportamiento es aceptable; documentarlo.

### 23. Idempotencia y concurrencia

#### 23.1 Mecanismos

| Mecanismo | Dónde | Qué garantiza | Límite |
|---|---|---|---|
| `pCodeRef` UNIQUE `uq_orders_statuses_pcoderef` | `status_order/infrastructure/db/sequelize/migrations/ddl/20261201170000-orders-statuses-pcoderef-unique-enforced.ts:8`, `:44-45` (ignora índices parciales, corrige RT-05-04), `:54` (`ensureUniqueIndex`) | Una venta por referencia | Si el tenant tiene duplicados la migración **no aborta** (se registra y se continúa); se repara con `repair:unique-indexes`. Mientras tanto sin UNIQUE (H9) |
| Repair | `SHARED/infrastructure/db/sequelize/migrations/repair-unique-indexes.ts`, `unique-index-check.ts` | Lista duplicados y crea el índice | FK `sale_tax_lines` solo en PG (`20261201171000-sale-tax-lines-fk-restrict.ts:31`, RT-05-05) |
| `sale_payments.idempotencyKey` UNIQUE + `requestHash` | `cash_management/infrastructure/db/sequelize/migrations/cash-schema.ts:16`; `register-sale-payment.ts:14-16`, `:20` | Un cobro por intento; replay exige mismo hash (`eqRequest`) | La clave es `payment:<pCodeRef>` (`HOOK/helpers/cash-sale-attempt.ts:48`) |
| Índice único parcial de cobros `sale_payments_one_collection_per_method` | `cash-schema.ts` (`("saleId","payId") WHERE direction='COLLECTION' AND status='CONFIRMED'`); migración `ddl/20261201150000-sale-payment-one-collection-per-method.ts:8-37` | Un cobro confirmado por medio y venta | — |
| `pendingSaleId` | `pending-sales.service.ts:74-77` (`lockById` = `UPDATE … SET version=version`), `:316-333` (CAS + relectura) | Una orden se cobra una vez | `exec` no devuelve filas afectadas: se relee |
| Lock de productos/extras | `register-sale.usecase.ts:180-184` (orden por `pId`); `InventoryLedger.lock` (`inventory-ledger.ts:46-52`, `UPDATE … SET stock=stock` en orden `compareUnits`) | Sin deadlock A+B/B+A | En SQLite `lock: UPDATE` es no-op; la cola en proceso serializa (`SHARED/infrastructure/db/sequelize/sequelize.connect.ts:122-146`) |
| `lockStoreMappings` | `accounting/application/ledger.ts:108-121` (PG `FOR UPDATE`, SQLite `UPDATE` no-op) | Orden único mapeo → contador en todo asiento; serializa reclasificaciones y cambios de mapeo | Exige la fila `UNCLASSIFIED_CHARGES` (`ACCOUNTING_MAPPING_MISSING`) |
| `nextNumber` | `ledger.ts:29-37` | Consecutivo sin huecos por tienda (UPDATE toma el lock) | Serializa todos los asientos de la tienda |
| `journal_entries` UNIQUE `(idStore, sourceType, sourceId)`, `(idStore, number)`, `(reversalOf)` | `accounting/infrastructure/accounting-schema.ts:42-52` | Un asiento por operación; una reversión por asiento | — |
| Hash del asiento | `ledger.ts:19-27` (sourceType, sourceId, accountingDate, líneas `[concepto, débito, crédito]`), `:130-142` | Replay devuelve el mismo; contenido distinto → `ACCOUNTING_IDEMPOTENCY_CONFLICT` | No incluye dimensiones (RT-02-05) |
| Inmutabilidad | `accounting-schema.ts:75-98` (triggers `BEFORE UPDATE OR DELETE`) | El diario no se edita | — |
| `requestKey` de mesa | `table_session_events.requestKey` | Replay de operaciones de mesa | — |
| Devoluciones | `sale_refunds.idempotencyKey` + `requestHash`, `(refundId, shoppingCartId)`, `lockSale` (`sales_refunds/infrastructure/repositories/sequelize-sale-refunds.repository.ts:27`) | Sin doble devolución | Una sola externa pendiente por venta (`manage-sale-refunds.usecase.ts:246-248`) |
| Caja | `cash_movements.idempotencyKey` (`cash_management/application/use-cases/cash-operations.ts`, `postMovement` busca la clave previa), `lockSession` | Movimiento único | — |
| Front | `saleSubmissionLock` (`HOOK/index.ts:352`), `running` ref (`ADMIN/orders/create/ModalSales/index.jsx:67`) | Sin doble clic | Solo en la pestaña |

#### 23.2 Rollback, outbox y eventos duplicados

- Rollback: cualquier excepción en la TX revierte stock, reservas, outbox, cobro, caja y asiento. Verificado en 12 puntos de inyección + 4 post-commit (`rt05-fault-injection`, RT-05 §3).
- Outbox de inventario: filas en `outbox_events` con `publishedAt NULL`; si `eventBus.publish` falla quedan pendientes y un flush posterior las publica (RT-05). Consumidores deben ser idempotentes: el payload solo lleva unidades y el cliente vuelve a consultar disponibilidad.
- Eventos de venta/mesa/pendiente: post-commit en memoria, sin reintento. Un duplicado no daña (el cliente refetch por `pCodeRef`); una pérdida deja pantallas desactualizadas.
- Asientos: no hay outbox ni replay contable; la contabilidad es síncrona en la TX (RT-02 §6).

#### 23.3 Verificado en SQLite y no garantizable sin Postgres

| Verificado (SQLite) | Pendiente de Postgres |
|---|---|
| Doble envío del mismo `pCodeRef` → un cobro y replay (`concurrent-sales…`); 12 ventas cruzadas sin deadlock | `FOR UPDATE` real en productos, extras y mapeos; deadlocks por orden de locks |
| Cobro simultáneo de una mesa (test H) | `UPDATE … SET x=x` como lock en `READ COMMITTED` |
| Doble `complete` de pendiente | Reposición concurrente con venta (RT-05-02 en PG) |
| 10.000 ventas, 2 tenants, 3 cajeros: 0 duplicados | `CREATE INDEX CONCURRENTLY`, índices `INVALID`, `lock_timeout`, `55P03` |
| Modelo de 4.000 transiciones: 0 divergencias | FK `sale_tax_lines` RESTRICT (solo PG) |
| Migración con duplicados no aborta y repair los lista | `TENANT_SCHEMA_OUTDATED` con varias réplicas (marca en memoria por proceso) |

Mientras no se ejecute la CI de Postgres, ninguna afirmación de concurrencia está probada fuera de la cola serial de SQLite (CON-18).

## Parte VIII — Contabilidad y finanzas

### 24. Mesas y pendientes

#### 24.1 Cuenta de mesa

```mermaid
stateDiagram-v2
  [*] --> OPEN: open (requestKey, índice 1 sesión activa por mesa)
  OPEN --> OPEN: addItems (reserva), voidItem (libera, motivo), moveItems, transfer, joinTables, reprice
  OPEN --> PAYMENT_PENDING: setStatus
  PAYMENT_PENDING --> OPEN: addItems o voidItem reabren
  OPEN --> CLOSED: settle dentro de registerSalesStore
  PAYMENT_PENDING --> CLOSED: settle
  OPEN --> CANCELLED: cancel (con consumos exige tables.approve y motivo)
  PAYMENT_PENDING --> CANCELLED: cancel
  CLOSED --> [*]
  CANCELLED --> [*]
```
- `open` `tables/application/table-sessions.service.ts:213`; `addItems` `:249` (reserva `reserveItems`, estado `OPEN` `:301`); `voidItem` `:308-326`; `reprice` `:670-708`; `cancel` `:714-745` (libera reservas y desvincula mesas unidas); `settle` `:773-825`; `consume` `:827-833`.
- Revalidación al cobrar (`assertCurrentPrices` `:95-123`): producto inactivo → `TABLE_SESSION_PRODUCT_INACTIVE`; precio distinto → `TABLE_SESSION_PRICES_CHANGED` (`:107`); `taxKey` distinta (código y precio con impuesto) → `TABLE_SESSION_TAX_CHANGED` (`:113`); precio de extra → `PRICES_CHANGED` (`:121`). Las líneas antiguas sin `taxKey` no se comparan.
- `reprice` (`:670-708`) actualiza precio, extras y `taxKey` de cada línea activa al catálogo vigente, audita `previousTotalMinor`/`totalMinor`, requiere `tables.approve` (comentario `:667`). Lee el catálogo fuera de la TX (`:672-679`) y escribe con `lockSession` + versión; `settle` vuelve a validar, así que un cambio intermedio solo provoca otro `PRICES_CHANGED` (H-24-01, P3).
- Cobro: sin cortesías ni descuentos (`register-sale.usecase.ts:127-136`). Con alcance `OWN` solo cobra cuentas que atiende (`order.resolver.ts:639`).
- No genera ingreso ni impuesto hasta `settle` dentro de la venta: la cuenta no toca caja, pagos ni contabilidad (TBL-7). El impuesto se resuelve con `taxAt` del cobro y queda congelado en la venta.

#### 24.2 Pedido pendiente (lista de espera)

```mermaid
stateDiagram-v2
  [*] --> PENDING: save (reserva PENDING_SALE_LINE, D-12 al guardar)
  PENDING --> IN_PROGRESS: claim
  IN_PROGRESS --> PENDING: save o setStatus PENDING
  IN_PROGRESS --> IN_PROGRESS: claim tras STALE_CLAIM_MS
  PENDING --> COMPLETED: complete dentro de la venta (CAS)
  IN_PROGRESS --> COMPLETED: complete
  PENDING --> CANCELLED: setStatus CANCELLED (libera)
  IN_PROGRESS --> CANCELLED: setStatus CANCELLED
  PENDING --> [*]: remove (libera, no permitido si COMPLETED)
  COMPLETED --> [*]
  CANCELLED --> [*]
```
`pending_sales/domain/pending-sale.ts:8-25`; `pending-sales.service.ts:233-247` (claim), `:252-263` (setStatus), `:283-296` (remove), `:310-335` (complete). El hook marca la orden local como COMPLETED solo tras éxito (`HOOK/index.ts:1466`, `:1750`; `HOOK/usePendingOrders.ts:392-394`).

#### 24.3 Relación con inventario y contabilidad

| Evento | Inventario | Contabilidad / impuesto |
|---|---|---|
| addItems / save pendiente | `inventory_reservations` ACTIVE (`reserve`, `inventory-ledger.ts:114-150`), stock físico intacto | Nada |
| voidItem / cancel / remove / CANCELLED | RELEASED (`releaseItems` `:155-160`, `releaseSession` `:163-165`) | Nada |
| moveItems / transfer / join | `moveItems`/`moveSession` (`:197-210`) | Nada |
| Cobro (settle / complete) | CONSUMED (`consumeSession` `:189-191`) y luego `DECREMENT` real por la venta | Asiento `SALE_PAYMENT` e impuesto en `sale_tax_lines` |
| Desactivar/reactivar `manageStock` | Libera / recompromete mesas y pendientes (`syncManagement` `:240-280`, `recommitWaitlist` `:288-310`, corrige RT-05-03) | Nada |

**No genera ingreso ni impuesto**: abrir mesa, agregar, anular, mover, unir, repreciar, cancelar cuenta, guardar/retomar/cancelar pendiente. Solo la venta cobrada.

### 25. Arquitectura contable

#### 25.1 Entidades

```mermaid
erDiagram
  accounting_accounts ||--o{ accounting_mappings : "concepto a cuenta"
  accounting_accounts ||--o{ journal_entry_lines : "accountId"
  journal_entries ||--|{ journal_entry_lines : "entryId"
  journal_entries ||--o| journal_entries : "reversalOf"
  accounting_mappings ||--o{ accounting_mapping_changes : "bitácora"
  accounting_counters ||--|| journal_entries : "number"
```
- `accounting_accounts`: `code`, `name`, `type` (ASSET…EXPENSE), `normalSide`, `systemKey`, `active`; UNIQUE `(idStore, code)` y `(idStore, systemKey)` (`accounting/infrastructure/accounting-schema.ts:27-34`).
- `accounting_mappings`: `(idStore, concept) → accountId` (`:35`).
- `accounting_counters.nextNumber` (`:39-41`).
- `journal_entries`: `number`, `sourceType`, `sourceId`, `requestHash`, `accountingDate`, `currency='COP'`, `status='POSTED'`, `reversalOf` (`:42-52`).
- `journal_entry_lines`: `debitMinor`/`creditMinor` con CHECK de un solo lado y > 0, dimensiones `sessionId/registerId/paymentId/movementId/saleId`, `memo` (`:53-63`).
- `accounting_mapping_changes`: `concept`, `previousAccountId`, `nextAccountId`, `actorId`, `reason`, `createdAt` (`:66`).
- Esquema creado/re-sembrado en caliente por `ensureAccountingSchema` en cada `postEntry`/`reverseEntry` (`ledger.ts:132`, `:158`).

Flujo de contabilización:
```mermaid
flowchart LR
  OP[Operación: cobro, devolución, movimiento, apertura, cierre, ajuste] --> PR[posting-rules: borrador por conceptos]
  PR --> ND[normalizeDraft: quita ceros, un lado, mayor o igual a 2 líneas, cuadre]
  ND --> FP[fingerprint SHA-256 sobre conceptos]
  FP --> FS{findBySource}
  FS -- existe y mismo hash --> RP[replay]
  FS -- existe y otro hash --> IC[ACCOUNTING_IDEMPOTENCY_CONFLICT]
  FS -- no existe --> RA[resolveAccounts: mapeo vigente y cuenta activa]
  RA --> LK[lockStoreMappings y nextNumber]
  LK --> IN[insert entry y líneas con la cuenta usada]
```
`journal.ts:56-71`; `ledger.ts:19-27`, `:39-53`, `:62-96`, `:130-142`.

Tipos de origen (`journal.ts:4-13`): `SALE_PAYMENT`, `REFUND_PAYMENT`, `CASH_MOVEMENT`, `CASH_OPENING`, `CASH_CLOSING_VARIANCE`, `REVERSAL`, `ADJUSTMENT`. Fecha contable: `businessDate(instante, 'America/Bogota')` (`journal.ts:86-90`).

Reversiones: `reverseEntry` (`ledger.ts:150-189`) espeja débito/crédito con las **cuentas originales** (aunque el mapeo haya cambiado), hash propio `{reversalOf, sourceId}`, UNIQUE `reversalOf`. Solo la usa la reversión de movimientos manuales de caja (`record-operations.ts:104-113`). No valida si la cuenta original está inactiva (no llama a `resolveAccounts`).

Ajustes: `ADJUSTMENT` solo para la reclasificación de 2815 (`posting-rules.ts:421-436`). No hay asientos manuales libres, cierre de periodo ni apertura contable (R7.08).

#### 25.2 Plan de cuentas

Todas las filas vienen de `DEFAULT_ACCOUNTS` (`accounting/domain/chart.ts:54-82`) y `DEFAULT_MAPPINGS` (`:85-107`); la naturaleza la calcula `normalSide(type)` (`:110-112`). Estado:
- **Semilla**: el código y el nombre están hardcodeados en `chart.ts` y se copian a cada tenant. La lógica nunca usa el código (contabiliza por concepto), salvo `taxes/infrastructure/tax-diagnostics.ts:128` (`a."code" = '1345'`, H-25-01).
- **Configurable**: concepto no protegido; se puede remapear a otra cuenta del mismo tipo con `updateAccountingMapping`.
- **Protegido**: concepto en `PROTECTED_CONCEPTS` (`accounting-mappings.ts:30-34`); solo vuelve a la cuenta por defecto.
- **Sin concepto**: cuenta sembrada que ninguna regla usa hoy.
- **Validar contador**: marcado como pendiente en código o SPEC.

| Código | Nombre | Tipo | Naturaleza | Concepto(s) | Operaciones que la mueven | Estado |
|---|---|---|---|---|---|---|
| 1105 | Caja general | ASSET | Débito | `COLLECTION_CASH` | Cobro en efectivo, devolución en efectivo, todos los movimientos manuales, apertura, diferencia de apertura, sobrante/faltante | Semilla · Protegido |
| 110510 | Caja fuerte y tesorería | ASSET | Débito | `CASH_SAFE` | Apertura TREASURY (Cr), CASH_DROP y CLOSING_TRANSFER (Dr) | Semilla · Configurable |
| 110595 | Efectivo en traslado | ASSET | Débito | `CASH_IN_TRANSIT` | Apertura OTHER_DOCUMENTED (Cr), MANUAL_IN (Cr), MANUAL_OUT (Dr) | Semilla · Configurable · Sin regla que lo salde (H-25-03) |
| 1110 | Bancos | ASSET | Débito | — | Ninguna | Semilla · Sin concepto (liquidación de tarjetas pendiente, PAY-6) |
| 1345 | Fondos pendientes de liquidación | ASSET | Débito | `COLLECTION_CARD`, `COLLECTION_BANK_TRANSFER`, `COLLECTION_DIGITAL_WALLET`, `COLLECTION_OTHER` | Cobros y devoluciones no efectivo | Semilla · Protegido · Nunca se vacía (sin liquidación) |
| 1305 | Cuentas por cobrar a clientes | ASSET | Débito | — | Ninguna | Semilla · Sin concepto |
| 1330 | Anticipos y avances a proveedores | ASSET | Débito | `SUPPLIER_ADVANCES` | SUPPLIER_PAYMENT clasificado como anticipo | Semilla · Configurable |
| 1435 | Inventario de mercancías | ASSET | Débito | — | Ninguna | Semilla · Sin concepto (compras R7.03) |
| 2205 | Proveedores | LIABILITY | Crédito | `ACCOUNTS_PAYABLE` | Ninguna (SUPPLIER_PAYMENT no puede ir a 2205, R7.02) | Semilla · Configurable · Reservada a compras |
| 2335 | Recaudos a favor de terceros | LIABILITY | Crédito | `THIRD_PARTY_PAYABLE` | Domicilio de terceros (Cr), DELIVERY_PAYOUT (Dr), reclasificación de 2815 | Semilla · Protegido |
| 2380 | Propinas por pagar | LIABILITY | Crédito | `TIPS_PAYABLE` | Propina (Cr), reclasificación de 2815; TIP_PAYOUT sin productor (H-25-02) | Semilla · Protegido · Validar contador (SPEC §27) |
| 2408 | IVA por pagar | LIABILITY | Crédito | `TAX_PAYABLE_VAT` | IVA de ventas (Cr) y devoluciones (Dr) | Semilla · Protegido |
| 2495 | Impuesto al consumo por pagar | LIABILITY | Crédito | `TAX_PAYABLE_INC` | INC 8 %, INC bolsa (Cr), devoluciones (Dr), bolsa regalada D-14 (Cr) | Semilla · Protegido · **Validar contador** (`chart.ts:67`; D-5 cuenta propia 249510) |
| 2805 | Anticipos de clientes | LIABILITY | Crédito | — | Ninguna | Semilla · Sin concepto |
| 2815 | Cargos cobrados por clasificar | LIABILITY | Crédito | `UNCLASSIFIED_CHARGES` | Cargo legacy sin términos (Cr), reclasificación (Dr) | Semilla · Protegido · Validar contador |
| 3105 | Capital | EQUITY | Crédito | — | Ninguna | Semilla · Sin concepto |
| 3605 | Resultados acumulados | EQUITY | Crédito | — | Ninguna | Semilla · Sin concepto (cierre R7.08) |
| 4135 | Ventas de mercancía | INCOME | Crédito | `SALES_REVENUE` | Base de mercancía | Semilla · Configurable (P&G sigue por concepto) |
| 4175 | Devoluciones en ventas | INCOME | Crédito (saldo real deudor) | `SALES_RETURNS` | Base devuelta (Dr), redondeo no | Semilla · Protegido · Naturaleza incorrecta para contra-ingreso (H-25-04) |
| 4235 | Ingresos por domicilios | INCOME | Crédito | `DELIVERY_REVENUE` | Domicilio propio neto de impuesto, reclasificación de 2815 | Semilla · Configurable · **Validar contador** (D-6, operacional o no) |
| 4295 | Otros ingresos | INCOME | Crédito | — | Ninguna (destino posible de remapeo) | Semilla · Sin concepto |
| 6135 | Costo de la mercancía vendida | COST | Débito | — | Ninguna | Semilla · Sin concepto (costo R7.04) |
| 5195 | Gastos operativos | EXPENSE | Débito | `OPERATING_EXPENSES` | EXPENSE, SUPPLIER_PAYMENT gasto, INC de bolsa regalada (D-14) | Semilla · Configurable · Validar contador (bolsa regalada) |
| 5305 | Comisiones financieras | EXPENSE | Débito | — (`CARD_FEES` solo es clave de semilla) | Ninguna | Semilla · Sin concepto (PAY-6) |
| 5315 | Faltantes y sobrantes de caja | EXPENSE | Débito | `CASH_OVER_SHORT` | Diferencia de apertura y de cierre | Semilla · Configurable |
| 5395 | Redondeo de efectivo | EXPENSE | Débito | `CASH_ROUNDING` | Redondeo DOWN del cobro (Dr) y su reversión en devolución (Cr) | Semilla · Protegido · Validar contador (respaldo legal, PAY-10) |

Conceptos (20, `chart.ts:16-44`): 12 protegidos (`TAX_PAYABLE_VAT`, `TAX_PAYABLE_INC`, `UNCLASSIFIED_CHARGES`, `TIPS_PAYABLE`, `THIRD_PARTY_PAYABLE`, 5 `COLLECTION_*`, `SALES_RETURNS`, `CASH_ROUNDING`) y 8 configurables (`SALES_REVENUE`, `DELIVERY_REVENUE`, `CASH_SAFE`, `CASH_IN_TRANSIT`, `ACCOUNTS_PAYABLE`, `SUPPLIER_ADVANCES`, `OPERATING_EXPENSES`, `CASH_OVER_SHORT`).

#### 25.3 Reglas de asiento (`accounting/domain/posting-rules.ts`)

| Función | Líneas | Origen / clave | Invariantes |
|---|---|---|---|
| `taxByFamily` | `:51-63` | — | Impuesto negativo o familia sin cuenta → `AccountingError` |
| `saleCollectionEntry` | `:83-184` | `SALE_PAYMENT` / id de pago (menor id si es mixto, `:91-92`, `:178`) | aplicado = `checkoutTotal` (`:99-103`); domicilio propio + terceros = `posCharge` (`:111-113`); mercancía + propina + cargo = cobro (`:122-126`); impuesto del domicilio y de la cortesía acotados (`:132-143`); impuesto ≤ neto (`:144-147`); cuadre (`:172`) |
| `refundEntry` | `:193-228` | `REFUND_PAYMENT` / id de pago de devolución | `roundingDelta = settled − applied` (`:199-201`); impuesto ≤ aplicado (`:206-208`) |
| `cashMovementEntry` | `:286-312` | `CASH_MOVEMENT` / id de movimiento | Ignora movimientos con pago y `REVERSAL`; importe > 0 (`:295`); dirección = `MOVEMENT_DIRECTION` (`:256-265`, `:296-298`) |
| `openingEntry` | `:348-373` | `CASH_OPENING` / id de sesión | Nunca ingreso |
| `closingVarianceEntry` | `:389-401` | `CASH_CLOSING_VARIANCE` / id de sesión | Solo al finalizar |
| `unclassifiedChargesReclassEntry` | `:421-436` | `ADJUSTMENT` / `reclass:<clave>` | Destino ∈ {4235, 2335, 2380} (`:404`) |

Puntos de entrada transaccionales (`accounting/application/record-operations.ts`): `recordSaleCollection` `:25-30` (omite asientos de $0), `recordRefundPayment` `:33-36`, `loadSaleTaxFacts` `:50-74` (lee `sale_tax_lines`, `taxDeliveryTotal`, cortesías PER_UNIT), `loadRefundTaxFacts` `:77-92`, `snapshotCode` `:95-100` (NULL → `ACCOUNTING_TAX_SNAPSHOT_INCOMPLETE`, corrige RT-02-03), `recordCashMovement` `:102-117`, `recordCashOpening` `:119-133`, `recordCashClosing` `:135-146`. Todos usan la TX de la operación.

#### 25.4 Idempotencia por hash y cómo agregar conceptos

`fingerprint` (`ledger.ts:19-27`) serializa `sourceType`, `sourceId`, `accountingDate` y, por línea **ya normalizada** (sin ceros), `[concepto, débito, crédito]`. No incluye cuenta, descripción, actor ni dimensiones. Consecuencias:
1. Remapear un concepto no cambia el hash de asientos anteriores (la cuenta no entra en el hash).
2. Una línea nueva con importe 0 desaparece en `normalizeDraft` (`journal.ts:59`), así que no altera el hash de operaciones viejas.

Reglas para agregar un concepto sin romper replays:
- Añadirlo al final de `CONCEPTS` (`chart.ts:16-44`) con su cuenta semilla en `DEFAULT_ACCOUNTS` y `DEFAULT_MAPPINGS`; `ensureAccountingSchema` lo siembra en tenants existentes.
- En la regla, emitir la línea nueva **solo** cuando su importe sea distinto de 0 y en una posición que no reordene líneas existentes con importe (el hash depende del orden). Patrón: D-14 usa `...(courtesyTaxTotal > 0n ? [debit(...)] : [])` (`posting-rules.ts:164`).
- No renombrar conceptos existentes ni cambiar el `sourceId` de una regla vigente (RT-02-02 cambió la clave del mixto solo porque el flag nunca se encendió, `posting-rules.ts:86-90`).
- No mover importes entre conceptos para una misma operación (p. ej. separar bolsa de 2495 a 249510): los replays de ventas antiguas producirían otro hash → `ACCOUNTING_IDEMPOTENCY_CONFLICT`. Hacerlo con fecha de corte o versión del motor (D-5), aplicando la regla nueva solo a `taxEngineVersion` nueva.
- Si el concepto lo lee una conciliación o un tope, agregarlo a `PROTECTED_CONCEPTS`.

#### 25.5 Hallazgos de §25

- **H-25-01 (P3)** `taxes/infrastructure/tax-diagnostics.ts:128`: el diagnóstico de 1345 filtra por código de cuenta, no por los conceptos `COLLECTION_*`. Hoy es inocuo (protegidos y sin API para cambiar códigos); usar `conceptAccountsSql`.
- **H-25-02 (P2, conocido R6.03)** `posting-rules.ts:262`, `:275` definen `TIP_PAYOUT`, pero `cash_movements.type` no lo admite (`cash_management/infrastructure/db/sequelize/migrations/cash-schema.ts:17`) y `MANUAL` no lo expone (`cash-operations.ts:28`). 2380 solo crece.
- **H-25-03 (P3)** `MANUAL_IN` y `MANUAL_OUT` van a 110595 (`posting-rules.ts:269-270`) y no existe movimiento que lo salde; el saldo de "efectivo en traslado" se acumula sin conciliación.
- **H-25-04 (P3, conocido)** 4175 es `INCOME` con naturaleza crédito (`chart.ts:74`, `:110-112`); su saldo real es deudor y aparece negativo en el balance de comprobación. El P&G lo trata bien por concepto.
- **H-25-05 (P3, conocido RT-02-05)** el hash ignora dimensiones.

### 26. Asientos actuales

Supuestos comunes: sesión de caja abierta, unidad de efectivo $50, IVA 19 % e INC 8 % incluidos salvo que se diga. Fórmulas (SPEC §12): incluido `base = round(N / (1 + t))`, `impuesto = N − base`; excluido `impuesto = round(N × t)`; PER_UNIT `impuesto = 73 × q`. Responsable: `saleCollectionEntry` vía `recordPayment` (TX de la venta) salvo que se indique. Pruebas: `accounting/domain/posting-rules.test.ts`, `posting-rules.tax.test.ts`, `rt02-posting-matrix.test.ts`, `accounting/__tests__/accounting.integration.test.ts`, `rt02-reference.integration.test.ts`.

**26.1 Venta en efectivo, IVA 19 % incluido.** Producto 11.900; recibe 20.000. Base = 11.900 / 1,19 = 10.000; IVA = 11.900 − 10.000 = 1.900. 11.900 / 50 = 238 → representable. Vuelto = 20.000 − 11.900 = 8.100 (no se contabiliza; `SALE_CASH` = 11.900).

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1105 Caja | 11.900 | |
| 4135 Ventas | | 10.000 |
| 2408 IVA | | 1.900 |
| Σ | 11.900 | 11.900 |

**26.2 Venta con tarjeta, INC 8 %.** 10.800 / 1,08 = 10.000; INC = 800.

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1345 Fondos por liquidar | 10.800 | |
| 4135 | | 10.000 |
| 2495 INC | | 800 |

**26.3 Transferencia, IVA 19 % excluido.** Precio 10.000 + IVA = 10.000 × 0,19 = 1.900 → cobro 11.900. `merchandiseNet` incluye el impuesto excluido (11.900); ingreso = 11.900 − 1.900 = 10.000 (`posting-rules.ts:128-129`, `:149`).

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1345 | 11.900 | |
| 4135 | | 10.000 |
| 2408 | | 1.900 |

**26.4 Impuestos mixtos (tarjeta).** 11.900 IVA19 + 10.800 INC8 + bolsa (producto de 73 con INC_BOLSA 73 incluido) + 10.000 NO_GRAVADO. Total = 11.900 + 10.800 + 73 + 10.000 = 32.773. IVA = 1.900. INC = 800 + 73 = 873 (misma familia, misma cuenta). Ingreso = 32.773 − 1.900 − 873 = 30.000 (10.000 + 10.000 + 0 + 10.000).

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1345 | 32.773 | |
| 4135 | | 30.000 |
| 2408 | | 1.900 |
| 2495 | | 873 |

Limitación: la bolsa comparte 2495 con el INC 8 % (D-5 pendiente); el reporte fiscal la separa por `taxCode`.

**26.5 Propina (efectivo).** 26.1 + propina 1.000 → cobro 12.900. Tope: 1.000 ≤ 11.900.

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1105 | 12.900 | |
| 4135 | | 10.000 |
| 2408 | | 1.900 |
| 2380 Propinas | | 1.000 |

**26.6 Domicilio propio gravado (tarjeta).** 10.800 INC8 + domicilio MERCHANT 5.400, `deliveryTaxable=true`, default efectivo INC_8 (supuesto). Impuesto del domicilio = 5.400 − 5.400/1,08 = 5.400 − 5.000 = 400. Total = 16.200. INC total = 800 + 400 = 1.200. 4235 = 5.400 − 400 = 5.000.

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1345 | 16.200 | |
| 4135 | | 10.000 |
| 2495 | | 1.200 |
| 4235 Domicilios | | 5.000 |
| Σ | 16.200 | 16.200 |

Domicilio de tercero (THIRD_PARTY_COLLECTED) 5.000: Cr 2335 5.000, sin impuesto. Legacy sin términos: Cr 2815. Limitación: el domicilio solo se grava si alguna línea está gravada (`lineTaxHeader`, `register-sale.usecase.ts:306-317`).

**26.7 Descuento 10 % + redondeo DOWN (efectivo).** 11.900 IVA19 + 10.800 INC8 = 22.700. Neto por línea: 11.900 × 0,9 = 10.710; 10.800 × 0,9 = 9.720. IVA = 10.710 − 10.710/1,19 = 10.710 − 9.000 = 1.710. INC = 9.720 − 9.000 = 720. Total = 20.430; descuento = 22.700 − 20.430 = 2.270. 20.430 / 50 = 408,6 → no representable: sin consentimiento `CASH_NOT_REPRESENTABLE`; con `cashRoundDown` físico = 408 × 50 = 20.400, diferencia 30. 10 % = umbral → permitido sin `orders.approve`; 10,01 % no.

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1105 | 20.400 | |
| 5395 Redondeo | 30 | |
| 4135 | | 18.000 |
| 2408 | | 1.710 |
| 2495 | | 720 |
| Σ | 20.430 | 20.430 |

El descuento no tiene cuenta propia: el ingreso se registra neto (no hay 4175/5xxx de descuentos; DSC-4 condicionado no modelado).

**26.8 Caja.** Responsable `openingEntry`/`cashMovementEntry`/`closingVarianceEntry` en la TX de la operación de caja (`cash-operations.ts`).

| Operación | Dr | Cr | Importe | Nota |
|---|---|---|---:|---|
| Apertura TREASURY | 1105 | 110510 | 200.000 | `posting-rules.ts:365-372` |
| Apertura OTHER_DOCUMENTED | 1105 | 110595 | 200.000 | |
| Apertura PREVIOUS_SESSION con +5.000 contados | 1105 | 5315 | 5.000 | Solo la diferencia (`:356-363`) |
| Retiro MANUAL_OUT | 110595 | 1105 | 50.000 | `debit(COLLECTION_CASH, −50.000)` pasa al crédito |
| CASH_DROP | 110510 | 1105 | 100.000 | |
| Gasto EXPENSE | 5195 | 1105 | 20.000 | |
| Sobrante de cierre (+3.000) | 1105 | 5315 | 3.000 | `:389-401` |
| Faltante de cierre (−2.000) | 5315 | 1105 | 2.000 | |

**26.9 Devolución total IVA 19 % (efectivo) de 26.1.** `refundEntry`, TX de la devolución (`sequelize-sale-refunds.repository.ts:181-182`).

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 4175 Devoluciones | 10.000 | |
| 2408 | 1.900 | |
| 1105 | | 11.900 |

Devolución del cobro redondeado de 26.7 (total): aplicado 20.430, entregado 20.400, `reversed = 30`.

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 4175 | 18.000 | |
| 2408 | 1.710 | |
| 2495 | 720 | |
| 1105 | | 20.400 |
| 5395 | | 30 |

**26.10 Cancelación.** Sin pago: no hay asiento. Pagada: no existe regla propia; se ejecuta como devolución `FULL_REMAINING` (26.9). Con propina, domicilio, pago mixto o pendiente: `CANCELLATION_CHARGES_REQUIRE_MANUAL_RECONCILIATION` / `CANCELLATION_PAYMENT_UNSUPPORTED` (`sales_cancellations/domain/cancellation.policy.ts:41-60`).

**26.11 Reclasificación de 2815.** Cargo legacy 3.000 en 2815 reclasificado a domicilio propio. `reclassifyUnclassifiedCharges` (`accounting-mappings.ts:86-110`).

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 2815 | 3.000 | |
| 4235 | | 3.000 |

Limitación: no reconoce impuesto del domicilio reclasificado.

**26.12 SUPPLIER_PAYMENT.** `move` exige `accountingConcept ∈ {OPERATING_EXPENSES, SUPPLIER_ADVANCES}` (`cash-operations.ts:77`; CHECK `cash-schema.ts:31`).

| Clasificación | Dr | Cr | Importe |
|---|---|---|---:|
| Gasto | 5195 | 1105 | 50.000 |
| Anticipo | 1330 | 1105 | 50.000 |

Sin clase → `SUPPLIER_PAYMENT_CLASSIFICATION_REQUIRED`; nunca 2205.

**26.13 Bolsa regalada (D-14).** 11.900 IVA19 + bolsa en cortesía (INC_BOLSA 73 a cargo del comercio). Cobro 11.900. `lines`: IVA 1.900, INC 73; `courtesy`: 73. `merchandiseTax = 1.900 + 73 − 0 − 73 = 1.900`; ingreso = 11.900 − 1.900 = 10.000. Exige `orders.approve` (cortesía).

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1105 | 11.900 | |
| 5195 | 73 | |
| 4135 | | 10.000 |
| 2408 | | 1.900 |
| 2495 | | 73 |
| Σ | 11.973 | 11.973 |

Limitación: devolver la bolsa regalada no revierte el INC asumido (D-16 pendiente).

**26.14 Cobro mixto (flag apagado).** 26.1 pagada 10.000 tarjeta + 1.900 efectivo.

| Cuenta | Débito | Crédito |
|---|---:|---:|
| 1345 | 10.000 | |
| 1105 | 1.900 | |
| 4135 | | 10.000 |
| 2408 | | 1.900 |

Un solo asiento, `sourceId` = menor id de pago. Bloqueado en producción (`PAYMENT_SPLIT_NOT_ENABLED`); devolución y cancelación de venta mixta no soportadas.

### 27. Mapeos y reclasificaciones

#### 27.1 `updateAccountingMapping`

- GraphQL `accounting/interfaces/graphql/accounting.gql:128`; resolver `accounting/interfaces/graphql/resolvers/accounting.resolver.ts:23-26` (`authorizedCash(context, 'manage')` = dueño o `finance.update`), `:48-49`. Lectura del diario con `audit` (`:16`).
- Lógica `accounting/application/accounting-mappings.ts:36-83`:
  1. `ensure` (siembra) y concepto válido (`:38-39`).
  2. Motivo obligatorio ≤ 500 (`:40-41`).
  3. `lockStoreMappings` (`:43`).
  4. Cuenta existe (`:44-47`).
  5. `toDefault = account.systemKey === DEFAULT_MAPPINGS[concept]` (`:49`); protegido y no default → `ACCOUNTING_CONCEPT_PROTECTED` (`:50-52`).
  6. Cuenta activa (`:53-55`); tipo igual al de la cuenta semilla (`:56-60`, `ACCOUNTING_MAPPING_TYPE`).
  7. Sin cambio → devuelve (`:64`).
  8. Cuenta exclusiva: ningún otro concepto la usa hoy ni en la bitácora (`:67-74`, `ACCOUNTING_ACCOUNT_IN_USE`); volver al default salta esta regla.
  9. `UPDATE accounting_mappings` + `INSERT accounting_mapping_changes` (`:76-81`).
- Efecto: solo asientos futuros (`resolveAccounts` lee el mapeo vigente, `ledger.ts:39-53`).
- Riesgo conocido RT-02-07: conceptos no protegidos pueden ir a cualquier cuenta del mismo tipo (p. ej. `SUPPLIER_ADVANCES → 1110`); queda auditado. RT-02-06: desactivar una cuenta mapeada (solo por SQL) bloquea la operación entera.

#### 27.2 `conceptAccountsSql` (cuentas históricas)

`accounting/application/accounting-queries.ts:94-98`: `SELECT concept, accountId FROM accounting_mappings UNION SELECT concept, previousAccountId FROM accounting_mapping_changes`. Lo usan `conceptAccounts` (`:100`), `conceptBalanceMinor` (`:124-140`, tope de 2815 y conciliación fiscal), `conceptMovementsMinor` (`:142-160`) y el P&G (`reports/application/data/profit-and-loss.ts:21-23`). Así un saldo histórico en una cuenta anterior sigue contando para su concepto (H2). Funciona porque una cuenta pertenece a un solo concepto en toda su historia (paso 8).

#### 27.3 `reclassifyUnclassifiedCharges`

`accounting-mappings.ts:86-110`; resolver `accounting.resolver.ts:50-52` (`decimalMinor(amount)`).
- `sourceId = reclass:<idempotencyKey>`; motivo y clave obligatorios (`:89-93`).
- `lockStoreMappings` antes de leer replay y saldo (`:96`).
- Tope: `amount ≤ −saldo(2815)` salvo replay (`:101-104`, `ACCOUNTING_RECLASS_EXCEEDS_BALANCE`).
- Replay conserva la fecha original para mantener el hash (`:106`); otro importe o destino con la misma clave → `ACCOUNTING_IDEMPOTENCY_CONFLICT`.
- Destinos: 4235, 2335, 2380 (`posting-rules.ts:404`).

#### 27.4 Integración del módulo de compras

1. Usar `ACCOUNTS_PAYABLE` (2205) solo al registrar la factura de compra: Dr 1435 (nuevo concepto `INVENTORY`) + Dr IVA descontable (nuevo concepto, cuenta 2408xx o 1355 según contador) / Cr 2205.
2. Pago a proveedor contra factura: nuevo tipo o nueva clasificación `ACCOUNTS_PAYABLE` en `SUPPLIER_PAYMENT_CONCEPTS` (`posting-rules.ts:249`) y en el CHECK `movementConceptColumn` (`cash-schema.ts:31`): Dr 2205 / Cr 1105. Hoy está prohibido a propósito (R7.02).
3. Anticipos 1330 existentes: aplicar con un `ADJUSTMENT` Dr 2205 / Cr 1330 al llegar la factura (no re-contabilizar los pagos viejos).
4. Costo de ventas: nuevo concepto `COST_OF_SALES` (6135) e `INVENTORY` (1435), emitidos solo con importe > 0 para no romper hashes (25.4).
5. Proteger los conceptos que una conciliación lea (2205 si se concilia con facturas).
6. Agregar los conceptos nuevos al final de `CONCEPTS` y sus mapeos por defecto; `ensureAccountingSchema` los siembra.

### 28. Caja

#### 28.1 Ciclo

```mermaid
stateDiagram-v2
  [*] --> OPEN: open (conteo por denominación, origen, medios habilitados)
  OPEN --> CLOSING: begin(version)
  CLOSING --> PENDING_APPROVAL: count con diferencia mayor a la tolerancia
  CLOSING --> CLOSING: count dentro de tolerancia, recount
  PENDING_APPROVAL --> CLOSING: approve (otro supervisor o modo operador único confirmado)
  PENDING_APPROVAL --> PENDING_APPROVAL: recount
  CLOSING --> CLOSED: finalize (retenido, traslado, asiento de diferencia)
  CLOSED --> [*]
```
`cash_management/application/use-cases/cash-operations.ts` (`open`, `move`, `payout`, `reverse`, `begin`, `count`, `recount`, `validateClose`, `approve`, `finalize`); estados en `cash-schema.ts:14`. Apertura: `amount ≥ minimumFloatMinor`, una sesión no cerrada por caja, base retenida anterior obliga `PREVIOUS_SESSION`, diferencia de custodia con nota, origen documentado si no es la sesión previa, medios de pago habilitados obligatorios. `businessDate` de la sesión = UTC − 5 fijo (`cash-operations.ts:70`, H-28-01).

#### 28.2 Fórmulas

- Saldo esperado: `expected = apertura + Σ IN − Σ OUT` (`cash_management/domain/services/cash-money.ts` `balance()`; incremental `nextBalance`, `cash-state.ts:13`, que exige saldo ≥ 0 salvo en cierre).
- Cobro en efectivo (`cash-money.ts:37-42`): `físico = physicalTotal(aplicado, política)`; `recibido % unidad = 0`; `recibido ≥ físico`; `vuelto = recibido − físico`; `roundingDelta = físico − aplicado` (≤ 0). `SALE_CASH IN = físico`.
- Ejemplo: apertura 200.000; venta 26.1 (recibe 20.000, vuelto 8.100) → esperado = 200.000 + 11.900 = 211.900; físico real = 200.000 + 20.000 − 8.100 = 211.900.
- Redondeo: `DOWN` solo con `cashRoundDown=true` y total no representable (`register-sale-payment.ts:54`); nunca a 0 (`CASH_ROUNDING_TO_ZERO`, `cash-money.ts:34`); pérdida máxima por venta = unidad − 1 minor ($49,99), sin tope por turno (PAY-12).
- Vuelto disponible: `vuelto ≤ expectedBalanceMinor` (`CHANGE_UNAVAILABLE`, `register-sale-payment.ts:55`).
- Cierre: `varianceMinor = contado − esperado`; aprobación si `|variance| > closingToleranceMinor` (`cash-state.ts:14`); asiento de 5315 al finalizar.
- Propinas: entran a caja con el cobro (`SALE_CASH` = mercancía + propina + domicilio cobrados en efectivo) y quedan en 2380; no hay salida `TIP_PAYOUT` (H-25-02).
- Devoluciones en efectivo: `REFUND_CASH OUT` en la **sesión activa** del operador (`sequelize-sale-refunds.repository.ts:193-210`), múltiplo de la unidad y ≤ saldo esperado.

#### 28.3 Qué afecta el efectivo físico

| Afecta `expectedBalanceMinor` | No lo afecta |
|---|---|
| `SALE_CASH` (efectivo cobrado, físico), `REFUND_CASH`, `MANUAL_IN`, `MANUAL_OUT`, `EXPENSE`, `SUPPLIER_PAYMENT`, `DELIVERY_PAYOUT`, `CASH_DROP`, `CLOSING_TRANSFER`, `REVERSAL` | Cobros y devoluciones con tarjeta, transferencia, billetera u otro (van a 1345 y a `sale_payments`, sin `cash_movements`); el vuelto (nunca se registra como movimiento); el redondeo (va a 5395) |

Dirección por tipo:
- Operativa: `MANUAL = {MANUAL_IN: IN, MANUAL_OUT: OUT, EXPENSE: OUT, SUPPLIER_PAYMENT: OUT, CASH_DROP: OUT}` (`cash-operations.ts:28`); `payout` = `DELIVERY_PAYOUT OUT`; `REVERSAL` = opuesta al original (`:80`).
- Contable: `MOVEMENT_DIRECTION` (`posting-rules.ts:256-265`) incluye además `DELIVERY_PAYOUT`, `TIP_PAYOUT`, `CLOSING_TRANSFER` como OUT; otra dirección → `ACCOUNTING_MOVEMENT_DIRECTION` (corrige RT-02-04).

#### 28.4 Pagos a proveedores

- Hoy: `move({type:'SUPPLIER_PAYMENT', accountingConcept, reference obligatoria})` → gasto (5195) o anticipo (1330).
- Con el módulo de compras: **una compra no es un retiro ni un gasto nuevo**. La compra genera Dr 1435/IVA descontable / Cr 2205 sin tocar caja; el pago en efectivo es el único movimiento de caja (Dr 2205 / Cr 1105). Registrar la compra como `EXPENSE` o `SUPPLIER_PAYMENT` gasto duplicaría el costo (gasto + costo de ventas) y dejaría 1435 sin entrada.
- Pagos por banco no deben pasar por `cash_movements`: requieren un flujo de tesorería propio (no existe).
- Puntos de integración: `SUPPLIER_PAYMENT_CONCEPTS` (`posting-rules.ts:249`), CHECK `cash-schema.ts:31`, `move` (`cash-operations.ts:75-77`), `cashMovementEntry` (`posting-rules.ts:289-291`).

#### 28.5 Hallazgos de §28

- **H-28-01 (P3)** `cash-operations.ts:70`: `businessDate` de la sesión con desfase fijo de −5 h y `journal.ts:86` con `America/Bogota` por defecto; ninguno usa la zona del comercio (D-2). Correcto mientras solo opere Colombia.
- RT-04-02..05 (mutantes vivos en `PAYMENT_AMOUNT_MISMATCH`, `cashRoundDown`, `INSUFFICIENT_CASH` y `balance()`): brechas de prueba, siguen abiertas según RT-04.

### 29. P&G

#### 29.1 Fuentes y consultas

| Pieza | `archivo:línea` |
|---|---|
| Query `profitAndLoss(from, to)` (permiso de caja `audit`) | `reports/interfaces/graphql/schema.gql:121-144`; `reports/interfaces/graphql/resolvers/reports.resolver.ts:68-90` |
| Reporte `financial.profit` (tabla y exporte) | `reports/application/data/report-data.service.ts:197`, `:271-288` |
| Carga | `reports/application/data/profit-and-loss.ts:16-26`: `trialBalance(from,to)` + `conceptAccounts` filtrado a `PL_REVENUE_CONCEPTS` |
| Cálculo | `reports/application/data/report-data.helpers.ts:520-563` (`buildProfitAndLoss`) |
| Filas | `:566-580` (`profitAndLossRows`) |
| Rótulos D-15 | `:474-484` (`PL_REASON_NO_COST`, `profitAndLossLabels`) |
| Admin | `ADMIN/finance/accounting/ProfitTab.tsx:12-14` (query), `:46` (`labelsFor(incomplete)`), `:62-67` |

#### 29.2 Clasificación y fórmulas

- `INCOME` por concepto mapeado (vigente o histórico): `SALES_RETURNS` → devoluciones (débito − crédito); `SALES_REVENUE` y `DELIVERY_REVENUE` → ingreso operacional (crédito − débito); otro `INCOME` → otros ingresos.
- `COST` (grupo 6) → costo; `costRecorded` = hubo algún movimiento.
- `EXPENSE` (grupo 5, incluye 5315 y 5395) → gastos.
- Pasivos (2408, 2495, 2380, 2335, 2815) y activos nunca entran.
- `netRevenue = operatingRevenue − salesReturns`; `grossProfit = netRevenue − cost`; `operatingProfit = grossProfit − expenses`; `netProfit = operatingProfit + otherIncome`; `grossMargin = grossProfit / netRevenue` en puntos básicos, **null** si no hay costo o ingreso neto 0.
- `incomplete = incompleteReasons.length > 0`; hoy la única razón es `sin costo de ventas`.
- D-15: sin costo, rótulos "Ingresos netos (sin costo de ventas)", "Ingresos operacionales menos gastos (sin costo de ventas)", "Ingresos menos gastos registrados (sin costo de ventas)". El exporte añade "Margen bruto: No disponible" y "Resultado incompleto: Sí: sin costo de ventas", y una nota que deja pendiente la clasificación del domicilio (D-6).

#### 29.3 Ejemplo de referencia (RT-02 §4, verificado en integración)

Datos: ventas `netTotal` 277.000 = base 250.000 + IVA 19.000 + INC 8.000 (250.000 + 19.000 + 8.000 = 277.000); propina 10.000 (recaudo 277.000 + 10.000 = 287.000, de los cuales 108.000 con tarjeta); gasto SUPPLIER_PAYMENT clasificado gasto 20.000; luego devolución total de una venta IVA de 119.000 (base 100.000 + IVA 19.000).

| Línea | Antes | Después de la devolución | Aritmética |
|---|---:|---:|---|
| Ingresos operacionales (4135) | 250.000 | 250.000 | — |
| Devoluciones (4175) | 0 | −100.000 | base devuelta |
| Ingresos operacionales netos | 250.000 | 150.000 | 250.000 − 100.000 |
| Costo de ventas | 0 (sin registrar) | 0 | — |
| Ingresos netos (sin costo) | 250.000 | 150.000 | |
| Gastos (5195) | −20.000 | −20.000 | |
| Ingresos menos gastos (sin costo) | 230.000 | 130.000 | 250.000 − 20.000; 150.000 − 20.000 |
| Margen bruto | No disponible | No disponible | `grossMargin = null` |

Control: 2408 = 19.000 → 19.000 − 19.000 = 0; 2495 = 8.000; 2380 = 10.000; 1105 = 200.000 (apertura) + (287.000 − 108.000) − 20.000 = 359.000 → 359.000 − 119.000 = 240.000. Recaudo 287.000 → 287.000 − 119.000 = 168.000.

#### 29.4 Qué completa el módulo de compras

Costo de ventas por venta (Dr 6135 / Cr 1435 al vender, costo congelado por línea), costo promedio (R7.04), recetas (R7.05), IVA descontable, mermas. Con `costRecorded=true` el P&G vuelve a rotular "Utilidad" y calcula margen. Pendiente de contador: domicilio como ingreso operacional (D-6), cierre de periodo (R7.08).

Pruebas: `reports/__tests__/profit-and-loss.test.ts`, `report-data.integration.test.ts`, `report-export.test.ts`, `accounting/__tests__/rt02-reference.integration.test.ts`.

## Parte IX — Inventario y devoluciones

### 30. Inventario

#### 30.1 Magnitudes

- **Físico** = `product_models.stock` / `products_extras.stock` (no hay conteo físico separado).
- **Reservado** = Σ (`quantity − consumedQty − releasedQty`) de `inventory_reservations` ACTIVE (`inventory-ledger.ts:74-90`).
- **Disponible** = `max(0, físico − reservado)` (`stock/service/index.ts:125-129`); toda venta directa vende del disponible; la cuenta que se cobra consume primero sus propias reservas.
- **Kardex** = `stock_history (pId, delta, type, meta)`; invariante: `stock = Σ delta` por producto gestionado (`stock/infrastructure/repositories/stock-reconciliation-sql.ts:1-33`).

```mermaid
flowchart TB
  subgraph Reservas [inventory_reservations]
    RA[ACTIVE] -->|releaseItems, releaseSession, syncManagement off| RR[RELEASED]
    RA -->|consumeSession al cobrar| RC[CONSUMED]
  end
  subgraph Fisico [product_models.stock y stock_history]
    S[stock]
  end
  M[addItems mesa o save pendiente] -->|reserve con lock y faltante| RA
  V[registerSalesStore] -->|decrementStock DECREMENT negativo| S
  RF[Devolución RESTOCK] -->|increaseInventory RESTOCK SALE_REFUND| S
  RS[restockProduct] -->|RESTOCK by manual| S
  AJ[updateManageStock] -->|ADJUST manage-stock enabled o disabled| S
  OB[saldo de apertura] -->|RESTOCK initial o ADJUST opening-balance| S
  RA -.->|enqueue| OX[outbox_events INVENTORY_AVAILABILITY_CHANGED]
  S -.->|recordAvailabilityChange| OX
  OX -.->|relay post-commit| WS[suscripciones de stock]
```

#### 30.2 Movimientos

| Movimiento | Cuándo / quién | Campos | Invariantes | Eventos | Pruebas |
|---|---|---|---|---|---|
| Reserva (no es kardex) | `addItems` de mesa, guardar pendiente; empleado con `tables`/`orders` | `inventory_reservations`: `unitType`, `unitId`, `sourceType` (`TABLE_SESSION_ITEM`/`PENDING_SALE_LINE`), `sourceId`, `sessionId`, `tableId`, `quantity`, `consumedQty`, `releasedQty`, `status`, `version` | Lock ordenado y `firstShortfall` antes de insertar (`inventory-ledger.ts:114-150`); UNIQUE `(sourceType, sourceId, unitType, unitId)`; unidades sin control no se reservan | outbox | `tables/__tests__/table-groups.integration.test.ts`, `rt05-stock-integrity` |
| Liberación (`RELEASED`) | Anular línea, cancelar cuenta/pendiente, eliminar pendiente, desactivar control | `releasedQty = quantity − consumedQty` | Solo filas ACTIVE (`:224-232`) | outbox | ídem; mutante M03 sobrevive (no se audita `releasedQty`) |
| Consumo (`CONSUMED`) | Cobro de mesa o pendiente, dentro de la venta | `consumedQty = quantity − releasedQty` | Antes del `DECREMENT` (`register-sale.usecase.ts:194`, `pending-sales.service.ts:334`) | outbox | `table-sale.integration.test.ts`, `pending-sales.integration.test.ts` |
| `DECREMENT` | Venta (producto y extras) | `delta = −q`, `meta.requested`; sin control: `delta 0`, `meta.bypassed` | `q ≤ disponible` salvo `allowNegativeStock`; lock de fila (`service/index.ts:102-140`) | outbox + `afterCommit` | `concurrent-sales`, `rt05-model-stress` |
| `RESTOCK` manual | `restockProduct(stock objetivo)`; admin | `delta = objetivo − actual`, `meta.by='manual'` | TX + `findByIdForUpdate` (corrige RT-05-02, `stock.resolver.ts:226-259`); objetivo < actual rechazado; igual = sin cambio | outbox + `afterCommit` | `rt05-stock-integrity [RT-05-02]` |
| `RESTOCK` devolución | Devolución `disposition=RESTOCK` (efectivo al completar, externa al confirmar) | `meta.reason='SALE_REFUND'`; extras por `extraDelta` | Una vez por ítem (UNIQUE de la devolución) | outbox | `refund-rules.integration.test.ts:71` |
| `RESTOCK initial` / `ADJUST opening-balance` | Alta del producto con stock; migración de saldo de apertura | `meta.initial=true` o `meta.reason='opening-balance'` | Deja `stock − kardex = 0` (`stock-reconciliation-sql.ts:54-61`) | — | `stock-reconciliation.integration.test.ts` |
| `ADJUST` manageStock | `updateManageStock` (H4/H7) | `manage-stock-enabled`/`disabled` | Sin cambio de estado = no-op (corrige RT-05-01, `sequelize.controller.repository.ts:81`); al desactivar guarda `previousStock` y deja 0; al activar restaura `stock ‖ previousStock` (`:84-85`); `syncManagement` libera o recompromete mesas y pendientes | outbox | `manage-stock.integration.test.ts`, `rt05-stock-integrity [RT-05-01/03]` |
| `RESERVE`/`RELEASE` legacy | API `reserveStock`/`releaseReservation` sin llamadores | mueven stock físico | Sin invariantes (RT-05-07) | — | documentado |

#### 30.3 Conciliación y `manageStock`

- `stockReconciliation`: productos gestionados no archivados con `stock ≠ Σ delta` (`stock-reconciliation-sql.ts:26-33`); también alimenta `tax:diagnostics` (`tax-diagnostics.ts:119-123`).
- `manageStock` off (H4): stock a 0, reservas liberadas, ventas con `DECREMENT bypassed`. On (H7): restaura `previousStock` solo si venía desactivado; recompromete mesas abiertas y pendientes activos sin comprobar faltante (`inventory-ledger.ts:240-310`, H-30-02).

#### 30.4 Hallazgos de §30

- **H-30-01 (P3)** `stock-reconciliation-sql.ts:26-33` solo concilia `product_models`; los extras también escriben `stock_history` (pId = exPid) y nadie verifica `stock = Σ delta` para ellos.
- **H-30-02 (P3)** `syncManagement(enable)` reinserta reservas sin `firstShortfall`: el reservado puede superar el físico (decisión pendiente en RT-05-03).
- **H-30-03 (P3)** No existe ajuste negativo operativo (`restockProduct` rechaza bajar stock): mermas, vencidos y conteos a la baja no tienen flujo; solo el saldo de apertura usa `ADJUST` negativo.
- Pendiente (orquestador): carrera de restock de extras en `product_extras/…/product-extra.resolver.ts:204`.

### 31. Cancelaciones y devoluciones

#### 31.1 Figuras y estados

| Figura | Ruta | Efecto |
|---|---|---|
| Rechazo de pedido no pagado | `rejectUnpaidOrder` (`sales_cancellations/infrastructure/repositories/sequelize-cancellation-operation.repository.ts:168-207`) | `RECHAZADA`; exige sin pagos, sin devoluciones y **sin líneas** (`:188`, `CANCELLATION_UNPAID_INVENTORY_UNVERIFIED`): un pedido con carrito no se puede rechazar por esta vía |
| Cancelación de mesa / pendiente | `cancel` / `setStatus CANCELLED` / `remove` | Libera reservas; sin dinero |
| Cancelación de venta pagada | `manage-sale-cancellation.usecase.ts:90` → devolución `FULL_REMAINING` con operación recuperable (`PREPARED → RECOVERY_REQUIRED`) | Requiere un solo cobro confirmado, mercancía = cobro, sin domicilio ni propina (`cancellation.policy.ts:32-62`) |
| Devolución parcial / total | `scope SELECTED` / `FULL_REMAINING` (`manage-sale-refunds.usecase.ts:103-158`) | `sale_refunds` + `sale_refund_items` |
| Reembolso efectivo | `COMPLETED` inmediato, `REFUND_CASH` en la sesión activa | Asiento y reposición al instante |
| Reembolso externo | `PENDING_EXTERNAL` → `confirmExternal` con segundo aprobador (`:294-335`, `:314-316`) | Asiento y reposición al confirmar |
| Retiro de externa pendiente | `withdraw` / `cancel` (`:337`) | Sin asiento |

```mermaid
stateDiagram-v2
  [*] --> COMPLETED: request en efectivo (REFUND_CASH, asiento, RESTOCK)
  [*] --> PENDING_EXTERNAL: request con tarjeta, transferencia u otro
  PENDING_EXTERNAL --> COMPLETED: confirmExternal (externallyVerified, otro supervisor)
  PENDING_EXTERNAL --> CANCELLED: cancel o withdraw
  COMPLETED --> [*]
  CANCELLED --> [*]
```
La venta conserva `idStatus` CONCLUIDA; `settlement.state` pasa a parcial o `FULLY_REFUNDED` (REF-13).

#### 31.2 Cálculo (`sales_refunds/domain/refund-math.ts` y `manage-sale-refunds.usecase.ts`)

1. Base devolvible (`manage-sale-refunds.usecase.ts:94-101`): mercancía neta; nunca propina ni domicilio; en efectivo sin redondeo ≤ efectivo liquidado.
2. Reparto por línea (`:65-74`, `:82-93`): con `taxEngineVersion ≥ 1` el peso es `taxBase + taxAmount` del snapshot (H6); líneas sin snapshot reparten el resto por bruto; `allocateMerchandise` por mayor residuo con desempate por `lineId` (`refund-math.ts:21-51`).
3. Importe por unidades: `refundDelta = ⌊neto × (previo + q) / vendidas⌋ − ⌊neto × previo / vendidas⌋` (`:54-63`): la suma de parciales = total.
4. Impuesto: `refundTaxDelta` (`:73-82`): porcentual `⌊impuesto × devueltoAcumulado / neto⌋` telescópico; PER_UNIT `⌊impuesto × unidades / vendidas⌋` (73 por unidad, RT-03-07).
5. Extras: `extraDelta` telescópico (`:85-91`).
6. Efectivo con redondeo: `roundedCashRefund` (`:109-128`), múltiplo de la unidad, nunca más de lo cobrado; el residuo vuelve a 5395.
7. Tope: total ≤ base devolvible (`manage-sale-refunds.usecase.ts:158`); unidades ≤ vendidas − devueltas (`REFUND_QUANTITY_EXCEEDED`).
8. Contable: `recordRefundPayment` con `loadRefundTaxFacts` (por familia, desde `sale_refund_items`) → Dr 4175 base + Dr 2408/2495 / Cr cobro + Cr 5395 (`posting-rules.ts:193-228`); fecha = `confirmedAt` en Bogotá.
9. Inventario: solo `disposition=RESTOCK` repone (`manage-sale-refunds.usecase.ts:139-140`, `:284`); `DAMAGED`/`NO_STOCK` no.

#### 31.3 Casos

| Caso | Resultado | Aritmética / referencia |
|---|---|---|
| IVA 19 % total | Dr 4175 10.000 + Dr 2408 1.900 / Cr 1105 11.900 | 26.9 |
| INC 8 % total (tarjeta, externa) | Al confirmar: Dr 4175 10.000 + Dr 2495 800 / Cr 1345 10.800 | 10.800 − 800 = 10.000 |
| Parcial con residuo | Línea 7 × 1.000 IVA19 incluido = 7.000; base = round(7.000 / 1,19) = 5.882,35; IVA = 1.117,65 (111.765 minor). Devolver 1: importe = 700.000 × 1 / 7 = 100.000 minor (1.000); IVA = ⌊111.765 × 100.000 / 700.000⌋ = ⌊15.966,43⌋ = 15.966 (159,66); base 840,34. Tercera unidad: ⌊111.765 × 3/7⌋ − ⌊111.765 × 2/7⌋ = 47.899 − 31.932 = 15.967 (159,67). Siete devoluciones suman 111.765 exacto | `refund-math.ts:73-82` |
| Descuento | Se devuelve lo pagado por la línea (peso = snapshot neto), nunca el precio de lista. Ej. 26.7 total: 4175 18.000 + 2408 1.710 + 2495 720 | `paidWeights` |
| Extras | Importe dentro del neto de la línea; stock del extra por `extraDelta` | `sequelize-sale-refunds.repository.ts:256-263` |
| Bolsa PER_UNIT | 3 bolsas = 219 de INC; devolver 1 → ⌊219 × 1 / 3⌋ = 73 | RT-03-07 |
| Bolsa regalada | El INC asumido (5195/2495) no se revierte | D-16 pendiente |
| Propina | Nunca se reembolsa (D-3); bloquea la cancelación total | `cancellation.policy.ts:57-60` |
| Domicilio y su impuesto | No reversible en el sistema; bloquea la cancelación total | R6.04 bloqueado (TIP-12) |
| Redondeo | Efectivo entregado ≤ cobrado, residuo a 5395 | 26.9 segundo cuadro |
| Mixto | `CANCELLATION_PAYMENT_UNSUPPORTED`; sin reversión por pago | `cancellation.policy.ts:41-42` |
| Venta sin `taxEngineVersion` | Todo a 4175, sin reversión de impuesto | `posting-rules.ts:213` |
| Externa pendiente | Sin asiento ni pasivo hasta confirmar (2810 propuesto, REF-3) | SPEC §18 |

Residuos: totales exactos por construcción telescópica; los parciales pueden diferir en 0,01 entre pasos (159,66 vs 159,67) y entre líneas por el desempate por `lineId`, distinto del motor (orden de entrada, MON-7).

#### 31.4 Reutilización para devoluciones a proveedor

Reutilizable: `refund-math.ts` completo (`allocateMerchandise`, `refundDelta`, `refundTaxDelta` con PER_UNIT, `extraDelta`) como funciones puras sobre una factura de compra con snapshot por línea; el patrón `idempotencyKey + requestHash`, `lockSale` (lock del documento), estados `PENDING_EXTERNAL → COMPLETED` con segundo aprobador y `refundEntry` como plantilla (Cr 1435 inventario + Cr IVA descontable / Dr 2205 o caja). No reutilizable: `refundableBase` (asume cobro del cliente), `roundedCashRefund` (efectivo del turno) y la reposición `RESTOCK` (en proveedor es salida: `DECREMENT` con razón propia). Requiere nota crédito del proveedor y terceros en líneas (R7.09).

#### 31.5 Pruebas

`sales_refunds/__tests__/refund-rules.integration.test.ts` (tope, duplicados, idempotencia), `cash_management/__tests__/sale-refund-cancel.integration.test.ts` (parcial, total, periodo, netos), `manage-sale-refunds.tax.test.ts`, `sales_cancellations` (recuperación de cancelación), `rt02-reference` (devolución IVA del caso de referencia).
