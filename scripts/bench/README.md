# Benchmarks de persistencia (SQLite)

Scripts reproducibles, sin dependencias fuera de las del backend (`sqlite3`, `sequelize`). No tocan la base de la aplicación: trabajan sobre el archivo que se les indique.

Contexto y resultados: vault `POS-Knowledge-Base/05-Databases/Particionamiento/` y `docs/bench/RESULTADOS.md`.

## Requisitos

- Node (el del desarrollo o el del binario empaquetado) y `npm install` hecho en `front-back-server`.
- Disco libre: ~46 KB por venta generada (100.000 ventas ≈ 4,7 GB; 1 M ≈ 47 GB; 10 M ≈ 470 GB) más ~20 % para los índices de V1.

## Archivos

| Archivo | Qué hace |
|---|---|
| `schema/tenant-schema.sql`, `schema/public-schema.sql` | DDL real (tablas, índices, triggers) extraído de una base creada por las migraciones. Sin datos. Regenerar cuando cambien las migraciones |
| `generate.js` | Datos sintéticos deterministas por semilla sobre ese esquema |
| `indexes.sql` | Índices candidatos (variante V1) |
| `run.js` | Mediciones p50/p95/p99 + `EXPLAIN QUERY PLAN` |
| `schema-growth.js` | Crecimiento del esquema por modelo multi-tenant y años de particiones |
| `sequelize-connections.js` | Cómo maneja Sequelize las conexiones y los pragmas |
| `quarters.js` | Historial partido por trimestre con la política, el registro y el enrutador de producción: `--quarters 2026Q3:500000,2026Q4:500000 --phase generate` (carga masiva reanudable) y `--phase flow` (integridad por trimestre y global, lecturas por proyecciones y lector, escritura y cambio de trimestre) |
| `lean.js` | Historial ligero de ventas (ADR-P10) con las plantillas de partición de producción: `--phase generate` (carga masiva, índices al final) y `--phase write` (venta completa con kardex). Mismas distribuciones que `generate.js` |

## Uso (PowerShell o bash, desde `front-back-server`)

```
node scripts/bench/generate.js --db D:\bench\s1m.sqlite --sales 1000000 --products 100000
node scripts/bench/run.js --db D:\bench\s1m.sqlite --sales 1000000 --products 100000 --phase v0    --out D:\bench\resultados.jsonl
node scripts/bench/run.js --db D:\bench\s1m.sqlite --sales 1000000 --products 100000 --phase write --out D:\bench\resultados.jsonl
node scripts/bench/run.js --db D:\bench\s1m.sqlite --sales 1000000 --products 100000 --phase v1    --out D:\bench\resultados.jsonl
node scripts/bench/run.js --db D:\bench\s1m.sqlite --sales 1000000 --products 100000 --phase write --out D:\bench\resultados.jsonl
node scripts/bench/run.js --db D:\bench\s1m.sqlite --sales 1000000 --products 100000 --phase fts   --out D:\bench\resultados.jsonl
node scripts/bench/schema-growth.js D:\bench\schema 35000
node scripts/bench/sequelize-connections.js D:\bench\conn
```

- `--sales` y `--products` deben ser los mismos al generar y al medir.
- `generate.js` es reanudable: si se interrumpe, continúa desde la última venta confirmada.
- `--phase v1` modifica la base (crea los índices). Para comparar escrituras V0/V1 ejecutar `write` antes y después.
- `--cache <n>` fija `PRAGMA cache_size` (por defecto -2000 = 2 MB, el valor actual de la aplicación); `--sync NORMAL|FULL`.
- Mediciones «en frío»: reiniciar el equipo (o vaciar la caché de archivos del sistema) antes de `run.js` y usar la primera corrida. Las filas marcadas «(frío)» solo vacían la caché de páginas de SQLite.
- No ejecutar otras cargas a la vez: las latencias de escritura son sensibles a la competencia por disco.

## Equipo de referencia

Windows 11 x64, Core i3 / Ryzen 3, 8 GB de RAM, SSD de 256 GB. Repetir con 4 GB (o `--cache -500`) y, si existe, en disco mecánico. Objetivos: ticket p95 < 50 ms, venta p95 < 200 ms, búsqueda de producto p95 < 100 ms.

## Qué no cubren todavía

- Pagos, caja y contabilidad no se generan (tienen claves foráneas a sesiones de caja).
- `write` inserta las filas de una venta con SQL directo: mide el motor, no las ~10–15 sentencias por línea del caso de uso `RegisterSaleUseCase`.
- Concurrencia de varias cajas y recuperación tras `kill -9`: pendientes (checklist, tareas 0.7 y 0.8).
