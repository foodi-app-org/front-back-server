# Checklist — Preparación tributaria y financiera de Venty POS

Fecha: 2026-12-01 · SPEC: `docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md` · Veredicto: `docs/audits/POS-PRODUCTION-READINESS.md`.
Hallazgos: `docs/audits/research/01`…`06` (citados como R01…R06). Backlog previo: `TAREAS.md` (se reutilizan TAX-PUB, SEC-01, T-01, D-01).

Categorías: **IA** = IMPLEMENTABLE-AHORA (solo código, sin autorización externa) · **RA** = REQUIERE-AUTORIZACIÓN (commit/publicar npm, proveedor DIAN, credenciales, despliegue) · **RC** = REQUIERE-CONTADOR (o abogado).
Repos: `back` = front-back-server · `admin` = front-admin-storev2 · `hook` = pkg-hook · `comp` = pkg-components · `motor` = exact-cart-totals.
Rutas del back relativas a `src/modules/` salvo que digan `api/`.
Estado: PENDIENTE salvo indicación. Orden: por fase; dentro de cada fase, P0 → P1 → P2 → P3 y por dependencia.

---

## Siguiente lote ejecutable

14 tareas IA, sin decisiones de negocio, de mayor prioridad. Orden sugerido (independientes salvo nota):

| # | Tarea | Hallazgo | Prio | Repo |
|---|---|---|---|---|
| 1 | R2.02 Doble cobro de pedido pendiente | TBL-9/CON-7 | P1 | back |
| 2 | R2.01 Bolsa excluida del descuento en el front | DSC-3 | P1 | hook |
| 3 | R3.01 `sales.byDay` por día civil de Bogotá | RPT-5/RPT-6 | P1 | back |
| 4 | R3.02 KPI de ingreso sin impuestos | ACC-1 | P1 | back, admin |
| 5 | R4.01 Productos sin clasificar: listado y aviso al activar | PRD-19 | P1 | back, admin |
| 6 | R2.07 Auditoría de cambios de `taxCode`/`priceIncludesTax` | DAT-9/SEC-6/PRF-9 | P1 | back |
| 7 | R2.08 Solo el propietario cambia la fiscalidad del producto | SEC-4/UX-13/PRF-10 | P1 | back, admin |
| 8 | R2.03 Argumento `tip` en `registerSalesStore` | TIP-1 | P1 | back, hook |
| 9 | R2.10 Persona jurídica ⇏ no responsable; alta atómica | ONB-14 | P1 | back |
| 10 | R2.09 Ticket rotulado "documento no fiscal" | UX-9 | P1 | back, admin |
| 11 | R2.11 Fixtures de los casos 8, 9, 16 y 17 con valores del brief | casos NO VERIFICADO | P1 | back, motor |
| 12 | R2.06 `settle` revalida `taxCode`/`priceIncludesTax` | TBL-2/PRF-11 | P2 | back |
| 13 | R2.04 `tip`/`valueDelivery`/`change` sin INTEGER | MON-8/PAY-2 | P2 | back |
| 14 | R2.05 `parseFloat` en vista previa y reporte de impuestos | MON-3 | P2 | admin |

Notas:
- R2.11 debe correr después de R2.03 (el caso 9 necesita `tip`).
- **Fuera del lote:** PAY-3 pagos mixtos (R6.01). No es pequeño: cambia el contrato de pago, el asiento por pago, la atribución de `byPaymentMethod` (RPT-8) y la caja.
- **Va aparte, RA:** R1.01 commit y tag del motor (DEP-5), R1.02 publicar `exact-cart-totals@16.0.0` (TAX-PUB) y R1.03 locks y alias. Son prerrequisito de cualquier distribución, no del lote.

---

## Fase 0 — Diagnóstico y SPEC

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R0.01 | — | Auditoría integral por dimensiones (secciones 3-23) | — | — | todos | — | `docs/audits/research/01-legal.md`, `02-onboarding-perfil-productos.md`, `03-dinero-descuentos-pagos.md`, `04-ciclo-venta-devoluciones-concurrencia.md`, `05-contabilidad-inventario-reportes.md`, `06-dian-datos-arquitectura-seguridad-ux.md` | 6 informes con matriz, evidencia archivo:línea y gravedad | Casos 1-3, 6, 7, 12 ejecutados (R03); 13 suites/93 tests (R04); 15 suites/114 tests (R05); E2E $899 en navegador | **HECHO** | Los 6 informes; verificación del orquestador 2026-12-01 (T-51033020) |
| R0.02 | — | SPEC consolidado, checklist y veredicto de producción | — | — | back/docs | R0.01 | `docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md`, este archivo, `docs/audits/POS-PRODUCTION-READINESS.md` | 43 secciones; casos 8-11 y 17 recalificados; conteo deduplicado | — | **HECHO** | Este SPEC |

## Fase 1 — Build reproducible y versionado del motor

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R1.01 | DEP-5 | Commit de `src/tax.ts`, `test/`, CHANGELOG y modificados; tag v16.0.0 (va primero: R1.02 depende de él) | P1 | RA | motor | — | `src/tax.ts`, `src/cart-totals.ts`, `src/persisted-sale.ts`, `src/index.ts`, `test/` | `git status` limpio; tag presente | Suite 15/15 | PENDIENTE | R03 DEP-5 |
| R1.02 (TAX-PUB) | DEP-1 | Publicar `exact-cart-totals@16.0.0` | P0 | RA | motor | R1.01 | `package.json`, `dist/` | `npm view exact-cart-totals@16.0.0` responde | `npm ci` en copia limpia | PENDIENTE | R03 DEP-1 (`latest=15.0.0`) |
| R1.03 | DEP-2/3/4, ARC-8 | Publicar `npm-pkg-hook` con la dependencia 16; regenerar locks de back, hook y admin; quitar alias del admin (`next.config.mjs:30-139`, `jest.config.ts:17`, `tsconfig.json:28`) | P0 | RA | back, hook, admin | R1.02 | `package-lock.json` ×3, configs del admin | Lock y `node_modules` en 16.0.0; sin alias | `npm ci` sin ETARGET; `npm ls exact-cart-totals` con una sola versión | PENDIENTE | R03 DEP-2..4 (`npm ci` → ETARGET) |
| R1.04 | DEP, ARC-8 | Job de CI: `npm ci` + `npm ls exact-cart-totals` sin duplicados en los 4 repos | P1 | IA | todos | — (fallará hasta R1.03) | workflows de CI | El job falla con versiones duplicadas o inexistentes | Ejecutar el job | **HECHO** | workflows deps-integrity.yml en back/pkg-hook/admin (npm ci + npm ls exact-cart-totals único); YAML validado; falla hasta R1.02/R1.03 (lote 2, 2026-12-01) |
## Fase 2 — Integridad financiera inmediata

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R2.02 | TBL-9/CON-7 | `complete` bloquea la fila, exige estado activo y `affectedRows = 1`; si ya está `COMPLETED` con otra referencia, error | P1 | IA | back | — | `pending_sales/application/pending-sales.service.ts:281-293` | La segunda venta con el mismo `pendingSaleId` falla y hace rollback | Integración: 2× `complete` con referencias distintas → una falla | **HECHO** | pending-sales.service complete CAS + relectura; PendingSaleError CLOSED/NOT_FOUND; pending-sales.complete.test; mutantes x2 (lote 1, 2026-12-01) |
| R2.01 | DSC-3 | Restar el impuesto PER_UNIT incluido (bolsa) de la base descontable, o usar `discountableSubtotal` del motor | P1 | IA | hook | — | `cart-integrity.utils.ts:81`, `apply-discount-to-cart.utils.ts:34`, `exact-merchandise.ts:20-25` | Carrito 1.000 IVA19 + bolsa 73 con descuento: checkout sin "Los importes del carrito no coinciden"; elegible 1.000 | Unitaria hook vs. motor con bolsa; descuento 10 % y 100 % | **HECHO** | pkg-hook apply-discount-to-cart.utils (includedFixedTaxCents) + cart-integrity; test discount-fixed-tax; mutantes x2 (lote 1, 2026-12-01) |
| R2.07 | DAT-9/SEC-6/PRF-9 | Tabla `product_tax_events` (anterior, nuevo, actor, correlationId) escrita en la misma tx al crear, editar o importar | P1 | IA | back | — | `products/application/use-cases/edit-products.usecase.ts:60-69`, creación, importación Excel (`products.resolver.ts:381`), migración aditiva | Toda edición de `taxCode`/`priceIncludesTax` deja una fila con actor | Integración editar/crear/importar | **HECHO** | tabla product_tax_changes (migración 20261201100000) en la misma transacción; test integración SQLite (lote 1, 2026-12-01) |
| R2.08 | SEC-4/UX-13/PRF-10 | Cambiar `taxCode`/`priceIncludesTax` exige ser propietario (mismo criterio que `StoreSettings`); el admin deshabilita la sección sin permiso | P1 | IA | back, admin | — (migrar a rol tras SEC-01) | `shared/infrastructure/authorization/operation-policies.ts:301-305`, `edit-products.usecase.ts`, admin `product/tax/TaxSection.tsx` | Un empleado recibe FORBIDDEN en campos fiscales y sí puede editar el nombre | Integración por rol; RTL deshabilitado | **HECHO** | canManageStoreSettings en create/edit/masivo; admin TaxSection readOnly; tests permitido/negado + mutantes (lote 1, 2026-12-01) |
| R2.03 | TIP-1 | `tip: String` (decimal) en `registerSalesStore`; validación ≥ 0; el hook lo envía (por defecto 0). La sugerencia queda en R6.05 | P1 | IA | back, hook | — | `status_order/interfaces/graphql/mutations/schema.gql:12-36`, `register-sale.usecase.ts:262`, hook `useSales` | Venta con tip 10.000 → `orders_statuses.tip`, Cr 2380, ticket "Propina"; base sin cambio | Integración caso 9 | **HECHO** | back registerSalesStore(tip) + validación; hook tip/handleTipChange; admin TipField; caso 9 = 118.000 / Cr 2380 10.000 (lote 1, 2026-12-01) |
| R2.10 | ONB-14 | (a) Regla: persona jurídica no puede ser `NO_RESPONSABLE_IVA` (arts. 437 par. 3 y 512-13); (b) tienda + perfil legal en una sola tx | P1 | IA | back | — | `merchant_legal/domain/rules/legal-profile.rules.ts:47-105`, `store/interfaces/graphql/resolvers/store.resolver.ts:158-174` | Combinación rechazada; un fallo al guardar el perfil no deja tienda huérfana | Unitaria de la regla; integración con fallo simulado | **HECHO** | legal-profile.rules rechaza JURIDICA+NO_RESPONSABLE; alta tienda+perfil con compensación STORE_LEGAL_SAVE_FAILED (lote 1, 2026-12-01) |
| R2.09 | UX-9 | Leyenda provisional "Comprobante interno — no es documento fiscal" en el ticket y el recibo del admin hasta que exista el DEE (el texto final lo revisa el contador) | P1 | IA | back, admin | — | `pos_print_core/infrastructure/adapters/helpers/receipt-printer.ts:87`, admin `orders/create/receipt/financial-receipt.ts` | La leyenda aparece en el ticket impreso, en WhatsApp y en el recibo | Snapshot del ticket | **HECHO** | leyenda "documento no fiscal" en receipt-printer, WhatsApp y exportOrderPdf; test de texto (lote 1, 2026-12-01) |
| R2.11 | Casos 8, 9, 16, 17 | Fixtures con los valores del brief: devolución parcial del IVA19 del caso 7 (9.000/1.710/10.710/37.170); propina (100.000/8.000/10.000/118.000); cambio de tarifa programado + devolución; venta 31 a 23:30 Bogotá + devolución día 1 | P1 | IA | back, motor | R2.03 (caso 9), R3.01 (caso 17) | `sales_refunds/__tests__`, `cash_management/__tests__`, `test/` del motor | Los 4 casos pasan de NO VERIFICADO a CUMPLE o a falla documentada | Integración SQLite (y PG con R9.01) | **HECHO** | __tests__/brief-cases.integration (casos 8, 16, 17) + sale-taxes (caso 9) con valores a mano (lote 1, 2026-12-01) |
| R2.06 | TBL-2/PRF-11 | Guardar `taxCode`/`priceIncludesTax` en la línea de mesa y compararlos en `settle`; si cambian, `TABLE_SESSION_TAX_CHANGED` | P2 | IA | back | — | `tables/application/table-sessions.service.ts:89-118,765-781`, migración aditiva | Cambiar el `taxCode` con mesa abierta → error o aviso antes del cobro | Integración | **HECHO** | table-sessions assertCurrentPrices con taxKey; TABLE_SESSION_TAX_CHANGED; migración 20261201090000 (lote 1, 2026-12-01) |
| R2.04 | MON-8/PAY-2 | `tip`, `valueDelivery`, `change` a DECIMAL(14,2) (ensanchar, no destructivo), o rechazar centavos en `money()` mientras tanto | P2 | IA | back | — | `status_order/infrastructure/db/sequelize/models/sequelize-status_orders.model.ts:96,103,104`, migración | tip "5000.50" persiste exacto en PG y SQLite | Integración en ambos dialectos | **HECHO** | migración 20261201091000 (Postgres NUMERIC(14,2); SQLite no-op documentado); validador sin .integer() (lote 1, 2026-12-01) |
| R2.05 | MON-3 | Sustituir `parseFloat`/suma float por `minor()`/`formatMinor()` en la vista previa de producto y en el reporte de impuestos | P2 | IA | admin | — | `container/product/tax/taxPreview.ts:37-40` (`parseFloat("1.190.000")` → 1,19), `container/finance/taxes/helpers.ts:23` | Vista previa de 1.190.000 IVA19 = 1.000.000 / 190.000; sumas sin error de 0,01 | Unitarias con "1.190.000" y 0,1+0,2 | **HECHO** | taxPreview parseLocaleNumber; finance/taxes sumMoney; carrito de mesa decimal exacto; tests es-CO/en-US (lote 1, 2026-12-01) |
## Fase 3 — Reportes y KPIs

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R3.01 | RPT-5/RPT-6 | Agrupar `sales.byDay` por día civil de Bogotá (desplazamiento o bucketing con `Intl`, como la tendencia) | P1 | IA | back | — | `reports/application/data/report-data.service.ts:322-343` | T-51033020 cae el 30-nov en `byDay` y en el diario | Fixture 23:30 Bogotá y 31-dic 21:00 | **HECHO** | report-data groupSalesByCivilDay (zona del comercio); test 31-dic 23:30 Bogotá (lote 1, 2026-12-01) |
| R3.02 | ACC-1 | Dashboard y `sales.summary`: "Ventas con impuesto", "Impuesto" e "Ingreso (base)" desde `sale_tax_lines`; ventas sin versión: base = neto (rotuladas) | P1 | IA | back, admin | — | `sales/infrastructure/repositories/sequelize-sales-facts.repository.ts:35-39`, dashboard comercial, tarjeta del admin | Venta INC $899 → ingreso 832,41 | Integración + RTL | **HECHO** | DashboardSummary.revenueExcludingTax (resta impuesto devuelto); admin "Ventas (cobrado)" / "Ingresos sin impuestos" (lote 1, 2026-12-01) |
| R3.03 | RPT-11, UX-11 | Rotular `/finance/taxes` como "Auxiliar de impuestos generados; no sustituye la declaración"; separar `INC_BOLSA` de `INC_8`; conciliación con 2408/2495 | P1 | IA | back, admin | — | `taxes/infrastructure/tax-report.query.ts`, `taxes/domain/tax-report.ts:30-35`, admin `finance/taxes/index.tsx` | Fila de bolsa separada; Σ `netTax` = movimiento neto 2408+2495 o alerta | Integración con bolsa + INC | **HECHO** | rótulo auxiliar + BOLSA separada (DIAN 22) + conciliación con 2408/2495 (reconcileTaxReport, test SQLite); concepto contable propio de bolsas BLOQUEADO (idempotencia del replay) (lote 2, 2026-12-01) |
| R3.04 | ACC-4/INV-10 | Implementar `financial.profit` (P&G desde el diario por tipo de cuenta); margen cuando exista costo | P1 | IA | back, admin | Margen: R7.04 | `report-data.service.ts:150-177`, `report-catalog.ts:358` | P&G = Σ INCOME − Σ COST − Σ EXPENSE | Integración | **HECHO** | financial.profit + query profitAndLoss desde el balance de comprobación; margen null sin costo; pestaña Estado de resultados (lote 2, 2026-12-01) |
| R3.05 | RPT-1/RPT-12/DIAN-9/ARC-2/DAT-14/REF-1 | Retirar `api/lib` (queries legadas, `bills.gql`, `Iva.gql`, `suppliers.gql`, `changePPStateOrder`, `SaleDataExtra.destroy`), corregir `"main"` y los hooks `useReport` | P2 | IA | back, hook | — | `api/lib/resolvers/users/foodorder.js`, `api/lib/resolvers/reports/index.resolver.js`, `api/lib/resolvers/Store/orders.js:52-75`, `app.js`, `package.json:7` | Ninguna query sin resolver; nombres únicos | Test de schema | **HECHO** | git rm de 195 archivos legacy de src/api (no cableados: test legacy-api-retired) + hooks legacy de pkg-hook; main=build/server.js (lote 2, 2026-12-01) |
| R3.06 | RPT-3/RPT-7 | `sales.detail`, `byDay` y `byPaymentMethod` restan devoluciones por `confirmedAt` | P2 | IA | back | R3.01 | `report-data.service.ts:267-297, 322-362` | Σ `byDay` = neto de `sales.summary` | Integración con devolución | **HECHO** | detail/byDay restan devoluciones por confirmedAt (kind/refunds; total neto); test nov→dic (lote 2, 2026-12-01) |
| R3.07 | RPT-8 | `byPaymentMethod` desde `sale_payments` (CONFIRMED, neto de REFUND) | P2 | IA | back | — | `report-data.service.ts:347-362` | Atribución correcta con pagos mixtos | Venta 50/50 → 2 filas | **HECHO** | byPaymentMethod desde sale_payments CONFIRMED (collected/refunds/total) (lote 2, 2026-12-01) |
| R3.08 | RPT-4, RPT-10, RPT-9 | Drill-down tarifa → ventas → asiento; agregados SQL; snapshot de cierre mensual | P2 | IA | back, admin | D-01 | `sequelize.dashboard.repository.ts:213-221` | Benchmark 100 mil ventas | Benchmark | **HECHO** | (a) financial.taxesDetail con número de asiento; (b) byDay en SQL con desfase fijo; (c) snapshot mensual BLOQUEADO por D-01 + ACC-20 (lote 2, 2026-12-01) |
## Fase 4 — Perfil fiscal y onboarding

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R4.01 | PRD-19 | Query `unclassifiedProducts`; al activar impuestos, aviso con el conteo y el código heredado; reclasificación en lote. (Bloquear la activación es decisión de negocio: aparte) | P1 | IA | back, admin | — | `taxes/domain/resolve-line-tax.ts:48,71-75`, `taxes/domain/tax-profile.ts:45`, admin `configuration/general/taxSettings.ts` | Activar con N productos sin `taxCode` muestra N y permite reclasificar | Integración + RTL | **HECHO** | query unclassifiedProducts + productFoodsAll(taxUnclassified); aviso en Configuración y filtro en productos (lote 1, 2026-12-01) |
| R4.02 | ONB-15/PRF-13 | Mutación `updateStoreLegalProfile` (solo propietario) con evento y vigencia | P1 | IA | back, admin | R4.04 para vigencia | `merchant_legal/interfaces/graphql/types/merchant-legal.gql:33-37`, repositorio `:59-68` | Cambio de régimen deja evento y no altera ventas emitidas | Integración: venta antes/después | **HECHO** | updateStoreLegalProfile (OWNER) con versión, actor y motivo; falta formulario en admin merchant/legal (lote 3, 2026-12-01) |
| R4.03 | ONB-6/ONB-7/DIAN-6 | Separar `incomeRegime` (ORDINARIO/SIMPLE) de `store_tax_responsibilities(rutCode, validFrom, validTo)`; el default sale de las responsabilidades (sin responsabilidad INC → `NO_GRAVADO`) | P1 | RC | back, admin | R4.02 | `merchant_legal/domain/entities/store-legal-profile.entity.ts:16-20`, `tax-profile.ts:39-47` | Matriz régimen × responsabilidad → código validada por contador | Unitarias de la matriz | PENDIENTE | R02 ONB-6/7 |
| R4.05 | ONB-5 | Catálogo CIIU Rev. 4 A.C. completo y `economic_activities.taxActivity` en BD | P1 | RC | back | — | migración `20261129190200-insert-economic-activities`, `activity-from-ciiu.ts` | Registrar 5511, 7500, 4530, 46xx | Integración | PENDIENTE | R02 ONB-5 (36 códigos) |
| R4.06 | ONB-8 | `isFranchise` en el perfil; CIIU 56 + franquicia → `IVA_19` (art. 426 par.) | P2 | IA | back, admin | R4.02 | `tax-profile.ts:43`, `activity-from-ciiu.ts:13-17` | Default IVA_19 con franquicia | Unitaria | **HECHO** | isFranchise: CIIU 56 + franquicia → IVA_19 (119.000 → 100.000/19.000) (lote 3, 2026-12-01) |
| R4.04 | ONB-13/PRF-7/PRF-8/DAT-1 | `store_tax_profile_versions` con `effectiveFrom`, actor y motivo; cambios programados | P2 | IA | back | — | `load-tax-profile.ts:41-50` | Un cambio programado no afecta ventas anteriores | Integración | **HECHO** | store_tax_profile_versions + loadTaxProfile(now) con vigencia; sin retroactivos (lote 3, 2026-12-01) |
| R4.07 | PRF-3, UX-2 | Confirmar el default al activar; modal con antes/después para `taxEnabled`, `taxActivity`, `taxDefaultCode`; `taxClassificationStatus` en producto | P2 | IA | back, admin | — | `store-settings-consistency.ts:36-37`, admin `configuration/general/index.tsx:81-84,138` | Cancelar no guarda | RTL | **PARCIAL** | modal antes/después en configuración; falta test RTL "cancelar no guarda" (lote 3, 2026-12-01) |
| R4.08 | ONB-1 | `taxEnabled` exige país CO | P2 | IA | back | — | `assertConsistentStoreSettings` | Activar con país ≠ CO falla | Unitaria | **HECHO** | taxEnabled exige país CO (cCalCod 57); tienda sin país solo se rechaza al activar (lote 3, 2026-12-01) |
| R4.09 | PRF-1 | Componente `StoreTaxSettings` separado de preferencias | P2 | IA | back | — | `configuration-schema.ts:30-45` | Restablecer preferencias no toca `taxEnabled` | Integración | **HECHO** | restablecer preferencias ya no apaga impuestos (keysForPreferencesReset) (lote 3, 2026-12-01) |
| R4.10 | PRD-18 | Aviso de productos con código que vence en < N días | P2 | IA | back, admin | — | `resolve-line-tax.ts:50,56-57` | Listado y aviso | Integración con `validTo` | PENDIENTE | R02 PRD-18 |
| R4.11 | ONB-9/PRF-5 | Rol en la cadena (`supplyRole[]`) y catálogo extensible (IBUA/ICUI del productor) | P2 | RC | back | R4.03 | `tax-catalog.ts:10-18` | Validación legal por rol | — | PENDIENTE | R02 ONB-9, PRF-5 |
| R4.12 | ONB-11/ONB-12 | `store_establishments`; ICA solo contable por municipio | P2 | RC | back | — | `store.entity.ts:18-21` | — | — | PENDIENTE | R02 |
| R4.13 | ONB-4, PRD-16, PRD-17, UX-4, UX-6, PRF-12 (P3) | `tradeName`; columna "precio incluye" en Excel y códigos desde `taxCategories`; aviso de `vat` legado; vista previa global de impacto | P3 | IA | back, hook, admin | — | `validateProductDataExcel.ts:81-83`, `useTaxes/helpers.ts:2` | — | RTL | **PARCIAL** | tradeName en back; sin campo en admin; resto pendiente (lote 3, 2026-12-01) |
## Fase 5 — Productos y multiactividad

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R5.01 | MUL-5 | `category_products.taxCode` + `eaId`; jerarquía producto → categoría → tienda | P2 | IA | back, admin, motor | ARC-1 (R9.06) | `resolve-line-tax.ts:48-53` | Jerarquía de 4 niveles | Unitaria | **PARCIAL** | jerarquía producto→categoría→actividad→tienda en back; sin UI admin; el hook POS no aplica categoría (R9.06) (lote 3, 2026-12-01) |
| R5.02 | MUL-1 | Default por unidad de negocio (CIIU secundario por categoría), con la regla actual 56→INC, otro→IVA | P1 | IA | back | R5.01 | `read-primary-activity.ts:25` | Venta mixta supermercado + restaurante con desglose esperado | E2E | **HECHO** | default por actividad de la categoría; caso 6 mixto verificado (lote 3, 2026-12-01) |
| R5.03 | MUL-2 | Regla por contexto EN_SITIO/PARA_LLEVAR/DOMICILIO (`product_tax_rules`) y contexto en la línea | P1 | RC | back, hook, motor | R5.01 | `resolve-line-tax.ts:48` | Casos validados por contador (caso 13) | Motor con dos contextos | PENDIENTE | R02 MUL-2; R01 caso 13 |
| R5.04 | MUL-3/MUL-4 | `eaId` en `product_models_sold` y `sale_tax_lines`; `taxReport` por actividad | P2 | IA | back | R5.01 | `register-sale.usecase.ts:271`, `tax-report.query.ts:55,70` | Reporte por actividad | Integración | **HECHO** | eaId en product_models_sold y sale_tax_lines; taxReport.byActivity (lote 3, 2026-12-01) |
| R5.05 | PRD-3/PRD-5/DSC-11 | `product_extra.taxCode` nullable; snapshot `tax` por extra/componente | P2 | IA | back, motor | — | `register-sale.usecase.ts:206-207,238-242` | Línea IVA19 con extra excluido | Motor | **PARCIAL** | motor grava extras con tax propio (13.900); back bloqueado por reparto de devoluciones (lote 3, 2026-12-01) |
| R5.06 | PRD-8 | Cantidad DECIMAL(12,3) y `unitOfMeasure` | P2 | IA | back, hook, motor | — | `sequelize-shopping-cart.model.ts:132` | 0,375 kg IVA incluido | Motor + integración | **BLOQUEADO** | alcance 30 módulos + columnas INTEGER con datos; plan de 6 pasos; requiere lote propio (lote 3, 2026-12-01) |
| R5.07 | PRD-7 | `itemType` BIEN/SERVICIO | P2 | IA | back, admin | — | modelo de producto | — | — | **PARCIAL** | itemType BIEN/SERVICIO en back con default por actividad; sin UI admin (lote 3, 2026-12-01) |
| R5.08 | PRD-10/DSC-10 | Tratamiento de cortesías (causar impuesto sobre el nominal con cargo a gasto, opcional por tienda) | P2 | RC | back, motor | — | `register-sale.usecase.ts:221`, `cart-totals.ts:155` | Decisión del contador | Cortesía IVA19 → 1.900 a gasto | PENDIENTE | R02, R03; R01 R1 |
| R5.09 | MON-14, TIP-10, PRD-2/6/9/11 (P3) | Toda línea sin snapshot → `NO_GRAVADO` con `taxEnabled`; producto sistema "Bolsa"; variantes, promociones, recetas-kit, arancel | P3 | IA | back, motor | — | `cart-totals.ts:154-157` | Caso 6-bis: base 50.000 | Motor | **PARCIAL** | línea sin código con taxEnabled → NO_GRAVADO (back + hook); resto de R5.09 pendiente (lote 3, 2026-12-01) |
## Fase 6 — Pagos, propinas y caja

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R6.02 | ACC-11/PAY-6, ACC-5 (liquidación) | Liquidación del adquirente: Dr 1110 + Dr 5305 (+ Dr 1355 ReteIVA) / Cr 1345 | P1 | RC | back, admin | — | `accounting/domain/chart.ts:76`, `posting-rules.ts` | Lote 100.000, 3 % → 1345 = 0 | Integración | PENDIENTE | R05 ACC-11; R01 caso 10 |
| R6.01 | PAY-3 | `SalePaymentInput[]`, suma = total, redondeo solo en efectivo, asiento por pago | P2 | IA | back, hook, comp | R3.07 | `payments/application/use-cases/register-sale-payment.ts:24` | Caso 11: 50.000 + 69.000, impuesto 19.000 una vez | Integración + propiedad "pagos no alteran impuestos" | **PARCIAL** | back listo: recordSplitPayments (2–4 medios, redondeo solo en efectivo) + un asiento con débito por pago; caso 11 verificado; hash de ventas de un pago intacto; falta UI POS; devoluciones de venta mixta fallan cerradas (REFUND_PAYMENT_UNSUPPORTED) (lote 4, 2026-12-01) |
| R6.03 | TIP-7/ACC-10 | Movimiento `TIP_PAYOUT` → Dr 2380 / Cr 1105; reporte por empleado | P2 | IA | back, admin | R2.03 | `cash-schema.ts:17` | 2380 queda en 0 tras pagar | Integración | **PARCIAL** | regla TIP_PAYOUT Dr 2380/Cr 1105 con test; falta migración del CHECK de cash_movements + empleado, caso de uso con tope, reporte y UI (lote 4, 2026-12-01) |
| R6.04 | TIP-12/REF-14 | Devolución de cargos (domicilio, propina) con asiento y reversión del impuesto del domicilio | P2 | IA | back | — | `sales_cancellations/domain/cancellation.policy.ts:46-60` | Cancelación con domicilio sin conciliación manual | Integración | **BLOQUEADO** | requiere devolver domicilio en sales_refunds (migración + refundEntry 4235/2408 + taxReportRefundsSql) y excluir propina (D-3); lote propio (lote 4, 2026-12-01) |
| R6.05 | TIP-2, TIP-11 | Propina sugerida (base y tope 10 %), pregunta al consumidor, "Propina voluntaria" en ticket | P2 | RC | back, hook, comp | R2.03 | `configuration-schema.ts:47` | Ley 1935 leída y validada | RTL | PENDIENTE | R04; R01 R18 |
| R6.06 | PAY-5 | Referencia de autorización obligatoria en CARD/TRANSFER | P2 | IA | back, hook | — | `register-sale-payment.ts:30` | Tarjeta sin referencia rechazada | Integración | **HECHO** | PAYMENT_REFERENCE_REQUIRED en CARD/BANK_TRANSFER; referencia en externalReference; campo en ModalSales (lote 4, 2026-12-01) |
| R6.07 | DSC-4, DSC-5/6, PAY-7, PAY-8 | Descuento condicionado; cupón de tercero como medio de pago; retenciones sufridas (1355); conciliación bancaria | P2 | RC | back | — | `cart-totals.ts:138-142` | Decisiones del contador | — | PENDIENTE | R03 |
| R6.08 | PAY-10..13, MON-9, DSC-8, PAY-4 (P3) | Respaldo legal del redondeo (RC); motor marca `toZero`; tope diario de 5395; front acepta DOWN; `fractionPolicy: reject` para precios; warning `DISCOUNT_CAPPED`; UNIQUE parcial de pago | P3 | IA | motor, back, hook | — | `cash-money.ts`, `checkout.ts:74`, `sale-pricing.ts:14` | Caso 12 completo | Propiedades | **PARCIAL** | UNIQUE parcial sale_payments (saleId,payId) COLLECTION CONFIRMED + migración 20261201150000; DISCOUNT_CAPPED pendiente (persisted-sale convierte warnings en invalid) (lote 4, 2026-12-01) |
## Fase 7 — Contabilidad, compras, inventario y costos

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R7.01 | INV-12 | RESTOCK `initial` obligatorio al crear o activar `manageStock`; migración de saldo de apertura; job de conciliación | P1 | IA | back | — | `stock/domain/stock-movement.ts:49`, `stock/infrastructure/repositories/sequelize.controller.repository.ts:85-105,498-500` | `stock == Σ delta` en los 23 productos | Invariante tras cada operación | **PARCIAL** | RESTOCK initial al crear; migración opening-balance (aditiva, idempotente); query stockReconciliation (inventory.read); falta alerta en admin inventory/Units; extras heredados fuera (lote 4, 2026-12-01) |
| R7.02 | ACC-16 | Rechazar `SUPPLIER_PAYMENT` sin compra o exigir clasificación a costo/gasto | P1 | IA | back, admin | — | `posting-rules.ts:201-202` | 2205 sin saldo deudor | Integración | **HECHO** | SUPPLIER_PAYMENT exige concepto OPERATING_EXPENSES (5195) o SUPPLIER_ADVANCES (1330); 2205 ya no se debita (lote 4, 2026-12-01) |
| R7.03 | INV-1/ACC-8/INV-4 | Módulo `purchases` (proveedor, número, líneas, impuesto descontable/no descontable); asiento Dr 1435 + Dr 2408 / Cr 2205 | P1 | RC | back, admin | R7.07 | nuevo módulo; retirar `bills.gql`/`suppliers.gql` (R3.05) | Caso 15: diferencia 7.600 (responsable IVA); restaurante INC: IVA a costo | Integración caso 15 | PENDIENTE | R05; R01 caso 15 |
| R7.04 | INV-3/INV-11, ACC-6/INV-8 | `unitCostMinor` en RESTOCK y `product_models_sold`; promedio ponderado; Dr 6135 / Cr 1435 por venta | P1 | IA | back | R7.03 | `product_models_sold`, `recordSaleCollection` | Comprar 10 a 100 y 10 a 200, vender 5 → 6135 = 750 | Integración | PENDIENTE | R05 |
| R7.05 | INV-9 | `recipes(productId, ingredientId, qty, unit)` y descuento por explosión | P1 | IA | back, admin | R7.04 | `inventory-ledger.ts:130-131` | Plato descuenta insumos y costea | Integración | PENDIENTE | R05 INV-9 |
| R7.06 | ACC-13 | Pasivo 2810 al aprobar devolución externa; 4175 `normalSide=DEBIT` | P2 | RC | back | — | `posting-rules.ts:145-180`, `chart.ts:71` | Pendiente → pasivo; confirmada → 0 | Integración | PENDIENTE | R05 ACC-13 |
| R7.07 | ACC-7 | Concepto `TAX_PAYABLE_BAG`; alerta si tienda responsable vende con `taxEnabled=false`; cuentas INC/propina definidas | P2 | RC | back | — | `posting-rules.ts:41-58` | Línea de pasivo de bolsa separada | Integración | PENDIENTE | R05 ACC-7 |
| R7.08 | ACC-20, ACC-18, ACC-14, ACC-15, ACC-9 | Replay y apertura contable; cierre de período; tercero en líneas; anticipos 2805; CxC 1305; impuesto no descontable al costo | P2 | IA | back | R7.03 | `ledger.ts:56-102` | Replay = mismo hash | Integración | PENDIENTE | R05 |
| R7.09 | INV-2, INV-5..7, INV-13 | Maestro de terceros; devoluciones a proveedor; WASTE/EXPIRED con costo; INTERNAL_USE/TRANSFER; liberación de reservas en cancelación sin cobro | P2 | IA | back | R7.04 | `adjust-inventory.usecase.ts:32-71` | — | Integración | PENDIENTE | R05; TAREAS:59 |
| R7.10 | Mapeos | Reclasificar `UNCLASSIFIED_CHARGES` y editar cuentas/mapeos (TAREAS, Incremento 2) | P2 | IA | back, admin | — | `accounting` | — | — | **HECHO** | updateAccountingMapping (finance.update, solo asientos futuros, bitácora) + reclassifyUnclassifiedCharges (asiento ADJUSTMENT, tope 2815); tabla editable en admin (lote 4, 2026-12-01) |
| R7.11 | ACC-12, ACC-17 (P3) | Cuenta de descuentos opcional; umbral de aprobación de faltantes | P3 | RC | back | — | `posting-rules.ts:263-315` | — | — | PENDIENTE | R05 |

## Fase 8 — Documento fiscal electrónico (DIAN)

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R8.01 | DIAN-1 | Elegir proveedor tecnológico, contrato, ambiente de habilitación | P0 | RA | — | — | — | Contrato y credenciales de pruebas | — | PENDIENTE | R06 |
| R8.02 | DIAN-1/DIAN-2/DAT-7/ACC-5 | Módulo `fiscal_documents` (CUDE, XML ref, QR, estado, respuesta), `FiscalDocumentPort` y adaptador simulado; ticket con CUDE/QR | P0 | IA | back | R8.03 | nuevo módulo; `receipt-printer.ts` | Venta → documento Pendiente → simulador devuelve CUDE → Aceptado | E2E con simulador | PENDIENTE | R06 DIAN-1/2 |
| R8.03 | DIAN-3/ONB-10 | `fiscal_numbering_ranges` + bloque `invoicing` en el perfil; consecutivo con `SELECT … FOR UPDATE` en la tx de venta; alerta de rango/vigencia | P0 | IA | back, admin | R4.02 | `register-sale.usecase.ts` | N ventas paralelas → consecutivos únicos y contiguos | Concurrencia en PG | PENDIENTE | R06 DIAN-3 |
| R8.04 | DIAN-4 | Nota de ajuste desde devolución y cancelación; `fiscalStatus` como máquina de estados | P0 | IA | back | R8.02 | `sales_cancellations/...repository.ts:138`, `manage-sale-refunds.usecase.ts` | Devolución parcial → nota con base e impuesto = split | Integración | PENDIENTE | R06 DIAN-4 |
| R8.05 | — | Integración real y set de pruebas DIAN | P0 | RA | back | R8.01..04, R8.08 | adaptador | Habilitación aprobada | Set de pruebas DIAN | PENDIENTE | — |
| R8.06 | DIAN-5/SEC-9 | `fiscal_outbox` con backoff, estado `CONTINGENCY`, transmisión ≤ 48 h, idempotencia por CUDE/consecutivo | P1 | IA | back | R8.02 | — | Caso 18: proveedor 503 + webhook duplicado sin duplicar nada | Caos | PENDIENTE | R06 DIAN-5 |
| R8.07 | DIAN-7 | Adquirente: consumidor final 222222222222 o cliente identificado | P1 | IA | back, hook | R8.02 | `register-sale.usecase.ts:150-153` | XML con AccountingCustomerParty | E2E | PENDIENTE | R06 DIAN-7 |
| R8.08 | SEC-8 | Credenciales y certificado en vault/KMS por tenant | P1 | RA | back | — | — | Nada en claro en BD ni en `.env` | Revisión de seguridad | PENDIENTE | R06 SEC-8 |
| R8.09 | Tope 5 UVT | Decidir bloqueo/aviso/factura sobre 5 UVT antes de impuestos | P1 | RC | back | — | — | Decisión escrita | — | PENDIENTE | R01 §5.4 |
| R8.10 | Operación interina | Procedimiento con facturador externo: misma venta, mismos valores, nota de ajuste externa, conciliación diaria Venty ↔ facturador | P1 | RC | docs | R2.09 | — | Viabilidad firmada por contador (SPEC §42.14) | Conciliación de piloto | PENDIENTE | SPEC §28 |
| R8.11 | REF-3, DIAN-10 | Separar ajuste fiscal del pago de devolución; reporte "Facturas emitidas" | P2 | RC | back, admin | R8.04 | `report-catalog.ts:320-327` | — | — | PENDIENTE | R04, R06 |

## Fase 9 — Datos, concurrencia, seguridad y arquitectura

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R9.01 | SEC-01 | Activar permisos de caja (`VENTY_CASH_VALIDATE_PERMISSIONS`) con roles definidos por el dueño | P1 | IA | back | Definición de roles | `operation-policies.ts` | Roles activos en producción multiusuario | Integración por rol | PENDIENTE | TAREAS SEC-01 |
| R9.02 | `.env` versionado | Sacar `.env` del back de git y rotar secretos | P1 | RA | back | — | `.env` | Sin secretos en el historial vigente | `git ls-files` | PENDIENTE | R06 SEC-8; memoria de push |
| R9.03 | T-01, TBL-4/CON-18 | CI con Postgres para concurrencia, caja y migraciones | P2 | IA | back | — | `__tests__` de concurrent-sales, tables, pending_sales, cash | Mismos tests verdes en PG | CI PG | **PARCIAL** | sandbox con TEST_DB=postgres + workflow integration-postgres.yml (postgres:16); sin Postgres/docker local: no ejecutado en PG (lote 5, 2026-12-01) |
| R9.04 | TBL-5/CON-17 | Migración de UNIQUE `pCodeRef`: fallar o bloquear ventas del tenant hasta deduplicar | P2 | IA | back | — | migración del índice | Tenant con duplicados no queda sin UNIQUE | Migración sobre tenant sucio | **HECHO** | migración 20261201170000: falla con SALE_DUPLICATE_PCODEREF (sin borrar datos), CONCURRENTLY + detección INVALID (lote 5, 2026-12-01) |
| R9.05 | DAT-12, DAT-13 | Índices en `Model.init`; FK `ON DELETE RESTRICT`; migración en transacción (PG) | P2 | IA | back | — | `20261130140000-sale-tax-snapshot.ts:50-67`, `sequelize-sale-tax-line.model.ts` | `showIndex` con UNIQUE en ambos dialectos | Migración | **HECHO** | SALE_TAX_LINE_INDEXES en Model.init y migración; up en transacción (PG); FK ON DELETE RESTRICT solo PG (NOT VALID si huérfanos) (lote 5, 2026-12-01) |
| R9.06 | DAT-5/DIAN-8 | Congelar `family` y `dianCode` en la fila vendida | P2 | IA | back | — | `product_models_sold` | Renombrar código no altera reporte histórico | Integración | **HECHO** | taxFamily/taxDianCode congelados en product_models_sold y sale_tax_lines (migración 20261201172000); reporte usa el congelado con fallback al catálogo (lote 5, 2026-12-01) |
| R9.07 | ARC-1 | Mover `resolveLineTax` y `activityFromCiiu` al motor; borrar réplicas de hook y admin | P2 | IA | motor, back, hook, admin | R1.02 (nueva publicación: RA) | `line-tax.utils.ts:28-60`, `taxPreview.ts:78-121`, `taxSettings.ts:54-70` | Test de contrato con la misma tabla | Contrato | PENDIENTE | R06 ARC-1 |
| R9.08 | ARC-4 | `taxCategories` `cache-and-network` y refresco; invalidar `storeTaxProfile` | P2 | IA | hook, admin | — | `useTaxes/index.ts:46-58` | POS abierto se actualiza antes de cobrar | E2E | **HECHO** | taxCategories cache-and-network + refetchOnFocus en POS; edición de producto desaloja catálogo (lote 5, 2026-12-01) |
| R9.09 | MON-1, MON-3 (resto) | Mesa, recibo y `order-total` con el motor; regla ESLint contra `parseFloat`/`toFixed` en dinero | P2 | IA | hook, back | — | `table-session-cart.utils.ts:56-96`, `useCart/index.ts:295`, `useSales/index.ts:1241`, `order-total.ts:182`, `receipt-totals.ts:82-85`, `tax-report.ts:44,116-117`, `sale-pricing.ts:34-35` | Propiedad front == motor | Propiedades | **HECHO** | carrito/ventas/recibo en centavos exactos; regla ESLint contra parseFloat/toFixed en dinero (pkg-hook y config plana del back); mesa ya usaba motor; order-total sin uso (decidir) (lote 5, 2026-12-01) |
| R9.10 | ARC-3/D-01 | Scalar `Money` (string) para montos fiscales; columnas `*Minor` | P2 | IA | back, hook, admin | — | `taxes/interfaces/graphql/schema.gql:43-60` | Round trip 0,1+0,2 | Contrato | **PARCIAL** | scalar Money en montos fiscales de taxes (back, hook, admin); columnas *Minor (D-01) BLOQUEADAS (lote 5, 2026-12-01) |
| R9.11 | Propiedades | Suite de propiedades con semilla (brief §26) | P2 | IA | motor, back | — | `test/` | ≥ 10.000 semillas sin fallo | Propiedades | **HECHO** | suite de propiedades con semilla (1.000 en npm test; 10.000 en test:properties); detectó y se corrigió bug de reparto de descuento con bolsa incluida en extras (lote 5, 2026-12-01) |
| R9.12 | CON-12/ARC-11, TBL-8/CON-14/REF-11, SEC-1/2/7, MON-5/6/7/11, DAT-3/11, REF-7, REF-13, TBL-3, TIP-5, DSC-7/9, UX-7, TBL-10/ARC-7/UX-12 (P3) | Perfil con `tx`; outbox de eventos; limpiar inputs; logs; desempate único; versión del paquete en la venta; `sale_refund_events`; filtros `isEffectiveSale`; división de cuentas; cargo por servicio; panel "estimado"; desglose expandible | P3 | IA | todos | — | según hallazgo | — | — | PENDIENTE | R03, R04, R06 |

## Fase 10 — Migración de tenants, piloto y distribución

| ID | Hallazgo | Descripción | Prio | Cat | Repo | Deps | Archivos | Aceptación | Pruebas | Estado | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|
| R10.01 | SPEC §32 | Script de diagnóstico por tenant (solo lectura): perfil, jurídica + no responsable, productos sin clasificar, `vat` legado, duplicados `pCodeRef`, kardex, 1345, ventas sin versión | P1 | IA | back | — | `scripts/` | Informe por tenant sin escribir | Ejecución en copia local | **HECHO** | npm run tax:diagnostics (solo lectura: READ ONLY en PG, query_only en SQLite), 10 chequeos (lote 5, 2026-12-01) |
| R10.02 | Decisiones §42 | Cerrar por escrito las decisiones del contador/abogado | P1 | RC | docs | — | SPEC §42 | 17 puntos con respuesta | — | PENDIENTE | R01 §5-6 |
| R10.03 | PRF-12 | Simulación `taxProfileImpact` y respaldo antes de activar | P2 | IA | back, admin | R4.01 | — | Conteo por código antes de guardar | Integración | **HECHO** | query taxProfileImpact (settings.read) + conteo por código en el modal antes/después (lote 5, 2026-12-01) |
| R10.04 | — | Piloto restaurante INC con facturador externo y conciliación diaria | P1 | RA | — | R1.03, R2.*, R8.10 | — | 30 días sin diferencias | Conciliación | PENDIENTE | — |
| R10.05 | — | Despliegue progresivo por modalidad según SPEC §43; rollback probado | P1 | RA | todos | R10.04 | — | Criterios §43 cumplidos | Ensayo de rollback | PENDIENTE | — |

---

## Registro de avance

### Lote 1 — 2026-12-01 (14 tareas HECHAS)
R2.01–R2.11, R3.01, R3.02, R4.01. Verificación global: back 143 suites / 1.140 tests, `tsc` 0; pkg-hook 28 / 274; admin 80 / 474; pkg-components (TableSessionPanel, SettingsPanel, GenerateSales) 78; motor 15/15. Mutantes por guard en cada tarea (registro en los informes de los agentes).

Hallazgos nuevos durante el lote (pendientes de priorizar):
- N1 (P2) `sales_refunds/.../sequelize-sale-refunds.repository.ts:105` `withItems` no expone `taxCode/taxRate/taxBaseMinor/taxAmountMinor`: la UI de devoluciones no puede mostrar el impuesto revertido.
- N2 (P2) Días civiles en UTC fuera de reportes: `cash_management/application/use-cases/unlinked-sales.ts:7`, `stock/domain/services/weekly-stock-comparison.ts:45`.
- N3 (P3) Si el perfil fiscal carga después de aplicar un descuento, el carrito no se recalcula solo (checkout bloqueado hasta reaplicar).
- N4 (P2) R2.10: la compensación del alta (borrar tienda si falla el perfil) exige propietario en sesión; sin sesión queda solo en log.
- N5 (P2) R2.04 en Postgres solo probado con QueryInterface simulado (cubrir en R9.01).

### Lote 1 — re-auditoría y remediación (3 vueltas, 2026-12-01)
- Vuelta 1: 1 BLOCKER + 8 DEBERÍA → corregidos: `$tip` en mutaciones de caja controlada y domicilio (B1); pending-sales con bloqueo de fila + marcador (D1) y `remove` sin borrar COMPLETED (D2); `revenueExcludingTax` sin `taxDeliveryTotal` (D3); "factura"→"comprobante" (D4); `taxKey` en migración creadora (D5); compensación del alta veraz (D6); zona del comercio en reportes/conciliación/admin (D8); D7 falso positivo con test.
- Vuelta 2: 0 BLOCKER, 6 DEBERÍA → corregidos en vuelta 3: zona del comercio en dashboard; reporte fiscal en hora legal de Colombia (decisión documentada, `TAX_REPORT_TIMEZONE`; exportes con `financial.taxes` se generan en Bogotá); plantilla masiva sin categoría fiscal + `taxCode` ignorado sin permiso; orden en espera cerrada se desvincula del carrito; borrado de schema pendiente registrado en `public.pending_schema_drops`; permiso al crear con impuesto heredado = falso positivo (test reforzado).
- Verificación final: back 150 suites / 1.171 tests, `tsc` 0; pkg-hook 286; admin 81 / 476; pkg-components 78; motor 15/15.

Pendientes de decisión (propietario):
- D-1 Reporte fiscal y diario contable en hora legal de Colombia aunque el comercio configure otra zona (elegido; confirmar).
- D-2 Prioridad zona del comercio > navegador en reportes (elegido; confirmar).
- D-3 La propina no se reembolsa en devoluciones (comportamiento actual; documentar como política).
- D-4 Solo el propietario cambia la fiscalidad del producto (R2.08; confirmar si un administrador no propietario debe poder).

Hallazgos nuevos (backlog):
- N6 (P2) `sales.resolver.ts:26` y `stock.resolver.ts:122` usan `normalizeDashboardFilter` sin la zona del comercio.
- N7 (P2) jest de pkg-hook solo encuentra `*.test.ts`: los `*.test.tsx` existentes no corren.
- N8 (P2) `sales_refunds`/`sales_cancellations` con Bogotá fijo.
- N9 (P0, RA) lock de los 3 repos en `exact-cart-totals` 15.0.0 vs `package.json` 16.0.0 → requiere publicar (R1.02/TAX-PUB).

### Lote 2 — 2026-12-01
R1.04, R3.03–R3.08, N6, N8 HECHOS (R3.03 contabilidad de bolsas y R3.08(c) bloqueados). Verificación: back 158 suites / 1.205 tests, `tsc` 0; pkg-hook 286 + build; admin 82 / 481.
Bloqueos / decisiones nuevas:
- N7 (RA) tests `.tsx` de pkg-hook requieren instalar devDeps: `npm i -D @testing-library/react@16 @testing-library/dom@10 jest-environment-jsdom@30 @babel/preset-react@7` (riesgo: reinstalar puede reemplazar el enlace de exact-cart-totals).
- D-5 Concepto contable propio para bolsas (249510): requiere fecha de corte o nueva versión del motor fiscal (idempotencia del replay).
- N10 (P1, RA) `vercel.json` apunta a `./build/app.js` inexistente (configuración de despliegue).
- N11 (P1) `shared/infrastructure/mail/legacy-email.sender.ts` importa JS de `api/lib/utils` que `tsc` no compila (sin allowJs): el correo falla en producción (preexistente).
- N12 (P2) exporte de `financial.taxes` sin la sección de conciliación; `loadRevenueEvents`/`cohort` sin agregación SQL por día civil; rama Postgres de `civilDaySql` sin probar.
Re-auditoría lote 2 (3 vueltas, 2026-12-01): cerrados 1 BLOCKER de permisos (exporte por reportId con reportGrants/canAccessReport), 1 BLOCKER de devoluciones fiscales de ventas anuladas (filtro de venta concluida en taxReportRefundsSql y taxDetailRefunds) y los DEBERÍA siguientes: byPaymentMethod (solo ventas concluidas, respaldo legacy, monto aplicado y redondeo), P&G clasificado por concepto, reporte fiscal siempre en Bogotá, ajuste de conciliación por diferencia de fecha venta/cobro, CLI de migración de tenants (tenant-cli.ts con exit 1 ante fallos e ignorando la bandera de arranque). Falsos positivos: negate("0.00"), civilDaySql en Postgres (timestamptz). Verificación: back 160 suites / 1.225 tests, `tsc` 0; pkg-hook 286 + build; admin 82 / 483.
Pendientes nuevos: D-6 (contador) domicilio propio como ingreso operacional en el P&G; N13 (P2) pepeline.yaml corre Node 14 con ts-node sobre código ES2022 (subir node-version); N14 (P3) pepeline.yaml sin `permissions`/`persist-credentials: false`.

### Lote 3 — 2026-12-01
Fases 4–5 (IA). Verificación: motor 17/17; back 164 suites / 1.267 tests, `tsc` 0; pkg-hook 286 + build; admin 82 / 487. R4.10 sin iniciar (presupuesto). RC fuera: R4.03, R4.05, R4.11, R4.12, R5.03, R5.08.
Decisiones nuevas: D-7 franquicia + no responsable de IVA → NO_GRAVADO (decidido por el agente; confirmar); D-8 tienda sin país: se permite editar si ya tenía impuestos activos; D-9 con taxEnabled y sin default, las líneas se registran NO_GRAVADO (cabecera fiscal y sale_tax_lines con impuesto 0).
Re-auditoría lote 3 (3 vueltas + revisor externo, 2026-12-01): cerrados el BLOCKER POS↔back (el POS usa taxPreview del back; rechazo `pricing.mismatch` con refresco del catálogo), perfil versionado (materialización al escribir, superseded, cancelar programados), reset fiscal con modal, byActivity con filas Domicilio/Devoluciones (Σ = totals), loadProfile(at), país CO solo en cambios fiscales, eaState activo. Falso positivo: queries de categoría con productos (no alimentan el carrito). Verificación: motor 17/17; back 166 suites / 1.280 tests, tsc 0; pkg-hook 294 + build; admin 83 / 495.
Abiertos del revisor externo (siguiente pasada): N15 (P2) el reintento tras pricing.mismatch no actualiza el precio unitario (solo impuestos) y el mensaje promete más; N16 (P2) si falla productFoodsOne al refrescar, la línea pierde effective* (conservar los anteriores); N17 (P2) merchant-legal.resolver devuelve error.message crudo sin log; N18 (P3) byActivity: verificar que la actividad salga de product_models_sold y no de sale_tax_lines con eaId null por código compartido; N19 (P3) constante muerta CREATE_SHOPPING_CARD_TO_USER_STORE en admin clients/queries.js. A documentar: loadTaxProfile(at) solo versiona régimen/franquicia (settings y actividad son actuales); store_legal_profiles puede quedar atrasada hasta el siguiente cambio (las versiones son la fuente de verdad). Falso positivo: save-store-legal-profile solo corre al crear la tienda (sin versiones previas).
Pasada corta (2026-12-01): N15 (el reintento actualiza precio unitario y avisa el cambio), N16 (sin dato fresco conserva precio y effective*), N17 (LegalProfileError; errores inesperados con LogDanger y mensaje genérico), N19 (constante muerta borrada) CERRADOS. Las mesas siguen protegidas por TABLE_SESSION_PRICES_CHANGED + reprice en el back. Verificación: back 167 / 1.282, tsc 0; pkg-hook 295 + build; admin 83 / 495.

### Lote 4 — 2026-12-01
Fases 6–7 (IA), excluyendo lo que depende del módulo de proveedores/compras (R7.03, R7.04, R7.05, R7.08, R7.09: tras la auditoría final del usuario) y RC (R6.02, R6.05, R6.07, R7.06, R7.07, R7.11). Verificación: motor 17/17; back 170 suites / 1.326 tests (3 de 4 corridas verdes: N20 intermitente sin identificar), tsc 0; pkg-hook 298 + build; admin 84 / 496.
Nuevos: N20 (P2) test intermitente en la suite del back; N21 (P2) `updateProductFoods` convierte stock 0 en 1 (`products.resolver.ts:338`); D-10 tarjeta/transferencia exigen referencia de autorización (cambio de UX en caja; confirmar).
Re-auditoría lote 4 (3 vueltas + revisor externo, 2026-12-01): cerrados 2 BLOCKER de mapeos (conceptos protegidos, cuenta exclusiva, saldos por cuentas históricas) y DEBERÍA: lock de reclasificación y de mapeos por tienda, accountingConcept persistido (migración 20261201160000), bitácora en accountingDDL, apertura de stock (errores reales abortan; filtros manageStock/no archivados; alerta admin), split deshabilitado (PAYMENT_SPLIT_NOT_ENABLED), financial-period desde sale_payments (COUNT DISTINCT payId), índice UNIQUE con pre-chequeo de duplicados + CONCURRENTLY + detección INVALID (migración y health), conceptBalanceMinor rechaza cuentas compartidas, volver a la cuenta por defecto permitido, N20 (flush del outbox en teardown). Falso positivo: H10 Postgres civilDaySql ya cerrado; orden de migraciones (el runner corre todas las DDL antes que las DML: umzug.config.ts:154-159). Verificación: back 1.377 tests (3 suites no verificables por cambios ajenos en curso en pos_print_manager y pos_print_core/adapters), pkg-hook 298, admin 497.
Abiertos del revisor externo: N22 (P2) SPLIT_PAYMENTS es objeto mutable exportado (congelar); N23 (P2) settleInventoryFlushes `.catch(() => 0)` descarta errores del flush sin log; N24 (P2) tope de 2815 es best effort frente a ventas/devoluciones concurrentes (documentar o lock común); N25 (P3) updateProductFoods fuerza stock||1 → RESTOCK inicial fantasma (ver N21).
A documentar en el PR/deploy: migraciones antes que el código (health check ready=false bloquea cobros si falta 150000/160000); vigilar CASH_DUPLICATE_COLLECTIONS y CASH_INDEX_INVALID por tenant; externalReference sin unicidad ni CHECK; SUPPLIER_PAYMENT legacy con concepto NULL (no re-contabilizables).

Pasada corta (2026-12-01): N22 (SPLIT_PAYMENTS congelado; tests por inyección), N23 (LogDanger en errores inesperados del outbox), N24 (asientos que debitan 2815 toman el lock por tienda: posCharge legacy negativo), N25/N21 (updateProductFoods respeta manageStock/stock; stock 0 sin movimiento) CERRADOS.

### Lote 5 — 2026-12-01
Fases 9–10 (IA). Fuera: R9.01 (roles del dueño), R9.07 (requiere publicar el motor), R9.02/R10.04/R10.05 (RA), R10.02 (RC), R9.12 (P3), fase 8 DIAN (depende de R8.01; posible lote con adaptador simulado). Verificación: motor 19/19 + 10.000 semillas; back 177 suites / 1.357 tests (sin pos_print_manager, ajeno en curso), tsc 0; pkg-hook 306 + build; admin 85 / 502.
Nuevos: N26 (P3) order-total.ts sin consumidores (decidir migrar o borrar); N27 (P2) workflow Postgres sin ejecutar; N28 (P3) devoluciones sin familia congelada (usan catálogo vigente).
Re-auditoría lote 5 (3 vueltas + revisor externo, 2026-12-01): cerrados BLOCKER de migraciones que abortaban la cadena (ensureUniqueIndex sin abortar + repair:unique-indexes + alerta UNIQUE_INDEX_MISSING; freeze-tax-family renombrada a 20261201165000 para correr antes de FK/índices; withLockRetry), orden único de locks en ledger.insertEntry, FK NOT VALID reportada, lock_timeout, NaN/precios inválidos bloquean el cobro (incl. extras), Money con tolerancia y 2 decimales fijos, repair falla con schema inexistente. Verificación: back 179 suites / 1.368 tests, tsc 0; pkg-hook 309 + build; admin 516; motor 19 + 10.000 semillas.
Abiertos del revisor externo: N29 (P1) try/catch de migraciones 170000/150000/171000 y unique-index capturan cualquier error (deben relanzar lo que no sea lock_timeout/23505/57014); N30 (P1) si una migración de columnas falla, tenant-runner solo avisa y el tenant sirve ventas con modelo adelantado (comentarios de lock-retry/165000 mienten): marcar el tenant no disponible o reintentar; N31 (P2) FK ausente no se reporta (diagnóstico solo ve NOT VALID); N32 (P2) alerta de índices no corre con RUN_TENANT_MIGRATIONS_ON_BOOT=false ni si up() lanza; N33 (P2) statement_timeout 60s fijo en CONCURRENTLY sin override en repair; N34 (P2) lockStoreMappings es UPDATE (escribe WAL) y afecta 0 filas si falta la fila de mapeo (usar SELECT FOR UPDATE y exigir 1 fila); N35 (P2) sumMoney del admin suma 0 ante montos no parseables; N36 (P3) alreadyEnforced acepta UNIQUE parcial; riesgo de venta duplicada sin UNIQUE pCodeRef (lock por pCodeRef no hecho).
ATENCIÓN commit: el `.env` del back aparece en staging (M) según el revisor externo; no inspeccionado (regla de permisos). Revisar antes de cualquier commit.
Pasada corta (2026-12-01): N29 (isExpectedDdlConflict: solo 55P03/57014/23505 y SQLite unique se toleran; el resto se relanza y la migración se reintenta), N30 (tenants con migraciones fallidas marcados; registerSale responde TENANT_SCHEMA_OUTDATED sin tocar la BD; reintento en segundo plano con backoff 1→30 min), N32 (alerta de índices siempre, también con el flag de arranque en false), N34 (lockStoreMappings: SELECT FOR UPDATE en PG, exige 1 fila → ACCOUNTING_MAPPING_MISSING) CERRADOS. Quedan N31, N33, N35, N36 (P2/P3) y el lock por pCodeRef.

### Red team financiero (2026-12-01)
Informe: `docs/audits/FINANCIAL-RED-TEAM-REPORT.md` · Trazabilidad: `docs/checklists/FINANCIAL-RED-TEAM-READINESS.md` · Fuentes: `docs/audits/red-team/01…07`. Solo SQLite.
Hallazgos: 45 con ID (P0 1 · P1 6 · P2 6 · P3 32). Corregidos 21; abiertos 24. Mutantes: 98 (90 muertos / 8 vivos, 1 equivalente).
- **Cerrados con evidencia:**
  - **RT-08-01 (P0):** `useSales` enviaba los adicionales con `reservedStock`/`availableStock` y GraphQL rechazaba `ExtProductFoodInput`. Corregido con la lista blanca `extra-input.utils.ts` + test + mutante.
  - **Vuelta 1:**
    - H1 RT-04-01: referencia de pago.
    - H2 RT-06-01: WS autenticado.
    - H3 RT-05-02: restock con transacción + lock.
    - H4 RT-05-01: no-op si `manageStock` no cambia.
    - H5 RT-06-04: `SaleValidationError`.
    - H6 RT-06-03: permiso al cambiar de categoría.
    - H7 RT-05-03: re-reserva de pendientes.
    - H8: subscriber muerto retirado.
    - H9 N28: familia congelada en devoluciones.
    - H10 RT-02-01: P&G `incomplete`.
    - H11: inválido → error en el motor, el ticket, `tax-report`, `sumMoney` y `record-operations` (RT-01-02/06/07, RT-06-06, RT-02-03).
    - H12 N36.
    - H13 N31.
    - H14: prueba de DOWN (RT-04-03).
    - H16: RT-05-06.
    - RT-02-02 y RT-02-04.
  - **Vueltas 2-3:** R1 (WS con revalidación cada 30 s), R2 (permiso solo con `taxEnabled`), R4 (`recommitWaitlist`) y R5 (eventos de stock después del commit).
  - **Falsos positivos:** R3, R6, R7, R8 y "v15 en el admin".
- **Decisiones:**
  - D-11 (contador, RT-03-01 P1): CIIU 56 frente a NO_GRAVADO explícito.
  - D-12 (propietario, RT-06-02): rol y umbral de cortesías.
  - D-13 (propietario, RT-03-04): bloquear o marcar los productos sin clasificar.
  - D-14 (contador, RT-03-02): INC de la bolsa regalada.
  - D-15 (contador): rótulo definitivo del P&G.
  - Confirmar D-10 y D-4.
- **Pendientes:**
  - H15 / RT-03-03 (bolsa como extra): BLOQUEADO por R5.05.
  - Carrera del restock de extras (`product-extra.resolver.ts:204`).
  - Verificación en PG de RT-05-02/04/05 y H13 (R9.03/N27).
  - P3 abiertos: RT-01-01/03/05/08, S-01, RT-02-05..08, RT-03-05/07, RT-04-02/04/05, RT-05-07/08, RT-06-05/07/08.
  - Tests de contrato front→back con filas reales de la consulta (lección de RT-08-01).
- **Scripts del back:** `test:financial`, `test:accounting`, `test:tax`, `test:financial:reconciliation`, `test:financial:stress` y `test:financial:properties`. Resultados en el informe §12.
- **Verificación final:** back 197 suites / 1.634 tests, `tsc` 0 (sin `pos_print_*`); pkg-hook 337 + build; admin 539; motor 28 pass + 2 todo; `test:properties` y `test:properties:redteam` en verde.

### Decisiones del propietario (2026-12-01)
- D-11 (RT-03-01): un NO_GRAVADO explícito de la tienda gana sobre el default INC de una categoría CIIU 56. Nuevo flag "responsable de INC" en el perfil fiscal; CIIU 56 solo aplica INC si está activo. (Validación del contador recomendada.)
- D-12 (RT-06-02): permiso nuevo para descuentos/cortesías; cajeros pueden descontar hasta un % configurable; cortesías y descuentos mayores exigen el permiso; se registra quién lo aplicó.
- D-13 (RT-03-04): producto sin clasificar se vende como NO_GRAVADO pero marcado "sin clasificar" en snapshot y reporte fiscal (columna aparte) + aviso en POS y diagnóstico; no bloquea.
- D-14 (RT-03-02): la bolsa regalada causa INC $73 a cargo del comercio (gasto), sin cobrarlo al cliente.
- D-15: rótulo neutro del P&G hasta tener costo de ventas (módulo de compras).
- D-10: referencia obligatoria en tarjeta/transferencia — confirmada.
- D-4: fiscalidad de producto/categoría: dueño o settings.update — confirmada.
Implementación de decisiones (2026-12-01): D-11 HECHO (incResponsible en perfil versionado; NO_GRAVADO explícito gana sobre CIIU 56; derivado legacy conserva INC); D-13 HECHO (taxSource en product_models_sold, fila "Sin clasificar" en reporte fiscal/exporte/diagnóstico, aviso no bloqueante en POS); D-12 HECHO (permiso orders.approve; maxDiscountPercent default 10; validado al cobrar y al guardar pendiente; discountAppliedBy = quien guardó el pendiente o quien cobra; SUPERADMIN lo recibe, el dueño lo concede a otros roles); D-14 HECHO (motor taxBorneByMerchant; asiento Dr 5195 / Cr 2495; venta de total 0 contabilizada; devolución de bolsa por unidad 73). Migraciones ordenadas por timestamp (sortMigrationPaths). Pendientes: D-16 ¿revertir INC asumido al devolver bolsa regalada?; D-17 ¿allowFeeOverride de domicilio exige permiso?; UI de incResponsible (no hay formulario de perfil legal).

### Reanudación — 2026-12-05
Estado y plan: `POS-Knowledge-Base/20-Risks-and-Technical-Debt/Auditoria-tributaria-estado-y-plan.md`. Rama de trabajo actual: `fix/sale-attendant-hardening` (contiene `feat/tax-engine`, que queda obsoleta).
Verificación (SQLite, árbol de trabajo): `test:tax` 27/224, `test:accounting` 15/207, `test:financial:reconciliation` 8/104, `test:financial` 13/241, `tsc` 0. No ejecutado: suite completa, pkg-hook, admin, motor, propiedades, stress, PG.
Deriva respecto a las tablas de arriba (sin editar los estados originales):
- R1.04 y R9.03: `deps-integrity.yml` e `integration-postgres.yml` no están en esta rama ni en `main` (solo en `feat/tax-engine` y `publish/workflows-1.0.6`). REGRESIÓN.
- R1.01: motor en `main` (`9611811`), `package.json` 17.0.0, sin tag; CHANGELOG termina en 16.0.0. PARCIAL.
- R1.02/R1.03: back y admin usan `vendor/exact-cart-totals-16.0.0.tgz`; pkg-hook declara `16.0.0` del registro (última publicada 15.0.0). Tarball 16 vs fuente 17 sin comparar.
- R9.02: `.env` sin rastrear desde `4a780c5`; sigue en el historial; secretos sin rotar. PARCIAL.
- R7.04/R7.08: cimientos de compras (`thirdPartyId` en asientos, `unitCostMinor`/`valueDeltaMinor` en kardex, tipos de origen de compras) sin reglas ni módulo. PARCIAL.
- R4.02/R4.06/R4.13/R5.07 y D-11: sin formulario en el admin para perfil legal, `incResponsible`, `isFranchise`, `tradeName`, `itemType`.
- R3.05: `src/api` conserva 175 archivos rastreados; confirmar qué sigue cableado.
Observaciones nuevas: O1 `INC_BOLSA` sin vigencia 2027 (`tax-catalog.ts:75-78`); O3 `NO_RESPONSABLE_IVA` no neutraliza `INC_BOLSA` (`resolve-line-tax.ts:99`, validación legal); O4 la conversión a `NO_GRAVADO` borra exento/excluido en el snapshot del no responsable.

### Dictamen con criterio de contador — 2026-12-05
Documento: `POS-Knowledge-Base/07-Financial-Engine/Dictamen-contable-y-tributario.md`. No es un dictamen firmado. Hallazgos nuevos (PENDIENTES, sin código tocado):
- C1 **HECHO en backend y réplicas** (2026-12-05, sin commit): campo `vatResponsible` nulo por defecto en `store_legal_profiles` y en el snapshot de versiones (migración public `20261205100000-store-legal-vat-responsible`, aditiva); efectivo = declarado ?? derivado del régimen (`isVatResponsible`, `tax-profile.ts`); reglas `vatResponsibilityMismatch` y persona jurídica solo no responsable dentro del SIMPLE; expuesto en `storeTaxProfile.vatResponsible`, `IStoreLegalProfileUpdate` y `StoreTaxProfileVersion`; réplicas en pkg-hook `line-tax.utils.ts` (+ query) y admin `taxPreview.ts`/`taxSettings.ts`. Incluye C6.2: el no responsable de IVA no cobra `INC_BOLSA` (pasa a `NO_GRAVADO`). Verificación: back `test:tax` 28/245, `test:financial` 13/241, `test:accounting` 15/207, `tsc` 0; pkg-hook useSales+useTaxes 26/332; admin tax+configuración 5/51. No verificable: `tsc` de pkg-hook (TS2209 de configuración) y del admin (1.090 errores previos, ninguno en los archivos tocados). PENDIENTE: formulario de perfil legal en el admin (sin él el campo solo se fija por GraphQL) y reempaquetar pkg-hook para que el admin reciba `vatResponsible` (requiere autorización). Despliegue: back antes que el front (la query nueva falla contra un back sin el campo). Original: `REGIMEN_SIMPLE` + comercio → `IVA_19`; el SIMPLE del numeral 1 del art. 908 no es responsable de IVA (art. 437 par. 4). Separar régimen de renta, responsable de IVA y responsable de INC. `taxes/domain/tax-profile.ts:46-58`. Amplía R4.03.
- C2 **HECHO** (2026-12-05, sin commit): `fiscalResponsibilityErrors` en `legal-profile.rules.ts`, aplicada en `applyFiscalChange` bajo el bloqueo de fila; cubre también el paso a no responsable de IVA en el cambio de perfil (antes solo se validaba al crear). Pruebas: `legal-profile.rules.test.ts` y `update-store-legal-profile.responsibility.integration.test.ts`; merchant_legal 5/25, `test:tax` 28/230, `tsc` 0. Lint no ejecutable: `.eslintrc.js` del back falla con ESLint 9 (preexistente). Abierto: con perfil sin declarar, un `NO_GRAVADO` explícito de la tienda sigue quitando el INC a una persona jurídica (D-11). Original: `incResponsible=false` aceptado para persona jurídica (art. 512-13: solo naturales). `merchant_legal/application/use-cases/update-store-legal-profile.usecase.ts:26`, `legal-profile.rules.ts`.
- C3 (P2, IA) `IVA_EXENTO` disponible para minoristas no productores (arts. 439, 477). `taxes/domain/tax-catalog.ts:59-62`.
- C4 **PARCIAL: solo el motor** (2026-12-05, rama `feat/courtesy-vat` de exact-cart-totals, sin commit, sin reempaquetar): `LineTax.chargeOnCourtesy` hace que un impuesto PERCENT se cause sobre el valor nominal de la cortesía a cargo del comercio (`taxBorneByMerchant`), sin cambiar lo que paga el cliente; `LineTaxDetail.borneAmount` separa la parte asumida cuando la línea también cobra extras; valor nominal desconocido → error. Sin la marca la salida es idéntica. Verificación: `npm test` 39 pasan + 2 todo previos; `test:properties` 10.000 semillas. PENDIENTE (requiere autorizar el reempaquetado del motor): que el back marque `chargeOnCourtesy` en los códigos de familia IVA, snapshot de la línea, `loadSaleTaxFacts` (hoy solo lee cortesías `PER_UNIT`), asiento Dr 531520 / Cr 2408, réplica del POS y reporte de cortesías valoradas. Original: cortesías con impuesto porcentual de familia IVA no causan impuesto (arts. 421, 458). Motor `tax.ts:60`. Resuelve R5.08 para IVA.
- C5 (P2, IA) domicilio propio gravado a la tarifa por defecto de la tienda; en comercio debe prorratearse por tarifa (art. 447). `taxes/domain/delivery-tax.ts:33`.
- C6 (P1, IA) bolsas: no neutralizada para no responsables de IVA (`resolve-line-tax.ts:99`); sin vigencia 2027; Ley 2232/2022 prohíbe bolsas de punto de pago desde 2024-07-07; impuesto asumido a 531520.
- C7 (P0 del módulo fiscal) tiquete POS solo hasta 5 UVT sin impuestos; por encima, factura electrónica. Resuelve R8.09.
- C8 personas naturales no responsables de IVA o de INC no obligadas a facturar (DUR 1.6.1.4.3 num. 3 y 7): corregir `POS-PRODUCTION-READINESS.md` §0.4.
- C9 (P3) asiento fechado con el pago; impuesto causado con la venta.
- C10 (P3) sobrante de caja acreditado a gasto 5315; reorganizar semilla del plan de cuentas (dictamen §3).
Criterio propuesto para D-5 (sí), D-6 (operacional), D-16 (no revertir), D-17 (exigir permiso) y para los 17 puntos de SPEC §42: dictamen §5.

### Formulario de perfil fiscal — 2026-12-05 (sin commit)
Cierra A8 y la parte de interfaz de R4.02, R4.06, R4.13 (nombre comercial), D-11, C1 y C2.
- Back: query `storeLegalProfile` (política OWNER) con estado vigente (versión que rige ?? perfil guardado) y las 30 versiones más recientes con `status` CURRENT/SCHEDULED/PAST/REPLACED. `get-store-legal-profile.usecase.ts`, `findFiscalView` en el repositorio, `fiscalVersionStatus` en las reglas. Pruebas: `get-store-legal-profile.integration.test.ts` (4). `tsc` 0; merchant_legal + políticas + esquema: solo falla `myPendingInvitationsPage` (previo).
- Admin: página `/configuration/legal` (`container/configuration/legal`): `SettingsPanel` con régimen, responsable de IVA (solo editable en SIMPLE), responsable de INC, franquicia y nombre comercial; guardado explícito con modal (antes/después, motivo, ahora o fecha futura); historial con cancelación de programados. Consultas locales (no depende de reempaquetar pkg-hook). Entrada "Perfil fiscal" en Configuración; `MERCHANT_PROFILE_HREF` pasa de `/merchant` (alta de comercio) a `/configuration/legal`. Pruebas: `legalProfile.test.ts` + `index.test.tsx`; configuración general + legal + product/tax 7/73; eslint limpio en los archivos tocados.
- No verificado: la pantalla en navegador. `tsc` del admin sigue con 1.090 errores previos (ninguno en los archivos tocados). `printers/index.test.tsx` falla por cambios ajenos en curso.
- Abierto: el enlace "Ver perfil legal" del campo de actividad lleva a esta página, que no muestra el CIIU; R5.07 `itemType` sin interfaz.
