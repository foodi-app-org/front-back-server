## Parte IV — Historial completo del trabajo

Fecha de corte: 2026-12-01. Rama `feat/tax-engine` en los cinco repos.

**Fuentes.** Para la cronología de las conversaciones, `docs/handoff/parts/00-orchestrator-context.md` es la única fuente. Para las tareas, `docs/checklists/POS-TAX-FINANCIAL-READINESS.md` (abreviado **CL**). Para el red team, `docs/checklists/FINANCIAL-RED-TEAM-READINESS.md` (**RTC**), `docs/audits/FINANCIAL-RED-TEAM-REPORT.md` (**RTR**) y `docs/audits/red-team/07-auditor.md` (**07**). Además: `docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md` (**SPEC**), `docs/audits/POS-PRODUCTION-READINESS.md` (**PPR**) y, del usuario, `/Volumes/Externo/projects/SPEC-IMPUESTOS.md` y `TAREAS.md`.

**Convención de rutas.**

| Prefijo | Raíz |
|---|---|
| `B:` | `front-back-server/src/` |
| `Bm:` | `front-back-server/src/modules/` |
| `H:` | `pkg-hook/src/hooks/` |
| `A:` | `front-admin-storev2/src/container/` |
| `M:` | `exact-cart-totals/` |

**Verificación propia.** Muestreé más de 45 tareas marcadas HECHO, con grep sobre el árbol actual y `git status`, `git log` o `git show` sobre el historial. La columna "Estado verificado" de §12 dice en cada caso qué comprobé. **Ejecución:** no corrí ninguna suite. Las cifras de tests citadas son las que declaran los informes y el orquestador.

**Estado git verificado por mí** (2026-12-01):

- **back:**
  - HEAD es `42b5469`, *feat(print)…*, un commit de la otra sesión de impresión.
  - Por debajo está `e92faea`, *feat: motor de impuestos, auditorías POS…*, del 2026-12-01. Ese commit **ya contiene los lotes 1 a 5 previos a su re-auditoría**: las migraciones `20261201091000` a `20261201210000` y los docs de la auditoría.
  - Siguen sin commitear 171 entradas, 114 de ellas en stage, **incluido `.env`**. Sin commitear quedan:
    - la remediación del lote 5 (`lock-retry.ts`, `unique-index.ts`, `repair-unique-indexes.ts` y el renombre `172000→165000`);
    - el red team;
    - D-11..D-14.
- **pkg-hook:**
  - HEAD es `fd01fbd`.
  - **`H:useSales/helpers/extra-input.utils.ts` (la corrección del P0 RT-08-01) y `discount-policy.utils.ts` (D-12) están sin rastrear (`??`).** Un commit con `git add -u` los dejaría fuera.
- **admin:** HEAD es `cc7f850`, con 15 archivos modificados o nuevos.
- **motor:**
  - HEAD es `57011ed`, del 2026-11-30.
  - `src/tax.ts` está en `AM`.
  - `test/properties.test.mjs` y `test/red-team-properties.test.mjs` están sin rastrear.
  - No hay tag (R1.01 PENDIENTE, como declara el checklist).

> Inconsistencia I-01: según `00-orchestrator-context.md`, "todo el trabajo de la auditoría está SIN COMMITEAR salvo lo que ya estuviera en `e92faea`". Es cierto, pero se queda corto: `e92faea` incluye la mayor parte de los lotes 1–5. Lo que queda fuera son la re-auditoría del lote 5, el red team y las decisiones. Además, HEAD no es `e92faea`.

---

### 11. Reconstrucción cronológica

#### 11.0 Línea temporal

```mermaid
timeline
    title Venty POS — trabajo tributario y financiero (rama feat/tax-engine)
    2026-11-28 : Auditoría previa (TAREAS.md) SEC-01, T-01, D-01
    2026-11-29/30 : Módulo de impuestos TAX-* (SPEC-IMPUESTOS.md) : motor 16 + snapshot + 2408/2495 + propina : prueba en navegador → 9 errores corregidos
    2026-12-01 a : Auditoría integral — 6 agentes → research/01..06 : SPEC 43 secciones + checklist R* + veredicto (135 hallazgos)
    2026-12-01 b : Lote 1 (14 tareas) + re-auditoría 3 vueltas : D-1..D-4
    2026-12-01 c : Lote 2 (reportes, retiro src/api) + re-auditoría 3 vueltas
    2026-12-01 d : Lote 3 (perfil fiscal, multiactividad) + re-auditoría : pasada corta N15–N17, N19
    2026-12-01 e : Lote 4 (pagos, caja, mapeos, stock) + re-auditoría : pasada corta N22–N25
    2026-12-01 f : Lote 5 (datos, migraciones, Money) + re-auditoría : pasada corta N29, N30, N32, N34
    2026-12-01 g : Red team 6 agentes + auditor 07 (45 hallazgos) : remediación H1–H16 + R1–R5 : P0 RT-08-01 (reportado por el usuario)
    2026-12-01 h : Decisiones del propietario D-10..D-15, D-4 : implementación D-11..D-14 + sortMigrationPaths : verificación 202 suites / 1.684 tests
```

```mermaid
flowchart LR
  PA[Pre-auditoría TAX-*] --> AU[Auditoría: 6 agentes]
  AU --> SP[SPEC + checklist + PPR]
  SP --> L1[Lote 1] --> RA1[Re-aud. 3 vueltas]
  RA1 --> L2[Lote 2] --> RA2[Re-aud. 3 vueltas]
  RA2 --> L3[Lote 3] --> RA3[Re-aud. + revisor ext.] --> P3[Pasada N15–N19]
  P3 --> L4[Lote 4] --> RA4[Re-aud. + revisor ext.] --> P4[Pasada N22–N25]
  P4 --> L5[Lote 5] --> RA5[Re-aud. + revisor ext.] --> P5[Pasada N29–N34]
  P5 --> RT[Red team 01..07] --> V1[Vuelta 1 H1–H16] --> V23[Vueltas 2–3 R1–R5]
  V23 --> P0[RT-08-01 lista blanca]
  P0 --> DEC[D-11..D-14 implementadas]
  DEC --> FIN[Verificación final]
```

Todas las fases de la auditoría ocurrieron el mismo día (2026-12-01). El orden viene del registro de avance del CL y del contexto del orquestador; las horas no constan.

#### 11.1 Pre-auditoría (2026-11-28 a 2026-11-30)

- **Origen:**
  - `TAREAS.md` nace de la auditoría del 28-nov: SEC-01 permisos de caja, T-01 pruebas, D-01 columnas `*Minor`.
  - `SPEC-IMPUESTOS.md` (2026-11-30) define el módulo TAX-*.
- **Motor `exact-cart-totals` 16.0.0** (TAX-1.1..1.5):
  - `tax` por línea: incluido o excluido, PERCENT o PER_UNIT.
  - Salidas `taxIncluded/taxAdded/taxTotal/taxBase/taxSummary`.
  - `computePersistedSaleTotals` sobre el snapshot.
  - Sin `tax`, la salida es idéntica a la 15.1.0 (fixture `test/fixtures/expected-15.1.0.json`, en stage en el motor).
- **Back** (TAX-2.1..2.7, TAX-H5):
  - Catálogo en código: IVA_19, IVA_5, IVA_EXENTO, IVA_EXCLUIDO, INC_8, NO_GRAVADO e INC_BOLSA a 73 COP.
  - `resolveLineTax`, `loadTaxProfile` y `activityFromCiiu` (división 56 → RESTAURANT_INC).
  - Snapshot en `product_models_sold` y en `orders_statuses` (`taxEngineVersion`, `taxIncludedTotal`, `taxAddedTotal`, `taxDelivery*`), más la tabla `sale_tax_lines`.
  - Asiento versionado: Cr 2408 IVA, Cr 2495 INC, Cr 2380 propina.
  - Reversión en devoluciones, `taxReport`, domicilio propio gravado (H5), zona horaria del comercio, y pending sales con lock/CAS.
- **Front** (TAX-3.1..3.7): formulario fiscal de producto, configuración, Excel, recibo, panel de mesa, reporte y una sola versión del motor en el admin. Esto último se resolvió **por alias**, no publicando (ver I-02).
- **Prueba en navegador → 9 errores corregidos:**
  - actividad CIIU;
  - resolver de `StoreTaxProfile` sin registrar;
  - select con auto-guardado;
  - transacciones SQLite `runManaged`;
  - input controlado;
  - `$tip` faltante.

  El orquestador solo detalla esos 6.

> I-02: `TAREAS.md` marca **TAX-3.7** "una sola versión en el admin" como `[x]`, pero **TAX-PUB** sigue `[ ]`. La unicidad depende del alias a la copia de pkg-hook: `next.config.mjs:139`, `jest.config.ts:17` y `tsconfig.json:28` (orquestador; RTR §9, falso positivo "v15 en el admin").

#### 11.2 Auditoría integral, SPEC y checklist

- **Encargo:** un prompt de 34 secciones.
- **Investigación con 6 agentes** → `docs/audits/research/01-legal.md`, `02-onboarding-perfil-productos.md`, `03-dinero-descuentos-pagos.md`, `04-ciclo-venta-devoluciones-concurrencia.md`, `05-contabilidad-inventario-reportes.md` y `06-dian-datos-arquitectura-seguridad-ux.md`, más `AUDIT-BRIEF.md`. Todos están commiteados en `e92faea`; lo verifiqué con `git show --name-only`.
- **Consolidación:**
  - Fusión de los ids duplicados (SPEC §2, método de conteo) y recalificaciones: TIP-1 P2→P1, UX-9 P3→P1.
  - **135 hallazgos: P0 4, P1 29, P2 57, P3 45** (SPEC §1).
  - Los 4 P0 son:
    1. sin documento equivalente electrónico (DIAN-1/2, DAT-7, ACC-5);
    2. sin numeración (DIAN-3);
    3. sin notas de ajuste (DIAN-4);
    4. motor 16 sin publicar: `npm ci` falla con ETARGET (DEP-1..4).
- **Entregables:**
  - SPEC de 43 secciones.
  - CL con las fases 0–10 y las tareas R*, categorizadas IA/RA/RC.
  - PPR. Su veredicto: ninguna modalidad es apta para el documento fiscal. Quedan **APTA CON RESTRICCIONES** el restaurante INC, el restaurante no responsable, la franquicia, el bar, los servicios y la tienda de barrio no responsable. Quedan **NO APTA** el supermercado, el mixto, la panadería, el hotel, el fruver y el productor.
- **Verificación base** (CL R0.01): casos 1–3, 6, 7 y 12 ejecutados; R04 con 13 suites/93 tests; R05 con 15 suites/114; E2E de $899 en navegador (T-51033020: base 832,41, INC 66,59).

> I-03: el PPR es una foto **previa al lote 1** y no se actualizó. Sigue listando como abiertos TIP-1, TBL-9, RPT-5/6, ACC-1, UX-9 y DSC-3, que el lote 1 cerró. También dice que el restaurante no responsable "mantiene INC 8 %", y D-11 lo cambió. El listado "Siguiente lote ejecutable" del CL (líneas 15–37) también está obsoleto: son las tareas del lote 1, ya HECHAS.

#### 11.3 Lote 1 (R2.01–R2.11, R3.01, R3.02, R4.01)

1. **Objetivo.** Los P1 transversales previos a cualquier piloto (PPR §0.5) y los casos del brief sin verificar.
2. **Hallazgos de origen:**
   - TBL-9/CON-7, DSC-3, RPT-5/6, ACC-1, PRD-19, DAT-9/SEC-6/PRF-9 y SEC-4/UX-13/PRF-10;
   - TIP-1, ONB-14 y UX-9;
   - casos 8, 9, 16 y 17;
   - TBL-2/PRF-11, MON-8/PAY-2 y MON-3.
3. **Archivos verificados:**

   | Tarea | Ubicación |
   |---|---|
   | R2.02 | `Bm:pending_sales/application/pending-sales.service.ts:288,293,310-316` |
   | R2.01 | `H:useSales/helpers/apply-discount-to-cart.utils.ts:39,51` |
   | R2.07 | `Bm:products/infrastructure/db/sequelize/migrations/ddl/20261201100000-create-product-tax-changes.ts:9`, `Bm:products/domain/services/product-tax-audit.ts:3` |
   | R2.08 | `Bm:products/interfaces/graphql/resolvers/products.resolver.ts:28,40`, `B:shared/infrastructure/authorization/authorize.ts:120`, `A:product/tax/ProductTaxSection.tsx:19` |
   | R2.03 | `Bm:status_order/interfaces/graphql/status_order.gql:27,38` |
   | R2.10 | `Bm:merchant_legal/domain/rules/legal-profile.rules.ts:84` |
   | R2.09 | `Bm:pos_print_core/domain/receipt-settings.ts:116`, `…/adapters/helpers/receipt-printer.ts:407`, `…/domain/services/whatsapp-receipt.service.ts:80` |
   | R2.06 | `Bm:tables/application/table-sessions.service.ts:113` |
   | R2.05 | `A:product/tax/taxPreview.ts:5,60` |
   | R3.01 | `Bm:reports/application/data/report-data.service.ts:39,461` |
   | R3.02 | `Bm:dashboard_commercial/application/kpi.math.ts:66` |
   | R4.01 | `Bm:products/interfaces/graphql/schema.gql:205` |
   | R2.11 | `Bm:status_order/__tests__/brief-cases.integration.test.ts` |

4. **Comportamiento anterior:**
   - Un pendiente admitía un segundo `complete` con otra referencia: doble venta.
   - El hook descontaba sobre una base que incluía la bolsa, y el checkout se bloqueaba con "Los importes del carrito no coinciden".
   - `sales.byDay` agrupaba por día UTC.
   - El KPI de ingreso incluía impuestos.
   - Los productos sin `taxCode` heredaban el default en silencio.
   - Cualquier empleado cambiaba `taxCode`, sin bitácora.
   - `registerSalesStore` no aceptaba `tip`.
   - Una persona jurídica podía quedar como no responsable de IVA.
   - El ticket no advertía su carácter no fiscal.
   - La mesa no detectaba un cambio de `taxCode`.
   - `tip`, `valueDelivery` y `change` eran INTEGER.
   - En el admin, `parseFloat("1.190.000")` daba 1,19.
5. **Comportamiento implementado:**
   - CAS con relectura en `complete`, que lanza `PendingSaleError` CLOSED/NOT_FOUND; `remove` no borra los COMPLETED (`:293`).
   - `includedFixedTaxCents` excluye el PER_UNIT incluido de la base descontable.
   - Agrupación por día civil en la zona del comercio.
   - `revenueExcludingTax`.
   - Query `unclassifiedProducts` y aviso en Configuración.
   - Tabla `product_tax_changes` escrita en la misma transacción.
   - `canManageStoreSettings` exigido en crear, editar y en la edición masiva; `readOnly` en el admin.
   - `tip: String` validado ≥ 0: el caso 9 da 118.000 con Cr 2380 de 10.000.
   - JURIDICA + NO_RESPONSABLE se rechaza; alta de tienda y perfil con compensación `STORE_LEGAL_SAVE_FAILED`.
   - Leyenda "Documento no fiscal — no reemplaza la factura electrónica / documento equivalente POS".
   - `TABLE_SESSION_TAX_CHANGED` mediante `taxKey`.
   - DECIMAL(14,2) en PG y no-op documentado en SQLite.
   - `parseLocaleNumber` y `sumMoney`.
6. **Decisiones:** D-1, D-2, D-3 y D-4 (ver §13).
7. **Migraciones:**
   - `20261201100000-create-product-tax-changes`.
   - `20261201090000`, `taxKey` en la mesa. Está declarada en el CL y no la localicé en mi muestreo.
   - `20261201091000-orders-statuses-money-decimal`, presente en `e92faea`.
8. **Contratos:**
   - `registerSalesStore(tip: String)`.
   - `unclassifiedProducts(page, max)` y `productFoodsAll(taxUnclassified)`.
   - `DashboardSummary.revenueExcludingTax`.
   - Errores `TABLE_SESSION_TAX_CHANGED`, `STORE_LEGAL_SAVE_FAILED` y FORBIDDEN fiscal.
9. **Front:**
   - hook: `tip`/`handleTipChange` e `includedFixedTaxCents`;
   - admin: `TipField`, `TaxSection readOnly`, rótulos "Ventas (cobrado)" e "Ingresos sin impuestos", aviso de productos sin clasificar y `taxPreview` con número local.
10. **Back:** pending-sales, productos con auditoría y permisos, reglas legales, impresión, mesas, `report-data` y `kpi.math`.
11. **Pruebas:**
    - `pending-sales.complete.test` y `brief-cases.integration` (casos 8, 16 y 17), más `sale-taxes` (caso 9).
    - Mutantes por guard (CL R2.*).
    - Global: back 143 suites/1.140 tests; hook 274; admin 474; motor 15/15.
12. **Bugs durante la implementación** (re-auditoría, vuelta 1): `$tip` faltante en las mutaciones de caja controlada y de domicilio (B1).
13. **Correcciones posteriores:**
    - **Vuelta 1:** D1, pending con bloqueo de fila y marcador; D2, `remove` sin borrar COMPLETED; D3, `revenueExcludingTax` sin `taxDeliveryTotal`; D4, "factura" → "comprobante"; D5, `taxKey` en la migración creadora; D6, compensación veraz; D8, zona del comercio en reportes, conciliación y admin. D7 fue falso positivo.
    - **Vuelta 2:** 6 DEBERÍA, corregidos en la vuelta 3:
      - zona del comercio en el dashboard;
      - reporte fiscal en Bogotá (`TAX_REPORT_TIMEZONE`);
      - plantilla masiva sin categoría fiscal;
      - orden en espera cerrada desvinculada;
      - `public.pending_schema_drops`;
      - el "permiso al crear con impuesto heredado", falso positivo con el test reforzado.
14. **Resultado:** 14/14 HECHO. Verificación final: back 150 suites/1.171 tests y `tsc` 0; hook 286; admin 81 suites/476 tests; comp 78; motor 15/15.
15. **Riesgos y hallazgos nuevos:** N1–N5 durante el lote; N6–N9 en la re-auditoría. N9 = R1.02.

#### 11.4 Lote 2 (R1.04, R3.03–R3.08, N6, N8)

1. **Objetivo.** Reportes y KPIs (fase 3), CI de dependencias y la zona del comercio fuera del reporte principal.
2. **Hallazgos:**
   - RPT-11/UX-11, ACC-4/INV-10 y RPT-1/12/DIAN-9/ARC-2/DAT-14/REF-1;
   - RPT-3/7, RPT-8 y RPT-4/9/10;
   - N6 y N8.
3. **Archivos:**

   | Tarea | Ubicación |
   |---|---|
   | R3.03 | `Bm:taxes/infrastructure/tax-report.query.ts:32,317` (`reconcileTaxReport`) |
   | R3.04 | `Bm:reports/application/data/report-data.helpers.ts:478` (`profitAndLossLabels`) |
   | R3.07 | `report-data.helpers.ts:278,302` (`sale_payments`) |
   | R3.08 | `report-data.service.ts:194` (`financial.taxesDetail`) |
   | R1.04 | `.github/workflows/deps-integrity.yml` en back, pkg-hook y admin (verificado con `ls`) |
   | R3.05 | `src/api`: 369 archivos versionados en `551ba40` y 175 en HEAD; test `B:shared/infrastructure/graphql/__tests__/legacy-api-retired.test.ts` |

4. **Antes:**
   - El reporte fiscal sin rótulo y con la bolsa mezclada en INC.
   - Sin P&G.
   - `src/api` legado con queries sin resolver.
   - `detail`/`byDay` sin restar devoluciones.
   - `byPaymentMethod` sin partir de los pagos.
   - Sin drill-down.
5. **Implementado:**
   - Rótulo "auxiliar", fila de BOLSA separada (código DIAN 22) y conciliación contra 2408/2495.
   - `financial.profit` y la query `profitAndLoss` desde el balance de comprobación, con margen null cuando no hay costo.
   - `git rm` de 194–195 archivos legados (CL: 195; git: 369 − 175 = 194). Quedan vivos `utils`, `db` y `models`.
   - `detail` y `byDay` netos de devoluciones por `confirmedAt`.
   - `byPaymentMethod` sobre `sale_payments` CONFIRMED.
   - `taxesDetail` con número de asiento.
   - `byDay` en SQL.
6. **Decisiones:**
   - D-5: cuenta propia de bolsas, bloqueada por la idempotencia del replay.
   - D-6: domicilio como ingreso operacional (contador).
7. **Migraciones:** ninguna nueva declarada.
8. **Contratos:**
   - query `profitAndLoss` y reporte `financial.taxesDetail`;
   - `main=build/server.js`;
   - borrado de los hooks legados de pkg-hook (`useReport`).
9. **Front:** pestaña "Estado de resultados" y rótulo del auxiliar.
10. **Back:** `taxes`, `reports` y `accounting` (consultas).
11. **Pruebas:** reconciliación SQLite, test nov→dic y test de schema. Global: back 158 suites/1.205 tests; hook 286 + build; admin 82 suites/481 tests.
12. **Bugs (re-auditoría):**
    - BLOCKER: el exporte por `reportId` saltaba el permiso. Se corrigió con `reportGrants`/`canAccessReport`.
    - BLOCKER: las devoluciones de ventas anuladas entraban al reporte fiscal. Se corrigió con el filtro de venta concluida en `taxReportRefundsSql` y `taxDetailRefunds`.
13. **Correcciones posteriores (DEBERÍA):**
    - `byPaymentMethod`: solo ventas concluidas, respaldo legacy, monto aplicado y redondeo.
    - P&G por concepto.
    - Reporte fiscal siempre en Bogotá.
    - Ajuste de conciliación por la diferencia de fecha venta/cobro.
    - `tenant-cli.ts` con exit 1.

    Falsos positivos: `negate("0.00")` y `civilDaySql` en PG.
14. **Resultado:** 9 HECHO, con bloqueos parciales: R3.03 (cuenta de bolsas) y R3.08(c) (snapshot mensual, D-01). Verificación: back 160 suites/1.225 tests; admin 483.
15. **Riesgos:**
    - N7, RA: instalar devDeps.
    - N10, RA: `vercel.json`.
    - N11: el correo legacy importa JS no compilado.
    - N12–N14.
    - **R1.04 falla por diseño hasta R1.02/R1.03.**

#### 11.5 Lote 3 (fases 4–5)

1. **Objetivo.** Perfil fiscal versionado, onboarding y multiactividad.
2. **Hallazgos:** ONB-15/PRF-13, ONB-13/PRF-7/8/DAT-1, ONB-8, ONB-1, PRF-1, PRF-3/UX-2, ONB-4…, MUL-5, MUL-1, MUL-3/4, PRD-3/5/DSC-11, PRD-8, PRD-7 y MON-14….
3. **Archivos:**

   | Tarea | Ubicación |
   |---|---|
   | R4.02 | `B:shared/infrastructure/authorization/operation-policies.ts:363` (`updateStoreLegalProfile: OWNER`), `Bm:merchant_legal/infrastructure/services/index.ts:16` |
   | R4.06 | `Bm:merchant_legal/application/use-cases/update-store-legal-profile.usecase.ts:25` |
   | R4.08 | `Bm:app_configurations/domain/configuration-schema.ts:167,176` (`TAX_COUNTRY='CO'`) |
   | R4.09 | `A:configuration/general/taxSettings.ts:291` y `index.tsx:151` |

   Migraciones verificadas en `e92faea`:
   - `Bm:merchant_legal/.../public/ddl/20261201130000-store-tax-profile-versions.ts` y `20261201140000-store-tax-profile-versions-superseded.ts`;
   - `Bm:category_products/.../ddl/20261201130000-add-tax-fields-to-category-products.ts`;
   - `Bm:products/.../ddl/20261201130000-add-item-type-and-activity-to-products.ts`;
   - `Bm:status_order/.../ddl/20261201130000-add-ea-id-to-sale-tax-lines.ts`.
4. **Antes:**
   - Sin mutación del perfil legal ni vigencias.
   - Franquicia sin modelar.
   - Impuestos activables sin país.
   - Restablecer las preferencias apagaba los impuestos.
   - Solo contaba el CIIU principal.
   - Extras sin impuesto propio.
5. **Implementado:**
   - `updateStoreLegalProfile` (OWNER) con versión, actor y motivo.
   - `store_tax_profile_versions` con vigencia, `superseded` y cancelación de los programados.
   - `isFranchise`: CIIU 56 + franquicia → IVA_19.
   - País CO exigido solo en cambios fiscales.
   - `keysForPreferencesReset`.
   - Jerarquía producto → categoría → actividad → tienda.
   - `eaId` y `byActivity`.
   - `itemType` BIEN/SERVICIO.
   - El motor grava los extras con su propio `tax`.
   - NO_GRAVADO por defecto (D-9).
6. **Decisiones:** D-7, D-8 y D-9.
7. **Migraciones:** las de `20261201130000` y `140000` listadas arriba.
8. **Contratos:** mutación `updateStoreLegalProfile`, `taxReport.byActivity`, `taxPreview` del back consumido por el POS y rechazo `pricing.mismatch`.
9. **Front:**
   - modal antes/después;
   - reset fiscal con modal;
   - **sin formulario de perfil legal en el admin** (R4.02 lo dice en su evidencia);
   - sin UI de categoría fiscal ni de `itemType`.
10. **Back:** `merchant_legal`, `taxes` (`loadTaxProfile(at)`), `app_configurations` y `category_products`.
11. **Pruebas:** motor 17/17; back 164 suites/1.267 tests; hook 286; admin 82 suites/487 tests.
12. **Bug (re-auditoría):** BLOCKER POS↔back. El POS calculaba con una resolución propia y el back cobraba otra. Se corrigió con el POS usando `taxPreview` del back y el rechazo `pricing.mismatch` con refresco del catálogo.
13. **Correcciones posteriores:**
    - Materialización del perfil al escribir; `superseded`.
    - `byActivity` con las filas Domicilio y Devoluciones (Σ = totales).
    - `loadProfile(at)`; `eaState` activo.

    Falso positivo: las queries de categoría con productos. El revisor externo abrió N15–N19; la **pasada corta** cerró N15, N16, N17 y N19 (ver §11.8).
14. **Resultado:**
    - HECHO: R4.02, R4.04, R4.06, R4.08, R4.09, R5.02 y R5.04.
    - PARCIAL: R4.07, R4.13, R5.01, R5.05, R5.07 y R5.09.
    - BLOQUEADO: R5.06.
    - Sin iniciar: R4.10.
    - Verificación: back 166 suites/1.280 tests; tras la pasada, 167/1.282.
15. **Riesgos:**
    - `loadTaxProfile(at)` solo versiona régimen y franquicia; los settings y la actividad son los actuales.
    - `store_legal_profiles` puede quedar atrasada respecto a las versiones.
    - Hay que documentarlo para el contador.

#### 11.6 Lote 4 (fases 6–7)

1. **Objetivo.** Pagos, propinas, caja, contabilidad editable y apertura de inventario, sin el módulo de proveedores.
2. **Hallazgos:** PAY-3, TIP-7/ACC-10, TIP-12/REF-14, PAY-5, PAY-10..13…, INV-12, ACC-16 y Mapeos.
3. **Archivos:**

   | Tarea | Ubicación |
   |---|---|
   | R6.01 / N22 | `Bm:status_order/application/sale-payment-registration.ts:48` (`SPLIT_PAYMENTS = Object.freeze({ enabled: false })`) |
   | R6.06 | `Bm:payments/application/use-cases/register-sale-payment.ts:24` |
   | R6.03 | `Bm:accounting/domain/posting-rules.ts:262,275,326` (`TIP_PAYOUT`) |
   | R7.02 | `Bm:accounting/domain/chart.ts:39,61,78` (1330 y 5195) |
   | R7.10 | `Bm:accounting/application/accounting-mappings.ts:86`, `operation-policies.ts:244` |
   | Migraciones | `Bm:cash_management/.../ddl/20261201150000-sale-payment-one-collection-per-method.ts`, `20261201160000-cash-movement-accounting-concept.ts`, `Bm:stock/.../dml/20261201210000-stock-opening-balance.ts` |

4. **Antes:**
   - Un solo medio de pago por venta.
   - Tarjeta sin referencia.
   - Cobro duplicable.
   - `SUPPLIER_PAYMENT` debitaba 2205 sin compra.
   - Mapeos fijos.
   - Stock sin RESTOCK inicial: 23/23 productos con el kardex descuadrado (R05).
5. **Implementado:**
   - `recordSplitPayments`: de 2 a 4 medios, redondeo solo en efectivo y un asiento con un débito por pago. **Apagado.**
   - `PAYMENT_REFERENCE_REQUIRED` en CARD y BANK_TRANSFER.
   - UNIQUE parcial `(saleId, payId)`.
   - `SUPPLIER_PAYMENT` → 5195 o 1330.
   - `updateAccountingMapping`: aplica solo a los asientos futuros y deja bitácora.
   - `reclassifyUnclassifiedCharges`: asiento ADJUSTMENT con tope 2815.
   - RESTOCK inicial, opening-balance y `stockReconciliation`.
   - La regla `TIP_PAYOUT`.
6. **Decisiones:** D-10, la referencia obligatoria. Decisión técnica: `SPLIT_PAYMENTS` apagado.
7. **Migraciones:** `150000`, `160000` y `210000` (DML).
8. **Contratos:**
   - errores `PAYMENT_REFERENCE_REQUIRED`, `PAYMENT_SPLIT_NOT_ENABLED` y `REFUND_PAYMENT_UNSUPPORTED` (`Bm:sales_refunds/.../sequelize-sale-refunds.repository.ts:45`);
   - query `stockReconciliation` (`inventory-availability.gql:164`).
9. **Front:** campo de referencia en `ModalSales` y tabla editable de mapeos. **Sin UI de pago mixto.**
10. **Back:** `payments`, `accounting`, `cash_management` y `stock`.
11. **Pruebas:**
    - Caso 11 (50.000 + 69.000 → impuesto una vez).
    - Hash de las ventas de un solo pago intacto.
    - Global: back 170 suites/1.326 tests (3 de 4 corridas verdes por N20); hook 298; admin 84 suites/496 tests.
12. **Bugs:**
    - BLOCKER: el IVA se podía desviar a ingreso por remapeo.
    - BLOCKER: los reportes se rompían tras un remapeo.
    - N20: test intermitente, por el flush del outbox después del teardown.
    - N21: `updateProductFoods` convertía stock 0 en 1.
13. **Correcciones posteriores:**
    - `PROTECTED_CONCEPTS`, cuenta exclusiva y saldos por cuentas históricas (`conceptAccountsSql`).
    - Locks de reclasificación y de mapeos.
    - `accountingConcept` persistido (`160000`).
    - `financial-period` desde `sale_payments`.
    - Pre-chequeo de duplicados + `CONCURRENTLY` + detección INVALID.
    - `settleInventoryFlushes` (N20).

    Falsos positivos: H10 `civilDaySql` y el orden de las migraciones ("DDL antes que DML", `umzug.config.ts:154-159`). Pasada corta: N21–N25 (§11.8).
14. **Resultado:**
    - HECHO: R6.06, R7.02 y R7.10.
    - PARCIAL: R6.01, R6.03, R6.08 y R7.01.
    - BLOQUEADO: R6.04.
    - Verificación: back 1.377 tests (3 suites sin verificar por `pos_print_*`); hook 298; admin 497.
15. **Riesgos:**
    - Las migraciones tienen que ir antes que el código: el health `ready=false` bloquea cobros.
    - Vigilar `CASH_DUPLICATE_COLLECTIONS` y `CASH_INDEX_INVALID`.
    - `externalReference` sin unicidad.
    - `SUPPLIER_PAYMENT` legacy con concepto NULL.

> I-04: el lote 4 descartó como falso positivo el "orden de migraciones". El cierre de D-11..D-14 introdujo luego `sortMigrationPaths` (`B:shared/infrastructure/db/sequelize/migrations/umzug.config.ts:38`) porque, dentro de un mismo tipo, el orden dependía de `readdir`. El descarte del lote 4 solo cubría DDL frente a DML.

#### 11.7 Lote 5 (fases 9–10)

1. **Objetivo.** Integridad de datos, migraciones seguras, el scalar Money, diagnóstico de tenants y simulación.
2. **Hallazgos:** T-01/TBL-4/CON-18, TBL-5/CON-17, DAT-12/13, DAT-5/DIAN-8, ARC-4, MON-1/3, ARC-3/D-01, Propiedades, SPEC §32 y PRF-12.
3. **Archivos:**

   | Tarea | Ubicación |
   |---|---|
   | Migraciones | `Bm:status_order/.../ddl/20261201170000-orders-statuses-pcoderef-unique-enforced.ts`, `20261201171000-sale-tax-lines-fk-restrict.ts:38` (rama PG), `20261201165000-freeze-tax-family.ts` (renombrada desde `172000`, renombre en stage) |
   | Helpers de migración | `B:shared/infrastructure/db/sequelize/migrations/unique-index.ts:33,147`, `lock-retry.ts:12,38` |
   | R9.06 | `Bm:products/.../sequelize-product-sold.model.ts:51`, `tax-report.query.ts:87` |
   | R9.08 | `H:useTaxes/index.ts:44,56` |
   | R9.10 | `B:shared/infrastructure/graphql/types/scalar-money.gql:2` |
   | R10.01 | `package.json:135` (`tax:diagnostics`) |
   | R10.03 | `Bm:taxes/interfaces/graphql/schema.gql:176` |
   | R9.03 | `.github/workflows/integration-postgres.yml` |

4. **Antes:**
   - El UNIQUE de `pCodeRef` se omitía en tenants con duplicados.
   - FK sin RESTRICT.
   - La familia fiscal se leía del catálogo vigente.
   - Catálogo con caché fija.
   - Float en carrito y recibo.
   - Sin diagnóstico ni simulación.
5. **Implementado:**
   - `SALE_DUPLICATE_PCODEREF` sin borrar datos.
   - Índices en `Model.init`.
   - FK `ON DELETE RESTRICT`, solo en PG (NOT VALID si hay huérfanos).
   - `taxFamily` y `taxDianCode` congelados.
   - `cache-and-network` + `refetchOnFocus`.
   - Centavos exactos y regla ESLint contra `parseFloat`/`toFixed`.
   - Scalar `Money` en los montos de `taxes`.
   - Propiedades con semilla: 1.000 en `npm test` y 10.000 en `test:properties`.
   - `tax:diagnostics` en solo lectura, con 10 chequeos.
   - `taxProfileImpact`.
6. **Decisiones técnicas:** las migraciones no abortan por datos (ver §13); `repair:unique-indexes` corre aparte.
7. **Migraciones:** `170000`, `171000` y `165000` (ex `172000`).
8. **Contratos:** scalar `Money` (string), `taxProfileImpact(change)`, `TENANT_SCHEMA_OUTDATED` y `UNIQUE_INDEX_MISSING`.
9. **Front:** refresco del catálogo; conteo por código en el modal antes/después; POS en centavos.
10. **Back:** migraciones, `ledger.insertEntry` con orden único de locks y `tax-diagnostics`.
11. **Pruebas:** motor 19/19 + 10.000 semillas; back 177 suites/1.357 tests; hook 306; admin 85 suites/502 tests.
12. **Bugs:**
    - La suite de propiedades encontró un error de reparto del descuento con bolsa incluida en los extras; se corrigió en el motor.
    - Re-auditoría, BLOCKER: las migraciones que lanzaban por datos sucios abortaban la cadena de umzug del tenant y dejaban los modelos adelantados (POS caído). Se corrigió con `ensureUniqueIndex` sin abortar, `repair:unique-indexes` y la alerta `UNIQUE_INDEX_MISSING`.
    - **Regresión:** `lock_timeout` reintroducía el mismo aborto → `withLockRetry` y renombre a `165000` para que corra antes que la FK y los índices.
    - NaN y precios inválidos ahora bloquean el cobro, incluidos los extras.
    - Money con tolerancia y 2 decimales fijos.
13. **Correcciones posteriores:** la pasada corta cerró N29, N30, N32 y N34 (§11.8).
14. **Resultado:**
    - HECHO: R9.04, R9.05, R9.06, R9.08, R9.09, R9.11, R10.01 y R10.03.
    - PARCIAL: R9.03 (PG sin ejecutar) y R9.10 (D-01 bloqueada).
    - Verificación: back 179 suites/1.368 tests; hook 309; admin 516.
15. **Riesgos:**
    - N26 (`order-total.ts` sin uso; existe en `Bm:status_order/application/order-total.ts`).
    - N27 (PG).
    - N28.
    - Riesgo de venta duplicada sin UNIQUE de `pCodeRef` (`Bm:status_order/application/register-sale/register-sale.usecase.ts:154`): el lock por `pCodeRef` no está hecho.
    - El renombre `172000→165000` sobre tenants que ya corrieron `172000` reejecuta una migración. Es idempotente según `20261201165000-freeze-tax-family.ts:7,45-47` (`describeTable` antes de `addColumn`).

#### 11.8 Pasadas cortas

| Pasada | Cerrados | Evidencia verificada |
|---|---|---|
| Tras el lote 3 | N15: el reintento tras `pricing.mismatch` actualiza el precio unitario y avisa. N16: sin dato fresco conserva el precio y `effective*`. N17: `LegalProfileError` + `LogDanger` + mensaje genérico. N19: constante muerta borrada. | Declarado en CL:231; verificación 167/1.282. No muestreé N15–N17 |
| Tras el lote 4 | N22: `SPLIT_PAYMENTS` congelado. N23: `LogDanger` en el outbox. N24: los asientos que debitan 2815 toman el lock por tienda. N25/N21: `updateProductFoods` respeta `manageStock` y el stock. | N22 en `sale-payment-registration.ts:48` (verificado). N24: `Bm:accounting/application/ledger.ts:99-119` (lock sobre `UNCLASSIFIED_CHARGES`) |
| Tras el lote 5 | N29: `isExpectedDdlConflict`, solo 55P03, 57014, 23505 y unique de SQLite. N30: tenants marcados con `TENANT_SCHEMA_OUTDATED` y reintento con backoff de 1 a 30 min. N32: alerta de índices siempre. N34: `lockStoreMappings` con `SELECT FOR UPDATE` y exigencia de 1 fila → `ACCOUNTING_MAPPING_MISSING`. | N29 en `unique-index.ts:147`. N30 en `tenant-runner.ts:21-23` y `Bm:status_order/main/factories/register-sale.factory.ts:184`. N34 en `ledger.ts:106,119` |

Quedan abiertos tras el lote 5: N31, N33, N35 y N36. El red team cerró después N31 (H13), N36 (H12) y N35 (H11/RT-06-06). **N33 sigue abierto:** `statement_timeout` fijo en `unique-index.ts:46-47`.

#### 11.9 Red team financiero y remediación (3 vueltas)

- **Encargo:** un prompt de 52 secciones. 6 agentes de ataque y el auditor independiente 07 → `docs/audits/red-team/01-matematica.md` … `07-auditor.md`, RTR, RTC y los scripts `test:financial*` (`front-back-server/package.json:153-158`, verificado).
- **Método:**
  - Oráculos BigInt y un reconciliador SQL propio (`support/rt02-reconciler.ts`).
  - Convención `it.failing` = hallazgo reproducido.
  - Mutación manual con restauración verificada.
  - Modelo de estados, stress, intermitencia N=20 e inyección de fallos en 16 puntos.
  - **Solo SQLite.**
- **Resultado inicial:**
  - 45 hallazgos: P0 1, P1 6, P2 6, P3 32.
  - 98 mutantes: 90 muertos, 8 vivos (1 equivalente).
  - ≈365.330 casos generativos.
  - 10.000 ventas de stress sin fallos.
  - 1.800 corridas de intermitencia sin fallos.
- **Auditor 07:**
  - Subió RT-06-04 a P1 (POS en `pendingRecovery`).
  - Confirmó RT-05-06 como mensaje engañoso, no como bug fiscal.
  - Dejó a decisión RT-03-01, RT-06-02, RT-03-04, RT-03-02 y RT-02-01.
  - Listó 10 falsos negativos (07 §"Falsos negativos").
- **Vuelta 1 (H1–H16):**

  | Id | Corrección |
  |---|---|
  | H1, RT-04-01 | Referencia en `paymentGate`/`canSubmit`; ya no se borra en `clearCashReceived` |
  | H2, RT-06-01 | WS autenticado por tenant y usuario |
  | H3, RT-05-02 | Restock en transacción + lock |
  | H4, RT-05-01 | No-op si `manageStock` no cambia |
  | H5, RT-06-04 | `SaleValidationError`: `Bm:status_order/application/sale-pricing-policy.ts:8`; `register-sale.usecase.ts:536` |
  | H6, RT-06-03 | Permiso fiscal al cambiar de categoría |
  | H7, RT-05-03 | Re-reserva de pendientes |
  | H8 | `ProductChangeStockSubscriber` muerto retirado |
  | H9, N28 | Familia congelada en devoluciones |
  | H10, RT-02-01 | `incomplete` y rótulos neutros |
  | H11 | Inválido → error en motor, ticket, `tax-report`, `sumMoney` y `record-operations` |
  | H12, N36 | Un UNIQUE parcial no cuenta |
  | H13, N31 | `saleTaxLinesFkHealth` |
  | H14 | Prueba de redondeo DOWN, para RT-04-03 |
  | H15, RT-03-03 | **BLOQUEADO** por R5.05 |
  | H16, RT-05-06 | `ACCOUNTING_SETTLEMENT_INCONSISTENT` |

  Además, RT-02-02 (`sourceId` determinista) y RT-02-04 (rechazo de ≤ 0).
- **Vueltas 2–3 (R1–R8):**
  - R1: el WS se cortaba a los 15 min (**regresión de H2**: revalidar el JWT por evento). Se corrigió con revalidación de la membresía y caché de 30 s (`B:ws-schema.ts:89-96`, `MEMBERSHIP_TTL_MS = 30_000`, verificado).
  - R2: el permiso de categoría solo aplica con `taxEnabled`.
  - R4: `recommitWaitlist` sin un `catch` que se trague errores.
  - R5: los eventos de stock se emiten después del commit.
  - R3, R6, R7, R8 y "v15 en el admin": falsos positivos.
- **P0 RT-08-01** (reportado por el usuario, no detectado por el red team):
  - `useSales` enviaba los adicionales con `reservedStock`/`availableStock`, campos de catálogo del lote 4, y GraphQL rechazaba `ExtProductFoodInput` con BAD_USER_INPUT. La venta quedaba bloqueada.
  - **Corrección:** lista blanca en `H:useSales/helpers/extra-input.utils.ts:10,16,22,41,51,69` (`EXTRA_INPUT_FIELDS`, `toExtraInput`, `toOptionalInput`, `toSaleLineInput`), usada en `H:useSales/index.ts:15,1248,1670`. Tiene test y un mutante muerto.
  - **Archivo sin rastrear en git.**
  - **Causa del falso negativo:** las pruebas armaban el payload a mano.
- **Verificación declarada:** back 197 suites/1.634 tests; hook 337; admin 539; motor 28 pass + 2 todo.

> I-05: **RTR §1/§9/§20/§21 y RTC §C/§D no se actualizaron tras D-11..D-14.**
> - Siguen diciendo "DECISIÓN" e "`it.failing` vigente" para RT-03-01, RT-06-02, RT-03-04 y RT-03-02.
> - En el código, los tests ya son `it` normales: `Bm:status_order/__tests__/rt03-tax-matrix.integration.test.ts:173,182,273,284,329` y `rt06-client-tamper` (`:225,239,257`). Solo queda `it.failing` en RT-03-03 (`rt03-tax-matrix:288`).
> - El conteo real es 25 corregidos de 45, no 21.
> - El "veredicto §23: NO APTA hasta cerrar D-11" ya no aplica a D-11 en código; sigue aplicando a TAX-PUB y PG.
> - RTC §D atribuye D-11 y D-14 al "Contador", pero los decidió el propietario. La validación del contador sigue recomendada (CL:291).

#### 11.10 RT-08-01 y decisiones D-10..D-15 (implementación)

| Decisión | Implementación verificada |
|---|---|
| D-11 | `incResponsible` en el perfil versionado: `Bm:merchant_legal/.../public/ddl/20261201141000-store-legal-inc-responsible.ts` (sin rastrear), `update-store-legal-profile.usecase.ts:26` y `Bm:taxes/domain/resolve-line-tax.ts:68`. Un INC con `incResponsible === false` → null → NO_GRAVADO. Si es null, deriva `false` solo con `taxDefaultCode` NO_GRAVADO explícito, para que las tiendas que hoy cobran INC no cambien (comentario de la migración) |
| D-12 | Acción `approve` en la vista `orders` (`B:shared/infrastructure/authorization/permission-catalog.ts:46`). En HEAD la vista `orders` no la tenía y `approve` existía solo en `tables`. `assertDiscountAuthority` con `DEFAULT_MAX_DISCOUNT_PERCENT = 10` (`sale-pricing-policy.ts:45,47`). Validación al cobrar y al guardar el pendiente (`Bm:pending_sales/interfaces/graphql/resolvers/pending-sales.resolver.ts:7,42`). `discountAppliedBy` (`register-sale.usecase.ts:344`; migración `20261201166000-sale-discount-applied-by.ts`). SUPERADMIN recibe `orders.approve` (`Bm:roles/.../dml/20261201166100-superadmin-orders-approve.ts`). Espejo en el front: `H:useSales/helpers/discount-policy.utils.ts:5` y `A:orders/create/saleRules.ts:55-61` |
| D-13 | `product_models_sold.taxSource` (`sequelize-product-sold.model.ts:54`; migración `20261201166000-sale-tax-source.ts`), fila "Sin clasificar" y diagnóstico (`tax-diagnostics.ts:92`). Aviso no bloqueante en el POS: `A:orders/create/ModalSales/index.jsx:48-49`, alimentado por `H:useSales/helpers/line-tax.utils.ts:43,120` |
| D-14 | Motor `taxBorneByMerchant` (`M:src/cart-totals.ts:73-74,176,195,203`). Asiento Dr `OPERATING_EXPENSES` 5195 por el impuesto de la cortesía, sin reducir el ingreso (`Bm:accounting/domain/posting-rules.ts:137-144,164`), con guard `ACCOUNTING_COURTESY_TAX` |
| D-15 | Rótulo neutro de H10 (`report-data.helpers.ts:478`, `profitAndLossLabels(costRecorded)`) |
| Orden de migraciones | `sortMigrationPaths` (`umzug.config.ts:38,62`) + test `migrations/__tests__/umzug-order.test.ts` (sin rastrear) |

- **Re-auditoría de D-11..D-14.** No hay informe escrito. La evidencia es indirecta:
  - el test "R3 (D-12): el tope AMOUNT usa la base descontable del motor — la bolsa no cuenta" (`rt06-client-tamper:257`), que revela una ronda de correcciones;
  - la lección del orquestador "guards nuevos que bloquean ventas legítimas (… SALE_DISCOUNT_FORBIDDEN)";
  - la verificación final: back 202 suites/1.684 tests y `tsc` 0; hook 344 + build; admin 547; motor 31 + 2 todo.

  **Recomendación:** hacer una re-auditoría formal de D-11..D-14 antes del commit.
- **Pendientes que deja:**
  - D-16 y D-17.
  - **Sin UI de `incResponsible`:** no hay formulario de perfil legal. Hoy solo se fija por API, o queda derivado.

> I-06: el admin tenía `maxDiscountPercent: 20` por defecto en HEAD (`git show HEAD:…/configuration/general/schema.ts:20`). En el árbol de trabajo vale 10 (`A:configuration/general/schema.ts:21`), igual que el back. Las tiendas que ya guardaron 20 conservan 20. El setting existía antes, sin aplicarse en el back (`configuration-schema.ts:46` ya estaba en HEAD).

---

### 12. Matriz de cumplimiento

**Estados declarados:** los del CL, el RTC o el RTR.

**Estado verificado:**

| Valor | Significado |
|---|---|
| **V** | Verificado por mí en el código; se cita la ubicación |
| **V-git** | Verificado en el historial o el índice |
| **NM** | No muestreado: se acepta lo declarado |
| **DISCREPA** | Lo encontrado en el código o en otros informes contradice lo declarado |

**Criterio de "terminada":** el criterio de aceptación del CL se cumple con una prueba citada. Si falta una parte de la aceptación, la tarea se trata como PARCIAL aunque el checklist diga HECHO, y se indica.

#### 12.0 Fase 0 — Diagnóstico y SPEC

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R0.01 | — | Auditoría por dimensiones | HECHO | V-git (6 informes en `e92faea`) | docs | `docs/audits/research/01..06` | Casos 1–3, 6, 7, 12; E2E $899 | Terminada: 6 informes con evidencia | — |
| R0.02 | — | SPEC, CL y veredicto | HECHO | V-git | docs | SPEC, CL, PPR | — | Terminada | **PPR obsoleto (I-03)** |

#### 12.1 Fase 1 — Build y versión del motor

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R1.01 | DEP-5 | Commit y tag v16.0.0 del motor | PENDIENTE (RA) | V-git: `src/tax.ts` en AM, sin tag | motor | `src/*`, `test/` | — | No hecho | Autorización de commit |
| R1.02 / TAX-PUB / N9 | DEP-1 | Publicar `exact-cart-totals@16.0.0` | PENDIENTE (RA, P0) | NM | motor | `package.json:3` (16.0.0) | — | No hecho | **Bloquea la distribución.** Lleva H11/RT-01-02 y D-14 a los consumidores |
| R1.03 | DEP-2/3/4, ARC-8 | Locks y quitar el alias | PENDIENTE (RA) | NM | back, hook, admin | `next.config.mjs:139`, `jest.config.ts:17`, `tsconfig.json:28` | — | No hecho | Tras R1.02 |
| R1.04 | DEP, ARC-8 | CI `npm ci` + `npm ls` único | HECHO | V (`deps-integrity.yml` en los 3 repos) | back, hook, admin | `.github/workflows/deps-integrity.yml` | YAML validado | Terminada como job. **Falla por diseño hasta R1.02/R1.03** | — |

#### 12.2 Fase 2 — Integridad financiera

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R2.02 | TBL-9/CON-7 | Doble cobro de pendiente | HECHO | V `pending-sales.service.ts:288,293,310-316` | back | ídem | `pending-sales.complete.test`; mutantes ×2 | La segunda `complete` con otra referencia falla | PG (N5/R9.03) |
| R2.01 | DSC-3 | Bolsa fuera de la base descontable | HECHO | V `apply-discount-to-cart.utils.ts:39,51` | hook | ídem, `cart-integrity` | `discount-fixed-tax`; mutantes | Checkout sin descuadre con bolsa | — |
| R2.07 | DAT-9/SEC-6/PRF-9 | Bitácora de cambios fiscales | HECHO | V migración `20261201100000:9`; `product-tax-audit.ts:3` | back | ídem | Integración SQLite | Fila por cambio, en la misma transacción. **El CL nombra la tabla `product_tax_events`; la real es `product_tax_changes`** | — |
| R2.08 | SEC-4/UX-13/PRF-10 | Solo el dueño cambia la fiscalidad | HECHO | V `products.resolver.ts:28,40`; `authorize.ts:120`; `ProductTaxSection.tsx:19` | back, admin | ídem | Permitido/negado + mutantes | Terminada; D-4 confirmada | SEC-01 (roles) |
| R2.03 | TIP-1 | `tip` en `registerSalesStore` | HECHO | V `status_order.gql:27,38` (el CL cita `mutations/schema.gql`) | back, hook, admin | ídem | Caso 9: 118.000 / Cr 2380 | Terminada | R6.05 (propina sugerida, RC) |
| R2.10 | ONB-14 | Jurídica ⇏ no responsable; alta atómica | HECHO | V `legal-profile.rules.ts:84` | back | ídem, `store.resolver.ts` | Unitaria + fallo simulado | Regla terminada. **La atomicidad es por compensación, no por una transacción** (N4: sin sesión queda solo en log) | N4 |
| R2.09 | UX-9 | Ticket "no fiscal" | HECHO | V `receipt-settings.ts:116`; `receipt-printer.ts:407`; `whatsapp-receipt.service.ts:80` | back, admin | ídem | Test de texto | Leyenda en el ticket, en WhatsApp y en el PDF | El texto final lo revisa el contador. `receipt-printer.ts` está en la zona que edita la otra sesión |
| R2.11 | Casos 8, 9, 16, 17 | Fixtures del brief | HECHO | V (archivo `brief-cases.integration.test.ts`) | back | ídem | SQLite | 4 casos verificados | PG |
| R2.06 | TBL-2/PRF-11 | La mesa detecta cambio de impuesto | HECHO | V `table-sessions.service.ts:113` | back | ídem; migración `090000` (NM) | Integración | Terminada | — |
| R2.04 | MON-8/PAY-2 | `tip`/`valueDelivery`/`change` decimales | HECHO | V-git (migración `091000` en `e92faea`) | back | ídem | QueryInterface simulado en PG | En SQLite es un no-op | **N5: PG real** |
| R2.05 | MON-3 | Sin `parseFloat` en la vista previa y en el reporte | HECHO | V `taxPreview.ts:5,60` | admin | ídem, `finance/taxes/helpers.ts` | es-CO/en-US | Terminada | N35 cerrado por H11 |

#### 12.3 Fase 3 — Reportes y KPIs

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R3.01 | RPT-5/6 | `byDay` por día civil | HECHO | V `report-data.service.ts:39,461` | back | ídem | 31-dic 23:30 Bogotá | Terminada | N2 (otros módulos) |
| R3.02 | ACC-1 | KPI sin impuestos | HECHO | V `kpi.math.ts:66` | back, admin | ídem, dashboard repo `:25` | Integración + RTL | $899 → 832,41 | — |
| R3.03 | RPT-11, UX-11 | Rótulo, BOLSA separada, conciliación | HECHO (bolsa contable BLOQUEADA) | V `tax-report.query.ts:32,317` | back, admin | ídem | `tax-report.reconciliation` | Reporte terminado. **El concepto contable de bolsas está bloqueado (D-5)** → en rigor PARCIAL | D-5, N12 (exporte sin conciliación) |
| R3.04 | ACC-4/INV-10 | P&G | HECHO | V `report-data.helpers.ts:478`; `operation-policies.ts:55` | back, admin | ídem | Integración | P&G sin costo | Margen: R7.04; D-15 |
| R3.05 | RPT-1/12… | Retiro de `src/api` | HECHO | V-git (369→175 archivos) + `legacy-api-retired.test.ts` | back, hook | ídem | Test de schema | Terminada (194 archivos según git) | N11 (correo legacy) |
| R3.06 | RPT-3/7 | Devoluciones por `confirmedAt` | HECHO | NM | back | `report-data.service.ts` | nov→dic | Terminada | — |
| R3.07 | RPT-8 | `byPaymentMethod` desde `sale_payments` | HECHO | V `report-data.helpers.ts:278,302` | back | ídem | 50/50 | Terminada | — |
| R3.08 | RPT-4/9/10 | Drill-down, SQL, snapshot mensual | HECHO ((c) BLOQUEADO) | V (a) `report-data.service.ts:194` | back | ídem | — | **(c) bloqueado por D-01 → en rigor PARCIAL.** Benchmark de 100k sin evidencia | D-01, ACC-20 |

#### 12.4 Fase 4 — Perfil fiscal y onboarding

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R4.01 | PRD-19 | Productos sin clasificar | HECHO | V `products/schema.gql:205`; `operation-policies.ts:141` | back, admin | ídem | Integración + RTL | Terminada (reforzada por D-13) | — |
| R4.02 | ONB-15/PRF-13 | `updateStoreLegalProfile` | HECHO | V `operation-policies.ts:363`; `services/index.ts:16` | back | ídem | Venta antes/después | Back terminado. **Sin formulario en el admin** | UI del perfil legal (también para `incResponsible`) |
| R4.03 | ONB-6/7/DIAN-6 | Régimen frente a responsabilidades RUT | PENDIENTE (RC) | — | back, admin | — | — | — | Contador |
| R4.04 | ONB-13/PRF-7/8/DAT-1 | Versiones del perfil | HECHO | V-git (migraciones `130000`/`140000` public) | back | ídem | Integración | Terminada. Solo versiona régimen y franquicia | Documentar |
| R4.05 | ONB-5 | CIIU completo | PENDIENTE (RC) | — | back | — | — | — | Contador |
| R4.06 | ONB-8 | `isFranchise` | HECHO | V `update-store-legal-profile.usecase.ts:25` | back | ídem | 119.000 → 100.000/19.000 | Terminada | D-7 |
| R4.07 | PRF-3, UX-2 | Modal antes/después | **PARCIAL** | **DISCREPA**: el test RTL "R4.07: cancelar no guarda" existe en `A:configuration/general/index.test.tsx:55` | admin | ídem | RTL | En el código está terminada; el CL no se actualizó | Actualizar el CL. `taxClassificationStatus` sin evidencia |
| R4.08 | ONB-1 | `taxEnabled` exige CO | HECHO | V `configuration-schema.ts:167,176` | back | ídem | Unitaria | Terminada | D-8 |
| R4.09 | PRF-1 | Reset de preferencias no apaga impuestos | HECHO | V `A:…/taxSettings.ts:291`, `index.tsx:151`, test `:178` | **admin** (el CL dice back) | ídem | Unitaria | Terminada; **el repo declarado no coincide** | — |
| R4.10 | PRD-18 | Aviso de código por vencer | PENDIENTE | — | back, admin | — | — | Sin iniciar | — |
| R4.11 | ONB-9/PRF-5 | Rol en la cadena, IBUA/ICUI | PENDIENTE (RC) | — | — | — | — | — | Contador |
| R4.12 | ONB-11/12 | Establecimientos, ICA | PENDIENTE (RC) | — | — | — | — | — | Contador |
| R4.13 | ONB-4… (P3) | `tradeName`, Excel, `vat` | PARCIAL | NM (`tradeName` aparece en `merchant-legal.repository.ts:55`) | back | — | — | Solo `tradeName` en el back | Admin, Excel |

#### 12.5 Fase 5 — Productos y multiactividad

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R5.01 | MUL-5 | Jerarquía con categoría | PARCIAL | V-git (migración `category_products 130000`) | back | ídem | Unitaria | Solo en el back | UI admin; el hook no aplica la categoría (lo mitiga el `taxPreview` del back) |
| R5.02 | MUL-1 | Default por actividad de la categoría | HECHO | NM | back | — | Caso 6 mixto | Terminada | — |
| R5.03 | MUL-2 | Contexto en sitio / para llevar | PENDIENTE (RC) | — | — | — | — | — | Caso 13 |
| R5.04 | MUL-3/4 | `eaId` y `byActivity` | HECHO | V-git (migración `ea-id 130000`) | back | ídem | Integración | Terminada | N18 (verificar el origen de `eaId`) |
| R5.05 | PRD-3/5/DSC-11 | Impuesto propio por extra | PARCIAL | V (el motor grava extras; `product_extra` sin `taxCode`) | motor, back | — | Motor (13.900) | Back bloqueado por el reparto de devoluciones | **Bloquea H15/RT-03-03** |
| R5.06 | PRD-8 | Cantidades decimales | BLOQUEADO | — | todos | 30 módulos | — | Plan de 6 pasos | Lote propio |
| R5.07 | PRD-7 | `itemType` | PARCIAL | V-git (migración `item-type 130000`) | back | ídem | — | Sin UI | UI admin |
| R5.08 | PRD-10/DSC-10 | Cortesías | PENDIENTE (RC) | — | — | — | — | **Resuelto en parte por D-14** (solo PER_UNIT) | Contador, para IVA/INC porcentual |
| R5.09 | MON-14… (P3) | Línea sin código → NO_GRAVADO | PARCIAL | V (`line-tax.utils.ts:120`) | back, hook | — | — | Parte cubierta (y D-13) | Bolsa como producto del sistema, variantes |

#### 12.6 Fase 6 — Pagos, propinas y caja

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R6.01 | PAY-3 | Pagos mixtos | PARCIAL | V `sale-payment-registration.ts:48` (apagado) | back | ídem | Caso 11 | Back listo y **deshabilitado** | UI POS; devolución de mixtos (`REFUND_PAYMENT_UNSUPPORTED`); RT-02-02 era un prerrequisito |
| R6.02 | ACC-11/PAY-6 | Liquidación del adquirente | PENDIENTE (RC) | — | — | — | — | — | Contador |
| R6.03 | TIP-7/ACC-10 | `TIP_PAYOUT` | PARCIAL | V `posting-rules.ts:262,275,326` | back | ídem | Test de la regla | Solo la regla contable | Migración del CHECK de `cash_movements`, caso de uso, reporte, UI |
| R6.04 | TIP-12/REF-14 | Devolución de domicilio | BLOQUEADO | — | back | — | — | Requiere un lote propio | D-3 (propina) |
| R6.05 | TIP-2/11 | Propina sugerida | PENDIENTE (RC) | — | — | — | — | — | Ley 1935 |
| R6.06 | PAY-5 | Referencia obligatoria | HECHO | V `register-sale-payment.ts:24` | back, hook, admin | ídem | Integración | Terminada + H1; D-10 confirmada | — |
| R6.07 | DSC-4… | Descuento condicionado, retenciones | PENDIENTE (RC) | — | — | — | — | — | Contador |
| R6.08 | PAY-10..13… | UNIQUE parcial de pago, `DISCOUNT_CAPPED` | PARCIAL | V-git (migración `150000`) | back | ídem | — | UNIQUE hecho | `DISCOUNT_CAPPED` |

#### 12.7 Fase 7 — Contabilidad e inventario

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R7.01 | INV-12 | RESTOCK inicial, apertura, conciliación | PARCIAL | V-git (`210000`); `inventory-availability.gql:164` | back | ídem | — | Back hecho | Extras heredados; carrera del restock de extras (`product-extra.resolver.ts:199-206`, restock fuera de transacción) |
| R7.02 | ACC-16 | `SUPPLIER_PAYMENT` clasificado | HECHO | V `chart.ts:39,61,78` | back, admin | ídem | Integración | 2205 ya no se debita | Legacy con concepto NULL |
| R7.03 | INV-1/ACC-8/INV-4 | Módulo de compras | PENDIENTE (RC) | — | — | — | — | Diferido al módulo de proveedores | — |
| R7.04 | INV-3/11, ACC-6/INV-8 | Costo promedio | PENDIENTE | — | — | — | — | Diferido | — |
| R7.05 | INV-9 | Recetas | PENDIENTE | — | — | — | — | Diferido | — |
| R7.06 | ACC-13 | Pasivo 2810 | PENDIENTE (RC) | — | — | — | — | — | Contador |
| R7.07 | ACC-7 | `TAX_PAYABLE_BAG` | PENDIENTE (RC) | — | — | — | — | — | D-5 |
| R7.08 | ACC-20… | Replay, cierre, terceros | PENDIENTE | — | — | — | — | Diferido | — |
| R7.09 | INV-2… | Terceros, devoluciones a proveedor | PENDIENTE | — | — | — | — | Diferido | — |
| R7.10 | Mapeos | Mapeos editables y reclasificación | HECHO | V `accounting-mappings.ts:86`; `operation-policies.ts:244`; migración `160000` | back, admin | ídem | Integración | Terminada tras 2 BLOCKER | RT-02-07 (observación) |
| R7.11 | ACC-12/17 | Cuenta de descuentos, umbral de faltantes | PENDIENTE (RC) | — | — | — | — | — | — |

#### 12.8 Fase 8 — Documento fiscal (DIAN)

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R8.01 | DIAN-1 | Proveedor tecnológico | PENDIENTE (RA, P0) | — | — | — | — | — | Contrato |
| R8.02 | DIAN-1/2… | `fiscal_documents` + simulador | PENDIENTE (P0) | — | back | — | — | — | Depende de R8.03 |
| R8.03 | DIAN-3 | Numeración | PENDIENTE (P0) | — | back, admin | — | — | — | — |
| R8.04 | DIAN-4 | Notas de ajuste | PENDIENTE (P0) | — | back | — | — | — | — |
| R8.05 | — | Integración real | PENDIENTE (RA) | — | — | — | — | — | — |
| R8.06 | DIAN-5/SEC-9 | `fiscal_outbox` | PENDIENTE | — | — | — | — | — | — |
| R8.07 | DIAN-7 | Adquirente | PENDIENTE | — | — | — | — | — | — |
| R8.08 | SEC-8 | Vault/KMS | PENDIENTE (RA) | — | — | — | — | — | — |
| R8.09 | 5 UVT | Tope del tiquete | PENDIENTE (RC) | — | — | — | — | — | Contador |
| R8.10 | Operación interina | Procedimiento con un facturador externo | PENDIENTE (RC) | — | docs | — | — | — | **Condición del piloto** |
| R8.11 | REF-3, DIAN-10 | Ajuste fiscal frente a pago | PENDIENTE (RC) | — | — | — | — | — | — |

#### 12.9 Fase 9 — Datos, concurrencia, seguridad

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R9.01 | SEC-01 | Permisos de caja | PENDIENTE | — | back | — | — | — | Roles del dueño |
| R9.02 | `.env` | Sacar `.env` y rotar | PENDIENTE (RA) | **V-git: `.env` en stage hoy** | back | `.env` | — | **Riesgo activo** | Rotar secretos |
| R9.03 / N27 / T-13 | T-01, TBL-4 | CI con Postgres | PARCIAL | V (existe `integration-postgres.yml`) | back | ídem | **Nunca ejecutado** | No verificado | PG o Docker |
| R9.04 | TBL-5/CON-17 | UNIQUE de `pCodeRef` | HECHO | V migración `170000`; `unique-index.ts:33` | back | ídem | Tenant sucio (SQLite) | **Cambió en la re-auditoría:** ya no falla la migración; registra el aviso y lo deja a `repair` | Lock por `pCodeRef` (`register-sale.usecase.ts:154`) |
| R9.05 | DAT-12/13 | Índices, FK RESTRICT | HECHO | V `171000:38` (solo PG) | back | ídem | Migración | En SQLite no hay FK | PG |
| R9.06 | DAT-5/DIAN-8 | Familia y DIAN congeladas | HECHO | V `product-sold.model.ts:51`; `tax-report.query.ts:87`; renombre `165000` en stage | back | ídem | Integración | Terminada + H9 | — |
| R9.07 | ARC-1 | Resolver en el motor | PENDIENTE | — | todos | — | — | — | Requiere publicar |
| R9.08 | ARC-4 | Caché del catálogo | HECHO | V `H:useTaxes/index.ts:44,56` | hook, admin | ídem | — | Terminada | — |
| R9.09 | MON-1/3 | Centavos, ESLint | HECHO | NM (ESLint) | hook, back | — | Propiedades | Terminada | N26 |
| R9.10 | ARC-3/D-01 | Scalar Money | PARCIAL | V `scalar-money.gql:2` | back, hook, admin | ídem | Round trip | Money hecho | D-01; RT-01-08 (`test.failing`) |
| R9.11 | Propiedades | Suite con semilla | HECHO | V-git (`test/properties.test.mjs` sin rastrear) | motor | ídem | 10.000 semillas | Terminada; encontró un bug | **Archivo sin rastrear** |
| R9.12 | P3 varios | Outbox, inputs, logs… | PENDIENTE | — | — | — | — | — | — |

#### 12.10 Fase 10 — Migración de tenants y distribución

| ID | Hallazgo | Descripción | Declarado | Verificado | Repo | Archivos | Pruebas | Resultado | Pendientes |
|---|---|---|---|---|---|---|---|---|---|
| R10.01 | SPEC §32 | Diagnóstico por tenant | HECHO | V `package.json:135` | back | `scripts/tax-diagnostics.ts` | Copia local | 10 chequeos en solo lectura (+D-13) | — |
| R10.02 | §42 | Decisiones del contador | PENDIENTE (RC) | — | docs | — | — | — | 17 puntos |
| R10.03 | PRF-12 | `taxProfileImpact` | HECHO | V `taxes/schema.gql:176`; `operation-policies.ts:71` | back, admin | ídem + `A:…/taxProfileImpact.ts` | Integración | Terminada | RT-06-08 (¿`settings.read` es suficiente?) |
| R10.04 | — | Piloto | PENDIENTE (RA) | — | — | — | — | — | R1.03, R8.10 |
| R10.05 | — | Despliegue por modalidad | PENDIENTE (RA) | — | — | — | — | — | — |

#### 12.11 Hallazgos nuevos N1–N36

| ID | P | Descripción | Declarado | Verificado | Repo | Archivos | Resultado / pendiente |
|---|---|---|---|---|---|---|---|
| N1 | P2 | Devoluciones sin el impuesto por línea en `withItems` | Sin cierre registrado | **DISCREPA**: `Bm:sales_refunds/.../sequelize-sale-refunds.repository.ts:16,52,85` ya selecciona y expone `taxCode/taxRate/taxBase/taxAmount` (cambio de `e92faea`) | back | ídem | Probablemente resuelto en el back. Falta confirmar la UI y cerrarlo en el CL |
| N2 | P2 | Días UTC fuera de reportes | Abierto | V: `Bm:cash_management/application/use-cases/unlinked-sales.ts:7` sigue con `toISOString().slice(0,10)`. `weekly-stock-comparison.ts:6` ya usa `America/Bogota` | back | ídem | **Abierto** en `unlinked-sales` |
| N3 | P3 | El carrito no se recalcula si el perfil llega tarde | Abierto | NM | hook | — | Abierto |
| N4 | P2 | Compensación del alta sin sesión | Abierto | NM | back | — | Abierto |
| N5 | P2 | R2.04 en PG simulado | Abierto | — | back | — | PG |
| N6 | P2 | `normalizeDashboardFilter` sin la zona | HECHO (lote 2) | NM | back | — | Cerrado |
| N7 / RT-06-07 | P2/P3 | `.tsx` de pkg-hook no corren | RA | NM | hook | `jest.config.ts:8` | Instalar devDeps (riesgo para el enlace del motor) |
| N8 | P2 | Bogotá fijo en refunds/cancellations | HECHO (lote 2) | NM | back | — | Cerrado |
| N9 | P0 | Locks en 15.0.0 | RA | — | todos | — | = R1.02/R1.03 |
| N10 | P1 | `vercel.json` → `build/app.js` | RA | NM | back | — | Abierto |
| N11 | P1 | El correo legacy importa JS no compilado | Abierto | NM | back | `shared/infrastructure/mail/legacy-email.sender.ts` | Abierto (preexistente) |
| N12 | P2 | Exporte sin conciliación; cohortes | Abierto | — | back | — | Abierto |
| N13 | P2 | `pepeline.yaml` con Node 14 | Abierto | V (el archivo existe) | back | `.github/workflows/pepeline.yaml` | Abierto |
| N14 | P3 | `pepeline.yaml` sin `permissions` | Abierto | — | back | ídem | Abierto |
| N15 | P2 | El reintento por mismatch no actualiza el precio | CERRADO | NM | hook | — | Cerrado |
| N16 | P2 | Pérdida de `effective*` | CERRADO | NM | hook | — | Cerrado |
| N17 | P2 | Error crudo en `merchant-legal.resolver` | CERRADO | NM | back | — | Cerrado |
| N18 | P3 | Origen de `eaId` en `byActivity` | Abierto | — | back | — | Abierto |
| N19 | P3 | Constante muerta en el admin | CERRADO | NM | admin | — | Cerrado |
| N20 | P2 | Test intermitente | CERRADO | V (`settleInventoryFlushes` en `tenant-sandbox.ts`) | back | — | 0/1.800 |
| N21 / N25 | P2/P3 | stock 0 → 1 | CERRADO | NM | back | — | Cerrado |
| N22 | P2 | `SPLIT_PAYMENTS` mutable | CERRADO | V `sale-payment-registration.ts:48` | back | ídem | Cerrado |
| N23 | P2 | `.catch(() => 0)` sin log | CERRADO | NM | back | — | Cerrado |
| N24 | P2 | Tope de 2815 best effort | CERRADO | V `ledger.ts:99-119` | back | ídem | Cerrado |
| N26 | P3 | `order-total.ts` sin uso | Abierto | V (el archivo existe) | back | `Bm:status_order/application/order-total.ts` | Decidir borrar o migrar |
| N27 | P2 | Workflow de PG sin ejecutar | Abierto | V | back | `integration-postgres.yml` | = R9.03 |
| N28 / RT-03-06 | P3 | Devoluciones sin familia congelada | HECHO (H9) | NM | back | `tax-report.query.ts` | Cerrado |
| N29 | P1 | `catch` de migraciones demasiado amplio | CERRADO | V `unique-index.ts:147` | back | ídem | Cerrado |
| N30 | P1 | Tenant con el modelo adelantado | CERRADO | V `tenant-runner.ts:21-23`; `register-sale.factory.ts:184` | back | ídem | Cerrado; varias réplicas sin probar (PG) |
| N31 / RT-05-05 | P2 | FK ausente no reportada | HECHO (H13) | NM | back | `unique-index-check.ts` | Solo SQLite |
| N32 | P2 | Alerta de índices con el flag apagado | CERRADO | NM | back | — | Cerrado |
| N33 | P2 | `statement_timeout` de 60 s fijo | **Abierto** | V `unique-index.ts:46-47` | back | ídem | Abierto |
| N34 | P2 | `lockStoreMappings` con UPDATE | CERRADO | V `ledger.ts:106,119` | back | ídem | Cerrado |
| N35 | P2 | `sumMoney` suma 0 | Cerrado vía H11/RT-06-06 (el CL no lo dice) | NM | admin | `finance/taxes/helpers.ts` | **El CL no registra el cierre** |
| N36 / RT-05-04 | P3 | UNIQUE parcial aceptado | HECHO (H12) | NM | back | migración `170000` | Solo SQLite |

#### 12.12 Red team (RT-*)

| ID | P | Descripción | Declarado (RTC/RTR) | Verificado | Repo | Archivos | Pruebas | Resultado / pendiente |
|---|---|---|---|---|---|---|---|---|
| RT-08-01 | P0 | `BAD_USER_INPUT` en extras | CORREGIDO | V `extra-input.utils.ts:10-69`; `useSales/index.ts:15,1248,1670` | hook | ídem | `extra-input.utils.test`; mutante | Cerrado. **El archivo está sin rastrear.** Falta generalizar el contrato con filas reales |
| RT-04-01 | P1 | Referencia de pago borrada | CORREGIDO (H1) | NM | hook, admin | `useSales`, `ModalSales/index.jsx` | Verificación final | Cerrado. Falso negativo 07 #10 sin prueba dedicada |
| RT-06-01 | P1 | WS sin auth | CORREGIDO (H2 + R1) | V `ws-schema.ts:89-96` | back | ídem | `rt06-permission-matrix` | Cerrado. `StockUpdatedById` y revocación en vivo: sin prueba (07 #4) |
| RT-05-02 | P1 | Restock sin transacción | CORREGIDO SQLite | NM | back | `stock.resolver.ts` | `rt05-stock-integrity` | **PENDIENTE-PG** |
| RT-05-01 | P1 | Stock fantasma | CORREGIDO (H4) | NM | back | `sequelize.controller.repository.ts` | ídem | Cerrado |
| RT-06-04 | P1 | Error plano tratado como ambiguo | CORREGIDO (H5) | V `sale-pricing-policy.ts:8` | back | ídem | `rt06-client-tamper` | Cerrado |
| RT-03-01 | P1 | CIIU 56 frente a NO_GRAVADO | **DECISIÓN** (RTC/RTR) | **DISCREPA**: implementado D-11, `resolve-line-tax.ts:68`; test `rt03-tax-matrix:173,182` en `it` | back | ídem | ídem | Cerrado en código; el informe está obsoleto (I-05). Validación del contador recomendada |
| RT-06-03 | P2 | Categoría sin permiso | CORREGIDO (H6 + R2) | NM | back | `products.resolver.ts` | Verificación final | Cerrado. Excel y borrado de categoría sin probar (07 #5) |
| RT-05-03 | P2 | Re-reserva de pendientes | CORREGIDO (H7 + R4) | NM | back | `inventory-ledger.ts` | `rt05-stock-integrity` | Cerrado |
| RT-04-03 | P2 | Prueba DOWN | CORREGIDO (H14) | NM | back | — | — | Mutante 04-M06 **sin re-ejecutar** |
| RT-06-02 | P2 | Cortesía con solo `orders.create` | **DECISIÓN** | **DISCREPA**: D-12 implementado; `rt06-client-tamper:225,239,257` | back, hook, admin | §11.10 | ídem | Cerrado en código. Pendientes cobrados por otro rol: cubierto por `discountAppliedBy` |
| RT-03-04 | P2 | Sin clasificar = NO_GRAVADO legal | **DECISIÓN** | **DISCREPA**: D-13 implementado; `rt03-tax-matrix:329` | back, hook, admin | §11.10 | ídem | Cerrado |
| RT-03-03 / H15 | P2 | Bolsa como extra | BLOQUEADO (R5.05) | V `rt03-tax-matrix:288` `it.failing` | back | — | ídem | **Abierto** |
| RT-01-02 | P3 | Cantidad inválida en el motor | CORREGIDO (sin publicar) | NM | motor | `src/tax.ts` | Motor | No llega a los consumidores sin R1.02 |
| RT-01-06 | P3 | Ticket `fin()` | CORREGIDO | NM | back | `receipt-totals.ts` | — | Cerrado |
| RT-01-07 | P3 | `tax-report cents()` | CORREGIDO | NM | back | `tax-report.ts` | — | Cerrado |
| RT-06-06 | P3 | `sumMoney` null | CORREGIDO | NM | admin | `helpers.ts` | `rt06-sum-money` | Cerrado |
| RT-02-03 | P3 | `record-operations` | CORREGIDO | NM | back | — | `rt02-posting-matrix` | Cerrado |
| RT-02-01 | P3 | P&G sin costo | CORREGIDO + D-15 | V `report-data.helpers.ts:478` | back, admin | ídem | `rt02-reference` | Cerrado con rótulo neutro |
| RT-02-02 | P3 | `sourceId` determinista | CORREGIDO | NM | back | `posting-rules.ts` | ídem | Cerrado |
| RT-02-04 | P3 | Rechazo de ≤ 0 | CORREGIDO | NM | back | ídem | ídem | Cerrado |
| RT-03-06 | P3 | = N28 | CORREGIDO | — | — | — | — | Cerrado |
| RT-05-04 | P3 | = N36 | CORREGIDO (SQLite) | — | — | — | — | PG |
| RT-05-05 | P3 | = N31 | CORREGIDO (SQLite) | — | — | — | — | PG |
| RT-05-06 | P3 | Mensaje de asiento | CORREGIDO (H16) | NM | back | `posting-rules.ts` | — | Cerrado. La sonda determinista (07 #8) no consta |
| RT-03-02 | P3 | Bolsa regalada | **DECISIÓN** | **DISCREPA**: D-14 implementado; `rt03-tax-matrix:273,284` | motor, back | §11.10 | ídem | Cerrado en código; requiere publicar el motor; D-16 |
| RT-01-01 | P3 | Precio de 3 decimales | ABIERTO (`todo`) | — | motor, back | `sale-pricing.ts:14` | — | Abierto |
| RT-01-03 | P3 | — | ABIERTO | — | motor, hook | `money.ts:32` | — | Abierto |
| RT-01-05 | P3 | — | ABIERTO | — | hook | `money-minor.utils.ts` | — | Abierto |
| RT-01-08 | P3 | Scalar Money | ABIERTO | — | back | `money.scalar.ts:34` | `test.failing` | Abierto |
| S-01 | P3 | `valueDelivery` en el hook | ABIERTO | — | hook | `useSales/index.ts:1281` | — | Latente |
| RT-02-05/06/07 | P3 | Observaciones del ledger | ABIERTO | — | back | — | — | Documentado |
| RT-02-08 | P3 | Filtro `idStore` con dos tiendas | ABIERTO | — | back | — | M05/M18 vivos | Brecha de prueba |
| RT-03-05 | P3 | `tax-profile.ts:92` | ABIERTO | — | back | — | — | Abierto |
| RT-03-07 | P3 | `refund-math.ts:76` | ABIERTO | — | back | — | `it.failing` | Abierto |
| RT-04-02/04/05 | P3 | Brechas de caja | ABIERTO | — | back | `cash-money.ts` | Mutantes vivos | Abierto |
| RT-05-07/08 | P3 | Latente / observación | ABIERTO | — | back | — | — | Abierto |
| RT-06-05 | P3 | `tsc` del admin (TS2305; 1.149 errores preexistentes) | ABIERTO | — | admin | — | — | Abierto |
| RT-06-08 | P3 | `settings.read` en `taxProfileImpact`/`stockReconciliation` | ABIERTO (sospecha) | — | back | — | — | Decidir |
| Carrera del restock de extras | — | Restock de extras sin transacción | ABIERTO | V `product-extra.resolver.ts:199-206` | back | ídem | — | Abierto, mismo patrón que RT-05-02 |
| R3, R6, R7, R8, "v15 en el admin" | — | — | FALSO POSITIVO | V (alias) | — | `next.config.mjs:139` | — | Descartados |

#### 12.13 Re-auditorías de lotes (BLOCKER y DEBERÍA)

| Lote | BLOCKER | DEBERÍA cerrados | Falsos positivos | Regresiones |
|---|---|---|---|---|
| 1 | B1 `$tip` en caja controlada y domicilio | D1–D6, D8 + 6 de la vuelta 2 | D7; "permiso al crear con heredado" | — |
| 2 | Permiso por `reportId`; devoluciones de anuladas | 5 (`byPaymentMethod`, P&G por concepto, Bogotá, conciliación, `tenant-cli`) | `negate("0.00")`; `civilDaySql` PG | — |
| 3 | POS↔back (`pricing.mismatch`) | Perfil versionado, reset, `byActivity`, `loadProfile(at)`, CO, `eaState` | Queries de categoría; `save-store-legal-profile` | — |
| 4 | 2 de mapeos (IVA a ingreso; reportes tras el remapeo) | Locks, `accountingConcept`, apertura, split apagado, `financial-period`, índice | H10 `civilDaySql`; orden de migraciones (ver I-04) | N20 intermitente |
| 5 | Migraciones que abortaban la cadena | Orden de locks, FK NOT VALID, NaN, Money | — | `lock_timeout` → mismo aborto (corregido con `withLockRetry`) |
| Red team | — | H1–H16, R1–R5 | R3, R6–R8, v15 | **R1:** WS cortado a los 15 min por H2 |
| D-11..D-14 | Sin informe | "R3 (D-12)" base descontable | — | Lección "SALE_DISCOUNT_FORBIDDEN bloquea ventas legítimas" (orquestador) |

---

### 13. Registro de decisiones

Clasificación:

| Código | Significado |
|---|---|
| **OWN** | Confirmada por el propietario |
| **TEC** | Técnica, tomada por los agentes |
| **PCONF** | Pendiente de confirmación del propietario |
| **PCONT** | Pendiente de contador |
| **PLEG** | Pendiente legal |

**Advertencia:** ninguna de estas decisiones constituye una interpretación legal validada. Donde se cita un artículo del Estatuto Tributario, viene de los informes de investigación y no está validado por un contador (SPEC: "Este documento no declara cumplimiento legal").

```mermaid
flowchart TB
  subgraph OWN[Confirmadas por el propietario 2026-12-01]
    D4[D-4] --- D10[D-10] --- D11[D-11] --- D12[D-12] --- D13[D-13] --- D14[D-14] --- D15[D-15]
  end
  subgraph PCONF[Pendientes de confirmación]
    D1[D-1] --- D2[D-2] --- D3[D-3] --- D7[D-7] --- D8[D-8] --- D9[D-9] --- D16[D-16] --- D17[D-17]
  end
  subgraph PCONT[Contador]
    D5[D-5] --- D6[D-6] --- C11[validar D-11/D-14] --- S42[SPEC §42]
  end
  subgraph TEC[Técnicas]
    T1[SPLIT_PAYMENTS off] --- T2[taxSource en product_models_sold] --- T3[maxDiscountPercent reutilizado] --- T4[orders.approve] --- T5[lista blanca inputs] --- T6[WS membresía 30 s] --- T7[migraciones no abortan] --- T8[sortMigrationPaths]
  end
  D01[D-01 columnas *Minor — bloqueada]
```

#### D-1 — Reporte fiscal y diario contable en hora legal de Colombia

| Campo | Contenido |
|---|---|
| Problema | Un comercio puede configurar otra zona horaria; el período fiscal colombiano se rige por la hora legal |
| Alternativas | Zona del comercio · hora de Bogotá fija · configurable |
| Decisión | Reporte fiscal y diario contable siempre en Bogotá (`TAX_REPORT_TIMEZONE`). Los exportes con `financial.taxes` se generan en Bogotá |
| Justificación | Coherencia con el período de declaración |
| Consecuencias, ventajas y limitaciones | Un comercio con otra zona ve días distintos en el dashboard (zona propia) y en el fiscal (Bogotá) |
| Archivos | `reports`, `taxes` (re-auditoría del lote 1, vueltas 2 y 3; lote 2, "reporte fiscal siempre en Bogotá") |
| Pruebas | Test 31-dic 23:30 |
| ¿Modificable? | Sí (constante) |
| Autorización | **PCONF**: "elegido; confirmar" (CL:204). No figura entre las confirmadas del 2026-12-01 |

#### D-2 — La zona del comercio manda sobre la del navegador en reportes

| Campo | Contenido |
|---|---|
| Problema | Dos fuentes de zona horaria |
| Decisión | Manda la zona del comercio |
| Archivos | `report-data.service.ts` (`groupSalesByCivilDay(events, timezone)`, `:461`) |
| ¿Modificable? | Sí |
| Autorización | **PCONF** |

#### D-3 — La propina no se reembolsa en devoluciones

| Campo | Contenido |
|---|---|
| Problema | La devolución de una venta con propina |
| Decisión | Comportamiento actual: no se reembolsa |
| Consecuencias | R6.04 excluye la propina; el saldo de 2380 se conserva |
| Limitaciones | Puede chocar con la Ley 1935 si el cliente reclama. **PLEG** sobre el fondo |
| Autorización | **PCONF**: "documentar como política" |

#### D-4 — Solo el dueño o `settings.update` cambia la fiscalidad de producto y categoría

| Campo | Contenido |
|---|---|
| Problema | SEC-4: un empleado podía cambiar `taxCode` |
| Alternativas | Solo el dueño · dueño o administrador · rol nuevo |
| Decisión | `canManageStoreSettings` (dueño o `settings.update`). Con H6/R2 se extiende al cambio de categoría con `taxEnabled` |
| Archivos | `authorize.ts:120`, `products.resolver.ts:28,40`, `ProductTaxSection.tsx:19` |
| Pruebas | Permitido/negado; `rt06-permission-matrix` |
| ¿Modificable? | Sí (migrar a rol con SEC-01) |
| Autorización | **OWN** (2026-12-01) |

#### D-5 — Cuenta contable propia para bolsas (249510)

| Campo | Contenido |
|---|---|
| Problema | La bolsa va a 2495 junto con el INC 8 % |
| Alternativas | Subcuenta 249510 con fecha de corte · nueva versión del motor fiscal · dejarlo así |
| Decisión | **Ninguna**: bloqueado, porque cambiar la regla altera el hash del replay de asientos existentes |
| Consecuencias | R3.03 separa la bolsa en el reporte, no en el diario. R7.07 sigue pendiente |
| Autorización | **PCONT** + decisión técnica de la fecha de corte |

#### D-6 — Domicilio propio como ingreso operacional en el P&G

**PCONT.** Abierto desde la re-auditoría del lote 2. Sin implementación.

#### D-7 — Franquicia + no responsable de IVA → NO_GRAVADO

| Campo | Contenido |
|---|---|
| Problema | Combinación no prevista en la matriz |
| Decisión | NO_GRAVADO, tomada por el agente en el lote 3 |
| Justificación | Quien no es responsable de IVA no lo cobra (regla general de `SPEC-IMPUESTOS.md` §2) |
| Pruebas | `resolve-line-tax.test.ts:163` (`incResponsible:false, isFranchise:true`) |
| Autorización | **PCONF** + **PCONT** |

#### D-8 — Tienda sin país

| Campo | Contenido |
|---|---|
| Decisión | Se permite editar si ya tenía los impuestos activos; solo se rechaza al activar |
| Archivos | `configuration-schema.ts:167,176` |
| Limitaciones | Tiendas activas sin país quedan sin la validación CO |
| Autorización | **PCONF** (técnica, del agente) |

#### D-9 — Con `taxEnabled` y sin default, las líneas se registran NO_GRAVADO

| Campo | Contenido |
|---|---|
| Problema | PRD-19: heredar IVA 19 % en silencio |
| Alternativas | Bloquear · NO_GRAVADO · IVA_19 |
| Decisión | NO_GRAVADO, con cabecera fiscal y `sale_tax_lines` a 0 |
| Consecuencias | Subdeclaración posible si el producto era gravado. **Matizada por D-13** (marcado `UNCLASSIFIED`) |
| Autorización | **PCONF**: D-13 la confirma en la práctica, pero D-9 como tal no consta confirmada |

#### D-10 — Referencia de autorización obligatoria en tarjeta y transferencia

| Campo | Contenido |
|---|---|
| Problema | PAY-5 |
| Decisión | `PAYMENT_REFERENCE_REQUIRED` |
| Archivos | `register-sale-payment.ts:24`, `payments.gql:7`, `ModalSales/index.jsx` |
| Consecuencias | Cambio de UX en caja. Bug RT-04-01 (la referencia se borraba), corregido por H1 |
| Autorización | **OWN** |

#### D-11 — Responsabilidad de INC (RT-03-01)

| Campo | Contenido |
|---|---|
| Problema | Un restaurante CIIU 56 no responsable de INC cobraba INC (881 por cada 11.900) porque la actividad ganaba sobre el NO_GRAVADO explícito |
| Alternativas (07) | Interino: NO_GRAVADO de la tienda gana · definitivo: flag `incResponsible` |
| Decisión | Flag `incResponsible` en el perfil versionado. El NO_GRAVADO explícito gana sobre CIIU 56. Sin declarar → derivado: `false` solo con `taxDefaultCode` NO_GRAVADO, y en otro caso se conserva el INC |
| Archivos | `resolve-line-tax.ts:68`, migración `20261201141000-store-legal-inc-responsible.ts`, `update-store-legal-profile.usecase.ts:26` |
| Pruebas | `rt03-tax-matrix:173,182`; `resolve-line-tax.test.ts:133-163` |
| Limitaciones | Sin UI. Régimen SIMPLE y franquicia con INC_8 explícito sin probar (07 #7) |
| ¿Modificable? | Sí (dato por tienda) |
| Autorización | **OWN**, con validación del contador recomendada (**PCONT**) |

#### D-12 — Permiso para descuentos y cortesías (RT-06-02)

| Campo | Contenido |
|---|---|
| Problema | Descuento del 100 % con solo `orders.create` |
| Alternativas (07) | Nueva acción `orders.discount`/`orders.courtesy` · umbral |
| Decisión | Reutilizar la acción `approve` en la vista `orders`. `maxDiscountPercent` con default 10, validado al cobrar y al guardar el pendiente. `discountAppliedBy` = quien guardó el pendiente o quien cobra. SUPERADMIN lo recibe por migración; el dueño lo concede a otros roles |
| Archivos | `permission-catalog.ts:46`, `visibility-scope.ts:38-65`, `sale-pricing-policy.ts:45-47`, `max-discount-percent.reader.ts`, `pending-sales.resolver.ts:42`, `register-sale.usecase.ts:344`, migraciones `166000`/`166100`; front: `discount-policy.utils.ts`, `saleRules.ts:55-61` |
| Pruebas | `rt06-client-tamper:225,239,257` |
| Consecuencias | Los roles existentes sin `approve` pierden la capacidad de dar cortesías o pasar del 10 %. Es el riesgo de "guards que bloquean ventas legítimas" |
| ¿Modificable? | Sí (setting por tienda) |
| Autorización | **OWN** |

#### D-13 — Productos sin clasificar (RT-03-04)

| Campo | Contenido |
|---|---|
| Alternativas | Bloquear la venta · marcar |
| Decisión | Vender NO_GRAVADO, marcado `taxSource=UNCLASSIFIED` en el snapshot. Columna "Sin clasificar" en el reporte, el exporte y el diagnóstico. Aviso no bloqueante en el POS |
| Archivos | §11.10 |
| Pruebas | `rt03-tax-matrix:329` |
| Limitaciones | Las ventas anteriores quedan con `taxSource` null (sin backfill) |
| Autorización | **OWN** |

#### D-14 — La bolsa regalada causa INC de 73 a cargo del comercio (RT-03-02)

| Campo | Contenido |
|---|---|
| Decisión | El motor calcula `taxBorneByMerchant`; asiento Dr 5195 / Cr 2495. La venta de total 0 se contabiliza; la devolución de bolsa revierte 73 por unidad |
| Archivos | `M:src/cart-totals.ts:73-74,176,195,203`; `posting-rules.ts:137-144,164` |
| Pruebas | `rt03-tax-matrix:273,284` |
| Limitaciones | Requiere publicar el motor (R1.02). Solo cubre el PER_UNIT: el IVA/INC porcentual de las cortesías sigue en R5.08 |
| Autorización | **OWN** + **PCONT** (tratamiento contable). Pendiente D-16 |

#### D-15 — Rótulo neutro del P&G

| Campo | Contenido |
|---|---|
| Decisión | "Resultado antes de costo de ventas" (neutro) hasta que exista el módulo de compras |
| Archivos | `report-data.helpers.ts:478`, `ProfitTab.tsx` |
| Autorización | **OWN** (rótulo interino). El rótulo definitivo es **PCONT** |

#### D-16 — ¿Revertir el INC asumido al devolver una bolsa regalada?

**PCONF/PCONT.** Hoy la devolución revierte 73 por unidad (orquestador): el comportamiento implementado ya toma partido sin confirmar.

#### D-17 — ¿`allowFeeOverride` del domicilio exige permiso?

**PCONF.** Sin implementación.

#### D-01 — Columnas `*Minor` en ventas y líneas, e importes String en GraphQL (TAREAS.md:80-81)

| Campo | Contenido |
|---|---|
| Problema | Float/DECIMAL en las agregaciones |
| Decisión | Parcial: scalar `Money` solo en `taxes` (R9.10). Las columnas `*Minor`, BLOQUEADAS |
| Consecuencias | Bloquea R3.08(c) (snapshot mensual) y RT-01-08 |
| Autorización | Requiere un lote propio y una migración de datos (**PCONF** sobre la prioridad) |

#### Decisiones técnicas de los agentes (TEC)

| Decisión | Problema | Alternativas | Elegida y justificación | Consecuencias y limitaciones | Archivos | Pruebas | Modificable | Estado |
|---|---|---|---|---|---|---|---|---|
| `SPLIT_PAYMENTS` apagado y congelado | El back de pagos mixtos está listo, pero sin UI, sin devolución de mixtos y con el `sourceId` del asiento sin estabilizar | Activar · apagar | Apagado (`Object.freeze({enabled:false})`); tests por inyección (N22) | `PAYMENT_SPLIT_NOT_ENABLED`; RT-02-02 cambia el hash si se activa después con asientos | `sale-payment-registration.ts:48`; `posting-rules.ts:89,175` | Caso 11 | Sí, pero antes requiere R6.01 completo | TEC |
| `taxSource` solo en `product_models_sold` | 07 proponía `sale_tax_lines` | Cabecera · línea agregada · línea vendida | Línea vendida, porque `sale_tax_lines` agrega por tarifa y mezcla orígenes (comentario de la migración `166000`) | Valores: PRODUCT/CATEGORY/ACTIVITY/STORE/UNCLASSIFIED. Nullable y sin backfill | `sequelize-product-sold.model.ts:54` | `rt03-tax-matrix:329` | Sí | TEC |
| `maxDiscountPercent` reutilizado | Hacía falta un umbral para D-12 | Setting nuevo · reutilizar | Reutilizar el setting existente: back `configuration-schema.ts:46`, ya en HEAD; admin con default 20 en HEAD | Default cambiado a 10 en el admin (`schema.ts:21`) y en el back (`:47`). Las tiendas con 20 guardado conservan 20 (I-06) | ídem | `saleRules.test.ts` | Sí | TEC, alineada con D-12 |
| `orders.approve` | Acción para D-12 | `orders.discount` nueva (07) · reutilizar `approve` | Reutilizar `approve`, que ya existía en `tables` (cancelar cuentas con consumos) | Un rol con `approve` en `orders` aprueba descuentos | `permission-catalog.ts:14,46`; migración `166100` | `rt06-client-tamper` | Sí | TEC |
| Lista blanca de inputs (RT-08-01) | Campos de catálogo reenviados en mutaciones estrictas | Lista negra · proyección explícita | Proyección explícita: `EXTRA_INPUT_FIELDS`… | Cada campo nuevo del input hay que añadirlo a mano | `extra-input.utils.ts` | Test + mutante | Sí | TEC. **Archivo sin rastrear** |
| Revalidar la membresía en WS con caché de 30 s (R1) | H2 revalidaba el JWT por evento y cortaba a los 15 min | JWT por evento · solo al suscribir · membresía con caché | Membresía con TTL de 30 s | Revocación efectiva en ≤ 30 s | `ws-schema.ts:89-96` | `rt06-permission-matrix` | Sí (TTL) | TEC |
| No abortar migraciones por datos | Una migración que lanza por datos sucios deja el tenant con el modelo adelantado (POS caído) | Fallar · omitir y avisar | `ensureUniqueIndex` avisa (`UNIQUE_INDEX_MISSING`), `repair:unique-indexes` aparte, `isExpectedDdlConflict` relanza lo inesperado, `TENANT_SCHEMA_OUTDATED` con reintento | Un tenant puede operar sin UNIQUE de `pCodeRef` (riesgo de duplicado sin lock) | `unique-index.ts:33,147`; `lock-retry.ts`; `tenant-runner.ts` | `rt05-migrations`, `tenant-runner.retry.test` | Sí | TEC. **Cambia la aceptación original de R9.04 ("fallar o bloquear")** |
| `sortMigrationPaths` | `readdir` no garantiza el orden | — | Orden por basename | Los tenants existentes no cambian | `umzug.config.ts:38` | `umzug-order.test.ts` | Sí | TEC |
| Renombrar `172000→165000` | La familia congelada debe existir antes que la FK y los índices | — | Renombre | Reejecución idempotente | `20261201165000-freeze-tax-family.ts:45-47` | — | — | TEC |
| Reporte fiscal en Bogotá | = D-1 | | | | | | | PCONF |
| D-9 / NO_GRAVADO por defecto | = D-9 | | | | | | | PCONF |

#### Decisiones pendientes que bloquean tareas

| Pendiente | Responsable | Tareas bloqueadas |
|---|---|---|
| SPEC §42, 17 puntos | Contador o abogado | R4.03, R4.05, R4.11, R4.12, R5.03, R5.08, R6.02, R6.05, R6.07, R7.06, R7.07, R7.11, R8.09, R8.10, R8.11, R10.02 |
| Publicación npm | Propietario | R1.01–R1.03, R9.07; efecto de H11/RT-01-02 y D-14 en los consumidores |
| `.env` en el historial | Propietario | R9.02; push del back |
| Pre-push de eslint en pkg-components (7.308 errores) | Propietario | Push de comp |
| Roles | Propietario | R9.01 / SEC-01 |
| Proveedor DIAN | Propietario | Toda la fase 8 |
| Módulo de proveedores | Propietario (auditoría final) | R7.03, R7.04, R7.05, R7.08, R7.09 |

#### Inconsistencias consolidadas

| Id | Inconsistencia |
|---|---|
| I-01 | `e92faea` ya contiene los lotes 1–5. HEAD es `42b5469`. RT-08-01 y D-12 del hook están sin rastrear. `.env` está en stage |
| I-02 | TAX-3.7 marcado hecho, pero depende de un alias, no de la publicación |
| I-03 | PPR y "Siguiente lote" del CL obsoletos |
| I-04 | Falso positivo del orden de migraciones (lote 4), corregido después |
| I-05 | RTR y RTC no reflejan D-11..D-14: siguen en DECISIÓN, con `it.failing` "vigentes" y 21 corregidos en vez de 25 |
| I-06 | `maxDiscountPercent` era 20 en el admin y 10 en el back. Se alineó en el árbol de trabajo; los datos guardados no cambian |
| I-07 | R4.07 figura PARCIAL, pero el test RTL existe |
| I-08 | R4.09: el CL dice repo back y la implementación está en el admin |
| I-09 | R2.07: la tabla `product_tax_events` del CL es en realidad `product_tax_changes` |
| I-10 | R2.03: el CL cita `mutations/schema.gql`; el campo está en `status_order.gql` |
| I-11 | R3.03 y R3.08 figuran HECHO con subpartes bloqueadas: son PARCIAL en rigor |
| I-12 | R9.04: la aceptación pedía "fallar o bloquear"; la implementación final avisa y no aborta |
| I-13 | N1 parece resuelto en código sin registro. N35 se cerró vía H11 sin registro. N2 sigue abierto en `unlinked-sales.ts:7` |
| I-14 | RTC §D atribuye D-11 y D-14 al contador; las decidió el propietario |
| I-15 | No hay re-auditoría escrita de D-11..D-14 |
| I-16 | R2.10: "alta atómica" implementada como compensación (N4), no como una sola transacción |
