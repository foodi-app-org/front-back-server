# Resultados de benchmarks de persistencia

Scripts y uso: `scripts/bench/README.md`. Todas las mediciones de este archivo son **provisionales**: Apple M4, 16 GB, SSD interno, macOS, Node 22.23.5, `sqlite3@5.1.7` (SQLite 3.44.2). Falta repetirlas en el equipo Windows de referencia (Core i3 / Ryzen 3, 8 GB, SSD 256 GB) y con el binario empaquetado (Node 16).

## 2026-12-07 — Escenario de 100.000 ventas (esquema real)

Generado con `generate.js --sales 100000 --products 10000 --seed 20261207`.

| Tabla | Filas |
|---|---|
| orders_statuses | 100.000 |
| shopping_carts / product_models_sold | 1.539.977 (15,4 líneas por venta) |
| products_extras_sold | 2.315.033 |
| products_optional_extras_sold | 1.539.938 |
| products_sub_optional_extras_sold | 2.309.905 |
| sale_tax_lines | 296.915 |
| stock_history | 3.855.010 |

Sumas de control: bruto 61.202.460.900; neto 59.479.963.250; impuesto 4.701.992.909; propina 60.002.000.
Tamaño: 4.750 MB (≈ 47 KB por venta). Generación: 220 s.

### Lecturas: V0 (esquema actual) frente a V1 (índices de `indexes.sql` + ANALYZE)

Milisegundos. `cache_size` por defecto (2 MB), `synchronous=NORMAL`, conexión reutilizada salvo «frío».

| Consulta | V0 p50 | V0 p95 | V1 p50 | V1 p95 | Plan V0 → V1 |
|---|---|---|---|---|---|
| Ticket: cabecera por pCodeRef | 0,03 | 0,04 | 0,03 | 0,03 | SEARCH (índice único) |
| Ticket: líneas + complementos (JOIN) | 14.853 | 14.853 | 2,55 | 4,83 | SCAN carts + índices automáticos → SEARCH |
| Ticket: líneas + complementos (frío) | 11.486 | 11.486 | 2,42 | 3,60 | ídem |
| Ticket: impuestos por venta | 0,58 | 1,18 | 0,19 | 1,39 | SEARCH |
| Listado de ventas de un día (~91 filas) | 0,71 | 1,63 | 0,19 | 0,36 | SEARCH por createdAt |
| Producto: contiene (LIKE %x%) | 1,94 | 2,69 | 6,78 | 7,61 | SCAN (10.000 productos) |
| Producto: COUNT de la búsqueda | 1,86 | 1,96 | 6,51 | 6,80 | SCAN |
| Producto: prefijo | 1,96 | 2,17 | 0,46 | 0,54 | SCAN → SEARCH |
| Producto por código de barras | 1,23 | 1,34 | 0,03 | 0,04 | SCAN → SEARCH |
| Producto por referencia | 1,09 | 1,17 | 0,03 | 0,03 | SCAN → SEARCH |
| Extras del producto | 1,68 | 1,78 | 0,03 | 0,15 | SCAN → SEARCH |
| Opcionales y subopcionales del producto | 225 | 230 | 0,06 | 0,28 | SCAN + índice automático → SEARCH |
| Kardex del producto (50 últimos) | 228 | 380 | 0,18 | 0,37 | SCAN + orden temporal → SEARCH |
| Kardex por documento de venta | 278 | 532 | 0,10 | 0,17 | SCAN → SEARCH |
| Reporte diario | 0,04 | 0,08 | 0,02 | 0,04 | SEARCH |
| Reporte trimestral | 1,27 | 12,4 | 1,12 | 1,49 | SEARCH |
| Reporte anual | 5,47 | 37,1 | 4,60 | 9,75 | SEARCH |
| Kardex trimestral (suma) | 331 | 352 | 26,8 | 26,9 | SCAN → SEARCH |

Con solo 2.000 ventas el ticket V0 ya tarda 123 ms (p50).

La búsqueda «contiene» empeora con V1 porque el planificador recorre el índice `(pState, pName)` y luego la tabla; se resuelve con FTS5 (abajo), no con un B-tree.

### Costo de crear los índices (100.000 ventas)

| Índice | Tiempo |
|---|---|
| bx_carts_ref | 0,70 s |
| bx_carts_pid | 0,64 s |
| bx_sold_ref | 3,54 s |
| bx_extras_sold_pid | 2,08 s |
| bx_optional_sold_pid | 1,28 s |
| bx_sub_optional_sold_parent | 2,30 s |
| bx_kardex_unit_date | 4,67 s |
| bx_kardex_source | 3,58 s |
| bx_kardex_date | 1,19 s |
| índices de catálogo (7) | < 0,2 s cada uno |
| ANALYZE | 7,58 s |
| Espacio añadido | 968 MB (+20 %) |

### Escritura de una venta (≈130 filas, SQL directo, conexión reutilizada, caché 2 MB)

Medición A/B alternada con calentamiento, sin otra carga en el equipo:

| Variante | p50 | p95 | p99 |
|---|---|---|---|
| Ronda 1, con los 9 índices nuevos | 65,1 | 129,2 | 149,3 |
| Ronda 1, sin índices nuevos | 21,0 | 69,6 | 105,6 |
| Ronda 2, con los 9 índices nuevos | 62,4 | 122,9 | 152,1 |
| Ronda 2, sin índices nuevos | 19,0 | 59,3 | 70,3 |

Un índice cada vez (los valores base varían entre 10 y 21 ms por deriva de caché; sirven para ordenar, no como cifra exacta):

| Único índice presente | p50 | p95 |
|---|---|---|
| bx_carts_ref | 15,7 | 56,7 |
| bx_carts_pid | 14,5 | 48,1 |
| bx_sold_ref | 11,0 | 39,0 |
| bx_extras_sold_pid | 9,8 | 39,8 |
| bx_optional_sold_pid | 10,1 | 40,4 |
| bx_sub_optional_sold_parent | 29,0 | 56,5 |
| bx_kardex_unit_date | 44,2 | 72,6 |
| bx_kardex_source | 12,8 | 53,3 |
| bx_kardex_date | 10,7 | 51,9 |

Conclusión provisional: los índices triplican el tiempo de escritura con la caché por defecto de 2 MB. Los dos caros son `stock_history(pId, createdAt)` y `products_sub_optional_extras_sold(opExPid)`: claves aleatorias sobre árboles grandes. Pendiente: repetir con `cache_size` mayor y en el equipo de referencia antes de fijar el conjunto.

`synchronous=FULL` frente a `NORMAL` no mostró diferencia en macOS (p50 9,5 frente a 10,2 ms sin índices nuevos). No es concluyente: macOS no fuerza el vaciado físico con `fsync` salvo `PRAGMA fullfsync`. Debe medirse en Windows.

Una medición anterior de «un índice menos cada vez» se descartó: corría a la vez que la simulación de esquema y mostraba deriva.

### FTS5 sobre el catálogo (10.000 productos; contenido externo)

| Variante | Construcción | Tamaño | Consulta | p50 | p95 |
|---|---|---|---|---|---|
| unicode61 + prefijos 2/3/4 | 30 ms | 1,9 MB | prefijo de palabra (50 filas) | 0,80 | 0,84 |
| | | | dos términos | 0,09 | 0,11 |
| | | | código de barras | 0,07 | 0,07 |
| trigram | 15 ms | < 1 MB | subcadena de 4 caracteres | 0,85 | 0,89 |
| | | | número de referencia | 0,08 | 0,45 |

El tokenizador `trigram` funciona en 3.44.2 (comprobado al ejecutarlo). Falta medir con 1 M de productos.

### Almacenamiento por venta (15,4 líneas)

Bytes por venta, tablas e índices mayores (V1):

| Objeto | Bytes |
|---|---|
| product_models_sold | 10.870 (+802 PK, +398 índice pCodeRef) |
| stock_history | 8.170 (+2.012 PK, +5.846 en tres índices nuevos) |
| products_sub_optional_extras_sold | 7.534 (+1.205 PK, +1.087) |
| products_extras_sold | 6.544 (+1.208 PK, +1.089) |
| shopping_carts | 3.841 (+803 PK, +465, +724) |
| products_optional_extras_sold | 3.841 (+802 PK, +724) |
| sale_tax_lines | 600 (+470 índices) |
| orders_statuses | 282 |

Línea vendida actual frente a delgada + snapshot (muestra de 2.000 ventas):

| Variante | Bytes por venta |
|---|---|
| Línea actual (60 columnas) | 10.504 |
| Línea delgada (27 columnas) | 4.864 |
| Snapshot JSON en texto | 7.582 (payload medio 5.725; máximo 10.840) |
| Snapshot JSON con deflate | ≈ 1.300 (0,05 ms comprimir; 0,03 ms descomprimir + parsear) |
| Delgada + snapshot en texto | 12.446 → **+18 %** sobre la línea actual |
| Delgada + snapshot comprimido | ≈ 6.200 → **−41 %** sobre la línea actual |

El snapshot en texto anula el ahorro: solo se justifica comprimido. Los datos sintéticos se comprimen mejor que los reales; debe repetirse con nombres reales.

Proyección lineal del esquema actual con índices V1: 1 M de ventas ≈ 57 GB; 10 M ≈ 570 GB. Los complementos vendidos y el kardex suman más que las líneas: cada fila repite `idStore` (36 bytes), dos fechas de 30 caracteres, `pCodeRef` e identificadores UUID de texto.

## 2026-12-07 — Conexiones y pragmas de Sequelize (`sequelize-connections.js`)

- Las consultas sueltas reutilizan una conexión; cada transacción abre una conexión física nueva (3 transacciones → 3 conexiones).
- Conexión nueva: `synchronous=2` (FULL), `foreign_keys=1`, `busy_timeout=1000`.
- `synchronous` y `busy_timeout` son por conexión; `journal_mode=WAL` persiste en el archivo.
- `PRAGMA synchronous` dentro de una transacción falla: «Safety level may not be changed inside a transaction».

## 2026-12-07 — Crecimiento del esquema (`schema-growth.js`)

Salida completa: `schema-growth-2026-12-07-m4.txt`. Análisis: vault, `ADR-P9-modelo-multi-tenant-y-crecimiento-del-esquema`.

## 2026-12-07 — Prototipo inicial (esquema simplificado, 300.000 ventas × 8 líneas)

Ticket: esquema sin índices p50 90 ms; tabla única indexada 0,08 ms; 8 particiones + directorio 0,34 ms. Conexión nueva: 1,55 ms con 400 tablas, 6,9 ms con 1.500, 40 ms con 5.000.

## Pendiente de medir

- Escritura con `cache_size` de 16, 64 y 256 MB; conjunto mínimo de índices.
- Catálogo de 1 M de productos (búsqueda B-tree y FTS5).
- 1 M de ventas (≈ 47 GB). 10 M (≈ 470 GB) no cabe en el equipo actual: queda el script.
- Caso de uso real `RegisterSaleUseCase` (no solo SQL directo).
- Concurrencia de 1, 4 y 12 cajas; recuperación tras `kill -9`.
- Equipo Windows de referencia; 4 GB de RAM; disco lento; binario Node 16.

## 2026-12-07 (segunda sesión) — Escritura según `cache_size`, disco externo USB

Misma base regenerada (mismos conteos y sumas) en un SSD externo. A/B alternado, 150 ventas por medición, sin otra carga. JSON en `resultados-m4.jsonl`.

| cache_size | Con 9 índices p50 / p95 | Sin índices nuevos p50 / p95 |
|---|---|---|
| 2 MB (actual) | 10,8–38,5 / 129–156 | 4,7–7,0 / 102–107 |
| 16 MB | 10,3–11,3 / 131–132 | 4,8–4,9 / 98–108 |
| 64 MB | 11,2–12,6 / 135 | 5,0–6,4 / 102–108 |
| 256 MB | 18,1–24,6 / 150–165 | 9,5–13,4 / 105–109 |

Lectura:
- Los índices duplican el p50 (5 → 11 ms) y suben el p95 un 25–30 %. Sigue por debajo de 200 ms en este equipo.
- `cache_size` no es una palanca aquí (16 GB de RAM: la caché del sistema operativo hace el trabajo); 256 MB empeora. Debe decidirse en el equipo de 8 y 4 GB.
- El p95 (~100 ms incluso sin índices) lo fijan las pausas periódicas de checkpoint del WAL, no los índices: la palanca es cuándo y cómo se hace el checkpoint (`wal_autocheckpoint`, checkpoint fuera de la venta).
- Las cifras absolutas difieren de la primera sesión (disco interno: 20 → 63 ms p50): la variación entre discos y sesiones es mayor que el efecto de un índice individual. Las decisiones se toman por orden de magnitud y se confirman en el equipo de referencia.

Referencia del caso de uso real: la prueba `concurrent-sales.integration.test.ts` registra 12 ventas concurrentes de 2 líneas por el resolver real en 251 ms (≈ 21 ms por venta) sobre una base vacía.

## 2026-12-07 (segunda sesión) — Bytes por columna y prototipo de entidades ligeras

Bytes de datos por venta (100.000 ventas; sin contar índices):

| Tabla | Filas por venta | Datos | En disco | Columnas mayores |
|---|---|---|---|---|
| product_models_sold | 15,9 | 8.659 | 10.847 | ProDescription 2.095; ProImage 1.206; pId, optionalProductId, idStore, carProId 571 cada una; createdAt + updatedAt 952 |
| stock_history | 39,7 | 7.067 | 8.153 | pId 1.430; id 1.430; createdAt + updatedAt 2.384; sourceDocId 632; meta 596; type 357 |
| products_sub_optional_extras_sold | 23,8 | 6.853 | 7.518 | cinco identificadores de 857 cada uno; fechas 1.428 |
| products_extras_sold | 23,9 | 6.114 | 6.530 | cuatro identificadores de 859; fechas 1.432; pCodeRef 380 |
| products_optional_extras_sold | 15,9 | 3.442 | 3.833 | tres identificadores de 571; fechas 952 |
| shopping_carts | 15,9 | 3.421 | 3.833 | tres identificadores de 571; fechas 952; dos referencias de 317 |
| sale_tax_lines | 3,1 | 544 | 599 | tres identificadores de 110 |
| orders_statuses | 1,0 | 239 | 281 | — |

Prototipo de entidades ligeras (`lean.sqlite`, 5.000 ventas, mismos datos, SQLite 3.51 CLI): **10.702 bytes por venta con todos sus índices**. Desglose en el vault, ADR-P10. No se ha medido todavía lectura ni escritura con ese esquema.

## 2026-12-07 (segunda sesión) — Ensayo de limpieza sobre copia

`scripts/maintenance/orphan-tenants.js --apply` sobre una copia (API de respaldo): 9 tablas `report_jobs` vacías eliminadas; 357 tablas restantes con filas y sumas iguales; integridad ok; 71.364.608 → 6.856.704 bytes.

## 2026-12-07 (tercera sesión) — Checkpoints del WAL y `PRAGMA optimize`

`run.js --phase ckpt` sobre 100.000 ventas, `synchronous=FULL`, SSD externo USB, con los 9 índices de prueba. Milisegundos por venta (≈130 filas).

Ventas seguidas (20 ms entre una y otra):

| Estrategia | p50 | p95 | p99 | WAL máximo |
|---|---|---|---|---|
| autocheckpoint 1.000 páginas (valor por defecto) | 64,0 | 191,3 | 240,8 | 9 MB |
| autocheckpoint 4.000 | 40,1 | 333,2 | 363,1 | 19 MB |
| autocheckpoint 16.000 | 30,0 | 61,8 | 1.181 | 65 MB |
| 4.000 + PASSIVE en segundo plano cada 1 s | 27,8 | 322,9 | 364,7 | 28 MB |
| 16.000 + PASSIVE en segundo plano cada 1 s | 29,0 | 66,1 | 1.174 | 78 MB |
| sin autocheckpoint + PASSIVE cada 1 s | 31,0 | 72,7 | 82,4 | 390 MB (el segundo plano no alcanza) |

A ritmo de caja (300 ms entre ventas):

| Estrategia | p50 | p95 | p99 | WAL máximo |
|---|---|---|---|---|
| autocheckpoint 1.000 (valor por defecto) | 37,0 | 176,7 | 199,1 | 6,5 MB |
| 1.000 + PASSIVE cada 1 s | 30,6 | 136,7 | 167,5 | 7,7 MB |
| 4.000 + PASSIVE cada 1 s (adoptado) | 26,9 | 112,6 | 145,3 | 18 MB |

Lectura: subir el umbral solo aplaza la pausa y la hace mayor. Quitar la red de seguridad deja crecer el WAL sin límite bajo carga continua. Se adopta umbral 4.000 + checkpoint pasivo cada segundo; el p95 con FULL queda cerca del objetivo de 200 ms **en este disco**, así que la validación en Windows es obligatoria.

`PRAGMA optimize` tras 50 ventas: 4.093 ms con `analysis_limit=0`; 2,2 ms con 400; `ANALYZE` completo con límite 400: 26 ms.

## 2026-12-08 — Escenario de 1 M de ventas (esquema anterior), Mac M4, disco externo USB

Provisional (no es el equipo de referencia). Base sintética `s1m.sqlite`: 1.000.000 ventas, 100.000 productos, 15,4 M líneas, 23,2 M extras vendidos; 47,2 GB antes de índices, 57 GB después. Generación: 11,1 h. Datos crudos: `/Volumes/Externo/bench-pos/resultados-1m-m4.jsonl`, registro `bench1m.log`. Mide el esquema de venta **anterior** a ADR-P10 (referencia); catálogo y kardex sí son los de producción.

| Consulta | V0 p95 (ms) | V1 p95 (ms) | Nota |
|---|---:|---:|---|
| Producto por código de barras | 10,4 | 0,24 | índice |
| Producto por referencia | 9,2 | 0,22 | índice |
| Búsqueda por prefijo | 12,7 | 0,47 | índice |
| Búsqueda «contiene» | 16,9 | **87,8** | **regresión**: el planificador recorre `bx_product_state_name` por `pState>?` en vez de la tabla |
| COUNT de búsqueda | 16,4 | **87,1** | misma causa |
| Extras del producto | 15,0 | 0,74 | índice |
| Opcionales y subopcionales | 3.269 | 2,3 | índice |
| Kardex del producto (50) | 43.018 | 16,1 | índice |
| Kardex por documento | 29.424 | 1,1 | índice |
| Kardex trimestral (suma) | 30.588 | **7.926** | sigue fuera de objetivo: necesita agregado o partición del kardex |
| Reporte anual | 967 | 807 | rango por índice, volumen alto |
| Ticket (impuestos) | 0,81 | 0,82 | ya indexado |

Escritura de venta completa (p95, ms): antes de índices 153–163; **después 215–247** (objetivo 200). Con 57 GB y ~15 líneas por venta, cada índice añadido sobre tablas de venta y kardex encarece la escritura. `synchronous=FULL` no es más lento que `NORMAL` (215 vs 247 tras índices).

Conclusiones y acciones:
1. **Hecho:** la búsqueda de productos (`products/.../sequelize.controller.repository.ts`, `getAll`) filtra el estado con `+"pState" > 0`, que deja al planificador fuera del índice `(pState, pName)`. Medido en esta base (40 términos): p95 88,2 → 16,9 ms (lista) y 83,7 → 16,6 ms (conteo). El prefijo y los códigos siguen usando sus índices. FTS5 sigue diferido hasta medir 1 M de productos (ADR-P8).
2. **Hecho:** kardex por rango con índice cubriente `("createdAt","type","delta")` en lugar de `("createdAt")` (migración `stock/.../20261208110000-stock-history-date-cover.ts`; mismo número de índices que escribir). 38,6 M movimientos, mínimo de 3 corridas forzando cada índice:

   | Consulta de producción | Solo fecha | Cubriente |
   |---|---:|---:|
   | Suma de un trimestre | 6.353 ms | 86 ms |
   | Movimientos por día de un trimestre (`findStockMovementsByDay`) | 7.577 ms | 1.001 ms |
   | Comparación semanal, 8 semanas (`weeklyStockSql`) | 284–2.465 ms | 180 ms |

   Crear el índice sobre 38,6 M filas: 66 s (una vez, en la migración). Con esto el kardex no necesita todavía su grupo de particiones: se reevalúa con ADR-P11 si los movimientos por día de un trimestre superan 1 s en el equipo de referencia.
3. Escritura: medir de nuevo sobre el historial ligero (ADR-P10: 16,7 KB/venta frente a 47 KB), que es el esquema que usa la aplicación; el resultado de esta tabla no aplica directamente.

## Pedidos recientes (getDashboardRecentOrders), 2026-12-20, Mac M4, disco interno, en caliente

`scripts/bench/recent-orders.js` (repositorio real; `--before` = HEAD). 4 trimestres de 2026, estados mixtos, 1–4 líneas, rollup reconstruido. 30 corridas, p50/p95 en ms.

| Escenario (1 M ventas) | Antes | Después |
|---|---|---|
| Mes · página 1 | 404 / 440 (29 SQL) | 3,9 / 6,2 (18 SQL) |
| Año · página 1 | 33 / 35 (41 SQL) | 32 / 47 (9 SQL) |
| Año · página 50 (offset → cursor) | 34 / 44 | 32 / 34 |
| Código exacto | 5.834 / 9.083 | 0,5 / 0,8 |
| Búsqueda parcial (año) | 5.225 / 9.769 | 1.769 / 3.237 |
| Sin coincidencias (año) | 3.574 / 5.368 | 2.105 / 3.602 |
| Sin coincidencias (mes) | 261 / 352 | 177 / 210 |

Recorrido por cursor Q3→Q4: 16.303 ventas, 0 duplicados, mismo orden que `sale_index` ordenado. Índice candidato (no aplicado) `("idStatus","partitionKey","createdAtMs","saleNo","pCodeRef")` reemplazando `status_period`: sin coincidencias por año 2,3 s → 0,13 s; 103 MB frente a 93 MB por 1 M ventas.
