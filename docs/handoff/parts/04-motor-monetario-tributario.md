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
