# RT-06 — Frontend, GraphQL, contratos y permisos

Rama `feat/tax-engine` (5 lotes sin commitear). Solo SQLite. No se tocó código productivo: los mutantes se aplicaron sobre copias de respaldo y se revirtieron, verificando con `cmp`.
Fecha: 2026-12-01.

## 1. Baseline

| Repo | Comando | Resultado |
|---|---|---|
| pkg-hook | `npx jest --runInBand` | 34 suites, 309 tests OK |
| pkg-components | `npx jest --runInBand` | 89 suites, 620 tests OK |
| admin | `npx jest --config jest.config.ts --runInBand src` | 87 suites, 533 tests OK |
| admin | `npx tsc --noEmit -p .` | exit 2, 1149 errores TS (preexistentes); ver RT-06-05 |

- **N7 (suites que no se ejecutan).** `pkg-hook/jest.config.ts:8` define `testMatch: ['**/?(*.)+(spec|test).ts']`, así que nunca se ejecutan estas 3 suites `.tsx`:
  - `useTaxes/useUnclassifiedProducts.test.tsx`
  - `useCreateCategoryProduct/useCreateCategoryProduct.test.tsx`
  - `usePaginatedCategories/index.test.tsx`

  En el admin, `electron/src/services/startNextServer.test.ts` queda fuera de `testMatch`. pkg-components cubre `.tsx`.
- **Imports rotos contra pkg-hook.** `useReport` y `CHANGE_STATE_STORE_ORDER` no tienen consumidores vivos. `GET_ALL_SALES` existe, duplicado en `useSales/queries.ts:3` y `useChartData/queries.ts:3`. Con tsc sí aparecen:
  - `verifyPriceInRange` y `MemodivProductSimple`, importados por `src/container/product/product/food.tsx`, archivo muerto sin importadores;
  - los tipos de `ViewOrder` (RT-06-05).

## 2. Archivos creados (solo pruebas)

- `front-back-server/src/shared/infrastructure/authorization/__tests__/rt06-permission-matrix.test.ts`: ejecuta `applyAuthorization` y `enforcePolicy` reales con `getMembership` simulado por rol, `canAccessReport` y las suscripciones de `wsSchema` reales.
- `front-back-server/src/modules/status_order/__tests__/rt06-client-tamper.integration.test.ts`: ejecuta el resolver real `registerSalesStore` en modo financiero sobre SQLite (`tenant-sandbox`), con 33 payloads alterados y 30 carritos con semilla comparados entre POS y back.
- `pkg-hook/src/hooks/useSales/helpers/rt06-front-guards.test.ts`: cubre `resolveCartLineTax`, `withCartTaxes` y `cartLinesTotal`.
- `front-admin-storev2/src/container/finance/taxes/rt06-sum-money.test.ts`: cubre `sumMoney` e `isTaxedRow`.

Estado al cierre:

| Prueba | Tests | Resultado |
|---|---|---|
| Matriz de permisos | 19 | 17 pasan, 2 fallan (RT-06-01) |
| Manipulación desde el cliente | 27 | 26 pasan, 1 falla (RT-06-04) |
| pkg-hook | 8 | 8 pasan |
| admin | 4 | 3 pasan, 1 falla (RT-06-06) |

Las pruebas que fallan son las pruebas de los hallazgos.

## 3. Manipulación desde el cliente (resolver real, SQLite, modo financiero)

Oráculo: la regla de negocio y una cabecera persistida en `orders_statuses`.

| Caso | Resultado | ¿Cabecera persistida? | ¿Filtra internals? |
|---|---|---|---|
| Total −1 peso | `pricing.mismatch` | no | no |
| `ProPrice`/`priceProduct` = 1 con total = 1 | rechazo (manda el catálogo) | no | no |
| `ProPrice` = 1 con total del catálogo | éxito con el precio del catálogo (11.900) | sí | no |
| Propina −100, 0,001, `"abc"`, `Infinity` | `tip.invalid` | no | no |
| Propina > neto | `tip.exceeds_net` | no | no |
| Cantidad 0, −1 | rechazo, **mensaje ambiguo** (RT-06-04) | no | no |
| Cantidad 1,5 y 1e20 | `Validation error` (joi) | no | no |
| Cantidad null | `pricing.mismatch` | no | no |
| Cantidad `"2"` | éxito (coerción aceptable) | sí | no |
| Descuento −5 %, 150 % o tipo inválido | rechazo, **mensaje ambiguo** (RT-06-04) | no | no |
| Descuento AMOUNT > subtotal | `PAYMENT_AMOUNT_MISMATCH` | no | no |
| `pCodeRef` duplicado con otro contenido | "Verifica el pago original: la evidencia no existe o no coincide" | 1 sola, neto original intacto | no |
| `pId` de otro tenant | rechazo, **mensaje ambiguo** | no | no |
| `cashSessionId` ajeno | `SESSION_NOT_FOUND` | no | no |
| `payId`/`methodId` ajeno | `PAYMENT_KIND_UNKNOWN` | no | no |
| `tableId` ajeno o con inyección (`x' OR 1=1 --`) | `table.invalid` | no | no |
| `taxCode` inexistente (`IVA_99`) | `tax.resolution` | no | no |
| `input` null, `[]` o `pId` null | rechazo (`No products to add` o joi) | no | no |
| `totalProductsPrice` null | rechazo, **mensaje ambiguo** | no | no |
| Total 1e300 | `INVALID_AMOUNT` | no | no |
| `free: true` desde el cliente | **éxito, neto 0** (RT-06-02) | sí | no |
| Descuento 100 % | **éxito, neto 0** (RT-06-02) | sí | no |

En los 33 mensajes no hubo fugas de SQL, stack ni rutas. Se buscó con la expresión `/SQLITE|Sequelize|SELECT |INSERT |\n\s+at |node_modules|\.ts:\d+/`.

## 4. Consistencia front/back

- **30 carritos con semilla.** La semilla `LCG(20261201)` genera carritos con estos ingredientes:
  - productos IVA 19 % incluido, IVA 19 % excluido con precio impar, IVA 5 % excluido, INC 8 %, excluido y sin código;
  - extras con precios 1.500 y 2.333;
  - bolsa `INC_BOLSA` (por unidad);
  - descuentos PERCENT de 5 a 20 % y AMOUNT de 777;
  - propina del 10 %.

  El total del POS se calcula con `resolveCartLineTax` de pkg-hook y las mismas opciones de `exactMerchandise`. Se compara con la cabecera persistida por el back (`netTotal`, `taxIncludedTotal`, `taxAddedTotal`, `tip`). **0 diferencias en 30 de 30.** El back además rechaza cualquier diferencia de 1 centavo (`checkout.netTotal`).
- **Limitación.** No se cubrió el domicilio, porque requiere una cotización de `delivery` con revisión.
- **NO EJECUTADO** por presupuesto:
  - `receipt-totals` frente al snapshot persistido;
  - CSV/XLSX de `report-data.service` frente a la query GraphQL del mismo periodo.

  Quedan pendientes.
- **Diferencia de regla (SOSPECHA, sin impacto observado).** El back calcula `included = product ?? store` (`resolve-line-tax.ts`). El POS calcula `product ?? effectiveTaxIncluded ?? store` (`line-tax.utils.ts:83`). Coinciden mientras `taxPreview.included` se derive de la misma regla. Una vista previa desactualizada se recupera por `pricing.mismatch` → `REFRESH_TAX_FIELDS`.

## 5. Matriz de permisos (backend real, `applyAuthorization`)

Roles usados:

| Rol | Dueño | Permisos |
|---|---|---|
| owner | sí | `fullPermissions` |
| admin | no | `fullPermissions` |
| cashier | no | `orders` r/c/u, `finance.create`, `products.read`, `tables` r/c/u |
| limited | no | `orders` r/c |
| noFinance | no | `orders` r/c/u/cancel, `products` r/c/u, `categories` r/u, `inventory.read`, `settings.read`, `reports` r/export |

Resultados (A = permitido, F = FORBIDDEN):

| Operación | owner | admin | cashier | limited | noFinance |
|---|---|---|---|---|---|
| `updateStoreLegalProfile` | A | F | F | F | F |
| `cancelScheduledTaxProfileVersion` | A | F | F | F | F |
| `updateAccountingMapping` | A | A | F | F | F |
| `reclassifyUnclassifiedCharges` | A | A | F | F | F |
| `profitAndLoss` / `trialBalance` | A | A | F | F | F |
| `taxReport` | A | A | F | F | F |
| `taxProfileImpact` (`settings.read`) | A | A | F | F | **A** |
| `stockReconciliation` (`inventory.read`) | A | A | F | F | **A** |
| `getCashMovements` | A | A | F | F | F |
| `recordCashMovement` | A | A | A | F | F |
| `reverseCashMovement` | A | A | F | F | F |
| `cancelUnpaidSaleOrder` / `requestFullSaleCancellation` | A | A | F | F | A |
| `requestReportExport` (política) | A | A | F | F | A |
| Exportes `financial.*` (`canAccessReport`) | A | A | F | F | **F** |
| `editOneCategoryProduct` / `editProductFoods` | A | A | F | F | A (impuesto aparte, vía `canManageStoreSettings`) |
| `updateProductCategory` | A | A | F | F | **A** (RT-06-03) |
| `registerSalesStore` | A | A | A | A | A |
| Owner de A operando en tienda B | TENANT_ACCESS_DENIED | | | | |
| Sin sesión | UNAUTHENTICATED | | | | |

- **Descargas de otro usuario.** `resolveDownload` y `retry` exigen `ownsJob` y además `canAccessReport` sobre cada `reportId`, en `report-request.service.ts:151-157,206-213`. Esto ya está cubierto por `report-permissions.test.ts`.
- **Suscripciones** (ver RT-06-01):
  - `newStoreOrder`, `cashManagementChanged`, `tableActivity`, `pendingSalesActivity` y `accessChanged` autorizan al suscriptor o por evento.
  - `StockUpdatedById`, `StockUpdatedAll` y `reportJobUpdated` **no autentican**.

## 6. Hallazgos

### RT-06-01 · P1 · REPRODUCIDO — Suscripciones WS sin autenticación filtran stock y jobs de exporte entre tenants
- **Ubicación:** `src/ws-schema.ts:136-160` (`StockUpdatedById`), `:162-187` (`StockUpdatedAll`) y `:195-224` (`reportJobUpdated`). `src/server.ts:353-375`: `onConnect` acepta sockets sin `authorization`.
- **Entrada:** socket sin `connectionParams` que envía `subscription { StockUpdatedAll(idStore:"victim-store"){pId newStock} }` y `reportJobUpdated(jobId:"job-1"){idUser fileName idStore}`.
- **Esperado:** rechazo, como hace `newStoreOrder`, que exige token, membresía y `orders.read`.
- **Obtenido:** el socket recibe `{"pId":"p-secret","newStock":42}` y `{"jobId":"job-1","idUser":"u-victim","fileName":"ventas.xlsx","idStore":"victim-store"}`.
- **Causa raíz:** el `withFilter` solo compara argumentos. No llama a `authorizeCashSubscriber` ni comprueba membresía. `idStore` no es secreto; `jobId` sí lo es, pero no se valida que el job pertenezca al suscriptor.
- **Prueba que falla:** `rt06-permission-matrix.test.ts` › "RT-06 suscripciones WS" (2 tests).

### RT-06-02 · P2 · REPRODUCIDO — Cortesía y descuento del 100 % sin permiso específico
- **Ubicación:** `register-sale.usecase.ts:420` (`isFree: item.free === true`), `sale-pricing-policy.ts` (`normalizeSaleDiscount`, admite hasta 100 %) y `operation-policies.ts:344` (`registerSalesStore: can(SELLING)`). El catálogo de permisos no tiene acción para descuentos ni cortesías.
- **Entrada:** el rol `limited` (`orders.create`) envía `input[].free=true` o `discount {PERCENT, 100}`.
- **Esperado:** que un regalo de mercancía exija un permiso o una aprobación distintos de vender.
- **Obtenido:** `success:true`, cabecera con `netTotal = 0`.
- **Diferencia:** el back no confía en el precio del cliente, pero sí confía en su decisión de regalar.
- **Prueba:** `rt06-client-tamper` › "HECHO: cortesía…" (documenta el comportamiento; pasa).

### RT-06-03 · P2 · SOSPECHA (reproducido a nivel de política) — Cambio indirecto del impuesto sin `settings.update`
- **Ubicación:** `products.resolver.ts:536` (`updateProductCategory`) y `operation-policies.ts:315` (`products.update`).
- **Entrada:** el rol `noFinance` reasigna un producto a una categoría con otro `taxCode` o `eaId`.
- **Esperado:** el mismo criterio R2.08 que `editProductFoods` y `editOneCategoryProduct` (`canManageStoreSettings`).
- **Obtenido:** la política lo permite. El impuesto efectivo heredado cambia sin ese guard.
- **Falta comprobar:** no se ejecutó el servicio contra SQLite para confirmar que el `taxCode` efectivo cambia en la venta.

### RT-06-04 · P2 · REPRODUCIDO — Errores de validación definitivos se responden como resultado de pago ambiguo
- **Ubicación:** `register-sale.usecase.ts:525-532` (fallback de `classifyFailure` con `financialEnabled`). `positiveQuantity`, `normalizeSaleDiscount`, `calculateSalePricing` ("Missing checkout totalProductsPrice") y un producto inexistente lanzan `Error` plano.
- **Entrada:** cantidad 0 o −1, descuento −5 % o 150 %, `pId` ajeno o `totalProductsPrice: null`, con `paymentInput`.
- **Esperado:** rechazo definitivo con su causa.
- **Obtenido:** "Verifica el pago original: no fue posible confirmar el resultado". No hay cabecera ni pago. `classifySaleResponse` de pkg-hook lo trata como resultado desconocido, lo que obliga a verificar el pago y bloquea el reintento o confunde al cajero.
- **Detalle:** el `nothingCommitted` del resolver (`order.resolver.ts:668`) solo cubre excepciones, no el `SaleResult` devuelto por el caso de uso.
- **Prueba que falla:** `rt06-client-tamper` › "RT-06-04".

### RT-06-05 · P3 · REPRODUCIDO — Tipos del detalle de venta del admin inexistentes
- **Ubicación:** `src/container/orders/view/components/ViewOrder/{helpers/order-financials.ts:3, order-totals/index.tsx:10, order-payments/index.tsx:5, order-items/*}`.
- **Problema:** se importan `SaleFinancials`, `SaleCalculatedLine`, `OrderTotalRow`, `TotalUnit`, `SummaryEffect`, `SoldExtra`, `SoldOptional` y `SoldSubOptional` desde `components/types/order.ts`, que no los exporta (TS2305).
- **Consecuencia:** quedan como `any`. El contrato de dinero del detalle (Money, nullables) no se verifica en compilación.
- **Prueba:** `npx tsc --noEmit` (`/tmp/rt06_tsc.txt`).

### RT-06-06 · P3 · REPRODUCIDO — null o no parseable → 0 en el reporte de impuestos (N35)
- **Ubicación:** `src/container/finance/taxes/helpers.ts:33-41` (el `catch { return sum }` descarta el sumando) y `finance/taxes/index.tsx:38` (`money(v) = numberFormat(sumMoney([v ?? 0]))`).
- **Entrada:** `sumMoney(['1000','1.234,56'])`.
- **Esperado:** 2234,56 o un error visible.
- **Obtenido:** 1000. Un null se muestra como "0" y no como "sin dato".
- **Mitigación:** el back emite Money normalizado, así que el riesgo es bajo mientras el contrato se mantenga.
- **Comparación:** el P&G (`ProfitTab.tsx:53,66,83`) sí advierte "sin costo registrado" y "margen no disponible" cuando `grossMargin` es null. Correcto.
- **Prueba que falla:** `rt06-sum-money.test.ts` › "RT-06-06: monto no parseable".

### RT-06-07 · P3 · REPRODUCIDO — Suites `.tsx` de pkg-hook nunca se ejecutan (N7)
- **Ubicación:** `pkg-hook/jest.config.ts:8`.
- **Problema:** 3 suites quedan fuera, entre ellas la de `useUnclassifiedProducts` (fiscal).

### RT-06-08 · P3 · SOSPECHA — Lectura de datos fiscales u operativos con permisos no financieros
- **Problema:** `taxProfileImpact` (`settings.read`) y `stockReconciliation` (`inventory.read`) son accesibles para el rol `noFinance`.
- **Impacto:** bajo. Solo exponen conteos de productos por código y cantidades, no montos. Hay que decidir si es intencional.

## 7. Apollo y refresco (lectura de código)

- **`refetchOnFocus`:** `useStoreTaxProfile` y `useTaxCategories` se usan con `refetchOnFocus: true` en `useSales/index.ts:1290-1291`.
- **Recuperación de `pricing.mismatch`:** `useSales/index.ts:1297-1316` hace lo siguiente:
  - desaloja `productFoodsAll` y `productFoodsOne` y ejecuta `gc`;
  - hace `refetchQueries({include:'active'})`;
  - consulta cada `pId` con `network-only`;
  - despacha `REFRESH_TAX_FIELDS`;
  - avisa con "Revisa el total" si cambia el precio o falta el producto.

  Correcto.
- **Cambio de tenant:** `Layout/useStoreSwitch.ts:150` hace una recarga completa. Al cerrar sesión, `useLogout/index.ts:124` ejecuta `clearStore()`. No se observa caché cruzada.
- **Eventos duplicados de suscripción:** no evaluados con prueba; pendiente.
- **Dependencias del `useMemo` de `totalProductsPrice`:** usa `exactCart.totals?.netTotal` en lugar de `exactCart.totals`, en `useSales/index.ts:1328`. Es benigno, porque el total cambia cuando cambia el neto.

## 8. Mutation testing (14 mutantes, 14 muertos, todos revertidos y verificados con `cmp`)

| ID | Archivo | Mutación | Resultado |
|---|---|---|---|
| M01 | `pkg-hook line-tax.utils.ts` | quitar el fallback `effectiveTaxCode` | muerto |
| M02 | `pkg-hook line-tax.utils.ts` | invertir la precedencia de `included` | muerto |
| M03 | `pkg-hook line-tax.utils.ts` | NO_RESPONSABLE aplicado a INC en lugar de IVA | muerto |
| M04 | `pkg-hook line-tax.utils.ts` | default `NO_GRAVADO` → `IVA_19` | muerto |
| M05 | `pkg-hook line-tax.utils.ts` | ignorar `taxEnabled` | muerto |
| M06 | `pkg-hook money-minor.utils.ts` | quitar el guard de NaN/inválido en `cartLinesTotal` | muerto |
| M07 | `pkg-hook money-minor.utils.ts` | quitar el guard de extras inválidos | muerto |
| M08 | `pkg-hook line-tax.utils.ts` | `amountPerUnit` de la bolsa = 0 | muerto |
| M09 | `admin finance/taxes/helpers.ts` | `sumMoney` ignora el signo | muerto |
| M10 | `admin finance/taxes/helpers.ts` | `isTaxedRow` ignora `kind` | muerto |
| M11 | `back report-catalog.ts` | `canAccessReport` con `\|\|` | muerto |
| M12 | `back authorize.ts` | política OWNER sin `isOwner` | muerto |
| M13 | `back sale-pricing.ts` | quitar la aserción `checkout.netTotal` | muerto (lo detecta `PAYMENT_AMOUNT_MISMATCH`: defensa en profundidad) |
| M14 | `back register-sale.usecase.ts` | quitar el tope propina ≤ neto | muerto |

Notas:
- El primer intento de M13 murió por un error de compilación (TS6133). Se repitió con `void assertClientMoney` y murió por aserción.
- `getAvailableReports` filtra en el back (`report-catalog.service.ts:35`). El hook `useReportCatalog` no vuelve a filtrar, lo cual es correcto: el back es la fuente.

## 9. Pendientes

- `receipt-totals` frente al snapshot persistido y exportes CSV/XLSX frente a GraphQL (no ejecutado).
- Carritos con domicilio.
- Eventos duplicados de suscripción.
- Confirmar RT-06-03 contra SQLite.
- Componentes de dinero de pkg-components: solo baseline verde, sin pruebas adversarias.
