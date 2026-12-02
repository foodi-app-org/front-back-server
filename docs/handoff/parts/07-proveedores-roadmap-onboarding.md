## Parte XIII — Transferencia para el módulo de proveedores y compras

> **Convenciones de esta parte**
> - **[CONFIRMADO]**: verificado en el código o en los documentos el 2026-12-01, con `archivo:línea` (rama `feat/tax-engine` del back; rutas relativas a `front-back-server/src/modules/` salvo que se indique otra cosa).
> - **[PROPUESTA]**: diseño sugerido. No existe en el código.
> - **[VALIDAR CONTADOR]**: regla legal o contable que nadie ha validado. Ningún código debe tratarla como definitiva. Hay que parametrizarla y dejarla desactivada o marcada hasta que el contador la firme.
> - Los importes son pesos colombianos. En el código, los montos son *minor units* (centavos, `bigint`). Los ejemplos se calcularon aparte del motor con aritmética decimal exacta.
> - Colores de los diagramas: verde = **existe** · ámbar = **existe y hay que extender** · azul = **nuevo**.

### 41. Contexto

**Qué cubre.** Venty POS ya vende, cobra, causa impuestos de venta, contabiliza ingresos y caja, y lleva un kardex de unidades. **No sabe cuánto costó lo que vende.** Hoy el ciclo económico está partido: entra mercancía sin costo (RESTOCK sin valor), sale mercancía sin costo (DECREMENT sin valor) y el dinero que se paga a proveedores se registra como gasto o anticipo, sin factura ni deuda. Este módulo cierra el ciclo:

Proveedor → Orden de compra → Recepción → Factura del proveedor → Impuestos de la adquisición → Inventario valorado → Cuenta por pagar → Pago → Venta → Costo de venta → P&G.

**Estado al 2026-12-01 [CONFIRMADO]:**
- Las tareas R7.03 (compras), R7.04 (costo promedio), R7.05 (recetas), R7.08 (replay, apertura y cierre contable, terceros, anticipos, impuesto al costo) y R7.09 (terceros, devoluciones a proveedor, mermas valoradas) están **PENDIENTES** y diferidas a este módulo (`docs/checklists/POS-TAX-FINANCIAL-READINESS.md:131-137,234`).
- El SPEC clasifica "Compras, costo, inventario valorizado" como **NO IMPLEMENTADO** (`docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md:36`) y pide la entidad nueva `suppliers/purchases/purchase_lines` (`:197`) y el costo `unitCostMinor` en RESTOCK y `product_models_sold` (`:198`).
- El caso 15 del brief (compra 60.000 + 11.400 y venta 100.000 + 19.000, con 7.600 por pagar) está **NO IMPLEMENTADO** (`SPEC:405`).
- El P&G existe, pero se marca incompleto con la razón "sin costo de ventas" y con rótulos neutros (D-15, `reports/application/data/report-data.helpers.ts:474-480,562`).

```mermaid
flowchart LR
  classDef existe fill:#d4edda,stroke:#2e7d32,color:#000
  classDef extender fill:#fff3cd,stroke:#b8860b,color:#000
  classDef nuevo fill:#d6e4ff,stroke:#1f4fbf,color:#000

  PROV["Proveedor / tercero"]:::nuevo --> OC["Orden de compra"]:::nuevo
  OC --> REC["Recepción"]:::nuevo
  REC -->|"RESTOCK con unitCost"| KDX["Kardex stock_history"]:::extender
  OC --> FAC["Factura del proveedor"]:::nuevo
  FAC --> TAXP["Impuestos de adquisición: IVA descontable / no recuperable / retenciones"]:::nuevo
  REC --> VAL["Inventario valorado: promedio ponderado"]:::nuevo
  FAC --> VAL
  FAC --> CXP["CxP 2205"]:::extender
  CXP --> PAG["Pago a proveedor"]:::extender
  PAG --> CAJA["Caja: cash_movements SUPPLIER_PAYMENT"]:::existe
  VENTA["Venta registerSalesStore"]:::existe -->|"DECREMENT"| KDX
  VENTA --> CMV["Costo de venta Dr 6135 / Cr 1435"]:::nuevo
  VAL --> CMV
  CMV --> PYG["P&G financial.profit"]:::extender
  VENTA --> DIARIO["Diario journal_entries"]:::existe
  TAXP --> DIARIO
  CXP --> DIARIO
  CMV --> DIARIO
  DIARIO --> PYG
```

**Principios heredados que no se negocian** (de `docs/audits/AUDIT-BRIEF.md` y de las decisiones del propietario):
1. Un solo motor monetario: `exact-cart-totals`, con montos en `bigint` de centavos. No se crea otro.
2. Un solo diario: `postEntry` + `posting-rules` + conceptos mapeados por tenant. No se crea un libro paralelo.
3. Un solo kardex: `stock_history`. No se crea una segunda tabla de existencias.
4. El backend es la autoridad. El front solo previsualiza.
5. Lo histórico no se recalcula: ventas, impuestos, costos congelados y asientos son inmutables. Las correcciones se hacen con documentos nuevos (reversos o ajustes).
6. Nada legal se da por cierto sin el contador ([VALIDAR CONTADOR]).

### 42. Estado real de cada capacidad faltante

Formato de cada capacidad: **Reutilizable · Legacy · Falta · Depende de · Módulo integrador · Riesgos · Codex debe saber · Tareas del checklist.**

#### 42.1 Maestro de terceros (proveedores)
- **Reutilizable [CONFIRMADO]:** el patrón multi-tenant por schema y el modelo `clients` (`clients/infrastructure/db/sequelize/models/sequelize-table.model.ts:67-80`: `cliId, idStore, clientName, ccClient, clientNumber…`). No tiene tipo de documento, DV ni responsabilidades RUT, así que solo sirve como patrón, no como maestro. El perfil legal del comercio (`merchant_legal`, `store_tax_profile_versions`) es el modelo a imitar para las responsabilidades versionadas.
- **Legacy [CONFIRMADO], muerto:**
  - `src/api/lib/models/Providers/providers.js` (tabla `providers`, `idProvider`, `idStore`).
  - `src/api/lib/models/thirdParties/ThirdPartiesModel.js` (`tpNitDV`, `tpNumDoc`, `tpName`…).

  Ninguno está registrado: `src/api/lib/models/models-array.js` solo carga `CategoryProductsModel` y `Users`. Los resolvers se retiraron con `src/api` (R3.05). `pkg-hook/src/hooks/useProviders/queries.ts` sigue llamando a `getAllProviders`/`registerProviders`, que ya no existen en el back: es código muerto y fallaría.
- **Falta:**
  - Tabla de terceros: tipo y número de documento, DV, razón social, persona natural o jurídica.
  - Responsabilidades fiscales: responsable de IVA, gran contribuyente, autorretenedor, régimen SIMPLE, obligado a facturar.
  - Vigencias, municipio, datos de contacto y estado.
- **Depende de:** nada técnico. Las reglas de retención dependen del contador.
- **Módulo integrador [PROPUESTA]:** `third_parties` (nuevo). Si el propietario prefiere un alcance menor, `suppliers` (§43).
- **Riesgos:**
  - Duplicar NIT (hace falta UNIQUE por tipo y número).
  - Mezclar clientes y proveedores sin decidirlo.
  - Guardar responsabilidades sin vigencia: una factura vieja se recalcularía con el perfil actual.
- **Codex debe saber:** las responsabilidades del proveedor en la **fecha de la factura** deciden si hay retención y si el documento soporta descontables. Guárdalas versionadas o congélalas en la factura.
- **Tareas:** R7.09 (maestro de terceros), R7.08 (tercero en líneas, ACC-18).

#### 42.2 Relación producto-proveedor
- **Reutilizable:** `product_models` (`pId`) y `products_extras` (`exPid`) como unidades de inventario (`stock/infrastructure/reservations/inventory-ledger.ts:12-13,49`).
- **Legacy:** ninguno.
- **Falta:** `supplier_products(supplierId, unitType, unitId, supplierSku, purchaseUnit, conversionFactor, lastCostMinor, isPreferred)`.
- **Depende de:** 42.1 y R5.06 (unidades) para la conversión.
- **Integrador:** `purchases`.
- **Riesgos:** que `lastCostMinor` se use como costo contable. Es solo una referencia de compra, nunca valor de inventario.
- **Tareas:** R7.03.

#### 42.3 Órdenes de compra (OC)
- **Reutilizable:** ninguno. El patrón de idempotencia `idempotencyKey` + `requestHash` de caja (`cash_management/application/use-cases/cash-operations.ts:30-31`).
- **Legacy:** `bills.gql` (retirado en `e92faea`; se puede ver con `git show e92faea^:src/api/lib/types/bills.gql`). Definía `Bill`, `LineItems`, `IIva` sin resolvers. Solo sirve como referencia de campos, no como contrato.
- **Falta:** `purchase_orders` y `purchase_order_lines`, con estado (`DRAFT → APPROVED → PARTIALLY_RECEIVED → RECEIVED → CLOSED | CANCELLED`).
- **Depende de:** 42.1 y 42.2.
- **Integrador:** `purchases`.
- **Riesgos:** la OC **no** mueve inventario, contabilidad ni impuestos. Es solo un compromiso.
- **Tareas:** R7.03.

#### 42.4 Compras directas (sin OC)
- **Falta:** flujo "recepción + factura" en un solo paso, para tienda de barrio o restaurante.
- **Riesgo:** duplicar la lógica. Una compra directa debe ser **la composición** de los mismos casos de uso de recepción y factura, en una sola transacción, no un tercer camino.
- **Tareas:** R7.03.

#### 42.5 Recepciones de mercancía
- **Reutilizable [CONFIRMADO]:**
  - `StockService.restock` (`stock/service/index.ts:210-229`): bloqueo de fila `findByIdForUpdate`, `updateStock`, fila `RESTOCK` en `stock_history`, outbox de disponibilidad y `afterCommit`.
  - Invariante `stock = Σ delta` y query `stockReconciliation` (`stock/infrastructure/repositories/stock-reconciliation-sql.ts`).
  - Saldo de apertura (`stock/infrastructure/db/sequelize/migrations/dml/20261201210000-stock-opening-balance.ts`).
- **Legacy:** `src/api/lib/models/inventory/stockMovement.js` y la migración JS `src/api/lib/utils/migrations/20250304145516-create-stock-movements.js` (muertos). La pantalla "Entradas" del admin (`front-admin-storev2/src/app/inventory/entries/page.tsx`) solo reutiliza `InventoryC`: no es una recepción.
- **Falta:**
  - Documento `goods_receipts`/`goods_receipt_lines`.
  - Costo unitario en el movimiento.
  - Idempotencia por recepción.
  - Recepción parcial contra la OC.
- **Depende de:** 42.3 (opcional), 42.13 (valoración).
- **Integrador:** `purchases` escribe la recepción. `stock` aplica el movimiento.
- **Riesgos:** RESTOCK se escribe hoy en **cinco lugares con formas distintas** (§44.1). Añadir un sexto sin unificar rompe la conciliación.
- **Tareas:** R7.03, R7.04.

#### 42.6 Facturas de proveedor
- **Legacy:** `bills.gql` (ver 42.3).
- **Falta:**
  - `supplier_invoices` y `supplier_invoice_lines`, con base, impuesto, tributo, tarifa y bandera descontable.
  - Datos del documento: número, prefijo, CUFE, fecha de emisión, vencimiento y tipo (factura electrónica, documento soporte, DEE…).
  - Proveedor y responsabilidades congeladas.
- **Depende de:** 42.1 y 42.7.
- **Integrador:** `purchases`.
- **Riesgos:** el tiquete POS **no** da derecho a IVA descontable ni a costos al adquirente; el consumidor final 222222222222 tampoco (`docs/audits/research/01-legal.md:196,219`, R15). El tipo de documento decide si la línea es descontable.
- **Tareas:** R7.03, R7.08 (impuesto no descontable al costo).

#### 42.7 IVA descontable / IVA no recuperable
- **Reutilizable [CONFIRMADO]:**
  - Catálogo `taxes/domain/tax-catalog.ts:35-45`: `TaxCategory.deductible` ya existe (`IVA_19/IVA_5/IVA_EXENTO: true`; `INC_8`, `INC_BOLSA`, `IVA_EXCLUIDO`, `NO_GRAVADO: false`). Hoy solo se usa como dato de venta (ACC-8).
  - Las vigencias `rateAt(code, at)` (`tax-catalog.ts:93`).
  - El perfil fiscal del comprador `TaxProfile` (`taxes/domain/tax-profile.ts:19-40`: `regime`, `isFranchise`, `incResponsible`, `activity`).
- **Falta:**
  - Resolución de "¿es descontable **para este comprador** en **esta** compra?". No es lo mismo que `deductible` del tributo.
  - Concepto contable de IVA descontable.
  - Prorrateo.
- **Depende de:** perfil RUT versionado (existe), 42.1, D-P2 y D-P5 (§53).
- **Integrador:** `taxes` (reglas puras) consumido por `purchases`.
- **Riesgos:**
  - Usar `deductible` del catálogo como respuesta final. Para un restaurante INC sería **incorrecto** (caso B).
  - El IVA de compras y el de ventas comparten la cuenta 2408 (`accounting/domain/chart.ts:66`). Sin subcuenta, el auxiliar fiscal no los distingue.
- **Tareas:** R7.03 (INV-4, ACC-8), R7.08 (ACC-9).

#### 42.8 Retenciones (practicadas a proveedores)
- **Reutilizable:** nada en código. La investigación solo cubre retenciones **sufridas** con tarjeta (`01-legal.md` R19; R6.02, R6.07 PENDIENTES RC).
- **Falta:**
  - Retención en la fuente, ReteIVA y ReteICA practicadas.
  - Bases mínimas en UVT, tarifas por concepto y la condición de agente retenedor del comprador.
  - Cuentas 2365 y 2367 (no sembradas en `chart.ts:54-81`).
- **Depende de:** 42.1 (responsabilidades del proveedor) y el contador.
- **Riesgo:** retener sin ser agente retenedor, o con tarifas inventadas. **Todo [VALIDAR CONTADOR].**
- **Tareas:** no hay tarea R específica. Se propone R7.12 (§51).

#### 42.9 Cuentas por pagar (CxP)
- **Reutilizable [CONFIRMADO]:** el concepto `ACCOUNTS_PAYABLE` → 2205 (`chart.ts:37,63,102`). **Ninguna regla acredita 2205 hoy.** R7.02 dejó de debitarla para que no quede con saldo deudor (`posting-rules.ts:244-249`).
- **Falta:**
  - Saldo por factura y tercero, vencimientos y antigüedad.
  - Tercero en la línea del diario: `LineDimensions` no tiene `thirdPartyId` (`accounting/domain/journal.ts:17-23`; columnas en `accounting/infrastructure/accounting-schema.ts:60-61`).
- **Depende de:** 42.6.
- **Integrador:** `accounts_payable` (o dentro de `purchases`, §43).
- **Riesgos:** calcular el saldo sumando filas de facturas y pagos fuera del diario, y que no cuadre con 2205.
- **Tareas:** R7.03, R7.08 (ACC-18).

#### 42.10 Anticipos a proveedores
- **Reutilizable [CONFIRMADO]:**
  - Concepto `SUPPLIER_ADVANCES` → 1330 (`chart.ts:37-38,57`).
  - Pago de caja `SUPPLIER_PAYMENT` con `accountingConcept ∈ {OPERATING_EXPENSES, SUPPLIER_ADVANCES}` (`posting-rules.ts:249,289-291,314-318`; CHECK en `cash_management/infrastructure/db/sequelize/migrations/cash-schema.ts:31`; migración `ddl/20261201160000-cash-movement-accounting-concept.ts`; UI `front-admin-storev2/src/container/finance/cash/index.tsx:35,264-272`).
- **Legacy:** los `SUPPLIER_PAYMENT` anteriores a la migración 160000 tienen concepto NULL y **no se pueden re-contabilizar** (checklist, lote 4).
- **Falta:**
  - Ligar el anticipo a un tercero.
  - Aplicarlo a una factura (Dr 2205 / Cr 1330).
  - Saldo de anticipos por proveedor.
- **Riesgos:**
  - El anticipo de caja de hoy **no tiene tercero**: al migrar no se puede saber de qué proveedor es.
  - Aplicar dos veces el mismo anticipo.
- **Tareas:** R7.08 (ACC-14 cubre anticipos **de clientes** 2805; los de proveedores son 1330).

#### 42.11 Pagos y abonos a proveedores
- **Reutilizable [CONFIRMADO]:** `cash_movements` con `idempotencyKey VARCHAR(100) NOT NULL UNIQUE` y `requestHash` (`cash-schema.ts:17`; `cash-operations.ts:30-45`). El movimiento y su asiento se graban en la misma transacción (`cash-operations.ts:41-43`).
- **Falta:**
  - Pago **contra una factura** (Dr 2205) en lugar de gasto o anticipo.
  - Pago por banco o transferencia, que no pasa por la caja física.
  - Abonos parciales y aplicación a varias facturas.
- **Riesgos:** ampliar el CHECK de `accountingConcept` exige una migración (el CHECK actual solo admite dos valores). La dirección de `SUPPLIER_PAYMENT` está fijada en `OUT` (`posting-rules.ts:256-265`; `cash-operations.ts:28`).
- **Tareas:** R7.03 y R7.08.

#### 42.12 Devoluciones a proveedor y notas crédito
- **Reutilizable:** `adjust-inventory.usecase.ts:43-73` (ADJUST con motivo, sin valor y sin asiento) **no** sirve como devolución. Solo es el patrón de auditoría.
- **Falta:**
  - Tipo de movimiento `PURCHASE_RETURN` (salida al costo).
  - Nota crédito del proveedor (reduce CxP, IVA descontable y costo).
  - Descuentos posteriores sin devolución física.
- **Riesgos:**
  - Sacar la devolución al costo promedio actual en vez del costo de la compra devuelta. La decisión es contable (§45.6).
  - Revertir un IVA descontable que ya se declaró en un periodo anterior.
- **Tareas:** R7.09 (INV-5).

#### 42.13 Valoración de inventario y costo promedio
- **Reutilizable [CONFIRMADO]:**
  - Cuenta `INVENTORY` 1435 sembrada **sin concepto** (`chart.ts:62`; `CONCEPTS` en `chart.ts:16-43`).
  - `stock` y `stock_history.delta` son INTEGER (`stock/infrastructure/db/sequelize/models/sequelize-stock-history.model.ts:33-35`).
- **Falta:**
  - Valor del inventario por unidad: cantidad y valor total, con el costo derivado.
  - Costo en el movimiento: `stock_history` solo tiene `id, pId, delta, type, meta, createdAt, updatedAt`.
  - Columnas de costo: `product_models`, `shopping_carts` y `product_models_sold` no tienen ninguna (`research/05:265-271`).
- **Depende de:** 42.5.
- **Integrador:** `inventory_valuation` (nuevo) o `stock` extendido (§43).
- **Riesgos:**
  - Inventario antiguo sin costo (23/23 productos descuadrados antes de R7.01).
  - Stock negativo permitido hoy en algunos caminos (saldos −1, −3 en el kardex local, INV-12).
  - Extras con stock propio (`products_extras`).
- **Tareas:** R7.04.

#### 42.14 Costo de mercancía vendida (CMV)
- **Reutilizable [CONFIRMADO]:**
  - Cuenta `COGS` 6135 sembrada sin concepto (`chart.ts:77`).
  - El P&G ya suma las cuentas COST (`report-data.helpers.ts:522-562`).
  - Punto único de salida física en la venta: `register-sale.usecase.ts:251-252` (`decrementProduct`/`decrementExtra` dentro de la transacción de la venta). Las mesas y los pendientes solo **consumen reservas** (`inventory-ledger.ts:188-191`: "the sale decrements `stock` once").
- **Falta:**
  - `unitCostMinor` congelado en `product_models_sold` y en los extras vendidos.
  - Asiento Dr 6135 / Cr 1435.
  - Reverso al devolver.
- **Depende de:** 42.13.
- **Riesgos:**
  - Meter el CMV dentro de `saleCollectionEntry`: cambia el `requestHash` de asientos ya posteados y da `ACCOUNTING_IDEMPOTENCY_CONFLICT` en cualquier replay (`accounting/application/ledger.ts:130-141`).
  - Calcular el CMV con el costo vigente al consultar y no con el congelado.
- **Tareas:** R7.04 (ACC-6, INV-8, INV-11).

#### 42.15 Materias primas
- **Falta:**
  - Unidad de medida y cantidades decimales. R5.06 está **BLOQUEADO**: 30 módulos y columnas INTEGER con datos (checklist:109).
  - Cuenta 1405 (no sembrada).
  - Productos no vendibles.
- **Riesgos:** sin decimales, una materia prima solo se puede modelar en unidades enteras (gramos, mililitros), con riesgo de overflow y de redondeo en la conversión.
- **Tareas:** R7.05, R5.06.

#### 42.16 Recetas
- **Reutilizable:** la explosión de unidades en la reserva solo acepta `PRODUCT|EXTRA` (`inventory-ledger.ts:130-133`).
- **Falta:** `recipes(productId, ingredientId, qty, unit)`, versiones (el cambio de receta no altera las ventas pasadas), descuento por explosión y costeo.
- **Depende de:** 42.13, 42.15 y R5.06.
- **Riesgos:**
  - Doble descuento: el producto terminado y sus insumos.
  - Reservas de mesa hechas sobre el producto y no sobre los insumos.
- **Tareas:** R7.05 (INV-9).

#### 42.17 Producción / transformación
- **Falta:** todo (orden de producción, consumo de insumos y entrada de producto terminado al costo). No hay tarea R.
- **Recomendación:** fuera del primer alcance. La receta con explosión al vender cubre el restaurante; la panadería con producción por lotes la necesitaría.

#### 42.18 Rentabilidad
- **Reutilizable:** los reportes por producto (`report-data.service.ts:381-400`, INV-10) usan el ingreso **con** impuesto. Hay que pasarlos a la base.
- **Falta:** margen por línea = base − costo congelado.
- **Depende de:** 42.14.
- **Tareas:** R7.04 (INV-10).

#### 42.19 Conciliación
- **Reutilizable [CONFIRMADO]:**
  - `stockReconciliation` (unidades).
  - Conciliación del reporte fiscal con 2408/2495 (`taxes/domain/tax-report.ts:104-110`).
  - Scripts `npm run test:financial:reconciliation` (`docs/audits/FINANCIAL-RED-TEAM-REPORT.md:195`).
- **Falta:** valor del inventario = saldo 1435; Σ saldos de facturas abiertas − anticipos = 2205 − 1330 por tercero; IVA descontable del auxiliar = su subcuenta; recepciones no facturadas = su cuenta puente.
- **Tareas:** R7.08.

**Matriz de las capacidades frente a las tareas del checklist**

| Tarea | Capacidades |
|---|---|
| R7.03 | 42.1 (mínimo), 42.2, 42.3, 42.4, 42.5, 42.6, 42.7, 42.9, 42.11 |
| R7.04 | 42.13, 42.14, 42.18 |
| R7.05 | 42.15, 42.16 (42.17 fuera) |
| R7.08 | 42.9 (tercero en línea), 42.10, 42.19, replay/apertura/cierre, impuesto no descontable al costo |
| R7.09 | 42.1 (maestro completo), 42.12, mermas WASTE/EXPIRED valoradas, INTERNAL_USE/TRANSFER |

### 43. Arquitectura propuesta [PROPUESTA]

Sigue la convención del back: `src/modules/<snake_case>/{domain,application,infrastructure,interfaces,main}`. Las migraciones de tenant van en `infrastructure/db/sequelize/migrations/{ddl,dml}/YYYYMMDDHHMMSS-*.ts` y se ordenan por timestamp (`sortMigrationPaths`, `src/shared/infrastructure/db/sequelize/migrations/umzug.config.ts`). Los resolvers se registran en `src/shared/infrastructure/graphql/resolvers.ts` y las políticas en `src/shared/infrastructure/authorization/operation-policies.ts`, que niega por defecto.

**Bounded contexts y dueños de datos**

| Módulo | Estado | Dueño de | No hace |
|---|---|---|---|
| `third_parties` | Nuevo | Terceros, documento, responsabilidades versionadas | Saldos (los deriva el diario/CxP) |
| `purchases` | Nuevo | OC, recepciones, facturas de proveedor, notas crédito, devoluciones a proveedor, `supplier_products` | Mover stock directamente; postear asientos sin `accounting` |
| `accounts_payable` | Nuevo (o submódulo de `purchases`) | Documentos de pago a proveedor, aplicación de pagos y anticipos a facturas, vencimientos | Tocar la caja sin `cash_management` |
| `inventory_valuation` | Nuevo | Capas de valor por unidad (`qtyOnHand`, `valueMinor`), costo de cada movimiento, CMV | Contar unidades (eso es de `stock`) |
| `stock` | Extender | Unidades, kardex `stock_history`, reservas, conciliación de unidades | Calcular costo |
| `taxes` | Extender | Reglas puras de impuestos de adquisición (descontable, no recuperable, prorrateo, retenciones parametrizadas) | Persistir compras |
| `accounting` | Extender | Conceptos nuevos, reglas de asiento, `SOURCE_TYPES`, tercero en línea | Saber qué es una compra (recibe *facts*) |
| `cash_management` | Extender | Movimiento `SUPPLIER_PAYMENT` ligado a un documento de pago | Saldos de CxP |
| `reports` | Extender | P&G con costo, compras, CxP, IVA descontable, valoración | — |
| `status_order` / `sales_refunds` | Extender | Congelar `unitCostMinor` al vender y reversar al devolver | — |
| `recipes` | Nuevo (fase tardía) | Recetas versionadas y explosión | — |

**Alternativa de menor alcance.** `suppliers` en vez de `third_parties`, y `accounts_payable` dentro de `purchases`. Decide el propietario (pregunta D-P1, §53). La recomendación es `third_parties`: R7.09 pide "maestro de terceros", ACC-18 pide tercero en las líneas, y los clientes de DIAN (R8.07) también son terceros.

**Dependencias permitidas (dirección única)**

```mermaid
flowchart TB
  classDef existe fill:#d4edda,stroke:#2e7d32,color:#000
  classDef extender fill:#fff3cd,stroke:#b8860b,color:#000
  classDef nuevo fill:#d6e4ff,stroke:#1f4fbf,color:#000

  subgraph Interfaces
    GQL["GraphQL resolvers + operation-policies"]:::extender
    ADMIN["front-admin-storev2 + pkg-hook"]:::extender
  end
  subgraph Contextos_nuevos
    TP["third_parties"]:::nuevo
    PUR["purchases"]:::nuevo
    AP["accounts_payable"]:::nuevo
    VALU["inventory_valuation"]:::nuevo
    REC["recipes (fase tardía)"]:::nuevo
  end
  subgraph Contextos_existentes
    STK["stock: stock_history, InventoryLedger, StockService"]:::extender
    TAX["taxes: tax-catalog, tax-profile, resolve-purchase-tax"]:::extender
    ACC["accounting: chart, posting-rules, ledger.postEntry"]:::extender
    CASH["cash_management: cash-operations"]:::extender
    SALE["status_order register-sale"]:::extender
    REF["sales_refunds"]:::extender
    RPT["reports: profit-and-loss, catalog"]:::extender
    MOTOR["exact-cart-totals: minor, quantize, allocate"]:::existe
  end
  ADMIN --> GQL
  GQL --> PUR
  GQL --> AP
  GQL --> TP
  PUR --> TP
  PUR --> TAX
  PUR --> STK
  PUR --> VALU
  PUR --> ACC
  AP --> PUR
  AP --> CASH
  AP --> ACC
  CASH --> ACC
  SALE --> STK
  SALE --> VALU
  SALE --> ACC
  REF --> VALU
  REF --> ACC
  REC --> VALU
  REC --> STK
  VALU --> STK
  TAX --> MOTOR
  PUR --> MOTOR
  RPT --> ACC
  RPT --> PUR
```

**Reglas de la arquitectura**
1. `accounting` no importa nada de `purchases`. Recibe *facts* puros (como `MovementFacts` en `posting-rules.ts:230-243`) y devuelve un `EntryDraft`.
2. `inventory_valuation` se escribe **en la misma transacción** que la fila del kardex que valora. Nunca a posteriori por un job.
3. Toda escritura de dinero pasa por `postEntry` (idempotente por `(sourceType, sourceId)`, `ledger.ts:130-141`).
4. Los cálculos monetarios de compras usan las primitivas del motor (§46.2). Nada de `parseFloat`/`toFixed`: hay una regla ESLint que los prohíbe (lote 5).
5. Cada operación GraphQL nueva se registra en `operation-policies.ts`. Sin registro queda denegada; sin registro en `resolvers.ts` devuelve `null` en vivo (lección del contexto; hay un test en `shared/infrastructure/graphql/__tests__/schema.test.ts`).

**Modelo de datos mínimo [PROPUESTA]** (todos con `idStore`, `createdAt`, `createdBy`; montos `*Minor BIGINT`):
- `third_parties(id, kind NATURAL|JURIDICA, docType, docNumber, dv, name, tradeName, email, phone, address, municipalityCode, status)`, con `UNIQUE(idStore, docType, docNumber)`.
- `third_party_tax_profiles(id, thirdPartyId, vatResponsible, incResponsible, largeTaxpayer, selfWithholder, simpleRegime, invoicingObligation, validFrom, validTo, actorId, reason)`.
- `supplier_products(id, thirdPartyId, unitType PRODUCT|EXTRA, unitId, supplierSku, purchaseUnit, conversionFactor, lastCostMinor, preferred)`.
- `purchase_orders`, `purchase_order_lines(qtyOrdered, qtyReceived, qtyInvoiced, unitPriceMinor, taxCode)`.
- `goods_receipts(id, purchaseOrderId?, thirdPartyId, receivedAt, status POSTED|REVERSED, idempotencyKey UNIQUE, requestHash)` y `goods_receipt_lines(unitType, unitId, qty, provisionalUnitCostMinor, lotCode?, expiresAt?)`.
- `supplier_invoices(id, thirdPartyId, docKind, prefix, number, cufe?, issuedAt, dueAt, accountingDate, status, thirdPartyProfileSnapshot JSON, idempotencyKey UNIQUE, requestHash)` con `UNIQUE(idStore, thirdPartyId, prefix, number)` y `supplier_invoice_lines(kind GOODS|SERVICE|ASSET|FREIGHT, unitType?, unitId?, receiptLineId?, qty, baseMinor, discountMinor, taxCode, taxRate, taxMinor, deductibleTaxMinor, nonRecoverableTaxMinor, capitalizedMinor)` y `supplier_invoice_withholdings(kind, baseMinor, rate, amountMinor)`.
- `supplier_credit_notes` y sus líneas (devolución o rebaja), referenciando la factura.
- `supplier_payments(id, thirdPartyId, method CASH|BANK|…, amountMinor, cashMovementId?, idempotencyKey UNIQUE)` y `payment_applications(paymentId|advanceId, invoiceId, amountMinor)`.
- `inventory_cost_layers(unitType, unitId, qtyOnHand, valueMinor, version)`: una fila por unidad (promedio ponderado). Columnas nuevas `stock_history.unitCostMinor`, `stock_history.valueDeltaMinor`, `stock_history.sourceDocType/sourceDocId` (nullable, aditivas).
- `product_models_sold.unitCostMinor` y `costSource` (`VALUED|PROVISIONAL|UNKNOWN`), nullable. Para los extras vendidos, la columna equivalente en la tabla de extras vendidos.

### 44. Integración con inventario

#### 44.1 Puntos de escritura del kardex [CONFIRMADO]
Hoy se escribe `RESTOCK` desde:
1. `stock/service/index.ts:210-229`: `StockService.restock`, `meta {by:'manual'}`, con lock, outbox y `afterCommit` (R5). Lo invoca `restockProduct` (`stock/interfaces/graphql/resolvers/stock.resolver.ts:204-…`), que recibe un **stock objetivo** y aplica solo el aumento.
2. `products/infrastructure/repositories/sequelize.controller.repository.ts:128-139`: alta de producto, `meta {initial:true, reason:'initial-stock'}`.
3. `product_extra/infrastructure/inventory/extra-stock.factory.ts:60-66` y `product_extra/interfaces/graphql/resolvers/product-extra.resolver.ts:181-204`: extras. **La carrera del restock de extras sigue ABIERTA** (`FINANCIAL-RED-TEAM-REPORT.md:144,301`).
4. `sales_refunds/infrastructure/repositories/sequelize-sale-refunds.repository.ts:236-248`: devolución de cliente, `meta {reason:'SALE_REFUND', refundId, refundItemId, saleId, kind}`.
5. `stock/.../dml/20261201210000-stock-opening-balance.ts`: `opening-balance` (ADJUST/RESTOCK por la diferencia).

Salidas: `DECREMENT` en `StockService.decrementStock` (`stock/service/index.ts:102-134`), llamado desde `register-sale.usecase.ts:251-252`, y `ADJUST` en `adjust-inventory.usecase.ts:71`.

#### 44.2 Regla de integración [PROPUESTA]
- **Una sola función de entrada valorada**, por ejemplo `stock.applyValuedReceipt(tx, {unitType, unitId, qty, unitCostMinor, source:{type:'GOODS_RECEIPT', id, lineId}})`. Hace cuatro cosas en la transacción de la recepción: (1) toma el lock de fila (mismo patrón que `restock`); (2) actualiza `stock`; (3) inserta `stock_history` tipo `RESTOCK` con `meta.reason='PURCHASE_RECEIPT'`, `receiptId`, `receiptLineId` y las columnas nuevas de costo; (4) llama a `inventory_valuation.receive(...)` y encola la disponibilidad.
- **No se crea un tipo nuevo de kardex para la entrada.** `describeStockMovement` (`stock/domain/stock-movement.ts:41-55`) ya rotula RESTOCK como "Entrada de inventario". Solo hay que añadir el rótulo de `meta.reason='PURCHASE_RECEIPT'`. Para devoluciones a proveedor, mermas y consumo interno sí hacen falta tipos nuevos (`PURCHASE_RETURN`, `WASTE`, `EXPIRED`, `INTERNAL_USE`): el ADJUST actual no lleva valor.
- **`restockProduct` sigue existiendo como ajuste manual**, pero con costo obligatorio cuando la tienda tiene la valoración activa. Si no, es una entrada sin costo que contamina el promedio (§45.7). Se recomienda pedir costo unitario o bloquearlo cuando `valuationEnabled=true` (decisión D-P7).

#### 44.3 Casos
- **Sin duplicar stock:** la recepción es la **única** que mueve unidades en una compra. La factura **nunca** mueve unidades. Una compra directa = recepción + factura en la misma transacción. Invariante: `Σ goods_receipt_lines.qty (POSTED) por unidad = Σ stock_history.delta con meta.reason='PURCHASE_RECEIPT'`.
- **Recepciones parciales (escenario E):** cada recepción es un documento con su propia `idempotencyKey`. `purchase_order_lines.qtyReceived` se actualiza con un lock de la OC. No se puede recibir más de lo pedido sin una tolerancia configurada.
- **Compra sin factura:** la recepción valora a un **costo provisional** (precio de la OC o último costo) y acredita una cuenta puente de recepciones no facturadas (`GOODS_RECEIVED_NOT_INVOICED`, §47). La factura posterior ajusta (§45.5).
- **Factura antes de la recepción:** la factura reconoce la deuda y el IVA. Las líneas de mercancía van a la cuenta puente con saldo deudor ("mercancía facturada no recibida") hasta que llega la recepción. El stock no cambia hasta recibir.
- **Recepción frente a pago:** son independientes. El pago nunca mueve inventario, y la recepción nunca mueve caja.
- **Devolución a proveedor:** tipo `PURCHASE_RETURN`, `delta < 0`, con el mismo lock y la valoración (§45.6). Se rechaza si deja stock disponible negativo (respeta las reservas, `inventory-ledger.ts:74-104`).
- **Lotes y vencimientos:** `lotCode`/`expiresAt` en la línea de recepción, solo informativos en la v1. El FEFO y las reservas por lote quedan fuera: las reservas actuales son por unidad, no por lote.
- **Conversión de unidades:** `supplier_products.conversionFactor`, de unidad de compra a unidad de inventario. Con stock INTEGER (R5.06 bloqueado), el factor resultante debe ser entero. Si no lo es, se rechaza con un error explícito. **Nunca redondear unidades en silencio.**
- **Extensión del kardex:** columnas aditivas nullable en `stock_history`, con migración nueva `stock/.../ddl/2026MMDDHHMMSS-stock-history-cost.ts`, siguiendo el patrón de 20261201160000 (aditiva, idempotente, sin abortar por datos; lección N29/N30). Hay que actualizar `cash-schema-health`/`schema health` si el arranque verifica columnas.

```mermaid
sequenceDiagram
  autonumber
  participant UI as Admin (recepción)
  participant PUR as purchases.receiveGoods
  participant STK as stock.applyValuedReceipt
  participant VAL as inventory_valuation
  participant ACC as accounting.postEntry
  UI->>PUR: receiveGoods(idempotencyKey, lines)
  PUR->>PUR: findByIdempotencyKey → si existe, comparar requestHash y devolver
  PUR->>PUR: lock OC + validar qtyReceived ≤ qtyOrdered (+ tolerancia)
  loop por línea
    PUR->>STK: lock fila unidad (FOR UPDATE)
    STK->>STK: stock += qty; stock_history RESTOCK meta.reason=PURCHASE_RECEIPT
    STK->>VAL: receive(qty, unitCostMinor)
    VAL->>VAL: qtyOnHand += qty; valueMinor += qty×costo
  end
  PUR->>ACC: postEntry(sourceType=PURCHASE_RECEIPT, sourceId=receiptId)
  Note over ACC: Dr INVENTORY / Cr GOODS_RECEIVED_NOT_INVOICED
  PUR-->>UI: recepción POSTED (misma transacción)
```

### 45. Valoración y costo de mercancía vendida

#### 45.1 Método [PROPUESTA, VALIDAR CONTADOR]
Promedio ponderado **móvil** por unidad de inventario (`unitType, unitId`), como sugiere R05 INV-8. PEPS queda como alternativa (D-P3). El estado de cada unidad es `(qtyOnHand, valueMinor)`, **no** un costo unitario redondeado. El costo promedio se deriva. Así el valor no se erosiona por redondeo.

**Fórmulas** (enteros en centavos; `÷↑` = división con redondeo *half-up*, como `quantize`/`divHalfUp` del motor):
- Entrada de `q` unidades con costo total `C` (capitalizable, §45.2): `qtyOnHand' = qtyOnHand + q` y `valueMinor' = valueMinor + C`.
- Costo promedio (solo para mostrarlo): `avg = valueMinor ÷↑ qtyOnHand`.
- Salida de `q` unidades (venta, merma, devolución a proveedor al promedio):
  - si `q < qtyOnHand`: `cost = (valueMinor × q) ÷↑ qtyOnHand`;
  - si `q = qtyOnHand`: `cost = valueMinor` (agota el residuo; el inventario queda exactamente en 0).
  - Luego `qtyOnHand' = qtyOnHand − q` y `valueMinor' = valueMinor − cost`.
- `unitCostMinor` congelado en la venta = `cost ÷↑ q`, solo informativo. **El costo contable es `cost` total, no `unitCostMinor × q`.**

#### 45.2 Costo capitalizable [VALIDAR CONTADOR]
`C = base neta de descuentos incondicionados + fletes y seguros de la compra asignados + impuestos no recuperables (IVA no descontable, INC, impuestos saludables o departamentales cobrados por el productor)`.

- **No** forman parte de `C`: el IVA descontable, los descuentos condicionados o por pronto pago (ingreso financiero o menor gasto, según el contador) ni las retenciones (son un pasivo, no reducen el costo).
- Reparto del flete entre las líneas: `allocate(bases, freight)` del motor, por mayor residuo y con desempate determinista.
- La investigación respalda "impuesto saludable o departamental = mayor costo para el minorista" (`01-legal.md` R13/R14 y `:315-317`; licores PENDIENTE de lectura) y "IVA no descontable a costo o gasto" (`01-legal.md:44`).

#### 45.3 Costos provisionales
La recepción sin factura usa `provisionalUnitCostMinor` (OC o último costo) y marca la capa `costSource=PROVISIONAL`. Las ventas que consumen ese costo congelan `costSource=PROVISIONAL` en `product_models_sold`. El P&G del periodo lo informa (§49).

#### 45.4 Inventario antiguo sin costo [CONFIRMADO: no hay dato]
No hay costo histórico confiable (TAREAS, Incremento 2, citado en `research/05:304-310`). **No se inventa.**

**Propuesta:**
- Al activar la valoración por tienda (`valuationEnabled`), cada unidad arranca con `qtyOnHand = stock` actual y `valueMinor = NULL`, es decir, "sin costo".
- Mientras `valueMinor` sea NULL, las ventas congelan `unitCostMinor=NULL` y `costSource='UNKNOWN'` y **no** postean CMV. El P&G queda `incomplete` con la razón "ventas sin costo".
- El dueño puede cargar un **inventario inicial valorado** (conteo físico + costo declarado). Es un documento `OPENING_VALUATION` con asiento Dr 1435 / Cr cuenta de apertura (3605 u otra que defina el contador). R7.08 cubre la "apertura contable".
- Primera compra sobre una unidad sin costo [VALIDAR]. Hay dos opciones:
  - (a) Valorar solo las unidades nuevas y dejar las antiguas como "sin costo" con dos sub-saldos.
  - (b) Exigir el inventario inicial valorado antes de recibir.

  Se recomienda (b): es más simple y no mezcla unidades conocidas con desconocidas.

#### 45.5 Factura posterior a la recepción (diferencia de costo)
Diferencia `Δ = costo facturado capitalizable − costo provisional`, por línea.
- Si las unidades recibidas siguen todas en existencia: `valueMinor += Δ`.
- Si una parte ya se vendió o salió: se reparte `Δ` proporcionalmente con `allocate([qtyAúnEnStock, qtyYaSalida], Δ)`. Lo que corresponde a las unidades en stock va a 1435; lo de las unidades salidas va a 6135 en el periodo de la factura. **No se reabre el periodo de la venta.** El escenario K (§50) trae las cifras.
- Si `Δ < 0`, mismo reparto con el signo contrario (`debit`/`credit` del diario aceptan negativos y los pasan al lado opuesto, `journal.ts:74-84`).
- Para saber cuántas unidades de esa recepción "siguen en stock" con promedio móvil no hay identificación física. La aproximación propuesta es `min(qtyRecibida, qtyOnHand actual)` [VALIDAR CONTADOR].

#### 45.6 Devoluciones
- **A proveedor [VALIDAR]:**
  - Opción 1 (recomendada): sacar al **costo de compra** de la factura devuelta. La diferencia con el promedio ajusta `valueMinor` de las unidades restantes.
  - Opción 2: sacar al promedio vigente y llevar la diferencia con el valor de la nota crédito a 6135.
- **De cliente:** reingresa al **costo congelado en la venta original** (`product_models_sold.unitCostMinor`), no al promedio actual. Asiento: Dr 1435 / Cr 6135 por `cost × qtyDevuelta / qtyVendida` (con `allocate` si hubo varias devoluciones parciales, para que la suma de las devoluciones nunca supere el costo original). Si la disposición es `DAMAGED`/`NO_STOCK` (`sales_refunds/domain/refund.entity.ts:3`), no entra al inventario. El costo sigue en 6135, o pasa a pérdida si el contador lo decide.
- Escenario M: devolución tras un cambio de costo.

#### 45.7 Cambio de costo después de vender y periodos anteriores
- El costo congelado de una venta **nunca** se recalcula. Las correcciones posteriores (factura tardía, nota crédito, error de recepción) se registran en el periodo en que se conocen, con asiento nuevo (sourceType propio).
- Periodos cerrados: hoy no hay cierre (ACC-20, R7.08). Hasta que exista, **prohibir** `accountingDate` de documentos de compra anteriores a una fecha de bloqueo configurable. Si no, se reescribe el P&G de meses ya reportados.

#### 45.8 Pseudocódigo [PROPUESTA]

```text
receive(tx, unit, q, C, source):                  # recepción / ajuste valorado
  L = lockLayer(tx, unit)                          # FOR UPDATE; misma tx que stock_history
  require q > 0 and C >= 0
  if L.valueMinor is NULL and store.requiresOpeningValuation: fail VALUATION_OPENING_REQUIRED
  L.qtyOnHand += q ; L.valueMinor += C ; L.version += 1
  writeKardexCost(source, unitCostMinor = C ÷↑ q, valueDeltaMinor = +C)

issue(tx, unit, q, source) -> cost | UNKNOWN:      # venta / merma / devolución al promedio
  L = lockLayer(tx, unit)
  if L.valueMinor is NULL: return UNKNOWN           # no inventar
  if q > L.qtyOnHand: return policyNegativeStock(L, q)   # D-P8: bloquear o costear con último promedio
  cost = (q == L.qtyOnHand) ? L.valueMinor : (L.valueMinor * q) ÷↑ L.qtyOnHand
  L.qtyOnHand -= q ; L.valueMinor -= cost
  writeKardexCost(source, unitCostMinor = cost ÷↑ q, valueDeltaMinor = -cost)
  return cost

onSaleLine(tx, sale, line):                        # dentro de register-sale, junto al DECREMENT (usecase:251)
  cost = issue(tx, line.unit, line.qty, {SALE, sale.id, line.id})
  freeze product_models_sold.unitCostMinor/costSource
  # extras: igual con su unidad EXTRA
afterSaleLines(tx, sale):
  total = Σ cost conocidos
  if total > 0: postEntry({sourceType:'SALE_COST', sourceId: sale.id,
                 lines:[debit('COST_OF_SALES', total), credit('INVENTORY', total)]})
```

**Integración con el diario:**
- Conceptos nuevos `INVENTORY` (→ 1435) y `COST_OF_SALES` (→ 6135). Ambas cuentas ya están sembradas.
- `SOURCE_TYPES` nuevo `SALE_COST` con `sourceId = saleId`, en un asiento **separado** del de cobro: no se toca `saleCollectionEntry`, para no cambiar los hashes existentes.
- Reverso de costo en la devolución: `REFUND_COST` con `sourceId = refundId`.
- `INVENTORY` debe ir a `PROTECTED_CONCEPTS` (`accounting/application/accounting-mappings.ts:30-34`). Se concilia contra la valoración, igual que los impuestos.

### 46. Motor tributario de adquisiciones

#### 46.1 Ventas frente a compras

| Aspecto | Venta (existe) | Compra (falta) |
|---|---|---|
| Quién causa | El comercio (generado) | El proveedor causa; el comercio **descuenta** o **capitaliza** |
| Fuente de la tarifa | Catálogo + jerarquía producto→categoría→actividad→tienda (`resolve-line-tax.ts`) | **El documento del proveedor** (tributo y tarifa facturados); el catálogo solo valida |
| Resultado | Base, impuesto, total | Base, impuesto facturado, porción descontable, porción no recuperable, retenciones |
| Depende del comprador | Sí (régimen, franquicia, INC) | Sí, más: destinación, actividad gravada o excluida, prorrateo |
| Precio incluido | Configurable (`pricesIncludeTax`) | Casi siempre discriminado en la factura; capturar base e impuesto tal como vienen |
| Redondeo | Half-up por línea (motor) | **Se acepta el impuesto de la factura** si difiere ≤ tolerancia del recalculado; si no, se marca para revisión |

#### 46.2 Qué se reutiliza de `exact-cart-totals` (16.0.0, sin publicar)
- **Reutilizable [CONFIRMADO]:**
  - `minor()` y `quantize(d, 2, policy)`, con política `half-up|reject` (`exact-cart-totals/src/money.ts:7-25`).
  - `allocate(bases, amount)`, mayor residuo con desempate por orden (`money.ts:55-66`).
  - `lineTaxMinor` (`src/tax.ts:52-67`): base e impuesto, incluido o excluido, PERCENT o PER_UNIT.
  - `formatMinor`.
- **Ojo [CONFIRMADO]:** `src/index.ts` exporta `minor, productMinor, moneyNumber, formatMinor, percentMinor` y `computeLineTax`, pero **no** exporta `allocate`, `quantize`, `decimal` ni `lineTaxMinor`/`divHalfUp`. Para usarlas desde el back hay que exportarlas y volver a **publicar** el motor (requiere autorización, §51 P-1). Copiarlas al back está prohibido (crea un segundo motor).
- **Exclusivo de ventas (no reutilizar en compras):**
  - `computeCartTotals`, `computePersistedSaleTotals` y el reparto de descuento global del carrito.
  - La propina, el domicilio (`delivery-settlement.ts`) y el redondeo de efectivo (`cash-rounding.ts`).
  - El tratamiento de cortesías y de la bolsa regalada (D-14).
- `quantity: number` entero en `lineTaxMinor`: sirve para compras por unidad, no para cantidades decimales (R5.06).

#### 46.3 Información que necesita la resolución [PROPUESTA]
- **Perfil del comprador en la fecha de la factura:** `loadTaxProfile(at)` existe (lote 3). Aporta régimen IVA, `incResponsible`, `isFranchise` y la actividad efectiva. Falta: agente retenedor, gran contribuyente y autorretenedor.
- **Perfil del proveedor congelado en la factura:** responsable de IVA o no, régimen SIMPLE, autorretenedor, obligado a facturar.
- **Naturaleza de la línea:** mercancía para reventa, materia prima, servicio, activo fijo, gasto o flete.
- **Destinación:** operaciones gravadas, exentas, excluidas o de uso común. Hay que guardarla por línea.
- **Actividad o establecimiento** al que se imputa (eaId, multiactividad).
- **Documento:** factura electrónica, documento soporte, DEE con adquirente identificado, tiquete POS. Solo los primeros soportan descontables (R15).
- **Vigencia:** la tarifa a la fecha de emisión (`rateAt`).
- **Periodo:** el periodo fiscal en que se toma el descontable [VALIDAR CONTADOR; el ET permite tomarlo en periodos posteriores con límites que no se han leído].

#### 46.4 Reglas de resolución (todas [VALIDAR CONTADOR])

```text
resolvePurchaseLineTax(buyer, supplier, doc, line) ->
  {deductibleMinor, nonRecoverableMinor, proportionalMinor?, reason}
  if doc.kind not in SUPPORTS_DEDUCTION: all nonRecoverable (reason DOC_NOT_SUPPORTING)  # R15
  if line.family == 'INC' or line.family == 'NONE': all nonRecoverable (INC no da descontable, 512-1)
  if buyer.regime == NO_RESPONSABLE_IVA: all nonRecoverable                               # R5: "es costo"
  if buyer.activity == RESTAURANT_INC and not buyer.isFranchise: all nonRecoverable        # caso 15 / B
  if line.destination == TAXED or EXEMPT: all deductible                                   # art. 488 (citado)
  if line.destination == EXCLUDED: all nonRecoverable
  if line.destination == COMMON_USE: prorate(periodTaxed+Exempt / periodTotal)             # art. 490: NO LEÍDO
  if line.kind == ASSET: decision D-P6 (descuento en renta, no IVA descontable)            # no leído
```

- **IVA no recuperable:** va al costo si la línea es inventario (`capitalizedMinor`) o al gasto si es un servicio o gasto.
- **INC pagado en compras:** costo (`01-legal.md:108,121`, R8/R9).
- **Proporcionalidad (actividades mixtas):**
  - El reparto entre gravadas y excluidas del periodo **no está investigado**. El art. 490 del ET no aparece en `01-legal.md`. Queda **PENDIENTE DE LECTURA Y VALIDACIÓN**.
  - Tampoco está decidido si el prorrateo se hace por periodo bimestral o cuatrimestral, ni si se ajusta al cierre.
  - Propuesta técnica: guardar `destination=COMMON_USE` y el IVA total como "por prorratear". Calcular el porcentaje al cierre del periodo y postear el reparto con un `ADJUSTMENT` del periodo.
- **Retenciones:**
  - Base, tarifa y umbral parametrizados por concepto y vigencia (UVT por año). Se aplican solo si el comprador es agente retenedor y el proveedor no es autorretenedor.
  - Valores ilustrativos: UVT 2026 = 52.374 (derivado de `01-legal.md`: 5 UVT = 261.870); compras ≥ 27 UVT = 1.414.098. **[VALIDAR CONTADOR]**: ninguna tarifa de retención practicada se ha leído en fuente oficial (DUR 1625 pendiente, `01-legal.md:376`).
- **Impuesto al costo o al gasto:**
  - Mercancía, materia prima o flete de mercancía → costo (1435).
  - Servicio o gasto → gasto (5xxx).
  - Activo → valor del activo (15xx).

#### 46.5 Por qué el IVA pagado no se descuenta del INC del restaurante
Según la investigación (`docs/audits/research/01-legal.md`):
- **Caso 15, `:345`:** "Para un restaurante bajo INC es incorrecto: el IVA de 11.400 no es descontable (512-1: el INC no da descontables; el servicio está excluido de IVA), así que es costo".
- **R2 (`:44`):** "El IVA pagado en compras no es descontable (art. 488) y va a costo o gasto".
- **R8 (`:108`):** el INC "constituye para el comprador un costo deducible" y "no genera impuestos descontables en el [IVA]".

**Síntesis:** el IVA descontable solo se resta del IVA **generado** por operaciones gravadas con IVA. El restaurante no genera IVA (servicio excluido, art. 426). Genera INC, que es otro tributo sin mecanismo de descuentos. No hay contra qué descontar.

**Estado:** R8 está VALIDADO-OFICIAL para 512-1. El texto literal del art. 488 no está transcrito en la investigación, así que hay que **confirmarlo con el contador**. La excepción es el restaurante **en franquicia**, que factura IVA (R4.06, `tax-profile.ts:49`): sí podría descontar si es responsable de IVA [VALIDAR].

### 47. Integración contable futura

#### 47.1 Cuentas y conceptos

| Concepto [PROPUESTA salvo indicación] | Cuenta por defecto | ¿Existe la cuenta? | Validación |
|---|---|---|---|
| `INVENTORY` | 1435 | Sí (`chart.ts:62`), sin concepto | Proteger |
| `COST_OF_SALES` | 6135 | Sí (`chart.ts:77`), sin concepto | — |
| `ACCOUNTS_PAYABLE` | 2205 | Sí, con concepto (`chart.ts:37,63`) | Hoy nada la acredita |
| `SUPPLIER_ADVANCES` | 1330 | Sí, con concepto (R7.02) | — |
| `TAX_RECEIVABLE_VAT` (IVA descontable) | Subcuenta de 2408 (p. ej. 240810) **o** la misma 2408 con naturaleza débito | **No** (2408 única, `chart.ts:66`) | [VALIDAR CONTADOR] D-P2 |
| `GOODS_RECEIVED_NOT_INVOICED` | Subcuenta de 2205 (p. ej. 220510) | **No** | [VALIDAR] |
| `WITHHOLDING_INCOME_PAYABLE` (retefuente practicada) | 2365 | **No** | [VALIDAR] |
| `WITHHOLDING_VAT_PAYABLE` (ReteIVA practicada) | 2367 | **No** | [VALIDAR] |
| `WITHHOLDING_ICA_PAYABLE` | 2368 | **No** | [VALIDAR] |
| `RAW_MATERIALS` | 1405 | **No** | Opcional (R7.05) [VALIDAR] |
| `FIXED_ASSETS` | 15xx (p. ej. 1524) | **No** | [VALIDAR] D-P6 |
| `FINANCIAL_INCOME` (pronto pago) | 4210 | **No** | [VALIDAR] D-P12 |
| `INVENTORY_LOSSES` (mermas o vencidos) | 5xxx | **No** | [VALIDAR] |
| `OPERATING_EXPENSES` | 5195 | Sí | Hoy todo el gasto va a 5195 (ACC-6) |
| Apertura de inventario | 3605 u otra | 3605 sí (`chart.ts:72`) | [VALIDAR] |

**Cómo no construir un sistema contable paralelo:**
1. Añadir los conceptos a `CONCEPTS` y `DEFAULT_MAPPINGS` (`chart.ts:16-43,85-107`) y las cuentas faltantes a `DEFAULT_ACCOUNTS`. Las tiendas existentes las reciben con el `ensure` de la siembra; hay que verificar que el seed sea aditivo para tenants con plan de cuentas ya creado.
2. Las reglas son funciones puras en `posting-rules.ts` (`purchaseReceiptEntry`, `supplierInvoiceEntry`, `supplierCreditNoteEntry`, `supplierPaymentEntry`, `advanceApplicationEntry`, `saleCostEntry`, `refundCostEntry`, `inventoryAdjustmentEntry`). Todas pasan por `normalizeDraft` (`journal.ts:56-71`: balanceado, sin negativos y con al menos dos líneas).
3. `SOURCE_TYPES` (`journal.ts:4-13`): añadir `PURCHASE_RECEIPT`, `SUPPLIER_INVOICE`, `SUPPLIER_CREDIT_NOTE`, `PURCHASE_RETURN`, `SUPPLIER_PAYMENT`, `ADVANCE_APPLICATION`, `SALE_COST`, `REFUND_COST`, `INVENTORY_VALUATION`. La columna `sourceType` es `VARCHAR(40)` sin CHECK (`accounting-schema.ts:45`), así que no hace falta migración de la columna.
4. El tercero en la línea: `LineDimensions.thirdPartyId` y una columna `"thirdPartyId"` en `journal_entry_lines`. El DDL vive en `ensureAccountingSchema` (`accounting-schema.ts:53-63`), no en umzug: la columna nueva exige un `ALTER` idempotente en ese mismo `ensure`, más una prueba en SQLite y PG.
5. `PROTECTED_CONCEPTS`: añadir `INVENTORY`, `TAX_RECEIVABLE_VAT`, `GOODS_RECEIVED_NOT_INVOICED` y las retenciones. La validación de tipo de `updateAccountingMapping` (`accounting-mappings.ts:56-59`) ya impide mapear un pasivo a gasto.
6. Los reversos usan `reverseEntry` (`ledger.ts:150-…`). Conservan las cuentas originales aunque el mapeo haya cambiado.

#### 47.2 Asientos ilustrativos [PROPUESTA; cuentas por defecto; VALIDAR CONTADOR]
Cifras del escenario indicado entre paréntesis (§50).

| # | Operación | Débito | Crédito |
|---|---|---|---|
| 1 | Compra de contado, responsable de IVA (A) | 1435 60.000 · 2408d 11.400 | 1105 71.400 |
| 2 | Compra a crédito (A) | 1435 60.000 · 2408d 11.400 | 2205 71.400 |
| 3 | Compra con IVA no recuperable, restaurante INC (B) | 1435 71.400 | 2205 71.400 |
| 4 | Servicio gravado, responsable de IVA (Q) | 5195 200.000 · 2408d 38.000 | 2205 238.000 |
| 5 | Activo fijo (R) [D-P6] | 15xx 3.000.000 · (IVA: ¿activo o descuento en renta?) 570.000 | 2205 3.570.000 |
| 6 | Compra con retención en la fuente (I) | 1435 2.000.000 · 2408d 380.000 | 2205 2.330.000 · 2365 50.000 |
| 7 | Anticipo en efectivo (P; existe: R7.02) | 1330 500.000 | 1105 500.000 |
| 8 | Aplicación del anticipo a la factura (P) | 2205 500.000 | 1330 500.000 |
| 9 | Abono parcial (D) | 2205 500.000 | 1110 500.000 |
| 10 | Pago total del saldo (D) | 2205 690.000 | 1110 690.000 |
| 11 | Devolución a proveedor (F) | 2205 14.280 | 1435 12.000 · 2408d 2.280 |
| 12 | Nota crédito por rebaja, 50 % vendido (O) | 2205 3.570 | 1435 1.500 · 6135 1.500 · 2408d 570 |
| 13 | Reembolso del proveedor en dinero tras la nota crédito | 1110 x | 2205 x (cancela el saldo deudor) |
| 14 | Recepción sin factura (K) | 1435 10.000 | 220510 10.000 |
| 15 | Factura posterior con mayor costo, 4 de 10 vendidas (K) | 220510 10.000 · 1435 600 · 6135 400 · 2408d 2.090 | 2205 13.090 |
| 16 | Costo de venta (A) | 6135 60.000 | 1435 60.000 |
| 17 | Reverso de costo por devolución de cliente (M) | 1435 300 | 6135 300 |
| 18 | Merma o vencido valorado | 5xxx x | 1435 x |
| 19 | Ajuste de conteo físico positivo (sobrante) | 1435 x | 4295 / 5xxx x [VALIDAR] |

`2408d` = débito a la cuenta o subcuenta de IVA descontable (D-P2).

```mermaid
flowchart LR
  classDef existe fill:#d4edda,stroke:#2e7d32,color:#000
  classDef extender fill:#fff3cd,stroke:#b8860b,color:#000
  classDef nuevo fill:#d6e4ff,stroke:#1f4fbf,color:#000
  F["Facts puros: ReceiptFacts, InvoiceFacts, PaymentFacts, SaleCostFacts"]:::nuevo --> R["posting-rules.ts: reglas nuevas"]:::extender
  R --> N["normalizeDraft: balance, sin negativos"]:::existe
  N --> P["ledger.postEntry: idempotencia sourceType+sourceId+requestHash"]:::existe
  P --> M["resolveAccounts: concepto a cuenta por tenant"]:::existe
  M --> J["journal_entries / journal_entry_lines + thirdPartyId"]:::extender
  J --> TB["trialBalance / P&G / auxiliar fiscal"]:::extender
```

### 48. CxP y pagos

#### 48.1 Distinciones obligatorias

| Hecho | Documento | Mueve stock | Mueve dinero | Asiento | Toca el P&G |
|---|---|---|---|---|---|
| Compra (compromiso) | OC | No | No | No | No |
| Recepción | Recepción | Sí (+) | No | Dr 1435 / Cr puente | No |
| Deuda | Factura | No | No | Dr puente/1435 + IVA / Cr 2205 | No, salvo servicio o gasto |
| Pago | Pago | No | Sí (−) | Dr 2205 / Cr 1105 o 1110 | No |
| Gasto | Factura de servicio o gasto de caja | No | Según el caso | Dr 5xxx | Sí (gasto) |
| Costo de venta | Venta | Sí (−) | No | Dr 6135 / Cr 1435 | Sí (costo) |

"Compras del periodo" **no es** costo de venta (§49).

#### 48.2 Integración con la caja [PROPUESTA sobre lo existente]
- **Pago en efectivo desde el turno:** se reutiliza `CashOperations.move` con `type='SUPPLIER_PAYMENT'` (`cash-operations.ts:75-77`), con un nuevo `accountingConcept='ACCOUNTS_PAYABLE'` y una referencia obligatoria al `supplierPaymentId`. Requiere:
  - una migración que amplíe el CHECK de `cash_movements.accountingConcept` (`cash-schema.ts:31`) de forma aditiva;
  - ampliar `SUPPLIER_PAYMENT_CONCEPTS` (`posting-rules.ts:249`);
  - que `cashMovementEntry` acredite a 2205 con el `thirdPartyId`.

  **Alternativa recomendada:** que el documento `supplier_payments` sea el dueño del asiento (`sourceType=SUPPLIER_PAYMENT`, `sourceId=paymentId`) y que el movimiento de caja lleve un vínculo a ese documento para que `cashMovementEntry` devuelva `null`. Hoy `paymentId` es exclusivo de `SALE_CASH`/`REFUND_CASH` por un CHECK (`cash-schema.ts:17`, cláusula 43-44), así que haría falta una columna nueva `supplierPaymentId` y un CHECK análogo al de `DELIVERY_PAYOUT`. **Una sola de las dos rutas genera el asiento, nunca ambas.**
- **Pagos por banco o transferencia:** no pasan por la sesión de caja. `supplier_payments.method=BANK` con asiento Dr 2205 / Cr 1110. `COLLECTION_*` es para cobros; el pago usa el concepto `BANK` (hoy sin concepto: añadir `BANK_ACCOUNT` → 1110 [PROPUESTA]).
- **Vencimientos:** `supplier_invoices.dueAt`, antigüedad 0-30/31-60/61-90/>90, alerta.
- **Abonos:** un pago se aplica a N facturas mediante `payment_applications`. El total aplicado debe ser ≤ al monto del pago, y el aplicado por factura ≤ a su saldo. El excedente queda como anticipo (1330) del tercero.
- **Anticipos:** el `SUPPLIER_PAYMENT` con `SUPPLIER_ADVANCES` existente deberá llevar `thirdPartyId`. Los anticipos históricos sin tercero se listan en un reporte "anticipos sin tercero" para asignarlos a mano (con un asiento `ADJUSTMENT` de reclasificación entre terceros si el contador lo pide).
- **Conciliación:** Σ saldos de facturas abiertas por tercero − Σ anticipos sin aplicar = saldo 2205 − saldo 1330, por `thirdPartyId` en las líneas.

```mermaid
stateDiagram-v2
  [*] --> Registrada: factura POSTED (Cr 2205)
  Registrada --> ParcialmentePagada: abono (Dr 2205)
  ParcialmentePagada --> ParcialmentePagada: abono
  Registrada --> Pagada: pago total
  ParcialmentePagada --> Pagada: saldo = 0
  Registrada --> Anulada: reverso (reverseEntry) sin pagos aplicados
  Pagada --> ConNotaCredito: nota crédito → saldo a favor
  ConNotaCredito --> Pagada: reembolso o aplicación a otra factura
  Registrada --> Vencida: dueAt < hoy y saldo > 0
  Vencida --> ParcialmentePagada: abono
  Vencida --> Pagada: pago total
```

#### 48.3 Prevenir pagos duplicados y el doble reconocimiento
1. **Idempotencia de la petición:** `idempotencyKey` UNIQUE + `requestHash` en `supplier_payments`, `supplier_invoices` y `goods_receipts` (mismo patrón que `cash-operations.ts:30-31`: si la clave existe con otro hash → error y sin escritura).
2. **Idempotencia del diario:** `UNIQUE(idStore, sourceType, sourceId)` (`accounting-schema.ts:52`). `postEntry` devuelve `replayed:true` con el mismo hash, o `ACCOUNTING_IDEMPOTENCY_CONFLICT` si el contenido difiere (`ledger.ts:134-139`). El `sourceId` es **el id del documento**, nunca un UUID aleatorio por llamada (lección RT-02-02: `sourceId` determinista).
3. **Factura duplicada:** `UNIQUE(idStore, thirdPartyId, prefix, number)` y el CUFE único cuando exista.
4. **Sobrepago:** lock de la factura (`FOR UPDATE` en PG) al aplicar. Invariante `Σ aplicaciones ≤ total factura − notas crédito`.
5. **Doble reconocimiento:**
   - **Una sola regla por hecho:** la recepción reconoce el inventario; la factura reconoce la deuda y el IVA contra la cuenta puente. **Nunca Dr 1435 en ambas.**
   - El anticipo se reconoce en 1330 una vez y se **aplica**: Dr 2205 / Cr 1330 (no se vuelve a pagar).
   - El `SUPPLIER_PAYMENT` como gasto (5195) **no** puede luego aplicarse a una factura. Si el usuario quiere ligarlo, hace falta reclasificar con `ADJUSTMENT` (Dr 2205 / Cr 5195), y eso solo es válido en el mismo periodo [VALIDAR].
6. **Concurrencia:** el orden de locks debe ser el mismo en todos los casos de uso: OC → factura → capa de valoración (por unidad ordenada por id) → mapeos (`lockStoreMappings`) → contador del diario. El diario ya impone mapeo → contador (`ledger.ts:65-74`). Un orden distinto provoca deadlocks en PG (H4 del lote 5).

### 49. Impacto en reportes y P&G

| Reporte / archivo | Acción |
|---|---|
| `reports/application/data/report-data.helpers.ts:522-562` `buildProfitAndLoss` | **Extender:** hoy `costRecorded` es verdadero con **cualquier** movimiento COST (`:542`). Con costo parcial el P&G se mostraría como completo. Añadir una razón `incompleteReasons` "ventas sin costo (n)" y "costos provisionales (n)", calculadas desde `product_models_sold.costSource` del periodo |
| `reports/application/data/profit-and-loss.ts` `loadProfitAndLoss` | **Extender:** pasarle el conteo de líneas vendidas sin costo o provisionales del periodo. Sin cambiar el origen (balance de comprobación) |
| `front-admin-storev2/src/container/finance/accounting/ProfitTab.tsx` | **Extender:** mostrar las razones nuevas; rótulo "Utilidad bruta" solo con el costo completo (D-15 sigue pendiente) |
| `reports/domain/catalog/report-catalog.ts:297` `purchases.list` (`PENDING_NO_MODEL`) | **Activar** con `supplier_invoices` |
| `report-catalog.ts` `expenses.list`, `billing.invoices` | Mantener deshabilitados (fuera de alcance) |
| `taxes/infrastructure/tax-report.query.ts` + `taxes/domain/tax-report.ts` | **Extender:** sección "IVA descontable" (por tarifa, desde `supplier_invoice_lines`), "IVA no recuperable (informativo)", neto = generado − descontable. Conciliación contra la subcuenta de descontable (mismo patrón que `TAX_PAYABLE_FAMILIES`, `tax-report.ts:104-110`). Sigue siendo **auxiliar**, no declaración (RPT-11) |
| Admin `finance/taxes` | **Extender:** columnas descontable y neto |
| `report-data.service.ts:381-400` (ventas por producto) | **Extender:** margen = base − costo congelado; nunca con el impuesto incluido (INV-10) |
| `stockReconciliation` | **Extender:** valor de la valoración = saldo 1435 |
| Nuevos | Compras del periodo, CxP por antigüedad, kardex valorado, IVA descontable por proveedor, anticipos por tercero, recepciones sin factura |

**No confundir:** compras del periodo (Σ facturas) ≠ CMV (Σ costo de lo vendido). Un supermercado que compra 1.000.000 y vende mercancía con costo 600.000 tiene CMV 600.000 y 400.000 más en inventario. El P&G **solo** usa 6135.

### 50. Escenarios de aceptación

Supuestos comunes: tarifas vigentes del catálogo (IVA 19 %, INC 8 %); compras con factura electrónica de proveedor responsable de IVA, salvo que se indique otra cosa; promedio ponderado móvil; cuentas por defecto de §47.1. **Todo tratamiento tributario o contable está [VALIDAR CONTADOR].** Las cifras se calcularon aparte con aritmética decimal exacta.

**A. Supermercado responsable de IVA (caso 15 del brief)**
- **Datos:** compra 10 u, base 60.000 + IVA 11.400 = 71.400. Venta de las 10 u: base 100.000 + IVA 19.000 = 119.000.
- **Asientos:** compra (Dr 1435 60.000, Dr 2408d 11.400 / Cr 2205 71.400); venta (Dr 1105 119.000 / Cr 4135 100.000, Cr 2408 19.000); CMV (Dr 6135 60.000 / Cr 1435 60.000).
- **Esperado:** utilidad bruta 100.000 − 60.000 = **40.000**; IVA generado 19.000 − descontable 11.400 = **7.600**; 1435 = 0. Diferencia de caja (antes de pagar al proveedor): 119.000.

**B. Restaurante responsable de INC**
- **Datos:** compra de insumos base 60.000 + IVA 11.400 = 71.400 (IVA no descontable). Venta 108.000 = base 100.000 + INC 8.000.
- **Asientos:** compra (Dr 1435 71.400 / Cr 2205 71.400); venta (Dr 1105 108.000 / Cr 4135 100.000, Cr 2495 8.000); CMV (Dr 6135 71.400 / Cr 1435 71.400).
- **Esperado:** margen **28.600**; INC por pagar 8.000; IVA descontable **0**.
- **Prueba negativa:** el sistema no debe crear un 2408d.

**C. Promedio ponderado**
- **Datos:** entra 10 u a 100 (valor 1.000) y 10 u a 200 (valor 2.000) → 20 u, valor 3.000, promedio **150**. Se venden 5.
- **Esperado:** CMV = 3.000 × 5 / 20 = **750** (Dr 6135 750 / Cr 1435 750). Quedan **15 u por 2.250**.

**D. Compra a crédito con abono**
- **Datos:** factura base 1.000.000 + IVA 190.000 = **1.190.000** a crédito; abono 500.000.
- **Asientos:** Dr 1435 1.000.000, Dr 2408d 190.000 / Cr 2205 1.190.000; abono Dr 2205 500.000 / Cr 1110 500.000.
- **Esperado:** saldo de la factura y de 2205 del tercero **690.000**; estado ParcialmentePagada.

**E. Recepción parcial**
- **Datos:** OC de 100 u a 1.000. Primera recepción de **60** (Dr 1435 60.000 / Cr 220510 60.000); segunda de **40** (Dr 1435 40.000 / Cr 220510 40.000). Factura única base 100.000 + IVA 19.000 (Dr 220510 100.000, Dr 2408d 19.000 / Cr 2205 119.000).
- **Esperado:** stock +100; 220510 = 0; `qtyReceived=100`, OC RECEIVED.
- **Prueba negativa:** una tercera recepción de 1 u se rechaza sin tolerancia; repetir la segunda con la misma `idempotencyKey` no duplica.

**F. Devolución a proveedor**
- **Datos:** sobre una compra de 10 u a 6.000 (60.000 + 11.400), se devuelven 2 u. Base 12.000, IVA 2.280, nota crédito 14.280.
- **Asiento:** Dr 2205 14.280 / Cr 1435 12.000, Cr 2408d 2.280.
- **Esperado:** stock −2 (`PURCHASE_RETURN`); valoración 8 u por 48.000.

**G. Descuentos**
- **Incondicionado en factura:** lista 100.000, 10 %. Base 90.000, IVA 17.100, total 107.100; costo capitalizado 90.000.
- **Condicionado por pronto pago (2 % del total):** 2.142. Pago Dr 2205 107.100 / Cr 1110 104.958, Cr 4210 2.142.
- **[VALIDAR]:** si el descuento condicionado afecta el IVA descontable o es ingreso financiero (D-P12). Los descuentos condicionados no reducen la base del IVA en ventas (art. 454, `01-legal.md` R7).

**H. Flete**
- **Datos:** 20 u por base 100.000 + IVA 19.000; flete 10.000 sin IVA (supuesto; tratamiento del flete [VALIDAR]).
- **Esperado:** valor capitalizado 110.000; costo unitario **5.500**.
- **Asiento:** Dr 1435 110.000, Dr 2408d 19.000 / Cr 2205 119.000 (proveedor), Cr 2205 10.000 (transportador, otro tercero).

**I. Retención en la fuente (comprador agente retenedor, supuesto)**
- **Datos:** compra base 2.000.000 (≥ 27 UVT = 1.414.098) + IVA 380.000. Retefuente ilustrativa 2,5 % = 50.000.
- **Asiento:** Dr 1435 2.000.000, Dr 2408d 380.000 / Cr 2205 2.330.000, Cr 2365 50.000. Pago neto **2.330.000**.
- **[VALIDAR]:** base, tarifa, umbral y la condición de agente retenedor.

**J. IVA de uso común (actividad mixta)**
- **Datos:** arriendo base 1.000.000 + IVA 190.000; ventas del periodo 70 % gravadas, 30 % excluidas.
- **Esperado:** descontable 133.000; no recuperable **57.000** a gasto.
- **Asiento:** Dr 5195 1.057.000, Dr 2408d 133.000 / Cr 2205 1.190.000.
- **[PENDIENTE DE LECTURA]:** art. 490 ET y el periodo de cálculo.

**K. Costo provisional y factura posterior**
- **Datos:** se reciben 10 u a 1.000 provisional (Dr 1435 10.000 / Cr 220510 10.000). Se venden 4 con costo 4.000. Llega la factura: 10 u a 1.100 = 11.000 + IVA 2.090.
- **Δ = 1.000:** 600 a inventario (6 u en stock) y 400 a costo.
- **Asiento:** Dr 220510 10.000, Dr 1435 600, Dr 6135 400, Dr 2408d 2.090 / Cr 2205 **13.090**.
- **Esperado:** 6 u por 6.600 (promedio 1.100). La venta original conserva `unitCostMinor` 1.000 y `costSource=PROVISIONAL`.

**L. Receta (restaurante INC; requiere R7.05 y unidades enteras en gramos por R5.06)**
- **Datos:** hamburguesa = 1 pan (800) + 150 g de carne (30.000/kg → 4.500) + 20 g de queso (40.000/kg → 800). Costo **6.100**. Venta 21.600 con INC incluido → base 20.000 + INC 1.600.
- **Esperado:** margen **13.900**; CMV Dr 6135 6.100 / Cr 1435 (o 1405) 6.100. El kardex descuenta los insumos, no el producto terminado.

**M. Devolución de cliente tras un cambio de costo**
- **Datos:** sigue C (15 u, 2.250). Entran 5 u a 250 → 20 u, 3.500, promedio 175. El cliente devuelve 2 u de la venta de C (costo congelado 150).
- **Asiento:** Dr 1435 **300** / Cr 6135 300 (no 350).
- **Esperado:** 22 u, valor **3.800**; el promedio mostrado ≈ 172,73 es solo informativo (el valor exacto se conserva).

**N. Varios proveedores del mismo producto**
- **Datos:** X vende 10 u a 1.000 (10.000 + 1.900 = 11.900) e Y vende 10 u a 1.200 (12.000 + 2.280 = 14.280).
- **Esperado:** promedio 1.100. CxP por tercero: X 11.900, Y 14.280. El 2205 total (26.180) cuadra con Σ por `thirdPartyId`.

**O. Nota crédito por rebaja sin devolución**
- **Datos:** sobre la compra de A (base 60.000), el proveedor rebaja 5 %: 3.000 + IVA 570 = 3.570, con el 50 % de las unidades ya vendidas.
- **Asiento:** Dr 2205 3.570 / Cr 1435 1.500, Cr 6135 1.500, Cr 2408d 570.

**P. Anticipo aplicado (enlaza con D)**
- **Datos:** anticipo en efectivo 500.000 (existe hoy: `SUPPLIER_PAYMENT` + `SUPPLIER_ADVANCES`, Dr 1330 / Cr 1105). Factura 1.190.000. Aplicación Dr 2205 500.000 / Cr 1330 500.000.
- **Esperado:** saldo **690.000**; 1330 del tercero = 0.

**Q. Servicio gravado:** mantenimiento 200.000 + IVA 38.000. Asiento: Dr 5195 200.000, Dr 2408d 38.000 / Cr 2205 238.000. No toca el inventario.

**R. Activo fijo:** nevera 3.000.000 + IVA 570.000 → Cr 2205 3.570.000. El tratamiento del IVA (mayor valor del activo o descuento en renta) queda en D-P6 [VALIDAR]. No es inventario ni costo de venta.

**Invariantes para todos los escenarios** (pruebas de propiedad, §51 fase 15):
- Asientos balanceados.
- Valor de la valoración = saldo 1435.
- `stock = Σ delta`.
- Σ CMV de las ventas + valor final = valor inicial + entradas − otras salidas.
- Saldo 2205 por tercero = facturas − notas − aplicaciones.
- Reintentar con la misma clave no cambia nada.
- Reverso total = estado inicial.

## Parte XIV — Roadmap de continuidad

### 51. Roadmap

#### 51.0 Defectos previos (resolver antes de escribir una línea del módulo)

| ID | Qué | Por qué bloquea | Quién | Evidencia |
|---|---|---|---|---|
| P-1 | Commitear y **publicar** `exact-cart-totals@16.0.0` (con `allocate`/`quantize`/`lineTaxMinor` exportados si se van a usar), regenerar los locks de back, pkg-hook y admin, y quitar el alias del admin (`next.config.mjs:139`, `jest.config.ts:17`, `tsconfig.json:28`) | `npm ci` falla con ETARGET (en npm solo está la 15.0.0); el módulo de compras necesita primitivas del motor; sin publicar, cualquier export nuevo obliga a reenlazar | Propietario (autoriza) | `POS-PRODUCTION-READINESS.md` §0.2; contexto del orquestador |
| P-2 | Sacar `.env` del índice y del historial; **rotar secretos** | `.env` del back está en stage (`git status`: `M  .env`) y aparece en **51 commits** del historial; el push del back está bloqueado | Propietario | `git log --oneline -- .env \| wc -l` = 51; checklist, lote 5 |
| P-3 | Commitear el trabajo de la auditoría (171 rutas modificadas o sin seguimiento, 114 en stage por un `git add` ajeno) en commits revisados, **sin `.env`** | Todo lo hecho desde `e92faea` está sin commitear; un módulo nuevo encima multiplica el riesgo de perderlo o mezclarlo | Propietario + Codex | `git status --short` |
| P-4 | Verificación en PostgreSQL: correr la suite (workflow Postgres N27, nunca ejecutado), incluidas la concurrencia del diario (`lockStoreMappings`), los índices UNIQUE parciales, la FK RESTRICT de 171000 y las migraciones 150000/160000/165000/170000/210000 | Todo está probado solo en SQLite; compras y CxP añaden locks y deadlocks posibles | Codex (necesita PG o Docker) | `FINANCIAL-RED-TEAM-REPORT.md` §20.6 |
| P-5 | Cerrar la carrera del restock de extras (`product-extra.resolver.ts:204`) | La recepción de extras reutilizaría ese camino | Codex | Red team §20.5 |
| P-6 | Decisiones contables mínimas del módulo: D-P2, D-P3, D-P4, D-P7, D-P8 (§53) | Sin ellas no hay cuentas ni método de costo | Contador y propietario | §53 |
| P-7 | Decidir R5.06 (cantidades decimales) **solo si** se quiere materia prima por peso en la v1 | Recetas y granel | Propietario | checklist:109 |

#### 51.1 Fases

Cada fase indica: Objetivo · Dependencias · Módulos · Archivos de referencia · Migraciones · Contratos · Reglas · Invariantes · Riesgos · Pruebas · Aceptación.

**Fase 1 — Fundamentos contables y de valoración**
- **Objetivo:** conceptos, `SOURCE_TYPES`, tercero en la línea y columnas de costo, sin ningún flujo nuevo todavía.
- **Dependencias:** P-1…P-4 y D-P2.
- **Módulos:** `accounting`, `stock`.
- **Archivos:** `accounting/domain/chart.ts`, `journal.ts`, `posting-rules.ts`, `application/accounting-mappings.ts:30-34`, `infrastructure/accounting-schema.ts:53-63`; `stock/.../sequelize-stock-history.model.ts`.
- **Migraciones:** columnas `stock_history.unitCostMinor/valueDeltaMinor/sourceDocType/sourceDocId` (aditivas, nullable); `journal_entry_lines.thirdPartyId` (en `ensureAccountingSchema`, idempotente); tabla `inventory_cost_layers`.
- **Contratos:** ninguno público.
- **Reglas:** `INVENTORY`, `TAX_RECEIVABLE_VAT` y `GOODS_RECEIVED_NOT_INVOICED` protegidos.
- **Invariantes:** los asientos existentes no cambian de hash. Un replay de `saleCollectionEntry` da `replayed:true`.
- **Riesgos:** una siembra no aditiva para tenants existentes; una migración que aborte por datos (N29/N30).
- **Pruebas:** `posting-rules` puras; DDL en SQLite y PG; `schema.test.ts`.
- **Aceptación:** las suites actuales siguen verdes; el plan de cuentas de un tenant viejo gana las cuentas nuevas sin tocar las existentes.

**Fase 2 — Terceros (proveedores)**
- **Objetivo:** CRUD de terceros con responsabilidades versionadas.
- **Dependencias:** fase 1 y D-P1.
- **Módulos:** `third_parties` (nuevo), `operation-policies`, pkg-hook (reemplazar el `useProviders` muerto), admin.
- **Archivos:** patrón de `merchant_legal` y `store_tax_profile_versions`; legacy `ThirdPartiesModel.js` (solo referencia de campos).
- **Migraciones:** `third_parties`, `third_party_tax_profiles`.
- **Contratos:** `thirdParties(search)`, `createThirdParty`, `updateThirdParty`, `scheduleThirdPartyTaxProfile`.
- **Reglas:** documento único por tenant; validación del DV del NIT; permisos `purchases.read/update` o equivalentes nuevos en el catálogo RBAC (decidir el nombre).
- **Invariantes:** el perfil vigente en la fecha X es único.
- **Riesgos:** borrar físicamente terceros con documentos. Usar solo archivado.
- **Pruebas:** unitarias de DV; integración multi-tenant; permisos.
- **Aceptación:** NIT duplicado rechazado; el perfil a la fecha X devuelve la versión correcta.

**Fase 3 — Compras: OC y producto-proveedor**
- **Objetivo:** OC con estados y `supplier_products`.
- **Dependencias:** fase 2.
- **Módulos:** `purchases`.
- **Migraciones:** `purchase_orders`, `purchase_order_lines`, `supplier_products`.
- **Contratos:** `createPurchaseOrder`, `approvePurchaseOrder`, `cancelPurchaseOrder`, `purchaseOrders`.
- **Reglas:** la OC no mueve stock, dinero ni diario; montos con `minor()`.
- **Invariantes:** `qtyReceived ≤ qtyOrdered + tolerancia`.
- **Riesgos:** usar `lastCostMinor` como costo contable.
- **Pruebas:** máquina de estados; idempotencia.
- **Aceptación:** una OC aprobada se ve sin efectos contables.

**Fase 4 — Recepciones**
- **Objetivo:** entrada valorada única (§44.2), parcial y provisional.
- **Dependencias:** fases 1 y 3, P-5.
- **Módulos:** `purchases`, `stock`, `inventory_valuation`, `accounting`.
- **Archivos:** `stock/service/index.ts:210-229`, `stock-reconciliation-sql.ts`, `stock-movement.ts:41-55`.
- **Migraciones:** `goods_receipts`, `goods_receipt_lines`.
- **Contratos:** `receiveGoods(input{idempotencyKey, purchaseOrderId?, thirdPartyId, lines[]})`, `reverseGoodsReceipt`.
- **Reglas:** una sola función de entrada valorada; Dr 1435 / Cr 220510.
- **Invariantes:** `stock = Σ delta`; valoración = 1435; Σ recepciones = Σ RESTOCK con `reason PURCHASE_RECEIPT`.
- **Riesgos:** una sexta ruta de RESTOCK; locks fuera de orden.
- **Pruebas:** escenario E; reintento; concurrencia (dos recepciones de la misma unidad) en SQLite **y** PG.
- **Aceptación:** E pasa; `stockReconciliation` = 0.

**Fase 5 — Facturas de proveedor**
- **Objetivo:** reconocer la deuda contra la recepción o directamente.
- **Dependencias:** fase 4.
- **Módulos:** `purchases`, `accounting`.
- **Migraciones:** `supplier_invoices`, `supplier_invoice_lines`.
- **Contratos:** `registerSupplierInvoice`, `reverseSupplierInvoice`, `supplierInvoices`.
- **Reglas:** único `(thirdPartyId, prefix, number)`; perfil del proveedor congelado; tolerancia de redondeo del impuesto facturado.
- **Invariantes:** 220510 = recepciones − facturas emparejadas.
- **Riesgos:** doble Dr 1435 (recepción + factura).
- **Pruebas:** A, D y K; factura duplicada.
- **Aceptación:** A y D cuadran; K reparte 600/400.

**Fase 6 — Tributación de compras**
- **Objetivo:** `resolvePurchaseLineTax` puro (§46.4), con IVA descontable, no recuperable y retenciones parametrizadas y apagadas por defecto.
- **Dependencias:** fase 5; D-P2, D-P4, D-P5 y D-P6.
- **Módulos:** `taxes`, `purchases`, motor (exports).
- **Archivos:** `tax-catalog.ts:35-45`, `tax-profile.ts:19-60`, `load-tax-profile.ts:83`.
- **Migraciones:** `supplier_invoice_withholdings`; configuración de retenciones por tienda.
- **Contratos:** `purchaseTaxPreview`.
- **Reglas:** §46.4; nada de cálculos en el front (solo previsualiza).
- **Invariantes:** deducible + no recuperable = impuesto facturado.
- **Riesgos:** usar `deductible` del catálogo como respuesta final; retener sin ser agente.
- **Pruebas:** A frente a B (mismo documento, distinto comprador); I; J (marcado `todo` hasta validar el art. 490).
- **Aceptación:** B nunca genera 2408d; con las retenciones apagadas, I no retiene.

**Fase 7 — Valoración (promedio)**
- **Objetivo:** `receive`/`issue` (§45.8) con apertura valorada.
- **Dependencias:** fases 4 y 5; D-P3, D-P7 y D-P8.
- **Módulos:** `inventory_valuation`.
- **Contratos:** `openInventoryValuation`, `inventoryValuation(unit)`.
- **Reglas:** `valueMinor` NULL = sin costo; nunca inventar.
- **Invariantes:** valor ≥ 0; si `qtyOnHand = 0`, `valueMinor = 0`.
- **Riesgos:** stock negativo; extras.
- **Pruebas:** C y M; propiedad: Σ salidas + final = inicial + entradas.
- **Aceptación:** C da 750/2.250 exactos.

**Fase 8 — CxP**
- **Objetivo:** saldos por factura y tercero, vencimientos y antigüedad.
- **Dependencias:** fase 5.
- **Módulos:** `accounts_payable`.
- **Contratos:** `payables(thirdPartyId?, asOf)`, `payablesAging`.
- **Reglas:** saldo derivado de las aplicaciones y conciliado con 2205.
- **Invariantes:** Σ por tercero = 2205 − 1330 por `thirdPartyId`.
- **Riesgos:** saldos calculados fuera del diario.
- **Pruebas:** N.
- **Aceptación:** el reporte cuadra con el balance de comprobación.

**Fase 9 — Pagos y anticipos**
- **Objetivo:** pago en efectivo (caja) o por banco, abonos y aplicación de anticipos.
- **Dependencias:** fase 8.
- **Módulos:** `accounts_payable`, `cash_management`, `accounting`.
- **Archivos:** `cash-operations.ts:28-45,75-77`, `cash-schema.ts:17,31`, `posting-rules.ts:249,256-318`, admin `finance/cash/index.tsx:264-272`.
- **Migraciones:** `supplier_payments`, `payment_applications`; ampliar el CHECK de `cash_movements` (aditivo, §48.2).
- **Contratos:** `paySupplier`, `applySupplierAdvance`.
- **Reglas:** §48.3; un solo generador del asiento.
- **Invariantes:** aplicado ≤ saldo; idempotencia.
- **Riesgos:** doble asiento (caja + pago); romper el `SUPPLIER_PAYMENT` gasto o anticipo existente (R7.02).
- **Pruebas:** D y P; doble clic; reintento con otro hash; pago concurrente sobre la misma factura en PG.
- **Aceptación:** D → 690.000; P → 1330 = 0.

**Fase 10 — Devoluciones y notas crédito de proveedor**
- **Objetivo:** `PURCHASE_RETURN` y notas crédito con o sin devolución física.
- **Dependencias:** fases 7 y 9; decisión §45.6.
- **Contratos:** `returnToSupplier`, `registerSupplierCreditNote`.
- **Reglas:** no devolver más de lo recibido menos lo ya devuelto; respetar las reservas.
- **Pruebas:** F y O.
- **Aceptación:** F y O cuadran; stock y valoración conciliados.

**Fase 11 — Costo de venta**
- **Objetivo:** congelar el costo al vender, postear `SALE_COST` y revertir con `REFUND_COST`.
- **Dependencias:** fase 7.
- **Módulos:** `status_order` (`register-sale.usecase.ts:251-252`), `sales_refunds` (`sequelize-sale-refunds.repository.ts:236-248`), `sales_cancellations`, `accounting`.
- **Migraciones:** `product_models_sold.unitCostMinor`, `costSource` (+ extras vendidos).
- **Contratos:** solo lectura (`costSource` en la vista de la venta).
- **Reglas:** asiento separado del cobro; costo congelado inmutable.
- **Invariantes:** los hashes de `SALE_PAYMENT` no cambian; Σ `REFUND_COST` ≤ `SALE_COST`.
- **Riesgos:** romper el registro de ventas (RT-08-01: probar con payloads reales del POS); `TENANT_SCHEMA_OUTDATED` si la columna no existe (migración antes que el código).
- **Pruebas:** A, C y M; ventas de mesa, pendiente, mixta y cortesía; devolución parcial; cancelación.
- **Aceptación:** la suite completa verde y E2E en el navegador con una venta real del POS.

**Fase 12 — P&G y margen**
- **Objetivo:** §49.
- **Dependencias:** fase 11; D-15.
- **Archivos:** `report-data.helpers.ts:522-562`, `profit-and-loss.ts`, `ProfitTab.tsx`, `report-data.service.ts:381-400`.
- **Reglas:** P&G incompleto mientras haya ventas sin costo o con costo provisional.
- **Pruebas:** A (40.000), B (28.600), escenario parcial (incompleto).
- **Aceptación:** el rótulo "Utilidad" solo aparece con el costo completo.

**Fase 13 — Recetas (R7.05)**
- **Objetivo:** recetas versionadas, explosión al vender y costeo.
- **Dependencias:** fases 7 y 11; P-7/R5.06 o unidades enteras.
- **Módulos:** `recipes`, `stock` (reservas por insumo), `status_order`.
- **Riesgos:** doble descuento; reservas de mesa sobre el plato.
- **Pruebas:** L.
- **Aceptación:** la venta del plato descuenta los insumos y postea 6.100.

**Fase 14 — Reportes de compras e impuestos**
- **Objetivo:** compras del periodo, CxP por antigüedad, kardex valorado, IVA descontable en `tax-report`, recepciones sin factura.
- **Dependencias:** fases 5–11.
- **Archivos:** `report-catalog.ts:297`, `tax-report.query.ts`, `tax-report.ts:104-110`, admin `finance/taxes`.
- **Reglas:** el reporte fiscal sigue rotulado como auxiliar.
- **Pruebas:** que GraphQL, Excel y PDF coincidan (RPT-7).
- **Aceptación:** neto de IVA = 7.600 en A.

**Fase 15 — Pruebas transversales**
- **Objetivo:** propiedades, mutantes y concurrencia en PG, integrados en `test:financial*`.
- **Invariantes:** §50.
- **Aceptación:** los escenarios A–R en verde; las semillas reproducibles; ningún mutante financiero vivo sin justificar.

```mermaid
flowchart LR
  classDef existe fill:#d4edda,stroke:#2e7d32,color:#000
  classDef extender fill:#fff3cd,stroke:#b8860b,color:#000
  classDef nuevo fill:#d6e4ff,stroke:#1f4fbf,color:#000
  P["P-1..P-7 defectos previos"]:::extender --> F1["F1 Fundamentos"]:::extender
  F1 --> F2["F2 Terceros"]:::nuevo
  F2 --> F3["F3 OC"]:::nuevo
  F3 --> F4["F4 Recepciones"]:::nuevo
  F4 --> F5["F5 Facturas"]:::nuevo
  F5 --> F6["F6 Tributación compras"]:::nuevo
  F4 --> F7["F7 Valoración"]:::nuevo
  F5 --> F7
  F5 --> F8["F8 CxP"]:::nuevo
  F8 --> F9["F9 Pagos/anticipos"]:::extender
  F7 --> F10["F10 Devoluciones proveedor"]:::nuevo
  F9 --> F10
  F7 --> F11["F11 CMV en venta/devolución"]:::extender
  F11 --> F12["F12 P&G y margen"]:::extender
  F11 --> F13["F13 Recetas"]:::nuevo
  F6 --> F14["F14 Reportes"]:::extender
  F11 --> F14
  F14 --> F15["F15 Pruebas transversales"]:::extender
```

**Recorte mínimo viable [PROPUESTA]:** F1 → F2 (mínimo) → compra directa (F4 + F5 en un paso) → F6 sin retenciones → F7 → F11 → F12. Cubre A, B, C y M. OC, CxP completa, retenciones y recetas vienen después.

### 52. Lo que Codex no debe romper

**Errores ya cometidos (no repetir):**
1. **Resolver no registrado:** un resolver de campo que falta en `shared/infrastructure/graphql/resolvers.ts` devuelve `null` en vivo. Registra cada query y mutación, y su política en `operation-policies.ts`.
2. **RT-08-01 (P0):** los campos nuevos de las queries de catálogo se reenviaron en mutaciones con input estricto (`reservedStock`/`availableStock` → `BAD_USER_INPUT`). Si añades `unitCostMinor`/`costSource` a queries de producto o de venta, **no** pueden viajar de vuelta en inputs. Usa la proyección con lista blanca (`pkg-hook/src/hooks/useSales/helpers/extra-input.utils.ts`) y prueba con filas reales.
3. **Guards que bloquean ventas legítimas** (referencia de pago, `TENANT_SCHEMA_OUTDATED`, `SALE_DISCOUNT_FORBIDDEN`). El CMV **nunca** debe impedir una venta: sin costo → `costSource=UNKNOWN` y P&G incompleto, no error.
4. **Migraciones que lanzan por datos sucios** abortan umzug y dejan el POS caído con modelos adelantados. Nunca abortes por datos; deja la reparación aparte, las columnas críticas primero y el orden por timestamp. Solo se toleran `55P03/57014/23505` (`isExpectedDdlConflict`).
5. **`lock_timeout`** reintrodujo la misma regresión. Captura solo los errores esperados (`withLockRetry`).
6. **Revalidar el JWT por evento WS** cortaba las suscripciones a los 15 min. Respeta la revalidación con caché de 30 s.
7. **Restaurar archivos completos** desde un respaldo pisó cambios concurrentes. Revierte con ediciones puntuales.
8. **Agentes en paralelo sobre el mismo archivo:** usa hunks puntuales y relee antes de editar.
9. **Tests en verde por accidente** con payloads armados a mano. Usa payloads reales del POS y de la BD.

**Enfoques descartados (no reintroducir):**
- Debitar 2205 en `SUPPLIER_PAYMENT` sin compra: lo retiró R7.02 porque dejaba Proveedores con saldo deudor.
- Mapear el IVA o el INC a una cuenta de ingreso: BLOCKER del lote 4; existen `PROTECTED_CONCEPTS` y la regla de tipo de cuenta.
- Recalcular ventas o impuestos históricos con tarifas o perfiles actuales.
- Un segundo motor monetario o copiar `allocate` al back.
- Calcular en el front y confiar en el resultado: el POS usa `taxPreview` del back y el back rechaza `pricing.mismatch`.
- Convertir retenciones, ICA, GMF o renta en recargos al consumidor (`AUDIT-BRIEF.md`).
- `parseFloat`/`toFixed` sobre dinero (regla ESLint del lote 5).
- Meter el CMV dentro de `saleCollectionEntry` (cambia hashes; §42.14).
- Borrar o actualizar `journal_entry_lines` (los triggers lo impiden, `accounting-schema.ts:87-98`). Corrige con `reverseEntry` o `ADJUSTMENT`.

**Contexto operativo:**
- No toques `src/modules/pos_print_manager` ni `pos_print_core/infrastructure/adapters`: otra sesión los edita.
- Revisa el índice de git antes de cualquier commit (`.env` en stage).
- No publiques, no despliegues y no hagas push sin autorización.

### 53. Preguntas pendientes para el propietario y el contador

Formato: **ID** · Prioridad · Responsable · Bloquea — Pregunta. *Contexto.* Opciones → consecuencias. **Recomendación.**

**Heredadas (contexto del orquestador y checklist)**
- **D-5** · P2 · Contador + propietario · Bloquea R3.03 (bolsas) — ¿Cuenta propia para el INC de bolsas (249510)? *Reabrir el concepto cambia el replay.* (a) Fecha de corte por tienda → los asientos viejos quedan en 2495; (b) nueva versión del motor fiscal. **Recomendación: (a).**
- **D-6** · P2 · Contador · Bloquea la clasificación del P&G — ¿El domicilio propio es ingreso operacional? *Hoy 4235 se clasifica como operacional* (`report-data.helpers.ts`, `PL_REVENUE_CONCEPTS`). (a) Sí; (b) otros ingresos. **Recomendación: (a), con confirmación.**
- **D-7** · P1 · Contador · Bloquea los defaults de franquicia — Franquicia + no responsable de IVA → `NO_GRAVADO` (lo tomó un agente). **Confirmar.**
- **D-8** · P3 · Propietario — Tienda sin país: ¿se permite editar la fiscalidad si ya tenía impuestos? **Mantener lo implementado.**
- **D-9** · P2 · Propietario — `NO_GRAVADO` por defecto, matizado por D-13. **Confirmar.**
- **D-16** · P3 · Contador · `sales_refunds` — ¿Se revierte el INC asumido por el comercio al devolver una bolsa regalada? (a) Sí, Cr 5195; (b) no. **Recomendación: (a) si el contador lo valida.**
- **D-17** · P3 · Propietario · domicilio — ¿`allowFeeOverride` del domicilio exige un permiso? **Recomendación: sí (`orders.approve`), por coherencia con D-12.**
- **D-15** · P1 · Contador · **F12** — Rótulo definitivo del P&G cuando exista el costo. **Recomendación:** "Utilidad bruta" solo con `costRecorded` completo.
- **D-1, D-2, D-3, D-4** — Confirmaciones pendientes (hora de Colombia en el fiscal, zona del comercio, propina no reembolsable, quién cambia la fiscalidad). D-4 y D-10 ya están confirmadas (2026-12-01).
- **R5.05** · P2 · Propietario · Bloquea RT-03-03 y el costo de los extras — `product_extra.taxCode` y el reparto de devoluciones con extras con impuesto propio. *El motor ya grava extras con tax propio; el back está bloqueado por el reparto de devoluciones.* **Recomendación:** resolverlo antes de F11 si los extras llevan costo.
- **R5.06** · P2 · Propietario · Bloquea F13 y el granel — Cantidades decimales (30 módulos, columnas INTEGER). (a) Lote propio antes de recetas; (b) recetas en unidades enteras (g, ml). **Recomendación: (b) para la v1.**
- **R6.03** · P2 · Propietario · caja — `TIP_PAYOUT`: falta la migración del CHECK de `cash_movements`, el empleado, el tope, el reporte y la UI. *Comparte la migración del CHECK con F9.* **Recomendación:** hacer una sola migración del CHECK para ambos.
- **R6.04** · P2 · Contador · `sales_refunds` — Devolución del domicilio (migración + `refundEntry` 4235/2408 + `taxReportRefundsSql`). **No bloquea compras.**
- **R7.06, R7.07, R7.11, R6.02, R6.07** — Pendientes RC (pasivo 2810, `TAX_PAYABLE_BAG`, descuentos y faltantes, liquidación de tarjetas, retenciones sufridas). R6.07 comparte el maestro de retenciones con D-P4.
- **R8.01** · P0 · Propietario — Proveedor tecnológico DIAN. **No bloquea compras**, pero sí la distribución.

**Nuevas del módulo de proveedores [todas VALIDAR CONTADOR salvo indicación]**
- **D-P1** · P1 · Propietario · F2 — ¿Maestro de terceros unificado (clientes + proveedores) o solo `suppliers`? (a) `third_parties` → sirve para ACC-18 y R8.07; (b) `suppliers` → más rápido, migración futura. **Recomendación: (a).**
- **D-P2** · P0 del módulo · Contador · F1 — ¿IVA descontable en una subcuenta de 2408 (p. ej. 240810) o en 2408 con naturaleza débito? *Hoy 2408 es única y el auxiliar fiscal concilia 2408 = IVA generado.* (a) Subcuenta → la conciliación actual no cambia; (b) misma cuenta → hay que cambiar la conciliación. **Recomendación: (a).**
- **D-P3** · P0 del módulo · Contador · F7 — Método de valoración: promedio ponderado móvil (recomendado, R05 INV-8) o PEPS. PEPS exige capas por lote y cambia F7 entera.
- **D-P4** · P1 · Contador · F6 — Retenciones practicadas: ¿la tienda es agente retenedor? Conceptos, tarifas, bases en UVT, ReteIVA, ReteICA por municipio y autorretenedores. **Recomendación:** retenciones apagadas por defecto; se activan por tienda con la tabla que firme el contador.
- **D-P5** · P1 · Contador · F6 — Proporcionalidad del IVA de uso común (art. 490 ET, **no leído**): periodo, base de cálculo y ajuste al cierre. **Recomendación:** marcar `COMMON_USE` y no descontar hasta decidir.
- **D-P6** · P2 · Contador · F6 — IVA en activos fijos: ¿mayor valor del activo o descuento en renta (art. 258-1, no leído)? ¿Venty registra activos o los excluye del alcance?
- **D-P7** · P1 · Propietario + contador · F4/F7 — ¿`restockProduct` manual exige costo cuando la valoración está activa, o se bloquea? **Recomendación:** exigir costo y motivo.
- **D-P8** · P1 · Propietario · F7/F11 — ¿Se permite vender con stock negativo bajo valoración? (a) Bloquear; (b) costear con el último promedio y ajustar al recibir. **Recomendación: (a)** cuando `manageStock=true`.
- **D-P9** · P1 · Contador · F1/F11 — Fecha de bloqueo o cierre de periodo antes de R7.08: ¿quién la fija y qué operaciones la respetan?
- **D-P10** · P1 · Contador · F5 — ¿Qué documentos soportan descontable y costo? (factura electrónica, documento soporte para no obligados, DEE con adquirente identificado; el tiquete POS no, según R15). ¿Venty debe **generar** el documento soporte de compras a no obligados a facturar?
- **D-P11** · P2 · Contador · F13 — ¿Cuenta 1405 (materias primas) separada de 1435 para restaurantes?
- **D-P12** · P2 · Contador · F9 — Descuento por pronto pago: ¿ingreso financiero (4210) o menor costo? ¿Afecta el IVA descontable?
- **D-P13** · P1 · Propietario + contador · F7 — Inventario antiguo sin costo: (a) exigir la apertura valorada antes de recibir (recomendada); (b) sub-saldos sin costo. ¿Contra qué cuenta va la apertura?
- **D-P14** · P2 · Contador · F10 — ¿La devolución a proveedor sale al costo de compra o al promedio? (§45.6)
- **D-P15** · P2 · Contador · F5/F7 — Tratamiento del flete y de los impuestos saludables o departamentales (licores, PENDIENTE de lectura en `01-legal.md:317`) en el costo.
- **D-P16** · P2 · Propietario · F11 — ¿Los extras tienen costo propio, o el costo del extra es parte del plato (receta)?

### 54. Criterios de distribución comercial

**Este documento no declara aptitud legal.** Los veredictos son técnicos (`POS-PRODUCTION-READINESS.md`: "Este documento no declara cumplimiento legal").

- **Modalidades vigentes** (`POS-PRODUCTION-READINESS.md` §2), suponiendo DEP resuelto:
  - **APTA CON RESTRICCIONES:** restaurante INC, restaurante no responsable (PENDIENTE sobre la obligación de facturar), franquicia, tienda de barrio no responsable, servicios y bar.
  - **NO APTA:** supermercado, tienda de barrio responsable, mixto, hotel, panadería, fruver y productor de ultraprocesados.
  - **Ninguna** es apta para emitir el documento fiscal (DIAN-1..4).
- **Qué cambia el módulo de compras:** quita bloqueos de supermercado y franquicia (INV-1/3/4/8, IVA descontable) **solo** si además se cierran PRD-19 (clasificación del catálogo), PRD-8 (granel) y las decisiones D-P2/D-P3/D-P10. No cambia el bloqueo DIAN.
- **Bloqueos transversales:**
  1. Motor sin publicar (P-1).
  2. `.env` en el historial (P-2: rotar los secretos antes de distribuir).
  3. PG sin verificar (P-4).
  4. DIAN (R8.01–R8.05).
  5. Validación del contador de §42 del SPEC y de §53 aquí.
- **npm:** nada se distribuye con alias locales ni `npm link`. Hace falta `npm ci` limpio en los tres repos (SPEC §43.1).
- **Migraciones:**
  - Aditivas, idempotentes y sin abortar por datos.
  - Desplegar **antes** que el código: el health check `ready=false` bloquea cobros si faltan columnas.
  - Diagnóstico por tenant (R10.01), respaldo y simulación.
  - Vigilar `CASH_DUPLICATE_COLLECTIONS`, `CASH_INDEX_INVALID`, `UNIQUE_INDEX_MISSING` y `TENANT_SCHEMA_OUTDATED`.
- **Concurrencia:** todo el control (locks del diario, de las capas de valoración, de las facturas y de las OC) está probado **solo en SQLite**. **Sin una corrida verde en PG no se distribuye** (SPEC §43.5).
- **Seguridad:**
  - Secretos rotados; credenciales DIAN en vault (R8.08).
  - Nuevas operaciones con política explícita (deny-by-default) y aislamiento de tenant probado.
  - Los permisos de compras, pagos y valoración son separables: quien recibe no paga.
- **Limitaciones a comunicar:** el reporte fiscal es auxiliar y no es declaración (RPT-11); no hay cierre contable; no hay retenciones validadas; el costo del inventario anterior a la apertura valorada es desconocido; no hay cantidades decimales.

## Parte XV — Guía de incorporación de Codex

### 55. Guía de incorporación (18 pasos)

1. Lee este documento entero y `docs/handoff/parts/00-orchestrator-context.md`.
2. Lee `docs/checklists/POS-TAX-FINANCIAL-READINESS.md`: fases 6–7, "Registro de avance" y decisiones D-1…D-17.
3. Lee el SPEC `docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md` §14, §15, §27, §42 y §43.
4. Lee `docs/audits/research/05-contabilidad-inventario-reportes.md` (ACC-6/8/9/14/16/20, INV-1…13) y `01-legal.md` (R2, R5, R8, R9, R13–R15, caso 15).
5. Ejecuta `git status --short` en los cinco repos. **No hagas commit**: hay un `.env` en stage y trabajo de otras sesiones.
6. Comprueba la línea base: back `npx jest --runInBand --forceExit src --testPathIgnorePatterns pos_print_manager` (esperado: 202 suites / 1.684 tests) y `npx tsc --noEmit`; pkg-hook `npm test` + `npm run build`; admin `npm test`; motor `npm test`. Reporta las diferencias tal cual.
7. Recorre el diario: `accounting/domain/{chart,journal,posting-rules}.ts`, `application/{ledger,record-operations,accounting-mappings}.ts` y `infrastructure/accounting-schema.ts`.
8. Recorre la caja: `cash_management/application/use-cases/cash-operations.ts:28-45,75-77` y `infrastructure/db/sequelize/migrations/cash-schema.ts:17,31`.
9. Recorre el stock: `stock/service/index.ts`, `infrastructure/reservations/inventory-ledger.ts`, `repositories/stock-reconciliation-sql.ts`, `domain/stock-movement.ts` y los cinco puntos de RESTOCK de §44.1.
10. Recorre la venta: `status_order/application/register-sale/register-sale.usecase.ts:190-280` y `payments/application/use-cases/register-sale-payment.ts`.
11. Recorre las devoluciones: `sales_refunds/application/use-cases/manage-sale-refunds.usecase.ts` y `infrastructure/repositories/sequelize-sale-refunds.repository.ts:236-248`.
12. Recorre los impuestos: `taxes/domain/{tax-catalog,tax-profile,resolve-line-tax,tax-report}.ts` y `infrastructure/{load-tax-profile,tax-report.query}.ts`.
13. Recorre el motor: `exact-cart-totals/src/{money,tax,index}.ts`. Fíjate en lo que **no** se exporta.
14. Recorre los reportes: `reports/application/data/{profit-and-loss,report-data.helpers}.ts`, `domain/catalog/report-catalog.ts:297` y el admin `container/finance/accounting/ProfitTab.tsx`.
15. Revisa la autorización: `shared/infrastructure/authorization/operation-policies.ts` y `shared/infrastructure/graphql/resolvers.ts`.
16. Revisa las migraciones: `shared/infrastructure/db/sequelize/migrations/umzug.config.ts` (`sortMigrationPaths`) y un ejemplo aditivo (`cash_management/.../ddl/20261201160000-cash-movement-accounting-concept.ts`).
17. Antes de implementar, entrega al propietario: plan de la fase, preguntas de §53 que la bloquean y estado de P-1…P-7. Espera la autorización.
18. Implementa una fase a la vez, en la rama `feat/...` acordada, con pruebas de los escenarios de §50 primero y verificación en SQLite **y** PG. Cierra cada fase con una re-auditoría independiente.

```text
Eres Codex y continúas el desarrollo de Venty POS (Colombia). Trabajas en español, directo y técnico.

CONTEXTO
- Workspace: /Volumes/Externo/projects/{front-back-server, front-admin-storev2, pkg-hook, pkg-components, exact-cart-totals}.
- Rama: feat/tax-engine en los repos. El trabajo de la auditoría (2026-12-01) está SIN COMMITEAR. El back tiene .env en stage: NO hagas commit, push, publicación ni despliegue sin autorización explícita del propietario.
- Otra sesión edita src/modules/pos_print_manager y pos_print_core/infrastructure/adapters: no los toques.
- exact-cart-totals 16.0.0 es local y no está publicado (npm tiene 15.0.0). El admin lo resuelve por alias. Tras cambiar pkg-hook o el motor, ejecuta npm run build.
- Base SQLite de desarrollo: ~/app_data/database.sqlite, solo lectura para pruebas. PostgreSQL nunca se ha ejecutado.

OBJETIVO
Diseñar e implementar, por fases, el módulo de proveedores y compras (R7.03, R7.04, R7.05, R7.08, R7.09): terceros, OC, recepciones, facturas de proveedor, IVA descontable y no recuperable, valoración por promedio ponderado, CxP, pagos y anticipos, devoluciones a proveedor, costo de venta y P&G con margen.

LECTURA OBLIGATORIA, EN ORDEN
1. front-back-server/docs/handoff/parts/07-proveedores-roadmap-onboarding.md (secciones 41–56).
2. front-back-server/docs/handoff/parts/00-orchestrator-context.md.
3. docs/checklists/POS-TAX-FINANCIAL-READINESS.md (fases 6–7, registro de avance, decisiones).
4. docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md §14, §15, §27, §42, §43.
5. docs/audits/research/05-contabilidad-inventario-reportes.md y 01-legal.md.

REGLAS NO NEGOCIABLES
- Un solo motor monetario (exact-cart-totals, bigint en centavos). No copies allocate/quantize al back: expórtalas desde el motor (requiere publicar).
- Un solo diario: postEntry + posting-rules + conceptos mapeados por tenant. Idempotencia por (sourceType, sourceId) con sourceId = id del documento. No metas el costo de venta en saleCollectionEntry (cambia hashes): usa un asiento SALE_COST separado.
- Un solo kardex (stock_history). Una sola función de entrada valorada. La factura nunca mueve stock; la recepción nunca mueve caja.
- Nada histórico se recalcula. Las correcciones se hacen con reverseEntry o ADJUSTMENT.
- Inventario sin costo = costSource UNKNOWN y P&G incompleto. Nunca inventes costos ni bloquees una venta por falta de costo.
- Toda regla tributaria o contable de compras está sujeta a validación del contador: parametrízala, apágala por defecto y márcala.
- Cada query o mutación nueva va registrada en shared/infrastructure/graphql/resolvers.ts y en operation-policies.ts.
- Migraciones aditivas, idempotentes y sin abortar por datos, ordenadas por timestamp. Pruébalas en SQLite y en PostgreSQL.
- No reenvíes campos de catálogo en inputs de mutación: usa una lista blanca (lección RT-08-01). Prueba con payloads reales del POS.
- No uses parseFloat/toFixed sobre dinero.

PRIMERA TAREA (sin editar código)
1. Ejecuta git status en los cinco repos y la línea base de pruebas (back: npx jest --runInBand --forceExit src --testPathIgnorePatterns pos_print_manager; npx tsc --noEmit). Reporta los resultados tal cual.
2. Verifica contra el código actual las referencias archivo:línea de las secciones 42, 44 y 47 del documento 07. Lista las que hayan cambiado.
3. Entrega: (a) el estado de los defectos previos P-1…P-7; (b) las preguntas de la sección 53 que bloquean la fase 1 y el recorte mínimo viable; (c) un plan detallado de la fase 1 (archivos, migraciones, pruebas, criterios de aceptación).
Luego espera la autorización antes de implementar.

FORMATO DE RESPUESTA
Español, conciso. Separa lo confirmado (con archivo:línea) de lo propuesto. Reporta los fallos tal cual. Sin atribuciones a IA en commits ni PRs.
```

### 56. Resumen del conocimiento crítico

1. **¿Cuál es la fuente de verdad monetaria?** `exact-cart-totals` (16.0.0 local) con `bigint` en centavos. El back recalcula y es la autoridad (`computePersistedSaleTotals`). El front solo previsualiza con `taxPreview` del back. Los montos persistidos son `*Minor` y `DECIMAL` congelados en el snapshot de la venta.
2. **¿Cuál es la fuente de verdad tributaria?** El catálogo en código `taxes/domain/tax-catalog.ts` (tarifas con vigencia), la jerarquía `resolve-line-tax.ts` y el perfil versionado (`store_tax_profile_versions`, `loadTaxProfile(at)`). Para una venta emitida, la verdad es su **snapshot**: `product_models_sold.tax*`, `taxSource`, `family`/`dianCode` congelados y `sale_tax_lines`. Para compras (futuro), el documento del proveedor validado contra el catálogo.
3. **¿Cuál es la fuente de verdad contable?** `journal_entries`/`journal_entry_lines`: inmutables (triggers), balanceados (`normalizeDraft`) e idempotentes (`UNIQUE(idStore, sourceType, sourceId)` + `requestHash`). Los conceptos se resuelven a cuentas por tenant, y los reversos conservan las cuentas originales. El P&G se construye desde el balance de comprobación.
4. **¿Y la de inventario?** `product_models.stock`/`products_extras.stock` con el invariante `stock = Σ stock_history.delta` (`stockReconciliation`), más las reservas `inventory_reservations`. Todavía no hay fuente de verdad del **valor** (F7).
5. **¿Cómo se garantiza la integridad de la venta?** En una sola transacción: validación de líneas antes de los locks, precios del catálogo (nunca del cliente), `DECREMENT` con lock, snapshot fiscal, `sale_tax_lines`, cobro con `recordSaleCollection` en la misma transacción, lock/CAS en pendientes y `TABLE_SESSION_PRICES_CHANGED` en mesas. Un fallo revierte todo (`register-sale.usecase.ts:375`).
6. **¿Cómo se revierte?** Devoluciones (`sales_refunds`) con el reparto de impuesto congelado, `refundEntry` y `RESTOCK` con `refundId`. Cancelaciones (`sales_cancellations`) con disposición. En el diario, `reverseEntry` (`sourceType REVERSAL`, cuentas originales). En caja, el movimiento `REVERSAL` con `originalMovementId` UNIQUE. Nunca se borra ni se actualiza.
7. **¿Cómo no duplicar dinero?** Con `idempotencyKey` UNIQUE + `requestHash` en caja, el UNIQUE de cobros `(saleId, payId)` COLLECTION CONFIRMED (migración 150000), el UNIQUE del diario por origen y el lock/CAS en pedidos pendientes. En compras se repite el patrón: claves en recepciones, facturas y pagos, factura única por `(tercero, prefijo, número)`, aplicado ≤ saldo con lock y **un solo generador del asiento por hecho**.
8. **¿Cómo no duplicar inventario?** La venta decrementa **una vez**: mesas y pendientes solo consumen reservas (`inventory-ledger.ts:188-191`). Cada devolución reingresa con su `refundItemId`, auditado por `refund-stock-history-audit.ts`. En compras, **solo la recepción** mueve unidades, con una función de entrada valorada única y una clave por recepción.
9. **¿Cómo se preserva el histórico?** Snapshot inmutable por venta, perfil fiscal versionado con vigencias, tarifas con `validFrom/validTo`, `taxEngineVersion`, familia congelada (migración 165000), FK RESTRICT en `sale_tax_lines` (solo PG) y diario inmutable. Para costos: `unitCostMinor` congelado por línea vendida, y las correcciones en el periodo en que se conocen.
10. **¿Qué errores ya se corrigieron?** P0 RT-08-01 (lista blanca de extras); WS sin autenticación (RT-06-01) y su regresión de 15 min; referencia de pago; stock (RT-05-01/02/03); `SaleValidationError`; P&G incompleto (H10); BLOCKERs de mapeos (IVA desviable a ingreso); migraciones que abortaban la cadena (`ensureUniqueIndex`, `withLockRetry`, `isExpectedDdlConflict`); `TENANT_SCHEMA_OUTDATED` con reintento; `lockStoreMappings` FOR UPDATE; permiso por `reportId`; devoluciones fiscales de ventas anuladas. Ver §52.
11. **¿Qué riesgos siguen abiertos?**
    - Motor sin publicar; `.env` en el historial; nada probado en PG.
    - Carrera del restock de extras.
    - D-11 resuelto en código, pero pendiente del contador.
    - P3 de bordes monetarios (RT-01-01/03/05/08).
    - Sin documento DIAN, sin costo, sin cierre contable.
    - `SUPPLIER_PAYMENT` legacy con concepto NULL; anticipos sin tercero.
    - P&G "completo" con costo parcial (§49).
12. **¿Qué no hay que asumir?**
    - Que algo funciona porque existe la tabla, la interfaz o un test.
    - Que `deductible` del catálogo responde "¿puedo descontar?".
    - Que 2205 tiene saldo real, o que 1435/6135 tienen movimiento: hoy no lo tienen.
    - Que el kardex de las tiendas viejas tiene costo.
    - Que SQLite prueba la concurrencia.
    - Que una tarifa de retención es correcta sin el contador.
    - Que el admin usa la versión publicada del motor: usa un alias.
13. **¿Qué hay que investigar antes de tocar?**
    - Los cinco puntos de RESTOCK y la ruta exacta de los extras.
    - Si la siembra del plan de cuentas es aditiva en tenants existentes.
    - Cómo `ensureAccountingSchema` aplica un `ALTER` en PG.
    - El esquema de los extras vendidos, para el costo.
    - Dónde se lee `costRecorded` en el admin y en las exportaciones.
    - La política de stock negativo actual por camino de venta.
    - El catálogo RBAC, para los permisos nuevos.
    - Los artículos 488/490/258-1 ET y la DUR 1625 (con el contador).
14. **¿Qué hay que hacer primero?** P-1 (publicar el motor), P-2 (`.env` y rotación), P-3 (commits limpios), P-4 (PG) y las decisiones D-P2/D-P3/D-P13. Después, F1 sin flujos visibles y luego el recorte mínimo viable (§51).
15. **¿Qué requiere autorización del propietario?**
    - Commits, push, publicación npm (`exact-cart-totals`), regenerar locks y quitar alias.
    - Reescribir el historial de git o rotar secretos.
    - Despliegues y migraciones en tenants reales.
    - Instalar devDeps (N7); el proveedor DIAN.
    - Las decisiones de negocio D-P1, D-P7, D-P8 y D-P16.
    - Cualquier cambio que bloquee ventas.
16. **¿Qué requiere al contador?**
    - Las cuentas y subcuentas (D-P2, retenciones, 1405, 15xx, 4210, puente de recepciones).
    - El método de valoración (D-P3) y el tratamiento de los costos capitalizables, el flete y los impuestos al costo (D-P15).
    - La proporcionalidad (D-P5), el IVA en activos (D-P6), los documentos que soportan descontables (D-P10) y las retenciones practicadas (D-P4).
    - La apertura de inventario (D-P13), la devolución a proveedor (D-P14), el pronto pago (D-P12) y el cierre de periodo (D-P9).
    - D-5, D-6, D-7, D-15 y D-16, y la viabilidad del facturador externo (SPEC §42.14).
