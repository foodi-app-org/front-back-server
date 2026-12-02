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
