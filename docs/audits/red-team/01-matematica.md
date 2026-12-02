# Red team 01 — Matemática financiera

Fecha: 2026-12-01 · Rama `feat/tax-engine` (5 lotes sin commitear) · Solo SQLite/Node, sin Docker ni datos reales. No se editó código productivo.

## 1. Baseline (motor `exact-cart-totals`)

| Comando | Resultado | Tiempo |
|---|---|---|
| `npm test` (antes de RT) | 19 tests, 19 pass, 0 fail | 1,35 s |
| `npm run test:properties` (10.000 semillas) | 1 test, pass | 3,1 s |
| `npm test` (con archivo RT) | 29 tests: 26 pass, 0 fail, 3 todo (hallazgos RT-01-01..03) | ~2 s |

## 2. Matriz de cobertura

| Dimensión | Oráculo propio | Motor | Hook | Back |
|---|---|---|---|---|
| Precios diminutos (0,01–0,99) / enormes (≤ 10⁹ $) | sí | 100k | 10k | 5k |
| Cantidades grandes (100–5.000) | sí | sí | sí | — |
| Tarifas decimales (0,0001 %, 7,3125 %, 99,9999 %, aleatoria a 4 dec.) | sí | sí | % descuento | — |
| Incluido / excluido / PER_UNIT incluido y excluido | sí | sí | — | recibo |
| Extras con impuesto propio, cortesía, bolsa con 100 % | sí | sí | — | — |
| Descuento % (4 dec.), AMOUNT (incl. > elegible), 100 % | sí | sí | — | sí |
| Descuento local + IVA legacy + global (acumulado) | sí | 10k | — | — |
| NaN, ±Infinity, `''`, `' '`, null, undefined, `'1,000'`, `'0x10'`, `'1e400'`, bool, `{}`, `[]`, `'+5'`, `'.5'`, `'5.'`, dígitos árabes, `0.1+0.2` | — | 10 campos × 27 valores | sí | scalar |
| Cerca de `MAX_SAFE_INTEGER` | — | 5 casos | 100k round-trip | 100k round-trip |
| 5.000 líneas | sí | 1 caso (≈ 50–70 ms) | — | — |
| Orden de líneas / determinismo / no mutación de entrada | sí | 100k + 10k | — | — |
| Round trip string ↔ centavos ↔ number ↔ `Money` | — | cada campo `exact` | 100k | 100k + cada total |

## 3. Casos ejecutados

| Archivo / familia | Casos | Tiempo |
|---|---|---|
| Motor: monetario vs oráculo + invariantes + determinismo + no mutación | 100.000 | 17,3 s |
| Motor: descuento × impuesto (rejilla tasa × incluido × tipo × valor) | 10.000 | 0,5 s |
| Motor: residuos (2–40 líneas iguales/casi iguales, permutación) | 10.000 | 2,9 s |
| Motor: legacy acumulado (local + IVA + global) | 10.000 | < 1 s |
| Motor: matriz de inválidos | 270 | < 10 ms |
| Motor: extremos (MAX_SAFE, 5.000 líneas, bolsa 100 %) y límites | 15 | 0,14 s |
| **Total motor (`npm run test:properties:redteam`)** | **≈ 130.300** | **24,3 s** |
| Hook: diferencial carrito (exactLineAmount, multiplyMoneyCents, cartLinesTotal, motor) | 10.000 | 5,7 s |
| Hook: round trip moneyCents/settledMoneyCents/productMinor | 100.000 | 6,3 s |
| Hook: percentMoneyCents vs oráculo | 10.000 | 0,2 s |
| Back: motor → `Money.serialize` → recibo (`buildReceiptTotals`, `taxAddedRows`) | 5.000 | 3,5 s |
| Back: round trip scalar `Money` | 100.000 | 3,9 s |

Invariantes verificados en cada caso del motor (igualdad exacta en BigInt, sin tolerancias):
total = subtotal − descuento + impuesto excluido; Σ netTotal de líneas = netTotal; Σ por tienda = netTotal; payable = neto + domicilio + propina; productNet + extraNet = subtotal − descuento; Σ taxSummary.tax = taxTotal y Σ base = taxBase; filas de resumen = las del oráculo; descuento ≤ elegible (global y por línea); base e impuesto por línea y por extra = oráculo; ningún número no finito; número público = `exact`; `formatMinor(minor(exact)) = exact`; determinismo bit a bit; el motor no muta la entrada.

Orden de líneas: subtotal, elegible y descuento son invariantes en el 100 % de las permutaciones. netTotal cambió en **2 de 10.000** casos con tarifa incluida/excluida: el desempate del mayor residuo asigna el centavo a otra línea y el impuesto se redondea por línea (diferencia legítima documentada en SPEC §13, MON-7). Cada permutación coincide exactamente con el oráculo del orden permutado. Sin impuesto o con tarifa 0, netTotal no depende del orden.

**Resultado: 0 discrepancias motor ↔ oráculo en 130.000 casos válidos.**

## 4. Diferencial motor ↔ hook ↔ recibo ↔ `Money`

| Par | Resultado | Diferencias legítimas |
|---|---|---|
| `exactLineAmount` / `multiplyMoneyCents` ↔ oráculo | idénticos en 10.000 carritos | — |
| `cartLinesTotal` ↔ motor `subtotal` ↔ oráculo | idénticos | `cartLinesTotal` suma bruto (sin descuento ni impuesto excluido); el motor no |
| `moneyCents` ↔ motor `minor` | idénticos con entradas de 2 decimales | `moneyCents` redondea half-up más decimales; `minor` los rechaza (RT-01-05) |
| motor number público → `Money.serialize` | igual a `exact` en todos los campos | — |
| `buildReceiptTotals` ↔ motor `payableTotal` | idéntico | el recibo no recalcula; `taxAddedRows` cae a "Impuestos:" si hay incluido |
| `percentMoneyCents` ↔ `percentMinor` ↔ oráculo | idénticos en 10.000 | — |

## 5. Hallazgos

### REPRODUCIDOS

**RT-01-01 · P2 · exact-cart-totals + front-back-server** — Un precio positivo menor de medio centavo liquida en 0.
- `exact-cart-totals/src/money.ts:21` (`quantize` half-up), invocado con `fractionPolicy: 'half-up'` en `front-back-server/src/modules/status_order/application/sale-pricing.ts:14`.
- Entrada: `computeCartTotals([{shoppingCartId:'a', priceProduct:'0.001', cantProducts:1}], {pricingMode:'pos'})`. También `'0.004'` y el número `0.004`.
- Esperado: rechazo, porque un precio positivo nunca debe dar 0. Obtenido: `netTotal "0.00"`. Diferencia: −0,001 por unidad. Con `'0.004'` × 2 se obtiene 0,01 en vez de 0,008: se acumula de forma distinta según la cantidad.
- Causa raíz: el back cobra con `half-up`, que cuantiza el producto precio × q en vez de rechazarlo. Es el problema MON-9 de la SPEC y sigue abierto.
- Explotación: requiere un precio con más de 2 decimales en el catálogo. En SQLite, DECIMAL se guarda como REAL; que pueda escribirse queda como SOSPECHA.
- Prueba: `exact-cart-totals/test/red-team-properties.test.mjs`, test "RT-01-01" (todo).

**RT-01-02 · P2 · exact-cart-totals** — `computeLineTax` convierte una cantidad inválida en 0 y calcula impuesto 0.
- `exact-cart-totals/src/tax.ts:69` (`const q = Number(quantity)`).
- Entrada: `computeLineTax('100', {code:'INC_BOLSA', kind:'PER_UNIT', amountPerUnit:73, included:false}, q)` con `q ∈ {'', null, false, ' ', []}`.
- Esperado: rechazo. Obtenido: `amount "0.00"`, porque `Number('') = 0`. Diferencia: −73 por unidad de bolsa. Con un IVA incluido el resultado es el mismo para todo PER_UNIT.
- Causa raíz: no aplica `decimal()` antes de `Number`, al contrario que `qty()` en `cart-totals.ts:83`.
- Consumidor expuesto: `pkg-hook/src/hooks/useTableSessions/taxes.ts:92` (`item.quantity`, vista de impuestos de la mesa). El back pasa el literal 1.
- Prueba: test "RT-01-02" (todo).

**RT-01-03 · P3 · exact-cart-totals + pkg-hook** — El tope 0–100 % se valida con `Number()`.
- `exact-cart-totals/src/money.ts:32` y `pkg-hook/src/hooks/useSales/helpers/money-minor.utils.ts:44`.
- Entrada: descuento `{type:'PERCENT', value:'100.00000000000000001'}`, o `vat:'100.000000000000000001'` en modo legacy.
- Esperado: rechazo, igual que con `'100.0001'`. Obtenido: se acepta (Number → 100). El IVA legacy del 100 % se aplica y el descuento se limita al elegible.
- Impacto monetario: 0 en montos reales. Es una validación inconsistente.
- Pruebas: "RT-01-03" (todo, motor) y `test.failing` en el hook.

**RT-01-05 · P3 · pkg-hook** — `moneyCents` y `cartLinesTotal` redondean en silencio importes no canónicos.
- `pkg-hook/src/hooks/useSales/helpers/money-minor.utils.ts:34-37` y `:96-121`.
- Entrada: `cartLinesTotal([{pId:'p', ProPrice:'0.004', totalExtra:0}])` → `{total:0, issue:''}`. `moneyCents(0.1+0.2)` → 30.
- Esperado: `issue` no vacío o rechazo. Obtenido: total 0 sin bloqueo.
- Causa raíz: aplica half-up en la frontera en vez de la política `reject` de `settledMoneyCents`. El impacto real es bajo, porque `ProPrice` lo produce `exactLineAmount` con 2 decimales.
- Prueba: `test.failing` RT-01-05 y RT-01-05b en el hook.

**RT-01-06 · P2 · front-back-server** — El recibo imprime 0 cuando un total es inválido.
- `front-back-server/src/modules/pos_print_core/domain/services/receipt-totals.ts:57-60` (`fin`: si no es finito, devuelve 0).
- Entrada: una vista con `payableTotal: NaN`, `gross: Number('abc')` o `addedTotal: Number('1,000')`.
- Esperado: lanzar un error, porque la venta no debe imprimirse. Obtenido: subtotal, total e impuestos 0 en el ticket y en la factura por WhatsApp.
- Cadena: `sale-tax-summary.ts:20-21,39-40` pasa `Number(row.base/tax)` sin validar.
- Prueba: `test.failing` RT-01-06 del back.

**RT-01-07 · P2 · front-back-server** — El reporte tributario descarta agregados no numéricos y los cuenta como 0.
- `front-back-server/src/modules/taxes/domain/tax-report.ts:199-202` (`cents`: si no es finito, devuelve 0). Lo usan `:179, 240-247, 295-334`.
- Entrada: `buildTaxReport({sales:[{taxCode:'IVA_19', taxKind:'PERCENT', rate:19, base:'1,000', tax:'abc'}]})`.
- Esperado: lanzar un error. Obtenido: `salesTax 0`, y la conciliación con el libro mostraría una diferencia sin causa.
- Prueba: `test.failing` RT-01-07 del back.

**RT-01-08 · P3 · front-back-server** — `Money.serialize` acepta fracciones reales de centavo en montos grandes.
- `front-back-server/src/shared/infrastructure/graphql/scalars/money.scalar.ts:34` (la tolerancia relativa `|x|·4ε` supera 0,5 centavos desde unos 5,6·10¹² $).
- Entrada: `serialize(10000000000000.004)`.
- Esperado: rechazo. Obtenido: `"10000000000000.00"`. Diferencia: −0,004.
- Prueba: `test.failing` RT-01-08 del back.

### SOSPECHAS (sin reproducción de extremo a extremo)
- **S-01 · P2** · `pkg-hook/src/hooks/useSales/index.ts:1281-1286` (`convertMoney`) borra todo `.` de un texto sin validar la agrupación es-CO: `'1500.50'` → 150050 y `'15.00'` → 1500. Se usa para `valueDelivery` (`:1680`) cuando no hay cobro automático. Sin `deliveryTerms`, el back lo acepta tal cual (`delivery-settlement.ts:58`). `cash-checkout.utils.ts:33` sí exige agrupación válida (`LOCAL_MONEY`). Falta confirmar si el estado puede contener decimales con punto.
- **S-02 · P3** · El motor acepta `'1.000'` como 1,00, porque es un decimal canónico. En es-CO puede leerse como 1.000 $. No hay en el back una vía que envíe texto formateado: el riesgo queda solo en las entradas.
- **S-03 · P3** · `status_order/application/order-total.ts:44-47, 182`: convierte lo inválido en 0 y redondea el descuento a pesos enteros con float. `computeDiscountAmount`/`computeNetTotal` no tienen consumidores productivos (código muerto). La migración `20261108093000-backfill-discount-net-total.migration.ts:119` aplica la misma regla, ya commiteada y de carácter histórico.
- **S-04 · P3** · `pkg-hook/src/hooks/useSales/usePendingOrders.ts:70-73` (`toMoney`): lo inválido se muestra como 0 en los pedidos pendientes. `useSales/index.ts:1922-1923` usa `Number(..) || 0` al guardar el descuento del pendiente.
- **S-05 · P3** · `useSales/helpers/table-session-cart.utils.ts:141,144`: `Math.trunc(Number(qty))` trunca 1,9 a 1 sin avisar.
- **S-06 · P3** · `taxes/domain/sale-tax-snapshot.ts:50`: `Number(amountPerUnit ?? 0)` persistiría una bolsa de 0 si el snapshot llegara sin monto. El motor lo rechaza antes, así que no se puede alcanzar con el flujo actual.

## 6. Clasificación de `Number`/`parseFloat`/`Math.round`/`toFixed` financieros

| Riesgo | Ubicación | Motivo |
|---|---|---|
| Seguro | motor `money.ts` (exponente, `moneyNumber` con round trip), `cart-totals.ts:83,106` (tras `decimal()`), `tax.ts:43` (solo visual), back `sale-pricing-policy.ts:17` (con round trip), `report-data.helpers.ts:379` (`Number(bigint)/100` ≤ 9·10¹³), `tax-report.ts:174,274-275` (`Math.round` sobre valores ya exactos en centavos), hook `apply-discount-to-cart.utils.ts:18`, `cash-checkout.utils.ts:46` (regex estricta), `table-session-cart.utils.ts:60,69` (`reject`) | error < 0,5 centavos o validado antes |
| P2 | motor `tax.ts:69` (RT-01-02); back `receipt-totals.ts:57` (RT-01-06), `tax-report.ts:199` (RT-01-07); hook `useSales/index.ts:1281` (S-01) | lo inválido termina en 0, o cambia la escala ×100 |
| P3 | motor `money.ts:32` (RT-01-03), `cart-totals.ts:112` (heurística de cortesía); back `money.scalar.ts:34` (RT-01-08), `tax-preview.ts:19` (`toFixed`, solo vista previa), `taxes.resolver.ts:85` (`ProPrice` null → 0 en la vista previa), `sale-pricing.ts:34-35,48,58` (claves y comparaciones), `register-sale.usecase.ts:130` (con NaN se salta el guard, pero el motor lo rechaza), `report-data.service.ts:322,336,413-414,577,623-624,732` (exportación: deja pasar NaN o usa float de inventario), `order-total.ts` (S-03); hook `useSales/index.ts:632,1331,1922-1923`, `usePendingOrders.ts:72`, `apply-discount-to-cart.utils.ts:122` (porcentaje visual), `money-minor.utils.ts:34,44` (RT-01-05/03) | solo vista previa o visual, código muerto, o error acotado |

## 7. Mutation testing

Se mutó `dist/index.js` en una copia aislada (`$CLAUDE_JOB_DIR/tmp/ect`). El archivo se restauró con `cmp` y el repo no cambió. Suite existente = `properties.test.mjs` (10.000 semillas) + `tax.test.mjs`. Suite RT = `red-team-properties.test.mjs` (20.000 monetarios, 10.000 combinaciones, 10.000 residuos y 10.000 legacy).

| Mutante | Existente | RT |
|---|---|---|
| M01 half-up → trunc (`quantize`) | muerto | muerto |
| M02 `>=` → `>` (half-down) | muerto | muerto |
| M03 `divHalfUp` → trunc (impuesto) | muerto | muerto |
| M04 sin tope descuento ≤ elegible | muerto | muerto |
| M05 impuesto excluido sumado dos veces | muerto | muerto |
| M06 signo: neto = bruto + descuento | muerto | muerto |
| M07 sin exclusión PER_UNIT del elegible | muerto | muerto |
| M08 incluido ignora la tasa | muerto | muerto |
| M09 desempate del reparto invertido | **vivo** | muerto |
| M10 reparto sin tope `out < base` | vivo | vivo (**equivalente**: con amount < total, ⌊b·a/t⌋ + 1 ≤ b, y las bases 0 tienen resto 0 y nunca llegan a recibir) |
| M11 bolsa cobrada en cortesía | muerto | muerto |
| M12 tope compartido sin restar la bolsa incluida | muerto | muerto |
| M13 bolsa = amountPerUnit (sin × q) | muerto | muerto |
| M14 sin control bolsa incluida > neto | muerto | muerto |
| M15 excluido truncado | muerto | muerto |
| M16 tope de tasa off-by-one (rechaza 100 %) | muerto | muerto |
| M17 tope % de descuento 100 → 101 | **vivo** | muerto |
| M18 total legacy sin descuento local | muerto | muerto |

Suite existente: 15/18 muertos (2 sobrevivientes reales: M09, M17). Suite RT: 17/18 muertos (el sobreviviente M10 es equivalente). Combinadas: 17/17 de los no equivalentes.

## 8. Archivos de prueba creados

- `exact-cart-totals/test/red-team-properties.test.mjs`. Corre con `npm run test:properties:redteam` (`RT_FULL=1`). `npm test` usa conteos reducidos (2.000/500/500) y los 3 hallazgos aparecen como `todo`, sin romper la suite. Para reproducir una semilla: `RT_SEED=<k> node --test test/red-team-properties.test.mjs`. Se pueden fijar conteos con `RT_MONEY`, `RT_COMBO` y `RT_RESIDUE`, y `RT_VERBOSE=1` vuelca la matriz de inválidos.
- `exact-cart-totals/package.json`: se añadió solo el script `test:properties:redteam`.
- `pkg-hook/src/hooks/useSales/helpers/money-minor.redteam.test.ts`. Corre con `npx jest --runInBand src/hooks/useSales/helpers/money-minor.redteam.test.ts` (7 tests, 12 s; `RT_SEEDS` configurable).
- `front-back-server/src/shared/infrastructure/graphql/scalars/money.redteam.test.ts`. Corre con `npx jest --runInBand src/shared/infrastructure/graphql/scalars/money.redteam.test.ts` (7 tests, 9 s). Aparece **staged** (`A`) en git: no lo añadí yo, así que algún proceso ajeno hizo `git add`.

Los hallazgos usan `todo` (node) o `test.failing` (jest): las suites quedan en verde mientras el defecto exista. Cuando se corrija, hay que cambiarlos a pruebas normales.
