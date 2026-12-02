## Parte III — Mapa de módulos

> Fuente: árbol local de `front-back-server` (rama `feat/tax-engine`, trabajo sin commitear a 2026-12-01), `pkg-hook/src`, `front-admin-storev2/src` y `ms-whatsapp-notifications/src`. Todas las rutas `archivo:línea` se contrastaron contra el código en esta sesión. Rutas relativas a `front-back-server/src/modules/` salvo que se indique otra cosa.
>
> Estados: **Implementado** (el código existe y está cableado), **Verificado** (además tiene suites que pasaron en la última corrida del 2026-12-01: 202 suites / 1.684 tests, **solo SQLite**), **Parcial**, **Pendiente**, **Bloqueado**. Ninguna verificación corrió en PostgreSQL.

### 10. Inventario completo de dominios

#### 10.0 Convenciones comunes

- Estructura hexagonal por módulo: `domain/` (entidades, puertos, servicios puros), `application/` (casos de uso), `infrastructure/` (Sequelize, SQL crudo, realtime), `interfaces/graphql/` (`.gql` + resolvers), `main/factories/` (composición).
- Multi-tenant por schema: `tenant_<idStore>` (PostgreSQL) o prefijo de nombre `"tenant_<id>.<tabla>"` en un único archivo SQLite (`cash_management/infrastructure/db/sequelize/migrations/cash-schema.ts:2`). Tablas `public.*`: catálogos y perfil legal.
- Autorización: tabla deny-by-default en `src/shared/infrastructure/authorization/operation-policies.ts` (tipos de política en `:19-26`; `QUERY_POLICIES` y `MUTATION_POLICIES` a continuación). Un resolver no registrado en `src/shared/infrastructure/graphql/resolvers.ts` devuelve `null` (lección del orquestador).
- Suscripciones reales: se declaran en `src/ws-schema.ts` (no en los `.gql`, salvo `stock`/`user`): `newStoreOrder`, `StockUpdatedById`, `StockUpdatedAll`, `reportJobUpdated` (`ws-schema.ts:151-263`) y las importadas `cashManagementChanged`, `accessChanged`, `tableActivity`, `pendingSalesActivity`, `inventoryAvailability` (`ws-schema.ts:1-6`). El `Subscription` de `shared/infrastructure/graphql/resolvers.ts:196-199` solo tiene el demo `numberIncremented`.
- Consumo en frontend: el admin no llama GraphQL directamente salvo excepciones (`container/merchant/queries.js`); usa hooks de `pkg-hook/src/hooks/*`.

#### 10.1 Catálogo: `products`

- **Propósito / ruta:** catálogo de productos vendibles, códigos de barras/SKU, impuesto por producto, historial fiscal. `products/`.
- **Entidades:** `domain/entities/products.entity`, `available_product.entity`.
- **Casos de uso (11):** `create-products`, `edit-products`, `update-status-product`, `find-products-by-id`, `find-products-by-ProBarCode`, `get-all-products-all`, `get-all-products-by-category`, `get-available-products`, `create-/update-available-product`, `get-products-sale-by-pcodeRef`.
- **Repositorios/servicios:** `products.repository`, `sequelize.controller.repository`; `barcode.service`, `sku.service`, `stock-status.service`, `products-services.factory`.
- **Resolvers:** `products.resolver`, `products-available.resolver`.
- **Queries (14):** `features, areas, getAreas, getAllAvailableProduct, typeFeatures, productTaxChanges, unclassifiedProducts, getProductFoods, productFoods, productFoodsOne, productFoodsAll, productFoodsLogis, getMinPrice, findProductByBarcode`.
- **Mutations (14):** `createFeature, createArea, registerAvailableProduct, updateAvailableProduct, editAvailableProduct, setImageProducts, createFeatureType, updateProductFoods, updateMultipleProducts, editProductFoods, deleteProductFoods, registerTagToProduct, updateProductCategory, updateStatusProduct`.
- **Tablas:** `product_models` (`infrastructure/db/sequelize/models/sequelize-product.model.ts:18`), `product_models_sold` (`sequelize-product-sold.model.ts:15`, hereda `columnsProduct`), `product_tax_changes` (migración `20261201100000`).
- **Eventos:** ninguno propio; los cambios de stock salen por `stock`.
- **Consumidores:** pkg-hook `useProductsFood`, `useCreateProduct`, `useUpdateStatusProduct`, `useUpdateProductCategory`, `useGetMinPrice`, `useCatWithProduct*`, `useInventory`, `useSales`, `useTaxes`, `useImagesStore`, `useFilterConfigs`; admin `container/product/{create,list,product,update}`, `container/orders/create`, `container/inventory/Units`, `container/store/StickyBoundaryCategories`.
- **Permisos:** lecturas `PRODUCT_CATALOG` = `products.read` | `orders.create` | `inventory.read`; escrituras `products.update`; `updateProductFoods` `products.create|update`; `deleteProductFoods` `products.delete`.
- **Pruebas (17):** `product-tax-changes.integration`, `list-metrics.integration`, `product-category-tax-authorization`, `product-tax-authorization`, `product-tax-audit`, `product.validator.tax`, `product-barcode-unique.integration`, `barcode.service`, `sku.service`, `stock-status.service`, casos de uso (`create/edit/get-all/find-by-barcode`), `products.resolver.get-one-tags`, migraciones `20261130130000`, `20261201100000`.
- **Estado:** Verificado (SQLite).
- **Riesgos:** `product_models` mezcla columnas legacy en español (`ProDescuento`, `ProUniDisponibles`, `ProVoltaje`, …); `stock` vive en la misma fila (`sequelize-product.model.ts:205`).
- **Extensión:** `taxCode`/`itemType`/`priceIncludesTax` por producto; `product_tax_changes` como bitácora.

#### 10.2 Catálogo: `category_products`

- **Propósito:** categorías del catálogo con impuesto y actividad económica heredables (`taxCode`, `eaId`).
- **Casos de uso (8):** `create-product-category`, `update-product-category`, `change-category-state`, `get-all-products-category`, `get-one-products-category`, `get-by-name-products-category`, `get-paginated-category-products`, `get-all-category-with-products-category`.
- **Resolver:** `category_products.resolver`.
- **Queries (8):** `getcatProducts, catProducts, catProductsOne, catProductsAll, catProductsPaginated, getCatProductsWithProduct, getCatProductsWithProductClient, catProductsLogis`.
- **Mutations (9):** `updatedProducts, editOneCategoryProduct, setImageCategoryProduct, removeImageCategoryProduct, archiveCategoryProduct, restoreCategoryProduct, updatedCatWithProducts, deleteCatOfProducts, deleteCatFinalOfProducts`.
- **Tabla:** `category_products` (`category_products/infrastructure/db/sequelize/models/sequelize-model.ts:14`).
- **Consumidores:** pkg-hook `useCategoriesProduct`, `useCreateCategoryProduct`, `useEditCategory`, `usePaginatedCategories`, `useCategoryInStore`, `useCatWithProduct`; admin `container/categories`, `container/product/list`, `container/store`.
- **Permisos:** lecturas `CATEGORY_CATALOG` = `categories.read` | `products.read` | `orders.create`; edición `categories.update`; archivo/borrado `categories.delete`.
- **Pruebas (4):** `change-category-state`, `update-product-category`, `get-paginated-category-products`, `category_products-services.factory`.
- **Estado:** Verificado. **Riesgo:** columnas `createdAt`/`updatedAt` con tipo literal `'TIMESTAMP'` y default `new Date()` evaluado al cargar el módulo (todas las filas creadas sin valor explícito recibirían la fecha de arranque del proceso). Hallazgo H-02-09.

#### 10.3 Complementos: `product_extra`, `product_optional_extra`, `product_sub_optional_extra`

| Módulo | Tablas | Casos de uso | GraphQL | Pruebas |
|---|---|---|---|---|
| `product_extra` | `products_extras` (`…/sequelize-product-extra.model.ts:14`), `products_extras_sold` (`…-extra-sold.model.ts:15`) | `bulk-insert`, `delete`, `get-all`, `product-extra`, `update`; repos `extra-stock.repository` (stock propio de extras), `product-optional-extra.repository` | Sin `.gql` propio: sus operaciones viven en el `.gql` de `product_optional_extra` (`ExtProductFoods*`, `updateExtProductFoods`, `updateMultipleExtProduct`, `deleteExtraProduct`, `setImageExtraProduct`…) | 3: `update-product-extra.usecase`, `extra-stock.service`, `extra-stock-release.service` |
| `product_optional_extra` | `products_optional_extras`, `products_optional_extras_sold` | `bulk-insert-product-optional-and-sub-optional-extra`, `delete`, `get-all-by-product-id`, `product-optional-extra` | Queries (8) `ExtProductFoodsOne/All/InStock/Logis/OptionalAll/OptionalOne/SubOptionalAll/SubOptionalOne`; Mutations (13) `updateExtProductFoods, updateMultipleExtProduct, setImageExtraProduct, removeImageExtraProduct, editExtProductFoods, deleteExtraProduct, editExtraProductFoods, DeleteExtProductFoodsOptional, updateExtProductOptional, updateExtProductSubOptional, DeleteExtFoodSubsOptional, editExtFoodSubsOptional, editExtProductFoodOptional` | 0 |
| `product_sub_optional_extra` | `products_sub_optional_extras`, `products_sub_optional_extras_sold` | `delete`, `get-all-by-extra-code-optional`, `product-sub-optional-extra`, `update` | — | 1: `duplicate-options` |

- **Consumidores:** pkg-hook `useUpdateMultipleExtProduct`, `useDessert`, `useDessertWithPrice`, `useEditOneExtProductFoodOptional`, `useDeleteSubProductOptional`, `useEditSubProductOptional`, `useUpdateExtProductFoodsSubOptional`, `useGetExtProductFoodsSubOptionalAll`, `useCart`, `useAsideCart`, `useSales`, `useIncomingOrders`; admin `container/product/extras`, `container/orders/{create,helpers,view}`. Lista blanca de entrada POS: `pkg-hook/src/hooks/useSales/helpers/extra-input.utils.ts` (RT-08-01).
- **Permisos:** lecturas `PRODUCT_CATALOG`; escrituras `products.update`.
- **Estado:** Implementado; `product_optional_extra` sin pruebas propias → **Parcial** en cobertura.
- **Riesgos:** `products_extras` no tiene `taxCode` → R5.05/RT-03-03 **Bloqueado** (bolsa como extra). Carrera de restock de extras en `product-extra.resolver.ts:204` (pendiente del orquestador). Las tablas `*_sold` de opcionales no tienen PK propia declarada en el modelo (solo `originalExtraId`/`optionalSubExtraId` con default UUID).

#### 10.4 Inventario: `stock` (kardex, reservas, outbox)

- **Propósito:** stock por producto/extra, kardex (`stock_history`), reservas comprometidas por mesas y pedidos, outbox transaccional y conciliación.
- **Dominio:** `domain/inventory-reservation.ts`, `domain/commitment-locator.ts`, `domain/stock-movement.ts` (clasifica `DECREMENT`/`RESERVE` como venta, `RESTOCK`+`SALE_REFUND` como devolución: `:49-51`).
- **Casos de uso (6):** `stock`, `adjust-inventory`, `locate-commitments`, `release-anomalous-commitments`, `get-weekly-stock-movement`, `stock-location`.
- **Infraestructura:** `service/index.ts` (decremento con `findByIdForUpdate` y disponible = stock − reservado, `:114-134`), `infrastructure/reservations/{inventory-ledger,reservation-sql,availability.loader}.ts`, `infrastructure/outbox/inventory-outbox.relay.ts`, `infrastructure/repositories/stock-reconciliation-sql.ts`.
- **Resolvers:** `stock.resolver`, `inventory-availability.resolver`; suscripción `interfaces/graphql/subscriptions/inventory-availability.subscription.ts:46`.
- **Queries (13):** `inventoryCommitments, inventoryCommitmentLocator, productStockMovements, stockReconciliation, getTopProductsMovements, totalSales, getTotalSalesSold, getTotalProductsSold, getTotalProductsInStock, getManagedUnitsInStock, getStockMovementsByDay, getStockMovementWeeklyComparison`.
- **Mutations (4):** `adjustInventoryStock, releaseAnomalousCommitments, updateManageStock, restockProduct`.
- **Subscriptions:** `StockUpdatedById`, `StockUpdatedAll` (`ws-schema.ts:174-221`), `inventoryAvailability`.
- **Tablas:** `stock_history` (`sequelize-stock-history.model.ts:9`), `stock_movements` (`sequelize-stock.model.ts:14`, legacy), `stock_locations` (`sequelize-stock-location.model.ts:9`), `inventory_reservations` y `outbox_events` (migración `ddl/20261130020000`).
- **Consumidores:** pkg-hook `useStock`, `useStockMovements`, `useInventory`, `useInventoryAvailability`, `useInventoryCommitmentLocator`, `useProductInventory`; admin `container/inventory/Units`, `container/product/{list,update}`, `container/Layout/scopedCache.ts`.
- **Permisos:** `inventory.read` (+`dashboard.read` en métricas); `stockReconciliation` `inventory.read`; `adjustInventoryStock`/`releaseAnomalousCommitments`/`updateManageStock` `inventory.update`; `restockProduct` `inventory.create`; `inventoryAvailability` `orders.create|inventory.read|tables.read`.
- **Pruebas (12):** `manage-stock.integration`, `inventory-reservations.integration`, `rt05-stock-integrity.integration`, `stock-reconciliation.integration`, `commitment-locator(.integration)`, `inventory-reservation`, `stock-movement`, `get-weekly-stock-movement.usecase`, `inventory-outbox.relay`, `inventory-availability.resolver`, `stock.resolver.timezone`.
- **Estado:** Verificado (SQLite). Saldo de apertura (`dml/20261201210000`) Implementado.
- **Riesgos / hallazgos:** H-02-01 (seed de `stock_locations` incompatible con PostgreSQL), H-02-02 (kardex de venta sin referencia a la venta). `stock_movements` (ENUM IN/OUT/ADJUSTMENT) es legacy y paralelo a `stock_history`.
- **Extensión:** `stock_history.type` + `meta` JSON (TEXT); costo promedio/recetas diferidos (R7.04/R7.05).

#### 10.5 Ventas: `shopping`

- **Propósito:** líneas de carrito de la venta (`shopping_carts`, `shopping/infrastructure/db/sequelize/models/sequelize-shopping-cart.model.ts:18`), enlazadas por `shoppingCartRefCode`/`pCodeRef`.
- **Casos de uso (4):** `create_shopping`, `find-shopping-by-code-ref-`, `get-all-shopping-by-code-ref-`, `sum-price-shopping`.
- **GraphQL:** Query `getAllShoppingCart`; Mutation `registerShoppingCart` (`orders.create`).
- **Consumidores:** ninguno en pkg-hook/admin con esas operaciones; las líneas se crean dentro de `registerSalesStore` (`deps.cart.createLine`, `status_order/application/register-sale/register-sale.usecase.ts:255`).
- **Pruebas:** 0. **Estado:** Implementado (cobertura indirecta vía `status_order`). **Riesgo:** archivo `models/test2.ts` residual en el directorio de modelos.

#### 10.6 Ventas: `status_order` (cabecera de venta y tablero)

- **Propósito:** registro atómico de la venta POS (`registerSalesStore`), tablero de pedidos, snapshot fiscal.
- **Caso de uso central:** `application/register-sale/register-sale.usecase.ts` (597 líneas). Orden en la transacción: idempotencia por referencia (`deps.orders.findByReference`, `:107,149`), bloqueo de catálogo (`lockProducts :181`, `lockExtras :185`), preparación del cobro (`:187`), consumo de mesa (`:194`) y de venta pendiente (`:207`), cotización de domicilio (`:210-217`), perfil fiscal (`deps.taxes.loadProfile :224`), `resolveLineTax` (`:236,240`), decremento de stock (`:251-252`), líneas (`:255,269,283`), impuestos por línea (`:322`), cabecera (`deps.orders.create :361`), `sale_tax_lines` (`deps.taxes.recordSaleTaxLines :371`), cierre de mesa (`:376`), cobro + contabilidad (`payment.record :391`), domicilio (`:459`).
- **Composición:** `main/factories/register-sale.factory.ts` — transacción `:84`, `SALE_DISCOUNT_FORBIDDEN` si no se puede leer el descuento máximo `:88`, guard `TENANT_SCHEMA_OUTDATED` `:184`.
- **Otros:** `application/sale-pricing.ts`, `sale-pricing-policy.ts`, `sale-payment-registration.ts`, `order-total.ts` (sin uso, N26), `infrastructure/max-discount-percent.reader.ts:8-13` (lee `StoreSettings.maxDiscountPercent` de `app_configurations`), `infrastructure/queries/sale-tax-summary.ts`, `interfaces/graphql/mappers/sale-financials.mapper.ts`.
- **Repositorios:** `status_order.repository`, `order-board(.history).repository` y sus Sequelize, `sequelize-sale-pricing.repository`.
- **Queries (4):** `getOneSalesStore, getAllSalesStore, getOrderBoardColumns, getOrderBoardHistory`. **Mutations (4):** `moveOrderBoardStatus, registerSalesStore, deleteOneItem, createOrder`. **Subscription:** `newStoreOrder` (`ws-schema.ts:151`).
- **Tablas:** `orders_statuses` (`models/sequelize-status_orders.model.ts:5`), `sale_tax_lines` (`models/sequelize-sale-tax-line.model.ts:8`); escribe también `product_models_sold`, `shopping_carts`, `*_sold`.
- **Consumidores:** pkg-hook `useSales`, `useOrders`, `useManageNewOrder`, `useMoveOrderOnBoard`, `useOrderBoardHistory`, `newStoreOrderSubscription`, `useDeliveryCheckout`, `useFinancialIndicators`, `useChartData`, `useClients`, `useSaleCancellations`; admin `container/orders/{create,tax,utils,view}`.
- **Permisos:** `registerSalesStore`/`createOrder` `orders.create`; `moveOrderBoardStatus`/`deleteOneItem` `orders.update`; lecturas `orders.read`. Descuentos sobre `maxDiscountPercent` exigen `orders.approve` (D-12; seed `roles/…/dml/20261201166100`).
- **Pruebas (23):** `rt03-tax-matrix`, `brief-cases`, `rt05-model-stress`, `concurrent-sales`, `rt06-client-tamper`, `sale-taxes`, `rt05-fault-injection`, `rt04-checkout-routes` (integración); `order-total`, `sale-pricing.tax`, `sale-payment-registration`, `optional-selection`, `register-sale.mixed-activity`, `register-sale.usecase`, `move_order_board_status`, `get-order-board-history`, `order-board-policy`, `sale-tax-summary`, `sale-financials.mapper`; migraciones `20261201170000`, `20261130140000`, `20261201091000`, `20261130160000`.
- **Estado:** Verificado (SQLite). **Riesgos:** cabecera con columnas `DECIMAL(1000,2)` (`discountAmount`, `netTotal`, `totalProductsPrice`, `sequelize-status_orders.model.ts:106-112`) y `discount`/`discountValue` `INTEGER`; `idStore` nullable (`:97`); `id` legacy (`:88`).

#### 10.7 Pagos: `payments`

- **Propósito:** cobros de la venta en `sale_payments` (tabla de caja, DDL crudo), pagos mixtos, evidencia, clase financiera del medio.
- **Archivos:** `application/use-cases/register-sale-payment.ts` (`preparePayment :17`, `recordPayment :27` → `recordSaleCollection :31`, `recordSplitPayments :39`, movimiento `SALE_CASH` `:58`, `listPaymentEvidence :61`), `domain/services/{sale-cash-rounding,payment-verification}.ts`, `domain/entities/sale-payment.entity.ts`.
- **GraphQL:** Queries `getFinancialPaymentMethods`, `getSalePaymentEvidence`; Mutation `setPaymentFinancialKind` (`payments/interfaces/graphql/payments.gql:12-13`).
- **Tablas:** `sale_payments` (propiedad efectiva de `cash_management`), columna `payment_methods.financialKind` agregada por DDL crudo (`cash-schema.ts:33`), no declarada en el modelo `payment_methods`.
- **Consumidores:** pkg-hook `useCashManagement`, `useSales`; admin `container/finance/cash`, `container/orders/{create,view}`.
- **Permisos:** `getSalePaymentEvidence` `orders.read|finance.read`; `getFinancialPaymentMethods` `finance.read|settings.read`; `setPaymentFinancialKind` `finance.update`.
- **Pruebas (2):** `register-sale-payment.split`, `sale-cash-rounding`.
- **Estado:** Implementado; pagos mixtos **Parcial** (deshabilitados por `SPLIT_PAYMENTS`, orquestador lote 4).

#### 10.8 Mesas: `tables`

- **Propósito:** plano del salón, cuentas abiertas por mesa (sesiones), ítems, grupos de mesas, reservas de inventario, impresión de comandas.
- **Servicio:** `application/table-sessions.service.ts`; dominio `table-session.ts`, `floor-layout.ts`, `table-ticket.ts`; catálogo `infrastructure/catalog/sequelize-session-catalog.ts`; realtime `infrastructure/realtime/table-activity.ts` + `subscriptions/table-activity.subscription.ts:39`.
- **Queries (5):** `tableFloor, tableSession, tableSessionHistory, tableSessionAssignees, storeTables`. **Mutations (18):** `openTableSession, addTableSessionItems, voidTableSessionItem, updateTableSession, requestTableBill, reopenTableSession, transferTableSession, assignTableSession, cancelTableSession, joinTables, unlinkTable, moveTableSessionItems, repriceTableSession, printTableBill, printTableOrder, updateStoreTable, storeTablesCreate, saveFloorLayout`. **Subscription:** `tableActivity`.
- **Tablas:** `store_tables` (`tables/infrastructure/db/sequelize/models/sequelize-table.model.ts`), `table_sessions`, `table_session_items`, `table_session_events` (`ddl/20261130011000-create-table-sessions.ts:18-20`), `table_session_tables` (`ddl/20261130200000-table-session-groups.ts:14`).
- **Consumidores:** pkg-hook `useTableSessions`, `useSales`; admin `container/tables`, `container/orders/create`, `container/Layout/scopedCache.ts`.
- **Permisos:** lecturas `tables.read`; `openTableSession` `tables.create`; edición/grupos `tables.update`; `voidTableSessionItem`/`repriceTableSession` `tables.approve`; `cancelTableSession` `tables.cancel|tables.approve`; plano `settings.update`.
- **Pruebas (16):** `table-sale(.edge).integration`, `table-groups.integration`, `table-sessions.integration`, `table-links-missing.integration`, `manage-tables.usecase`, `table-sessions.service`, `table-ticket(.printer)`, `table-sessions(.product).resolver`, `session-products`, `table-activity`, `table-assignees`, migraciones `20261130120100`, `20261201090000`.
- **Estado:** Verificado. **Riesgo:** `table_session_items` guarda montos en `BIGINT` minor y `table_sessions.settledTotal` como `STRING(40)`; `store_tables` no tiene `idStore` (aislado solo por schema).

#### 10.9 Ventas pendientes: `pending_sales`

- **Propósito:** lista de espera del POS con lock optimista (`version`) y CAS.
- **Archivos:** `application/pending-sales.service.ts`, `domain/pending-sale.ts`, realtime `infrastructure/realtime/pending-sales-activity.ts`, suscripción `subscriptions/pending-sales-activity.subscription.ts:31`.
- **GraphQL:** Query `pendingSales`; Mutations `savePendingSale, claimPendingSale, setPendingSaleStatus, setPendingSaleReference, deletePendingSale`; Subscription `pendingSalesActivity`.
- **Tabla:** `pending_sales` (`ddl/20261130100000-create-pending-sales.ts`, UNIQUE `ticket` `:56`).
- **Consumidores:** pkg-hook `useSales`; admin `container/Layout/scopedCache.ts`.
- **Permisos:** todo `orders.create`.
- **Pruebas (4):** `pending-sales.integration`, `pending-sales.complete`, `pending-sales-activity`, `pending-sales.discount`.
- **Estado:** Verificado. **Riesgo:** `total` como `STRING(40)` y `snapshot` TEXT.

#### 10.10 Anulaciones: `sales_cancellations`

- **Casos de uso:** `manage-sale-cancellation`, `recover-sale-cancellation`; repos `cancellation(-operation).repository` + Sequelize.
- **GraphQL:** Queries `getSaleCancellation, getSaleCancellationLedger`; Mutations `recoverStuckSaleCancellation, cancelUnpaidSaleOrder, requestCancellationManualReview, requestFullSaleCancellation, confirmExternalSaleCancellation, withdrawPendingSaleCancellation`.
- **Tablas:** `sale_cancellation_operations`, `sale_cancellation_events` (`ddl/20261118070000-create-sale-cancellation-operations.ts:7-8`; UNIQUE `(idStore,idempotencyKey)`, `refundKey`, `refundId` `:40-42`).
- **Consumidores:** pkg-hook `useSaleCancellations`; admin `container/finance/cancellations` (vía `useCashManagement`).
- **Permisos:** lecturas `refunds.read|orders.read`; `cancelUnpaidSaleOrder` `orders.cancel`; solicitar `refunds.create|orders.cancel`; confirmar/recuperar `refunds.approve`; retirar `refunds.cancel`.
- **Pruebas (2):** `cancellation-recovery.integration`, `sale-cancellations.resolver.timezone`. **Estado:** Verificado. `fiscalDocumentReference`/`fiscalStatus` sin productor DIAN → **Pendiente** (fase 8).

#### 10.11 Devoluciones: `sales_refunds`

- **Caso de uso:** `application/use-cases/manage-sale-refunds.usecase.ts`; read models `get-sale-net-financials`, `get-refund-accounting`; dominio `refund-math`, `refund-settlement-ledger`, `refund-kardex-reconciliation`, `reconcile-refund-financials`, `verified-refund-amount`.
- **Repositorio:** `infrastructure/repositories/sequelize-sale-refunds.repository.ts` (reingreso a kardex `RESTOCK` con `meta.reason='SALE_REFUND', refundId, refundItemId, saleId` `:244-248`; actualiza `orders_statuses` `:29`).
- **GraphQL:** Queries `getSaleRefundPreview, quoteSaleRefundCash, getSaleRefunds, getSaleRefundKardexAudit, getSaleRefundAccounting, getRefundSettlementLedger`; Mutations `requestSaleRefund, confirmExternalSaleRefund, cancelSaleRefund`.
- **Tablas:** `sale_refunds`, `sale_refund_items` (`models/sequelize-sale-refunds.model.ts:6-7`).
- **Consumidores:** pkg-hook `useSaleRefunds`; admin `container/finance/refunds`.
- **Permisos:** lecturas `refunds.read` (+`finance.read` en contabilidad); `requestSaleRefund` `refunds.create`; `confirmExternalSaleRefund` `refunds.approve`; `cancelSaleRefund` `refunds.cancel`.
- **Pruebas (6):** `refund-rules.integration`, `refund-settlement-ledger.rounding`, `rounded-cash-refund`, `sale-refunds.resolver.timezone`, `manage-sale-refunds.tax`, migración `20261130150000`.
- **Estado:** Verificado. Devolución de domicilio (R6.04) **Pendiente**; propina no se reembolsa (D-3).

#### 10.12 Caja: `cash_management`

- **Propósito:** cajas, sesiones, cobros, movimientos, arqueos, política de medios por sesión. Tablas por DDL crudo.
- **Archivos:** `infrastructure/db/sequelize/migrations/cash-schema.ts` (DDL completo `:6-26`, FKs PG `:29`, `accountingConcept` `:31-32`, `financialKind` `:33`), `cash-schema-health.ts` (creación/reparación `:80,97`), `application/use-cases/cash-operations.ts` (`lockSession :26`, `postMovement :30`), `domain/services/{cash-money,close-integrity,record-cash-change,cash-state,cash-db-diagnostics}.ts`, realtime `infrastructure/realtime/cash-*`, suscripción `subscriptions/cash.subscription.ts:66`.
- **Queries (11):** `getSessionPaymentPolicy, getPreviousCashFloat, cashManagementContext, getCashRegisters, getCurrentCashSession, getCashSessions, getCashSession, getCashMovements, getCashSessionReconciliation, cashSchemaStatus, getCashUnlinkedSales`.
- **Mutations (10):** `saveCashRegister, openCashSession, recordCashMovement, reverseCashMovement, beginCashClose, submitCashCount, approveCashClose, finalizeCashClose, recordDeliveryCashPayout, recountCashClose`. **Subscription:** `cashManagementChanged`.
- **Tablas:** `cash_registers`, `cash_sessions`, `sale_payments`, `cash_movements`, `cash_counts`, `cash_count_details` (`cash-schema.ts:6`), `cash_session_payment_policy` (modelo Sequelize).
- **Consumidores:** pkg-hook `useCashManagement`, `useFinancialIndicators`; admin `container/finance/{cash,cancellations}`, `container/finance_old/cash`, `container/orders/create`.
- **Permisos:** lecturas `finance.read` (algunas también `orders.create`); abrir/movimiento/registro `finance.create`; revertir/cerrar/contar `finance.update`; aprobar/finalizar/recontar `finance.approve`.
- **Pruebas (7):** `sale-refund-cancel.integration`, `cash-session.integration`, `tenant-sandbox.guard`, `cash-rounding-policy`, `authorize-subscriber`, migraciones `20261201160000`, `20261201150000`.
- **Estado:** Verificado. **Riesgos:** roles de caja (R9.01) **Pendiente**; `TIP_PAYOUT` sin productor ni CHECK (R6.03) **Pendiente**; `cash_movements.type` no incluye `TIP_PAYOUT` en el CHECK (`cash-schema.ts:17`).

#### 10.13 Contabilidad: `accounting`

- **Archivos:** `infrastructure/accounting-schema.ts` (DDL `:16-70`, índices `:71-73`, triggers de inmutabilidad SQLite `:82` / PG `:93-98`, seed `:120-160`, `ensureAccountingSchema :170`), `application/ledger.ts` (`postEntry` idempotente por `(sourceType, sourceId)` `:127-139`, reversos `:158-186`), `application/record-operations.ts` (`recordSaleCollection :25`, `recordRefundPayment :33`, `loadSaleTaxFacts :50`, `loadRefundTaxFacts :77`, `recordCashMovement :102`, `recordCashOpening :119`, `recordCashClosing :135`), `application/accounting-mappings.ts`, `application/accounting-queries.ts`, `domain/{chart,journal,posting-rules}.ts`.
- **SourceType:** `SALE_PAYMENT` (`posting-rules.ts:174`), `REFUND_PAYMENT` (`:221`), `CASH_MOVEMENT` (`:302`), `CASH_OPENING` (`:351`), `CASH_CLOSING_VARIANCE` (`:394`), `ADJUSTMENT` (`:426`), `REVERSAL` (`ledger.ts:164`); catálogo en `domain/journal.ts:8-14`.
- **Conceptos:** `domain/chart.ts:16` (`COLLECTION_*`, `CASH_SAFE`, `CASH_IN_TRANSIT`, `SALES_REVENUE`, `SALES_RETURNS`, `DELIVERY_REVENUE`, `TIPS_PAYABLE`, `THIRD_PARTY_PAYABLE`, `UNCLASSIFIED_CHARGES`, `TAX_PAYABLE_VAT`, `TAX_PAYABLE_INC`, `ACCOUNTS_PAYABLE`, `SUPPLIER_ADVANCES`, gastos…); `DEFAULT_MAPPINGS` `:85`.
- **GraphQL:** Queries `accountingAccounts, journalEntries, journalEntry, trialBalance, generalLedger`; Mutations `updateAccountingMapping, reclassifyUnclassifiedCharges`.
- **Tablas:** `accounting_accounts`, `accounting_mappings`, `accounting_counters`, `journal_entries`, `journal_entry_lines`, `accounting_mapping_changes`.
- **Consumidores:** pkg-hook `useAccounting`; admin `container/finance/accounting`.
- **Permisos:** lecturas `finance.read`; mutaciones `finance.update`.
- **Pruebas (6):** `rt02-reference.integration`, `accounting.integration`, `accounting-schema`, `posting-rules(.tax)`, `rt02-posting-matrix`.
- **Estado:** Verificado. Cierre/apertura contable (R7.08), terceros (R7.09), cuenta 249510 (D-5) **Pendiente**.

#### 10.14 Impuestos: `taxes`

- **Archivos:** dominio `tax-catalog.ts`, `resolve-line-tax.ts`, `tax-profile.ts`, `activity-from-ciiu.ts`, `sale-tax-snapshot.ts`, `tax-preview.ts`, `tax-report.ts`, `tax-profile-impact.ts`, `delivery-tax.ts`; infraestructura `load-tax-profile.ts`, `load-tax-profile-impact.ts`, `load-category-taxes.ts`, `read-primary-activity.ts`, `tax-report.query.ts`, `tax-diagnostics.ts`.
- **GraphQL:** Queries `taxCategories, taxProfileImpact, storeTaxProfile, taxReport` (`taxes/interfaces/graphql/schema.gql:174`); sin mutaciones (el perfil se edita en `merchant_legal`).
- **Tablas propias:** ninguna; lee `store_legal_profiles`, `store_tax_profile_versions`, `economic_activities`, `category_products`, `product_models`; escribe (vía `status_order`) `sale_tax_lines` y columnas `tax*` de `product_models_sold`/`orders_statuses`.
- **Consumidores:** pkg-hook `useTaxes`, `useSales`, `useTableSessions`, `useProductsFood`; admin `container/finance/taxes`, `container/product/{create,list,tax,update,view}`, `container/configuration/general`, `container/tables`.
- **Permisos:** `taxCategories` `PRODUCT_CATALOG`; `storeTaxProfile` `member`; `taxReport` `finance.read`; `taxProfileImpact` `settings.read`.
- **Pruebas (20):** `rt03-profile-versions.integration`, `load-tax-profile(.integration)`, `tax-report.{frozen-family,by-activity,reconciliation,query}`, `rt03-tax-report`, `activity-columns.migrations`, `tax-unclassified`, `tax-diagnostics`, `tax-catalog`, `tax-profile`, `delivery-tax`, `activity-from-ciiu`, `sale-tax-snapshot`, `tax-profile-impact`, `resolve-line-tax`, `tax-preview`, `taxes.resolver`.
- **Estado:** Verificado. **Bloqueado:** documento fiscal DIAN (R8.01). **Pendiente:** D-5, D-7, D-8, D-9, D-16.

#### 10.15 Perfil legal: `merchant_legal` (incluye actividades económicas)

- **Casos de uso:** `get-economic-activities`, `save-store-legal-profile`, `update-store-legal-profile`; repos `merchant-legal.repository` + Sequelize.
- **GraphQL:** Query `economicActivities` (público); Mutations `updateStoreLegalProfile`, `cancelScheduledTaxProfileVersion` (ambas `owner`).
- **Tablas (public):** `economic_activities`, `store_legal_profiles`, `store_economic_activities`, `store_tax_profile_versions`.
- **Consumidores:** admin `container/merchant/{components,legal,index.tsx}`, `container/merchant/queries.js` (GraphQL directo; no hay hook en pkg-hook).
- **Pruebas (4):** `legal-profile.rules`, `merchant-legal.resolver`, migraciones `20261201130000`, `20261201140000`.
- **Estado:** Verificado. UI de `incResponsible` **Pendiente** (no hay formulario).

#### 10.16 Configuración: `app_configurations`

- **Casos de uso (7):** get/getAll/getResolved/getEvents, upsert/upsertMany, reset.
- **GraphQL:** Queries `getConfiguration, getConfigurations, getResolvedConfiguration, getConfigurationEvents`; Mutations `upsertConfiguration, upsertConfigurations, resetConfiguration`.
- **Tablas:** `app_configurations`, `app_configuration_events`.
- **Esquema validado:** `domain/configuration-schema.ts` (`maxDiscountPercent: num(0,100)` `:46`).
- **Permisos:** política `member` en la tabla, reforzada en el resolver: scope `STORE` exige `settings.update` + dueño (`interfaces/graphql/resolvers/app-configuration.resolver.ts:100-116`); scope `APP` siempre rechaza (`:86-92`).
- **Consumidores:** pkg-hook `useAppConfigurations`; admin `container/configuration/hooks`, `container/Layout/index.tsx`, `container/orders/create`.
- **Pruebas (3):** `store-timezone.reader`, `configuration-schema.tax`, `sequelize-app-configuration.repository`. **Estado:** Verificado.

#### 10.17 Comercio: `store`

- **Casos de uso (12):** `create-store` (migra el tenant con `MigrationType.All`, `application/use-cases/create-store.usecase.ts:176`), `delete-store`, `update-store-info`, `upsert-goal`, banners, logo, horarios, tiempo de entrega.
- **GraphQL:** Queries `getStore, getAllStore`; Mutations `registerBanner, deleteOneBanner, upsertGoal, setScheduleOpenAll, createDeliveryTime, updateStoreInfo, deleteStore, newRegisterStore, registerLogo, deleteALogoStore`.
- **Tablas:** `public.stores` (`store/infrastructure/db/sequelize/models/sequelize-model.ts`), `public.pending_schema_drops` (`public/ddl/20261201120000`).
- **Permisos:** `deleteStore` owner; `newRegisterStore` account; resto `settings.update`/`schedules.update`.
- **Pruebas (5):** `delete-store-completely.order`, `update-store-info.usecase`, `delete-store.usecase`, `store.resolver.register-atomic`, migración `20261201120000`. **Estado:** Verificado.

#### 10.18 Personas y permisos: `employees`, `roles`, `auth`, `user`

- **employees:** servicios `employees.service`, `invitation-acceptance.service`, `store-ownership.service`, casos `employee-access.use-cases`. Queries (11) `employeeAccessPreview, employeeAccessStatus, myAccess, myStores, myAccessStatus, myPendingInvitations, employeeActivity, permissionCatalog, employees, employeeInvitations, employeeInvitationPreview`; Mutations (15) `generateEmployeeAccess, revokeEmployeeAccess, startEmployeeAccessChallenge, redeemEmployeeAccess, requestPasswordSetupLink, inviteEmployee, resendEmployeeInvitation, revokeEmployeeInvitation, updateEmployeeRole, suspendEmployees, reactivateEmployees, removeEmployees, acceptEmployeeInvitation, acceptMyInvitation, transferStoreOwnership`. Tablas: `employees`, `employee_invitations`, `employee_access_codes`, `store_memberships` (public), `pending_invitations` (public). Pruebas (2): `employee-access.integration`, `rbac-employees.integration`. Estado: Verificado.
- **roles:** `roles.usecase`; Queries `getRole, getRoles`; Mutations `createRoleMutation, updateRoleMutation, updateRolesPriority, removeRoles`; tabla `roles` (`permissions` JSON, `models/sequelize-roles.model.ts:95`). Catálogo de permisos: `src/shared/infrastructure/authorization/permission-catalog.ts`. Pruebas: 0 propias (cubierto por `rbac-employees.integration`). Estado: Implementado.
- **auth / user:** login, refresh, sesiones temporales, vínculos de cuenta, rate-limit (tablas `public` de `auth`, migraciones `20261129160000…200000`). 9 y 1 suites. Estado: Verificado. Fuera del foco de este documento.
- **Consumidores:** pkg-hook `useEmployees`, `useEmployee`, `useEmployeeAccess`, `useAccess`, `useRoles`; admin `container/management`, `container/store/transferOwnership`, `context/AccessContext.tsx`, `container/Layout/AccessSync.tsx`, `container/Login/PasswordLogin.tsx`.

#### 10.19 Lectura y reportes: `reports`, `dashboard_commercial`, `sales`, `sales_reconciliation`

| Módulo | Operaciones | Tablas | Permisos | Pruebas | Estado |
|---|---|---|---|---|---|
| `reports` | Q `profitAndLoss, getAvailableReports, getRecentReportRequests, getReportJobStatus, downloadReport`; M `requestReportExport, cancelReportJob, retryReportJob`; S `reportJobUpdated` (`ws-schema.ts:263`) | `report_jobs` (lee ventas, pagos, refunds, contabilidad) | `profitAndLoss` `finance.read`; resto `reports.read/export` + `canAccessReport` por `reportId` (lote 2) | 8: `profit-and-loss`, `report-request.timezone`, `report-sales-net.integration`, `report-export`, `report-data.integration`, `sales-by-civil-day`, `report-extras`, `report-permissions` | Verificado |
| `dashboard_commercial` | Q `getDashboardSummary, getDashboardSalesTrend, getDashboardSalesByCategory, getDashboardTopProducts, getDashboardRecentOrders` | solo lectura | `dashboard.read` | 5: `kpi.math`, `filters.validator`, `sequelize.dashboard.repository.{tax,revenue-ex-tax}`, `dashboard-commercial.resolver.timezone` | Verificado |
| `sales` | Q `getTodaySales, getSalesAmountToday, getSalesIndicators, getFinancialActivity` | solo lectura (`sequelize-sales-facts.repository`) | `orders.read|dashboard.read`; `getFinancialActivity` `finance.read|dashboard.read` | 3 | Verificado |
| `sales_reconciliation` | Q `getSalesReconciliation` | solo lectura | `orders.read` | 2: `reconciliation.tax`, `reconciliation.timezone` | Verificado |

Consumidores: pkg-hook `useReportsExport`, `useDownloadReports`, `useDashboardSummary`, `useSalesTrend`, `useTopProducts`, `useFinancialIndicators`, `useGetSalesAmountToday`, `useSalesReconciliation`; admin `container/reports/AnalyticsExport`, `container/finance/accounting`, `container/orders/reconciliation`.

#### 10.20 Domicilio: `delivery`

- Casos de uso: `quote-delivery`, `record-sale-delivery`, `get-sale-delivery`, `manage-delivery-methods`, `update-delivery-status`.
- GraphQL: Q `getDeliveryMethods, quoteSaleDelivery, getSaleDelivery`; M `createDeliveryMethod, updateDeliveryMethod, updateSaleDeliveryStatus`.
- Tablas: `delivery_methods` (`code` UNIQUE), `sale_deliveries` (`saleId` y `saleReference` UNIQUE). Impuesto del domicilio en `orders_statuses.taxDelivery*` (`20261130160000`).
- Permisos: métodos `settings.read/update`; cotizar `orders.create|orders.update`; estado `orders.update`.
- Consumidores: pkg-hook `useDeliveryCheckout`, `useDeliveryManagement`.
- Pruebas: 0 propias (cubierto por `rt04-checkout-routes`, `delivery-tax`). Estado: Implementado. D-6, D-17, R6.04 **Pendiente**.

#### 10.21 Impresión y WhatsApp: `pos_print_core`, `pos_print_manager`, `whatsapp_sessions`, `ms-whatsapp-notifications`

- **pos_print_core:** `print-sale-ticket.usecase`, `send-sale-receipt-whatsapp.usecase`, `sale-totals.service`, `whatsapp-receipt.service`. Q `previewReceiptTicket`; M `printReceiptSample, printSaleTicket, sendSaleReceiptWhatsapp`. Permisos: `printSaleTicket`/`sendSaleReceiptWhatsapp` `orders.read`; muestra/preview `settings.*`. Pruebas (7). Estado: Verificado. Otra sesión edita `pos_print_core/infrastructure/adapters` (no tocar).
- **pos_print_manager:** en curso por otra sesión; excluido de la verificación (`--testPathIgnorePatterns pos_print_manager`). No documentado aquí.
- **whatsapp_sessions:** `whatsapp-sessions.service`; Q `whatsappSenders, whatsappSession`; M `link/disconnect/reconnectWhatsappSession` (`member`); tabla vía `ddl/20261129150300-whatsapp-sessions.ts`. Variables `WHATSAPP_SERVICE_URL`, `WHATSAPP_SERVICE_TOKEN`, `WHATSAPP_SERVICE_TIMEOUT_MS`. Pruebas: 0. Estado: Implementado.
- **ms-whatsapp-notifications** (repo aparte): HTTP `GET /api/qr`, `GET /api/status`, `POST /api/send`, `POST /api/campaign`, `GET /api/messages/stats` (`src/presentation/http/HttpServer.ts:170-198`); sesiones `POST/GET /api/v1/sessions/:sessionId{/start,/send,/logout}` (`src/presentation/http/sessionRoutes.ts:81-112`). Estado: Implementado; fuera del alcance de la auditoría.
- **Notificaciones push (`push_notifications`):** sin `.gql`; repositorio **en memoria** (`push_notifications/index.ts:23`) → se pierden las suscripciones al reiniciar. Estado: Parcial.
- **Correo legacy:** `src/shared/infrastructure/mail/legacy-email.sender.ts:10` importa dinámicamente `src/api/lib/utils` (JS) — N11 **Pendiente**.

#### 10.22 Módulos de soporte (resumen)

| Módulo | Tablas | Operaciones clave | Pruebas | Estado |
|---|---|---|---|---|
| `payment_method` | `payment_methods` (+`financialKind` por DDL crudo) | Q `getPaymentMethod, getAllPaymentMethods`; M `create/update/deletePaymentMethod` (`settings.update`) | 0 | Implementado |
| `order_workflow` | tabla de `ddl/20261129150000-create-order-workflow.ts` | Q `getOrderWorkflow`; M `saveOrderWorkflow` | 3 | Verificado |
| `status_order_types` | `order_status_types` (`status_order_types/…/sequelize-status_orders_types.model.ts:15`) | CRUD + prioridades (`settings.update`) | 0 | Implementado |
| `catalog_images` | `catalog_images` | `catalogImages`, add/remove/reorder/cover | 1 | Implementado |
| `clients` | `clients` | `getOneClients, getAllClients`, create/edit/delete | 0 | Implementado |
| `schedule_store`, `tags`, `filter_config`, `dashboard`, `devices`, `modules`, `geolocations`, `category_store` | propias | CRUD | 0–1 | Implementado |
| `sessions` | — | (1 archivo, sin GraphQL) | 0 | Implementado |

#### 10.23 Legacy con consumidores: `src/api/lib/{utils,db,models}`

- Tras el retiro de 195 archivos (lote 2) quedan 175 archivos en `src/api` (`find src/api -type f`).
- **Consumidores vivos desde código moderno:**
  - `src/shared/infrastructure/mail/legacy-email.sender.ts:10` → `import('../../../api/lib/utils')` (`sendEmail`, nodemailer + googleapis).
  - `category_store/infrastructure/db/sequelize/migrations/public/dml/20260208030000-insert-category_store.migration.ts:12` referencia `src/api/lib/utils/code_slug_category_stores.js` como fuente única de slugs.
  - `src/shared/infrastructure/db/sequelize/migrations/tenant-cli.ts:8-9` documenta que reemplaza `src/api/lib/utils/migrate-tenants.js`.
- **Internos:** `api/lib/utils/{create-tenant,migrate-models,migrate-data,migrate-tenants}.js` y `utils/migrations_public/*.js` usan `api/lib/models` y `api/lib/db` (`db/index.ts`, `db/migrations/{index.js,migrations.public.js}`, `db/database.sqlite`).
- Prueba de retiro: `src/shared/infrastructure/graphql/__tests__/legacy-api-retired.test.ts`.
- **Estado:** Parcial (retiro incompleto). **Riesgo:** JS sin compilar en build (N11); `api/lib/db/database.sqlite` versionado en el árbol.

#### 10.24 Matriz de relaciones entre dominios

```mermaid
flowchart LR
  subgraph Catalogo
    P[products] --- C[category_products]
    P --- X[product_extra / optional / sub_optional]
  end
  subgraph Fiscal
    ML[merchant_legal] --> T[taxes]
    AC[app_configurations]
  end
  subgraph Venta
    SO[status_order<br/>registerSalesStore]
    SH[shopping]
    PS[pending_sales]
    TB[tables]
    DL[delivery]
  end
  subgraph Dinero
    PY[payments] --> CM[cash_management]
    PY --> ACC[accounting]
    CM --> ACC
  end
  subgraph Postventa
    SC[sales_cancellations] --> SR[sales_refunds]
  end
  ST[stock]
  SO --> SH
  SO --> ST
  SO --> T
  SO --> PY
  SO --> DL
  SO --> PS
  SO --> TB
  SO --> AC
  T --> C
  T --> P
  TB --> ST
  PS --> ST
  SR --> ST
  SR --> PY
  SR --> ACC
  SR --> SO
  RP[reports / dashboard / sales / reconciliation] -.lee.-> SO & PY & SR & ACC & T & ST
```

| Origen → depende de | products | category | extras | stock | shopping | status_order | taxes | merchant_legal | payments | cash | accounting | delivery | tables | pending | app_config | refunds |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| status_order | L/E(sold) | — | L/E(sold) | E | E | — | L | — | E | E | E (vía payments) | E | E | E | L | — |
| taxes | L | L | — | — | — | L | — | L | — | — | — | — | — | — | — | — |
| payments | — | — | — | — | — | L | — | — | — | E | E | — | — | — | — | — |
| cash_management | — | — | — | — | — | L | — | — | E (`sale_payments`) | — | E | L | — | — | — | — |
| sales_refunds | — | — | L/E stock | E (`stock_history`) | L | E (`orders_statuses`) | L | — | E | E | E | — | — | — | — | — |
| sales_cancellations | — | — | — | — | — | L/E | — | — | L | L | E (reversos) | — | — | — | — | E |
| tables | L | — | L | E (reservas) | — | L | L (preview) | — | — | — | — | — | — | — | — | — |
| pending_sales | — | — | — | E (reservas) | — | L | — | — | — | — | — | — | — | — | — | — |
| reports / dashboard / sales / reconciliation | L | L | L | L | L | L | L | — | L | L | L | L | — | — | L | L |

L = lee, E = escribe.

#### 10.25 Propietario de cada dato importante

| Dato | Tabla(s) | Módulo propietario | Escritores secundarios |
|---|---|---|---|
| Producto y precio | `product_models` | products | stock (`stock`, `manageStock`) |
| Impuesto por categoría | `category_products.taxCode/eaId` | category_products | — |
| Cabecera de venta | `orders_statuses` | status_order | sales_refunds (`:29`), sales_cancellations, order board |
| Línea vendida y snapshot fiscal | `product_models_sold`, `*_sold` | status_order (vía products/extras) | — |
| Desglose fiscal | `sale_tax_lines` | status_order (`deps.taxes.recordSaleTaxLines`) | — |
| Cobro | `sale_payments` | cash_management (DDL) / payments (escritura) | sales_refunds (`REFUND`) |
| Movimiento de caja | `cash_movements` | cash_management | payments (`SALE_CASH`), delivery payout |
| Asiento | `journal_entries`, `journal_entry_lines` | accounting | ninguno: inmutables por trigger |
| Mapeo contable | `accounting_mappings`, `accounting_mapping_changes` | accounting | — |
| Kardex | `stock_history` | stock | sales_refunds (`RESTOCK`), product_extra |
| Reserva | `inventory_reservations`, `outbox_events` | stock | tables, pending_sales |
| Devolución | `sale_refunds`, `sale_refund_items` | sales_refunds | sales_cancellations |
| Perfil fiscal | `store_legal_profiles`, `store_tax_profile_versions` | merchant_legal | — |
| Descuento máximo, zona horaria | `app_configurations` (`StoreSettings`) | app_configurations | — |
| Permisos | `roles.permissions`, `store_memberships` | roles / employees | migraciones DML de `roles` |

---

## Parte X — Base de datos y migraciones

### 32. Modelo de datos

#### 32.0 Notas generales

- **Dos mecanismos de DDL:** Sequelize (`qi.createTable/addColumn` en migraciones; modelos `define`) y **SQL crudo** para caja (`cash_management/infrastructure/db/sequelize/migrations/cash-schema.ts`) y contabilidad (`accounting/infrastructure/accounting-schema.ts`). Las tablas crudas no tienen modelo Sequelize: se leen y escriben con `TransactionPort` (`tx.table('…')`).
- **Contabilidad se autocrea:** `ensureAccountingSchema` se llama en cada asiento (`accounting/application/ledger.ts:132,158`) además de la migración `ddl/20261129120000-create-accounting.ts:24`. Caja: `cash-schema-health.ts:80` crea las tablas faltantes y `:97` las FK externas en PG.
- **FKs:** casi todas las relaciones Sequelize son **lógicas** (sin `references`). FKs físicas solo en: DDL de caja (`cash-schema.ts:8-10,29`), DDL contable (`accounting-schema.ts:37,50,55,57,68-69`) y `sale_tax_lines_sale_fk` (solo PG, `20261201171000`). En SQLite las FK no se aplican salvo `PRAGMA foreign_keys` (comentario en `20261201171000-sale-tax-lines-fk-restrict.ts:22-23`).
- Montos: cabecera de venta en `DECIMAL` (pesos), caja/contabilidad/devoluciones en `BIGINT` *Minor* (centavos), mesas en `BIGINT` minor, ventas pendientes en `STRING`. Migración a *Minor* (D-01) **Pendiente**.

#### 32.1 Comercio y perfil legal (schema `public`)

```mermaid
erDiagram
  stores ||--o| store_legal_profiles : "idStore (lógica)"
  stores ||--o{ store_economic_activities : "idStore"
  economic_activities ||--o{ store_economic_activities : "eaId"
  stores ||--o{ store_tax_profile_versions : "idStore"
  stores ||--o{ store_memberships : "idStore"
  stores ||--o{ pending_schema_drops : "idStore"
  stores { varchar36 idStore PK; varchar36 id UK; varchar36 catStore; string storeName; string emailStore UK; string storePhone; boolean scheduleOpenAll }
  store_legal_profiles { varchar36 slpId PK; varchar36 idStore UK; varchar20 personType; varchar10 documentType; varchar20 documentNumber; varchar30 taxRegime; boolean isFranchise; boolean incResponsible; varchar150 tradeName }
  economic_activities { varchar36 eaId PK; varchar4 eaCode UK; varchar255 eaName; varchar1 eaSection; int eaState }
  store_economic_activities { varchar36 seaId PK; varchar36 idStore; varchar36 eaId; boolean isPrimary }
  store_tax_profile_versions { varchar36 stpvId PK; varchar36 idStore; date effectiveFrom; varchar100 actorId; varchar255 reason; json snapshot; json previousSnapshot; date supersededAt; varchar36 supersededBy }
  pending_schema_drops { varchar36 id PK; varchar100 tenantName UK; varchar36 idStore; text lastError; int attempts }
```

| Tabla | Modelo | Columnas (tipo, nulabilidad, default) | Claves / índices | Al eliminar | Migración |
|---|---|---|---|---|---|
| `stores` | `store/infrastructure/db/sequelize/models/sequelize-model.ts` | `idStore STRING(36) NN def UUIDV4`, `id STRING(36) UQ`, `catStore STRING(36)`, `scheduleOpenAll BOOLEAN def false`, `storeName/emailStore(UQ)/storePhone STRING NN` | PK `idStore` | `deleteStore` elimina el schema; si falla queda en `pending_schema_drops` (`store/infrastructure/repositories/sequelize-store.controller.repository.ts:221,247`) | legacy |
| `store_legal_profiles` | `merchant_legal/…/sequelize-store-legal-profile.model.ts` | `slpId` PK; `idStore STRING(36) NN UQ`; `personType(20)`, `documentType(10)`, `documentNumber(20)`, `businessName(150)`, `taxRegime(30)`, `termsVersion(20)`, `accepted*At DATE` NN; `verificationDigit(1)`, `legalRepresentative*`, `tradeName(150)`, `incResponsible BOOLEAN` nullable; `isFranchise BOOLEAN NN def false` | UNIQUE `idStore` | lógica | `20261129190100`; `isFranchise`/`tradeName` `20261201130000`; `incResponsible` `20261201141000` (sin commitear) |
| `store_economic_activities` | mismo archivo | `seaId` PK, `idStore`, `eaId` NN, `isPrimary BOOLEAN NN def false`, `createdAt` | — | lógica | `20261129190100` |
| `economic_activities` | `sequelize-economic-activity.model.ts` | `eaId` PK, `eaCode STRING(4) NN UQ`, `eaName(255)`, `eaSection(1)`, `eaSectionName(150)` NN, `eaState INTEGER NN def ACTIVE` | UNIQUE `eaCode` | — | `20261129190000` + seed `20261129190200` |
| `store_tax_profile_versions` | `sequelize-store-tax-profile-version.model.ts` | ver diagrama; `snapshot JSON NN`, `createdAt NN def NOW` | índice `stpv_store_effective_from (idStore, effectiveFrom)` | forward-only | `20261201130000`, `20261201140000` |
| `pending_schema_drops` | sin modelo (SQL en repositorio) | `tenantName(100)` NN, `idStore(36)` NN, `lastError TEXT`, `attempts INT NN def 1` | UNIQUE `pending_schema_drops_tenant_unique (tenantName)` | — | `20261201120000` |

#### 32.2 Productos y categorías (schema del tenant)

```mermaid
erDiagram
  category_products ||--o{ product_models : "carProId (lógica)"
  economic_activities ||--o{ category_products : "eaId (lógica)"
  economic_activities ||--o{ product_models_sold : "eaId snapshot"
  product_models ||--o{ products_extras : "pId"
  product_models ||--o{ products_sub_optional_extras : "pId"
  products_optional_extras ||--o{ products_sub_optional_extras : "exCodeOptionExtra"
  product_models ||--o{ product_tax_changes : "pId"
  product_models { uuid pId PK; varchar36 carProId; varchar36 idStore; string pName; varchar100 pCode; varchar20 taxCode; boolean priceIncludesTax; varchar10 itemType; int stock; boolean manageStock; int pState }
  category_products { varchar36 carProId PK; varchar36 idStore; string pName; varchar20 taxCode; varchar36 eaId; int pState }
  products_extras { varchar36 exPid PK; varchar36 pId; varchar36 idStore; string extraName; decimal10_2 extraPrice; boolean manageStock; int stock; int previousStock }
  products_optional_extras { varchar36 opExPid PK; varchar36 idStore; string OptionalProName; string code; int numbersOptionalOnly; int numbersOptionalMin }
  products_sub_optional_extras { varchar36 opSubExPid PK; varchar36 pId; string exCodeOptionExtra; string exCode; string OptionalSubProName }
  product_tax_changes { varchar36 id PK; varchar36 pId; varchar32 field; varchar32 previousValue; varchar32 nextValue; varchar100 actorId; varchar16 source }
```

| Tabla | Modelo | Columnas relevantes | Claves / índices | Migración / estado |
|---|---|---|---|---|
| `product_models` | `products/infrastructure/db/sequelize/models/sequelize-product.model.ts:18` | `pId UUID PK def UUIDV4` (`:151`); `pName STRING NN`; `pCode STRING(100) NN`; `pState INTEGER NN`; `sTateLogistic INTEGER NN def 0`; `poPriority SMALLINT NN def 1`; `valueDelivery DECIMAL(1000,2) def 0`; `taxCode STRING(20)`, `priceIncludesTax BOOLEAN`, `itemType STRING(10)` nullable; `stock INTEGER def 0 (min 0)`, `manageStock BOOLEAN NN def true` (`:205`); legacy `ProDescuento, ProUniDisponibles, ProDescription, ProProtegido, ProAssurance, ProStar, ProImage, ProWidth, ProHeight, ProLength, ProWeight, ProQuantity, ProOutstanding, ProDelivery, ProVoltaje, free, sizeId, colorId, cId, dId, ctId, fId, caId, tgId` | PK `pId`; índice único de código de barras (`models/product-barcode-index.ts`, prueba `product-barcode-unique.integration`) | tax `20261130130000`; `itemType` `20261201130000` |
| `category_products` | `category_products/…/sequelize-model.ts:14` | `carProId STRING(36) PK`, `idStore NN`, `pName`, `ProDescription`, `ProImage`, `pState INTEGER`, `taxCode STRING(20)`, `eaId STRING(36)`; `createdAt/updatedAt 'TIMESTAMP' def new Date()` | PK | imagen `20261130130000-add-image…`; tax `20261201130000` |
| `products_extras` | `product_extra/…/sequelize-product-extra.model.ts:14` | ver diagrama; `exState INTEGER NN def ACTIVE`, `required INTEGER def 0` | PK `exPid` | imagen `20261130150000-add-image-to-product-extras` |
| `products_optional_extras` | `product_optional_extra/…/sequelize-product-optional-extra.model.ts:15` | `numbersOptionalMin INTEGER NN def 0`, `state INTEGER NN def ACTIVE`, `required INTEGER def 0` | PK `opExPid` | `20261130090000` + backfill `20261130091000` |
| `products_sub_optional_extras` | `…/sequelize-product-sub-optional-extra.model.ts:15` | `pId`, `idStore`, `OptionalSubProName`, `exCodeOptionExtra`, `exCode` NN; `state INTEGER NN def 1` | PK `opSubExPid` | legacy |
| `product_tax_changes` | sin modelo | ver diagrama; `createdAt DATE NN` | índice `ptc_<sha12>_by_product (pId, createdAt)` | `20261201100000` (forward-only) |

**Legacy/obsoletos:** columnas `Pro*` en español, `sizeId/colorId/cId/dId/ctId/fId` (geografía/talla heredadas), `products_extras.previousStock`, `stock_movements` completo (paralelo a `stock_history`).

#### 32.3 Inventario

```mermaid
erDiagram
  product_models ||--o{ stock_history : "pId (lógica; también exPid)"
  product_models ||--o{ inventory_reservations : "unitId (unitType=PRODUCT)"
  products_extras ||--o{ inventory_reservations : "unitId (unitType=EXTRA)"
  table_sessions ||--o{ inventory_reservations : "sessionId"
  stock_history { uuid id PK; varchar36 pId; int delta; varchar32 type; text meta; date createdAt }
  inventory_reservations { varchar36 reservationId PK; varchar36 idStore; varchar10 unitType; varchar36 unitId; varchar30 sourceType; varchar36 sourceId; varchar36 sessionId; varchar36 tableId; int quantity; int consumedQty; int releasedQty; varchar10 status; int version }
  outbox_events { varchar36 eventId PK; varchar36 idStore; varchar60 type; text payload; date publishedAt; int attempts }
  stock_movements { uuid id PK; uuid productId; enum movementType; int quantity; int previousStock; int newStock; string reference }
  stock_locations { uuid id PK; varchar32 idStore; varchar32 name; varchar32 type; int priority }
```

| Tabla | Modelo / origen | Índices y restricciones | Notas |
|---|---|---|---|
| `stock_history` | `stock/infrastructure/db/sequelize/models/sequelize-stock-history.model.ts:9,20-55` | sin índices declarados en el modelo | `type`: `RESERVE, RELEASE, DECREMENT, RESTOCK, ADJUST` (`stock/infrastructure/repositories/sequelize.controller.repository.ts:170`) + `opening-balance` como `meta` de `RESTOCK` (`stock-reconciliation-sql.ts:54-59`). Solo anexado (sin borrado en código). |
| `inventory_reservations` | `ddl/20261130020000-inventory-reservations-and-outbox.ts:37-56` | UNIQUE `inv_<sha12>_source (sourceType, sourceId, unitType, unitId)`; `_unit (unitType, unitId, status)`; `_session (sessionId, status)` | comprometido = Σ(quantity − consumedQty − releasedQty) de filas ACTIVE (`:8`) |
| `outbox_events` | misma migración `:58-66` | `_pending (publishedAt, createdAt)` | publicado tras commit por `inventory-outbox.relay.ts` |
| `stock_movements` | `sequelize-stock.model.ts:14,70-120` | — | **Legacy** |
| `stock_locations` | `sequelize-stock-location.model.ts:9,20-58` | — | **Hallazgo H-02-01** |

#### 32.4 Ventas y productos vendidos

```mermaid
erDiagram
  orders_statuses ||--o{ shopping_carts : "shoppingCartRefCode"
  orders_statuses ||--o{ product_models_sold : "pCodeRef"
  orders_statuses ||--o{ products_extras_sold : "pCodeRef"
  orders_statuses ||--o{ products_optional_extras_sold : "pCodeRef"
  orders_statuses ||--o{ products_sub_optional_extras_sold : "pCodeRef"
  orders_statuses ||--o| sale_deliveries : "saleId UK"
  orders_statuses ||--o| table_sessions : "saleId UK"
  pending_sales }o--o| orders_statuses : "saleReference"
  orders_statuses { varchar36 stPId PK; varchar100 pCodeRef UK; varchar100 shoppingCartRefCode; varchar36 idStore; varchar36 idStatus; varchar36 pSState; decimal totalProductsPrice; decimal netTotal; decimal discountAmount; varchar36 discountAppliedBy; decimal14_2 tip; decimal14_2 valueDelivery; int taxEngineVersion; decimal14_2 taxIncludedTotal; decimal14_2 taxAddedTotal; decimal14_2 taxDeliveryTotal; varchar20 taxDeliveryCode; varchar36 payId; varchar36 tableSessionId }
  product_models_sold { uuid pId; varchar100 pCodeRef; varchar36 optionalProductId; varchar20 taxCode; decimal7_4 taxRate; boolean taxIncluded; decimal14_2 taxBase; decimal14_2 taxAmount; varchar10 taxKind; decimal14_2 taxAmountPerUnit; varchar36 eaId; varchar10 itemType; varchar10 taxFamily; varchar4 taxDianCode; varchar12 taxSource }
  shopping_carts { uuid shoppingCartId PK; varchar100 shoppingCartRefCode; decimal10_2 priceProduct; int cantProducts; boolean free; int sState }
  sale_deliveries { varchar36 id PK; varchar36 saleId UK; varchar100 saleReference UK; varchar36 methodId; varchar16 collector; varchar20 deliveryStatus }
  pending_sales { varchar64 id PK; varchar40 ticket UK; varchar20 status; varchar40 total; text snapshot; int version; varchar100 saleReference }
  table_sessions { varchar36 sessionId PK; varchar36 tableId; varchar20 status; varchar36 saleId UK; varchar40 settledTotal; int version }
```

- `orders_statuses` (`status_order/infrastructure/db/sequelize/models/sequelize-status_orders.model.ts:87-125`): `stPId STRING(36) PK def UUIDV4`; `idStatus`, `pSState`, `shoppingCartRefCode`, `pCodeRef (UQ)`, `totalProductsPrice DECIMAL(1000,2)` NN; `valueDelivery DECIMAL(14,2) def 0`; `tip`, `change DECIMAL(14,2) def 0`; `discount`, `discountValue INTEGER`; `discountType STRING(16)`; `discountAmount`, `netTotal DECIMAL(1000,2)`; `tableNameSnapshot/tableSectionSnapshot STRING(100)`; `pickUp`, `channel INTEGER def 0`; `pPDate DATE`. UNIQUE `pCodeRef` (modelo `:111` + `uq_orders_statuses_pcoderef`, `20261201170000`).
- `product_models_sold` (`products/…/sequelize-product-sold.model.ts:15-54`): hereda todas las columnas de `product_models` (incluido `pId` PK del modelo base) + `optionalProductId STRING(36) NN def UUIDV4`, `pCodeRef STRING(100) NN (unique:false)`, columnas `tax*`. Sin backfill: ventas antiguas con `tax*` en null.
- `*_sold` de extras: `products_extras_sold` (`originalExPid`, `pCodeRef`, `quantity INTEGER NN def 1`), `products_optional_extras_sold` (`originalExtraId`, `pCodeRef`), `products_sub_optional_extras_sold` (`optionalSubExtraId`, `pCodeRef`).
- `table_session_items` (`20261130011000:80-103`): `unitPriceMinor`, `lineTotalMinor BIGINT NN`, `extras/optionals TEXT NN def '[]'`, `taxKey STRING(64)` (`20261201090000`); índice `(sessionId, status)`. `table_session_events`: UNIQUE `requestKey`, índice `(sessionId, occurredAt)` (`:119-120`). `table_session_tables` (`20261130200000:14`).

#### 32.5 Impuestos

```mermaid
erDiagram
  orders_statuses ||--o{ sale_tax_lines : "saleId -> stPId (FK RESTRICT solo PG)"
  store_tax_profile_versions ||..o{ orders_statuses : "vigente al vender (snapshot en filas)"
  economic_activities ||--o{ sale_tax_lines : "eaId"
  sale_tax_lines { varchar36 id PK; varchar36 idStore; varchar36 saleId FK; varchar100 pCodeRef; varchar20 taxCode; varchar10 taxKind; decimal7_4 rate; decimal14_2 base; decimal14_2 tax; int lineCount; varchar36 eaId; varchar10 family; varchar4 dianCode; date createdAt }
```

- Modelo: `status_order/infrastructure/db/sequelize/models/sequelize-sale-tax-line.model.ts:48-61`; índices `:69-70` → `stl_<sha12>_sale_rate_uq` UNIQUE `(saleId, taxCode, taxKind, rate)` y `stl_<sha12>_store_date_idx (idStore, createdAt)` (nombres en `ddl/20261130140000-sale-tax-snapshot.ts:47-50`).
- FK `sale_tax_lines_sale_fk` → `orders_statuses(stPId) ON DELETE RESTRICT ON UPDATE RESTRICT`, creada `NOT VALID` y validada si no hay huérfanos (`ddl/20261201171000-sale-tax-lines-fk-restrict.ts:80-93`). En SQLite **no existe** (solo se reporta).
- Propietario: `status_order`; lectores: `taxes/infrastructure/tax-report.query.ts`, `accounting/application/record-operations.ts:50` (`loadSaleTaxFacts`).

#### 32.6 Pagos y caja (DDL crudo `cash-schema.ts`)

```mermaid
erDiagram
  cash_registers ||--o{ cash_sessions : "registerId,idStore RESTRICT"
  cash_sessions ||--o| cash_sessions : "previousSessionId UK"
  cash_sessions ||--o{ sale_payments : "sessionId,idStore RESTRICT"
  cash_sessions ||--o{ cash_movements : "sessionId,idStore RESTRICT"
  cash_sessions ||--o{ cash_counts : "sessionId,idStore RESTRICT"
  cash_counts ||--o{ cash_count_details : "countId,idStore RESTRICT"
  orders_statuses ||--o{ sale_payments : "saleId RESTRICT"
  payment_methods ||--o{ sale_payments : "payId RESTRICT"
  sale_payments ||--o| cash_movements : "paymentId UK"
  sale_payments ||--o{ sale_payments : "originalPaymentId"
  sale_deliveries ||--o{ cash_movements : "saleDeliveryId RESTRICT"
  cash_sessions ||--o| cash_session_payment_policy : "sessionId"
  sale_payments { varchar36 id PK; varchar36 saleId FK; varchar36 sessionId FK; varchar36 payId FK; varchar24 paymentKind; varchar12 direction; varchar12 status; bigint amountAppliedMinor; bigint settlementAmountMinor; bigint roundingDeltaMinor; varchar200 externalReference; varchar100 idempotencyKey UK; varchar36 originalPaymentId }
  cash_movements { varchar36 id PK; varchar36 sessionId FK; int sequence; varchar24 type; varchar3 direction; bigint amountMinor; varchar36 paymentId UK; varchar36 originalMovementId UK; varchar40 accountingConcept; varchar100 idempotencyKey UK }
  cash_sessions { varchar36 id PK; varchar36 registerId FK; varchar24 status; char10 businessDate; bigint openingMinor; bigint expectedBalanceMinor; int version; varchar100 openingKey UK; varchar100 closeKey UK }
  cash_registers { varchar36 id PK; varchar48 code; char3 currency; bigint defaultFloatMinor; boolean blindCountRequired; int revision }
  cash_counts { varchar36 id PK; varchar36 sessionId FK; varchar16 phase; int attemptNumber; bigint countedMinor; varchar12 status }
  cash_count_details { varchar36 countId PK; bigint denominationMinor PK; int quantity }
```

Restricciones clave (`cash-schema.ts`): moneda `CHECK = 'COP'`; `status` de sesión `OPEN|CLOSING|PENDING_APPROVAL|CLOSED` y UNIQUE parcial `cash_one_operational_session (registerId) WHERE status<>'CLOSED'` (`:15`); `sale_payments.paymentKind IN (CASH,CARD,BANK_TRANSFER,DIGITAL_WALLET,OTHER)`, `direction IN (COLLECTION,REFUND)`, `status IN (CONFIRMED,PENDING,FAILED,CANCELLED)`, `CHECK settlementAmountMinor = amountAppliedMinor + roundingDeltaMinor` (`:16`); UNIQUE parcial `sale_payments_one_collection_per_method (saleId, payId) WHERE direction='COLLECTION' AND status='CONFIRMED'` (`:23`); índices `sale_payments_sale (saleId,status)`, `sale_payments_session (sessionId,confirmedAt)`, `cash_movement_delivery`, `cash_count_session`, `cash_sessions_history` (`:20-26`); `cash_movements.type IN (SALE_CASH, REFUND_CASH, MANUAL_IN, MANUAL_OUT, EXPENSE, SUPPLIER_PAYMENT, DELIVERY_PAYOUT, CASH_DROP, REVERSAL, CLOSING_TRANSFER)`, UNIQUE `(sessionId, sequence)` (`:17`); `accountingConcept IN (OPERATING_EXPENSES, SUPPLIER_ADVANCES)` (`:31`); denominaciones válidas fijas (`:19`). Fechas `TIMESTAMPTZ` en PG y `TEXT` en SQLite (`:7`). FKs a `orders_statuses`, `payment_methods`, `sale_deliveries` y `cash_counts` se agregan con `ALTER TABLE` en PG (`:29`) e inline en SQLite (`:9-10`). Todas `ON DELETE RESTRICT`.

#### 32.7 Contabilidad (DDL crudo `accounting-schema.ts`)

```mermaid
erDiagram
  accounting_accounts ||--o{ accounting_mappings : "accountId RESTRICT"
  accounting_accounts ||--o{ journal_entry_lines : "accountId RESTRICT"
  journal_entries ||--o{ journal_entry_lines : "entryId RESTRICT"
  journal_entries ||--o| journal_entries : "reversalOf UK RESTRICT"
  accounting_accounts ||--o{ accounting_mapping_changes : "previous/nextAccountId RESTRICT"
  accounting_accounts { varchar36 id PK; varchar36 idStore; varchar20 code; varchar16 type; varchar6 normalSide; varchar40 systemKey; boolean active }
  accounting_mappings { varchar36 idStore PK; varchar40 concept PK; varchar36 accountId FK }
  accounting_counters { varchar36 idStore PK; int nextNumber }
  journal_entries { varchar36 id PK; int number; varchar40 sourceType; varchar120 sourceId; char64 requestHash; char10 accountingDate; varchar16 status; varchar36 reversalOf FK }
  journal_entry_lines { varchar36 id PK; varchar36 entryId FK; int lineNo; varchar36 accountId FK; bigint debitMinor; bigint creditMinor; varchar36 sessionId; varchar36 paymentId; varchar36 movementId; varchar36 saleId }
  accounting_mapping_changes { varchar36 id PK; varchar40 concept; varchar36 previousAccountId FK; varchar36 nextAccountId FK; varchar100 actorId; varchar500 reason }
```

- UNIQUE: `accounting_accounts (idStore,code)`, `(idStore,systemKey)` (`:34`); `journal_entries (idStore,sourceType,sourceId)`, `(idStore,number)`, `(reversalOf)` (`:52`); `journal_entry_lines (entryId,lineNo)` (`:63`). CHECK: tipo de cuenta, lado normal, `status IN ('POSTED')`, `currency='COP'`, línea con débito xor crédito (`:62`), montos `BIGINT` entre 0 y `MAX` (`:19-20`).
- Índices: `journal_entries_date (idStore, accountingDate, number)`, `journal_lines_account (accountId, entryId)`, `journal_lines_session (sessionId)` (`:71-73`).
- **Inmutabilidad:** triggers `BEFORE UPDATE OR DELETE` sobre `journal_entries` y `journal_entry_lines` (PG `:93-98`; SQLite `:82`). Corrección solo por `REVERSAL` o `ADJUSTMENT`.
- Seed por tenant (`:120-160`): plan de cuentas por defecto con subcódigo libre si hay colisión (`freeCode`), mapeos por concepto y contador.

#### 32.8 Cancelaciones y devoluciones

```mermaid
erDiagram
  orders_statuses ||--o{ sale_refunds : "saleId (lógica)"
  sale_payments ||--o{ sale_refunds : "originalPaymentId"
  sale_payments ||--o| sale_refunds : "paymentId UK (cobro REFUND)"
  sale_refunds ||--o{ sale_refund_items : "refundId"
  shopping_carts ||--o{ sale_refund_items : "shoppingCartId"
  orders_statuses ||--o{ sale_cancellation_operations : "saleId"
  sale_cancellation_operations ||--o{ sale_cancellation_events : "operationId"
  sale_cancellation_operations ||--o| sale_refunds : "refundId UK"
  sale_refunds { varchar36 id PK; varchar36 saleId; varchar36 originalPaymentId; varchar100 saleReference; varchar36 cashSessionId; varchar32 status; varchar24 scope; bigint amountMinor; varchar100 idempotencyKey UK; varchar36 paymentId UK; varchar200 externalReference UK; int taxEngineVersion }
  sale_refund_items { varchar36 id PK; varchar36 refundId; varchar36 shoppingCartId; int quantity; bigint amountMinor; varchar12 disposition; varchar20 taxCode; decimal7_4 taxRate; bigint taxBaseMinor; bigint taxAmountMinor }
  sale_cancellation_operations { varchar36 id PK; varchar36 saleId; varchar24 kind; varchar32 phase; varchar100 idempotencyKey; varchar100 refundKey UK; varchar36 refundId UK; varchar32 fiscalStatus; boolean providerVerified }
  sale_cancellation_events { varchar36 id PK; varchar36 operationId; varchar32 phase; varchar100 actorId; text reason }
```

- `sale_refunds` (`sales_refunds/infrastructure/db/sequelize/models/sequelize-sale-refunds.model.ts:31-55`): UNIQUE `idempotencyKey`, `paymentId`, `externalReference`, `confirmationKey`, `cancelKey`; índice `<prefix>_by_sale (idStore, saleId, requestedAt)` (`ddl/20261117090100-create-sale-refunds.ts:59`).
- `sale_refund_items` (`:69-75`): UNIQUE `<prefix>_one_item_per_line (refundId, shoppingCartId)`, índice `(idStore, shoppingCartId)`; columnas fiscales de `20261130150000`.
- `sale_cancellation_operations` (`ddl/20261118070000…:11-30`): `fiscalStatus STRING(32) NN def 'NOT_EVALUATED'`, `providerVerified BOOLEAN NN def false`; UNIQUE `(idStore, idempotencyKey)`, `refundKey`, `refundId`; índices `(idStore, saleId, requestedAt)` y eventos `(idStore, operationId, occurredAt)` (`:40-44`).

#### 32.9 Configuración

```mermaid
erDiagram
  app_configurations ||--o{ app_configuration_events : "configurationId"
  app_configurations { uuid id PK; enum scope; varchar150 ownerId; varchar150 componentName; varchar180 key; json value; int version }
  app_configuration_events { uuid id PK; uuid configurationId; enum eventType; enum source; json previousValue; json newValue; varchar150 actorId; varchar150 correlationId }
  delivery_methods { varchar36 id PK; varchar48 code UK; varchar40 mode; bigint defaultFeeMinor; boolean allowFeeOverride; boolean active; int revision }
  payment_methods { varchar36 payId PK; varchar50 name; enum type; int paymentPriority; enum state; varchar24 financialKind }
```

- `app_configurations` (`app_configurations/…/sequelize-app-configuration.model.ts`): `scope ENUM(APP,STORE,USER) NN`, `componentName STRING(150) NN def '*'`, `value JSON NN`, `version INTEGER NN def 1`. `StoreSettings.maxDiscountPercent` y zona horaria se guardan aquí.
- `payment_methods.financialKind VARCHAR(24) NN DEFAULT 'UNKNOWN'` con CHECK, agregado por `financialKindDDL` (`cash-schema.ts:33`); **no está en el modelo** `payment_method/…/sequelize-payment_method.model.ts`.

#### 32.10 Empleados y permisos

```mermaid
erDiagram
  stores ||--o{ store_memberships : "idStore"
  employees ||--o| store_memberships : "eId"
  roles ||--o{ employees : "idRole"
  employees ||--o{ employee_invitations : "eId"
  employees ||--o{ employee_access_codes : "eId"
  employees ||--o{ pending_invitations : "eId"
  roles { uuid idRole PK; varchar36 idStore; int priority; string name; json permissions; int state }
  employees { uuid eId PK; varchar36 idStore; varchar36 idUser; uuid idRole; varchar20 status; smallint eState }
  store_memberships { uuid id PK; varchar36 userId; varchar36 idStore; uuid eId; varchar20 status }
  employee_invitations { uuid idInvitation PK; uuid eId; varchar64 tokenHash UK; varchar16 channel; varchar16 status; date expiresAt }
  employee_access_codes { uuid id PK; uuid eId; varchar64 tokenHash UK; varchar20 status; date expiresAt; int challengeAttempts }
  pending_invitations { uuid id PK; varchar255 email; varchar36 idStore; uuid eId; date expiresAt }
```

Modelos: `employees/infrastructure/db/sequelize/models/{sequelize-employee,sequelize-employee-access,sequelize-store-membership,sequelize-pending-invitation}.model.ts`; `roles/…/sequelize-roles.model.ts`. Migraciones `20261129150000…180010`. Permiso `orders.approve` agregado a SUPERADMIN por `dml/20261201166100` (los demás roles no lo reciben).

#### 32.11 Cómo se enlazan los registros financieros de una venta

```mermaid
flowchart TB
  OS["orders_statuses<br/>stPId · pCodeRef UK"]
  PMS["product_models_sold<br/>pCodeRef · tax* · taxSource"]
  SC["shopping_carts<br/>shoppingCartRefCode · shoppingCartId"]
  STL["sale_tax_lines<br/>saleId=stPId · pCodeRef"]
  SP["sale_payments<br/>saleId=stPId · sessionId · payId"]
  CMV["cash_movements<br/>paymentId=sale_payments.id (SALE_CASH)"]
  JE["journal_entries<br/>sourceType=SALE_PAYMENT · sourceId=sale_payments.id"]
  JL["journal_entry_lines<br/>saleId · paymentId · sessionId · movementId"]
  SH["stock_history<br/>pId · type=DECREMENT · meta={requested}"]
  SR["sale_refunds<br/>saleId · originalPaymentId · paymentId"]
  SRI["sale_refund_items<br/>refundId · shoppingCartId · tax*Minor"]
  SHR["stock_history<br/>RESTOCK · meta={SALE_REFUND, refundId, refundItemId, saleId}"]
  JER["journal_entries<br/>REFUND_PAYMENT · sourceId=pago REFUND"]
  OS -->|pCodeRef| PMS
  OS -->|shoppingCartRefCode| SC
  OS -->|stPId| STL
  OS -->|stPId| SP
  SP -->|id| CMV
  SP -->|id| JE --> JL
  OS -. "sin enlace (H-02-02)" .- SH
  OS -->|stPId| SR --> SRI
  SC -->|shoppingCartId| SRI
  SR --> SHR
  SR -->|pago REFUND| JER
```

1. Cabecera `orders_statuses` (`deps.orders.create`, `register-sale.usecase.ts:361`). Clave de idempotencia `pCodeRef` (UNIQUE).
2. Líneas `shopping_carts` + `product_models_sold` (`:255`, `:322` impuestos por línea) y `*_sold` de extras/opcionales (`:269,283`), unidas por `pCodeRef`/`shoppingCartRefCode`.
3. `sale_tax_lines` por (código, tipo, tarifa) con `saleId = stPId` (`:371`).
4. Cobro `sale_payments` (`payments/application/use-cases/register-sale-payment.ts:27` o `:39` mixto) y, si es efectivo, `cash_movements` `SALE_CASH` con `paymentId` (`:58`).
5. Asiento único de la venta `journal_entries` `SALE_PAYMENT` con `sourceId = sale_payments.id` (`accounting/domain/posting-rules.ts:174-178`), impuestos desde `sale_tax_lines` (`record-operations.ts:50`); líneas con dimensiones `saleId/paymentId/sessionId`.
6. Kardex `stock_history` `DECREMENT` por producto (`stock/service/index.ts:134`) — **sin `saleId` ni `pCodeRef`** (H-02-02).
7. Devolución: `sale_refunds` + `sale_refund_items` (por `shoppingCartId`), pago `REFUND` en `sale_payments`, `cash_movements` `REFUND_CASH`, asiento `REFUND_PAYMENT` (`posting-rules.ts:221`) con impuestos de `sale_refund_items` (`record-operations.ts:77`), kardex `RESTOCK` con `saleId/refundId` (`sales_refunds/infrastructure/repositories/sequelize-sale-refunds.repository.ts:244-248`).
8. Anulación: `sale_cancellation_operations` → refund (`refundId` UNIQUE) y reversos `REVERSAL` (`ledger.ts:164`).

Todo (1–6) ocurre en una sola transacción (`register-sale.factory.ts:84`).

#### 32.12 Tablas y campos legacy u obsoletos

| Elemento | Motivo | Estado |
|---|---|---|
| `stock_movements` | Kardex paralelo con ENUM; el vigente es `stock_history` | Legacy |
| `orders_statuses.id`, `locationUser`, `pickUp`, `channel` (int) | Restos del modelo antiguo | Legacy |
| `orders_statuses.discount`/`discountValue` `INTEGER` y `DECIMAL(1000,2)` | Tipos heredados; D-01 *Minor* pendiente | Pendiente |
| `product_models.Pro*`, `sizeId/colorId/cId/dId/ctId/fId` | Catálogo heredado | Legacy |
| `products_extras.previousStock` | Reemplazado por `stock_history` | Obsoleto |
| `shopping/infrastructure/db/sequelize/models/test2.ts` | Archivo residual | Obsoleto |
| `src/api/lib/db/database.sqlite`, `api/lib/models/*` | Stack legacy (babel-node) | Legacy con consumidores |
| `status_order/application/order-total.ts` | Sin uso (N26) | Obsoleto |
| `stock_locations` | Sin consumidores fuera de su caso de uso; seed incompatible con PG | Hallazgo H-02-01 |

---

### 33. Migraciones

#### 33.1 Runner

```mermaid
flowchart TB
  boot["server.ts:127 runPublicMigrations()"] --> pub["getMigrationPaths(PUBLIC)<br/>public/ddl ordenado + public/dml ordenado<br/>meta: public.migrations_meta_public"]
  boot2["server.ts:133 runTenantMigrations()"] --> flag{"RUN_TENANT_MIGRATIONS_ON_BOOT=false?"}
  flag -- sí --> warn["solo warnMissingUniqueIndexes()"]
  flag -- no --> loop["por cada tienda (listStoreIds)"]
  cli["npm run migration:tenants:run<br/>tenant-cli.ts (ignoreBootFlag, exit 1 si falla)"] --> loop
  create["create-store.usecase.ts:176<br/>MigrationType.All"] --> umz
  loop --> umz["createUmzugMigrator(tenant_x)<br/>getMigrationPaths(All) = DDL ordenado ++ DML ordenado<br/>meta: tenant_x.migrations_meta_all"]
  umz -->|ok| ok["outdated.delete(id)"]
  umz -->|error| bad["outdated.add(id)<br/>register-sale → TENANT_SCHEMA_OUTDATED"]
  bad --> retry["scheduleOutdatedRetry: 1,2,4… min (máx 30)"]
  ok & bad --> chk["warnMissingUniqueIndexes → LogDanger UNIQUE_INDEX_MISSING"]
```

- **Descubrimiento:** `umzug.config.ts:50-87`. Patrón `modules/**/infrastructure/db/sequelize/migrations/<segmento>/*.ts`; excluye `*.test.ts`, `*.spec.ts`, `*.d.ts` (`:61`).
- **`sortMigrationPaths`** (`:38-42`): ordena por basename (timestamp) y, a igual nombre, por ruta; evita el orden de `readdir` (hash en ext4). Prueba `src/shared/infrastructure/db/sequelize/migrations/__tests__/umzug-order.test.ts` (sin commitear).
- **DDL antes que DML:** `MigrationType.All` concatena `[...ddl, ...dml]`, cada lista ordenada (`:64-71`); `PUBLIC` concatena `public/ddl` y `public/dml` (`:73-83`). Consecuencia: toda migración `dml/` de un tenant corre después de **todas** las `ddl/`, sin importar el timestamp.
- **Registro:** Umzug con `SequelizeStorage` en el schema del tenant, tabla `migrations_meta_<type>` (`:120-137`); nombre = basename sin `.ts` (`:144`). Renombrar un archivo lo vuelve "pendiente" (caso `20261201172000` → `20261201165000`, aceptable porque es idempotente).
- **`tenant-runner.ts`:** procesa tiendas una a una; una falla no detiene al resto (`:46-58`); conjunto en memoria `outdated` + `isTenantSchemaOutdated` (`:27-30`); reintento con backoff `RETRY_BASE_MS=60 000`, tope 30 min, `unref` (`:63-80`); con el flag en `false` solo verifica índices (`:40-44`).
- **Guard de venta:** `status_order/main/factories/register-sale.factory.ts:184` responde `TENANT_SCHEMA_OUTDATED` (`tenant-runner.ts:30`) mientras el tenant esté marcado. Solo vive en memoria del proceso.
- **`tenant-cli.ts:14-27`:** ignora el flag de arranque; código de salida 1 si falla cualquier tienda.
- **`withLockRetry`** (`lock-retry.ts:38-47`): reintenta solo `isLockTimeout` (`55P03`, `57014`, texto de lock/statement timeout, `:13-16`), 3 intentos con espera 500 ms × intento; si agota, **lanza** (la migración no queda registrada). `PG_LOCK_TIMEOUT = SET LOCAL lock_timeout = '5s'` (`:2`).
- **`isExpectedDdlConflict`** (`lock-retry.ts:25-29`): lock/statement timeout, `23505`, `SQLITE_CONSTRAINT`, `SequelizeUniqueConstraintError` y códigos extra del llamador (p. ej. `23503`). Cualquier otro error se relanza (N29).
- **`ensureUniqueIndex`** (`unique-index.ts:102-157`): no actúa en `public`; valida schema (`SAFE_SCHEMA`, `:15-19`); PG: borra índice INVALID con `DROP INDEX CONCURRENTLY`, crea con `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS` en una conexión fijada con `lock_timeout 5s` y `statement_timeout 60s` (`:46-68`); con duplicados no crea. Modos: `migration` (LogDanger y termina OK), `repair` (lanza con la lista), `check` (solo lectura). `alreadyEnforced` ignora UNIQUE parciales (N36, `:74-80`).
- **`repair:unique-indexes`** (`package.json:136` → `scripts/repair-unique-indexes.ts`, `--schema` obligatorio `:12-15`) → `status_order/infrastructure/db/sequelize/migrations/repair-unique-indexes.ts:21-38`: `pCodeRef`, cobros y validación de `sale_tax_lines_sale_fk`.
- **Alerta `UNIQUE_INDEX_MISSING`** (`unique-index-check.ts:30-43`): tras migrar cada tenant (y aun con el flag apagado) revisa `uq_orders_statuses_pcoderef`, `sale_payments_one_collection_per_method` y la FK (`:14-27`); nunca lanza.
- **Variables de entorno:** `RUN_TENANT_MIGRATIONS_ON_BOOT`.

#### 33.2 Diferencias PostgreSQL / SQLite

| Aspecto | PostgreSQL | SQLite |
|---|---|---|
| Aislamiento de tenant | schema `tenant_<id>` | prefijo `"tenant_<id>.<tabla>"` en un solo archivo |
| Transacción de DDL | sí; 20261130140000/165000/166000 la usan con `lock_timeout` | sin transacción (lock de archivo) |
| `CREATE INDEX CONCURRENTLY` | sí (`ensureUniqueIndex`) | `CREATE UNIQUE INDEX IF NOT EXISTS` |
| FK `sale_tax_lines_sale_fk` | `NOT VALID` + `VALIDATE` | no se crea; se reporta |
| FKs de caja | `ALTER TABLE … ADD CONSTRAINT` (`cash-schema.ts:29`) | inline; aplicación depende de `PRAGMA foreign_keys` |
| Fechas en DDL crudo | `TIMESTAMPTZ` | `TEXT` |
| CHECK de enteros | rango | rango + `typeof()='integer'` |
| Triggers de inmutabilidad | función PL/pgSQL + trigger | `CREATE TRIGGER IF NOT EXISTS` |
| `20261201091000` (DECIMAL de `tip/valueDelivery/change`) | `ALTER COLUMN TYPE` | no-op |
| Tipos/longitudes | estrictos (`UUID`, `VARCHAR(n)`) | laxos (no valida longitud ni UUID) |

#### 33.3 Qué nunca se ejecutó en PostgreSQL

Ninguna migración, prueba de integración, `repair:unique-indexes` ni `tax:diagnostics` corrió en PostgreSQL (no hay PG/Docker local). Existe `.github/workflows/integration-postgres.yml` (`postgres:16`, `TEST_DB: postgres`, `:15-33`) sin ejecutar. En particular quedan sin validar: rutas `CONCURRENTLY`, `NOT VALID/VALIDATE`, `withLockRetry` con locks reales, `ALTER COLUMN TYPE` de `091000`, triggers PL/pgSQL, FKs externas de caja y el seed de `stock_locations` (H-02-01).

#### 33.4 Inventario de migraciones 20261129* – 20261201*

Estado git: **C** = commiteada (hash del último commit que la tocó); **M** = modificada sin commitear; **A** = agregada al índice; **??** = sin rastrear. Tipo T = tenant, P = public.

| # | Migración | Módulo / carpeta | Git | Motivo |
|---|---|---|---|---|
| 1 | `20261129000000-classify-seed-payment-methods` | payment_method T/dml | C 3c60b8b | clasificación de medios seed |
| 2 | `20261129120000-create-accounting` | accounting T/ddl | C dcb35ac | `ensureAccountingSchema` |
| 3 | `20261129130000-add-accounting-submodule` | modules T/dml | C 733779e | menú |
| 4 | `20261129150000-create-order-workflow` | order_workflow T/ddl | C 8bb0903 | flujo de pedidos |
| 5 | `20261129150000-employees-and-invitations` | employees T/ddl | C 8bb0903 | RBAC |
| 6 | `20261129150100-add-management-submodules` | modules T/dml | C 8bb0903 | menú |
| 7 | `20261129150110-superadmin-catalog-and-owner-membership` | roles T/dml | C 8bb0903 | permisos |
| 8 | `20261129150120-repair-integer-dates` | roles T/dml | C 8bb0903 | reparación |
| 9 | `20261129150200-store-memberships` | employees P/ddl | C 8bb0903 | membresías |
| 10 | `20261129150210-fix-store-memberships-schema` | employees P/ddl | C 8bb0903 | corrección |
| 11 | `20261129150220-backfill-store-memberships` | employees T/dml | C 8bb0903 | backfill |
| 12 | `20261129150300-whatsapp-sessions` | whatsapp_sessions T/ddl | C 8bb0903 | sesiones WA |
| 13 | `20261129160000-auth-identity-security` | auth P/ddl | C 38503dd | seguridad |
| 14 | `20261129170000-temporary-sessions-security-events` | auth P/ddl | C 38503dd | sesiones temporales |
| 15 | `20261129170100-employee-access-codes` | employees P/ddl | C 38503dd | acceso QR |
| 16 | `20261129180000-pending-invitations` | employees P/ddl | C 38503dd | invitaciones |
| 17 | `20261129180000-type-roads` | geolocations P/ddl | C 8547852 | catálogo |
| 18 | `20261129180010-backfill-pending-invitations` | employees T/dml | C 38503dd | backfill |
| 19 | `20261129180100-insert-type-roads.migration` | geolocations P/dml | C 8547852 | seed |
| 20 | `20261129190000-account-links` | auth P/ddl | C 38503dd | vínculos |
| 21 | `20261129190000-economic-activities` | merchant_legal P/ddl | C 8547852 | CIIU |
| 22 | `20261129190100-account-links-proof` | auth P/ddl | C 8547852 | — |
| 23 | `20261129190100-store-legal-profiles` | merchant_legal P/ddl | C 8547852 | perfil legal |
| 24 | `20261129190200-account-links-expiry` | auth P/ddl | C 8547852 | — |
| 25 | `20261129190200-insert-economic-activities.migration` | merchant_legal P/dml | C 8547852 | seed CIIU |
| 26 | `20261129200000-rate-limit-hits` | auth P/ddl | C 8547852 | rate limit |
| 27 | `20261130000900-update-business-profile-path` | modules T/dml | C 9c272a2 | menú |
| 28 | `20261130001000-repair-integer-dates-modules` | modules T/dml | C 9c272a2 | reparación |
| 29 | `20261130002000-categories-submodule-icon` | modules T/dml | C 9c272a2 | menú |
| 30 | `20261130010000-orders-statuses-table-snapshot` | status_order T/ddl | C 9c272a2 | snapshot de mesa |
| 31 | `20261130011000-create-table-sessions` | tables T/ddl | C e92faea | sesiones de mesa |
| 32 | `20261130012000-add-tables-floor-submodule` | modules T/dml | C 9c272a2 | menú |
| 33 | `20261130012100-superadmin-tables-permissions` | roles T/dml | C 9c272a2 | permisos |
| 34 | `20261130020000-inventory-reservations-and-outbox` | stock T/ddl | C 9c272a2 | reservas + outbox |
| 35 | `20261130020100-backfill-inventory-reservations` | tables T/dml | C 9c272a2 | backfill |
| 36 | `20261130020200-superadmin-inventory-approve` | roles T/dml | C 9c272a2 | permisos |
| 37 | `20261130030000-store-tables-floor-layout` | tables T/ddl | C 9c272a2 | plano |
| 38 | `20261130090000-add-min-to-product-optional-extra` | product_optional_extra T/ddl | C 075aee0 | mínimo |
| 39 | `20261130091000-backfill-min-product-optional-extra` | product_optional_extra T/**ddl** | C 075aee0 | backfill dentro de `ddl/` |
| 40 | `20261130100000-create-pending-sales` | pending_sales T/ddl | C 075aee0 | ventas pendientes |
| 41 | `20261130120000-roles-read-all-scope` | roles T/dml | C 551ba40 | permisos |
| 42 | `20261130120100-table-sessions-assigned-to` | tables T/ddl | C 551ba40 | asignación |
| 43 | `20261130130000-add-image-to-category-products` | category_products T/ddl | C 551ba40 | imagen |
| 44 | `20261130130000-add-tax-fields-to-products` | products T/ddl | C e92faea | TAX: `taxCode`, `priceIncludesTax` en `product_models` y `_sold` |
| 45 | `20261130140000-sale-tax-snapshot` | status_order T/ddl | **M** (e92faea) | TAX-2.3 snapshot |
| 46 | `20261130150000-add-image-to-product-extras` | product_extra T/ddl | C 551ba40 | imagen |
| 47 | `20261130150000-refund-tax-split` | sales_refunds T/ddl | C e92faea | impuestos de devolución |
| 48 | `20261130160000-sale-delivery-tax` | status_order T/ddl | C e92faea | impuesto de domicilio |
| 49 | `20261130170000-catalog-images` | catalog_images T/ddl | C 551ba40 | imágenes |
| 50 | `20261130180000-catalog-images-sold-index` | catalog_images T/ddl | C 551ba40 | índice |
| 51 | `20261130200000-table-session-groups` | tables T/ddl | C 551ba40 | grupos |
| 52 | `20261201090000-table-session-items-tax-key` | tables T/ddl | C e92faea | `taxKey` |
| 53 | `20261201091000-orders-statuses-money-decimal` | status_order T/ddl | C e92faea | DECIMAL de dinero |
| 54 | `20261201100000-create-product-tax-changes` | products T/ddl | C e92faea | bitácora fiscal |
| 55 | `20261201120000-create-pending-schema-drops` | store P/ddl | C e92faea | schemas huérfanos |
| 56 | `20261201130000-add-ea-id-to-sale-tax-lines` | status_order T/ddl | C e92faea | `eaId` |
| 57 | `20261201130000-add-item-type-and-activity-to-products` | products T/ddl | C e92faea | `itemType`, `eaId` |
| 58 | `20261201130000-add-tax-fields-to-category-products` | category_products T/ddl | C e92faea | herencia fiscal |
| 59 | `20261201130000-store-tax-profile-versions` | merchant_legal P/ddl | C e92faea | vigencia fiscal |
| 60 | `20261201140000-store-tax-profile-versions-superseded` | merchant_legal P/ddl | C e92faea | reemplazo |
| 61 | `20261201141000-store-legal-inc-responsible` | merchant_legal P/ddl | **??** | D-11 |
| 62 | `20261201150000-sale-payment-one-collection-per-method` | cash_management T/ddl | **M** (e92faea) | R6.08 UNIQUE cobros |
| 63 | `20261201160000-cash-movement-accounting-concept` | cash_management T/ddl | C e92faea | R7.02 |
| 64 | `20261201165000-freeze-tax-family` (renombrada desde `172000`) | status_order T/ddl | **A** | R9.06 |
| 65 | `20261201166000-sale-discount-applied-by` | status_order T/ddl | **??** | D-12 |
| 66 | `20261201166000-sale-tax-source` | status_order T/ddl | **??** | D-13 |
| 67 | `20261201166100-superadmin-orders-approve` | roles T/dml | **??** | D-12 |
| 68 | `20261201170000-orders-statuses-pcoderef-unique-enforced` | status_order T/ddl | **M** (e92faea) | R9.04 |
| 69 | `20261201171000-sale-tax-lines-fk-restrict` | status_order T/ddl | **M** (e92faea) | R9.05 |
| 70 | `20261201210000-stock-opening-balance` | stock T/dml | C e92faea | R7.01 |

Archivos de soporte de la auditoría (sin timestamp): `lock-retry.ts` (A), `unique-index.ts` (A), `unique-index-check.ts` (AM), `tenant-runner.ts` (M), `umzug.config.ts` (M sin indexar), `status_order/…/migrations/repair-unique-indexes.ts` (A), `cash-schema-health.ts` (M), pruebas `__tests__/{rt05-migrations.integration,tenant-runner.retry,umzug-order}.test.ts`, `lock-retry.test.ts`.

#### 33.5 Detalle de las migraciones fiscales y financieras (auditoría)

Todas: idempotentes por inspección (`describeTable`/`showIndex`), sin efecto en `public` salvo las `P/`, y **no ejecutadas en PostgreSQL**.

**`20261130130000-add-tax-fields-to-products`** — `products/…/ddl/`. Agrega `taxCode STRING(20)` y `priceIncludesTax BOOLEAN` nullable a `product_models` y `product_models_sold` (`:14-17`). Sin backfill (null = hereda). `down` quita columnas. `describe` con `catch` sin filtro (`:20-23`). Prueba: `20261130130000-add-tax-fields-to-products.test.ts`.

**`20261130140000-sale-tax-snapshot`** (M) — `product_models_sold`: `taxRate DECIMAL(7,4)`, `taxIncluded`, `taxBase/taxAmount/taxAmountPerUnit DECIMAL(14,2)`, `taxKind STRING(10)`; `orders_statuses`: `taxEngineVersion INTEGER`, `taxIncludedTotal`, `taxAddedTotal DECIMAL(14,2)`; crea `sale_tax_lines` con `columnsSaleTaxLine` y dos índices con nombre por hash del schema (`:19-32`, `:47-50`, `:84-91`). PG: todo en una transacción con `SET LOCAL lock_timeout='5s'` dentro de `withLockRetry` (`:56-70`); SQLite sin transacción. Sin backfill. `down`: borra tabla y columnas (`:94-105`). Dependencia: `20261130130000` (`taxCode` heredado). Riesgo: si agota reintentos, lanza → tenant `TENANT_SCHEMA_OUTDATED`. Prueba: `20261130140000-sale-tax-snapshot.test.ts` (M).

**`20261130150000-refund-tax-split`** — `sale_refunds.taxEngineVersion INTEGER`; `sale_refund_items.taxCode STRING(20)`, `taxRate DECIMAL(7,4)`, `taxBaseMinor/taxAmountMinor BIGINT` (`:13-23`). Sin backfill. `describe` filtra "tabla ausente" (`:28-33`). Prueba propia.

**`20261130160000-sale-delivery-tax`** — `orders_statuses.taxDeliveryTotal DECIMAL(14,2)`, `taxDeliveryCode STRING(20)` (`:12-13`). Sin backfill. Prueba propia.

**`20261201090000-table-session-items-tax-key`** — `table_session_items.taxKey STRING(64)`. Prueba propia.

**`20261201091000-orders-statuses-money-decimal`** — solo PG: `ALTER TABLE … ALTER COLUMN "tip"|"valueDelivery"|"change" TYPE NUMERIC(14,2) USING …` para las columnas que no sean ya NUMERIC (`:1-17` del cuerpo). `down` no-op. **Riesgo:** reescritura de tabla con `ACCESS EXCLUSIVE` sobre la tabla de ventas, **sin** `lock_timeout`, transacción ni `withLockRetry` (H-02-05). Prueba en SQLite (no-op) únicamente.

**`20261201100000-create-product-tax-changes`** — crea `product_tax_changes` + índice `ptc_<sha12>_by_product (pId, createdAt)`. `down` lanza `PRODUCT_TAX_CHANGES_FORWARD_ONLY`. `exists` con `catch` sin filtro.

**`20261201120000-create-pending-schema-drops`** (P) — crea `public.pending_schema_drops` + UNIQUE `tenantName`. `down` lanza (forward-only).

**`20261201130000-add-ea-id-to-sale-tax-lines`**, **`…-add-item-type-and-activity-to-products`**, **`…-add-tax-fields-to-category-products`** — columnas nullable: `sale_tax_lines.eaId`; `product_models.itemType`, `product_models_sold.itemType/eaId`; `category_products.taxCode/eaId`. Sin transacción ni `lock_timeout`; `describe` con `catch` → `null` para **cualquier** error (H-02-04). Prueba: `taxes/…/activity-columns.migrations.test.ts`.

**`20261201130000-store-tax-profile-versions`** (P) — `store_legal_profiles.isFranchise BOOLEAN NN DEFAULT false`, `tradeName STRING(150)`; crea `store_tax_profile_versions` e índice `stpv_store_effective_from`. Forward-only. Prueba propia.

**`20261201140000-store-tax-profile-versions-superseded`** (P) — `supersededAt DATE`, `supersededBy STRING(36)`. Forward-only. Prueba propia.

**`20261201141000-store-legal-inc-responsible`** (P, sin rastrear) — `store_legal_profiles.incResponsible BOOLEAN` nullable; sin backfill (null = derivado por `loadTaxProfile`). `down` lanza. `catch {}` sin filtro (H-02-04). Sin prueba propia.

**`20261201150000-sale-payment-one-collection-per-method`** (M) — UNIQUE parcial `sale_payments_one_collection_per_method` vía `ensureUniqueIndex` modo `migration`; con duplicados: `LogDanger CASH_DUPLICATE_COLLECTIONS` y queda registrada (`:47-57`); el SQL se toma de `cashDDL` (`:31`). `down`: `DROP INDEX IF EXISTS` (`:59-63`). Reparación: `repair:unique-indexes`. Prueba propia (M).

**`20261201160000-cash-movement-accounting-concept`** — `cash_movements.accountingConcept VARCHAR(40)` con CHECK; en transacción; detecta columna por `pragma_table_info`/`information_schema`. `down`: `DROP COLUMN`. Prueba propia.

**`20261201165000-freeze-tax-family`** (A; renombrada desde `20261201172000`) — `product_models_sold.taxFamily STRING(10)`, `taxDianCode STRING(4)`; `sale_tax_lines.family`, `dianCode`. Transacción + `lock_timeout` + `withLockRetry` en PG; sin backfill (reporte usa catálogo). Se movió antes de `170000` para que una falla de índice no deje modelos adelantados. Prueba: `tax-report.frozen-family`.

**`20261201166000-sale-discount-applied-by`** (??) — `orders_statuses.discountAppliedBy STRING(36)`; mismo patrón de lock. Sin prueba propia (cubierto por `pending-sales.discount`, `rt06-client-tamper`).

**`20261201166000-sale-tax-source`** (??) — `product_models_sold.taxSource STRING(12)`; mismo patrón. Prueba: `tax-unclassified`.

**`20261201166100-superadmin-orders-approve`** (??, dml) — reescribe `roles.permissions` de `SUPERADMIN` con `fullPermissions()` fusionado; los demás roles no cambian. `down` no-op. Corre tras todas las DDL.

**`20261201170000-orders-statuses-pcoderef-unique-enforced`** (M) — `uq_orders_statuses_pcoderef` vía `ensureUniqueIndex`; `alreadyEnforced` acepta el `unique: true` del modelo si no es parcial (`:38-46`); con duplicados `SALE_DUPLICATE_PCODEREF` y queda registrada. `down` no-op. Prueba propia (M).

**`20261201171000-sale-tax-lines-fk-restrict`** (M) — FK `NOT VALID` + `VALIDATE` en PG; huérfanos → queda `NOT VALID` y `LogWarning`; conflictos esperados (incl. `23503`) → `LogDanger` y registrada (`:101-109`). SQLite: solo reporte. `down`: `DROP CONSTRAINT IF EXISTS` en PG. Sin prueba propia (cubierto por `rt05-migrations.integration`).

**`20261201210000-stock-opening-balance`** (dml) — por producto con `stock ≠ Σ delta` inserta un `RESTOCK` con `meta.initial` (`stock-reconciliation-sql.ts:54-59`). No toca `stock`. Sin transacción (un `bulkInsert`). Idempotente porque la diferencia queda en 0. `down` no-op. Prueba: `stock-reconciliation.integration`.

Orden efectivo de lo fiscal en un tenant: `130000 → 140000 → 150000 → 160000 → …090000 → 091000 → 100000 → 130000 (x3) → 150000 → 160000 → 165000 → 166000 (x2) → 170000 → 171000` (DDL) y luego `166100 → 210000` (DML).

#### 33.6 Guía para crear migraciones multi-tenant correctas

1. **Ubicación y nombre:** `src/modules/<m>/infrastructure/db/sequelize/migrations/{ddl|dml}/YYYYMMDDhhmmss-<descripcion>.ts` (tenant) o `…/migrations/public/{ddl|dml}/` (public). El timestamp manda el orden; nunca renombrar una migración ya aplicada salvo que sea idempotente.
2. **Firma:** `export async function up(qi: QueryInterface, schemaName: string)`; `down` con la misma firma. En tenant, `if (schemaName === 'public') return` al inicio.
3. **Idempotencia:** inspeccionar antes (`describeTable`, `showIndex`); el `catch` debe aceptar **solo** "tabla ausente" (regex `no description found|no such table|does not exist`) y relanzar lo demás.
4. **Nunca abortar por datos:** índices UNIQUE con `ensureUniqueIndex(db, spec, 'migration')` y su `spec` exportado; registrar el índice en `unique-index-check.ts` y en `repair-unique-indexes.ts`.
5. **Tablas calientes en PG:** transacción + `PG_LOCK_TIMEOUT` + `withLockRetry`; capturar solo `isExpectedDdlConflict`.
6. **Columnas que el modelo declara** deben quedar con timestamp **anterior** a cualquier migración que pueda fallar; sin `NOT NULL` sin default; sin backfill pesado en DDL (usar `dml/`).
7. **Nombres de índice** con hash del schema (`createHash('sha256').update(schemaName)…slice(0,12)`) para evitar colisiones de nombres globales en PG.
8. **Identificadores:** validar schema con `assertSafeSchema`; en SQL crudo distinguir `"schema"."tabla"` (PG) de `"schema.tabla"` (SQLite).
9. **Tipos portables:** respetar longitud y tipo reales (UUID, VARCHAR(n)); probar con valores reales de tenant (`tenant_<uuid>`, 36 caracteres).
10. **`down`:** forward-only (lanzar) para historial fiscal/contable; no-op documentado para garantías de integridad.
11. **Pruebas:** junto a la migración (`*.test.ts`, excluido del glob) y, si toca dinero, agregar a `rt05-migrations.integration`. Ejecutar `npm run migration:tenants:run` y verificar `UNIQUE_INDEX_MISSING`.

#### 33.7 Hallazgos para Codex

| ID | Severidad | Hallazgo | Evidencia | Estado |
|---|---|---|---|---|
| H-02-01 | P1 (solo PG, por verificar) | El seed DML `20260120003058-insert-stock-location` inserta `id = 'stock-location-<tipo>'` en una columna `UUID` y `idStore` (UUID de 36 caracteres) en `VARCHAR(32)`. En PostgreSQL ambos fallan; la migración relanza el error, aborta la cadena DML del tenant (todas las `dml/` posteriores, incluidas `20261201166100` y `20261201210000`), el runner marca el tenant y **las ventas quedan bloqueadas** con `TENANT_SCHEMA_OUTDATED`. En SQLite no se ve porque no valida tipos ni longitudes. | `stock/infrastructure/db/sequelize/models/sequelize-stock-location.model.ts:24,29`; `stock/infrastructure/db/sequelize/migrations/dml/20260120003058-insert-stock-location.migration.ts:28-31,49-51`; `tenant-runner.ts:51-54`; `register-sale.factory.ts:184` | Pendiente |
| H-02-02 | P2 | El kardex de venta (`stock_history` `DECREMENT`) no guarda `saleId` ni `pCodeRef` (`meta: { requested }`); no se puede conciliar el inventario por venta ni auditar una venta concreta. Las devoluciones sí lo guardan. | `stock/service/index.ts:134` vs `sales_refunds/infrastructure/repositories/sequelize-sale-refunds.repository.ts:245-246` | Pendiente |
| H-02-03 | P3 (latente) | `createUmzugMigrator` ignora `type` al elegir archivos (usa siempre `All`); `runMigrations` correría todas las migraciones dos veces (meta `ddl` y `dml`). Hoy no tiene llamadores. | `umzug.config.ts:104-109,163-175` | Pendiente |
| H-02-04 | P2 | Migraciones de la auditoría que tratan **cualquier** error de `describeTable` como "tabla ausente": un error transitorio registra la migración sin crear la columna y deja el modelo adelantado (misma clase de regresión que N29). Además `…130000` (x3) no usan `lock_timeout`/`withLockRetry` sobre `product_models_sold` y `sale_tax_lines`. | `20261201130000-add-ea-id-to-sale-tax-lines.ts`, `…-add-item-type-and-activity-to-products.ts`, `…-add-tax-fields-to-category-products.ts` (`describe` con `catch { return null }`), `20261201141000…` (`catch { return }`), `20261201140000…`, `20261201100000…`, `20261201120000…`, `20261130130000…:20-23` | Pendiente |
| H-02-05 | P2 (solo PG) | `20261201091000` reescribe `orders_statuses` con `ALTER COLUMN TYPE` sin `lock_timeout`, transacción ni reintento: puede bloquear ventas mientras dure. | `status_order/…/ddl/20261201091000-orders-statuses-money-decimal.ts` | Pendiente |
| H-02-06 | P3 | `push_notifications` usa repositorio en memoria: las suscripciones se pierden al reiniciar. | `push_notifications/index.ts:23` | Pendiente |
| H-02-07 | P3 | `payment_methods.financialKind` existe en la base (DDL crudo) pero no en el modelo Sequelize; cualquier `sync`/lectura por modelo la ignora. | `cash-schema.ts:33`; `payment_method/…/sequelize-payment_method.model.ts` | Pendiente |
| H-02-08 | P3 | `20261130091000-backfill-min-product-optional-extra` es un backfill ubicado en `ddl/`; corre entre DDL y no después, contra la convención DDL→DML. | `product_optional_extra/infrastructure/db/sequelize/migrations/ddl/20261130091000-…` | Pendiente |
| H-02-09 | P3 | `category_products.createdAt/updatedAt` con `defaultValue: new Date()` evaluado al cargar el módulo: las filas sin fecha explícita reciben la hora de arranque del proceso. | `category_products/infrastructure/db/sequelize/models/sequelize-model.ts:115,120` | Pendiente |
