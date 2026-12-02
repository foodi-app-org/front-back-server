# Red team 03 — Tributación

Rama `feat/tax-engine` (árbol local con 5 lotes sin commitear). Fecha del reloj de prueba: 2026-12-01 (Bogotá).
Solo SQLite. No se editó código productivo. Oráculo: valores escritos a mano en pesos/centavos.
Convención en los tests: `it.failing` = hallazgo **REPRODUCIDO** (la aserción describe lo esperado y hoy falla); su gemelo "(evidencia)" fija el valor obtenido.

## 1. Baseline

`npx jest --runInBand --forceExit src/modules/taxes src/modules/merchant_legal src/modules/status_order`
→ **39 suites / 323 tests, todo en verde** (antes de añadir archivos).

Corrida final, con los archivos nuevos: 46 suites / 434 tests, 1 fallo ajeno (`rt06-client-tamper.integration.test.ts`, RT-06-04, de otro agente). Los 4 archivos RT-03 pasan: 63 tests, 6 de ellos `it.failing`.

## 2. Matriz tributaria (camino real: `registerSalesStore` → `product_models_sold` / `sale_tax_lines` → devolución → reporte → diario)

| # | Escenario | Esperado (a mano) | Obtenido | Estado |
|---|---|---|---|---|
| 1 | IVA19 incl. 119.000 | 100.000 / 19.000; familia IVA/01 congelada | igual | OK |
| 2 | IVA5 incl. 105.000 | 100.000 / 5.000 | igual | OK |
| 3 | INC8 explícito y por default 5611, 2×108.000 | 200.000 / 16.000 | igual | OK |
| 4 | Franquicia 5611, sin taxCode, 119.000 | IVA19 100.000 / 19.000, INC 0 | igual | OK |
| 4b | Franquicia + NO_RESPONSABLE_IVA (D-7) | NO_GRAVADO 119.000 / 0 | igual | OK (contador debe confirmar D-7) |
| 4c | Franquicia + producto con INC_8 explícito | INC_8 100.000 / 8.000 (manda el producto) | igual | Riesgo de configuración (ver §5) |
| 5 | Restaurante no responsable de INC (`taxDefaultCode`=NO_GRAVADO), sin categoría | NO_GRAVADO 100.000 / 0, no exento | igual | OK |
| 5′ | Igual que 5, pero en una categoría con CIIU 5611 | NO_GRAVADO 11.900 / 0 | **INC_8 11.018,52 / 881,48** | **RT-03-01** |
| 6 | Carrito mixto 53.200 | INC 800, IVA19 1.900, IVA5 500; EXCL y EXEN en filas propias con base 10.000; impuestos 3.200 | igual | OK |
| 7 | Caso 6 con descuento global del 10 % | 47.880; bases 9.000; 720/1.710/450; descuento 5.320 | igual | OK |
| 8 | Devolver el IVA19 del caso 7 | 10.710 = 9.000 + 1.710 | igual | OK (y `brief-cases` OK) |
| 9 | Propina | — | ya cubierto por `sale-taxes.integration` (baseline en verde) | OK |
| 13 | Misma bebida 11.900: super 4711 / restaurante 5611 / categoría vacía | IVA19 10.000/1.900; INC8 11.018,52/881,48; default de la tienda | igual; `eaId` congelado por línea | OK |
| 16–17 | Cambio histórico y cambio de periodo | — | `brief-cases` en verde, mutantes M01/M15 lo matan | OK |
| — | Excluido 10.000 + incluido 11.900 (mismo código) | 1 fila con base 20.000 / 3.800; `taxAdded` 1.900 | igual | OK |
| — | Excluido con descuento del 10 % | 9.000 + 1.710 = 10.710 | igual | OK |
| — | 7 × 1.000 IVA19 | 5.882,35 / 1.117,65 (cálculo por línea) | igual | OK |
| — | Descuento por monto de 1.000 sobre 11.900 | 9.159,66 / 1.740,34 | igual | OK |
| — | Cortesía de IVA19 | sin base ni impuesto | igual | OK |
| B1 | 3 bolsas a 100, incluido | 81 / 219, PER_UNIT, INC/22 | igual (front = back) | OK |
| B2 | 2 bolsas a 0, excluido | 146 | igual; devolver 1 = 73/73 | OK |
| B3 | IVA19 + bolsa, 10 % | 10.807,30; bolsa 24,30/73; IVA 9.000/1.710 | igual (front = back) | OK |
| B4 | IVA19 + bolsa, 100 % | 73; IVA 0/0 | igual (front = back) | OK |
| B5 | IVA19 + bolsa, monto 1.000 | 11.000; bolsa 73 | igual (front = back) | OK |
| B6 | INC 10.800 + bolsa | INC 800, bolsa 27/73 | igual | OK |
| B7 | Bolsa en cortesía | INC bolsa 73 | **0** (back y front) | **RT-03-02** |
| B8 | Bolsa como extra de un producto IVA19 | INC_BOLSA 73 | **no se causa; extra gravado con IVA19** | **RT-03-03** |
| B9 | 3 bolsas con descuento de 1 peso; devolver 1 | impuesto devuelto 73 | **72,99** | **RT-03-07** |
| U1 | Sin actividad, default ni régimen | NO_GRAVADO, marcado como pendiente de clasificar | NO_GRAVADO sin marca | **RT-03-04 (D-9)** |
| U2 | Categoría vacía y tienda sin default | NO_GRAVADO | igual | OK (D-9) |
| U3 | `taxDefaultCode` inválido guardado | error o aviso | NO_GRAVADO en silencio | **RT-03-05** |
| U4 | Producto con código desconocido (`IVA_16`) | rechazo sin persistir | rechazo, cabecera nula | OK (falla de forma segura) |
| U5 | Código vencido (IVA_5 sin tasa vigente) | rechazo sin persistir | rechazo | OK (falla de forma segura) |
| V1 | Responsable → no responsable; devolver venta previa | V2 NO_GRAVADO; devolución IVA19 1.000/190 (snapshot) | igual | OK |
| R | Reporte del día vs `sale_tax_lines` − devoluciones; Σ `byActivity` = totals | iguales | iguales | OK |
| R | Conciliación real 2408/2495 (`loadTaxReport`) con IVA, INC, bolsa y devoluciones | cuadra, diferencia 0 | cuadra | OK |

**Combinaciones no soportadas**
- Descuento por línea en POS: el motor lo rechaza (`POS mode has no ... local discounts`).
- Extra con impuesto propio: el extra hereda el impuesto de la línea (RT-03-03).
- Bolsa en cortesía (RT-03-02).

Los códigos desconocidos o vencidos fallan de forma segura. El default de tienda inválido y la falta de clasificación no fallan: se resuelven en silencio (RT-03-05, RT-03-04).

## 3. Versionado (R4.04/R9.06)

Integración real con `UpdateStoreLegalProfileUseCase`, el repositorio y `loadTaxProfile` (`rt03-profile-versions.integration.test.ts`):
- Dos cambios programados: A en día+2 (franquicia) y B en día+4 (no responsable). `B.previousSnapshot` es el perfil vigente al crearlo. Cada fecha resuelve su perfil.
- Al cancelar A, el tramo día+2..día+4 vuelve al perfil previo. Antes de la primera versión rige el original.
- El límite es inclusivo: `effectiveFrom == at` ya usa la versión nueva; 1 ms antes, la anterior.
- Defaults derivados: 5611 → INC_8; con franquicia → IVA_19; franquicia + no responsable → NO_GRAVADO (D-7); no responsable sin franquicia → INC_8.
- Tasa (catálogo): `validTo` es inclusivo en día civil de Bogotá (23:59:59.999 del último día usa la tarifa vieja). Lo cubre un test nuevo que mata M18.
- Catálogo, actividad, tarifa y `dianCode`: las ventas conservan el snapshot (`brief-cases` caso 16 y V1). Las **devoluciones** no conservan la familia: ver RT-03-06 (N28).
- Ya conocido (checklist): `loadTaxProfile(at)` solo versiona régimen y franquicia. Settings y actividad son los actuales. En la venta (`at` = ahora) no tiene efecto.

## 4. Reporte fiscal

- Cortes D-1 Bogotá (`rt03-tax-report.test.ts`):
  - 30-nov 23:59:59.999 → noviembre; 1-dic 00:00 → diciembre.
  - 31-dic 23:59:59.999 → 2026; 1-ene 00:00 → 2027.
  - 29-feb-2028 a las 00:00 y a las 23:59:59.999 → febrero; 1-mar 00:00 → marzo.
  - Las devoluciones en el borde (`confirmedAt` en ISO Z, el mismo formato verificado en el camino real) caen en su periodo.
  - Filtros: entrada inclusiva y salida exclusiva `[05:00Z día inicial, 05:00Z día siguiente al final)`.
  - Quedan fuera: ventas anuladas, devoluciones PENDING, devoluciones con `taxEngineVersion` 0 y otra tienda.
  - Un rango invertido da error. Una fecha inexistente (2027-02-29) da error (`Invalid custom range dates`), no un rango corrido.
- `byFamily`: la bolsa (DIAN 22) se separa como BOLSA y concilia con 2495 junto al INC.
- N18: con IVA_19 en dos actividades, `byActivity` separa por `eaId` desde `product_models_sold` (4711: 1.900; 5611: 3.800) y Σ = totals. En el camino real, C13-MIX separa la línea con `eaId` de la línea "Sin actividad". **N18 queda cerrado.** Limitación conocida: la fila "Devoluciones" no tiene actividad.
- Conciliación real 2408/2495 del día de las pruebas: cuadra (diferencia 0 por concepto).

## 5. Hallazgos

### RT-03-01 — P1 — El default por actividad de la categoría (CIIU 56 → INC_8) pisa el NO_GRAVADO explícito de la tienda (REPRODUCIDO)

- **Dónde:** `src/modules/taxes/domain/resolve-line-tax.ts:67-68`. El orden es `producto ?? categoría.taxCode ?? activityDefault(categoría) ?? store.defaultTaxCode`.
- **Entrada:** tienda 5611 NO_RESPONSABLE_IVA con `taxDefaultCode=NO_GRAVADO` (lo que `tax-profile.ts` indica para quien "tampoco responda por INC"). Producto sin taxCode en una categoría con `eaId` 5611. Precio 11.900 incluido.
- **Esperado:** NO_GRAVADO 11.900 / 0.
- **Obtenido:** INC_8 11.018,52 / 881,48.
- **Diferencia:** 881,48 por cada 11.900. Se cobra al cliente, se declara y se contabiliza en 2495 un impuesto del que el comercio no es responsable.
- **Causa raíz:** `activityDefault` aplica `defaultTaxCodeFor(actividad, régimen, franquicia)`, que para 5611 devuelve INC_8 sin considerar la configuración explícita de la tienda. Esa configuración solo entra como último recurso.
- **Prueba:** `rt03-tax-matrix.integration.test.ts`, "RT-03-01" (`it.failing`) y "RT-03-01 (evidencia)".
- **Restricción:** la responsabilidad de INC la decide el contador. El riesgo está en que el sistema ignora una decisión explícita.

### RT-03-02 — P2 — La bolsa en cortesía no causa el INC a la bolsa (REPRODUCIDO, back y front)

- **Dónde:** `exact-cart-totals/src/cart-totals.ts:177` (`r.free && r.tax.kind==='PER_UNIT' ? {base, amount:0n}`).
- **Entrada:** BAG (INC_BOLSA, 100) con `free: true`.
- **Esperado:** el impuesto fijo nunca se descuenta: 73 por bolsa entregada.
- **Obtenido:** `sale_tax_lines` INC_BOLSA 0/0 y total 0. El front (`resolveCartLineTax` + motor) da lo mismo.
- **Diferencia:** −73 por bolsa.
- **Causa:** la cortesía se trata como descuento del 100 % que también anula el impuesto fijo. En cambio, el descuento global del 100 % sí conserva los 73 (B4). Las dos reglas son inconsistentes.
- **Pruebas:** "RT-03-02" y "(evidencia)" en la matriz; `pkg-hook/.../rt03-bag-front-vs-back.test.ts`.
- **Contador:** confirmar si la bolsa regalada causa el impuesto (art. 512-15 ET: hecho generador = entrega).

### RT-03-03 — P2 — La bolsa como extra no causa INC_BOLSA y se grava con el IVA del producto (REPRODUCIDO; combinación no soportada que no falla de forma segura)

- **Dónde:** `register-sale.usecase.ts:215` ("Extras share their line's tax"). `product_extra` no tiene `taxCode`.
- **Entrada:** producto IVA19 11.900 + extra "Bolsa plástica" 100.
- **Esperado:** INC_BOLSA 73, más el IVA del producto.
- **Obtenido:** una sola fila IVA_19 10.084,03 / 1.915,97.
- **Diferencia:** INC bolsa −73; el IVA incluye 15,97 de más sobre la bolsa.
- **Prueba:** "RT-03-03" y "(evidencia)".
- **Remedio sugerido (no aplicado):** bloquear "bolsa" como extra o dar impuesto propio a los extras.

### RT-03-04 — P2 — D-9: lo NO_GRAVADO por falta de clasificación no se distingue de lo NO_GRAVADO legal (REPRODUCIDO)

- **Dónde:** `register-sale.usecase.ts:222` (fallback `taxCode: 'NO_GRAVADO'`) y `sale-tax-snapshot.ts` (sin columna de origen).
- **Entrada:** tienda `taxEnabled` sin actividad, default ni régimen, y producto sin código (U1). Lo mismo con categoría vacía (U2).
- **Obtenido:** snapshot `NO_GRAVADO / NONE / dian null`, idéntico al de una clasificación legal. No hay forma de auditar a posteriori qué ventas salieron sin impuesto por falta de clasificación.
- **Agravante:** `tax-diagnostics.ts:80-83` (`unclassifiedProducts`) solo mira el `product.taxCode` actual. No considera la categoría (falsos positivos) ni las líneas ya vendidas.
- **Decisión vigente D-9:** NO_GRAVADO por defecto. Se confirma que se aplica, pero no queda marcado. Hace falta un `taxSource`/`unclassified` en el snapshot o un diagnóstico de las líneas vendidas.
- **Prueba:** "RT-03-04 (D-9)" (`it.failing`).

### RT-03-05 — P3 — Un `taxDefaultCode` inválido se ignora en silencio (falla abierta; SOSPECHA de alcanzabilidad)

- **Dónde:** `tax-profile.ts:92`. Un código fuera del catálogo cae a `defaultTaxCodeFor`, que puede devolver null, y la venta queda NO_GRAVADO.
- **Reproducido** en el camino de venta con `taxDefaultCode='IVA_16'` (U3): 119.000 NO_GRAVADO.
- **Alcanzabilidad:** la escritura valida `oneOf(TAX_CODES)` (`configuration-schema.ts:43`). Solo se llega con datos legacy o corruptos, o si un código se retira de `TAX_CODES`.
- Ni el diagnóstico ni `taxProfile` avisan. Un producto con código desconocido, en cambio, sí se rechaza (U4).

### RT-03-06 — P2 — N28: las devoluciones usan la familia del catálogo vigente (REPRODUCIDO, con impacto medido)

- **Dónde:**
  - `tax-report.query.ts:167-168`: `taxReportRefundsSql` no selecciona `family`/`dianCode`.
  - `tax-report.ts:25` (`frozenReportFamily`): cae al catálogo actual.
  - `tax-report.ts:205` (`keyOf` incluye la familia). Por eso la venta y su devolución quedan en claves distintas.
- **Secuencia:**
  1. Venta IVA19 10.000/1.900 (congelada IVA/01) el 10-nov.
  2. Devolución parcial 5.000/950 el 20-nov.
  3. Mutar `TAX_CATALOG.IVA_19` a INC/04 (igual que en `tax-report.frozen-family.test.ts`).
- **Esperado:** un renglón IVA_19/IVA con neto 950; byFamily IVA 950; conciliación con 2408 = 950 cuadrada.
- **Obtenido:**
  - Dos renglones: IVA +1.900 e INC −950.
  - byFamily: IVA 1.900 e INC −950.
  - Conciliación: VAT +950 e INC −950, `balanced=false`.
  - `byActivity` "Devoluciones" también sale con familia INC.
- **Variante bolsa** (DIAN 22 → 04): la venta queda en BOLSA 146 y la devolución en INC −73. El renglón del formulario 310 es incorrecto, aunque cuadra con 2495 porque es la misma cuenta.
- **Prueba:** `rt03-tax-report.test.ts`, "RT-03-06" (`it.failing`) y "(evidencia)"/"(bolsa)".
- **Prioridad:** P2. Solo ocurre si el catálogo recategoriza un código, pero entonces descuadra el reporte y la conciliación de todos los periodos con devoluciones.

### RT-03-07 — P3 — La devolución prorratea el impuesto fijo por unidad (REPRODUCIDO)

- **Dónde:** `sales_refunds/domain/refund-math.ts:76` (`refundTaxDelta` proporcional al neto, también para PER_UNIT).
- **Entrada:** 3 bolsas con descuento de 1 peso (neto 299, impuesto 219). Se devuelve 1.
- **Esperado:** 73,00.
- **Obtenido:** 72,99, con base 26,67 y monto 99,66.
- **Efecto:** la diferencia se compensa al devolver el resto (telescópica), pero cada documento de devolución lleva un INC de bolsa que no es 73 × unidades.
- **Prueba:** "RT-03-07" y "(evidencia)".

### Observaciones (sin hallazgo)

- **4c:** la franquicia no altera un INC_8 explícito en el producto. Es correcto por precedencia, pero es un riesgo de configuración al cambiar a franquicia. Documentar o diagnosticar.
- **Front vs back de la bolsa** (B1, B3, B4, B5, cortesía): mismos importes. Condición: el front debe pasar `lineTaxes` a `applyDiscountToCart`/`auditCart`, que es lo que hace `useSales`.

## 6. Mutation testing (18 mutantes, reversión verificada por SHA-256)

Script `/tmp/rt03mut/mutate.py`: copia de respaldo, mutación con una sola ocurrencia, `jest` (taxes + rt03-matrix + brief-cases), restauración y `assert sha==original`. Al final, `shasum` de `taxes/domain/*.ts` y `tax-report.query.ts` es idéntico al inicial.

| Id | Mutante | Resultado |
|---|---|---|
| M01 | Tarifa IVA19 19 → 18 | muerto |
| M02 | Incluido: tienda antes que producto | muerto |
| M03 | Sin NO_RESPONSABLE → NO_GRAVADO | muerto |
| M04 | Default de tienda antes que la actividad de la categoría | muerto (RT-03-01, C13) |
| M05 | Familia congelada ignorada | muerto |
| M06 | Signo de devolución (+) | muerto |
| M07 | Bolsa no separada (DIAN 22) | muerto |
| M08 | 2495 sin BOLSA | muerto (con tests RT-03 de reporte) |
| M09 | Devoluciones positivas en `byActivity` | muerto |
| M10 | Filtro de venta concluida quitado | muerto |
| M11 | `isoBound` identidad | muerto (cortes D-1) |
| M12 | Fin de rango `<=` | muerto |
| M13 | Offset de Bogotá 0 | muerto |
| M14 | Devoluciones sin versión incluidas | muerto |
| M15 | Devoluciones no COMPLETED incluidas | muerto |
| M16 | Snapshot sin familia congelada | muerto (variante sin error de tipos) |
| M17 | Franquicia ignorada | muerto (variante sin error de tipos) |
| M18 | `validTo` exclusivo | **sobrevivía** → muerto con el test nuevo "vigencia de tarifas" |

**Resultado: 18/18 muertos; 1 sobreviviente inicial (M18), cerrado con un test.** M16 y M17 se reescribieron con `Math.random() < 0` porque la primera versión las mataba el typecheck de ts-jest y no el comportamiento.

## 7. Archivos creados (solo tests)

- `front-back-server/src/modules/status_order/__tests__/rt03-tax-matrix.integration.test.ts` (42 tests, 5 `it.failing`)
- `front-back-server/src/modules/taxes/infrastructure/rt03-tax-report.test.ts` (13 tests, 1 `it.failing`)
- `front-back-server/src/modules/taxes/infrastructure/rt03-profile-versions.integration.test.ts` (3 tests)
- `pkg-hook/src/hooks/useSales/helpers/rt03-bag-front-vs-back.test.ts` (5 tests)
- Este informe.

Ejecución: `npx jest --runInBand --forceExit <archivo>` (en pkg-hook: `npx jest <archivo>`).

## 8. Pendientes para el contador

- D-7: franquicia + no responsable → NO_GRAVADO.
- D-9: NO_GRAVADO por defecto sin marca.
- Responsabilidad de INC en restaurantes con categorías 56 (RT-03-01).
- Causación del INC a la bolsa en cortesía (RT-03-02).
- Tarifa de la bolsa en 2026 (73, supuesto del catálogo).

## 9. Remediación (fase 2)

- **H9 / RT-03-06 (N28): CORREGIDO.** `tax-report.query.ts`, en `taxReportRefundsSql`, ahora hace LEFT JOIN a `sale_tax_lines` por (venta, código) y toma la `family`/`dianCode` congeladas de la venta original. Si la venta no tiene familia congelada, cae al catálogo vigente.
  - Cubre el reporte, `byActivity` (fila Devoluciones) y la conciliación.
  - Los tests de N28 pasaron de `it.failing` a `it`. Se añadió un test del fallback para ventas antiguas.
- **H11 / RT-01-07 (parte tributaria): CORREGIDO.** `cents()` en `tax-report.ts`: NULL cuenta como 0; un valor no numérico lanza `TAX_REPORT_INVALID_AMOUNT`.
  - Afecta a ventas, devoluciones, `byActivity` y el ajuste de periodo de la conciliación.
- **H15 / RT-03-03: BLOQUEADO.** `product_extra` no tiene `taxCode` ni ningún campo fiscal. La única forma de reconocer una bolsa es su nombre, y eso es una heurística y una decisión de negocio; depende de R5.05.
- **Mutantes de los guards:** "familia de devolución ignorada" y "monto inválido → 0". Los dos mueren y la reversión se verificó con `cmp`.
