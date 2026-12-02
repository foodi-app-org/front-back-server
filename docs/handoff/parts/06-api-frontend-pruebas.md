## Parte XI — API y frontend

> Fecha de corte: 2026-12-01. Rama `feat/tax-engine` en los cuatro repos, árbol local **sin commitear**. Las rutas `archivo:línea` se leyeron ese día. Si alguien edita el árbol, pueden moverse unas líneas: búscalas por símbolo.
> Abreviaturas: **back** = `front-back-server`, **hook** = `pkg-hook` (paquete `npm-pkg-hook`), **admin** = `front-admin-storev2`, **motor** = `exact-cart-totals` (16.0.0 local, sin publicar), **comp** = `pkg-components`.
> Para no repetir prefijos: `M/` = `front-back-server/src/modules/` y `POL` = `front-back-server/src/shared/infrastructure/authorization/operation-policies.ts`.

### 34. Catálogo GraphQL

#### 34.1 Composición del esquema y camino de una operación

- **Esquema HTTP.** Cada módulo declara su parte en `M/<módulo>/interfaces/graphql/**/*.gql` (84 archivos `.gql`, incluidos los compartidos de `src/shared/infrastructure/graphql/types/`). Los resolvers se registran en el mapa central `src/shared/infrastructure/graphql/resolvers.ts`, y un resolver de campo que no esté en ese mapa devuelve `null` en vivo (bug 39.20). `src/shared/infrastructure/graphql/__tests__/schema.test.ts:8,16,40,55,65` comprueba que el esquema compila y que los resolvers de campo fiscales están registrados.
- **Esquema WS.** Las suscripciones del back NO están en los `.gql`. Se definen en código, en `src/ws-schema.ts:115-282` (`wsSchema`). Los tipos `type Subscription` de `M/stock/interfaces/graphql/schema.gql:126-128` y `M/user/.../schema.gql:39` son restos declarativos; el WS sirve `wsSchema`.
- **Autorización.** Se deniega por defecto: `POL:3-16`. Una operación que falte en `QUERY_POLICIES` (`POL:52`) o en `MUTATION_POLICIES` (`POL:231`) se rechaza en ejecución y hace fallar `src/shared/infrastructure/authorization/__tests__/operation-policies.test.ts`. Tipos de política: `public`, `authenticated`, `account`, `member`, `permission(anyOf)`, `owner` y `deny` (`POL:18-33`). Los grants compartidos son `SELLING=['orders','create']`, `ORDERS_READ`, `PRODUCT_CATALOG` y `CATEGORY_CATALOG` (`POL:43-49`).
- **Front.** `front-admin-storev2/src/utils/access/accessLink.ts:25` aplica la misma tabla de políticas antes de enviar. Una query denegada resuelve `null` sin hacer request; una mutación denegada devuelve `FORBIDDEN` local. No sustituye al back.

```mermaid
flowchart LR
  UI[Componente admin] --> H[Hook pkg-hook]
  H -->|query/mutation| AL[accessLink<br/>tabla de políticas local]
  AL --> EL[errorLink<br/>refresh SESSION_EXPIRED]
  EL --> HL[httpLink<br/>createUploadLink + headers]
  HL -->|authorization, restaurant, deviceid| CTX[Contexto GraphQL back]
  CTX --> AZ[applyAuthorization<br/>operation-policies.ts]
  AZ -->|deny| ERR[FORBIDDEN / UNAUTHENTICATED / TENANT_ACCESS_DENIED]
  AZ --> RS[Resolver]
  RS --> UC[Caso de uso / servicio]
  UC --> DB[(SQLite dev / PostgreSQL prod<br/>schema por tenant)]
  UC -->|tras commit| PS[PubSub]
  PS --> WS[wsSchema<br/>withFilter + stillAuthorized]
  WS -->|graphql-ws| H
```

#### 34.2 Contratos monetarios

| Contrato | Dónde | Regla |
|---|---|---|
| Scalar `Money` | `src/shared/infrastructure/graphql/types/scalar-money.gql:2`; implementación `src/shared/infrastructure/graphql/scalars/money.scalar.ts:52-61` | String decimal exacto `"1234.50"`. **Entrada:** `DECIMAL=/^(-?)(\d{1,16})(?:\.(\d{1,4}))?$/` (`:8`); se aceptan hasta 4 decimales solo si del 3.º en adelante son ceros (`:21`); un `number` solo si es entero seguro (`:26-27`); un literal Float se rechaza (`:59`). **Salida:** string con 2 decimales fijos. Si el dominio entrega un `number`, se redondea a centavos solo dentro de una tolerancia de representación (`:33-49`) y una fracción real de centavo lanza error. |
| Uso de `Money` | `taxes/.../schema.gql` (21 campos), `sales/.../sales.gql` (2), `stock/.../schema.gql` (1), `dashboard_commercial/.../schema.gql` (1) | Conteo de `grep` del 2026-12-01. |
| Strings decimales "a mano" | `SalePaymentInput.amountApplied: String!`, `cashTendered`, `expectedChange` (`M/payments/interfaces/graphql/payments.gql:9`); `registerSalesStore.expectedCheckoutTotal: String` (`M/status_order/interfaces/graphql/mutations/schema.gql:37`); campos de conciliación `merchandiseNet`, `tip`, `posCharge`… (`M/sales_reconciliation/interfaces/graphql/reconciliation.gql:86-100`) | No pasan por el scalar: los valida cada caso de uso. |
| Float legado | `registerSalesStore`: `change`, `totalProductsPrice`, `valueDelivery` y `tip` son `Float` (`mutations/schema.gql:25-35`); `IShoppingCart.ProPrice`/`priceProduct`/`totalExtra`; `ExtProductFoodInput.extraPrice`/`newExtraPrice` (`M/shopping/interfaces/graphql/schema.gql:53-88`) | El back **no confía** en estos importes: recalcula con el catálogo y el motor, y rechaza diferencias de 1 centavo (`pricing.mismatch`, `checkout.netTotal`; ver RT-06 §3). |
| Abierto | RT-01-08 | `money.redteam.test.ts:104` (`test.failing`): a partir de ~5,6·10¹², `serialize` redondea una fracción real de centavo. P3. |

Regla para Codex: **todo campo monetario nuevo se declara `Money`** y se calcula en centavos (`moneyNumber`/`productMinor` del motor). La regla ESLint de `parseFloat`/`toFixed` del lote 5 vigila esto en código nuevo.

#### 34.3 Inputs estrictos y la lección de RT-08-01

- `IShoppingCart` (`M/shopping/interfaces/graphql/schema.gql:74-96`) contiene `dataExtra: [ExtProductFoodInput]` y `dataOptional: [ExtProductFoodOptionalInput]`.
- Los tres inputs anidados están en el mismo archivo: `ExtProductFoodInput` (`:53-71`: `pId, exPid, exState, extraName, extraPrice, state, createdAt, updatedAt, quantity, newExtraPrice, manageStock, stock`), `ExtProductFoodOptionalInput` (`:39-51`) y `ExtProductFoodSubOptionalInput` (`:25-37`).
- GraphQL rechaza **toda la operación** con `BAD_USER_INPUT` si llega una clave desconocida.
- **Qué pasó (P0, lo reportó el usuario):**
  - en el lote 4 se añadieron `reservedStock`/`availableStock` a la *query* de catálogo de adicionales;
  - el carrito guardaba la fila completa del catálogo y la reenviaba en `dataExtra`;
  - resultado: venta bloqueada.
- **Corrección:** proyección explícita (lista blanca) en `pkg-hook/src/hooks/useSales/helpers/extra-input.utils.ts`:
  - las listas de campos son `EXTRA_INPUT_FIELDS` (`:10-13`), `OPTIONAL_INPUT_FIELDS` (`:16-19`) y `SUB_OPTIONAL_INPUT_FIELDS` (`:22-25`);
  - las funciones son `toOptionalInput` (`:41`), `toExtraInput` (`:51`) y `toSaleLineInput` (`:69-83`);
  - se usan en `useSales/index.ts:1248` (línea) y `:1667-1670` (extras y opcionales).
- **Prueba:** `extra-input.utils.test.ts:5,19,33,41`.
- **Lección obligatoria:**
  1. Todo input que se arme a partir de filas de una query se proyecta con lista blanca.
  2. Las pruebas de contrato se construyen con las **filas reales** que devuelve la query, no con payloads escritos a mano. Esto sigue ABIERTO fuera de los adicionales (checklist RT §B).
  3. Al añadir un campo a una query de catálogo, busca con `grep` qué mutaciones reenvían esos objetos.

#### 34.4 Contratos eliminados y consumidores migrados

| Retirado | Evidencia | Sustituto |
|---|---|---|
| `src/api` legado: 195 archivos, incluidos `bills.gql`, `Iva.gql`, `suppliers.gql`, `changePPStateOrder`, `foodorder.js` y `reports/index.resolver.js` | R3.05, `docs/checklists/POS-TAX-FINANCIAL-READINESS.md:79`; quedan `src/api/lib/{db,models,utils}` (175 archivos vivos) | Módulos `M/*`. La prueba `src/shared/infrastructure/graphql/__tests__/legacy-api-retired.test.ts` impide que se vuelvan a cablear. |
| Hook `useReport` (pkg-hook) | `ls pkg-hook/src/hooks` → solo existe `useReportsExport`; RT-06 §1 confirma que `useReport` y `CHANGE_STATE_STORE_ORDER` no tienen consumidores | `useReportsExport` + `useReportCatalog` (`getAvailableReports`, `requestReportExport`, `reportJobUpdated`). |
| `ProductChangeStockSubscriber` | H8 (informe RT §11) | Outbox de inventario + `StockUpdated*`. |
| `main` del back | `package.json` `start` → `build/server.js` | `vercel.json` todavía apunta a `build/app.js` (N10, abierto). |
| Duplicado vivo (no retirado) | `GET_ALL_SALES` en `useSales/queries.ts:3` y en `useChartData/queries.ts:3` (RT-06 §1) | Consolidar cuando haga falta. |
| Código muerto con imports rotos | `admin src/container/product/product/food.tsx` (`verifyPriceInRange`, `MemodivProductSimple`) | Borrar en un PR aparte. |

#### 34.5 Inventario de operaciones por dominio

Columnas:

- **Op**: nombre, tipo (Q/M/S) y `gql:línea`.
- **Firma**: input → output.
- **Resolver**: `archivo:línea`.
- **Permiso**: `POL:línea`.
- **Consumidor**: en el hook o en el admin.
- **Notas**: caso de uso, eventos, errores y pruebas.

"—" significa que no se encontró consumidor con `grep` el 2026-12-01.

**Ventas (`M/status_order`, `M/sales`)**

| Op | Firma | Resolver | Permiso | Consumidor | Notas |
|---|---|---|---|---|---|
| `registerSalesStore` M `status_order/.../mutations/schema.gql:12-46` | `input:[IShoppingCart]`, `tableId`, `tableSessionId`, `expectedTableSessionVersion`, `pendingSaleId`, `discount:DiscountInput{type PERCENT/AMOUNT, value Int}`, `pCodeRef`, `payId`, `totalProductsPrice:Float`, `tip:Float`, `delivery`, `expectedCheckoutTotal:String`, `cashSessionId`, `paymentInput:SalePaymentInput`, `paymentInputs:[SalePaymentInput!]` → `ResponseSalesStore{success message errors{path message type} data{pCodeRef idStore}}` | `status_order/.../resolvers/order.resolver.ts:605`; caso de uso `status_order/application/register-sale/register-sale.usecase.ts` | `can(SELLING)` `POL:346`. D-12: los descuentos por encima de `maxDiscountPercent` exigen `orders.approve` (`permission-catalog.ts:45-46`) | hook `useSales/cash-sale.mutation.ts:3-4` (incluye `$tip`) | **Eventos:** `NEW_STORE_ORDER`, stock/outbox (después del commit, R5), `cashManagementChanged`, `pendingSalesActivity`/`tableActivity` cuando aplica. **Errores:** `pricing.mismatch`, `tip.invalid`, `tip.exceeds_net`, `table.invalid`, `tax.resolution`, `PAYMENT_AMOUNT_MISMATCH`, `PAYMENT_KIND_UNKNOWN`, `PAYMENT_REFERENCE_REQUIRED`, `PAYMENT_SPLIT_NOT_ENABLED`, `SESSION_NOT_FOUND`, `INVALID_AMOUNT`, `IDEMPOTENCY_CONFLICT`, `CASH_ROUNDING_TO_ZERO`, `TENANT_SCHEMA_OUTDATED`, `SALE_DISCOUNT_FORBIDDEN`, `TABLE_SESSION_PRICES_CHANGED`, `SaleValidationError` (`sale-pricing-policy.ts:8`; se clasifica en `register-sale.usecase.ts:540`). **Pruebas:** `rt04-checkout-routes`, `rt06-client-tamper`, `rt05-fault-injection`, `rt05-model-stress`, `brief-cases`, `sale-taxes.integration`, `rt03-tax-matrix`. |
| `getAllSalesStore` Q `status_order.gql:269` | filtros `idStore, search, fromDate, toDate, channel, tableId…` → `[StoreOrders]` | `order.resolver.ts:535` | `can(ORDERS_READ)` `POL:168` | hook `useOrders/queries.ts` | Está en `FINANCIAL_QUERY_NAMES` (se refresca tras cambios financieros). |
| `getOneSalesStore` Q `status_order.gql:268` | `pCodeRef` → `ResponseSalesStore` | `order.resolver.ts:395` | `POL:168` | hook `useFinancialIndicators/refresh.ts`, `useSaleCancellations` | Detalle de la venta en el admin `/orders/[orderId]`. |
| `getSalesIndicators` Q `sales.gql:65`; `getTodaySales` `:63`; `getSalesAmountToday` `:64` | `filter:DashboardFilterInput, asOf` → `SalesIndicators!` | `sales.resolver.ts:130` | `can(ORDERS_READ, dashboard.read)` `POL:152` | hook `useFinancialIndicators` | Zona horaria del comercio (D-2). |
| `getFinancialActivity` Q `sales.gql:96` | `limit, saleReference` → `[FinancialActivityItem!]!` | `sales.resolver.ts:158` | `can(finance.read, dashboard.read)` `POL:153` | hook `useFinancialIndicators/queries.ts` | Bitácora financiera de la venta. |
| `getSalesReconciliation` Q `reconciliation.gql:82` | `from, to, channel=1` → `SalesReconciliationReport!` (montos en String) | `sales_reconciliation/interfaces/graphql/reconciliation.resolver.ts:9` | `can(ORDERS_READ)` `POL:157` | hook `useSalesReconciliation/queries.ts`; admin `/orders/reconciliation` | Pruebas: `reconciliation.tax.test.ts`, `reconciliation.timezone.test.ts`. |

**Pagos (`M/payments`, `M/payment_method`)**

| Op | Firma | Resolver | Permiso | Consumidor | Notas |
|---|---|---|---|---|---|
| `getFinancialPaymentMethods` Q `payments.gql:12` | → `[CashPaymentMethodView!]!` | `payments.resolver.ts:9` | `can(finance.read, settings.read)` `POL:128` | admin `finance/cash` | Medios con `financialKind`. |
| `getSalePaymentEvidence` Q `payments.gql:12` | `saleReference` → `[SalePaymentEvidence!]!` | `payments.resolver.ts:10` | `can(ORDERS_READ, finance.read)` `POL:79` | hook `useCashManagement/queries.ts` | Evidencia por cobro, desde `sale_payments`. |
| `setPaymentFinancialKind` M `payments.gql:13` | `payId, financialKind` → `CashPaymentMethodView!` | `payments.resolver.ts:11` | `can(finance.update)` `POL:294` | admin `finance/cash/cash-operation-result.ts` | Errores `INVALID_KIND`, `PAYMENT_METHOD_NOT_FOUND`. Emite `markCashChanged('CATALOG')`. |
| `getAllPaymentMethods`/`getPaymentMethod` Q `payment-method.types.gql:35-36` | → `[PaymentMethod]` | módulo `payment_method` | `POL:127` | hook POS | — |
| `create/update/deletePaymentMethod` M `payment-method.mutations.gql:2-4` | → `PaymentMethod!`/`Boolean!` | módulo `payment_method` | `can(settings.update)` `POL:293` | admin configuración | — |
| `getSessionPaymentPolicy` Q `paymentPolicy.gql:12` | `sessionId` → `CashSessionPaymentPolicy!` | `cash_management/.../session-payment-policy.resolver.ts:35` | `can(finance.read, SELLING)` `POL:75` | hook POS | Política de redondeo/medios de la sesión. |

**Caja (`M/cash_management/interfaces/graphql/cash-management.gql`)**

| Op | Firma | Resolver | Permiso | Notas |
|---|---|---|---|---|
| `cashManagementContext`, `getCashRegisters`, `getCurrentCashSession` Q `:42` | → contexto/cajas/sesión | `cash.resolver.ts:25` (y siguientes) | `can(finance.read, SELLING)` `POL:77` | El POS necesita saber si hay sesión abierta. Hook `useCashManagement/useCashPOS.ts`. |
| `getCashSessions`, `getCashSession`, `getCashMovements(sessionId, after)`, `getCashSessionReconciliation` Q `:42` | → vistas | `cash.resolver.ts:34` | `can(finance.read)` `POL:78` | `getCashSessionReconciliation` → `expectedBalanceMinor` (caso de referencia: 359.000 → 240.000). |
| `getPreviousCashFloat`, `cashSchemaStatus` (`:50`), `getCashUnlinkedSales` (`:58`) Q | | `cash.resolver.ts` | `can(finance.read)` `POL:74` | `cashSchemaStatus`: salud del esquema; alerta `CASH_INDEX_INVALID` / `CASH_DUPLICATE_COLLECTIONS`. |
| `openCashSession`, `recordCashMovement` M `:43` | `OpenCashSessionInput!` / `RecordCashMovementInput!` | `cash.resolver.ts:39-40` | `can(finance.create)` `POL:241` | Clasificación `SUPPLIER_PAYMENT` (5195 / 1330). Evento `cashManagementChanged`. |
| `reverseCashMovement`, `beginCashClose`, `submitCashCount` M `:43` | | `cash.resolver.ts:41…` | `can(finance.update)` `POL:242` | Versión optimista (`version: Int!`). |
| `approveCashClose`, `finalizeCashClose`, `recountCashClose` (`:54`) M | | `cash.resolver.ts:45` | `can(finance.approve)` `POL:245` | `VENTY_CASH_ALLOW_SELF_APPROVAL` controla la autoaprobación. |
| `saveCashRegister`, `recordDeliveryCashPayout` (`:46`) M | | `cash.resolver.ts` | `can(finance.create)` `POL:240` | — |

Consumidores: hook `useCashManagement/{queries.ts,index.ts,subscriptions.ts,useCashRealtime.ts}`; admin `/finance/cash`. Pruebas: `rt04-checkout-routes` (caja esperada 25.425.000), `rt02-reference` y la suite propia de `cash_management/__tests__` (sandbox `support/tenant-sandbox.ts`).

**Impuestos y perfil legal**

| Op | Firma | Resolver | Permiso | Consumidor | Notas |
|---|---|---|---|---|---|
| `taxCategories` Q `taxes/.../schema.gql:175` | → `[TaxCategory!]!` | `taxes.resolver.ts:109` | `PRODUCT_CATALOG` `POL:66` | hook `useTaxes` (`useTaxCategories`, `refetchOnFocus` en el POS) | Catálogo en código: IVA_19, IVA_5, IVA_EXENTO, IVA_EXCLUIDO, INC_8, NO_GRAVADO, INC_BOLSA. |
| `storeTaxProfile` Q `:177` | → `StoreTaxProfile` | `taxes.resolver.ts:120`; resolver de campo registrado en `resolvers.ts:86` | `MEMBER` `POL:67` | hook `useStoreTaxProfile` | **Bug 39.20:** el resolver de campo estaba sin registrar. |
| `taxReport` Q `:178` | `from, to: DateTime!` → `TaxReport!` (Money; `byActivity`, `reconciliation`, fila "Sin clasificar") | `taxes.resolver.ts:111` | `can(finance.read)` `POL:69` | hook `useTaxReport`; admin `/finance/taxes` | Hora de Bogotá (D-1). `TAX_REPORT_INVALID_AMOUNT`. Pruebas: `rt03-tax-report`, `tax-report.*.test.ts`. |
| `taxProfileImpact` Q `:176` | `change: TaxProfileChangeInput!` → `TaxProfileImpact!` | `taxes.resolver.ts:116` | `can(settings.read)` `POL:71` | admin `configuration/general/taxProfileImpact.ts` | RT-06-08 (sospecha): accesible con `settings.read`. |
| `unclassifiedProducts`, `productTaxChanges` Q `products/.../schema.gql` | | `products.resolver.ts:177`, `:170` | `PRODUCT_CATALOG` `POL:140-141` | hook `useTaxes`; admin configuración general | D-13 (`taxSource UNCLASSIFIED`). |
| `economicActivities` Q `merchant-legal.gql:73` | `search` → `[EconomicActivity!]!` | `merchant-legal.resolver.ts:26` | `PUBLIC` `POL:117` | admin `merchant/components/Forms/StepActivity.tsx` | CIIU; la división 56 → `RESTAURANT_INC`. |
| `updateStoreLegalProfile` M `merchant-legal.gql:78` | `IStoreLegalProfileUpdate!` → `StoreLegalProfileUpdateResponse!` | `merchant-legal.resolver.ts:31` | `OWNER` `POL:363` (D-4) | **Ningún consumidor** en hook/admin/comp (`grep` vacío). Coincide con el pendiente "UI de incResponsible: no hay formulario de perfil legal" | Crea una versión en `store_tax_profile_versions`. `LegalProfileError` (N17). |
| `cancelScheduledTaxProfileVersion` M `:80` | `stpvId` → idem | `merchant-legal.resolver.ts:40` | `OWNER` `POL:364` | — | Pruebas: `merchant-legal.resolver.test.ts`, `rt03-profile-versions`. |

**Contabilidad y reportes**

| Op | Firma | Resolver | Permiso | Consumidor | Notas |
|---|---|---|---|---|---|
| `accountingAccounts`, `journalEntries(from,to,before,limit,sourceId)`, `journalEntry(id)`, `trialBalance(from,to)`, `generalLedger(accountId,…)` Q `accounting.gql:100-107` | → cuentas, asientos, balance, mayor | `accounting.resolver.ts:38-44` | `can(finance.read)` `POL:55` | hook `useAccounting`; admin `/finance/accounting` (pestañas `AccountsTab`, `JournalTab`, `TrialBalanceTab`, `LedgerTab`) | PUC: 1105, 1345, 1330, 2408, 2495, 2380, 2815, 4135, 4175, 5195. |
| `updateAccountingMapping` M `:128` | `UpdateAccountingMappingInput!` → `[AccountingAccount!]!` | `accounting.resolver.ts:48` | `can(finance.update)` `POL:244` | hook `useAccounting` | `PROTECTED_CONCEPTS` (`accounting/application/accounting-mappings.ts:30,50`); `lockStoreMappings` (`ledger.ts:108`); `ACCOUNTING_MAPPING_MISSING`. |
| `reclassifyUnclassifiedCharges` M `:129` | → `JournalEntry!` | `accounting.resolver.ts:50` | `POL:244` | — (sin UI) | Reclasificación de 2815. |
| `profitAndLoss` Q `reports/.../schema.gql:144` | `from,to` → `ProfitAndLoss!` (`incomplete`, `incompleteReasons`, `grossMargin` nullable) | `reports.resolver.ts:68` | `can(finance.read)` `POL:55` | admin `finance/accounting/ProfitTab.tsx` | Rótulo neutro (D-15). Pruebas: `rt02-reference`, `ProfitTab.test.tsx`. |
| `getAvailableReports`, `getRecentReportRequests`, `getReportJobStatus` Q `:146-150` | | `reports.resolver.ts:92…` | `can(reports.read)` `POL:145` | hook `useReportsExport/useReportCatalog.ts` | El catálogo se filtra en el back con `canAccessReport` (`report-catalog.service.ts:35`). |
| `requestReportExport`, `cancelReportJob`, `retryReportJob` M `:157-161`; `downloadReport` Q `:152` | → `ReportJobResponse!` / `ReportDownloadResponse!` | `reports.resolver.ts:146`, `:131` | `can(reports.export)` `POL:323`, `:146` | hook `useReportsExport` | Además, permiso por `reportId`: `reportGrants`/`canAccessReport` (`report-catalog.ts:494,506`), comprobado en `report-request.service.ts:154,211,230` (bug 39.9). Evento WS `reportJobUpdated`. |

**Stock e inventario**

| Op | Firma | Resolver | Permiso | Notas |
|---|---|---|---|---|
| `updateManageStock` M `stock/.../schema.gql:121` | `InputManageStock` → `ResponseManageStock` | `stock.resolver.ts:161` | `can(inventory.update)` `POL:353` | RT-05-01: no-op si no cambia (`sequelize.controller.repository.ts:78`). |
| `restockProduct` M `:123` | `InputRestockProduct` → `ResponseManageStock` | `stock.resolver.ts:204` (transacción + lock en `:223-259`) | `can(inventory.create)` `POL:354` | RT-05-02. Consumidor: hook `useInventory/useRestockProduct.ts` (`refetchQueries` en `:408`). |
| `adjustInventoryStock` M `inventory-availability.gql:110` | → `AdjustInventoryStockResult!` | `inventory-availability.resolver.ts:44` | `can(inventory.update)` `POL:373`; bajar de lo comprometido exige `inventory.approve` en el caso de uso | Sin consumidor en hook/admin. |
| `releaseAnomalousCommitments` M `:115` | | idem | `POL:375` | — |
| `productStockMovements` Q `:162` | `pId, limit` | `inventory-availability.resolver.ts:88` | `can(inventory.read, products.read)` | Kardex. |
| `stockReconciliation` Q `:164` | → `[StockReconciliationRow!]!` | `inventory-availability.resolver.ts:98` | `can(inventory.read)` `POL:199` | Admin `inventory/Units/queries.ts`. RT-06-08 (sospecha). |
| `inventoryCommitments` (`:80`), `inventoryCommitmentLocator` (`:82`) Q | | idem | `POL:194-196` | "N en pedidos" del POS. |
| `getManagedUnitsInStock`, `getStockMovementsByDay` y otros Q `schema.gql:108-116` | | `stock.resolver.ts` | `can(inventory.read, dashboard.read)` `POL:175` | Admin `/inventory`. |

**Mesas (`M/tables`)**

| Op | Resolver | Permiso | Notas |
|---|---|---|---|
| `tableFloor`, `tableSession`, `tableSessionHistory` Q `table-sessions.gql:209-212` | `table-sessions.resolver.ts:141` | `can(tables.read)` `POL:189` | La caché normaliza `FloorTable`/`TableSession`. |
| `tableSessionAssignees` Q `:214` | idem | `can(tables.update)` | — |
| `openTableSession` M `:223` | `:159` | `can(tables.create)` `POL:376` | — |
| `addTableSessionItems`, `updateTableSession`, `requestTableBill`, `reopenTableSession`, `transferTableSession`, `assignTableSession` M `:224-231` | `:161…` | `can(tables.update)` `POL:377` | Versión optimista (`TableSessionVersionInput`). |
| `joinTables`, `unlinkTable`, `moveTableSessionItems` M `:234-238` | `:173` | `can(tables.update)` `POL:380` | Unificar mesas. No mueven dinero ni stock. |
| `voidTableSessionItem`, `repriceTableSession` M `:225`, `:240` | `:190` | `can(tables.approve)` `POL:382` | Auditados. `TABLE_SESSION_PRICES_CHANGED` + reprice. |
| `cancelTableSession` M `:232` | | `can(tables.cancel, tables.approve)` `POL:386` | — |
| `storeTables` Q `tables.gql:39`; `updateStoreTable`, `storeTablesCreate`, `saveFloorLayout` M `:46-59` | | lectura `POL:187`; escritura `can(settings.update)` `POL:371` | — |

Consumidor: hook `useTableSessions/{queries.ts,index.ts}`; admin `/tables`. La venta de una mesa se cierra con `registerSalesStore(tableId, tableSessionId, expectedTableSessionVersion)`.

**Ventas en espera (`M/pending_sales/interfaces/graphql/pending-sales.gql`)**

| Op | Resolver | Permiso | Notas |
|---|---|---|---|
| `pendingSales(statuses, search, limit)` Q `:50` | `pending-sales.resolver.ts:76` | `can(SELLING)` `POL:185` | — |
| `savePendingSale` M `:55` | `:87` | `can(SELLING)` `POL:368` | D-12: valida el descuento al guardar y registra `discountAppliedBy`. |
| `claimPendingSale` M `:57` | `:92` | idem | Lock/CAS (bloqueo de fila + marcador, lote 1 D1). |
| `setPendingSaleStatus`, `setPendingSaleReference`, `deletePendingSale` M `:59-61` | | idem | `remove` no borra los COMPLETED (D2). |

Consumidor: hook `useSales/{usePendingOrders.ts,pending-sales.queries.ts}`; `evict` de `PendingSale` en `usePendingOrders.ts:184-185`.

**Devoluciones y cancelaciones**

| Op | Resolver | Permiso | Notas |
|---|---|---|---|
| `getSaleRefundPreview`, `quoteSaleRefundCash`, `getSaleRefunds` Q `sale-refunds.gql:93-95`; `getSaleRefundKardexAudit` `:188` | `sale-refunds.resolver.ts:56…` | `can(refunds.read)` `POL:158` | — |
| `getSaleRefundAccounting`, `getRefundSettlementLedger` Q `:189-190` | | `can(refunds.read, finance.read)` `POL:159` | — |
| `requestSaleRefund` M `:98` | `:64` | `can(refunds.create)` `POL:337` | La propina no se reembolsa (D-3). Familia fiscal congelada (H9). |
| `confirmExternalSaleRefund` M `:99` | `:66` | `can(refunds.approve)` `POL:338` | `VENTY_REFUNDS_ALLOW_SELF_CONFIRMATION`. |
| `cancelSaleRefund` M `:100` | | `can(refunds.cancel)` `POL:339` | — |
| `getSaleCancellation`, `getSaleCancellationLedger` Q `sale-cancellations.gql:68-69` | | `can(refunds.read, ORDERS_READ)` `POL:156` | — |
| `cancelUnpaidSaleOrder` M `:99` | `sale-cancellations.resolver.ts:58` | `can(orders.cancel)` `POL:332` | — |
| `requestFullSaleCancellation`, `requestCancellationManualReview` M `:100-101` | `:66` | `can(refunds.create, orders.cancel)` `POL:333` | — |
| `confirmExternalSaleCancellation`, `recoverStuckSaleCancellation` M `:98`, `:102` | | `can(refunds.approve)` `POL:331` | `CANCELLATION_RECOVERY_*`. |
| `withdrawPendingSaleCancellation` M `:103` | | `can(refunds.cancel)` `POL:334` | — |

Consumidores: hook `useSaleRefunds`, `useSaleCancellations` (`refetchQueries` en `useSaleCancellationActions.ts:115`); admin `/finance/refunds`, `/finance/cancellations`. Pruebas: `manage-sale-refunds.tax.test.ts`, `brief-cases` (casos 8, 16 y 17), `rt02-reference`.

**Permisos, empleados y roles (`M/employees`, `M/roles`)**

| Op | Permiso | Consumidor |
|---|---|---|
| `myAccess`, `myStores` Q `employees.gql:224-226` | `AUTHENTICATED` `POL:213-214` | admin `AccessContext` |
| `permissionCatalog` Q `:234` | `MEMBER` `POL:216` | hook `useAccess` |
| `employees`, `employeeInvitations`, `employeeActivity` Q | `can(employees.read)` `POL:217` | admin `/management` |
| `inviteEmployee`, `resendEmployeeInvitation` M | `can(employees.create)` `POL:396` | idem |
| `updateEmployeeRole` (resolver `employees.resolver.ts:257`), `suspendEmployees`, `reactivateEmployees`, `revokeEmployeeInvitation` M | `can(employees.update)` `POL:397` | hook `useEmployees` |
| `removeEmployees` M | `can(employees.delete)` `POL:398` | — |
| `transferStoreOwnership` M `:262` | `OWNER` `POL:401` | — |
| `getRoles`/`getRole` Q `roles.gql:79-84`; `createRoleMutation`, `updateRoleMutation`, `updateRolesPriority`, `removeRoles` M `roles/mutations/roles.gql:5-21` | lectura `POL:149`; escritura `POL:326-328` | admin `/management` |

**Configuración y catálogo con efecto fiscal**

| Op | Permiso | Notas |
|---|---|---|
| `getConfiguration(s)`, `getResolvedConfiguration` Q `app_configurations/.../schema.gql:93-107` (resolver `app-configuration.resolver.ts:206`) | `MEMBER` `POL:58` | Flags de la UI. |
| `upsertConfiguration(s)`, `resetConfiguration` M `:122-130` (resolver `:261`) | `MEMBER` `POL:234`; con scope STORE exige `settings.update` en el resolver | `evict` en `useResetConfiguration.ts:51-60`. |
| `getOrderWorkflow` / `saveOrderWorkflow` `order-workflow.gql:57,61` | `POL:124` / `POL:290` | — |
| `updateStoreInfo` M | `can(settings.update)` `POL:359` | `store.resolver.ts:237`. |
| `modules` Q (`modules.resolver.ts:43`), `updateModuleOrder` M (`:74`) | `MEMBER` `POL:121`; `can(settings.update)` | Menú lateral (§35.2). |
| `productFoodsAll`, `productFoodsOne` Q `products/.../schema.gql:209-210` | `PRODUCT_CATALOG` `POL:140` | Llevan `taxPreview` (fuente de impuesto del POS, bug 39.11). |
| `editProductFoods` M `products/mutations/schema.gql:8` (resolver `products.resolver.ts:384`), `updateProductCategory` M `:14` (resolver `:562`) | `can(products.update)` `POL:315-318` | Además, `canManageStoreSettings` si cambia la fiscalidad (R2.08) y, con `taxEnabled`, al cambiar de categoría (RT-06-03). |
| `editOneCategoryProduct` M `category_products.gql:6` (`taxCode`, `eaId`) | `can(categories.update)` | `category_products.resolver.ts:109`. |
| `ExtProductFoodsAll` / `ExtProductFoodsOptionalAll` Q `product_optional_extra/.../schema.gql:119,124`; `updateExtProductFoods` M `mutations/schema.gql:20` | `PRODUCT_CATALOG`; `can(products.update)` `POL:306` | Fuente de las filas que provocaron RT-08-01. |

#### 34.6 Ejemplos (datos ficticios)

Venta en efectivo de un producto con IVA 19 % incluido y propina del 10 %:

```graphql
mutation registerSalesStore($input:[IShoppingCart], $pCodeRef:String, $payId:ID, $totalProductsPrice:Float,
  $tip:Float, $delivery:QuoteSaleDeliveryInput!, $expectedCheckoutTotal:String!, $cashSessionId:ID,
  $paymentInput:SalePaymentInput) {
  registerSalesStore(input:$input, pCodeRef:$pCodeRef, payId:$payId, totalProductsPrice:$totalProductsPrice,
    tip:$tip, delivery:$delivery, expectedCheckoutTotal:$expectedCheckoutTotal,
    cashSessionId:$cashSessionId, paymentInput:$paymentInput) {
    success message errors { path message type } data { pCodeRef idStore }
  }
}
```

```json
{
  "input": [{ "pId": "prod-demo-001", "cantProducts": 1, "comments": "", "ProPrice": 11900, "free": false,
              "refCodePid": "REFDEMO0000000000001",
              "dataExtra": [{ "exPid": "extra-demo-01", "extraName": "Queso", "extraPrice": 1500, "quantity": 1 }],
              "dataOptional": [] }],
  "pCodeRef": "DEMO-20261201-0001", "payId": "pay-cash-demo", "totalProductsPrice": 13400, "tip": 1340,
  "expectedCheckoutTotal": "14740.00", "cashSessionId": "cash-session-demo",
  "paymentInput": { "methodId": "pay-cash-demo", "amountApplied": "14740.00", "cashTendered": "20000.00",
                    "expectedChange": "5260.00", "idempotencyKey": "idem-demo-0001", "confirmed": true }
}
```

Respuesta correcta: `{"data":{"registerSalesStore":{"success":true,"message":"…","errors":[],"data":{"pCodeRef":"DEMO-20261201-0001","idStore":"store-demo"}}}}`.

Respuesta de rechazo (el catálogo cambió): `{"success":false,"errors":[{"path":"checkout.netTotal","message":"…","type":"pricing.mismatch"}],"data":null}`. El hook la detecta con `isPricingMismatch` (`pricing-mismatch.utils.ts:12-13`; ver §36.5).

Antes de RT-08-01 se enviaba `"dataExtra":[{…,"reservedStock":3,"availableStock":7,"__typename":"ExtProductFood"}]`, y la respuesta era `errors[0].extensions.code = "BAD_USER_INPUT"` con el mensaje `Field "reservedStock" is not defined by type "ExtProductFoodInput"`. No se ejecutó ninguna lógica.

Reporte fiscal:

```graphql
query { taxReport(from:"2026-11-01T05:00:00Z", to:"2026-12-01T05:00:00Z") { totals { taxBase tax } reconciliation { balanced } } }
```

Respuesta ilustrativa, con montos `Money` como string: `{"taxReport":{"totals":{"taxBase":"250000.00","tax":"27000.00"},"reconciliation":{"balanced":true}}}`. La forma exacta de `totals` está en `taxes/.../schema.gql`; cifras del caso de referencia del informe RT §14.

#### 34.7 Suscripciones WS (`src/ws-schema.ts`)

| Suscripción | Link del admin | Autenticación al suscribirse | Filtro | Re-chequeo por evento |
|---|---|---|---|---|
| `newStoreOrder(idStore)` `:151-173` | backend WS | `authorizeCashSubscriber(connectionParams, idStore, QUERY_POLICIES.newStoreOrder)` `:169` (token + membresía + `orders.read`, `POL:201`) | `order.idStore === variables.idStore` `:59-76` | No |
| `StockUpdatedById(pId)` `:174-205` | backend WS | `authorizeCashSubscriber(…, socketStore(context), STOCK_POLICY)` `:190-191` | `pId` y `idStore` del socket `:200` | `stillAuthorized` `:201` |
| `StockUpdatedAll(idStore)` `:206-236` | backend WS | `:222` | `event.idStore === variables.idStore` `:231` | `:232` |
| `reportJobUpdated(jobId)` `:243-279` | backend WS | `:264-265`, política `downloadReport` | `jobId`, `idStore` del socket **y** `idUser === userId` `:274` | `:275` |
| `cashManagementChanged`, `accessChanged`, `tableActivity`, `pendingSalesActivity`, `inventoryAvailability` `:125-133` | cash WS (credential-bound) | definidas en su módulo; según el comentario de `:128-133`, "autorizadas por evento"; no se releyeron para este documento | por tenant | sí |
| `greetings`, `increment` `:134-150` | — | ninguna (demo) | — | — |

- **Tenant:** `socketStore()` (`:82-83`) toma `connectionParams.restaurant`, no un argumento del cliente. Por eso el `pId` o `jobId` de otro tenant no se filtra.
- **Caché de membresía:** `MEMBERSHIP_TTL_MS = 30_000` (`:91`). La clave es `userId + idStore + política` (`:94`). Una denegación (`GraphQLError`) se cachea como `false`. Un fallo de infraestructura descarta el evento, no se cachea y deja `LogWarning` (`:106-108`).
- **Por qué no se revalida el JWT por evento (bug 39.4):** el socket conserva el token de la conexión (TTL de 15 min). Revalidarlo en cada evento cortaba todas las suscripciones a los 15 minutos.

```mermaid
sequenceDiagram
  autonumber
  participant A as Admin (graphql-ws)
  participant S as server.ts onConnect
  participant W as wsSchema.subscribe
  participant P as PubSub
  participant C as membershipCache (30 s)
  A->>S: connection_init {authorization, restaurant, deviceid}
  A->>W: subscribe StockUpdatedAll(idStore)
  W->>W: authorizeCashSubscriber(JWT, sesión, membresía, política)
  alt token inválido / sin membresía / otro tenant
    W-->>A: error (UNAUTHENTICATED / FORBIDDEN / TENANT_ACCESS_DENIED)
  else autorizado
    W-->>A: stream abierto (userId fijado)
  end
  Note over A,W: t > 15 min: el JWT de connect vence, el stream sigue
  P->>W: evento ALL_STOCK_UPDATED {idStore, pId, newStock}
  W->>W: filtro idStore === variables.idStore
  W->>C: stillAuthorized(userId, idStore, política)
  alt cache < 30 s
    C-->>W: allowed (cacheado)
  else expirado
    C->>C: enforcePolicy(membresía + permiso actuales)
    C-->>W: true / false (denegación cacheada)
  end
  W-->>A: next(evento) solo si true
```

### 35. Rutas del admin

#### 35.1 Rutas (App Router `front-admin-storev2/src/app/**/page.tsx`)

No existe `pages/`: el admin usa el App Router. Los permisos de ruta están en `src/utils/access/routePermissions.ts:26-52` (`ROUTE_VIEWS`), los evalúa `container/Layout/AccessGuard.tsx`, y el back los vuelve a aplicar en cada operación. La columna GraphQL lista las operaciones principales.

| Ruta | Página | Container | Componentes | Hooks principales | GraphQL | Permiso de ruta |
|---|---|---|---|---|---|---|
| **POS (overlay global)**, sin ruta | se monta en `container/Layout/index.tsx:1144-1148` si `canCreateSale` | `container/orders/create/index.tsx` (`CreateSales`) | `ModalSales/index.jsx` (`:19`), `tableBusy` | `useSales` (`:412`), `useTableFloor`, `useStoreTables`, `useUpsertConfiguration` | `registerSalesStore`, `productFoodsAll/One`, `storeTaxProfile`, `taxCategories`, `cashManagementContext`, `pendingSales`, `savePendingSale`, `tableFloor` | `orders.create` (back `POL:346`) |
| **POS embebido**: `/products/products?all=true` | `app/products/[slug]/page.tsx:23-31` | `container/product/pos/index.tsx` | `ListProducts`, `Stepper` | `useSales` (vía `PosEmbedContext`), `useAccess` | igual que el POS | `/products` → `products` (read) |
| `/products/{create,edit?pId,disabled,view}` | `app/products/[slug]/page.tsx` | `container/product`, `product/update`, `product/disabled`, `product/list` | formularios de producto | `useEditProduct`, `useUpdateProductCategory`, `useTaxCategories`, `useRestockProduct`, `useUpdateManageStock`, `useInventoryAvailability` | `editProductFoods`, `updateProductCategory`, `restockProduct`, `updateManageStock`, `inventoryAvailability` (S) | `products` (create/update según el prefijo, `routePermissions.ts:33-35`) |
| `/categories`, `/categories/disabled` | `app/categories/**/page.tsx` | `container/categories` | — | `usePaginatedCategories` | `catProducts*`, `editOneCategoryProduct` | `categories` |
| `/inventory`, `/inventory/{entries,outputs,history}` | `app/inventory/**/page.tsx` (todas renderizan `InventoryC`) | `container/inventory` | gráficos de stock | `useStockMovements`, `useTopProductsMovements`, `useTotalProductsInStock`, `useWeeklyStockMovement` | `getStockMovementsByDay`, `getTopProductsMovements`, `getTotalProductsInStock` | `inventory` |
| `/inventory/units`, `/products/units` | `app/inventory/units/page.tsx`, `app/products/units/page.tsx` | `container/inventory/Units` | — | `useQuery` directo (`Units/queries.ts`) | `getManagedUnitsInStock`, `stockReconciliation` | `inventory` / `products` |
| `/tables` | `app/tables/page.tsx:3-6` | `container/tables` (`TablesFloor`) | `seating/TableSeating` | `useTableFloor`, `useTableActivity`, `useTableSessionActions`, `useTableCharge`, `useStoreTaxProfile`, `useTaxCategories` | `tableFloor`, `openTableSession`, `addTableSessionItems`, `joinTables`, `repriceTableSession`, `tableActivity` (S) | `tables` |
| `/orders` | `app/orders/page.tsx:5-9` | `container/orders/view` (`OrdersView`) | tablero | `useBoardMoves`, `useOrderWorkflowActions`, `useSaleDetail`, `usePrintSaleTicket` | `getAllSalesStore`, `getOrderBoardColumns`, `moveOrderBoardStatus`, `newStoreOrder` (S) | `orders` |
| `/orders/[orderId]` | `app/orders/[orderId]/page.tsx:25` | `orders/view/components/ViewOrder/OrderDetailClient` | `order-totals`, `order-payments`, `order-items` (tipos TS2305, RT-06-05) | `useGetSale`, `useFinancialActivity`, `useOrderReceiptPdf` | `getOneSalesStore`, `getFinancialActivity`, `getSalePaymentEvidence` | `orders` |
| `/orders/reconciliation` | `app/orders/reconciliation/page.tsx` | `container/orders/reconciliation` | — | `useSalesReconciliation` | `getSalesReconciliation` | `orders` |
| `/sales`, `/sales/daily`, `/sales/monthly` | `app/sales/**/page.tsx` | `ChatStatistic`, `main/components/main.salesDay` | gráficos | `useChartData`, indicadores | `getAllSalesStore`/`GET_ALL_SALES`, `getSalesIndicators` | `reports` (`routePermissions.ts:40`) |
| `/finance/cash` | `app/finance/cash/page.tsx` | `container/finance/cash` | `cash-operation-result.ts` | `useRecordCashMovement`, `useReverseCashMovement`, `useRecountCashClose`, `useSaveCashRegister`, `useSetPaymentFinancialKind`, `useFinancialLeaveGuard` | operaciones de caja (§34.5), `cashManagementChanged` (S) | `finance` |
| `/finance/accounting` (contabilidad + **P&G**) | `app/finance/accounting/page.tsx:1-2` | `container/finance/accounting/index.tsx` | `AccountsTab`, `JournalTab`, `LedgerTab`, `TrialBalanceTab`, `ProfitTab`, `EntryDetail` | `useAccountingAccounts`, `useUpdateAccountingMapping`, `useJournalEntries`, `useTrialBalance`, `useGeneralLedger` | `accountingAccounts`, `journalEntries`, `trialBalance`, `generalLedger`, `updateAccountingMapping`, `profitAndLoss` | `finance` |
| `/finance/taxes` | `app/finance/taxes/page.tsx` | `container/finance/taxes/index.tsx` (enlaza a contabilidad en `:88`) | `helpers.ts` (`sumMoney`, `isTaxedRow`, `TAX_REPORT_ID='financial.taxes'`) | `useTaxReport`, `useStoreTaxProfile`, `useReportsExport` | `taxReport`, `requestReportExport(financial.taxes)` | `finance` |
| `/finance/refunds` | `app/finance/refunds/page.tsx` | `finance/refunds/RefundsPage` | — | `useSaleRefunds`, `useSaleRefundAccounting`, `useCashSessions` | refunds (§34.5) | `refunds` |
| `/finance/cancellations` | `app/finance/cancellations/page.tsx` | `finance/cancellations/CancellationsPage` | — | `useSaleCancellation`, `useSaleCancellationLedger`, `useCurrentCashSession` | cancellations (§34.5) | `refunds` |
| `/configuration` (hub) | `app/configuration/page.tsx:11-86` (`SettingsHub` de comp) | — | tarjetas que se filtran solas | `useAccess` | — | público para miembros (`:44`) |
| `/configuration/general` (impuestos de la tienda) | `app/configuration/general/page.tsx` | `container/configuration/general` (`taxSettings.ts`, `TAX_SECTION_ID='taxes'`) | sección fiscal, modal de reset | `useStoreTaxProfile`, `useTaxCategories`, `useUnclassifiedProducts`, `useScopedSettings`, `useGetConfigurationEvents` | `taxProfileImpact`, `unclassifiedProducts`, `upsertConfiguration(s)` | `settings` (`writeAction: update`) |
| `/configuration/business`, `/delivery`, `/printers`, `/profile`, `/notifications` | `app/configuration/*/page.tsx` | `container/configuration/*` | — | `useStore` | `updateStoreInfo`, métodos de entrega | `settings` (profile y notifications son públicos) |
| `/merchant` (alta y perfil del comercio) | `app/merchant/page.tsx:29` | `container/merchant/MerchantEntry` | `Forms/StepActivity.tsx` (CIIU) | `useStore`, `useCities`, `useRoads` | `economicActivities`, `newRegisterStore` | `settings` |
| `/management` (empleados y roles) | `app/management/page.tsx:3-6` | `container/management` (`ContainerManagement`, `?tab=roles` / `?tab=employees`) | — | `useGetRoles`, `useUpdateRole`, `usePermissionCatalog`, `useEmployeeActions` | `getRoles`, `createRoleMutation`, `employees`, `inviteEmployee`, `updateEmployeeRole`, `permissionCatalog` | `roles` o `employees` |
| `/analytics`, `/analytics/dashboard`, `/analytics/export` | `app/analytics/**/page.tsx` | `container/reports`, `container/dashboard`, `reports/components/ReportDownloadsPanel` | — | `useReportsExport`, `useReportCatalog` | `getAvailableReports`, `requestReportExport`, `downloadReport`, `reportJobUpdated` (S) | `reports` (export exige `export`) |
| `/dashboard` | `app/dashboard/page.tsx` | `container/dashboard` | componentes configurables | `useDashboardComponents` | `getDashboard*` | `dashboard` |

Observaciones verificadas:

- **`/finance/taxes` no tiene entrada en el menú.** La siembra de módulos (`M/modules/infrastructure/db/sequelize/migrations/dml/20250817011256-bulk-insert-modules.ts:40-44`) solo define `finance/cash` y `finance/accounting`, y `grep "finance/taxes"` en `src` del back no devuelve nada. La página solo se abre por URL directa o por un enlace interno. Pendiente de producto.
- **Hay dos entradas para "Contabilidad".** La siembra la pone bajo `finance` con view `finance`. `dml/20261129130000-add-accounting-submodule.ts:12` la inserta bajo `configuration` con view `settings`, solo si no existe ese `smPath` (`:22-23`). En un tenant nuevo prevalece la de la siembra. La migración cubre tenants antiguos.

#### 35.2 Menú lateral dinámico

- **Fuente:** las tablas `modules`/`sub_modules` de cada tenant, sembradas por las DML de `M/modules/infrastructure/db/sequelize/migrations/dml/`:
  - `20250817011256-bulk-insert-modules.ts:25-100`, módulos Inicio, Ventas, Caja y contabilidad, Catálogo, Inventario, Clientes, Reportes, Tienda y Usuarios y roles;
  - más `20261129150100` (Roles/Empleados), `20261130012000` (Salón/mesas) y otras.
- `view` es la clave de permiso (`:18`).
- **Back:** `modules` (`modules.resolver.ts:43-67`). El dueño recibe todo. El resto de miembros recibe los módulos con `canRead(view)`, o los que tienen algún submódulo legible.
- **Hook:** `useModules` (`pkg-hook/src/hooks/useModules/index.ts:9-26` la query, `:121-170` el hook):
  - `fetchPolicy: 'cache-and-network'` y `errorPolicy: 'all'`;
  - guarda la última lista buena (`lastGoodRef`);
  - vuelve a filtrar por los permisos del rol (`validateModules`).
- **Admin:**
  - `Layout/index.tsx:311-322` guarda `modulesOrder`;
  - lo pasan a `Aside` (`:1083-1100`), `PageBreadcrumbs` (`:1133`) y `AccessGuard` (`:1135`);
  - el orden por arrastre (`:878+`) persiste con `useUpdateModuleOrder` → `updateModuleOrder` (`settings.update`).

```mermaid
flowchart TD
  DML[DML por tenant<br/>modules / sub_modules<br/>view = permiso] --> R[Query modules<br/>modules.resolver.ts:43]
  R -->|isOwner| ALL[todos]
  R -->|miembro| F[canRead view o submódulo legible]
  ALL --> UM[useModules<br/>cache-and-network, errorPolicy all]
  F --> UM
  UM --> VM[validateModules con permisos del rol]
  VM --> L[Layout setModulesOrder]
  L --> AS[Aside]
  L --> BC[PageBreadcrumbs]
  L --> AG[AccessGuard + ROUTE_VIEWS]
  AS -->|drag & drop| UMO[updateModuleOrder<br/>settings.update]
```

#### 35.3 Dónde integrar las rutas futuras de proveedores y compras (propuesta; no se crea nada)

1. **Permiso:** añadir los views `suppliers`/`purchases` a `src/shared/infrastructure/authorization/permission-catalog.ts`, junto a `orders` (`:46`), y sus operaciones a `QUERY_POLICIES`/`MUTATION_POLICIES` (`POL`). Por la denegación por defecto, si falta una entrada falla `operation-policies.test.ts`.
2. **Menú:** crear una DML nueva en `M/modules/infrastructure/db/sequelize/migrations/dml/` con el mismo patrón idempotente que `20261129150100-add-management-submodules.ts`:
   - consultar por `smPath` antes de insertar;
   - preferiblemente, submódulos `purchases`, `purchases/receipts` y `suppliers` bajo el módulo Inventario (`mPath 'inventory'`) o un módulo propio "Compras".
3. **Ruta:** crear `src/app/purchases/**/page.tsx` y `src/app/suppliers/page.tsx`, y añadir la regla en `ROUTE_VIEWS` **antes** de los prefijos genéricos (`routePermissions.ts:26-52`). Si se cuelgan de `/inventory/...`, poner el prefijo específico antes de `{ prefix: '/inventory' }` (`:36`).
4. **Containers** en `src/container/purchases/` y **hooks** en `pkg-hook/src/hooks/usePurchases*`. Exportarlos y luego `npm run build` en el hook (el admin lo consume por `npm link`).
5. **Pago a proveedor:** hoy existe como movimiento de caja `SUPPLIER_PAYMENT` (5195 / 1330). La UI nueva debe reutilizar `recordCashMovement` o un caso de uso nuevo, sin duplicar la contabilización.

### 36. Apollo (`front-admin-storev2/apollo/apolloClient.ts`, `apollo/cache.ts`)

#### 36.1 Links

| Pieza | Líneas | Comportamiento |
|---|---|---|
| `buildAuthHeaders` | `:43-60` | `authorization: Bearer <token en memoria>`, `restaurant` (cookie `restaurant`) y `deviceid: ''`. Se recalcula en cada operación porque `createHttpLink` se instancia por request (`:323`). |
| `errorLink` | `:145-190` | Lee los errores de `graphQLErrors` **y** de `networkError.result.errors` (401 del contexto). `SESSION_EXPIRED` (o un mensaje de expiración sin código) → `refreshSession()` single-flight y reintento una vez (`sessionRetried`). `UNAUTHENTICATED` → intenta refrescar una vez; si falla, `markSessionExpired` (`:118-131`, guard de 5 s). `FORBIDDEN`/`TENANT_ACCESS_DENIED` **no** cierran sesión (`:99-111`). Un fallo de red o 5xx en el refresh conserva la sesión. |
| `httpLink` | `:195-207`, `:315-325` | `createUploadLink` (uploads) con `credentials: 'include'`. El destino depende de `context.clientName` (`SERVICES.ADMIN_STORE`, `WEB_SOCKET_CHAT`, `ADMIN_SERVER`; por defecto `NEXT_PUBLIC_URL_BACK_SERVER/graphql`). Con `context.cashScope`, aborta si cambió la tienda o el actor (`:317-321`). |
| Cadena HTTP | `:351` | `accessLink → errorLink → httpLink`. |
| `createWsLink` | `:217-234` | `graphql-ws` con `lazy`, `keepAlive 15 s`, `retryAttempts 10`, `connectionAckWaitTimeout 10 s` y `connectionParams: () => buildAuthHeaders()`. |
| Ruteo de suscripciones | `:236-247`, `:329-342` | `CREDENTIAL_BOUND_SUBSCRIPTIONS` = `cashManagementChanged`, `tableActivity`, `inventoryAvailability`, `pendingSalesActivity`, o `clientName === 'CASH_REALTIME'` → **cashWsLink**. `BACKEND_SUBSCRIPTIONS` = `newStoreOrder`, `StockUpdatedById`, `StockUpdatedAll`, `reportJobUpdated`, `greetings`, `increment`, `accessChanged`, o `BACKEND_REALTIME` → **backendWsLink**. El resto va a **legacyWsLink** (`NEXT_PUBLIC_URL_ADMIN_SERVER_SOCKET`). |
| `createCashWsLink` | `:273-304` | Un cliente `graphql-ws` **por operación**: exige `headers.restaurant === variables.storeId` (`:282`) y un `sub` en el token. Si el token vence en menos de 30 s, refresca antes de conectar (`:284-287`). `retryAttempts: 0`. Un monitor de 1 s (`:297-300`) emite un error si cambia el token o el tenant; el consumidor (hook) reabre el stream. |
| `unavailableWs` | `:258-262` | Si falta la URL, el link responde con error en lugar de colgarse. |
| Opciones por defecto | `:360-372` | `watchQuery`/`query`: `cache-first` + `errorPolicy: 'all'`; `mutate`: `errorPolicy: 'all'`. **Consecuencia:** las mutaciones no lanzan excepción con errores GraphQL; los hooks deben leer `errors` (lo hacen `classifySaleResponse` y `isPricingMismatch`). |
| SSR/hidratación | `:439-493` | `initializeApollo` fusiona `__APOLLO_STATE__` con `mergeDeep`; el cliente es singleton. |

#### 36.2 typePolicies y keyFields (`apollo/cache.ts:32-219`)

| Tipo / campo | Política | Motivo |
|---|---|---|
| `StoreOrders` | `keyFields` = `StoreOrders:<idStore>:<pCodeRef>`; si falta, `id`; si no, sin normalizar (`:39-48`) | La tienda forma parte de la clave para separar tenants. |
| `ProductFood` | `ProductFood:<pId>` (`:54-58`) | La disponibilidad en tiempo real actualiza una sola tarjeta. |
| `ExtProductFood` | `ExtProductFood:<exPid>` (`:60-64`) | Idem para extras. |
| `FloorTable` | `keyFields ['tableId']`; `session` con `merge:false`; `status` derivado con `read` (`:67-85`) | Cambios optimistas de sesión visibles en el plano. |
| `TableSession` / `TableSessionItem` | `['sessionId']` (`items` con `merge:false`) / `['itemId']` (`:86-87`) | — |
| `SaleTable` | `keyFields:false` (`:92`) | Foto de la mesa en el momento de la venta. |
| `Query.tableFloor` | `merge:false` (`:95`) | — |
| `Query.getStoreOrdersFinal` | `merge` sin duplicados por `pCodeRef` (`:100-121`) | Paginación. |
| `Query.getAllSalesStoreTotal` | merge superficial (`:125-129`) | — |
| `getCatProductsWithProduct`, `getAllContacts`, `getAllClients` | `keyArgs` + `mergeArraysWithDuplicates` (`:171-215`) | Paginación. |

No hay `typePolicies` para `TaxReport`, `ProfitAndLoss`, `JournalEntry` ni `CashSessionView`: dependen de `refetch`, `evict` o `network-only` en cada hook.

#### 36.3 Updates, refetchQueries y evict existentes

| Situación | Código | Acción |
|---|---|---|
| Venta confirmada | `pkg-hook/src/hooks/useSales/index.ts:1473-1477` | `evict` de `productFoodsAll`, `productFoodsOne` y `getAllExtraProduct` + `gc`; `refetchQueries({include:'active'})`; `GET_ALL_COUNT_SALES` con `network-only`. No se decrementa el stock local, porque un replay idempotente no debe descontar dos veces. La caja se sincroniza por WS. |
| `pricing.mismatch` | `useSales/index.ts:1292-1316` | Ver §36.5. |
| Cambio financiero (devolución, cancelación, cobro) | `useFinancialIndicators/refresh.ts:9-30` (`FINANCIAL_QUERY_NAMES`: `getTodaySales`, `GetSalesAmountToday`, `GetSalesIndicators`, `GetFinancialActivity`, `GetDashboardSummary`, `GetDashboardSalesTrend`, `getAllSalesStore`, `getOneSalesStore`) | `refreshFinancialViews`: refetch selectivo de las consultas activas. Nunca lanza. |
| Cancelaciones | `useSaleCancellations/useSaleCancellationActions.ts:48,115` | `FINANCIAL_QUERY_NAMES` + consultas propias. |
| Reabastecer | `useInventory/useRestockProduct.ts:408` | `refetchQueries`. |
| Venta en espera eliminada | `useSales/usePendingOrders.ts:184-185` | `evict` de `PendingSale:<id>` + `gc`. |
| Reset de configuración | `useAppConfigurations/useResetConfiguration.ts:51-60`; `helper/configuration-cache.ts:158` | `evict` + `gc`. |
| `refetchOnFocus` | `useTaxes/helpers.ts:105-118` (`subscribeRefetchOnFocus`: `focus` + `visibilitychange`, ignora `hidden`); `useTaxes/index.ts:56-72`; activado en el POS en `useSales/index.ts:1288-1289` | R9.08: un POS abierto se entera de cambios fiscales antes de cobrar. |
| Cambio de tenant | `admin src/container/Layout/useStoreSwitch.ts:147-152` | `handleSession` con las cookies de la tienda nueva + `navigateTo('/dashboard')`, una recarga completa (comentario `:150`). La caché anterior desaparece con la recarga, no con `clearStore`. Los cash WS además abortan ante un cambio de `restaurant` (`apolloClient.ts:282,299`). |
| Logout | `pkg-hook/src/hooks/useLogout/index.ts:124` | `client.clearStore()`. |

#### 36.4 Secuencia: refresh de sesión

```mermaid
sequenceDiagram
  autonumber
  participant H as Hook
  participant AL as accessLink
  participant EL as errorLink
  participant HL as httpLink
  participant B as Back
  participant R as refreshSession (fetch plano)
  H->>AL: operación
  AL->>AL: ¿todas las raíces denegadas al rol?
  alt sí (mutation)
    AL-->>H: FORBIDDEN local (sin request)
  else no
    AL->>EL: forward
    EL->>HL: forward
    HL->>B: POST /graphql (Bearer, restaurant)
    B-->>EL: errors[SESSION_EXPIRED]
    EL->>R: refresh (single-flight)
    alt token nuevo
      EL->>HL: reintento con sessionRetried=true
      HL->>B: POST /graphql
      B-->>H: data
    else refresh rechazado
      EL->>EL: markSessionExpired (isLoggedVar)
      EL-->>H: error
    else red / 5xx
      EL-->>H: error original (sesión intacta)
    end
  end
```

#### 36.5 Secuencia: recuperación ante `pricing.mismatch`

```mermaid
sequenceDiagram
  autonumber
  participant POS as useSales (POS)
  participant AP as Apollo cache
  participant B as Back registerSalesStore
  POS->>B: registerSalesStore(total POS)
  B->>B: recalcula con catálogo + taxPreview + motor
  B-->>POS: success=false, errors[type=pricing.mismatch]
  POS->>POS: isPricingMismatch(errors)
  POS->>AP: evict ROOT_QUERY.productFoodsAll / productFoodsOne + gc
  POS->>AP: refetchQueries({include:'active'}) (perfil fiscal, categorías)
  loop cada pId del carrito
    POS->>B: productFoodsOne(pId) network-only
    B-->>POS: ProPrice + taxPreview
  end
  POS->>POS: withFreshTaxFields → dispatch REFRESH_TAX_FIELDS
  POS->>POS: repriceCartAfterMutation (useSales/index.ts:845)
  alt precio cambió o producto faltante (N15/N16)
    POS->>POS: notificación "Revisa el total"
  end
  Note over POS: El cajero vuelve a cobrar; no hay reintento automático
```

Si `productFoodsOne` falla, la línea conserva su precio y los campos `effective*` (N16). Las mesas no usan este camino: `TABLE_SESSION_PRICES_CHANGED` + `repriceTableSession`.

#### 36.6 Propuesta: qué invalidar tras las operaciones futuras de proveedores

**PROPUESTA, no implementada.** Los nombres de las operaciones nuevas son hipotéticos.

| Operación futura | Evict / refetch recomendado | Por qué |
|---|---|---|
| Compra registrada (sin recepción) | `journalEntries`, `trialBalance`, `generalLedger` (si causa CxP); lista de compras | Asiento de compra / pasivo. |
| Recepción de mercancía | `evict` de `ProductFood:<pId>` / `ExtProductFood:<exPid>` recibidos (o de los campos raíz `productFoodsAll`/`productFoodsOne`, igual que tras una venta); `getManagedUnitsInStock`, `stockReconciliation`, `productStockMovements(pId)`, `getStockMovementsByDay`, `getTotalProductsInStock`; `profitAndLoss` cuando exista el costo (R7.04) | Cambian el stock, el kardex y el costo promedio. La disponibilidad en vivo debería llegar por `inventoryAvailability`/`StockUpdatedAll` si el caso de uso publica después del commit, como R5. |
| Devolución a proveedor | lo mismo que la recepción + asientos | Salida de inventario y nota crédito. |
| Pago a proveedor | `getCashMovements(sessionId)`, `getCashSessionReconciliation`, `cashManagementContext` (o mejor, que llegue por `cashManagementChanged`); `getFinancialActivity`; `journalEntries`/`trialBalance`; `FINANCIAL_QUERY_NAMES` si afecta los indicadores | Hoy existe como `SUPPLIER_PAYMENT` (5195 / 1330). |

Regla: reutilizar `refreshFinancialViews` y crear un `INVENTORY_QUERY_NAMES` análogo. No cambiar las `fetchPolicy` globales.

## Parte XII — Pruebas y auditorías

### 37. Inventario de pruebas

- **Conteo estático:** número de `it(`/`test(` encontrados con `grep` el 2026-12-01. Puede ser menor que los tests ejecutados, porque hay bucles y `each` (por ejemplo, `rt06-client-tamper` tiene 15 estáticos y 27 ejecutados).
- **Columna "Último resultado":** solo cita corridas documentadas. Las corridas por script del informe RT §12 son de 2026-12-01. La verificación final del orquestador también es de 2026-12-01, después de D-11..D-14 (ver §38).
- **Listado sin ejecutar** (`npx jest --listTests`, 2026-12-01): back 212 archivos (10 de `pos_print_manager`), hook 40, admin 92 (`jest.config.ts`).

#### 37.1 back (`front-back-server`)

| Ruta | Tipo | Casos | Comando | Último resultado | Limitaciones |
|---|---|---|---|---|---|
| `src/modules/accounting/__tests__/rt02-reference.integration.test.ts` | integración, contable, conciliación | 19 (caso de referencia de 277.000; reconciliador `support/rt02-reconciler.ts`, 11 categorías, 10/10 anomalías sembradas) | `npm run test:accounting` / `test:financial:reconciliation` | 2026-12-01 en verde dentro de `test:accounting` 14/198 y `reconciliation` 8/104 | SQLite. El filtro `idStore` con dos tiendas en un esquema no está probado (RT-02-08; mutantes M05/M18 vivos). |
| `src/modules/accounting/domain/rt02-posting-matrix.test.ts` | unit, contable | 25 estáticos (30 al crearse) | idem | idem | — |
| `src/modules/accounting/__tests__/accounting.integration.test.ts` | integración, contable | 19 | `test:accounting` | idem | — |
| `src/modules/accounting/domain/posting-rules.tax.test.ts` | unit, contable, tributaria | 28 | `test:accounting` | idem | — |
| `src/modules/status_order/__tests__/rt03-tax-matrix.integration.test.ts` | integración, tributaria | 42 (~40 escenarios + bolsa); **1 `it.failing` vigente**: `:288` RT-03-03 | `npm run test:tax` | 26/211 OK | Los `it.failing` de RT-03-01/02/04/07 citados en el informe ya no existen tras D-11..D-14 (`grep` del 2026-12-01). |
| `src/modules/taxes/infrastructure/rt03-tax-report.test.ts` | unit/integración, tributaria, conciliación | 15 | `test:tax`, `reconciliation` | OK | — |
| `src/modules/taxes/infrastructure/rt03-profile-versions.integration.test.ts` | integración, tributaria | 3 | `test:tax` | OK | — |
| `src/modules/status_order/__tests__/rt04-checkout-routes.integration.test.ts` | integración, regresión | 8 estáticos (7 al crearse; 27 rutas en bucle) | `npm run test:financial` | 13/234 OK | Mutantes 04-M03/M05/M07 vivos; M06 sin re-ejecutar. |
| `src/modules/stock/__tests__/rt05-stock-integrity.integration.test.ts` | integración, regresión | 23 (RT-05-01/02/03) | `test:financial` | OK | El lock real solo se verifica en PG (PENDIENTE-PG). |
| `src/modules/status_order/__tests__/rt05-fault-injection.integration.test.ts` | fault injection | 5 estáticos / 16 puntos | `test:financial` | 16/16 todo o nada | — |
| `src/shared/infrastructure/db/sequelize/migrations/__tests__/rt05-migrations.integration.test.ts` | integración, migraciones | 8 (`:64,74,97,108,120,137,152,166`) | `test:financial` | OK | Índice parcial, FK, `CONCURRENTLY` e `INVALID` solo en PG. |
| `src/modules/status_order/__tests__/rt05-model-stress.integration.test.ts` | model-based, stress | 3 (modelo 500×8, stress con `RT05_STRESS`) | `test:financial` (1.000) / `npm run test:financial:stress` (10.000) | 3/3; 10.000/10.000; 0 divergencias; 230,5 s; heap pico 1.148 MB | Crecimiento del heap sin analizar. |
| `src/shared/infrastructure/authorization/__tests__/rt06-permission-matrix.test.ts` | integración, permisos, WS | 13 estáticos (19 al crearse) | `test:financial` | OK (antes 2 fallos de RT-06-01) | — |
| `src/modules/status_order/__tests__/rt06-client-tamper.integration.test.ts` | integración, regresión, diferencial front/back | 15 estáticos / 27 (33 payloads, 30 carritos `LCG(20261201)`) | `test:financial` | OK | Sin domicilio. |
| `src/shared/infrastructure/graphql/scalars/money.redteam.test.ts` | property | 7 (105.000 casos); `test.failing` `:104` RT-01-08 | `test:financial`, `test:financial:properties` | 7/7 | — |
| `src/modules/status_order/__tests__/brief-cases.integration.test.ts` | integración, contable, tributaria, conciliación | 9 (casos 8, 11, 16, 17, H6, H7, R6.06, R6.08…) | `test:tax`, `reconciliation` | OK | — |
| `src/modules/status_order/__tests__/sale-taxes.integration.test.ts` | integración, tributaria | 10 | `test:tax` | OK | — |
| `src/modules/taxes/**` (`resolve-line-tax` 27, `tax-profile` 10, `tax-preview` 6, `delivery-tax` 5, `tax-catalog` 4, `sale-tax-snapshot` 4, `tax-profile-impact` 4, `tax-report.query` 7, `.reconciliation` 9, `.by-activity` 4, `.frozen-family` 4, `tax-unclassified` 3, `tax-diagnostics` 5, `load-tax-profile` 3+4, `activity-columns.migrations` 3, `taxes.resolver` 11) | unit/integración, tributaria | ver conteos | `test:tax` | OK | — |
| `src/modules/merchant_legal/**` (`legal-profile.rules` 9, `merchant-legal.resolver` 2, migraciones `store-tax-profile-versions` 4+4) | unit, migración | — | `test:tax` | OK | — |
| Migraciones fiscales: `products/.../20261130130000-add-tax-fields-to-products.test.ts` 5, `20261201100000-create-product-tax-changes` 4, `status_order/.../20261130140000-sale-tax-snapshot` 10, `20261130160000-sale-delivery-tax` 2, `20261201091000-orders-statuses-money-decimal` 3, `sales_refunds/.../20261130150000-refund-tax-split` 3, `tables/.../20261201090000-table-session-items-tax-key` 2 | migración | — | `npx jest <ruta>` | en verde en la corrida completa (§38) | SQLite. |
| `src/shared/infrastructure/db/sequelize/migrations/{lock-retry.test.ts, __tests__/tenant-cli.test.ts, tenant-runner.retry.test.ts, umzug-order.test.ts}` | unit, migraciones | — | `npx jest src/shared/infrastructure/db` | idem | — |
| `src/shared/infrastructure/graphql/__tests__/schema.test.ts` | contrato | 5 | `npx jest schema.test` | idem | — |
| `src/shared/infrastructure/graphql/__tests__/legacy-api-retired.test.ts` | regresión | — | idem | idem | — |
| `src/shared/infrastructure/authorization/__tests__/operation-policies.test.ts` | permisos (cobertura de políticas) | 10 | idem | idem | — |
| `src/modules/reports/__tests__/report-permissions.test.ts` | permisos | 6 | `test:accounting` | idem | — |
| `src/modules/products/__tests__/product-tax-authorization.test.ts` 8, `product-category-tax-authorization.test.ts` 5, `product-tax-changes.integration.test.ts` 5 | permisos, tributaria | — | `npx jest src/modules/products` | idem | — |
| `src/modules/stock/__tests__/stock-reconciliation.integration.test.ts` | conciliación | 6 | `reconciliation` | OK | — |
| `src/modules/sales_reconciliation/application/reconciliation.{tax,timezone}.test.ts` | conciliación | 5+5 | `reconciliation` | OK | — |
| `src/modules/sales_refunds/application/use-cases/manage-sale-refunds.tax.test.ts` | tributaria | 11 | `npx jest src/modules/sales_refunds` | idem | — |

#### 37.2 hook (`pkg-hook`)

| Ruta | Tipo | Casos | Comando | Último resultado | Limitaciones |
|---|---|---|---|---|---|
| `src/hooks/useSales/helpers/extra-input.utils.test.ts` | regresión de contrato (RT-08-01) | 4 (`:5,19,33,41`) | `npx jest extra-input` | en verde en hook 344 (orquestador, después de D-11..D-14) | Solo cubre adicionales y opcionales. |
| `src/hooks/useSales/helpers/money-minor.redteam.test.ts` | property | 7 (120.000 con `RT_SEEDS`); `test.failing` en `:94` (RT-01-05), `:99` (RT-01-05b), `:102` (RT-01-03) | `npx jest money-minor` | verde | — |
| `src/hooks/useSales/helpers/rt03-bag-front-vs-back.test.ts` | diferencial, tributaria | 5 | `npx jest rt03-bag` | verde | — |
| `src/hooks/useSales/helpers/rt06-front-guards.test.ts` | unit, mutación | 8 | `npx jest rt06-front` | verde (14/14 mutantes del agente 06 muertos) | — |
| `src/hooks/useSales/helpers/{pricing-mismatch.utils,line-tax.utils,checkout-readiness,cash-sale-attempt.classify}.test.ts` | unit, regresión (H7, N15, N16, H1, RT-06-04) | — | `npx jest useSales/helpers` | verde | — |
| `src/hooks/useTaxes/helpers.test.ts` | unit (`refetchOnFocus`) | — | idem | verde | — |
| `useTaxes/useUnclassifiedProducts.test.tsx`, `useCreateCategoryProduct.test.tsx`, `usePaginatedCategories/index.test.tsx` | — | — | — | **NO SE EJECUTAN** (`jest.config.ts:8` solo admite `.ts`; N7/RT-06-07) | Faltan devDeps (requiere autorización). |

#### 37.3 admin (`front-admin-storev2`)

| Ruta | Tipo | Casos | Comando | Último resultado |
|---|---|---|---|---|
| `src/container/finance/taxes/rt06-sum-money.test.ts` | unit, regresión (RT-06-06) | 4 | `npx jest --config jest.config.ts rt06-sum-money` | verde en admin 547 |
| `src/container/finance/taxes/{helpers.test.ts,index.test.tsx}` | unit/componente | — | idem | verde |
| `src/container/finance/accounting/{ProfitTab.test.tsx,AccountsTab.test.tsx}` | componente (P&G `incomplete`, mapeos) | — | idem | verde |
| `src/container/orders/create/ModalSales/ModalSales.component.test.tsx` | componente (H1) | — | idem | verde |

#### 37.4 motor (`exact-cart-totals/test`)

| Ruta | Tipo | Casos | Comando | Último resultado |
|---|---|---|---|---|
| `test/red-team-properties.test.mjs` | property, mutación | 11: 9 pass + 2 `todo` (`:404` RT-01-01, `:425` RT-01-03); ≈130.300 casos | `npm run test:properties:redteam` (`RT_FULL=1`), o `RT_SEED=<k> node --test test/red-team-properties.test.mjs` | 2026-12-01: 0 fail, 20,4 s |
| `test/properties.test.mjs` | property (10.000 semillas; propiedad D-14 de bolsa en cortesía `:195`) | — | `npm run test:properties` | verde |
| `test/tax.test.mjs` | unit | — | `npm test` | 31 pass + 2 todo (orquestador, después de D-11..D-14) |

### 38. Resultados

Cada fila es una corrida distinta; no se suman entre sí.

#### 38.1 Evolución del back por lote

| Momento (2026-12-01) | Suites / tests del back | `tsc` | hook | admin | motor | Fuente |
|---|---|---|---|---|---|---|
| Lote 1 final | 150 / 1.171 | 0 | 286 | 81 / 476 | 15/15 | checklist POS-TAX, lote 1 |
| Lote 2 final | 160 / 1.225 | 0 | 286 | 82 / 483 | — | idem |
| Lote 3 (pasada corta) | 167 / 1.282 | 0 | 295 | 83 / 495 | 17/17 | idem |
| Lote 4 final | 1.377 tests (3 suites no verificables por cambios ajenos) | 0 | 298 | 497 | 17/17 | idem |
| Lote 5 final = **baseline antes del red team** | 179 / 1.368 | 0 | 309 (34 suites) | 87 suites / 533 (`tsc` 1.149 errores preexistentes) | 19 + 10.000 semillas | informe RT §5 |
| Verificación final del red team | 197 / 1.634 | 0 (sin `pos_print_*`) | 337 + build | 539 | 28 pass + 2 todo | informe RT §22 |
| **Último baseline conocido** (después de D-11..D-14) | **202 / 1.684** (`--testPathIgnorePatterns pos_print_manager`) | 0 (sin `pos_print_*`) | **344** + build | **547** | **31 pass + 2 todo**; `test:properties` y `:redteam` OK | contexto del orquestador |

Comprobación cruzada: `--listTests` lista 212 archivos en el back, y 212 − 10 de `pos_print_manager` = 202 suites, que coincide con el baseline. pkg-components: 620 tests en 89 suites, solo baseline y sin cambios.

#### 38.2 Red team (según los informes)

- **Pruebas:** había 2.229 sin contar comp. Se agregaron **+311** (back +266, hook +28, admin +6, motor +11), una cota superior. Al cierre del red team había 2.540.
- **Archivos creados por el red team:**
  - back: 13 (12 `rt0*` + `money.redteam`);
  - hook: 4;
  - admin: 1;
  - motor: 1.
- **Scripts del back** (2026-12-01):

| Script | Resultado |
|---|---|
| `test:financial` | 13/13 suites, 234/234 tests, 114,6 s |
| `test:accounting` | 14/198, 6,0 s |
| `test:tax` | 26/211, 7,1 s |
| `test:financial:reconciliation` | 8/104, 4,9 s |
| `test:financial:stress` | 3/3 |
| `test:financial:properties` | motor 9 pass + 2 todo; back 7/7 |

- **Omitidas o marcadas hoy** (`grep` del 2026-12-01):
  - back: `it.failing` en `rt03-tax-matrix:288` (RT-03-03, bloqueado por R5.05) y `test.failing` en `money.redteam:104` (RT-01-08);
  - hook: `test.failing` ×3 (`money-minor.redteam:94,99,102`);
  - motor: `todo` ×2 (`red-team-properties:404,425`).
- **Bloqueadas:**
  - PostgreSQL: `integration-postgres.yml` existe en `.github/workflows/` y nunca se ejecutó, porque no hay PG ni Docker local;
  - 3 suites `.tsx` del hook (N7);
  - `pos_print_manager`/`pos_print_core/adapters`, excluidas por cambios ajenos.

**Casos generativos y semillas:**

| Suite | Casos | Semilla / variable |
|---|---:|---|
| motor `red-team-properties` | ≈130.300 | `RT_SEED`, `RT_MONEY`, `RT_COMBO`, `RT_RESIDUE`, `RT_FULL=1` |
| motor `properties` | 10.000 | `PROPERTY_SEEDS=10000` |
| hook `money-minor.redteam` | 120.000 | `RT_SEEDS` |
| back `money.redteam` | 105.000 | fija |
| back `rt06-client-tamper` | 30 carritos | `LCG(20261201)` |
| back modelo `rt05-model-stress` | 500 × 8 = 4.000 transiciones | `RT05_SEED=20261201` |
| **Total** | **≈365.330 + 4.000 transiciones** | |

**Mutación** (98 mutantes, 90 muertos, 8 vivos, 1 equivalente; 91,8 %):

| Agente | Mutantes | Muertos | Vivos |
|---|---:|---:|---|
| 01 motor | 18 | 17 | M10 (equivalente) |
| 02 contabilidad | 20 | 18 | M05, M18 (`idStore`) |
| 03 tributación | 20 | 20 | — |
| 04 pagos/caja | 13 | 9 | M03, M05, M06 (cubierto por H14, sin re-ejecutar), M07 |
| 05 inventario | 12 | 11 | M03 (`releasedQty`) |
| 06 front/permisos | 14 | 14 | — |
| RT-08-01 | 1 | 1 | — |

**Stress (SQLite):**

| Corrida | Ventas OK | Devoluciones | Reintentos duplicados | Tiempo | Heap pico |
|---|---|---|---|---|---|
| 1.000 | 1.000 | 23 | 30 | 31,5 s | 607 MB |
| 10.000 | 10.000 | 330 | 315 | 172,6 s | 890 MB |
| 10.000 (re-corrida después de la remediación) | 10.000 | 359 | 315 | 149,5 s | 1.148 MB |

En las tres corridas: 0 fallos y 0 diferencias.

**Intermitencia:** N=20 × 14 suites = 1.800 ejecuciones, 0 fallos.

**Bugs:**
- 45 con ID (P0 1, P1 6, P2 6, P3 32), más 5 sospechas (S-02..S-06).
- 21 corregidos y 24 abiertos al cierre del red team.
- Después, D-11, D-12, D-13 y D-14 se implementaron (checklist POS-TAX `:298`). Siguen pendientes la confirmación del contador y el propietario, y RT-03-03 (bloqueado).
- En los lotes 1–5 se corrigieron además los BLOCKER y N* listados en §39.

### 39. Reproducción de bugs corregidos

Formato: **Contexto · Datos · Pasos · Antes · Causa · Solución (archivos) · Regresión · Después · Riesgo de reaparición.**

**39.1 RT-08-01 (P0) — venta bloqueada por `BAD_USER_INPUT`**
- **Contexto:** POS con un producto que tiene adicionales. Lo reportó el usuario; el red team no lo detectó.
- **Datos:** extra con stock gestionado; la query de catálogo trae `reservedStock`/`availableStock`.
- **Pasos:** añadir el extra al carrito → Cobrar.
- **Antes:** `registerSalesStore` responde `BAD_USER_INPUT` (`ExtProductFoodInput` sin esos campos) y no hay venta.
- **Causa:** el carrito reenviaba la fila completa del catálogo; los campos del lote 4 rompieron el input estricto.
- **Solución:** lista blanca en `pkg-hook/src/hooks/useSales/helpers/extra-input.utils.ts:10-83`; usos en `useSales/index.ts:1248,1667-1670`.
- **Regresión:** `extra-input.utils.test.ts:19,33,41`; mutante muerto.
- **Después:** el payload solo lleva los campos del input.
- **Riesgo:** ALTO al añadir campos a queries de catálogo, mesas o pendientes. La prueba con filas reales sigue ABIERTA fuera de los adicionales.

**39.2 RT-04-01 (P1) — confirmar un pago sin referencia**
- **Contexto:** cobro con tarjeta o transferencia (D-10).
- **Pasos:** elegir tarjeta y confirmar sin referencia; o escribirla y que `clearCashReceived` la borre.
- **Antes:** la UI dejaba confirmar y el back rechazaba con `PAYMENT_REFERENCE_REQUIRED`; la referencia se borraba sola.
- **Causa:** `paymentGate`/`canSubmit` no exigían la referencia.
- **Solución:** `pkg-hook/src/hooks/useSales/helpers/checkout-readiness.ts` (`paymentGate`, `authorizationReferenceIssue`), usada en `useSales/index.ts:1393-1398`; admin `ModalSales/index.jsx:59`.
- **Regresión:** `checkout-readiness.test.ts`, `ModalSales.component.test.tsx`, `brief-cases` R6.06.
- **Después:** el botón queda deshabilitado con un mensaje.
- **Riesgo:** MEDIO. Cualquier ruta de cobro nueva (pago mixto, `SPLIT_PAYMENTS`) debe pasar por `paymentGate`.

**39.3 RT-06-01 (P1) — suscripciones WS sin autenticación**
- **Datos:** socket sin `connectionParams`.
- **Pasos:** `subscription{StockUpdatedAll(idStore:"victim-store"){pId newStock}}` y `reportJobUpdated(jobId:"job-1")`.
- **Antes:** recibía stock y jobs de otro tenant (`{"pId":"p-secret","newStock":42}`).
- **Causa:** `withFilter` solo comparaba argumentos.
- **Solución:** `src/ws-schema.ts:174-279`: `authorizeCashSubscriber` al suscribirse, tenant tomado de `connectionParams`, `idUser` para los jobs.
- **Regresión:** `rt06-permission-matrix.test.ts` › "RT-06 suscripciones WS".
- **Después:** UNAUTHENTICATED o FORBIDDEN.
- **Riesgo:** MEDIO. Una suscripción nueva sin el patrón vuelve a abrir el hueco; no hay prueba que exija autorización en **todas** las suscripciones de `wsSchema`.

**39.4 RT-06-01/R1 — regresión: WS cortado a los 15 minutos**
- **Contexto:** la primera corrección revalidaba el JWT en cada evento.
- **Pasos:** abrir el POS o la caja y esperar más de 15 min (TTL del access token).
- **Antes:** a partir del minuto 15, todos los eventos se descartaban; la caja y el stock dejaban de actualizarse.
- **Causa:** el socket conserva el token de la conexión, que vence.
- **Solución:** revalidar **membresía y permiso**, no el JWT, con caché de 30 s (`ws-schema.ts:86-110`). En el front, `createCashWsLink` refresca antes de conectar y reinicia ante una rotación (`apolloClient.ts:284-300`).
- **Regresión:** `rt06-permission-matrix.test.ts`.
- **Después:** un miembro revocado deja de recibir eventos en ≤ 30 s; los demás siguen recibiéndolos.
- **Riesgo:** MEDIO si alguien "endurece" el filtro con `verifyJwt`.

**39.5 RT-06-04 (P1) — error definitivo leído como pago ambiguo**
- **Datos:** cantidad 0 o −1, descuento −5 % o 150 %, `pId` ajeno o `totalProductsPrice:null`, con `paymentInput`.
- **Antes:** "Verifica el pago original: no fue posible confirmar el resultado"; el hook bloqueaba el reintento.
- **Causa:** `classifyFailure` trataba el `Error` plano como resultado incierto.
- **Solución:** `SaleValidationError` (`status_order/application/sale-pricing-policy.ts:8`), clasificado en `register-sale.usecase.ts:540`; hook `cash-sale-attempt.classify`.
- **Regresión:** `rt06-client-tamper` › "RT-06-04".
- **Después:** rechazo definitivo con su causa.
- **Riesgo:** MEDIO. Una validación nueva que lance `Error` plano reintroduce el bug.

**39.6 RT-05-01 (P1) — unidades fantasma al reactivar el control de stock**
- **Pasos:** `updateManageStock(manageStock:true)` sobre un producto que ya lo tenía activo.
- **Antes:** +5 unidades fantasma.
- **Causa:** re-"activar" volvía a aplicar el stock inicial.
- **Solución:** no-op si el valor no cambia (`stock/infrastructure/repositories/sequelize.controller.repository.ts:78`).
- **Regresión:** `rt05-stock-integrity`.
- **Riesgo:** BAJO.

**39.7 RT-05-02 (P1) — kardex y stock divergentes con reabastecimientos concurrentes**
- **Antes:** kardex en 30 y stock en 20.
- **Causa:** lectura, delta y escritura sin transacción ni lock.
- **Solución:** `stock.resolver.ts:223-259` (transacción + `InventoryLedger.lock` + `findByIdForUpdate`); los eventos se emiten después del commit (R5).
- **Regresión:** `rt05-stock-integrity`.
- **Riesgo:** ALTO en PG, donde no está verificado. La carrera análoga del restock de extras (`product-extra.resolver.ts:204`) sigue ABIERTA.

**39.8 RT-05-03 (P2) — pendientes sin re-reservar y errores tragados**
- **Solución:** `recommitWaitlist` (`stock/infrastructure/reservations/inventory-ledger.ts:277-288`), sin `catch` silencioso (R4).
- **Regresión:** `rt05-stock-integrity`.
- **Riesgo:** BAJO.

**39.9 BLOCKER lote 2 — exporte sin permiso por `reportId`**
- **Contexto:** `requestReportExport`/`downloadReport` solo exigían `reports.export`.
- **Pasos:** un rol sin `finance.read` pide `financial.*` o descarga un job ajeno.
- **Antes:** obtenía reportes financieros.
- **Solución:** `reportGrants`/`canAccessReport` (`reports/domain/catalog/report-catalog.ts:494,506`), comprobados en la solicitud, la descarga y el reintento (`report-request.service.ts:154,211,230`) y en el catálogo (`report-catalog.service.ts:35`).
- **Regresión:** `report-permissions.test.ts`; `rt06-permission-matrix` (fila de exportes `financial.*`); mutante 06-M11 muerto.
- **Riesgo:** MEDIO. Un reporte nuevo sin `reportGrants` queda expuesto a quien tenga `reports.export`.

**39.10 BLOCKER lote 2 — devoluciones fiscales de ventas anuladas**
- **Pasos:** anular una venta que tenía una devolución y emitir `taxReport` del periodo.
- **Antes:** la devolución restaba impuesto de una venta que no contaba.
- **Causa:** `taxReportRefundsSql`/`taxDetailRefunds` no filtraban por venta concluida.
- **Solución:** filtro `ty."state" = :concluded` (`taxes/infrastructure/tax-report.query.ts:48-49,75,93,127,144`).
- **Regresión:** `tax-report.query.test.ts`, `rt03-tax-report`.
- **Riesgo:** MEDIO. Toda consulta fiscal nueva debe filtrar `TAX_REPORT_CONCLUDED_STATE`.

**39.11 BLOCKER lote 3 — POS y back calculaban impuestos distintos por categoría**
- **Contexto:** jerarquía producto → categoría → actividad → tienda.
- **Datos:** producto sin `taxCode` en una categoría con `IVA_5`.
- **Antes:** el POS cobraba con su regla local y el back recalculaba otra; la venta se rechazaba o el impuesto declarado no coincidía.
- **Solución:**
  - el POS usa `taxPreview` del back (`productFoodsAll/One`);
  - el back rechaza con `pricing.mismatch`;
  - el hook refresca (`useSales/index.ts:1292-1316`, `pricing-mismatch.utils.ts`).
- **Regresión:** `pricing-mismatch.utils.test.ts`, `line-tax.utils.test.ts`, `rt06-client-tamper` (30 carritos, 0 diferencias).
- **Riesgo:** MEDIO. Hay una diferencia de regla documentada: back `included = product ?? store` frente a POS `product ?? effectiveTaxIncluded ?? store` (`line-tax.utils.ts:83`).

**39.12 N15/N16 (lote 3) — el reintento tras un `mismatch` no actualizaba el precio**
- **Antes:** solo se refrescaban los impuestos; si fallaba `productFoodsOne`, la línea perdía los campos `effective*`.
- **Solución:** `withFreshTaxFields` actualiza el unitario y avisa "Revisa el total"; sin dato fresco, la línea conserva lo anterior.
- **Regresión:** `pricing-mismatch.utils.test.ts`.
- **Riesgo:** BAJO.

**39.13 BLOCKER lote 4 — el IVA podía mapearse a una cuenta de ingreso**
- **Pasos:** `updateAccountingMapping` del concepto IVA a 4135.
- **Antes:** el IVA cobrado aparecía como ingreso en el P&G.
- **Solución:** `PROTECTED_CONCEPTS` (`accounting/application/accounting-mappings.ts:30,50`), cuenta exclusiva y rechazo de cuentas compartidas.
- **Regresión:** `accounting.integration.test.ts`, `posting-rules.tax.test.ts`.
- **Riesgo:** BAJO.

**39.14 BLOCKER lote 4 — reportes rotos tras un remapeo**
- **Antes:** los saldos solo leían la cuenta vigente; los movimientos de la cuenta anterior desaparecían.
- **Solución:** `conceptAccountsSql` (`accounting/application/accounting-queries.ts:94`), con cuentas históricas por concepto.
- **Regresión:** `accounting.integration`.
- **Riesgo:** MEDIO, en consultas contables nuevas que no usen `conceptAccountsSql`.

**39.15 BLOCKER lote 5 — migraciones que abortaban la cadena de umzug**
- **Contexto:** índices UNIQUE (`pCodeRef` 170000, cobros 150000) sobre datos sucios.
- **Pasos:** tenant con `pCodeRef` duplicado → arranque.
- **Antes:** la migración lanzaba, umzug se detenía y los modelos de Sequelize quedaban adelantados respecto al esquema: POS caído.
- **Solución:**
  - `ensureUniqueIndex` registra sin abortar (`src/shared/infrastructure/db/sequelize/migrations/unique-index.ts:102,147`);
  - script `npm run repair:unique-indexes`;
  - alerta `UNIQUE_INDEX_MISSING`;
  - `freeze-tax-family` renombrada a `20261201165000`;
  - orden por timestamp (`sortMigrationPaths`, `umzug.config.ts:38`).
- **Regresión:** `rt05-migrations.integration.test.ts:74,152`, `umzug-order.test.ts`.
- **Riesgo:** ALTO. Una migración que lance por datos repite el incidente.

**39.16 Regresión `lock_timeout` (N29)**
- **Antes:** la corrección envolvía en un try/catch que capturaba **cualquier** error (la misma clase de regresión).
- **Solución:** `isExpectedDdlConflict` (`lock-retry.ts:25`) solo tolera `55P03`/`57014`/`23505` y el unique de SQLite; el resto se relanza. `withLockRetry` (`lock-retry.ts:38`).
- **Regresión:** `lock-retry.test.ts`, `rt05-migrations.integration.test.ts:108`.
- **Riesgo:** MEDIO. Solo se ha verificado en SQLite.

**39.17 N30 — tenant con migración fallida sirviendo ventas**
- **Solución:** el tenant queda marcado; `registerSale` responde `TENANT_SCHEMA_OUTDATED` (`tenant-runner.ts:23,30`) sin tocar la BD; reintento en segundo plano con backoff de 1 → 30 min.
- **Regresión:** `rt05-migrations.integration.test.ts:137`, `tenant-runner.retry.test.ts`.
- **Riesgo:** MEDIO. Bloquea cobros legítimos si la migración nunca converge (lección: "guards que bloquean ventas").

**39.18 Motor — reparto de descuento con bolsa en extras (lote 5, R9.11)**
- **Contexto:** lo detectaron las propiedades con semilla.
- **Datos:** línea con extras que llevan impuesto propio `PER_UNIT` incluido (bolsa) y descuento global.
- **Antes:** el descuento se repartía sobre el bruto del extra, incluida la parte fija de INC por unidad. El neto del extra podía quedar por debajo de su impuesto fijo y se rompía "neto + descuento = bruto".
- **Solución:** reparto en dos niveles con tope (`exact-cart-totals/src/cart-totals.ts:155-165`): primero producto y extras que comparten impuesto, sin bajar del fijo del grupo; después extras con impuesto propio, proporcional a `bruto − fijo propio`.
- **Regresión:** `test/properties.test.mjs:91-92` (invariantes), 10.000 semillas.
- **Riesgo:** MEDIO. **El motor 16 no está publicado**: los consumidores sin el alias no reciben la corrección.

**39.19 N20 — test intermitente del back**
- **Antes:** 3 de 4 corridas en verde.
- **Causa:** el flush del outbox de inventario corría después del teardown del sandbox.
- **Solución:** `settleInventoryFlushes()` (`stock/infrastructure/outbox/inventory-outbox.relay.ts:130`), llamado en `cash_management/__tests__/support/tenant-sandbox.ts:59` y en `rt05-fault-injection:153,157`. N23 añadió `LogDanger` en errores inesperados.
- **Regresión:** intermitencia N=20 → 0/1.800.
- **Riesgo:** MEDIO. Un sandbox nuevo sin `settleInventoryFlushes` lo reintroduce.

**39.20 Resolver de campo no registrado (`StoreTaxProfile`)**
- **Contexto:** prueba en navegador antes de la auditoría.
- **Antes:** campos del perfil fiscal en `null` en vivo, aunque los tests del módulo pasaban.
- **Causa:** el resolver estaba exportado en el módulo pero no en el mapa central.
- **Solución:** `src/shared/infrastructure/graphql/resolvers.ts:86-87`.
- **Regresión:** `schema.test.ts:16`.
- **Riesgo:** ALTO en cualquier type resolver nuevo. Hay que añadirlo al mapa y a `schema.test.ts`.

**39.21 `$tip` faltante (lote 1, B1)**
- **Antes:** las mutaciones de caja controlada y domicilio no declaraban ni pasaban `$tip`; la propina se perdía o la venta no cuadraba con `expectedCheckoutTotal`.
- **Solución:** `pkg-hook/src/hooks/useSales/cash-sale.mutation.ts:3-4` declara `$tip:Float` y lo pasa.
- **Regresión:** `rt04-checkout-routes` (propina); `rt06-client-tamper` (`tip.invalid`, `tip.exceeds_net`).
- **Riesgo:** MEDIO. Hay varias variantes de la mutación en el hook (`useClients/queries.ts` también declara `registerSalesStore`); un argumento nuevo debe añadirse en todas.

**39.22 `stock || 1` (N21/N25)**
- **Pasos:** `updateProductFoods` con `stock: 0`.
- **Antes:** el stock quedaba en 1 y se generaba un RESTOCK inicial fantasma.
- **Solución:** se respeta lo enviado (`products.resolver.ts:360-361`).
- **Regresión:** suite de productos y `stock-reconciliation`.
- **Riesgo:** BAJO.

**39.23 `.env` y `git add` ajeno (proceso)**
- **Contexto:** otra sesión del usuario hizo un `git add` amplio en el back, incluido `.env` (en stage, sin inspeccionar). Además, restaurar archivos completos durante la mutación pisó cambios concurrentes.
- **Solución:**
  - revertir con ediciones puntuales;
  - revisar `git diff --cached --name-only` antes de cualquier commit;
  - nunca hacer commit de `.env`.
- **Riesgo:** ALTO. El `.env` está versionado en el historial: hay que rotar secretos, y el push está bloqueado.

**39.24 RT-06-03 (P2) — cambio fiscal indirecto por categoría**
- **Pasos:** el rol `noFinance` ejecuta `updateProductCategory` hacia una categoría con otro `taxCode`.
- **Solución:** con `taxEnabled`, exige `canManageStoreSettings` (H6 + R2; `products.resolver.ts:562`).
- **Regresión:** `product-category-tax-authorization.test.ts`.
- **Riesgo:** BAJO.

**39.25 RT-03-06 / N28 — devoluciones con la familia fiscal vigente**
- **Antes:** la conciliación 2408/2495 no cuadraba si la familia del producto cambiaba entre la venta y la devolución.
- **Solución:** familia congelada (migración 165000; H9).
- **Regresión:** `tax-report.frozen-family.test.ts`, `rt03-tax-report`.
- **Riesgo:** BAJO.

**39.26 RT-02-02 / RT-02-03 / RT-02-04 — reglas de asiento**
- **Antes:**
  - `sourceId` no determinista: segundo asiento posible con el split activado;
  - un snapshot nulo dejaba el IVA sin revertir;
  - un importe negativo invertía el gasto.
- **Solución:** `posting-rules.ts:146,246-247`; `record-operations.ts:62,80-81`.
- **Regresión:** `rt02-posting-matrix`.
- **Riesgo:** BAJO.

**39.27 RT-06-06 / N35 — `sumMoney` del admin convertía lo no parseable en 0**
- **Antes:** `sumMoney(['1000','1.234,56'])` daba 1000; un `null` se mostraba como "0".
- **Solución:** `admin src/container/finance/taxes/helpers.ts` (`null` → "—").
- **Regresión:** `rt06-sum-money.test.ts`.
- **Riesgo:** BAJO mientras el back emita `Money` normalizado.

**39.28 N34 — `lockStoreMappings` no bloqueaba**
- **Antes:** era un `UPDATE` que afectaba 0 filas si faltaba el mapeo.
- **Solución:** `SELECT … FOR UPDATE` en PG; exige 1 fila → `ACCOUNTING_MAPPING_MISSING` (`accounting/application/ledger.ts:108`).
- **Regresión:** `accounting.integration`.
- **Riesgo:** MEDIO. En SQLite no tiene efecto; solo PG lo verifica.

**39.29 RT-01-02 — una cantidad inválida daba impuesto 0 en el motor**
- **Solución:** `computeLineTax`/`productMinor` lanzan error (H11; `exact-cart-totals/src/tax.ts:69`).
- **Regresión:** motor RT-01-02/02b.
- **Riesgo:** MEDIO hasta publicar el motor.

### 40. Guía de ejecución

Comandos tomados de los `package.json` el 2026-12-01.

**Regla general:**
- Ningún test ni script de escritura se ejecuta contra una base real. Los tests del back crean un SQLite temporal (`createTenantSandbox`).
- La base de desarrollo `~/app_data/database.sqlite` es **solo lectura** para diagnóstico: usa `sqlite3 -readonly`.

#### 40.1 Variables (solo nombre y propósito; no leer `.env`)

| Variable | Repo | Propósito |
|---|---|---|
| `DIALECT_DB` | back | Selecciona SQLite o PostgreSQL. |
| `HOST_DB`, `PORT_DB`, `USER_DB`, `PASS_DB`, `NAME_DB`, `DATABASE_URL`, `USE_SSL_CONNECTION`, `SQLITE_BUSY_TIMEOUT_MS` | back | Conexión a la base. |
| `PATH_EXTERNAL_OS` | back | Carpeta bajo `$HOME` para datos (por defecto `app_data`). SQLite en `~/<PATH_EXTERNAL_OS>/database.sqlite` (`src/shared/infrastructure/db/sequelize/sequelize.connect.ts:33-42`). |
| `RUN_TENANT_MIGRATIONS_ON_BOOT` | back | Migrar tenants al arrancar. `migration:tenants:run` lo ignora. |
| `JWT_SECRET`, `JWT_REFRESH_SECRET`, `REFRESH_TOKEN_EXPIRY`, `TEMPORARY_SESSION_MINUTES`, `OTP_SECRET`, `COOKIE_SECURE` | back | Autenticación y sesión. |
| `PORT`, `HOST`, `FRONT_URL`, `WEB_ADMIN_STORE`, `WEB_CLIENT` | back | Red y CORS. |
| `VENTY_CASH_VALIDATE_STORES`, `VENTY_CASH_VALIDATE_PERMISSIONS`, `VENTY_CASH_ALLOW_SELF_APPROVAL`, `VENTY_CASH_ENFORCE_BLIND_COUNT`, `VENTY_REFUNDS_ALLOW_SELF_CONFIRMATION` | back | Políticas de caja y devoluciones. |
| `ALLOW_UNAUTHENTICATED_DEMO` | back | Demo sin auth. **No activar en producción.** |
| `RT05_STRESS`, `RT05_SEQS`, `RT05_STEPS`, `RT05_SEED`, `RT_SEEDS`, `UPDATE_GOLDEN` | back/hook | Tamaño y semillas de las pruebas. |
| `RT_FULL`, `RT_SEED`, `RT_MONEY`, `RT_COMBO`, `RT_RESIDUE`, `PROPERTY_SEEDS` | motor | Propiedades. |
| `NEXT_PUBLIC_URL_BACK_SERVER`, `NEXT_PUBLIC_CASH_WS_URL`, `NEXT_PUBLIC_URL_ADMIN_SERVER_SOCKET`, `NEXT_PUBLIC_URL_ADMIN_SERVER_HTTPS` | admin | HTTP, WS del back, WS de caja y servicios legados (`apolloClient.ts:196-200,275,308-312`). |

#### 40.2 Comandos

| Comando | Directorio | Prerrequisitos | Advertencias |
|---|---|---|---|
| `npm run dev` (nodemon → `node -r ts-node/register -r tsconfig-paths/register ./src/server.ts`) | `front-back-server` | `npm install`; variables de BD y JWT | `nodemon.json` define otro `exec` (`--loader ts-node/esm`), pero el script `dev` pasa `--exec` explícito. Con `RUN_TENANT_MIGRATIONS_ON_BOOT` activo migra **todos** los tenants de la base configurada. |
| `npm run build` (`tsc --project .`) / `npm run prepare-build` (+ copia de `.gql`) / `npm start` (`build/server.js`) | back | — | Sin `postbuild:copy:gql`, el build no tiene esquema. |
| `npx tsc --noEmit -p .` | back | — | Último resultado: 0 errores **sin** `pos_print_*` (otra sesión edita esos módulos). |
| `npx jest --runInBand --forceExit src --testPathIgnorePatterns pos_print_manager` | back | — | Baseline: 202/1.684 (2026-12-01). |
| `npm run test:financial` | back | — | 13 suites / 234 tests, ~115 s. Incluye stress de 1.000. |
| `npm run test:accounting` / `test:tax` / `test:financial:reconciliation` | back | — | 14/198 · 26/211 · 8/104. |
| `npm run test:financial:stress` (`RT05_STRESS=2000 npm run …` para acortar) | back | ~1,2 GB de heap libre | 10.000 ventas ≈ 230 s. Solo SQLite temporal. |
| `npm run test:financial:properties` | back | `../exact-cart-totals` hermano, con `npm install` | Compila el motor (`npm run build` dentro del motor). |
| `npm run tax:diagnostics -- --schema <schema> --store <idStore> [--format json\|table]` | back | Conexión del `.env` | Solo lectura (`scripts/tax-diagnostics.ts:2-4`). Exit 0 = sin WARN, 2 = WARN, 1 = error. |
| `npm run repair:unique-indexes -- --schema <schema>` | back | Conexión del `.env` | **ESCRIBE**: deduplica, crea índices y valida la FK (`scripts/repair-unique-indexes.ts:2-5`). No correr contra producción sin backup y autorización. Exit 1 si hay duplicados o huérfanos. |
| `npm run migration:tenants:run` | back | Conexión del `.env` | **ESCRIBE** en todos los tenants (`tenant-cli.ts:6-12`); exit 1 si falla alguno. No correr contra la base dev del usuario ni contra producción sin autorización. |
| `npm run migration:run:public` / `npm run migrate` / `migration:down` | back | idem | **ESCRIBE.** `migration:down` revierte. Prohibido sin autorización. |
| `npm run lint` (`eslint . --ext .ts`), `npm run lint:promises` | back | — | Estado real **no medido** en este traspaso. |
| `npm run dev` (`concurrently "next dev -p 3000" "wait-on … && electron ."`) | `front-admin-storev2` | Back levantado; hook y comp enlazados (`npm run link:pkgch`) | Un `npm install` reemplaza los `npm link`; hay que volver a enlazar. |
| `npm run next:dev` / `next:build` / `build` (Next + tsup + electron-builder) | admin | — | `build` empaqueta Electron. |
| `npm run test:next` (`jest --config jest.config.ts`) | admin | Alias del motor 16 vía pkg-hook (`jest.config.ts:17`, `next.config.mjs:139`, `tsconfig.json:28`) | Baseline: 547 tests. |
| `npm run type-check` (`tsc --noEmit`) | admin | — | 1.149 errores preexistentes (RT-06-05); no bloquea el build de Next. |
| `npm run lint` / `npm run check` | admin | — | Estado no medido en este traspaso. |
| `npm run e2e` / `e2e:flows` (Playwright) | admin | App y back levantados | No se ejecutaron en la auditoría. |
| `npm test` (`jest`) / `npm run build` (`tsup` + tipos) | `pkg-hook` | — | Baseline: 344 tests. **Hay que hacer build** para que el admin vea los cambios. Las suites `.tsx` no corren (N7). |
| `npm run lint` | pkg-hook | — | No medido. |
| `npm test` / `test:properties` / `test:properties:redteam` / `typecheck` | `exact-cart-totals` | — | 31 pass + 2 todo. **No publicar** (`npm publish` de 16.0.0) sin autorización (TAX-PUB). |
| `npx jest` | `pkg-components` | — | 620 tests (baseline). El **pre-push de eslint bloquea el push** (7.308 errores preexistentes). |
| `sqlite3 -readonly ~/app_data/database.sqlite` | — | — | Solo lectura. Tenants de desarrollo `tenant_f672483e-...` y `tenant_64dadcc9-...`. |

**No correr:**
- `migration:*`, `repair:unique-indexes` ni `migrate` contra la base dev del usuario ni contra producción sin autorización;
- `npm install` en el hook o el admin sin volver a enlazar (`link:pkgch`);
- `npm publish` del motor;
- `git add -A` en el back: el `.env` está en riesgo y el índice puede contener cambios ajenos.
