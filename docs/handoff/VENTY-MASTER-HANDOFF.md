# Venty POS — Master Engineering Handoff (para Codex)

Fecha: 2026-12-01 · Rama: feat/tax-engine (cambios sin commitear) · Generado desde `docs/handoff/parts/` con `assemble.sh`.

> Fuente de contexto del orquestador: `parts/00-orchestrator-context.md` (cronología, decisiones, errores y última verificación). Leerlo primero.

## Índice
- **Parte I — Estado general del proyecto**
  - 3. Resumen ejecutivo
  - 4. Snapshot del workspace
  - 5. Mapa de documentación
  - 5.1 Documentación faltante
- **Parte II — Arquitectura completa**
  - 6. Arquitectura hexagonal real
  - 7. Arquitectura entre repositorios
  - 8. Multi-tenant
  - 9. Convenciones
- **Parte III — Mapa de módulos**
  - 10. Inventario completo de dominios
- **Parte X — Base de datos y migraciones**
  - 32. Modelo de datos
  - 33. Migraciones
- **Parte IV — Historial completo del trabajo**
  - 11. Reconstrucción cronológica
  - 12. Matriz de cumplimiento
  - 13. Registro de decisiones
- **Parte V — Motor monetario**
  - 14. `exact-cart-totals` (`/Volumes/Externo/projects/exact-cart-totals`)
  - 15. Flujo matemático de una venta
- **Parte VI — Motor tributario y cumplimiento legal colombiano**
  - 16. Investigación normativa
  - 17. Catálogo de impuestos (`B taxes/domain/tax-catalog.ts`)
  - 18. Perfil tributario del comercio
  - 19. Resolución por producto
  - 20. Actividades mixtas
  - 21. Versionado y conservación histórica
- **Parte VII — Flujo completo de ventas**
  - 22. Venta de punta a punta
  - 23. Idempotencia y concurrencia
- **Parte VIII — Contabilidad y finanzas**
  - 24. Mesas y pendientes
  - 25. Arquitectura contable
  - 26. Asientos actuales
  - 27. Mapeos y reclasificaciones
  - 28. Caja
  - 29. P&G
- **Parte IX — Inventario y devoluciones**
  - 30. Inventario
  - 31. Cancelaciones y devoluciones
- **Parte XI — API y frontend**
  - 34. Catálogo GraphQL
  - 35. Rutas del admin
  - 36. Apollo (`front-admin-storev2/apollo/apolloClient.ts`, `apollo/cache.ts`)
- **Parte XII — Pruebas y auditorías**
  - 37. Inventario de pruebas
  - 38. Resultados
  - 39. Reproducción de bugs corregidos
  - 40. Guía de ejecución
- **Parte XIII — Transferencia para el módulo de proveedores y compras**
  - 41. Contexto
  - 42. Estado real de cada capacidad faltante
  - 43. Arquitectura propuesta [PROPUESTA]
  - 44. Integración con inventario
  - 45. Valoración y costo de mercancía vendida
  - 46. Motor tributario de adquisiciones
  - 47. Integración contable futura
  - 48. CxP y pagos
  - 49. Impacto en reportes y P&G
  - 50. Escenarios de aceptación
- **Parte XIV — Roadmap de continuidad**
  - 51. Roadmap
  - 52. Lo que Codex no debe romper
  - 53. Preguntas pendientes para el propietario y el contador
  - 54. Criterios de distribución comercial
- **Parte XV — Guía de incorporación de Codex**
  - 55. Guía de incorporación (18 pasos)
  - 56. Resumen del conocimiento crítico

# Contexto del orquestador (insumo para el handoff; no es parte final)

Fecha del handoff: 2026-12-01. Rama de trabajo: `feat/tax-engine` en front-back-server, pkg-hook (npm-pkg-hook), front-admin-storev2, pkg-components; `exact-cart-totals` 16.0.0 local sin publicar (la última publicada en npm es 15.0.0). Todo el trabajo de la auditoría está SIN COMMITEAR salvo lo que ya estuviera en `e92faea`/commits anteriores de la rama. Un proceso externo (otra sesión del usuario) hizo `git add` amplio en el back, incluido `.env` → revisar el índice antes de cualquier commit. Otra sesión edita `src/modules/pos_print_manager` y `src/modules/pos_print_core/infrastructure/adapters` (no tocar; sus tests/tsc pueden fallar).

Workspace: `/Volumes/Externo/projects/{front-back-server, front-admin-storev2, pkg-hook, pkg-components, exact-cart-totals, ms-whatsapp-notifications}`; specs del usuario en `/Volumes/Externo/projects/{SPEC-IMPUESTOS.md, TAREAS.md}`. El admin consume pkg-hook y pkg-components por `npm link`; el admin resuelve `exact-cart-totals` por alias a la copia 16.x de pkg-hook (`next.config.mjs:139`, `jest.config.ts:17`, `tsconfig.json:28`). Hay que correr `npm run build` en pkg-hook y en el motor para propagar cambios. Base SQLite de desarrollo: `~/app_data/database.sqlite` (tenants `tenant_f672483e-...`, `tenant_64dadcc9-...`), solo lectura para pruebas.

## Cronología
1. Pre-auditoría (antes del 2026-12-01): UI de pedidos con pkg-components, selector de periodo, panel de mesa con contexto de producto, módulo de impuestos TAX-* (SPEC-IMPUESTOS.md/TAREAS.md): motor exact-cart-totals 16 con `tax` por línea (incluido/excluido, PERCENT/PER_UNIT), catálogo en código (IVA_19, IVA_5, IVA_EXENTO, IVA_EXCLUIDO, INC_8, NO_GRAVADO, INC_BOLSA 73 COP), `resolveLineTax`, `loadTaxProfile`, `activityFromCiiu` (división 56 → RESTAURANT_INC), snapshot fiscal (product_models_sold tax*, orders_statuses taxEngineVersion/taxIncludedTotal/taxAddedTotal/taxDelivery*, tabla sale_tax_lines), contabilidad 2408 IVA / 2495 INC / 2380 propina, propina Ley 1935 (`tip`), zona horaria del comercio, pending sales con lock/CAS. Prueba en navegador → 9 errores corregidos (actividad CIIU, resolver StoreTaxProfile sin registrar, select auto-guardado, transacciones SQLite runManaged, input controlled, `$tip` faltante).
2. Auditoría integral (prompt de 34 secciones): 6 agentes de investigación → `docs/audits/research/01..06`, `AUDIT-BRIEF.md`, SPEC `docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md` (43 secciones), checklist `docs/checklists/POS-TAX-FINANCIAL-READINESS.md` (fases 0–10, tareas R*), `docs/audits/POS-PRODUCTION-READINESS.md` (veredicto: ninguna modalidad apta para documento fiscal DIAN; restaurante INC/no responsable, franquicia, bar, servicios APTA CON RESTRICCIONES; supermercado, mixto, panadería, hotel NO APTA). 135 hallazgos (P0 4, P1 29).
3. Lote 1 (R2.01–R2.11, R3.01, R3.02, R4.01): re-auditado 3 vueltas. Decisiones D-1 (fiscal/diario en hora Colombia), D-2 (zona del comercio manda sobre navegador), D-3 (propina no se reembolsa), D-4 (solo dueño/settings.update cambia fiscalidad).
4. Lote 2 (R1.04, R3.03–R3.08, N6, N8): P&G financial.profit, reportes netos de devoluciones por confirmedAt, byPaymentMethod desde sale_payments, taxesDetail, byDay SQL, auxiliar fiscal con BOLSA separada y conciliación 2408/2495, retiro de src/api legacy (195 archivos, salvo utils/db/models vivos), workflows deps-integrity. Re-auditoría: BLOCKER permiso por reportId (reportGrants/canAccessReport), devoluciones fiscales de ventas anuladas, tenant-cli.ts.
5. Lote 3 (fases 4–5): updateStoreLegalProfile (OWNER), store_tax_profile_versions (vigencia, superseded, cancelar programados), isFranchise, país CO, reset fiscal con modal, jerarquía producto→categoría→actividad→tienda, eaId/byActivity, itemType, motor tax por extra, NO_GRAVADO por defecto. Re-auditoría: BLOCKER POS↔back (POS usa taxPreview del back; `pricing.mismatch` con refresco), N15–N17.
6. Lote 4 (fases 6–7): pagos mixtos (recordSplitPayments; deshabilitado SPLIT_PAYMENTS), referencia obligatoria CARD/BANK_TRANSFER, índice UNIQUE cobros (migración 150000), SUPPLIER_PAYMENT clasificado (OPERATING_EXPENSES 5195 / SUPPLIER_ADVANCES 1330), mapeos contables editables (PROTECTED_CONCEPTS, cuenta exclusiva, conceptAccountsSql), reclasificación 2815, stock RESTOCK inicial + opening-balance + stockReconciliation. Re-auditoría: BLOCKERs de mapeos (IVA desviable a ingreso; reportes rotos tras remapeo). N20 test intermitente (outbox flush tras teardown) → settleInventoryFlushes. N22–N25.
7. Lote 5 (fases 9–10): pCodeRef UNIQUE (170000), FK sale_tax_lines RESTRICT (171000, solo PG), familia/dianCode congelados (165000, renombrada desde 172000), scalar Money, tax:diagnostics, taxProfileImpact, POS en centavos, refetchOnFocus, regla ESLint parseFloat/toFixed, CI Postgres (no ejecutado), propiedades del motor (encontró bug de reparto de descuento con bolsa en extras, corregido). Re-auditoría: BLOCKER migraciones que abortaban la cadena (ensureUniqueIndex sin abortar + repair:unique-indexes; luego regresión lock_timeout → withLockRetry y orden), N29–N34 (catch filtrados, TENANT_SCHEMA_OUTDATED + reintento, alerta de índices, lockStoreMappings FOR UPDATE).
8. Red team financiero (prompt de 52 secciones): 6 agentes + auditor 07 → `docs/audits/red-team/01..07`, `FINANCIAL-RED-TEAM-REPORT.md`, `FINANCIAL-RED-TEAM-READINESS.md`, scripts `test:financial*`. 45 hallazgos (P0 1, P1 6, P2 6, P3 32), 21 corregidos. P0 RT-08-01 (reportado por el usuario, no detectado): POS enviaba dataExtra con reservedStock/availableStock → BAD_USER_INPUT en ExtProductFoodInput; corregido con lista blanca `pkg-hook/src/hooks/useSales/helpers/extra-input.utils.ts` (toExtraInput/toOptionalInput/toSaleLineInput). Otros: RT-04-01 referencia de pago, RT-06-01 WS sin auth (+ regresión token 15 min corregida con revalidación de membresía y caché 30 s), RT-05-01/02/03 stock, RT-06-04 SaleValidationError, inválido→error, P&G incompleto, N28/N31/N36.
9. Decisiones del propietario (2026-12-01): D-11 incResponsible (NO_GRAVADO explícito gana sobre CIIU 56), D-12 permiso `orders.approve` + `maxDiscountPercent` (default 10) validado al cobrar y al guardar pendiente + discountAppliedBy, D-13 taxSource UNCLASSIFIED + fila "Sin clasificar" + aviso POS, D-14 bolsa regalada causa INC 73 a cargo del comercio (Dr 5195 / Cr 2495, taxBorneByMerchant), D-15 rótulo neutro P&G, D-10 referencia obligatoria confirmada, D-4 confirmada. Orden de migraciones por timestamp (sortMigrationPaths).

## Decisiones pendientes
D-5 cuenta propia de bolsas 249510 (fecha de corte/versión motor); D-6 domicilio como ingreso operacional (contador); D-7 franquicia + no responsable IVA → NO_GRAVADO (tomada por agente, confirmar); D-8 tienda sin país; D-9 NO_GRAVADO por defecto (matizada por D-13); D-16 ¿revertir INC asumido al devolver bolsa regalada?; D-17 ¿allowFeeOverride de domicilio exige permiso?; UI de incResponsible (no hay formulario de perfil legal); RT-03-03/H15 bolsa como extra (bloqueado R5.05: product_extra sin taxCode); R5.06 cantidades decimales (bloqueado, 30 módulos); R5.05 back de extras con impuesto propio; R6.03 resto (TIP_PAYOUT sin productor ni CHECK); R6.04 devolución de domicilio; DISCOUNT_CAPPED; N26 order-total.ts sin uso; carrera restock de extras (product-extra.resolver.ts:204); D-01 columnas *Minor; R9.01 roles de caja; R9.07 resolver al motor (requiere publicar); fase 8 DIAN (proveedor tecnológico R8.01); diferido al módulo de proveedores: R7.03 compras, R7.04 costo promedio, R7.05 recetas, R7.08 cierre/apertura contable, R7.09 terceros/devoluciones a proveedor.
Autorizaciones: publicar exact-cart-totals@16.0.0 + regenerar locks + quitar alias del admin; push del back bloqueado por `.env` versionado (secretos en historial, rotar); push de pkg-components bloqueado por pre-push eslint (7.308 errores preexistentes); `vercel.json` apunta a build/app.js inexistente (N10); correo legacy importa JS no compilado (N11).

## Errores cometidos y lecciones
- Resolver de campo no registrado en `shared/infrastructure/graphql/resolvers.ts` → null en vivo (hay test en `__tests__/schema.test.ts`).
- Campos nuevos en queries de catálogo reenviados en mutaciones con input estricto (RT-08-01): usar proyección explícita (lista blanca) y tests con filas reales.
- Guards nuevos que bloquean ventas legítimas (referencia de pago borrada por clearCashReceived; TENANT_SCHEMA_OUTDATED; SALE_DISCOUNT_FORBIDDEN) → probar todas las rutas de cobro reales.
- Migraciones que lanzan por datos sucios abortan umzug del tenant y dejan modelos adelantados (POS caído) → nunca abortar por datos; repair aparte; columnas críticas antes; orden por timestamp.
- `lock_timeout` en migraciones introdujo la misma regresión → capturar solo errores esperados.
- Revalidar JWT por evento en WS cortaba suscripciones a los 15 min.
- Restaurar archivos completos desde backup durante mutantes pisó cambios concurrentes → revertir con Edit puntual.
- Agentes en paralelo editando el mismo archivo → hunks puntuales y releer.
- Tests en verde por accidente con payloads armados a mano.

## Última verificación (2026-12-01, tras D-11..D-14)
back `npx jest --runInBand --forceExit src --testPathIgnorePatterns pos_print_manager`: 202 suites / 1.684 tests OK, `tsc` 0 (sin pos_print_*). pkg-hook 344 tests + build. admin 547 tests. motor `npm test` 31 pass (+2 todo), `test:properties` y `test:properties:redteam` OK. Red team: ≈365.330 casos generativos, 98 mutantes (90 detectados), 10.000 ventas de stress, 1.800 corridas de intermitencia, 16 puntos de fault injection. PostgreSQL nunca ejecutado (no hay PG/Docker local).

---

## Parte I — Estado general del proyecto

> Corte: 2026-12-01. Todas las referencias `archivo:línea` se contrastaron con el árbol local de esa fecha (rama `feat/tax-engine`, con la mayor parte del trabajo sin commitear). Las rutas relativas se dan respecto de `/Volumes/Externo/projects/`, salvo que se indique otra raíz. No se leyó ningún `.env`, y de las variables de entorno solo se citan nombres.

**Etiquetas de estado** (se usan en todo el documento):

- `[IMPLEMENTADO]`: el código existe. No implica que funcione en producción.
- `[VERIFICADO]`: lo respalda una prueba automatizada o una ejecución registrada en `docs/`. Solo se probó en SQLite salvo que se diga otra cosa.
- `[PARCIAL]`: existe, pero incompleto o con restricciones conocidas.
- `[PENDIENTE]`: no existe.
- `[BLOQUEADO]`: depende de otra tarea técnica.
- `[PEND. AUTORIZACIÓN]`: requiere una decisión o un permiso del propietario (publicar, hacer push, rotar secretos).
- `[PEND. CONTADOR]`: requiere validación contable o legal.
- `[PEND. INTEGRACIÓN EXTERNA]`: depende de la DIAN, de un proveedor tecnológico o de un servicio externo.

### 3. Resumen ejecutivo

#### 3.1 Qué es Venty

Venty POS es un punto de venta multi-tenant para comercios colombianos. En el código y en algunos documentos aparecen los nombres heredados "Foodi POS" (`SPEC-IMPUESTOS.md`, `TAREAS.md`) e "IL SALONE" (`ms-whatsapp-notifications`). Apunta sobre todo a:

- **Restaurantes y comidas** (CIIU 56): mesas, sesiones de mesa, unión de mesas, pedidos pendientes y lista de espera, domicilios, propina e INC 8 %.
- **Bares, servicios (peluquerías) y tiendas de barrio no responsables de IVA**: los habilita la configuración fiscal manual.
- **Supermercado, comercio mixto, panadería y hotel**: se consideraron, pero el veredicto técnico es **NO APTA** (`front-back-server/docs/audits/POS-PRODUCTION-READINESS.md` §2).

Se distribuye de dos formas:

- **Web**: Next.js 15 (App Router) en `front-admin-storev2`.
- **Escritorio**: Electron 31, que empaqueta la misma app Next y arranca el back como ejecutable (`front-admin-storev2/electron/src/services/startBackend.ts:30-47`).

El back es Node/TypeScript, con Apollo Server (GraphQL HTTP y WebSocket) y Sequelize sobre PostgreSQL o SQLite. Usa un schema por tenant (`tenant_<idStore>`).

#### 3.2 Capacidades actuales (alcance verificado)

| Capacidad | Estado | Evidencia |
|---|---|---|
| Cobro POS con precio desde el catálogo en el servidor, idempotencia por `pCodeRef` y una transacción por venta | `[IMPLEMENTADO][VERIFICADO]` | `front-back-server/src/modules/status_order/application/register-sale/register-sale.usecase.ts:81-89`; `register-sale.usecase.test.ts` |
| Motor monetario exacto (centavos `bigint`, half-up) compartido entre front y back | `[IMPLEMENTADO][VERIFICADO]` | `exact-cart-totals/src/*`; ≈365.330 casos generativos (contexto del orquestador) |
| Impuestos por línea: IVA 19/5, exento, excluido, INC 8, NO_GRAVADO, INC bolsa 73 COP; incluidos o excluidos; PERCENT o PER_UNIT | `[IMPLEMENTADO][VERIFICADO]` | `front-back-server/src/modules/taxes/domain/tax-catalog.ts`, `resolve-line-tax.ts`; `exact-cart-totals/CHANGELOG.md` §16.0.0 |
| Snapshot fiscal inmutable por venta (`product_models_sold.tax*`, `sale_tax_lines`, `orders_statuses.taxEngineVersion…`) | `[IMPLEMENTADO][VERIFICADO]` | migraciones `status_order/.../ddl/20261130140000-sale-tax-snapshot.ts`, `20261130160000-sale-delivery-tax.ts`, `20261201165000-freeze-tax-family.ts` |
| Contabilidad de partida doble para ingresos, caja, IVA 2408, INC 2495 y propina 2380 | `[IMPLEMENTADO][VERIFICADO]` (ingresos y caja) / `[PENDIENTE]` (costo, compras y cierre) | `accounting/domain/posting-rules.ts:83`, `accounting/application/ledger.ts:130` |
| Caja: sesiones, apertura, cierre, movimientos, redondeo de efectivo y referencia obligatoria para CARD y BANK_TRANSFER | `[IMPLEMENTADO][VERIFICADO]` | `payments/application/use-cases/register-sale-payment.ts:13` |
| Pagos mixtos (`recordSplitPayments`) | `[IMPLEMENTADO]`, deshabilitado con la bandera SPLIT_PAYMENTS | `register-sale-payment.ts:39` |
| Devoluciones parciales con reversión de base e impuesto | `[IMPLEMENTADO][VERIFICADO]`, sin nota de ajuste DIAN | `accounting/application/record-operations.ts:33` |
| Inventario con reservas, outbox transaccional y kardex de apertura | `[IMPLEMENTADO][VERIFICADO]` (SQLite) | `stock/infrastructure/outbox/inventory-outbox.relay.ts:40-46` |
| Reportes: `taxReport`, P&G `financial.profit`, `byPaymentMethod`, `byDay` | `[IMPLEMENTADO][PARCIAL]`: el reporte es auxiliar y no sirve para declarar | `taxes/infrastructure/tax-report.query.ts` |
| RBAC por comercio: membresía, permisos por vista y acción, deny-by-default | `[IMPLEMENTADO][VERIFICADO]` | `shared/infrastructure/authorization/*`; `__tests__/rt06-permission-matrix.test.ts` |
| Suscripciones WS autenticadas por tenant | `[IMPLEMENTADO][VERIFICADO]` (RT-06-01) | `front-back-server/src/ws-schema.ts:86-96` |
| Servidor local de impresión ESC/POS (`pos_print_manager`, `pos_print_core`) | `[IMPLEMENTADO]`, en edición por otra sesión | `docs/print-manager/README.md`; commit `42b5469` |
| Notificaciones WhatsApp (servicio aparte, WhatsApp Web) | `[IMPLEMENTADO][PARCIAL]` | `ms-whatsapp-notifications` (rama `feat/multi-session`) |
| Documento fiscal electrónico DIAN (POS electrónico o factura) | `[PENDIENTE][PEND. INTEGRACIÓN EXTERNA]` | `POS-PRODUCTION-READINESS.md` §0.1, fase 8 (R8.01) |

#### 3.3 Módulos por estado

- **Completos dentro del alcance SQLite**:
  - `status_order` (registro de venta);
  - `taxes` (motor, catálogo, perfil versionado y vista previa);
  - `accounting` (ingresos y caja);
  - `cash_management`, `payments`, `sales_refunds`, `sales_cancellations`, `tables` (sesiones y unión de mesas), `pending_sales` (lock/CAS), `stock` (reservas y outbox), `roles` y `employees` (RBAC), `auth`;
  - `pos_print_core` y `pos_print_manager`.
- **Parciales**:
  - `reports`: el reporte fiscal es auxiliar;
  - `delivery`: no hay devolución de domicilio (R6.04);
  - `product_extra`: los extras no tienen `taxCode` propio en el back (R5.05);
  - `merchant_legal`: falta el formulario de perfil legal y la UI de `incResponsible`;
  - `sales_reconciliation`;
  - `whatsapp_sessions`;
  - correo: `shared/infrastructure/mail/legacy-email.sender.ts` importa JS de `src/api/lib` que `tsc` no compila (N11).
- **Inexistentes**:
  - documento electrónico DIAN (factura o POS electrónico, CUDE, numeración);
  - compras y proveedores (R7.03), costo promedio (R7.04), recetas (R7.05), cierre contable (R7.08), terceros (R7.09);
  - IVA descontable;
  - cantidades decimales o venta a granel (R5.06, bloqueado: afecta 30 módulos);
  - productor de ultraprocesados (IBUA/ICUI).

#### 3.4 Bloqueos

1. **Build reproducible** `[PEND. AUTORIZACIÓN]`. `exact-cart-totals@16.0.0` solo existe en local; en npm la última es 15.0.0 (`npm view` del 2026-12-01). Los lockfiles no reflejan la 16 (ver §4.3). `npm ci` falla en el back, en pkg-hook y en el admin.
2. **Push del back** `[PEND. AUTORIZACIÓN]`. `.env` está versionado (aparece en el historial: `git log -- .env` → `075aee0`, `869b663`, `3e08b21`) y hoy además está **staged** (`M  .env`). Hay que rotar los secretos y sacarlo del índice antes de cualquier commit.
3. **Push de pkg-components** `[BLOQUEADO]`. El hook `pre-push` ejecuta `npm run check:eslint`, que reporta 7.308 errores preexistentes.
4. **PostgreSQL** `[BLOQUEADO]`. Nunca se ejecutó. `.github/workflows/integration-postgres.yml` existe, pero no corrió. Todo lo `[VERIFICADO]` está verificado solo en SQLite.
5. **DIAN** `[PEND. INTEGRACIÓN EXTERNA]`. Sin documento equivalente electrónico, ninguna modalidad es apta para emitir el documento fiscal.
6. **Decisiones contables abiertas** `[PEND. CONTADOR]`: D-5, D-6, D-7, D-16 y D-17 (ver la parte de decisiones del handoff).

#### 3.5 Riesgos para la distribución comercial

| Riesgo | Severidad | Detalle |
|---|---|---|
| No hay documento fiscal | P0 | Uso solo como POS operativo con facturador externo, y únicamente si el contador lo valida (`POS-PRODUCTION-READINESS.md` §0.3) |
| Build no reproducible | P0 | Motor sin publicar, locks desalineados y alias del admin hacia una copia enlazada (§7.4) |
| Secretos en el historial git del back | P0 operativo | Hay que rotarlos y limpiar el historial antes de publicar el repo |
| PostgreSQL sin verificar | P1 | Locks `FOR UPDATE`, índices parciales, FK RESTRICT (171000), `lock_timeout` y `TENANT_SCHEMA_OUTDATED` con varias réplicas |
| Arranque desde build compilado | P1 (Hallazgo H-01) | Las migraciones se buscan como `*.ts` y el build solo contiene `.js` |
| Empaquetado Electron incompleto | P1 (Hallazgo H-04) | `extraResources` solo lleva el `.exe` de Windows |
| Clasificación fiscal por defecto | P1 por modalidad | Supermercado, mixto, panadería y hotel: NO APTA |
| Contexto heredado del orquestador | Info | El último commit del back es `42b5469` (impresión), posterior a `e92faea` |

#### 3.6 Uso posible dentro del alcance verificado

Con los bloqueos 1 y 2 resueltos y el contador validando el facturador externo, el sistema puede usarse como **POS operativo** (cobro, caja, mesas, inventario, auxiliar contable y fiscal) con estas condiciones:

- **Modalidades APTA CON RESTRICCIONES**: restaurante INC (incluido SIMPLE), restaurante no responsable de INC, franquicia (configuración manual de IVA), bar o discoteca, servicios y tienda de barrio no responsable de IVA.
- **Base de datos**: SQLite local (escritorio). El red team concluye "apto con restricciones para operar en SQLite local" (`docs/audits/FINANCIAL-RED-TEAM-REPORT.md` §1).
- **Distribución multi-sucursal sobre PostgreSQL**: no está verificada.

### 4. Snapshot del workspace

Datos tomados el 2026-12-01 con `git status --short`, `git log -1` y `npm view`. Los conteos: *staged* = columna de índice distinta de espacio; *modificados* = columna de árbol `M`; *eliminados* = cualquier `D`; *nuevos* = `??`.

#### 4.1 Repositorios

| Repo (ruta absoluta · relativa) | `package.json` name@version | Responsabilidad | Rama | Último commit | Staged / modif. / nuevos / elim. | `.env` |
|---|---|---|---|---|---|---|
| `/Volumes/Externo/projects/front-back-server` · `front-back-server` | `front-back-server@1.0.5` (`main: build/server.js`) | Back GraphQL multi-tenant, dominios, migraciones, impresión local | `feat/tax-engine` | `42b5469` 2026-12-01 `feat(print): servidor de impresión ESC/POS local compatible con esc-pos-printer` (padre `e92faea` `feat: motor de impuestos, auditorías POS…`) | 114 / 81 / 16 / 3 | **staged (`M  .env`)**: no commitear |
| `/Volumes/Externo/projects/front-admin-storev2` · `front-admin-storev2` | `nextjs_approuter_electron@1.0.18` (`main: build/main.js`) | Admin y POS: Next 15.2.4 y React 19, Electron 31.3.1 | `feat/tax-engine` | `cc7f850` 2026-12-01 `feat(tax): implement tax preview functionality and UI integration` | 0 / 13 / 2 / 0 | no aparece en el status |
| `/Volumes/Externo/projects/pkg-hook` · `pkg-hook` | `npm-pkg-hook@1.14.7` (`dist/index.cjs`, `.mjs`, `.d.ts`) | Hooks React y Apollo (207 entradas en `src/hooks`), helpers de venta | `feat/tax-engine` | `fd01fbd` 2026-12-01 `feat(taxes): implement tax calculation and management hooks` | 0 / 12 / 4 / 0 | — |
| `/Volumes/Externo/projects/pkg-components` · `pkg-components` | `pkg-components@2.4.41` (`main: index.tsx`, sin build de librería) | Design system: átomos, moléculas, organismos y tokens | `feat/tax-engine` | `ecbfd47` 2026-12-01 `feat: add finance context and UI components for sales overview` | 0 / 2 / 0 / 0 | — |
| `/Volumes/Externo/projects/exact-cart-totals` · `exact-cart-totals` | `exact-cart-totals@16.0.0` (`dist/index.cjs`, `.js`, `.d.ts`) | Motor monetario y fiscal puro | `feat/tax-engine` | `57011ed` 2026-11-30 `feat: enhance inventory management and table session handling` | 9 / 6 / 2 / 0 | — |
| `/Volumes/Externo/projects/ms-whatsapp-notifications` · `ms-whatsapp-notifications` | `il-salone-whatsapp-sender@1.0.0` (`dist/index.js`) | Microservicio local de WhatsApp (whatsapp-web.js y Express 5) | `feat/multi-session` | `f13380d` 2026-11-29 `fix: recuperar sesión de WhatsApp cuando el navegador queda obsoleto` | 0 / 2 / 0 / 0 | — |

**Motor 16 sin commitear.** El commit del motor (`57011ed`) es anterior a la 16. `src/tax.ts`, `CHANGELOG.md` y `test/tax.test.mjs` están `A`/`AM` (staged), y `test/properties.test.mjs` y `test/red-team-properties.test.mjs` están sin seguimiento (`??`).

**Otros elementos del workspace (no son repos de código):**

- `SPEC-IMPUESTOS.md`, `TAREAS.md` y `PENDIENTES-EMPLEADOS-SEGURIDAD.md` en la raíz.
- `skills/` con copias de `audit-remediation` y `revision-poderosa`.

#### 4.2 Servicios de impresión, Electron y otros paquetes

**Impresión.** No hay un repo separado: vive dentro del back.

- `front-back-server/src/modules/pos_print_manager`: servidor HTTP local ESC/POS compatible con el contrato de "ESC-POS Printer Manager". Usa drivers CUPS, Windows, TCP 9100 y virtual, y guarda su configuración en `~/app_data/print-manager/config.json` (`docs/print-manager/README.md` §1).
- `front-back-server/src/modules/pos_print_core`: ticket de venta.
- Variables: `PRINT_MANAGER_CONFIG_DIR` y `PRINT_MANAGER_VIRTUAL_FAULT`.
- Otra sesión del usuario está editando `pos_print_manager` y `pos_print_core/infrastructure/adapters` (`pos_print_core/*` aparece `MM` en el status). No hay que tocarlos, y sus tests o `tsc` pueden fallar.

**Electron.** Vive dentro del admin: `front-admin-storev2/electron/src/`.

| Archivo | Función |
|---|---|
| `main.ts` | Proceso principal |
| `preload.ts` | Script de precarga |
| `services/startNextServer.ts` | Arranca el servidor Next |
| `services/startBackend.ts` | Arranca el back |
| `services/autoUpdater.ts` | Actualización automática |
| `auth.js`, `startOAuthCallbackServer.ts` | Autenticación OAuth |
| `secrets.ts` | Secretos |
| `build-backend.js` | Script de empaquetado del back |

Cómo arranca el back en Electron:

- `startBackend.ts:30-47` lanza, con `spawn`, el ejecutable `process.resourcesPath/<front-back-server-{plataforma}>`. Ese binario lo genera `pkg` en el back (`front-back-server/package.json` `build:pkg = pkg . --out-path dist`, `"pkg".scripts = build/**/*.js`).
- `build-backend.js:4-8` copia `../../../front-back-server/dist` a `front-admin-storev2/front-back-server`. Hoy `front-back-server/dist` no existe.
- `package.json` `build.extraResources` del admin solo declara `front-back-server/front-back-server.exe` (Windows). Ver H-04.

CI del admin: `.github/workflows/electron-build-macos.yml` y `electron-release-windows.yml`.

**WhatsApp.** El back llama a `ms-whatsapp-notifications` por HTTP con las variables `WHATSAPP_SERVICE_URL`, `WHATSAPP_SERVICE_TOKEN`, `WHATSAPP_SERVICE_TIMEOUT_MS` y `RECEIPT_WHATSAPP_PER_HOUR`. El servicio usa Puppeteer y Chrome (`ms-whatsapp-notifications/README.md`).

No se encontraron otros paquetes compartidos en `/Volumes/Externo/projects`, aparte de los seis repos.

#### 4.3 Dependencias locales y versiones de los paquetes compartidos

| Consumidor | Paquete | Declarada (`package.json`) | Instalada (`node_modules`) | Lockfile | Publicada (`npm view`) |
|---|---|---|---|---|---|
| back | `exact-cart-totals` | `16.0.0` | **symlink** → `../../exact-cart-totals` (16.0.0 local) | **no aparece** en `package-lock.json` (0 coincidencias) | 15.0.0 |
| pkg-hook | `exact-cart-totals` | `16.0.0` | **symlink** → `../../exact-cart-totals` | `15.0.0` (`package-lock.json:7377-7378`, resuelto del registry) | 15.0.0 |
| admin | `exact-cart-totals` | `16.0.0` | `15.0.0`, copia real | `15.0.0` (`package-lock.json:17457-17458`) | 15.0.0 |
| admin | `exact-cart-totals` (en runtime) | — | **alias** a `node_modules/npm-pkg-hook/node_modules/exact-cart-totals` → por los symlinks llega al repo local 16.0.0 | — | — |
| admin | `npm-pkg-hook` | `^1.14.7` | **symlink** → `../../pkg-hook` (1.14.7 local) | — | 1.14.7 |
| admin | `pkg-components` | `^2.4.16` | **symlink** → `../../pkg-components` (2.4.41 local) | — | 2.4.16 |

Ningún `package.json` usa `file:`, `link:` ni `npm:`. Toda la vinculación es por `npm link`. El admin tiene los atajos `link:pkgch` y `link:pkgche`, que además borran `.next`. Un `npm install` en el admin **reemplaza los symlinks** por las versiones del registry: hay que volver a ejecutar `npm run link:pkgch`.

#### 4.4 Lockfiles, builds y último estado de pruebas

| Repo | Lockfile | Build (artefacto · fecha) | Última verificación registrada (2026-12-01, tras D-11..D-14) |
|---|---|---|---|
| back | `package-lock.json` | `build/` del **2026-11-29 09:48**: obsoleto, anterior al motor de impuestos | `npx jest --runInBand --forceExit src --testPathIgnorePatterns pos_print_manager`: 202 suites / 1.684 tests OK; `tsc` 0 errores excluyendo `pos_print_*` |
| pkg-hook | `package-lock.json` | `dist/` 2026-12-01 14:21 (`tsup && build:types`) | 344 tests y build OK. Las pruebas `.tsx` no corren (RT-06-07/N7) |
| admin | `package-lock.json` | `.next/` 2026-12-01 14:09; `build/` (Electron) 2026-11-28 | 547 tests OK |
| pkg-components | `package-lock.json` | `storybook-static/` 2026-11-30 (no hay build de librería: se publica el código fuente) | Sin corrida registrada en este ciclo; `check:eslint` con 7.308 errores |
| exact-cart-totals | `package-lock.json` | `dist/` 2026-12-01 14:21 (`tsup`) | `npm test` 31 pass (+2 todo); `test:properties` y `test:properties:redteam` OK |
| ms-whatsapp | `package-lock.json` | — | Fuera del alcance de la auditoría |

Red team: ≈365.330 casos generativos, 98 mutantes (90 detectados), 10.000 ventas de stress, 1.800 corridas de intermitencia y 16 puntos de fault injection. **PostgreSQL: nunca ejecutado.**

### 5. Mapa de documentación

Ningún repo tiene `CLAUDE.md` ni `AGENTS.md` (se buscó en las seis raíces). El `README.md` del back está vacío (0 líneas) y el de pkg-hook tiene 1 línea.

**Orden:** 1 = leer primero. "—" = consulta puntual.

| Documento | Ruta | Propósito | Estado | Qué debe leer Codex | Orden |
|---|---|---|---|---|---|
| Handoff (este documento) | `front-back-server/docs/handoff/` | Traspaso | Vigente | Todo | 1 |
| Contexto del orquestador | `front-back-server/docs/handoff/parts/00-orchestrator-context.md` | Cronología, decisiones, lecciones y última verificación | Vigente (insumo; omite el commit `42b5469`) | Todo (34 líneas) | 2 |
| Checklist tributario y financiero | `front-back-server/docs/checklists/POS-TAX-FINANCIAL-READINESS.md` | Fases 0–10, tareas R*, estado HECHO/PENDIENTE, notas de re-auditoría N* | **Vigente, fuente de verdad del avance** | Tabla de su fase y bloques N* (l. 220-240) | 3 |
| Checklist del red team | `front-back-server/docs/checklists/FINANCIAL-RED-TEAM-READINESS.md` | Trazabilidad de los 45 hallazgos RT-* | Vigente | Abiertos y PENDIENTE-PG | 4 |
| Informe del red team | `front-back-server/docs/audits/FINANCIAL-RED-TEAM-REPORT.md` | Consolidado (490 l.): veredicto, limitaciones y respuestas §51 | Vigente (el más reciente) | §1, §3, §23 y §24 | 5 |
| SPEC de cumplimiento | `front-back-server/docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md` | 43 secciones: reglas de dinero, impuestos, contabilidad, DIAN, migración y criterios | Vigente como especificación | §1, la sección del módulo que toque y §42-43 | 6 |
| Veredicto por modalidad | `front-back-server/docs/audits/POS-PRODUCTION-READINESS.md` | APTA / NO APTA por tipo de comercio y 24 respuestas | **Parcialmente reemplazado**: es previo a los lotes 1–5 (p. ej. la pregunta 7 dice que `registerSalesStore` no acepta `tip`, y ya lo acepta). Los veredictos por modalidad siguen siendo la referencia | §0 y §2 | 7 |
| Enunciado de la auditoría | `front-back-server/docs/audits/AUDIT-BRIEF.md` | Prioridades, reglas y preguntas §51 | Vigente (referencia) | Reglas | — |
| Investigación 01–06 | `front-back-server/docs/audits/research/01-legal.md` … `06-dian-datos-arquitectura-seguridad-ux.md` | Normativa (01), onboarding (02), dinero (03), ciclo de venta (04), contabilidad (05), DIAN y seguridad (06) | Línea base previa a los lotes: muchos hallazgos ya están cerrados en el checklist | 01 (normativa) antes de tocar impuestos | — |
| Red team 01–07 | `front-back-server/docs/audits/red-team/01-matematica.md` … `07-auditor.md` | Ataque por dimensión y auditor independiente | Vigente (detalle de los RT-*) | El del área a tocar | — |
| Spec del usuario | `SPEC-IMPUESTOS.md` (raíz) | Diseño original TAX-* (2026-11-30) | **Reemplazado** por la SPEC de cumplimiento; se conserva como historia | §1 | — |
| Tareas del usuario | `TAREAS.md` (raíz) | Lista TAX-*, "Pendiente de commit" y deuda (`src/api`, compras) | Parcial: la l. 95 ("273 archivos JS") quedó desactualizada tras retirar 195 | Pendientes | — |
| Pendientes de empleados y seguridad | `PENDIENTES-EMPLEADOS-SEGURIDAD.md` (raíz) | Invitaciones, empleados, cuentas vinculadas, POS cerrado | Vigente (2026-11-29), fuera del ciclo fiscal | P0 | — |
| Inventario comprometido | `front-back-server/docs/inventory-reservations.md`, `inventory-commitments-hardening.md`, `inventory-commitments-phase2.md`, `commitments-locator.md` | Reservas, outbox y "N en pedidos" | Vigente (2026-11-30) | Antes de tocar `stock` | — |
| Mesas | `front-back-server/docs/table-sessions.md`, `table-sessions-checklist.md` | Venta por mesa y sesiones | Vigente | Antes de tocar `tables` | — |
| Print manager | `front-back-server/docs/print-manager/{README,SPEC,AUDIT,FINAL-AUDIT,COMPATIBILITY,DECISIONS,TESTING,CHANGELOG}.md` | Servidor ESC/POS local | Vigente, en desarrollo activo por otra sesión | README §1-2 | — |
| Integración de paquetes | `front-admin-storev2/INTEGRACION-PAQUETES.md` | Cómo consume el admin pkg-components y npm-pkg-hook | Vigente (2026-11-28), anterior al alias del motor | §1 | 8 |
| README del admin | `front-admin-storev2/README.md` (480 l.) | App de escritorio, scripts y Electron | Vigente | Scripts y Electron | — |
| Docs de pedidos | `front-admin-storev2/docs/{design/ORDERS_UX_SPECIFICATION,plans/ORDERS_IMPLEMENTATION_PLAN,testing/ORDERS_AUDIT_REPORT,testing/ORDERS_E2E_TEST_PLAN}.md` | UX y E2E de pedidos | Previos al ciclo fiscal | Solo para la UI de pedidos | — |
| README de pkg-components | `pkg-components/README.md` (326 l.) | Uso del design system | Vigente | Uso de los tokens | — |
| Changelog del motor | `exact-cart-totals/CHANGELOG.md` | Contrato de la 16.0.0 | Vigente (sin commitear) | Completo | 9 |
| README de WhatsApp | `ms-whatsapp-notifications/README.md` (516 l.) | Servicio de envío | Vigente | Si se toca WhatsApp | — |
| Skill `revision-poderosa` | `~/.claude/skills/revision-poderosa/SKILL.md` (copia en `skills/revision-poderosa`) | Revisión exhaustiva con agentes en paralelo por dimensión (correctness, integración, schema/config, tests, seguridad). Cruza resultados y verifica a mano cada bloqueante antes de reportar. Para cambios de dinero, migraciones, auth o pagos | Vigente | Formato del informe BLOCKER/DEBERÍA | — |
| Skill `audit-remediation` | `~/.claude/skills/audit-remediation/SKILL.md` (copia en `skills/audit-remediation`) | Aplica las correcciones de un informe de auditoría: verifica cada hallazgo, descarta falsos positivos, corrige con un agente independiente, valida (lint/tsc/build/tests) y re-audita (máx. 3 vueltas). Nunca commitea ni publica | Vigente | Ciclo de re-auditoría usado en los lotes 1–5 | — |
| Skill `validar-review` | `~/.claude/skills/validar-review/SKILL.md` | Procesa comentarios de un revisor (PR, Copilot, persona): valida cada uno contra el código, aplica el mínimo cambio válido y defiende con evidencia lo que no aplica | Vigente | Si recibe un review | — |

### 5.1 Documentación faltante

Faltan:

- un README del back (vacío);
- un README de pkg-hook;
- un documento de variables de entorno (solo nombres, sin valores);
- un runbook de despliegue (el checklist l. 238 trae notas sueltas: "migraciones antes que el código", health de caja `ready=false`).

## Parte II — Arquitectura completa

### 6. Arquitectura hexagonal real

#### 6.1 Diagrama general

```mermaid
flowchart TB
  subgraph Cliente
    WEB[Next.js 15 App Router<br/>front-admin-storev2/src/app]
    ELE[Electron 31<br/>front-admin-storev2/electron]
    ELE -->|startNextServer| WEB
  end
  subgraph Paquetes
    PC[pkg-components<br/>UI + tokens]
    PH[npm-pkg-hook<br/>hooks Apollo + helpers de venta]
    ECT1[exact-cart-totals 16<br/>vía alias/symlink]
  end
  WEB --> PC
  WEB --> PH
  PH --> ECT1
  WEB -->|alias next.config.mjs:139| ECT1
  PH --> APO[Apollo Client<br/>front-admin-storev2/apollo/apolloClient.ts]
  APO -->|HTTP /graphql<br/>headers authorization, restaurant, deviceid| GQL
  APO -->|WS graphql-ws<br/>connectionParams| WS
  ELE -->|spawn binario pkg| BACK
  subgraph BACK[front-back-server]
    GQL[Apollo Server<br/>server.ts:86 applyAuthorization]
    WS[ws-schema.ts<br/>auth por suscripción]
    CTX[context.ts<br/>JWT + restaurant]
    GQL --> CTX --> RES[Resolvers<br/>modules/*/interfaces/graphql]
    RES --> FAC[Factories por tenant<br/>main/factories, infrastructure/services]
    FAC --> UC[Casos de uso<br/>application]
    UC --> DOM[Dominio<br/>domain]
    UC --> MON[Motor monetario<br/>exact-cart-totals]
    UC --> TAX[taxes<br/>resolveLineTax, snapshot]
    UC --> ACC[accounting<br/>postEntry 2408/2495/2380]
    UC --> INV[stock<br/>reservas + outbox_events]
    UC --> REPO[Repositorios Sequelize<br/>Model.schema tenant_x]
  end
  REPO --> DB[(SQLite ~/app_data o PostgreSQL<br/>public.* + tenant_uuid.*)]
  INV -->|post-commit flush| PUB[PubSub]
  PUB --> WS
  RES -->|post-commit| PRINT[pos_print_core / pos_print_manager<br/>HTTP local ESC/POS]
  RES -->|HTTP WHATSAPP_SERVICE_URL| WA[ms-whatsapp-notifications]
```

#### 6.2 Capas por módulo

Patrón de carpetas: `src/modules/<modulo>/{domain,application,infrastructure,interfaces,main}`. El patrón se cumple de forma desigual: algunos módulos lo siguen completo y otros no tienen todas las capas.

**`status_order`: venta POS. Es el ejemplo más completo y el que hay que copiar.**

| Capa | Archivos | Rol |
|---|---|---|
| domain | `domain/entities/status_order.entity.ts`, `domain/repositories/{status_order,order-board,order-board-history}.repository.ts`, `domain/services/order-board-policy.ts` | Entidades, interfaces de repositorio y políticas puras |
| application | `application/register-sale/register-sale.ports.ts` (puertos), `register-sale.usecase.ts` (caso de uso), `sale-pricing.ts`, `sale-pricing-policy.ts`, `sale-payment-registration.ts`, `use-cases/*.usecase.ts` | Orquestación sin Sequelize |
| infrastructure | `repositories/sequelize-*.repository.ts`, `db/sequelize/models/*.model.ts`, `db/sequelize/migrations/{ddl,dml}/*.ts`, `migrations/repair-unique-indexes.ts`, `validators/create-status_order.validator.ts` (Joi), `services/index.ts` (factory por tenant), `queries/sale-tax-summary.ts`, `max-discount-percent.reader.ts` | Adaptadores |
| interfaces | `interfaces/graphql/*.gql`, `resolvers/order.resolver.ts`, `mappers/sale-financials.mapper.ts`, `inputs.ts` | GraphQL |
| main | `main/factories/register-sale.factory.ts` | Composition root: implementa los puertos con repositorios concretos |

Puertos de `RegisterSaleUseCase` (`register-sale.ports.ts`):

- `SalePaymentPort` (l. 149-153): `findVerifiedReplay`, `prepare(tx)` y `record(...)`.
- `RegisterSaleDeps` (l. 155-229):
  - `runInTransaction` y `storeExists`;
  - `maxDiscountPercent?`;
  - `orders.{findByReference,create}`;
  - `lookups`;
  - `catalog.{lockProducts,lockExtras,getProduct,getExtras,readSoldRows,getOptionalRules}`;
  - `taxes.{loadProfile,resolveLineTax,recordLineTaxes,recordSaleTaxLines}`;
  - `stock.{decrementProduct,decrementExtra}`;
  - `cart.*`, `tables.*`, `delivery.*`;
  - `validation.{line,header}`;
  - `publishSale` (l. 226) y `publishTableSale?`.
- `TableSessionSettlement` (l. 100): cierra la sesión de mesa dentro de la misma transacción.

El tipo `Tx` es `unknown` (l. 16). La aplicación no conoce Sequelize. El factory lo convierte con `asTx(tx)`.

**`accounting`: contabilidad. Usa capas, pero sin factory ni puertos propios.**

| Capa | Archivos |
|---|---|
| domain | `domain/chart.ts` (PUC), `domain/journal.ts`, `domain/posting-rules.ts`: funciones puras que devuelven un `EntryDraft` (`saleCollectionEntry` l. 83, `refundEntry` l. 193, `cashMovementEntry` l. 286, `openingEntry` l. 348, `closingVarianceEntry` l. 389, `unclassifiedChargesReclassEntry` l. 421) |
| application | `application/ledger.ts` (`postEntry` l. 130, `reverseEntry` l. 150, `lockStoreMappings` l. 108 con `FOR UPDATE`, `fingerprint` l. 19 para idempotencia), `record-operations.ts` (`recordSaleCollection` l. 25, `recordRefundPayment` l. 33, `recordCash*`), `accounting-mappings.ts`, `accounting-queries.ts` |
| infrastructure | `infrastructure/accounting-schema.ts`, migración `ddl/20261129120000-create-accounting.ts` |
| interfaces | `interfaces/graphql/accounting.gql`, `resolvers/accounting.resolver.ts` |

Acoplamiento: `ledger.ts:2` importa `TransactionPort` desde `cash_management/domain/repositories/cash.repository`. Es un puerto compartido de facto, sin módulo `shared`.

**`taxes`: impuestos. No tiene capa application.**

| Capa | Archivos |
|---|---|
| domain | `tax-catalog.ts`, `resolve-line-tax.ts`, `activity-from-ciiu.ts`, `tax-profile.ts`, `tax-preview.ts`, `sale-tax-snapshot.ts`, `delivery-tax.ts`, `tax-report.ts`, `tax-profile-impact.ts` |
| infrastructure | `load-tax-profile.ts`, `load-category-taxes.ts`, `read-primary-activity.ts`, `load-tax-profile-impact.ts`, `tax-report.query.ts`, `tax-diagnostics.ts` |
| interfaces | `interfaces/graphql/schema.gql`, `resolvers/taxes.resolver.ts`: el resolver llama directamente a los loaders de infraestructura (l. 11-13, 112-118) |

#### 6.3 Flujo y límites transaccionales de una venta

```mermaid
sequenceDiagram
  participant POS as Admin POS (pkg-hook useSales)
  participant R as order.resolver.ts registerSalesStore (l.605)
  participant F as RegisterSaleFactory (factory l.45)
  participant U as RegisterSaleUseCase.execute
  participant DB as Sequelize tx (db.transaction, factory l.84)
  participant P as SalePaymentRegistration
  participant A as accounting.recordSaleCollection
  participant O as outbox_events / PubSub
  POS->>R: mutation registerSalesStore(args) [JWT + restaurant]
  R->>R: ContextValidator.validateUserSession() → idStore (l.621)
  R->>F: idStore, cashActor, publish, tableSessions, pendingSales
  F->>U: new RegisterSaleUseCase(deps)
  U->>DB: runInTransaction(tx)
  activate DB
  U->>P: prepare(tx) bloquea sesión de caja, autoriza método
  U->>DB: lockProducts/lockExtras, precios del catálogo (nunca del cliente)
  U->>DB: resolveLineTax + motor → checkoutTotal == expected del cliente
  U->>DB: stock.decrement*, inventory-ledger escribe outbox_events
  U->>DB: orders.create, cart lines, extras, optionals, sale_tax_lines
  U->>DB: tableSessions.settle / pendingSales.complete
  U->>P: record(prepared,…) → recordPayment → A (mismo tx)
  P->>A: postEntry Dr caja/banco · Cr ingreso · Cr 2408/2495 · Cr 2380
  deactivate DB
  Note over U,DB: COMMIT. Cualquier throw → ROLLBACK total
  U->>O: publishSale (l.399), solo tras el commit
  R->>O: scheduleInventoryFlush(idStore), fire-and-forget
  R-->>POS: ResponseSalesStore
```

Reglas comprobadas en el código:

- **Una sola transacción por venta.** `register-sale.usecase.ts:81-85` (doc del caso de uso); factory `runInTransaction: work => db.transaction(tx => work(tx))` (`register-sale.factory.ts:84`).
- **El pago se registra dentro de la transacción de la venta.** `sale-payment-registration.ts:99-104` documenta: "The financial module must never commit separately". `record` (l. 135-148) llama a `recordPayment`/`recordSplitPayments`, que a su vez llaman a `recordSaleCollection` (`payments/application/use-cases/register-sale-payment.ts:31,47`).
- **Los eventos se publican después del commit.** `publishSale` va en l. 399 (comentario "Only reached after commit"). `publishTableSale` está envuelto en un try/catch que nunca lanza (`order.resolver.ts:646-647`).
- **Outbox de inventario.** Las filas se escriben en la misma transacción (`stock/infrastructure/reservations/inventory-ledger.ts`, constante `OUTBOX = 'outbox_events'`, l. 15). `flushInventoryOutbox` (`inventory-outbox.relay.ts:46`) publica la disponibilidad actual con entrega at-least-once. `scheduleInventoryFlush` (l. 111) no bloquea. `settleInventoryFlushes` (l. 130) existe para los teardown de tests (N20).
- **Eventos de dominio.** `shared/domain/EventBus` y `shared/infrastructure/event-bus/RxjsEventBus.ts` y `registry.ts`. El tiempo real usa `PubSub` de `graphql-subscriptions` (contexto `pubsub`).
- **Errores de negocio dentro de la transacción.** Se lanza `SaleValidationError`/`CashError` y se traduce a respuesta. Los reintentos con la misma referencia devuelven la venta original solo si la evidencia de pago coincide (`verifyReplay`, l. 102-110, código `IDEMPOTENCY_CONFLICT`).

#### 6.4 Registro GraphQL

- **TypeDefs.** `shared/infrastructure/graphql/typeDefs.ts:30-43` carga `shared/infrastructure/graphql/types/**/*.{gql,graphql}` y `modules/**/*.{gql,graphql}` con `loadFilesSync`.
- **Resolvers.** Se registran a mano en `shared/infrastructure/graphql/resolvers.ts`: import en l. 46/54, tipos de campo en l. 83/86, `Query` en l. 130/138, `Mutation` en l. 186. Un resolver de campo que no se registre aquí devuelve `null` en vivo (lección del orquestador). `__tests__/schema.test.ts` cubre parte de esto.
- **Esquema.** `server.ts:86` construye `makeExecutableSchema({ typeDefs, resolvers: applyAuthorization(resolvers) })`.
- **Scalars.** `Money`, `DateTime`, `Upload` y `JSON` (`shared/infrastructure/graphql/scalars/`).

### 7. Arquitectura entre repositorios

#### 7.1 Grafo de dependencias

```mermaid
flowchart LR
  ECT[exact-cart-totals 16.0.0 local<br/>npm: 15.0.0]
  PH[npm-pkg-hook 1.14.7<br/>tsup → dist]
  PC[pkg-components 2.4.41 local<br/>npm: 2.4.16 · fuente TSX]
  ADM[front-admin-storev2<br/>Next + Electron]
  BACK[front-back-server]
  WA[ms-whatsapp-notifications]
  ECT -- symlink npm link --> BACK
  ECT -- symlink npm link --> PH
  PH -- symlink npm link --> ADM
  PC -- symlink npm link --> ADM
  ECT -. alias webpack/jest/tsconfig<br/>a la copia de pkg-hook .-> ADM
  ADM -- GraphQL HTTP/WS --> BACK
  ADM -- spawn binario pkg --> BACK
  BACK -- HTTP --> WA
```

#### 7.2 Ficha por paquete

| | exact-cart-totals | npm-pkg-hook | pkg-components |
|---|---|---|---|
| Exporta | `src/index.ts`: `cart-totals`, `persisted-sale`, `computeLineTax`, tipos `LineTax`/`TaxSummaryRow`…, `minor`/`productMinor`/`moneyNumber`/`formatMinor`/`percentMinor`, `delivery-settlement`, `cash-rounding` | `src/index.ts`, `exports["."]` con las condiciones `types`, **`development: ./src/index.ts`**, `import`/`require` (dist) | `index.tsx`: `stories/{atoms,molecules,organisms,templates,skeletons,pages}`, `utils`, `hooks`, `assets`, tokens `scripts/tokens/choices`, además re-exporta `framer-motion`, `@dnd-kit/core`, `react-grid-layout` y `react-beautiful-dnd` |
| Consume | Nada en runtime (puro) | `exact-cart-totals`; peers `@apollo/client ^3.13.5`, `@tanstack/react-query ^5`, `next ^14\|\|^15`, `react ^18\|\|^19` | React, CSS Modules y las librerías que re-exporta |
| Lo usan | back (20 archivos no-test, p. ej. `status_order/application/sale-pricing.ts`, `taxes/domain/tax-preview.ts`, `accounting/domain/posting-rules.ts`, `pos_print_core/domain/services/receipt-totals.ts`), pkg-hook (`useSales/helpers/*`, `useCart`, `useCashManagement/checkout.ts`), admin directo (`src/container/product/tax/taxPreview.ts`, `finance/taxes/helpers.ts`, `orders/create/receipt/*`, `orders/view/model/orderBoard.ts`) | admin | admin |
| Compila | `tsup` → `dist/index.{js,cjs,d.ts,d.cts}`; `prepack` corre typecheck y build | `tsup && npm run build:types` → `dist/` | No compila: se publica el código fuente. El admin lo transpila (`next.config.mjs:89` `transpilePackages: ['npm-pkg-hook','pkg-components']`, `optimizePackageImports` l. 94) |
| Prueba | `npm test` (build + `node --test test/*.test.mjs`); `test:properties` (10.000 semillas); `test:properties:redteam` | `jest` (solo `*.test.ts` efectivos) | `jest --config jest.config.ts`, Storybook y Chromatic (`.github/workflows/chromatic.yml`) |
| Versiona y publica | A mano (`npm publish`, que ejecuta `prepack`). La 16.0.0 está sin publicar `[PEND. AUTORIZACIÓN]` | `prepublishOnly: build`. La 1.14.7 coincide con npm, pero el `dist` local incluye cambios sin publicar | `semantic-release --branches main` e `increment-version.js`. La local va en 2.4.41 y npm en 2.4.16 |
| Contrato crítico | El total de `computeCartTotals`/`computePersistedSaleTotals` debe coincidir al centavo entre front y back. El back rechaza la diferencia (`pricing.mismatch`) | `toExtraInput`/`toOptionalInput`/`toSaleLineInput` (`useSales/helpers/extra-input.utils.ts`): lista blanca hacia los inputs GraphQL estrictos (RT-08-01) | Props de los componentes; tokens `choices` |

**Advertencia sobre `development: ./src/index.ts` en pkg-hook.** Un bundler que active la condición `development` resuelve pkg-hook desde el código fuente, no desde `dist`. Un cambio puede verse en desarrollo y faltar en el build. Después de tocar pkg-hook, siempre hay que ejecutar `npm run build` en pkg-hook.

#### 7.3 Orden de cambio, build y validación

1. **Motor** (`exact-cart-totals`): editar → `npm run typecheck` → `npm test` → `npm run test:properties` → `npm run build`. Actualizar `CHANGELOG.md`.
2. **Back**: no hace falta reinstalar, porque `node_modules/exact-cart-totals` es un symlink al motor y toma el `dist` nuevo. Correr `npx tsc --noEmit` y `npx jest --runInBand --forceExit src --testPathIgnorePatterns pos_print_manager`.
3. **pkg-hook**: `npm test` → `npm run build`. Su `node_modules/exact-cart-totals` también es un symlink al motor.
4. **Admin**: `rm -rf .next` (o `npm run link:pkgch`) → `npm test` → `npm run type-check` → probar en navegador.
5. **pkg-components**, si cambia la UI: se consume desde el código fuente por link y no requiere build. El push queda bloqueado por el hook `pre-push`.
6. Para publicar (`[PEND. AUTORIZACIÓN]`), seguir este orden: motor → pkg-hook → pkg-components. Después regenerar los lockfiles del back, pkg-hook y el admin, y quitar el alias del admin (ver §7.5).

#### 7.4 Propagación de un cambio del motor

```mermaid
flowchart TD
  E[exact-cart-totals/src/*.ts] -->|npm run build| D[exact-cart-totals/dist]
  D -->|symlink back/node_modules/exact-cart-totals| B[front-back-server<br/>require en runtime · ts-jest en tests]
  D -->|symlink pkg-hook/node_modules/exact-cart-totals| H[pkg-hook src y dist]
  H -->|npm run build| HD[pkg-hook/dist]
  HD -->|symlink admin/node_modules/npm-pkg-hook| A1[admin: imports de npm-pkg-hook]
  D -->|admin alias: node_modules/npm-pkg-hook/node_modules/exact-cart-totals<br/>= pkg-hook/node_modules/exact-cart-totals = symlink al motor| A2[admin: import directo 'exact-cart-totals']
  X[admin/node_modules/exact-cart-totals 15.0.0<br/>copia del registry] -. solo si el alias falla .-> A2
```

Detalle del alias en el admin (TAX-3.7):

- `next.config.mjs:30-43`: `exactCartTotalsDir()` resuelve `exact-cart-totals` primero desde `node_modules/npm-pkg-hook` y después desde la raíz del admin. Recorta la ruta en `'/dist/'` (l. 37). En l. 139 asigna `config.resolve.alias['exact-cart-totals']`.
- `jest.config.ts:16-17`: `moduleNameMapper` apunta a `node_modules/npm-pkg-hook/node_modules/exact-cart-totals/dist/index.cjs`.
- `tsconfig.json:28-29`: `paths` apunta a `./node_modules/npm-pkg-hook/node_modules/exact-cart-totals/dist/index.d.ts`.

El alias garantiza **una sola copia** del motor, la misma que usa pkg-hook. Si no existiera, el admin cargaría la 15.0.0 de su propio `node_modules` y la vista previa no coincidiría con el cobro.

#### 7.5 Publicación, instalación, lockfile, alias y link

| Mecanismo | Qué es | Estado actual |
|---|---|---|
| **Publicación** | `npm publish` sube un tarball versionado al registry. Es lo único reproducible para terceros y CI | Motor 16.0.0 sin publicar; pkg-components 2.4.17-2.4.41 sin publicar |
| **Instalación** | `npm install` resuelve los rangos de `package.json` contra el registry y escribe `node_modules` y el lockfile. `npm ci` exige que el lock y `package.json` coincidan | `npm ci` falla en back, pkg-hook y admin: piden `16.0.0`, que no existe en npm (ETARGET), y el lock está desalineado (§4.3) |
| **Lockfile** | Fija la versión exacta y el `resolved` de cada dependencia | Back: sin entrada del motor. pkg-hook y admin: 15.0.0 frente a 16.0.0 declarada |
| **Alias** | Reescritura de la resolución en el bundler, Jest o TS (`resolve.alias`, `moduleNameMapper`, `paths`). No cambia `node_modules` | Solo en el admin (§7.4). Debe retirarse después de publicar la 16 y deduplicar |
| **Link** | `npm link` crea un symlink global y luego uno local hacia una carpeta del disco. Es solo para desarrollo; `npm install` lo deshace | back→motor, pkg-hook→motor, admin→pkg-hook y admin→pkg-components |

Ruta de salida (`[PEND. AUTORIZACIÓN]`, R1.01–R1.03):

1. Commitear y publicar `exact-cart-totals@16.0.0`.
2. `npm install exact-cart-totals@16.0.0` en el back y en pkg-hook (regenera los locks).
3. Publicar pkg-hook con una versión nueva y actualizar el admin.
4. Quitar las tres reglas del alias.
5. Verificar con `npm ci` en limpio y el workflow `deps-integrity.yml` (existe en back, pkg-hook y admin).

### 8. Multi-tenant

#### 8.1 Modelo de datos

- **Schema `public`**: datos globales, como usuarios, tiendas, membresías (`SequelizeStoreMembershipModel.schema('public')`, `access-resolver.ts:143`) y catálogos públicos.
- **Schema `tenant_<idStore>`**: datos del comercio (ventas, productos, caja, contabilidad, `outbox_events`, etc.).
  - El nombre lo construye `getTenantName(id) = \`tenant_${id}\`` (`shared/utils/tenant.utils.ts:6`); `removeTenantPrefix` está en l. 13.
- **En SQLite** no existen schemas nativos.
  - La conexión fija `schema: 'public'` por defecto (`shared/infrastructure/db/sequelize/sequelize.connect.ts:49-57`). Sequelize resuelve `Model.schema('tenant_x')` como prefijo del nombre de tabla.
  - Dialecto: `DIALECT_DB` (`sqlite` activa `useSQLITE`, l. 23).
  - Variables de PostgreSQL: `HOST_DB`, `PORT_DB`, `NAME_DB`, `USER_DB`, `PASS_DB` y `USE_SSL_CONNECTION`.
  - Ruta de SQLite: `PATH_EXTERNAL_OS`. Timeout de bloqueo: `SQLITE_BUSY_TIMEOUT_MS`.
- Base de desarrollo: `~/app_data/database.sqlite`, con los tenants `tenant_f672483e-…` y `tenant_64dadcc9-…`. Usarla solo en lectura (`sqlite3 -readonly`).

#### 8.2 Resolución del tenant y autenticación

1. **Contexto HTTP** (`shared/infrastructure/graphql/context.ts`):
   - `token` sale de `Authorization: Bearer` (l. 26) y `restaurant` del header `restaurant` (l. 27).
   - `getUserFromToken` detecta el token expirado y responde `SESSION_EXPIRED` 401 (l. 43-53).
   - Sin token devuelve `User: null` con `restaurant` (l. 54-65).
   - Verifica el JWT con `JwtTokenService` (l. 66). Sin `sub` responde `UNAUTHENTICATED` (l. 68-77).
   - **Versión de sesión**: si `tokenAuthVersion(decoded) !== currentAuthVersion(sub)`, responde `Session revoked` (l. 81-89). Se incrementa al cambiar la contraseña o vincular cuentas.
   - **Sesión temporal** (`sid`): `checkTemporarySession` se valida en cada request. Si el header `restaurant` difiere del comercio de la sesión, responde `TENANT_ACCESS_DENIED` (l. 95-107) y el tenant activo pasa a ser el de la sesión.
   - Devuelve `{ User: { id }, restaurant: activeStore, temporarySession, pubsub, … }` (l. 119-131).
2. **Autorización por operación** (`shared/infrastructure/authorization/`):
   - `applyAuthorization` (`authorize.ts:405-423`) envuelve cada `Query` y `Mutation` con su política (`operation-policies.ts`: `QUERY_POLICIES` l. 51 y `MUTATION_POLICIES` l. 230).
   - Tipos de política (`operation-policies.ts:19-26`): `public`, `authenticated`, `member`, `permission{anyOf}`, `owner`, `deny` y `account`.
   - `enforcePolicy` (`authorize.ts:180`) aplica **deny-by-default**: una operación sin política responde `FORBIDDEN` "Operación no permitida.".
   - `loadAccess` (`authorize.ts:82-101`) usa `getMembership` con caché por contexto (`WeakMap`, `access-resolver.ts:102-120`) y `resolveMembership` (l. 31) sobre `public.store_memberships`, y deja el resultado en `context.access`.
   - `SUPERADMIN_ROLE` está en `access-resolver.ts:7`.
   - Los resolvers piden permisos de recurso con `requirePermission(context, view, action)` (`authorize.ts:123`), p. ej. `taxes.resolver.ts:112` (`finance/read`) y l. 117 (`settings/read`).
   - Los cambios fiscales exigen `canManageStoreSettings` (dueño + `settings.update`, `authorize.ts:120`). Es la decisión D-4.
   - El scope de visibilidad (`visibility-scope.ts`) separa OWN de `read_all`.
3. **Catálogo de permisos** (`permission-catalog.ts`):
   - Acciones (l. 9-19): `read`, `create`, `update`, `delete`, `approve`, `cancel`, `export`, `read_all`.
   - Vistas (l. 42-66): `dashboard`, `orders` (incluye `approve` por D-12 para descuentos sobre `maxDiscountPercent`), `tables`, `refunds`, `finance`, `products`, `categories`, `inventory`, `clients`, `reports`, `settings`, `schedules`, `whatsapp`, `roles`, `employees`.
   - `normalizePermissionMap` (l. 88) y `hasPermission` (l. 115). Los roles se guardan como `PermissionMap` en el módulo `roles` y se asignan por membresía (`employees`).
4. **Store id dentro del resolver.** `new ContextValidator(context).validateUserSession()` (`shared/utils/context-validator.ts`) devuelve `context.restaurant` o lanza `SESSION_EXPIRED` (código `FORBIDDEN`, 401). En `registerSalesStore` el comentario es explícito: "The session tenant is the only source of the store id" (`order.resolver.ts:620-621`).
5. **WebSocket.**
   - `server.ts:353` monta `useServer`, que pasa `connectionParams.{authorization,restaurant,deviceid}`.
   - La verificación completa (JWT, versión, membresía y política) corre una vez en `subscribe`. Por evento, se revalida la membresía con una caché de `MEMBERSHIP_TTL_MS = 30_000` (`ws-schema.ts:86-96`). Se resolvió así para no cortar las suscripciones cuando expira el token de 15 minutos.
   - `src/createWsServer.ts` (`subscriptions-transport-ws`) existe sin uso aparente. Es legacy: no reutilizar.
6. **Cliente.** `front-admin-storev2/apollo/apolloClient.ts:49-56` envía `authorization`, `restaurant` (cookie `restaurant`) y `deviceid`.
   - `SESSION_EXPIRED` dispara un refresh single-flight y un reintento (l. 66-90, 136).
   - `FORBIDDEN` y `TENANT_ACCESS_DENIED` no cierran la sesión (l. 103).

#### 8.3 Códigos de error

| Código | Origen | HTTP | Cliente |
|---|---|---|---|
| `UNAUTHENTICATED` | `context.ts` (token inválido o revocado), `authorize.ts` `fail` | 401 | Re-login |
| `SESSION_EXPIRED` | `context.ts:46-53,140-147`; `ContextValidator` (como mensaje) | 401 | Refresh y reintento |
| `FORBIDDEN` | Deny-by-default o falta de permiso | 200 (error de campo, `authorize.ts:47-55`) | Mostrar "sin permiso" |
| `TENANT_ACCESS_DENIED` | Sin membresía en el comercio (`authorize.ts:26-30`, l. ~238); sesión temporal en otro comercio (`context.ts:104`) | 200 | No cerrar la sesión |
| `TENANT_SCHEMA_OUTDATED` | `tenant-runner.ts:30`; la venta se rechaza en `register-sale.factory` si `isTenantSchemaOutdated(idStore)` | — | Reintentar en minutos |
| `IDEMPOTENCY_CONFLICT`, `SALE_DISCOUNT_FORBIDDEN`, `PAYMENT_METHOD_NOT_ALLOWED`, `pricing.mismatch` | Dominio de venta y caja | — | Mensaje de negocio |

#### 8.4 Secuencia: de la petición GraphQL a la query en el schema del tenant

```mermaid
sequenceDiagram
  participant C as Apollo Client (admin)
  participant S as Express + ApolloServer (server.ts)
  participant X as context.ts
  participant Z as applyAuthorization → enforcePolicy
  participant M as access-resolver (public.store_memberships)
  participant R as Resolver (p. ej. taxes.resolver.ts)
  participant F as TenantFactory(idStore)
  participant Q as Repositorio Sequelize
  participant D as DB
  C->>S: POST /graphql · Authorization: Bearer JWT · restaurant: <idStore>
  S->>X: context({req, pubsub})
  X->>X: verify JWT, authVersion, sesión temporal
  X-->>S: {User:{id}, restaurant}
  S->>Z: resolver envuelto (QUERY/MUTATION_POLICIES[name])
  alt sin política
    Z-->>C: FORBIDDEN
  else member/permission
    Z->>M: getMembership(context, userId, idStore) [caché WeakMap]
    M->>D: SELECT … FROM public.store_memberships
    M-->>Z: membership | null
    Z-->>C: TENANT_ACCESS_DENIED / FORBIDDEN (si aplica)
  end
  Z->>R: resolver(parent, args, context con access)
  R->>R: requirePermission(context, view, action) → access.idStore
  R->>F: XServicesTenantFactory(idStore)
  F->>Q: new SequelizeRepo(getTenantName(idStore)) = "tenant_<uuid>"
  Q->>D: Model.schema("tenant_<uuid>").findAll(...) / SELECT … FROM "tenant_<uuid>"."tabla"
  D-->>C: datos solo del tenant
```

#### 8.5 Factories por tenant

Patrón (`status_order/infrastructure/services/index.ts`):

```ts
export const StatusOrderServicesTenantFactory = (tenant: string) => {
  const repo = new SequelizeStatusOrderRepository(getTenantName(tenant))
  return { create: new CreateStatusOrderTypeUseCase(repo), getOneByCodeRef: …, getAllByStatusType: … }
}
```

El repositorio fija el schema en cada llamada: `models.StatusOrder.schema(this.tenant).create(...)` (`sequelize.controller.repository.ts:16-36`). Para SQL crudo se usa `generator.quoteTable({ schema: this.tenant, tableName })` (l. 44) o `tx.table('...')` en el módulo de caja (`register-sale-payment.ts:61`).

#### 8.6 Creación de schemas y migraciones

- **Arranque** (`server.ts:126-133`): `connect().sync()`, después `runPublicMigrations()` y después `runTenantMigrations()`.
- **Descubrimiento** (`umzug.config.ts:50-89`): glob `modules/**/infrastructure/db/sequelize/migrations/{ddl,dml}/*.ts` y `public/{ddl,dml}`. Ignora `*.test.ts`, `*.spec.ts` y `*.d.ts`. Corre todos los DDL antes que todos los DML.
- **Orden** (`sortMigrationPaths`, l. 38-42): por basename (timestamp `YYYYMMDDhhmmss`) y luego por ruta. Evita depender del orden de `readdir`.
- **Umzug** (`createUmzugMigrator`, l. 96): `SequelizeStorage` con un modelo `migrations_meta_<type>` por schema. Cada migración recibe `(queryInterface, schemaName)`.
- **Por tenant** (`tenant-runner.ts:36-62`):
  - recorre `listStoreIds()`;
  - si una corrida falla, el tenant entra en `outdated` (en memoria) y sus ventas se rechazan con `TENANT_SCHEMA_OUTDATED` (l. 28-30);
  - reintenta con backoff de 1 minuto a 30 minutos (`scheduleOutdatedRetry`, l. 69);
  - avisa de los UNIQUE críticos faltantes (`warnMissingUniqueIndexes`, `unique-index-check.ts:30`).
- **Variable `RUN_TENANT_MIGRATIONS_ON_BOOT=false`**: el servidor no migra y la responsabilidad pasa al CLI `npm run migration:tenants:run` (`tenant-cli.ts:14`), que termina con exit 1 si algo falla.
- **Índices únicos**: `ensureUniqueIndex` (`unique-index.ts:102`) nunca aborta por datos sucios. La reparación va aparte: `npm run repair:unique-indexes` (`scripts/repair-unique-indexes.ts`, `status_order/.../migrations/repair-unique-indexes.ts`).
- **Locks en PG**: `withLockRetry` (`lock-retry.ts:38`) y `PG_LOCK_TIMEOUT`; captura solo los errores esperados (`isExpectedDdlConflict`, l. 25).
- **Health de caja**: `cash_management/.../migrations/cash-schema-health.ts:23,71` (`ready=false` si falta la tabla, columna o índice). `npm run tax:diagnostics` (`scripts/tax-diagnostics.ts`, `taxes/infrastructure/tax-diagnostics.ts`) diagnostica por tenant.

#### 8.7 Protección contra el acceso cruzado

- El `idStore` del resolver sale **solo** del contexto (`restaurant` validado contra la membresía o la sesión temporal), nunca de los `args`.
- Todas las queries de dominio pasan por `Model.schema(getTenantName(idStore))` o `quoteTable`.
- `assertSafeSchema` (`unique-index.ts:16`) valida el nombre del schema en el SQL de migraciones.
- `isValidStoreId` (`access-resolver.ts:20`) valida el formato del id.
- Las suscripciones filtran por el tenant del socket (`ws-schema.ts:188,220,261`).
- La matriz de permisos está probada en `shared/infrastructure/authorization/__tests__/rt06-permission-matrix.test.ts`.
- Pendiente: el header `restaurant` no es obligatorio (H-03).

#### 8.8 Guía: crear un módulo multi-tenant nuevo

1. Crear `src/modules/<mod>/{domain,application,infrastructure,interfaces/graphql,main/factories}`.
2. **Dominio**: entidades y funciones puras. Sin `sequelize`, sin `infrastructure` y sin `process.env`. Para dinero usar el motor (`minor`, `moneyNumber`); nunca `parseFloat` ni `toFixed`.
3. **Puertos**: definir `<caso>.ports.ts` con `Tx = unknown` y las interfaces que necesita el caso de uso (modelo: `register-sale.ports.ts`).
4. **Caso de uso**: una clase `XUseCase` con `constructor(private readonly deps: XDeps)` y `execute(command, actor)`. Las escrituras van dentro de `deps.runInTransaction`. Los efectos externos (PubSub, outbox flush, WhatsApp, impresión) van **después** del commit.
5. **Modelo Sequelize**: `infrastructure/db/sequelize/models/sequelize-<x>.model.ts`, registrado en `shared/infrastructure/db/sequelize/orm/models.ts`.
6. **Migración**: `infrastructure/db/sequelize/migrations/ddl/<YYYYMMDDhhmmss>-<desc>.ts` que exporte `up(qi, schemaName)` y `down(qi, schemaName)`. Debe:
   - salir si `schemaName === 'public'` en las tablas de tenant;
   - ser idempotente (`describeTable` antes de `addColumn`);
   - ser aditiva y nullable, sin backfill que lance por datos;
   - en PG, usar `withLockRetry` y una transacción con `PG_LOCK_TIMEOUT`;
   - crear las columnas que el modelo declara con un timestamp **anterior** al de los índices y FK.
   
   Copiar `status_order/infrastructure/db/sequelize/migrations/ddl/20261201166000-sale-tax-source.ts`.
7. **Repositorio**: `new SequelizeXRepository(getTenantName(idStore))` con `Model.schema(this.tenant)` y `{ transaction }`.
8. **Factory**: `XServicesTenantFactory(idStore)` en `infrastructure/services/index.ts`, o `main/factories/x.factory.ts` si une varios módulos.
9. **GraphQL**: `interfaces/graphql/<mod>.gql` (se carga solo) y `resolvers/<mod>.resolver.ts`. Registrar el resolver en `shared/infrastructure/graphql/resolvers.ts`, en `Query`/`Mutation` y en los tipos de campo.
10. **Política**: agregar cada operación nueva a `QUERY_POLICIES`/`MUTATION_POLICIES` (`operation-policies.ts`). Si falta, queda en deny-by-default. Si hace falta una vista o acción nueva, agregarla en `PERMISSION_VIEWS` (`permission-catalog.ts:42`).
11. **Resolver**: `requirePermission(context, view, action)` o `new ContextValidator(context).validateUserSession()` para obtener el `idStore`. Validar los args con Joi (`infrastructure/validators/*.validator.ts`).
12. **Tests**: unitarios del caso de uso con puertos falsos e integración con `createTenantSandbox` (§9.9). Agregar casos al test de schema si hay resolvers de campo y a `rt06-permission-matrix.test.ts` si hay permisos.
13. **Cliente**: query o mutación y hook en pkg-hook (`src/hooks/use<X>/{queries.ts,index.ts}`), exportado desde `src/hooks/index.ts`. El input de la mutación se construye con una proyección en lista blanca (RT-08-01). Después: `npm run build` en pkg-hook.

### 9. Convenciones

#### 9.1 Carpetas y nombres

- **Back**:
  - `src/modules/<snake_case>/` con capas;
  - archivos en kebab-case con sufijo de rol: `*.usecase.ts`, `*.ports.ts`, `*.repository.ts`, `*.model.ts`, `*.resolver.ts`, `*.validator.ts`, `*.factory.ts`;
  - migraciones `YYYYMMDDhhmmss-<kebab>.ts`;
  - tests junto al archivo (`*.test.ts`) o en `__tests__/`; los del red team se llaman `rt0N-*.test.ts` y `*.redteam.test.ts`.
- **Alias** (`tsconfig` y `jest.config.ts`): `@/`, `@shared/`, `@modules/`, `@config/` y `@api/`. `@api` es legacy: no usarlo.
- **pkg-hook**: `src/hooks/use<Nombre>/{index.ts,queries.ts,helpers.ts,*.test.ts}`.
- **Admin**: rutas en `src/app/<ruta>`, lógica en `src/container/<dominio>/<feature>/{index.tsx,helpers.ts,styles.module.css}`.
- **pkg-components**: `stories/<nivel>/<Componente>/{index.tsx,*.module.css,*.stories.tsx}`, por ejemplo `stories/atoms/Button/{index.tsx,button.module.css,Button.stories.tsx}`.

#### 9.2 TypeScript y ESLint: estado real

- **Back**:
  - ESLint `9.36.0` (`package.json:101`), pero la configuración principal es `.eslintrc.js` (formato legacy) y `npm run lint` = `eslint . --ext .ts`. **ESLint 9 no carga `.eslintrc.js` sin `ESLINT_USE_FLAT_CONFIG=false`, y `--ext` no existe en flat config.**
  - Las reglas hexagonales `boundaries/element-types` (`.eslintrc.js:103-104`, `no-restricted-imports` por capa en l. 120-180) **no se están aplicando** (H-07).
  - Hay que migrar a `eslint.config.mjs`.
  - El único config plano vigente es `eslint.promises.config.mjs` (`npm run lint:promises`):
    - `@typescript-eslint/no-floating-promises` con type-check;
    - R9.09 (MON-3): `no-restricted-syntax` contra `parseFloat` y `toFixed` **solo** en `pos_print_core/domain/services/receipt-totals.ts`, `pos_print_core/application/*totals*.ts` y `status_order/application/order-total.ts`.
  - `tsc --project .` (`npm run build`) es el typecheck efectivo.
- **Admin y pkg-hook**: `eslint.config.mjs` plano. pkg-hook usa además `tsconfig.eslint.json`.
- **pkg-components**: `check:eslint` (7.308 errores) bloquea el push (`.husky/pre-push`).

#### 9.3 Errores

- **Errores de dominio con código**: `SaleValidationError`, `CashError(code, msg)` (`cash_management/domain/services/cash-money.ts`), `requireRule(cond, code, msg)` y `PaymentPolicyError`, que se traduce a `PAYMENT_METHOD_NOT_ALLOWED` (`sale-payment-registration.ts:124-127`).
  - Solo se traducen las denegaciones de dominio. Los fallos de almacenamiento o de red se dejan ambiguos (comentario en l. 124-125).
- **Errores de auth**: `GraphQLError` con `extensions.code` (§8.3).
- **Mutaciones de negocio**: devuelven `{ success, message, code, data, errors[] }` (`toGraphQLResponse(failure(...))` en `order.resolver.ts`).
- **Logs**: `LogInfo`, `LogWarning` y `LogDanger` (`shared/utils/logger.utils.ts`). Usar `LogDanger` para lo inesperado (N23).
- **Lección N29**: no usar `catch {}` que oculte errores.

#### 9.4 Validación

Joi en `infrastructure/validators/` (p. ej. `status_order/infrastructure/validators/create-status_order.validator.ts`), inyectado como puerto `validation.{line,header}` (`register-sale.ports.ts:221-224`). GraphQL valida los tipos de los inputs estrictos, que rechazan campos de más (`BAD_USER_INPUT`, RT-08-01).

#### 9.5 Patrones para copiar

| Patrón | Ejemplo real |
|---|---|
| Caso de uso con puertos y una transacción | `status_order/application/register-sale/register-sale.usecase.ts` + `register-sale.ports.ts` + `main/factories/register-sale.factory.ts` |
| Regla contable pura y su registro | `accounting/domain/posting-rules.ts:83` → `accounting/application/record-operations.ts:25` → `ledger.ts:130` |
| Resolver con permiso | `taxes/interfaces/graphql/resolvers/taxes.resolver.ts:107-118` |
| Migración segura | `status_order/infrastructure/db/sequelize/migrations/ddl/20261201166000-sale-tax-source.ts` |
| Outbox | `stock/infrastructure/reservations/inventory-ledger.ts` + `stock/infrastructure/outbox/inventory-outbox.relay.ts` |
| Hook | `pkg-hook/src/hooks/useTaxes/index.ts:56-62` (`useQuery` con `fetchPolicy: 'cache-and-network'` y `useRefetchOnFocus`, R9.08) |
| Input en lista blanca | `pkg-hook/src/hooks/useSales/helpers/extra-input.utils.ts` (`toExtraInput`, `toOptionalInput`, `toSaleLineInput`) |
| Contenedor con CSS Modules | `front-admin-storev2/src/container/finance/taxes/{index.tsx,helpers.ts,styles.module.css,index.test.tsx}` |
| Componente del design system | `pkg-components/stories/atoms/Button/{index.tsx,button.module.css,Button.stories.tsx}` |

#### 9.6 CSS, tokens y componentes

- **Estilos**: CSS Modules (`*.module.css`) en pkg-components y en el admin. Los estilos globales se importan una sola vez con `pkg-components/globals` en el layout raíz (comentario en `pkg-components/index.tsx:3`).
- **Tokens**: `pkg-components/scripts/tokens/{choices,decisions,dark-decisions,createDecisions}.js` (`build:tokens`).
  - `choices.color.brand` define la paleta (p. ej. `pigmentGreen`, `guardsmanRed`, `deepCerulean`).
  - En la UI se usan los tokens, no hex sueltos.
- **Tipografía**: Nunito Sans vía `PFont-*`. No usar fuentes propietarias (memoria del usuario).
- **Formato numérico**: usar `numberFormat` de pkg-components (no el de pkg-hook) y fijar el locale con `setNumberLocale`.
- **Barrel**: re-exporta `framer-motion`, `@dnd-kit/core`, `react-grid-layout` y `react-beautiful-dnd` (`index.tsx:5-24`). El admin usa `optimizePackageImports` para no cargar todo el CSS.

#### 9.7 Tests

- **Back**:
  - `npx jest --runInBand --forceExit src --testPathIgnorePatterns pos_print_manager`. `--runInBand` es obligatorio por SQLite y el singleton de Sequelize.
  - `jest.config.ts:3` usa `testEnvironment: 'jsdom'` en el back (H-08).
  - Suites financieras: `npm run test:financial`, `test:accounting`, `test:tax`, `test:financial:{reconciliation,stress,properties}`.
- **Motor**: `npm test`, `npm run test:properties` y `npm run test:properties:redteam`.
- **pkg-hook**: `npm test`. Los `.tsx` no corren (N7).
- **Admin**: `npm test` (= `test:next` + `test:electron`), `npm run type-check`, `npm run e2e` y `npm run e2e:flows` (Playwright).
  - Los `data-testid` se eliminaron y los flujos E2E tienen trampas conocidas (memoria del usuario: "Trampas E2E/stack Venty").

#### 9.8 Sandbox de tenant

`front-back-server/src/modules/cash_management/__tests__/support/tenant-sandbox.ts` (lo usan 38 archivos):

- `createTenantSandbox(store, owner)` (l. 14) apunta Sequelize a un SQLite temporal y migra un tenant con las **migraciones reales**, en el mismo orden que `server.ts`.
- Debe invocarse a nivel de módulo, **antes** de importar la capa de DB.
- Con `TEST_DB=postgres` y `DATABASE_URL`, usa una base PG desechable. `assertSandboxHost` (l. 73-74) solo permite `localhost`, `127.0.0.1`, `::1` y `postgres`, salvo `TEST_DB_ALLOW_REMOTE=1`.
- Al cerrar: `settleInventoryFlushes()` antes de cerrar la conexión (N20).
- Regla aprendida: probar con filas reales del catálogo, nunca con payloads armados a mano (RT-08-01).

#### 9.9 Patrones antiguos: no reutilizar

- `front-back-server/src/api/lib/**` (175 archivos restantes): resolvers JS legacy no cableados.
  - El test `shared/infrastructure/graphql/__tests__/legacy-api-retired.test.ts` lo vigila.
  - Siguen importándolo `shared/infrastructure/mail/legacy-email.sender.ts` (N11, roto al compilar), `stock/interfaces/graphql/resolvers/stock.resolver.ts`, `tenant-cli.ts` y una migración DML de `category_store`.
  - El alias `@api/` existe solo por compatibilidad.
- Hooks `useReport` legacy de pkg-hook: retirados en el lote 2 (R3.05). Usar `useReportsExport` y las queries de `reports`/`taxes`.
- `src/createWsServer.ts` (`subscriptions-transport-ws`): las suscripciones usan `graphql-ws` (`server.ts:353`).
- `status_order/application/order-total.ts`: sin uso (N26), con cálculo float. Usar el motor.
- Cálculos con `parseFloat`, `toFixed` o `Number` sobre dinero en el front. Usar `minor` y `moneyNumber` del motor, y el scalar `Money` en GraphQL.
- Reenviar a mutaciones objetos completos de las queries de catálogo. Usar proyección en lista blanca.
- `SPEC-IMPUESTOS.md` como especificación: está reemplazada por `docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md`.
- Migraciones que lanzan por datos sucios o que llevan `lock_timeout` sin captura selectiva. Usar `ensureUniqueIndex` y `withLockRetry`.

#### 9.10 Hallazgos para Codex (nuevos en esta parte, no corregidos)

| ID | Severidad | Hallazgo | Evidencia | Estado |
|---|---|---|---|---|
| H-01 | P1 (probable, no ejecutado) | El back compilado no encuentra migraciones. `getMigrationPaths` busca `migrations/{ddl,dml}/*.ts` relativo a `__dirname`. En `build/` solo hay `.js` (0 `.ts` en `build/modules/status_order/.../ddl`), así que `createUmzugMigrator` lanza `No migration files found.`. Afecta a `npm start` (`node build/server.js`) y al binario `pkg` de Electron | `umzug.config.ts:52-53,62,113-114`; `server.ts:127,133` | Verificar con `npm run build && npm start` contra SQLite temporal |
| H-02 | P0 (confirma DEP-1..4) | Lockfiles desalineados: el back no tiene `exact-cart-totals` en el lock; pkg-hook y admin tienen 15.0.0 en el lock frente a 16.0.0 declarada; el admin tiene la 15.0.0 instalada en raíz | §4.3 | `[PEND. AUTORIZACIÓN]` |
| H-03 | P2 | El guard del header `restaurant` está desactivado con `&& false`. Las peticiones sin tenant pasan al contexto; las mitigan las políticas `member`/`permission`, pero `authenticated` sin tienda no exige nada | `context.ts:34` | Decidir si se reactiva |
| H-04 | P1 | Empaquetado Electron inconsistente: `extraResources` solo incluye `front-back-server.exe`; `startBackend` espera `front-back-server-mac-x64` (y otros) en `resourcesPath`; `build-backend.js` copia `front-back-server/dist`, que no existe | `front-admin-storev2/package.json` `build.extraResources`; `electron/src/services/startBackend.ts:20-33`; `electron/src/build-backend.js:4-8` | Revisar con los workflows `electron-build-*.yml` |
| H-05 | P3 | `exactCartTotalsDir` recorta con `'/dist/'`, que no sirve en Windows (`\dist\`). Si falla, el alias toma silenciosamente la 15.0.0 del admin | `next.config.mjs:34-41` | — |
| H-06 | P3 | Archivos de depuración con datos de venta versionados: `debug/registerSalesStore-args.json` (lo escribe `order.resolver.ts:607-617` en development) y `tmp/pos_print_core/sale-totals-*.json` | `git ls-files debug tmp` | Sacar del repo y agregar a `.gitignore`, previa autorización |
| H-07 | P2 | El lint del back no funciona: ESLint 9 con `.eslintrc.js` y `--ext`. Las reglas de fronteras hexagonales no se aplican | `package.json:101,137`; `.eslintrc.js:103-180` | Migrar a flat config |
| H-08 | P3 | Jest del back con `testEnvironment: 'jsdom'` en un servidor Node | `front-back-server/jest.config.ts:3` | Evaluar `node` |
| H-09 | Info | El contexto del orquestador menciona `e92faea`, pero la punta de la rama del back es `42b5469` (impresión, de otra sesión) | `git log` | — |
| H-10 | P3 | `exact-cart-totals/CHANGELOG.md` dice "no regresión contra 15.1.0", pero la última publicada es 15.0.0 | `npm view` | Aclarar la base de regresión |
| H-11 | P3 | `createUmzugMigrator` vuelca con `console.log("🚀 …")` todas las rutas en cada tenant | `umzug.config.ts:105` | — |
| H-12 | Deuda | `taxes` no tiene capa application (el resolver llama a infraestructura); `accounting` depende de `cash_management/domain` para `TransactionPort` | `taxes.resolver.ts:11-13`; `ledger.ts:2` | — |

---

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

---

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

---

## Parte V — Motor monetario

Convenciones de esta parte:
- Rutas: **M** = `exact-cart-totals/`, **B** = `front-back-server/src/modules/`, **H** = `pkg-hook/src/hooks/`, **A** = `front-admin-storev2/src/container/`.
- Etiquetas: **[CONFIRMADO]** = leído en el código o en una fuente oficial citada por la investigación; **[INTERPRETACIÓN]** = decisión del equipo o lectura no validada; **[SIN CONTADOR]** = regla implementada sin validación del contador; **[HALLAZGO H-04-nn]** = defecto registrado en esta parte (lista en §21.5).
- Ejemplos numéricos: calculados a mano y repetidos con aritmética decimal half-up independiente (Python `decimal`), nunca ejecutando el código productivo. Montos en COP; `minor` = centavos.
- Corte: 2026-12-01, rama `feat/tax-engine`, todo sin commitear.

### 14. `exact-cart-totals` (`/Volumes/Externo/projects/exact-cart-totals`)

#### 14.1 Problema que resuelve y por qué es una librería aparte

El POS calcula el mismo carrito en tres sitios: el back (autoridad que cobra y persiste), el hook del POS (vista previa y validación optimista) y el admin (recibo, vista previa de producto). Antes de 16.x había cálculos paralelos en float y dos copias del motor en el bundle del admin (`SPEC-IMPUESTOS.md` §1). La librería:

1. Calcula con enteros (`BigInt` en centavos) y rechaza entradas ambiguas. Una sola regla de redondeo para todos los consumidores.
2. Es pura: no lee la base de datos, el catálogo ni el reloj. El impuesto llega ya resuelto como snapshot (`tax` por línea) y el motor solo hace aritmética. Así una venta histórica se reconstruye desde su snapshot y nunca desde el catálogo vigente (`M src/cart-totals.ts:91`, `M src/persisted-sale.ts:34-36`).
3. Mantiene compatibilidad: sin `tax` en ninguna línea, la salida es idéntica a la de 15.1.0 (`M CHANGELOG.md:19`; fixture `M test/fixtures/expected-15.1.0.json`; test `M test/tax.test.mjs:16`).

Va en una librería aparte porque la misma regla debe correr en Node (back) y en el navegador (hook y admin) sin depender de Sequelize ni de GraphQL. El back es la autoridad: el front solo previsualiza (`docs/audits/AUDIT-BRIEF.md:11`).

#### 14.2 Arquitectura y API pública

```mermaid
flowchart LR
  subgraph M["exact-cart-totals/src"]
    money["money.ts<br/>decimal · quantize · minor · productMinor<br/>percentMinor · allocate · moneyNumber · formatMinor"]
    tax["tax.ts<br/>parseLineTax · lineTaxMinor · computeLineTax"]
    ds["delivery-settlement.ts<br/>calculateDeliveryDistribution · computeSaleSettlement"]
    cart["cart-totals.ts<br/>computeCartTotals"]
    ps["persisted-sale.ts<br/>computePersistedSaleTotals"]
    cr["cash-rounding.ts<br/>cashRounding"]
  end
  money --> tax --> cart
  money --> ds --> cart
  cart --> ps
  ds --> ps
  idx["index.ts (API pública)"] --- cart & ps & tax & money & ds & cr
```

API pública (`M src/index.ts:1-9`; `M index.ts` reexporta `./src`):

| Export | Origen | Uso |
|---|---|---|
| `computeCartTotals`, `totalsRows`, `defaultComputeOptions` y tipos (`ReadonlyCartItem`, `ComputeOptions`, `CartTotals`, `LineDetail`, `ExtraDetail`, `GlobalDiscount`…) | `cart-totals.ts` (`export *`) | Carrito vivo |
| `computePersistedSaleTotals`, `resolvePersistedDiscount`, `PersistedSaleHeader`, `PersistedSaleTotals` | `persisted-sale.ts` | Verificar o reconstruir una venta guardada |
| `computeLineTax` y tipos `LineTax`, `LineTaxDetail`, `LineTaxResult`, `TaxKind`, `TaxSummaryRow` | `tax.ts` | Impuesto de un neto suelto |
| `minor`, `productMinor`, `moneyNumber`, `formatMinor`, `percentMinor`, `FractionPolicy` | `money.ts` | Utilidades exactas |
| `computeSaleSettlement`, `calculateDeliveryDistribution`, `assertDeliveryFinancialTerms`, `deliveryTermsFromMinor` y tipos | `delivery-settlement.ts` | Reparto de domicilio y total cobrable |
| `cashRounding`, `CashRounding` | `cash-rounding.ts` | Redondeo de efectivo |

`allocate`, `decimal`, `quantize`, `percentage`, `sum`, `min`, `parseLineTax` y `lineTaxMinor` son internos: no se exportan en `index.ts`.

#### 14.3 Tipos de entrada y salida

**Entrada por línea** (`ReadonlyCartItem`, `M src/cart-totals.ts:21-30`):
- `shoppingCartId` (obligatorio, único; `:101-103`).
- Precio unitario bruto: `priceProduct` o `unitPrice`. En modo `pos` es obligatorio porque `ProPrice` del front es un total de línea (`:106-107`).
- Cantidad: `cantProducts`, `quantity` o `ProQuantity`, entero ≥ 0, y ≥ 1 en `pos` (`:85`, `:104-105`).
- `free` (cortesía), también anidado en `products.free`; si los dos discrepan, error (`:86-87`).
- `products.dataExtra[]` / `dataExtra[]` con `extraPrice`, `quantity` y `tax?` propio opcional (`:7-14`, `:117-128`).
- `tax?: LineTax` (`M src/tax.ts:6-13`): `{ code, kind: 'PERCENT'|'PER_UNIT', rate (0–100, máx. 4 decimales), amountPerUnit? (2 decimales), included: boolean, deductible? }`.
- Solo legacy: `vat` numérico, `products.discount` (descuento local).

**Opciones** (`ComputeOptions`, `:31-45`): `pricingMode` (`legacy` por defecto | `pos`), `fractionPolicy` (`half-up` por defecto | `reject`), `globalDiscount {type: PERCENT|AMOUNT, value}`, `delivery`, `deliveryTerms`, `tip`, `includeLines`, `includeBreakdownByStore`, `lang`.

**Salida** (`CartTotals`, `:63-76`): totales numéricos (`subtotal`, `productGross`, `discountableSubtotal`, `discountAmount`, `netTotal`, `delivery`, `tip`, `payableTotal`…), `exact` (los mismos en string de 2 decimales), `settlement` (`SaleSettlement`), `warnings`, `lines[]` opcional (`LineDetail` con `tax?` y `extras[].tax?`). Solo si alguna línea trae `tax`: `taxIncluded`, `taxAdded`, `taxTotal`, `taxBase`, `taxSummary[] {code, kind, rate, base, tax, lines}` y, si aplica, `taxBorneByMerchant` (`:71-75`, `:195`, `:199-205`).

#### 14.4 Algoritmos y fórmulas

**Minor units en BigInt** (`M src/money.ts:7-25`):
- `decimal()` solo acepta `^\d+(\.\d+)?(e[+-]?\d+)?$`, sin separadores de miles ni signo, ≤ 100 caracteres y exponente ≤ 100.
- `quantize()` lleva el decimal a la escala pedida. Con `reject`, una fracción sobrante lanza error. Con `half-up` redondea: `q + (resto·2 ≥ divisor ? 1 : 0)`.
- `minor()` siempre usa `reject`: un monto con 3 decimales es error.

**`halfUp` del impuesto** (`M src/tax.ts:49`): `divHalfUp(num, den) = (2·num + den) / (2·den)` (división entera, operandos ≥ 0). Las tasas se escalan ×10⁴, así que 100 % = `1_000_000n` (`:24-26`).

**Impuesto de un neto `N`** (`lineTaxMinor`, `M src/tax.ts:52-63`):
- PERCENT incluido: `base = divHalfUp(N·10⁶, 10⁶ + r)`, `impuesto = N − base`. El total de la línea no cambia.
- PERCENT excluido: `base = N`, `impuesto = divHalfUp(N·r, 10⁶)`. El impuesto se suma al total.
- Tasa 0 o `N = 0`: impuesto 0.
- PER_UNIT: `impuesto = amountPerUnit × q`. Incluido: `base = N − impuesto`, y si el impuesto supera `N` lanza error. Excluido: `base = N` y el impuesto se suma.
- `N < 0` lanza error.

**`allocate` (mayor residuo)** (`M src/money.ts:54-65`): `out_i = ⌊b_i·a/Σb⌋`. El sobrante se reparte de a 1 centavo por residuo `b_i·a mod Σb` descendente, con empate por orden de entrada y sin superar `b_i`. Si el monto supera la suma de bases lanza error. El desempate por orden de entrada es MON-7 (P3): las devoluciones desempatan por `lineId`.

**Descuento global y monto elegible** (`M src/cart-totals.ts:130-149`):
- `eligible_línea = 0` si la línea es cortesía. Si no, `before − fixedTax`, donde `before = bruto − local + vat_legacy`.
- `fixedTax` = PER_UNIT **incluido** de la línea (si no es cortesía) + PER_UNIT incluido de los extras con impuesto propio (`:138`). **El impuesto por unidad nunca es descontable.**
- `requested` = `percentMinor(eligible, %)` o el monto (`:148`). `applied = min(eligible, requested)` (`:149`). El tope es silencioso: no hay aviso `DISCOUNT_CAPPED` (DSC-8, pendiente).
- `allocate` reparte `applied` entre líneas en proporción a su elegible (`:149`).

**Reparto dentro de la línea (tope por grupo con extras gravados aparte)** (`M src/cart-totals.ts:154-165`):
1. `merchandiseOff = min(bruto, descuento de la línea)`.
2. Grupo compartido = producto + extras sin `tax` propio; su tope es `sharedGross − sharedFixed` (el PER_UNIT incluido de la línea).
3. `sharedOff = min(merchandiseOff, tope)`. El descuento va **primero al producto** (`baseOff = min(base, sharedOff)`) y el resto a los extras compartidos por `allocate` según su bruto.
4. Lo que sobra va a los extras con impuesto propio, por `allocate` sobre `bruto − su PER_UNIT incluido`.

Corresponde a la regresión «semilla 26» (`M test/tax.test.mjs:186`; ver contexto del orquestador, lote 5). Sin extras con `tax` propio, el tope no cambia nada.

**Impuesto por línea** (`M src/cart-totals.ts:170-181`):
- Cada extra con `tax` propio se grava sobre su neto.
- El `tax` de la línea se aplica al `sharedNet` = producto neto + extras compartidos netos.
- Lo incluido se acumula en `taxIncluded` y lo excluido en `taxAdded`.
- `taxSummary` agrupa por `(code, kind, rateScaled)` (`:174-175`) y se ordena por código, tasa y tipo (`:200`).

**Cortesía y `taxBorneByMerchant` (D-14)** (`M src/cart-totals.ts:109`, `:140`, `:166-180`):
- La línea en cortesía tiene base de producto 0 y elegible 0.
- PERCENT: solo grava los extras cobrados (protegidos).
- PER_UNIT (bolsa regalada): el impuesto se **causa** (`perUnit × q`) con `borneByMerchant: true`. Suma a `taxTotal` y a `taxBorneByMerchant`, pero **no** a lo que paga el cliente (`:172`, `:195`, `:203`).
- Contablemente: Dr `OPERATING_EXPENSES` 5195 / Cr impuesto por pagar (`B accounting/domain/posting-rules.ts:38-43`, `:139`, `:164`). [SIN CONTADOR]: decisión D-14 del propietario.

**Totales** (`M src/cart-totals.ts:188-191`):
- `vat = vat_legacy + taxAdded`; `grand = bruto + vat − local`; `net = grand − applied`.
- `settlement = computeSaleSettlement(net, tip, delivery)`; `payable = net + posCharge + tip`.
- Invariante: `taxTotal = taxIncluded + taxAdded + taxBorneByMerchant` (`:195`).

**`computeLineTax`** (`M src/tax.ts:69-77`): `net` en bigint (minor) o en número/string (máx. 2 decimales). La cantidad pasa por `decimal()` antes de `Number`. Esa validación corrige RT-01-02: `''`, `null`, `false` y `[]` ya no dan cantidad 0 (`:71-74`).

**`computePersistedSaleTotals`** (`M src/persisted-sale.ts:68-85`):
- Reconstruye la venta con `pricingMode:'pos'` a partir de las líneas con su snapshot `tax` (`:48`).
- Exige `gross − off + taxAdded = net` en la cabecera (`:53`). Si no cuadra, lanza error.
- Marca `HEADER_GROSS/DISCOUNT/NET/TAX_MISMATCH`, `DISCOUNT_INTENT_UNAVAILABLE` y `LEGACY_HEADER_NOT_VERIFIED`. No repara nada.
- Recalcula el settlement con los `deliveryTerms` congelados (`:72-81`). `deliveryVerified` solo es true si la venta es válida y el domicilio queda `CLASSIFIED` (`:84`).

**Validaciones (entrada inválida → error)**, todas con `throw`:
- `M src/money.ts`: decimal inválido (`:8`, `:11`, `:13`); fracción con `reject` (`:22`); cantidad no decimal (`:29`); porcentaje > 100 (`:34`); negativo (`:42`); fuera del rango seguro o sin ida y vuelta por Float (`:47-49`); reparto mayor que la base (`:58`).
- `M src/tax.ts`: `tax` inválido (`:30-43`); tasa con más de 4 decimales o > 100 (`:38-39`); falta `amountPerUnit` (`:42`); neto negativo (`:53`); PER_UNIT incluido mayor que el neto (`:57`); cantidad inválida (`:72-74`).
- `M src/cart-totals.ts`: carrito no arreglo (`:93`); `pricingMode` o `fractionPolicy` inválidos (`:95-96`); `vat` o descuento local en `pos` (`:97`); id faltante o duplicado (`:102`); precio faltante en `pos` (`:106`); extras inválidos (`:120-121`); descuento local mayor que el bruto o que el neto sin PER_UNIT (`:132`, `:139`); tipo de descuento inválido (`:147`).
- `M src/persisted-sale.ts`: cabecera incompleta o inconsistente (`:41`, `:43`, `:53`); descuento legacy irrecuperable (`:24`).

**Excepciones conocidas: errores que no se lanzan**
- RT-01-01 (P2, **abierto**): con `half-up`, que el back usa (`B status_order/application/sale-pricing.ts:14`), un precio `'0.001'` × 1 se liquida en 0,00 (`M src/money.ts:23`).
- RT-01-03 (P3, abierto): el tope del 100 % se compara con `Number()` (`M src/money.ts:34`).
- DSC-8 (P3): el tope del descuento es silencioso.
- `cashRounding` puede devolver `payableMinor = 0` (`M src/cash-rounding.ts:31-44`). El back lo bloquea (§15.3).

#### 14.5 Ficha por función principal

| | `computeCartTotals` | `computeLineTax` | `computePersistedSaleTotals` | `cashRounding` | `computeSaleSettlement` |
|---|---|---|---|---|---|
| Recibe | carrito + opciones | neto, `LineTax`, cantidad | líneas vendidas (con `tax` de snapshot) + cabecera persistida | total y unidad en bigint | neto de mercancía, propina, cargo legacy, `deliveryTerms` |
| Devuelve | `CartTotals` (§14.3) | `{base, amount, baseMinor, amountMinor, exact}` | `{source, valid, issues, gross, discountAmount, netTotal, totals, calculated, settlement, deliveryVerified}` | `{payableMinor, roundingMinor ≤ 0, representable, lower, upper}` | `SaleSettlement` (`M src/delivery-settlement.ts:48-53`) |
| Garantiza | aritmética exacta; Σ líneas = totales; descuento ≤ elegible; PER_UNIT incluido no descontable; determinismo; no muta la entrada (RT-01: 130.300 casos, 0 discrepancias) | base + impuesto = neto (incluido); half-up a centavo | no lee el catálogo; detecta toda divergencia entre cabecera y detalle | redondeo **solo hacia abajo**; el total de la venta no cambia | `checkoutTotal = net + posCharge + tip`; domicilio legacy → `UNKNOWN` |
| No garantiza | resolución del impuesto (la hace el back); `DISCOUNT_CAPPED`; desempate independiente del orden (MON-7) | fecha ni vigencia de la tasa | corregir datos; validez fiscal | nunca 0 (lo hace el llamador) | clasificar un cargo legacy |
| Ejemplo | §15.5 caso 6 → 53.200 | `computeLineTax('11900', IVA19 incl, 1)` → 10.000 / 1.900 | venta del caso 7 → `valid`, `net` 47.880 | total 47.880 ($), unidad $50 → 47.850, −30 | net 108.000, tip 10.000 → 118.000 |
| Extremos | 5.000 líneas (~50–70 ms); MAX_SAFE; bolsa con 100 %; cortesía sin precio nominal → `COURTESY_ORIGINAL_UNKNOWN` | PER_UNIT incluido > neto → error | cabecera parcial → error; descuento irrecuperable → issue | total < unidad → 0 | modo y tarifa incompatibles → error |
| Consumidores | B `status_order/application/sale-pricing.ts:13`, `pos_print_core/application/sale-receipt-totals.ts:37`, `status_order/interfaces/graphql/resolvers/order.resolver.ts:468`; H `useSales/helpers/exact-merchandise.ts:20`; A `orders/create/receipt/financial-receipt.ts:76` | B `taxes/domain/tax-preview.ts:19`, `taxes/domain/delivery-tax.ts:35`; H `useTableSessions/taxes.ts:94`; A `product/tax/taxPreview.ts:88` | B `sale-pricing.ts:66`, `sales_reconciliation/application/reconciliation.ts:67-68` | B `cash_management/domain/services/cash-money.ts:31`, `payments/application/use-cases/register-sale-payment.ts:54`, `cash-operations.ts:79`; H `useCashManagement/checkout.ts:45,79` | interno de `computeCartTotals`; B `delivery/domain/services/delivery-policy.ts:31,58` (`calculateDeliveryDistribution`) |
| Pruebas | `M test/tax.test.mjs` (21 tests: `:16-219`), `test/properties.test.mjs:179,195` (10.000 semillas + D-14), `test/red-team-properties.test.mjs` (≈130.300 casos con `RT_FULL=1`) | `tax.test.mjs:145` | `tax.test.mjs:25,204` | B `cash_management/__tests__` (casos 11c/11e/11g de R03) | B `delivery/__tests__` |

#### 14.6 Historial de versiones y estado de 16.0.0

- En npm están publicadas 12.0.0, 13.0.0, 14.0.0 y 15.0.0 (`npm view exact-cart-totals versions`; `latest=15.0.0`).
- 15.1.0 solo existió en local (fixture de no regresión `M test/fixtures/expected-15.1.0.json`; `SPEC-IMPUESTOS.md` §1). Los commits de git no describen las versiones (`57011ed feat: enhance inventory…`).
- `M CHANGELOG.md` solo documenta 16.0.0 (`:3-21`): impuesto por línea, impuesto propio por extra, `computeLineTax`, `PersistedSaleHeader.taxAdded` y no regresión.
- **[HALLAZGO H-04-04]** `CHANGELOG.md:11` dice «Cortesía: … PER_UNIT = 0», pero el código causa el PER_UNIT a cargo del comercio (D-14, `M src/cart-totals.ts:166-180`). Faltan también las entradas de `taxBorneByMerchant` y de la validación de cantidad de `computeLineTax` (RT-01-02).

Estado de 16.0.0:
1. **No publicada.** `npm ci` falla con ETARGET en el back, pkg-hook y el admin (DEP-1..4, P0).
2. **Sin commitear.** `git status` muestra `src/tax.ts`, `CHANGELOG.md` y los tests como añadidos o modificados (DEP-5).
3. **Enlazada.** Back y pkg-hook declaran `"exact-cart-totals": "16.0.0"` (`front-back-server/package.json:30`, `pkg-hook/package.json:4`) y resuelven por symlink a la copia local. Para propagar cambios hay que correr `npm run build` en el motor y en pkg-hook.
4. **Alias en el admin.** `package.json:81` declara 16.0.0, pero en `node_modules` hay una copia real 15.0.0. Se fuerza la copia de pkg-hook con:
   - `front-admin-storev2/next.config.mjs:33-41,138-139` (`exactCartTotalsDir`);
   - `jest.config.ts:16-17`;
   - `tsconfig.json:28-29`.

   El alias solo funciona con `npm link`.
5. Para retirar los alias hay que publicar 16.0.0, regenerar los locks y borrar los alias. Está pendiente de autorización del propietario (contexto del orquestador, «Autorizaciones»). Bloquea R9.07.

### 15. Flujo matemático de una venta

#### 15.1 Orden real (camino `registerSalesStore`)

`B status_order/application/register-sale/register-sale.usecase.ts`:

| # | Paso | Qué ocurre | Ref. |
|---|---|---|---|
| 1 | Validar propina | Finita, ≥ 0, máx. 2 decimales | `:122-124` |
| 2 | Cuenta de mesa | Sin cortesías ni descuentos | `:128-135` |
| 3 | Autoridad de descuento (D-12) | `orders.approve` o tope `maxDiscountPercent` (default 10) | `:162-170`, `:296-298` |
| 4 | Fecha fiscal y perfil | `taxAt = new Date()`; `loadProfile(taxAt)` (versión vigente, §21) | `:223-224` |
| 5 | Precio | Precio del **catálogo bloqueado**, nunca el del cliente; cortesía → `priceProduct = 0` y `ProPrice` = nominal | `:232`, `:249`, `:276-278` |
| 6 | Cantidad | Entera (`positiveQuantity`); decimal bloqueado (R5.06) | `:445`; checklist R5.06 |
| 7 | Extras | Precio del catálogo × cantidad; **heredan el impuesto de la línea** (no se envía `tax` por extra) | `:230-231`, `:250`, `:263-266` |
| 8 | Opcionales y subopcionales | Sin precio: se guardan y no entran al cálculo (PRD-4) | `:281-286` |
| 9 | Impuesto de la línea | `resolveLineTax`; sin código → NO_GRAVADO `UNCLASSIFIED` (D-13) | `:235-243` |
| 10 | Motor | `computeCartTotals(pos, half-up, globalDiscount, delivery, deliveryTerms, tip)` | `:290-294` → `sale-pricing.ts:13-16` |
| 11 | Afirmación del cliente | `totalProductsPrice` del cliente debe igualar `netTotal` (`pricing.mismatch`) | `sale-pricing.ts:19-20` |
| 12 | Tope de propina | `tip ≤ netTotal` | `:301-303` |
| 13 | Cabecera fiscal | `taxEngineVersion=1`, `taxIncludedTotal`, `taxAddedTotal` | `:306`, `:421-428` |
| 14 | Domicilio propio | `resolveDeliveryTax` → `taxDeliveryTotal/Code` | `:310-321` |
| 15 | Snapshot por línea | `product_models_sold.tax*` + familia/DIAN, `eaId` y `taxSource` | `:322`, `:584` |
| 16 | Verificación antes del commit | `assertSoldRows` + `verifySalePricing` (`computePersistedSaleTotals`) | `:325-326`; `sale-pricing.ts:39-70` |
| 17 | `sale_tax_lines` | `taxSummary` + domicilio fusionado + `eaId` por fila | `:371` |
| 18 | Pago y asiento | `recordPayment` (un medio) o `recordSplitPayments`, asiento único | `:391-392`; `B payments/application/use-cases/register-sale-payment.ts:27-49` |

```mermaid
flowchart TD
  A["Línea: precio de catálogo × cantidad entera"] --> B["+ extras (precio × cantidad)<br/>opcionales sin precio"]
  B --> C["Bruto de línea"]
  C --> D{"¿Cortesía?"}
  D -- sí --> D1["producto = 0; elegible = 0<br/>PER_UNIT causado a cargo del comercio (D-14)"]
  D -- no --> E["Elegible = bruto − PER_UNIT incluido"]
  E --> F["Descuento global: %·Σelegible o monto<br/>applied = min(elegible, pedido)"]
  F --> G["allocate por mayor residuo entre líneas<br/>dentro de la línea: producto → extras"]
  G --> H["Neto de línea N"]
  D1 --> H
  H --> I{"tax.kind / included"}
  I -- "PERCENT incluido" --> I1["base = round(N/(1+t)); imp = N − base"]
  I -- "PERCENT excluido" --> I2["base = N; imp = round(N·t); se suma"]
  I -- "PER_UNIT" --> I3["imp = valor × q; incluido: base = N − imp"]
  I1 & I2 & I3 --> J["taxSummary por (código, tipo, tasa)"]
  J --> K["netTotal = Σ N + taxAdded"]
  K --> L["+ posCharge domicilio (propio o recaudado)<br/>+ propina (fuera de base)"]
  L --> M["checkoutTotal = payableTotal"]
  M --> N{"Medio"}
  N -- efectivo --> N1["physicalTotal: REJECT o DOWN $50<br/>nunca 0"]
  N -- tarjeta/transferencia --> N2["referencia obligatoria"]
  N1 --> O["cambio = recibido − físico; delta → 5395"]
  N2 --> P["persistir: cabecera, product_models_sold, sale_tax_lines, sale_payments, asiento"]
  O --> P
```

#### 15.2 Qué se puede descontar y qué no

| Componente | ¿Reduce la base descontable? | Fuente |
|---|---|---|
| Precio de producto y extras cobrados | Sí | `M src/cart-totals.ts:140` |
| Impuesto PERCENT incluido | Sí, implícitamente: se descuenta el precio final y el impuesto se recalcula sobre el neto (equivale a descontar la base, art. 454 ET) | `cart-totals.ts:178-180`; R03 DSC-1 |
| Impuesto PERCENT excluido | No: se calcula después, sobre el neto | `cart-totals.ts:133-135` |
| PER_UNIT incluido (bolsa) | **No** | `cart-totals.ts:137-140`, `:159-163` |
| Línea en cortesía | No (elegible 0) | `cart-totals.ts:140` |
| Propina | No: va fuera del motor de mercancía | `cart-totals.ts:189-190` |
| Domicilio | No: se suma después del neto | `cart-totals.ts:190` |
| Descuento por línea en POS | No existe: el motor lo rechaza | `cart-totals.ts:97`, `:131` |
| Descuento condicionado (pronto pago) | No se modela; todo descuento reduce la base | DSC-4, P2 |

Base legal: art. 454 ET, descuentos incondicionados que constan en el documento (VALIDADO-OFICIAL para IVA; `docs/audits/research/01-legal.md:92-97`). **Para INC está PENDIENTE DE VALIDACIÓN LEGAL** (`01-legal.md:97`). Se aplica la misma regla [SIN CONTADOR].

#### 15.3 Total fiscal, comercial y cobrable; efectivo, liquidado, pago y cambio

| Concepto | Definición | Persistido en |
|---|---|---|
| Bruto de mercancía | Σ precio×q + extras (sin impuesto excluido) | `orders_statuses.totalProductsPrice` |
| Descuento | local + global aplicado | `discountAmount`, `discountType/Value`, `discountAppliedBy` |
| Neto de mercancía (comercial) | bruto − descuento + `taxAdded` | `netTotal` |
| Base gravable | Σ bases de las líneas con snapshot (con R5.09 incluye NO_GRAVADO) | `sale_tax_lines.base` |
| Impuesto incluido / excluido | Σ por tipo | `taxIncludedTotal` / `taxAddedTotal` |
| Impuesto del domicilio | Parte del ingreso por domicilio propio | `taxDeliveryTotal`, `taxDeliveryCode` |
| Total fiscal del documento | base + impuestos (mercancía + domicilio propio); la propina se excluye | `sale_tax_lines` |
| Total cobrable | `netTotal + posCharge + tip` | `settlement.checkoutTotal` |
| Liquidado (efectivo físico) | `physicalTotal` ≤ cobrable | `sale_payments.settlementAmountMinor` |
| Delta de redondeo | físico − cobrable (≤ 0) | `roundingDeltaMinor` → Dr 5395 |
| Cambio | recibido − físico | `cashChangeMinor`, `orders_statuses.change` |

Reglas de efectivo:
- `B cash_management/domain/services/cash-money.ts:27-42`.
- `B payments/application/use-cases/register-sale-payment.ts:52-56`.
- `M src/cash-rounding.ts`.

Detalle:
- Unidad `DEFAULT_POLICY.unitMinor = '5000'` ($50), regla `REJECT` (`cash-money.ts:28`). Denominaciones de $50 a $100.000 (`:19`).
- Total no representable con REJECT → `CASH_NOT_REPRESENTABLE` (`:32`).
- `DOWN` solo con consentimiento por venta (`input.cashRoundDown === true`) y si el total no es representable (`register-sale-payment.ts:54`). La regla aplicada queda en `policySnapshot` (`:57`).
- `CASH_ROUNDING_TO_ZERO` si el físico quedaría en 0 (`cash-money.ts:34`). El front también lo bloquea (H `useCashManagement/checkout.ts:45-81`).
- El recibido debe ser múltiplo de la unidad (`cash-money.ts:39`) y ≥ físico (`:40`).
- El cambio debe coincidir con `expectedChange` y con la cabecera, y la caja debe tener el saldo esperado (`register-sale-payment.ts:55`).
- Tarjeta y transferencia exigen referencia (`register-sale-payment.ts:13`, `:24`; D-10).
- Pago mixto: 2–4 medios, máximo un efectivo; el redondeo solo afecta al tramo en efectivo (`:39-49`). Está deshabilitado en la UI (SPLIT_PAYMENTS).
- El ingreso y el impuesto se registran por el cobrable completo. La diferencia va a Dr `CASH_ROUNDING` 5395 (`B accounting/domain/posting-rules.ts:160`) y se revierte en la devolución (`:217`).
- **Abierto PAY-13**: el front rechaza una sesión configurada en `DOWN` (`H useCashManagement/checkout.ts:75`). Solo funciona el consentimiento por venta sobre una sesión REJECT.
- Respaldo legal del redondeo del total: **PENDIENTE** (`01-legal.md:342`, §5.5) [SIN CONTADOR].

Domicilio:
- Modos del settlement: `M src/delivery-settlement.ts:16-21`.
- Impuesto del domicilio propio: `B taxes/domain/delivery-tax.ts:23-38` (§16, R9).
- Con `taxEnabled && deliveryTaxable` (`deliveryTaxable` vale **true** por defecto, `B taxes/domain/tax-profile.ts:104`), solo el `deliveryRevenue` propio se grava, siempre como incluido, con el código por defecto **de la tienda** (`delivery-tax.ts:33`). El domicilio de terceros nunca se grava.
- Se fusiona en `sale_tax_lines` con `lines = 0` (`:45-55`).
- Asiento: Cr DELIVERY_REVENUE por la base + Cr impuesto (`posting-rules.ts:131-132`, `:167`).
- Domicilio sin términos (legacy) → `UNKNOWN` → `UNCLASSIFIED_CHARGES` (`posting-rules.ts:170`).

Propina:
- Fuera de la base y fuera del ingreso propio: Cr `TIPS_PAYABLE` 2380 (`posting-rules.ts:166`; `chart.ts:65`). La investigación sugería 2815 (`01-legal.md:262`); la cuenta está PENDIENTE del contador (SPEC §42.9) [SIN CONTADOR].
- No se reembolsa en devoluciones (D-3).

#### 15.4 Diagrama de persistencia

```mermaid
sequenceDiagram
  participant POS as POS (hook)
  participant R as registerSalesStore
  participant T as taxes (resolve/profile)
  participant E as exact-cart-totals
  participant DB as BD (una transacción)
  POS->>R: líneas (lista blanca), descuento, tip, delivery, totalProductsPrice, pago
  R->>T: loadProfile(taxAt) y resolveLineTax por línea
  R->>DB: lock del producto, descontar stock, crear líneas y extras
  R->>E: computeCartTotals(pos)
  E-->>R: totals (exact, taxSummary, settlement)
  R->>R: asserts (netTotal del cliente, tope de propina, checkoutTotal)
  R->>DB: product_models_sold.tax* (snapshot), cabecera tax*
  R->>E: computePersistedSaleTotals (verificación)
  R->>DB: sale_tax_lines (+ domicilio, eaId)
  R->>DB: sale_payments + cash_movements + asiento (Dr caja / Cr 4135 base, 2408/2495, 2380, 5395)
```

#### 15.5 Ejemplos numéricos independientes

Fórmula: incluido `base = round½↑(N / (1 + t))`, `imp = N − base`.

**Caso 6 (AUDIT-BRIEF §24.6), sin descuento.**

| Línea | Neto N | Cálculo | Base | Impuesto |
|---|---|---|---|---|
| Servicio restaurante INC 8 % | 10.800 | 10.800 / 1,08 | 10.000 | 800 |
| IVA 19 % | 11.900 | 11.900 / 1,19 | 10.000 | 1.900 |
| IVA 5 % | 10.500 | 10.500 / 1,05 | 10.000 | 500 |
| Excluido | 10.000 | tasa 0 | 10.000 | 0 |
| Exento | 10.000 | tasa 0 (código 01) | 10.000 | 0 |
| **Total** | **53.200** | | **50.000** | **3.200** |

Comprobación: 50.000 + 3.200 = 53.200. El excluido y el exento salen en filas distintas de `taxSummary` porque tienen códigos distintos.

**Caso 7: caso 6 con descuento global incondicionado del 10 %.**
- Elegible = 53.200 (sin PER_UNIT ni cortesías). Descuento = 53.200 × 0,10 = **5.320**.
- `allocate`: `⌊b_i × 5.320 / 53.200⌋` = 1.080 / 1.190 / 1.050 / 1.000 / 1.000. Suman 5.320, sin residuo.

| Línea | N = bruto − desc. | Base | Impuesto |
|---|---|---|---|
| INC 8 | 10.800 − 1.080 = 9.720 | 9.720 / 1,08 = 9.000 | 720 |
| IVA 19 | 11.900 − 1.190 = 10.710 | 9.000 | 1.710 |
| IVA 5 | 10.500 − 1.050 = 9.450 | 9.000 | 450 |
| Excluido | 9.000 | 9.000 | 0 |
| Exento | 9.000 | 9.000 | 0 |
| **Total** | **47.880** | **45.000** | **2.880** |

**Caso 8: devolución de la línea IVA 19 del caso 7.** Se revierte base 9.000 + IVA 1.710 = 10.710, con la tarifa del snapshot (art. 484). Neto restante: 47.880 − 10.710 = **37.170**.

**Bolsa (INC_BOLSA, PER_UNIT incluido, 73).** Carrito: producto IVA19 incluido 11.900 + 1 bolsa a $100, descuento global del 10 %.
- Elegible = 11.900 + (100 − 73) = 11.927. Descuento = 1.192,70.
- Reparto: producto 1.192,70 × 11.900 / 11.927 = 1.190,00; bolsa 1.192,70 × 27 / 11.927 = 2,70.
- Producto: N = 10.710 → base 9.000, IVA 1.710.
- Bolsa: N = 100 − 2,70 = 97,30 → impuesto 73, base 24,30.
- Total = 10.710 + 97,30 = **10.807,30**. Coincide con RT-03 B3.

Variantes de la bolsa:
- Descuento del 100 %: total 73 (la bolsa no se descuenta).
- Bolsa en cortesía: el cliente paga 0 y `taxBorneByMerchant` = 73 (Dr 5195 / Cr 2495).
- Bolsa como extra: **no soportada**. Se grava con el impuesto de la línea (RT-03-03, bloqueado por R5.05).

**Propina + domicilio.** Restaurante INC, consumo 108.000 incluido, domicilio propio 5.000 (modo MERCHANT), propina 10.000.
- Mercancía: 108.000 / 1,08 → base 100.000, INC 8.000.
- Domicilio: 5.000 / 1,08 = 4.629,6296… → **4.629,63**; INC 370,37.
- `sale_tax_lines` INC_8: base 104.629,63, impuesto 8.370,37. Cabecera: `taxIncludedTotal` 8.000 y `taxDeliveryTotal` 370,37.
- Cobrable = 108.000 + 5.000 + 10.000 = **123.000**. Ingreso propio = 100.000 + 4.629,63. Cr 2380 10.000.
- Sin domicilio (caso 9): cobrable 118.000, base 100.000, INC 8.000, propina 10.000.

**Redondeo de efectivo (unidad $50).**

| Cobrable | Resto mod 50 | REJECT | DOWN (con consentimiento) |
|---|---|---|---|
| 47.880 | 30 | `CASH_NOT_REPRESENTABLE` | físico 47.850; delta −30 (Dr 5395); recibe 50.000 → cambio 2.150 |
| 53.237 | 37 | rechazo | 53.200; −37; recibe 60.000 → 6.800 |
| 49 | 49 | rechazo | 0 → `CASH_ROUNDING_TO_ZERO` |
| 50 | 0 | 50 | 50 |
| 1.051 | 1 | rechazo | 1.050; −1 |

La base y los impuestos no cambian: se declaran sobre 47.880.

**Línea frente a documento.**
- 7 líneas de 990 con IVA19 incluido: 990 / 1,19 = 831,93 → 158,07 × 7 = **1.106,49**.
- Por documento: 6.930 / 1,19 = 5.823,53 → **1.106,47**.
- Diferencia de 0,02. Cabe en la tolerancia de ±$5 del validador DIAN (`01-legal.md:241`). El motor calcula por línea (SPEC §13).

#### 15.6 Invariantes monetarias

Verificadas con propiedades (R01 §3; `M test/properties.test.mjs`; `test/red-team-properties.test.mjs`):
1. `netTotal = subtotal − descuento + taxAdded`; `payable = netTotal + posCharge + tip`.
2. Σ `netTotal` de líneas = `netTotal`; Σ por tienda = total.
3. `productNet + extraNet = subtotal − descuento`.
4. Σ `taxSummary.tax = taxTotal`; Σ `taxSummary.base = taxBase`; `taxTotal = taxIncluded + taxAdded + taxBorneByMerchant`.
5. Descuento ≤ elegible, global y por línea. El PER_UNIT incluido nunca se descuenta.
6. En incluido, base + impuesto = neto de la línea: el precio exhibido no se desvía.
7. Ningún número no finito. Número público = `exact`; `formatMinor(minor(exact)) = exact`.
8. Determinismo bit a bit. El motor no muta la entrada.
9. Cabecera persistida: `gross − off + taxAdded = net` (`M src/persisted-sale.ts:53`).
10. Efectivo: `físico ≤ cobrable`, `físico > 0` si cobrable > 0, `cambio = recibido − físico`. El redondeo no altera base ni impuesto.
11. Devoluciones: Σ parciales = devolución total (pisos acumulados, `B sales_refunds/domain/refund-math.ts:52-62`). PER_UNIT por unidad (`:64-78`, RT-03-07 corregido).
12. No es invariante: `netTotal` independiente del orden de las líneas. Cambió en 2 de 10.000 permutaciones por el desempate del residuo (MON-7, documentado).

## Parte VI — Motor tributario y cumplimiento legal colombiano

### 16. Investigación normativa

Fuente única: `docs/audits/research/01-legal.md` (fecha de corte 2026-12-01). Esta parte no añade normas. **VALIDADO-OFICIAL** = texto leído en la fuente oficial. **PENDIENTE** = extracto, fuente secundaria o no leído (`01-legal.md:19`).

#### 16.1 Fuentes leídas

| Fuente | Enlace | Fecha / vigencia indicada | Nota |
|---|---|---|---|
| Estatuto Tributario, compilación DIAN | https://normograma.dian.gov.co/dian/compilacion/docs/estatuto_tributario.htm | Incluye DL 240/2026 y Ley 2615/2026 (29-jul-2026); al día al menos hasta ago-2026 | «Última actualización» vacía (`01-legal.md:9`) |
| Res. Única DIAN 000227/2025 (compila la 165/2023, la 202/2025 y modificaciones de 2026) | https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0227_2025.htm | 23-sep-2025; modificaciones 2026 (Res. 3, 4, 8, 11, 12, 13, 21, 33) | `:10` |
| Anexo Técnico DEE v1.0 | https://www.dian.gov.co/impuestos/factura-electronica/Documents/Anexo-Tecnico-Documento-Equivalente-Electronico-V1-0-final.pdf | Versión vigente adoptada | Tributos, redondeo, CUDE-SHA384 (`:11`) |
| Res. DIAN 000247/2025 (IBUA 2026) | https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0247_2025.htm | 2026 | `:12` |
| Ley 1480/2011 | https://normograma.dian.gov.co/dian/compilacion/docs/ley_1480_2011.htm | Vigente | `:13` |
| Oficios DIAN 904106/2022, 900727/2022 y 2575/2025 | normograma DIAN (sin URL individual) | — | `:14` |
| Corte Constitucional C-079/2026 | https://www.corteconstitucional.gov.co/relatoria/2026/C-079-26.htm | 15-abr-2026 | `:15` |
| Circular DIAN 000005 del 16-12-2025 (bolsa $73) | https://www.dian.gov.co/normatividad/Normatividad/Circular%20000005%20de%2016-12-2025.pdf | 2026 | **No se abrió el PDF** (`:140`, `:148`) |
| secretariasenado.gov.co / funcionpublica.gov.co | — | — | Rechazaron la conexión; Ley 1935 solo por extractos (`:16-17`) |

UVT 2026: $52.374 (Res. DIAN 000238/2025, citada en la 000247/2025). 3.500 UVT = $183.309.000; 5 UVT = $261.870 (`01-legal.md:80`, `:197`).

#### 16.2 Reglas, estado e implementación

| Regla (01-legal) | Contenido | Estado legal | Cómo lo implementa Venty | Etiqueta |
|---|---|---|---|---|
| R1 arts. 420, 421, 429 ET | Retiros y autoconsumo se consideran venta; las cortesías de bienes gravados causan IVA | VALIDADO; base del retiro (art. 458) PENDIENTE; cortesía bajo INC PENDIENTE (`:25-35`) | Cortesía PERCENT → impuesto 0; solo PER_UNIT se causa (D-14) | [SIN CONTADOR] (R5.08 pendiente; DSC-10) |
| R2 arts. 424, 426 | Excluidos; restaurante = servicio excluido de IVA y sujeto a INC; parágrafo: la franquicia queda en IVA | VALIDADO (`:37-47`) | `IVA_EXCLUIDO`; CIIU división 56 → INC_8; franquicia → IVA_19 | [CONFIRMADO] la norma; mapeo por división [INTERPRETACIÓN] |
| R3 arts. 468, 468-1 | 19 % general; 5 % lista cerrada | VALIDADO (`:49-57`) | `IVA_19`, `IVA_5`; clasificar por partida lo hace el comercio | [CONFIRMADO] |
| R4 art. 477 | Exento 0 % con derecho a devolución (productores) | VALIDADO; reventa por minorista PENDIENTE (`:59-66`) | `IVA_EXENTO` código 01, `deductible:true` | Reventa [SIN CONTADOR] |
| R5 art. 437 par. 3 | No responsable de IVA: persona natural con 6 condiciones | VALIDADO (`:68-82`) | Régimen `NO_RESPONSABLE_IVA` → familia IVA = NO_GRAVADO; rechazado para JURIDICA al registrar | [CONFIRMADO]; falta validarlo al editar ([HALLAZGO H-04-01]) |
| R6 arts. 429, 484 | Causación; devolución con la tarifa original en el período de la devolución | VALIDADO (`:84-89`) | Snapshot + devolución con snapshot; reporte por `confirmedAt` | [CONFIRMADO] |
| R7 arts. 447, 454 | Base = valor total, incluidos acarreos; descuentos incondicionados fuera | VALIDADO IVA; INC PENDIENTE (`:91-97`) | Descuento reduce la base en IVA y también en INC | INC [SIN CONTADOR] |
| R8 art. 512-1 | INC: expendio de comidas; no aplica a franquicias; no descontable | VALIDADO (`:99-110`) | `INC_8 deductible:false` | [CONFIRMADO] |
| R9 arts. 512-9, 512-11, 512-12 | Base = precio total de consumo; propina fuera; domicilio dentro (Oficio 904106/2022); 8 % incluido en el precio | VALIDADO 512-9 y oficio; 512-8, 512-10 y 512-11 desde copia secundaria (`:112-124`) | INC_8 incluido; propina fuera; domicilio propio gravado | [CONFIRMADO] |
| R10 art. 512-13 | No responsable de INC: solo persona natural, < 3.500 UVT del año anterior, 1 establecimiento; la exoneración SIMPLE fue solo para 2022 | VALIDADO (`:126-137`) | `incResponsible=false` → NO_GRAVADO (D-11) | Falta validar persona natural ([HALLAZGO H-04-01]) |
| R11 art. 512-15 | INC bolsa: $73 en 2026, responsable el del régimen de IVA; constan número de bolsas y valor | Texto VALIDADO; tarifa sin abrir el PDF (`:139-149`) | `INC_BOLSA` PER_UNIT 73 desde 2026-01-01 | Tarifa [SIN CONTADOR]; reverificar |
| R12 arts. 907, 908, 915 | SIMPLE integra el INC; el restaurante SIMPLE **sí** discrimina el INC | VALIDADO (`:151-158`) | `REGIMEN_SIMPLE` se trata igual que responsable | [CONFIRMADO] |
| R13/R14 arts. 513-1..13 | IBUA/ICUI a cargo del productor o importador; para el minorista son costo | VALIDADO; exequibilidad por extractos (`:160-191`) | No están en el catálogo (el minorista no recauda); productor no soportado | [CONFIRMADO] para minorista |
| R15 Res. 227/2025; art. 616-1 par. 2 | DEE tiquete POS obligatorio para todos desde 1-jul-2024; contenido mínimo; notas de ajuste; contingencia 48 h; tensión con el tope de 5 UVT | VALIDADO (`:193-236`) | **No implementado** (P0 DIAN-1..4) | — |
| R16 DUR 1625 art. 1.3.1.1.1; anexo técnico | IVA aproximable a $10 (facultativo); tolerancia ±$5; validador half-even | VALIDADO vía cita del anexo (`:238-246`) | half-up por línea a centavo; sin aproximación a $10 | [INTERPRETACIÓN] documentada |
| R17 Ley 1480 art. 26 | Precio exhibido con impuestos; se paga el anunciado | VALIDADO (`:248-253`) | `included` por defecto true | [CONFIRMADO] |
| R18 Ley 1935/2018 | Propina voluntaria, sugerida ≤ 10 %, no es salario | **PENDIENTE** (extractos) (`:255-264`) | `tip` voluntario; sugerencia R6.05 pendiente | Ley 1935 [SIN CONTADOR]; propina en IVA de franquicia PENDIENTE |
| R19 arts. 437-1, 437-2, 871 | ReteIVA 15 % con tarjeta; GMF | VALIDADO; retefuente y reteICA PENDIENTE (`:266-272`) | No modelado (PAY-7) | — |
| R21 Decretos 2420/2015 y 2483/2019; PUC | Marco contable | **PENDIENTE** (`:279-282`) | PUC de referencia (2408, 2495, 2380, 4135, 4175, 5195, 5395) editable con conceptos protegidos | [SIN CONTADOR] |

#### 16.3 Reformas y vigencia (`01-legal.md:286-296`)

- DL 1390/2025 y 1474/2025: inexequibles (C-075/2026, C-079/2026). Rigieron del 30-dic-2025 al 28-ene-2026. Revisar las ventas de ese lapso si se tocaron tarifas (decisión 11).
- DL 240/2026: solo 2026; no afecta comercio ni restaurantes.
- PL 477/2026C y 328/2026S, PL 454/2026 (IVA 5 % a restaurantes en lugar del INC), PL 004/2026: **sin efecto jurídico al corte**, conocidos solo por prensa. `IVA_5` lleva el comentario «la reforma eliminaría el 5 % en 2028» (`B taxes/domain/tax-catalog.ts:55`), sin `validTo`.

#### 16.4 Interpretación adoptada y excepciones

- CIIU 56xx → servicio de restaurante con INC. Cualquier otro CIIU válido → comercio con IVA 19 % (`B taxes/domain/activity-from-ciiu.ts:13-17`). [INTERPRETACIÓN]: es heurístico. La panadería (1081) cae en IVA aunque el art. 426 la trate como INC (NO APTA).
- La no responsabilidad de IVA no quita el INC (`B taxes/domain/tax-profile.ts:50-54`), salvo `incResponsible=false` (D-11).
- D-7, franquicia + no responsable de IVA → NO_GRAVADO (`tax-profile.ts:49`). **La tomó un agente; falta confirmarla.**
- D-9/D-13: sin clasificación → NO_GRAVADO marcado `UNCLASSIFIED`, no IVA 19 % (`B status_order/application/register-sale/register-sale.usecase.ts:238-242`).
- Domicilio propio gravado con el default de la tienda, siempre incluido (TAX-H5). [INTERPRETACIÓN]: el oficio habla del INC. Para el IVA de comercio se apoya en el art. 447 (acarreos). Ver [HALLAZGO H-04-06].
- Redondeo fiscal: half-up por línea. Se descartó la aproximación a $10 (`TAREAS.md`; SPEC §13).

#### 16.5 Validaciones pendientes y re-verificación antes de producción

Decisiones para contador o abogado (`01-legal.md:352-366`; SPEC §42):
1. INC y descuentos.
2. Cortesías bajo INC y base del retiro.
3. Comercio mixto y caso 13.
4. Tope de 5 UVT.
5. Redondeo del total en efectivo.
6. Propina en franquicias con IVA.
7. Retenciones con tarjeta.
8. Minorista que revende exentos.
9. Cuentas PUC (INC 2495; propina 2380 frente a 2815; bolsa 249510, D-5).
10. Grupo NIIF.
11. Ventas bajo el DL 1474.
12. Reformas en trámite.
13. Licores y cigarrillos.
14. Viabilidad de operar con un facturador externo.

Decisiones abiertas del orquestador: D-5, D-6 (domicilio como ingreso operacional), D-7, D-16 (¿revertir el INC asumido al devolver una bolsa regalada?), D-17.

Re-verificar en la fuente antes de producción (`01-legal.md:370-379`):
- texto oficial de la Ley 1935/2018;
- PDF de la Circular DIAN 000005/2025 ($73);
- resolutivos C-435/2023, C-006/2026, C-020/2026 y C-503/2023;
- ET art. 458;
- retenciones del DUR 1625;
- Decretos 2420 y 2483;
- Leyes 223/1995 y 1816/2016;
- estado en la Gaceta del PL 477 y del PL 454;
- UVT 2027 y tarifa de la bolsa 2027: cerrar la versión con `validTo` y abrir una nueva antes del 1-ene-2027.

### 17. Catálogo de impuestos (`B taxes/domain/tax-catalog.ts`)

Catálogo en código, cerrado (7 códigos, `:10-18`). La vigencia va en fecha civil de Bogotá, UTC−5 fijo, inclusiva en ambos extremos (`:86-98`; RT-03 §3: `validTo` inclusivo hasta las 23:59:59.999). Una tarifa nueva se agrega cerrando la anterior; nunca se edita una vigente (`:4-7`).

| Código interno | Nombre (`label`) | Familia | DIAN | Tarifa | Base | Tipo | Vigencia | Responsabilidad | Soporte en Venty |
|---|---|---|---|---|---|---|---|---|---|
| `IVA_19` | IVA 19% | IVA | 01 | 19 % | Neto tras descuento (art. 447/454) | PERCENT | 2017-01-01 → | Responsable de IVA; franquicia de restaurante | Completo; descontable (`:50-53`) |
| `IVA_5` | IVA 5% | IVA | 01 | 5 % | Igual | PERCENT | 2017-01-01 → (sin cierre) | Responsable; bien del 468-1 | Completo (`:54-58`) |
| `IVA_EXENTO` | IVA exento (0%) | IVA | 01 | 0 % | Base exenta | PERCENT | 2000-01-01 → | Responsable | Fila propia; `deductible:true` (`:59-62`) |
| `IVA_EXCLUIDO` | Excluido de IVA | IVA | — (null) | 0 | Importe excluido | PERCENT | 2000-01-01 → | — | Fila propia (`:63-66`) |
| `INC_8` | Impuesto al consumo 8% | INC | 04 | 8 % | Precio total de consumo; propina fuera; domicilio dentro | PERCENT | 2013-01-01 → | Responsable de INC (`incResponsible`) | Completo; no descontable (`:67-70`) |
| `NO_GRAVADO` | No gravado | NONE | — | 0 | Importe | PERCENT | 2000-01-01 → | No responsable / sin clasificar | Fila propia; `taxSource` UNCLASSIFIED la distingue (`:71-74`) |
| `INC_BOLSA` | Impuesto a la bolsa plástica | INC | 22 | $73/unidad | Por unidad | PER_UNIT | **2026-01-01 →** | Responsable de IVA | Línea propia; no como extra (`:75-78`) |

Por código:
- **IVA_19 / IVA_5.**
  - Porcentuales. Incluido o excluido según producto → tienda → true.
  - Descontables para el comprador responsable. El POS no maneja IVA descontable de compras (INV-1, NO IMPLEMENTADO).
  - Conviven con INC en un mismo carrito solo si el comercio tiene ambas actividades (`01-legal.md:336`; §20).
  - Ejemplo: 119.000 → 100.000 / 19.000. Excluido: 100.000 − 10 % = 90.000 + 17.100 = 107.100.
- **IVA_EXENTO.**
  - 0 % con código 01: «no debe usarse como excluido» (`01-legal.md:64`).
  - Si la tienda es `NO_RESPONSABLE_IVA` pasa a NO_GRAVADO, porque es de familia IVA (`B taxes/domain/resolve-line-tax.ts:99`). [INTERPRETACIÓN] coherente con R5.
- **IVA_EXCLUIDO.**
  - Sin tributo. También se baja a NO_GRAVADO con no responsable: sin efecto monetario, pero cambia la fila del reporte.
  - La UI del admin solo lo ofrece entre los IVA de un restaurante (`A product/tax/taxPreview.ts:189-196`).
- **INC_8.**
  - Por defecto en la división 56. No descontable.
  - Con descuento: 9.720 → 9.000 / 720 (§15.5). Aplicar el descuento a la base del INC es [SIN CONTADOR].
- **NO_GRAVADO.** Familia NONE: el asiento no la acepta con un monto > 0 (`B accounting/domain/posting-rules.ts:58-60`). Con tasa 0 nunca tiene monto.
- **INC_BOLSA.**
  - Monto fijo × cantidad. Nunca es descontable (§15.2).
  - En cortesía se causa a cargo del comercio (D-14).
  - Devolución por unidad (RT-03-07 corregido).
  - Reporte: familia BOLSA aparte, que concilia con 2495 junto al INC (RT-03 §4).
  - Responsable = régimen de IVA. Con `NO_RESPONSABLE_IVA` el código **no** se baja a NO_GRAVADO, porque es de familia INC (`resolve-line-tax.ts:99`). [INTERPRETACIÓN] / [SIN CONTADOR]: según `01-legal.md:142` el responsable del INC de bolsa es quien está en el régimen de IVA.

No implementado:
- IBUA (34) e ICUI (35) para productor (R4.11).
- Licores y cigarrillos departamentales (02/08/32).
- ICA y reteICA, retefuente y reteIVA (03/05/06/07).
- INC de otros bienes (512-3 a 512-5).
- INC de telefonía.
- Impuestos personalizados (PRF-5).
- Catálogo administrable en BD (PRF-4).
- Catálogo por país (solo CO, R4.08).

Lectura del catálogo:
- POS: `taxCategories` con la tasa vigente hoy (`B taxes/interfaces/graphql/resolvers/taxes.resolver.ts:65`, `:96`).
- Hook: lista `TAX_CODES` duplicada en `H useTaxes/helpers.ts:2` (PRD-16).
- Diagnóstico `tax:diagnostics` (`B taxes/infrastructure/tax-diagnostics.ts`).

### 18. Perfil tributario del comercio

#### 18.1 Onboarding

`newRegisterStore` pide (`StoreLegalInput`, `B merchant_legal/domain/entities/store-legal-profile.entity.ts:26-41`):
- persona (NATURAL/JURIDICA) y documento (la jurídica solo NIT);
- DV calculado en el servidor (ONB-2);
- razón social;
- representante legal, si es jurídica;
- régimen (`RESPONSABLE_IVA` | `NO_RESPONSABLE_IVA` | `REGIMEN_SIMPLE`);
- CIIU principal y hasta 3 secundarios;
- tres aceptaciones.

Validaciones: `B merchant_legal/domain/rules/legal-profile.rules.ts:47-105`. JURIDICA + NO_RESPONSABLE_IVA se rechaza (`:84-87`).

No pide `isFranchise`, `incResponsible` ni `tradeName`: solo se cargan después con `updateStoreLegalProfile`. Tampoco pide:
- responsabilidades RUT separadas del régimen de renta (R4.03, ONB-6/7);
- rol en la cadena (R4.11);
- obligación de facturar y resolución de numeración (ONB-10, P0 DIAN);
- establecimientos (ONB-11).

El catálogo CIIU tiene 36 códigos (R4.05 pendiente: faltan 5511, 7500, 4530, 46xx y 69xx-70xx).

#### 18.2 Perfil legal y configuración

| Dato | Dónde | Efecto |
|---|---|---|
| `personType`, `taxRegime` | `store_legal_profiles` | Régimen → NO_RESPONSABLE baja el IVA a NO_GRAVADO |
| CIIU principal | `store_economic_activities.isPrimary` | Deriva la `activity` si `taxActivity` es null (`B taxes/domain/tax-profile.ts:64-71`) |
| `isFranchise` | Perfil legal (R4.06) | RESTAURANT_INC + franquicia → IVA_19 (`tax-profile.ts:49`) |
| `incResponsible` | Perfil legal (D-11), nullable | null → se deriva: false solo si `taxDefaultCode = NO_GRAVADO` (`tax-profile.ts:93`) [SIN CONTADOR] |
| `tradeName` | Perfil legal (R4.13) | Informativo (ONB-4) |
| `taxEnabled` | StoreSettings; default **false** | false → el motor no aplica impuestos (`resolve-line-tax.ts:92`) |
| `taxActivity` | StoreSettings | `RESTAURANT_INC` / `RETAIL_IVA` explícito |
| `taxDefaultCode` | StoreSettings | Explícito: manda sobre el derivado (`tax-profile.ts:102`) |
| `pricesIncludeTax` | StoreSettings | Hereda al producto |
| `deliveryTaxable` | StoreSettings; default **true** | Domicilio propio gravado |

Reglas del perfil:
- **País CO:** activar `taxEnabled` exige país CO (`B app_configurations/domain/configuration-schema.ts:166-178`, R4.08). También exige un default resoluble: código, actividad o CIIU (`:179-183`).
- **Solo el dueño cambia la fiscalidad:** `settings.update` + OWNER (D-4).
- **Reset fiscal con modal:** restablecer preferencias no toca las llaves fiscales (`A configuration/general/taxSettings.ts:291`, R4.09).
- **Versiones** (`store_tax_profile_versions`, `B merchant_legal/infrastructure/repositories/sequelize-merchant-legal.repository.ts:84-155`):
  - Cada cambio crea una versión con `effectiveFrom`, actor, motivo y `previousSnapshot`.
  - Un `effectiveFrom` futuro es un cambio **programado**. Uno pasado se rechaza (`legal-profile.rules.ts:138-143`).
  - Un cambio inmediato marca como `supersededAt/supersededBy` las programadas pendientes (`:122-135`). El dueño puede cancelar una programada (`:150-154`).
  - `loadTaxProfile(storeId, sources, now)` toma la versión con mayor `effectiveFrom ≤ now` no reemplazada. Antes de la primera rige su `previousSnapshot` y, sin versiones, el perfil actual (`B taxes/infrastructure/load-tax-profile.ts:45-75`).
  - **Solo se versionan régimen, franquicia, `incResponsible` y `tradeName`.** StoreSettings y el CIIU se leen siempre en su valor actual (RT-03 §3).
- **Auditoría:** eventos de `app_configuration_events` (anterior, nuevo, actor) para StoreSettings y la versión del perfil legal. `taxProfileImpact` da la vista previa del alcance.

Combinaciones prohibidas:
- JURIDICA + `NO_RESPONSABLE_IVA`: se rechaza al registrar (`legal-profile.rules.ts:84-87`). `tax:diagnostics` la detecta después (`B taxes/infrastructure/tax-diagnostics.ts:82-83`).
- **[HALLAZGO H-04-01]** `validateLegalProfileUpdate` (`legal-profile.rules.ts:124-145`) y `UpdateStoreLegalProfileUseCase` (`application/use-cases/update-store-legal-profile.usecase.ts:21-28`) no consultan `personType`. Así:
  - una persona jurídica puede pasar a `NO_RESPONSABLE_IVA` por edición;
  - nada impide JURIDICA + `incResponsible=false` (art. 512-13: solo personas naturales);
  - el diagnóstico lee solo `store_legal_profiles` y no ve los cambios programados.

  Efecto: IVA o INC dejados de cobrar sin aviso.

#### 18.3 Decisión del código por defecto

Este diagrama representa **lo que hace el código** (`B taxes/domain/tax-profile.ts:46-58`, `:82-105`). Está condicionado a los datos declarados. **No es una regla legal universal.**

```mermaid
flowchart TD
  S["StoreSettings.taxDefaultCode válido?"] -- sí --> X["default = explícito<br/>(gana sobre franquicia e incResponsible)"]
  S -- no --> A{"activity = taxActivity ?? CIIU principal"}
  A -- "RESTAURANT_INC (div. 56)" --> F{"isFranchise?"}
  F -- sí --> F1{"régimen NO_RESPONSABLE_IVA?"}
  F1 -- sí --> NG1["NO_GRAVADO (D-7, por confirmar)"]
  F1 -- no --> IVA["IVA_19 (art. 426 par.)"]
  F -- no --> I{"incResponsible?"}
  I -- "false" --> NG2["NO_GRAVADO (art. 512-13; D-11)"]
  I -- "true / null y default≠NO_GRAVADO" --> INC["INC_8 (arts. 426, 512-9)"]
  A -- "RETAIL_IVA (otro CIIU)" --> R{"régimen NO_RESPONSABLE_IVA?"}
  R -- sí --> NG3["NO_GRAVADO (art. 437 par. 3)"]
  R -- "no (RESPONSABLE / SIMPLE / null)" --> IVA2["IVA_19"]
  A -- "null (sin CIIU)" --> N0["null → línea UNCLASSIFIED = NO_GRAVADO (D-9/D-13)"]
```

| Escenario | Resultado en Venty | Base | Estado |
|---|---|---|---|
| Restaurante independiente responsable de INC (también SIMPLE) | INC_8 | arts. 426, 512-9, 915 | [CONFIRMADO]; E2E $899 (SPEC §1) |
| Restaurante franquicia | IVA_19 | art. 426 par.; 512-1 | [CONFIRMADO]; con un INC_8 explícito en el producto gana el producto (RT-03 4c) |
| Franquicia + no responsable de IVA | NO_GRAVADO | D-7 | [SIN CONTADOR] |
| Responsable de IVA (comercio) | IVA_19 por defecto; cada producto se clasifica | arts. 468, 468-1 | Default heurístico [INTERPRETACIÓN] |
| No responsable de IVA (comercio) | NO_GRAVADO; INC_BOLSA se mantiene | art. 437 par. 3 | [CONFIRMADO] la regla; persona natural sin validar al editar (H-04-01) |
| Restaurante no responsable de INC | NO_GRAVADO con `incResponsible=false` | art. 512-13 | Falta validar que sea persona natural (H-04-01); no hay UI de perfil legal (orquestador, «Decisiones pendientes») |
| Multiactividad | Default por actividad de la categoría (§19-§20) | — | Parcial (R5.02 hecho; R5.03 pendiente) |
| Exento / excluido | Solo por producto o categoría (`IVA_EXENTO` / `IVA_EXCLUIDO`) | arts. 477 / 424 | Clasificación manual |
| Sin clasificar | NO_GRAVADO `taxSource=UNCLASSIFIED`, aviso en el POS y fila «Sin clasificar» | D-9/D-13 | [SIN CONTADOR] |

### 19. Resolución por producto

#### 19.1 Jerarquía real (`B taxes/domain/resolve-line-tax.ts`)

1. `taxEnabled` false → `null`: sin impuesto, salida igual a 15.x (`:92`).
2. Código efectivo, el primero no nulo (`:72-84`). `''` y los espacios cuentan como null (`:59-60`):
   1. `PRODUCT`: `product.taxCode`.
   2. `CATEGORY`: `category.taxCode`.
   3. `ACTIVITY`: `activityFromCiiu(category.activityCode)` → `defaultTaxCodeFor(actividad, régimen, franquicia)`. Si el resultado es de familia INC y `store.incResponsible === false`, se anula y cae al siguiente nivel (D-11, `:63-69`).
   4. `STORE`: `store.defaultTaxCode` (explícito o derivado, §18.3).
3. Sin código → `null`. Lo convierte en NO_GRAVADO `UNCLASSIFIED` el llamador (`register-sale.usecase.ts:238-242`) o el hook (`H useSales/helpers/line-tax.utils.ts:70`).
4. Código fuera del catálogo → `TaxResolutionError` y la venta se rechaza (`:96`).
5. `NO_RESPONSABLE_IVA` + familia IVA → NO_GRAVADO (`:99`).
6. Sin tasa vigente en la fecha de Bogotá → `TaxResolutionError` (`:102-103`).
7. `included = producto ?? tienda ?? true` (`:105`).
8. Devuelve `{code, kind, rate | amountPerUnit, included, deductible, source}` (`:106-108`).

```mermaid
flowchart TD
  T{"taxEnabled?"} -- no --> Z["sin impuesto"]
  T -- sí --> P{"product.taxCode"}
  P -- sí --> C0["source=PRODUCT"]
  P -- no --> K{"category.taxCode"}
  K -- sí --> C1["source=CATEGORY"]
  K -- no --> AC{"category.eaId → CIIU → default<br/>(INC anulado si incResponsible=false)"}
  AC -- sí --> C2["source=ACTIVITY"]
  AC -- no --> ST{"store.defaultTaxCode"}
  ST -- sí --> C3["source=STORE"]
  ST -- no --> U["NO_GRAVADO source=UNCLASSIFIED"]
  C0 & C1 & C2 & C3 --> V{"¿código en el catálogo?"}
  V -- no --> ERR["TaxResolutionError → venta rechazada"]
  V -- sí --> NR{"régimen NO_RESPONSABLE_IVA<br/>y familia IVA?"}
  NR -- sí --> NG["NO_GRAVADO"]
  NR -- no --> RT{"¿tasa vigente en la fecha de Bogotá?"}
  NG --> RT
  RT -- no --> ERR
  RT -- sí --> OUT["snapshot: código, tipo, tasa, incluido, source"]
```

#### 19.2 Extras

El motor soporta `tax` propio por extra (`M src/cart-totals.ts:11-12`, `:127`, `:178`; `M test/tax.test.mjs:163`). El back **no lo envía**: los extras heredan el impuesto de la línea (`register-sale.usecase.ts:230-231`) y `product_extra` no tiene `taxCode`.

R5.05 está **PARCIAL** (back bloqueado por el reparto de devoluciones; checklist `:108`). Consecuencias:
- RT-03-03 (bolsa como extra: no causa INC_BOLSA y se grava con IVA19, P2, BLOQUEADO).
- PRD-3/PRD-5 (combo con bebida IVA y plato INC mal gravado).
- **[HALLAZGO H-04-05]** [INTERPRETACIÓN]: cuando existan extras con impuesto propio, el descuento de la línea irá **primero al producto** y no en proporción entre tarifas (`M src/cart-totals.ts:156-163`). Eso mueve la base entre tarifas. Validar con el contador (art. 454) antes de activar R5.05.

#### 19.3 Contradicciones y faltantes

- Contexto EN_SITIO / PARA_LLEVAR / DOMICILIO: no existe (R5.03 pendiente, MUL-2).
- Mapeo CIIU → actividad en código («división 56»), no en BD (R4.05).
- Sin `taxClassificationStatus` (PRF-3).
- El cambio de `taxCode` de un producto exige propietario y queda auditado en `product_tax_events` (R2.07/R2.08, hechos).
- Un `taxDefaultCode` inválido guardado cae al derivado en silencio (RT-03-05, P3; `tax-profile.ts:102`).
- El domicilio usa el default de la tienda, no la actividad de la venta (**[HALLAZGO H-04-06]**, §16.4).
- Mesa abierta: `settle` revalida `taxCode/priceIncludesTax` (`TABLE_SESSION_TAX_CHANGED`, R2.06 hecho). Pedidos pendientes: el impuesto se recalcula al cobrar (PRF-11).

#### 19.4 Duplicaciones back/hook/admin (R9.07 pendiente)

| Réplica | Qué replica | Diverge en |
|---|---|---|
| B `taxes/domain/tax-preview.ts:16-23` + campo GraphQL `taxPreview {code, included, source}` | Fuente para el POS: resolución completa (BLOCKER lote 3, `pricing.mismatch` con refresco) | — (es la autoridad) |
| H `useSales/helpers/line-tax.utils.ts:64-82` | producto ?? `effectiveTaxCode` del back ?? default de la tienda ?? NO_GRAVADO; NO_RESPONSABLE | Tasa «vigente hoy» del catálogo cargado (no `at`); no conoce categoría ni actividad sin `taxPreview` |
| H `useTableSessions/taxes.ts:94` | `computeLineTax` sobre `lineTotal` de la mesa | Solo vista |
| A `product/tax/taxPreview.ts:72-121` (`computeTaxPreview`, `resolveEffectiveTax`), `:161-180` (`suggestedTaxCodeFor`), `:189-196` (`filterCategoriesByActivity`) | Vista previa y sugerencias | **Ignora `isFranchise` e `incResponsible`** |
| A `configuration/general/taxSettings.ts:60`, `:123`, `:218-240` | Formulario fiscal | Cambiar `taxActivity` puede **guardar** `taxDefaultCode` sugerido (`:232-236`) |

**[HALLAZGO H-04-03]** (P2, deducido de la lectura, no reproducido). Para un restaurante en franquicia o con `incResponsible=false`:
1. `suggestedTaxCodeFor('RESTAURANT_INC', …)` devuelve `INC_8` (`A product/tax/taxPreview.ts:176-180`).
2. `filterCategoriesByActivity` excluye `IVA_19` de las opciones del restaurante (`:190-191`).
3. Al cambiar la actividad, `taxSettingChanges` guarda `taxDefaultCode = INC_8` si el valor actual no está entre los permitidos (`A configuration/general/taxSettings.ts:232-236`).
4. Un `taxDefaultCode` explícito gana sobre el derivado (`B taxes/domain/tax-profile.ts:102`).

Resultado: la franquicia vendería con INC_8 en lugar de IVA_19, y el no responsable de INC cobraría INC. Además, la franquicia no puede elegir IVA_19 como default explícito en el admin.

R9.07 (mover `resolveLineTax` y `activityFromCiiu` al motor y borrar las réplicas) depende de publicar el motor (checklist `:167`).

#### 19.5 Sincronización del catálogo

Hay tres fuentes:
- `TAX_CATALOG` del back;
- `taxCategories` GraphQL (tasa vigente hoy), que el hook y el admin consumen;
- la lista `TAX_CODES` duplicada en `H useTaxes/helpers.ts:2`, que valida el Excel (PRD-16).

Cambiar una tarifa exige desplegar el back. El front se entera al recargar `taxCategories` (`refetchOnFocus`, lote 5). Si una tarifa cambia el 1-ene con el POS abierto, el back cobra con la tasa de `at` y el POS muestra la anterior: el back rechaza con `pricing.mismatch` y refresca.

### 20. Actividades mixtas

Tipos de negocio investigados (`docs/audits/research/02-onboarding-perfil-productos.md:64-92`; veredicto en `docs/audits/POS-PRODUCTION-READINESS.md:35-46`):

| Modalidad | Veredicto (`POS-PRODUCTION-READINESS.md`) |
|---|---|
| Restaurante INC (incl. SIMPLE), no responsable de INC, franquicia, bar/discoteca, servicios (9602), tienda de barrio no responsable | APTA CON RESTRICCIONES |
| Supermercado/minimercado, comercio mixto, hotel, panadería, fruver, productor de ultraprocesados, tienda de barrio responsable | NO APTA |

El veredicto se emitió antes del lote 3. Desde entonces existen `isFranchise`, `incResponsible`, la jerarquía por categoría, `eaId`/byActivity y la corrección del front con bolsa (R2.01): **reemitirlo** antes de producción.

Cómo funciona hoy:
- La categoría tiene `taxCode` y `eaId` (actividad CIIU del comercio). El default de la línea sale de la actividad de la categoría (R5.01/R5.02, `resolve-line-tax.ts:63-69`).
- El `eaId` se congela por línea en `product_models_sold.eaId` (`register-sale.usecase.ts:273`, `:584`).
- En `sale_tax_lines.eaId`, la fila lleva actividad solo si todas sus líneas la comparten (`B taxes/domain/sale-tax-snapshot.ts:100-113`). Por eso el reporte por actividad se calcula desde las líneas vendidas (`byActivity`; N18 cerrado, RT-03 §4).
- Limitación: la fila «Devoluciones» de `byActivity` no tiene actividad. El domicilio no tiene `eaId`.

Ejemplos de carrito (tienda 4711 con una categoría «Restaurante» de `eaId` 5611 y otra «Mercado» sin actividad propia; default de la tienda IVA_19; todo incluido):

| Línea | Categoría | Resuelve | Cálculo | Base / impuesto |
|---|---|---|---|---|
| Almuerzo 21.600 | Restaurante (5611) | ACTIVITY → INC_8 | 21.600 / 1,08 | 20.000 / 1.600 |
| Gaseosa 11.900 | Restaurante (5611) | ACTIVITY → INC_8 | 11.900 / 1,08 = 11.018,518… | 11.018,52 / 881,48 |
| Gaseosa 11.900 | Mercado | STORE → IVA_19 | 11.900 / 1,19 | 10.000 / 1.900 |
| Papa 3.000 (`taxCode` IVA_EXCLUIDO) | Mercado | PRODUCT | tasa 0 | 3.000 / 0 |

Total cobrado: 21.600 + 11.900 + 11.900 + 3.000 = 48.400. Impuesto INC 2.481,48 (1.600 + 881,48) + IVA 1.900.

La misma gaseosa queda gravada distinto según la categoría (caso 13 a/b). El caso 13c, mercancía independiente en un comercio mixto, está **PENDIENTE DE VALIDACIÓN LEGAL** (`01-legal.md:343`).

Limitaciones:
- **R5.03** (contexto EN_SITIO/PARA_LLEVAR/DOMICILIO): no existe. El mismo SKU no puede cambiar de impuesto por contexto; hay que duplicarlo. Bloquea panadería, cafetería con empacados y heladería.
- **R5.06** (cantidad decimal): BLOQUEADO (30 módulos). Sin granel: bloquea supermercado y fruver.
- **R5.05** (extras con impuesto propio): bloqueado en el back.
- **R4.05**: el catálogo CIIU incompleto impide registrar 5511, 7500, 4530 y 46xx.

### 21. Versionado y conservación histórica

#### 21.1 Qué queda congelado al vender

| Dato | Dónde | Ref. |
|---|---|---|
| Código efectivo, tipo, tasa, incluido, base, impuesto, valor por unidad | `product_models_sold.taxCode/taxKind/taxRate/taxIncluded/taxBase/taxAmount/taxAmountPerUnit` | `B taxes/domain/sale-tax-snapshot.ts:10-25`, `:45-53` |
| Familia y código DIAN (R9.06) | `product_models_sold.taxFamily/taxDianCode`; `sale_tax_lines.family/dianCode` | `sale-tax-snapshot.ts:31-32`; `register-sale.usecase.ts:584`; `B status_order/infrastructure/repositories/sequelize-sale-pricing.repository.ts:81` |
| `eaId` | Línea y fila de `sale_tax_lines` | `register-sale.usecase.ts:273`; `sale-tax-snapshot.ts:106-113` |
| `taxSource` (D-13) | `product_models_sold.taxSource` | `register-sale.usecase.ts:242`, `:584` |
| `taxEngineVersion = 1`, `taxIncludedTotal`, `taxAddedTotal`, `taxDeliveryTotal`, `taxDeliveryCode` | `orders_statuses` | `sale-tax-snapshot.ts:7`; `register-sale.usecase.ts:319-321`, `:421-428` |
| Desglose por tarifa (mercancía + domicilio) | `sale_tax_lines` (FK RESTRICT en PG, migración 171000) | `register-sale.usecase.ts:371` |
| Precio vendido, nominal de la cortesía, extras, descuento | Líneas y cabecera | `sale-pricing.ts:39-62` |
| Términos de domicilio, política de efectivo | Snapshot de domicilio; `sale_payments.policySnapshot` | `register-sale-payment.ts:57` |

La verificación posterior usa `soldLineTax(row)`, que lee el snapshot de la fila vendida y **nunca** el catálogo ni `vat` (`sale-tax-snapshot.ts:57-74`). Las ventas sin versión siguen en el modo antiguo (`:76-98`).

#### 21.2 Qué se sigue consultando del catálogo vigente

| Consumidor | Qué lee | Riesgo tras recategorizar un código |
|---|---|---|
| Reporte de devoluciones (N28) | **Corregido**: JOIN a `sale_tax_lines` de la venta original por (venta, código) para la familia/DIAN congelada; si es null, catálogo (`B taxes/infrastructure/tax-report.query.ts:197-218`; `B taxes/domain/tax-report.ts:25-28`) | Solo ventas sin familia congelada |
| `refundKind` del reporte | `TAX_CATALOG[code].kind` (`tax-report.query.ts:222`) | El tipo de un código nunca debería cambiar; bajo |
| **Asiento de devolución** | `taxByFamily` → `getTaxCategory(code).family` (`B accounting/domain/posting-rules.ts:51-62`, usado en `:205`), con `taxCode` de `sale_refund_items` (`B accounting/application/record-operations.ts:83-90`) | **[HALLAZGO H-04-02]** la devolución iría a 2408 o 2495 según la familia **actual**, no la de la venta. Es el análogo contable de N28, que solo se corrigió en el reporte; descuadra la conciliación 2408/2495 |
| Asiento de venta | Mismo `taxByFamily` (`posting-rules.ts:130-139`) | Corre en la misma transacción que la venta: sin riesgo, salvo que se repita el asiento después de un cambio de catálogo |
| Ticket o reimpresión | `TAX_CATALOG[row.taxCode]` para la etiqueta y la familia (`B pos_print_core/domain/services/receipt-totals.ts:66`, `:86`) | Reimpresión con la familia o etiqueta nueva |
| Etiquetas de reportes y exportes | `TAX_CATALOG.label` (`B reports/application/data/report-data.service.ts:245`) | Cosmético |

#### 21.3 Riesgos retroactivos y devolución tras un cambio

```mermaid
sequenceDiagram
  participant V as Venta (día 10, IVA_19 19 %)
  participant C as Catálogo / perfil
  participant D as Devolución (día 20)
  V->>V: snapshot: IVA_19, 19, base 10.000, imp 1.900, IVA/01
  C->>C: cambio de tarifa (nueva versión con validFrom) o cambio de perfil programado
  D->>V: lee snapshot de la línea (taxAmount, neto)
  D->>D: refundTaxDelta proporcional (PER_UNIT por unidad)
  D->>D: Dr 4175 base + Dr 2408/2495 impuesto (familia del catálogo ACTUAL: H-04-02)
  D->>D: reporte: familia congelada de sale_tax_lines (N28 corregido), período = confirmedAt (art. 484)
```

- **Cambio de tarifa:** se agrega una versión con `validFrom` y se cierra la anterior (`tax-catalog.ts:4-7`). La venta anterior conserva 19 % por su snapshot. La devolución revierte con la tarifa original (art. 484) y en el período en que ocurre (RT-03 casos 16-17, V1).
- **Cambio de perfil (régimen, franquicia, `incResponsible`):** versionado con vigencia. La venta anterior conserva su código. Ejemplo V1 (RT-03): pasa de responsable a no responsable; la devolución de una venta previa revierte IVA19 1.000 / 190 desde el snapshot.
- **Cambio de StoreSettings o del CIIU:** no se versiona; rige de inmediato (RT-03 §3). No afecta las ventas emitidas, pero un cambio a medianoche no se puede programar.
- **No se borran ni editan versiones de tasa:** editar una vigente cambiaría el cálculo de las ventas *futuras* del mismo día, no de las pasadas.
- **Cerrar un código** con `validTo` vencido rechaza la venta de los productos que lo usan (PRD-18, falla de forma segura). Hace falta reclasificarlos antes.
- **Devolución de cargos:** el domicilio y su impuesto no se devuelven (R6.04 BLOQUEADO). La propina no se reembolsa (D-3). Revertir el INC asumido de una bolsa regalada está pendiente (D-16).
- **DL 1474/2025:** si alguna tarifa se tocó entre el 30-dic-2025 y el 28-ene-2026, revisar esas ventas (decisión 11). El catálogo no tiene versiones para ese lapso.

#### 21.4 Reglas implementadas sin validación del contador

D-7, D-9/D-13, derivación de `incResponsible` desde NO_GRAVADO (`tax-profile.ts:93`), D-14 (bolsa regalada a 5195), descuento en la base del INC, cortesía PERCENT con impuesto 0, domicilio gravado por defecto y con el default de la tienda, redondeo DOWN a 5395, propina en 2380, tarifa de la bolsa de $73 (PDF no abierto), `IVA_EXENTO` descontable para el minorista, CIIU 56 → INC y otro → IVA 19, half-up por línea, cuentas PUC de referencia.

#### 21.5 Hallazgos registrados en esta parte

| ID | P | Descripción | Evidencia | Estado |
|---|---|---|---|---|
| H-04-01 | P2 | La edición del perfil legal no valida JURIDICA + `NO_RESPONSABLE_IVA` ni JURIDICA + `incResponsible=false` (arts. 437 par. 3 y 512-13) | `B merchant_legal/domain/rules/legal-profile.rules.ts:124-145`; `update-store-legal-profile.usecase.ts:21-28`; validación solo en el alta `:84-87`; diagnóstico `tax-diagnostics.ts:82-83` | Nuevo; confirmado por lectura |
| H-04-02 | P2 | El asiento de devolución toma la familia (2408/2495) del catálogo vigente y no la congelada (N28 solo se corrigió en el reporte) | `B accounting/domain/posting-rules.ts:57`, `:205`; `record-operations.ts:83-90` | Nuevo; condicional a recategorizar un código |
| H-04-03 | P2 | El admin sugiere y puede guardar `taxDefaultCode=INC_8` ignorando franquicia e `incResponsible`; el explícito gana sobre el derivado | `A product/tax/taxPreview.ts:176-180,189-196`; `A configuration/general/taxSettings.ts:232-236`; `B taxes/domain/tax-profile.ts:102` | Nuevo; deducido, no reproducido |
| H-04-04 | P3 | El CHANGELOG 16.0.0 contradice D-14 (cortesía PER_UNIT = 0) y omite `taxBorneByMerchant` y RT-01-02 | `M CHANGELOG.md:11`; `M src/cart-totals.ts:166-180` | Nuevo (documentación) |
| H-04-05 | P3 | Con extras de impuesto propio, el descuento de la línea va primero al producto y desplaza la base entre tarifas | `M src/cart-totals.ts:156-163` | Interpretación; no alcanzable desde el back hasta R5.05 |
| H-04-06 | P3 | El domicilio se grava con el default de la tienda y no con la actividad de la venta: en una tienda mixta con default IVA_19, un pedido de restaurante con INC lleva el domicilio con IVA | `B taxes/domain/delivery-tax.ts:33`; `register-sale.usecase.ts:310-316` | Nuevo; validar con el contador |
| (abierto) | P2 | RT-01-01: el precio `0.001` se liquida en 0 porque el back usa `half-up` | `B status_order/application/sale-pricing.ts:14`; `M src/money.ts:23` | Conocido, sin corregir |
| (abierto) | P3 | PAY-13: el front rechaza la sesión DOWN; DSC-8 sin `DISCOUNT_CAPPED`; MON-7 desempate por orden; RT-01-03 | `H useCashManagement/checkout.ts:75`; `M src/cart-totals.ts:149`; `M src/money.ts:34`, `:61` | Conocidos |

---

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

---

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

---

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
