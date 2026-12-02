# Pruebas y resultados

Fecha: 2026-12-01 · macOS 26 (Apple Silicon) · Node 22 (jest) · `esc-pos-printer@1.0.11` real.

## Ejecución

```bash
npx jest src/modules/pos_print_manager src/modules/pos_print_core --detectOpenHandles
npx jest src/modules/pos_print_manager --coverage --collectCoverageFrom='src/modules/pos_print_manager/**/*.ts'
UPDATE_GOLDEN=1 npx jest src/modules/pos_print_manager/__tests__/http.test.ts   # solo si el cambio de bytes es intencional
```

## Suites

| Suite | Cubre |
|---|---|
| `discovery.test.ts` | CUPS en es/en/pt, Xprinter USB (regresión), cola renombrada, lista vacía, estados IPP, Windows (ShareName, estados), registro de protocolos (Star, ZPL, TSPL, oficina), precedencia y procedencia de perfiles |
| `encoder.test.ts` | Inicialización, corte función B, sin cortador, corte automático sin doble corte, 5 copias = 5 cortes, `close`, `feed 0`, español y portugués en cp850, transliteración, errores sin `sharp`, estilos, QR nativo y raster, EAN-13 y CODE128, cajón, PNG, JPEG y GIF sin `sharp`, bomba de descompresión, dithering, registro de comandos |
| `manager.test.ts` | Selección determinista, virtual nunca implícita, predeterminada configurada, colas restringidas, duplicados, fallo parcial de drivers, cache, alias, estados `ACCEPTED`/`FAILED`/`UNKNOWN`, cola pausada, protocolo incompatible, idempotencia, FIFO y aislamiento por impresora, backpressure, apagado, configuración en caliente |
| `infrastructure.test.ts` | Config (sin archivo, persistencia, archivo corrupto, versión nueva, concurrencia, esquema), entorno opcional, TCP real (bytes exactos, rechazo, timeout incierto), virtual (retención, fallas simuladas) |
| `http.test.ts` | Contrato con la librería real (`getPrinters`, `print`, fallos, `print-test`), adaptador de `pos_print_core` de punta a punta (1 y 5 copias, comanda, sin redirección), golden master, CORS, PNA, DNS rebinding, cajón, API de config, payloads corruptos, diagnóstico, puerto ocupado, reinicio |
| `platform.test.ts` | Runner de procesos con binarios reales (stdin, códigos de salida, metacaracteres inertes, timeouts), Windows con PowerShell simulado (scripts constantes, datos por stdin), arranque idempotente y apagado acotado |
| `stress.test.ts` | 1/10/50/100 requests HTTP concurrentes; fuzzing con 3000 payloads aleatorios (semilla fija) |
| `port.test.ts` | Puerto ocupado → aleatorio, `PORT=0`, `runtime.json`, sin duplicar instancia, adaptador en proceso sin `fetch` (Node 16), cliente fuera de proceso por `runtime.json`, payload idéntico a la librería |
| `review-regressions.test.ts` | Una prueba por cada hallazgo de las auditorías independientes |

## Resultados

- **Línea base** antes del cambio: 5 suites, 52 tests.
- **Final**: 12 suites, 145 tests (8 del manager y 4 de `pos_print_core`), todos pasan, sin handles abiertos.
- Además pasan los suites de `tables`, que usan el mismo adaptador para las comandas: 24 suites y 231 tests en la corrida combinada intermedia.
- **Mutantes** (cada uno detectado por al menos un test y luego revertido): origen loopback, `lpstat -e`, `FS .`, bandas raster, regex de corte de la versión anterior.
- **Typecheck** (`tsc --noEmit`): sin errores en el módulo, en `pos_print_core` ni en `server.ts`.
- **ESLint**: `eslint -c eslint.promises.config.mjs` sin hallazgos. El repo no trae `eslint.config.js` (requerido por ESLint 9), así que `npm run lint` no corre; ese problema es previo.

### Benchmarks (transporte simulado de 5 ms por trabajo, 4 impresoras)

| Concurrentes | Tiempo total | Δ heap |
|---|---|---|
| 1 | 26 ms | +2,0 MB |
| 10 | 24 ms | +5,0 MB |
| 50 | 82 ms | ≈ 0 (GC) |
| 100 | 143 ms | +7,3 MB |

Ningún ticket se perdió, mezcló ni duplicó; el orden FIFO por impresora se cumple según la llegada al servidor. El fuzzing (3000 casos) solo produjo `PrintError` 4xx/5xx controlados, nunca excepciones no controladas. No se hicieron pruebas de carga sobre la impresora física.

### Cobertura (antes de las correcciones de la revisión)

Líneas 89,9 % y sentencias 82,2 % del módulo. Núcleo: `manager` 98 %, `discovery` 100 %, `encoder` 98 %, `profiles` 100 %, `config` 98 %, `config-store` 95 %, `http` 94 %, `images` 89 %. Después se agregaron tests de `process.ts`, `windows.ts` y `bootstrap.ts`.

## Validación física

| Fecha | Equipo | Prueba | Resultado |
|---|---|---|---|
| 2026-12-01 | Xprinter/Digital POS USB, cola `Xprinter_USB_Printer_Port`, macOS es | `/print-test` y ticket con texto, ñ, tildes y QR (trabajos 8 y 9, versión anterior) | CUPS completó; impreso |
| 2026-12-01 | mismo | Ticket controlado: logo PNG 240×60, negrita, doble ancho, tildes, ñ, ü, raya y comillas (transliteradas), línea de 32 caracteres, EAN-13, CODE128, QR modelo 2 tamaño 6, corte (trabajo 10) | `ACCEPTED` y completado por CUPS. **Pendiente: que el usuario confirme visualmente la legibilidad y escanee el QR y los códigos de barras** |

No se probó el cajón (sin autorización) ni se hicieron pruebas masivas.

## Matriz CI

Se evaluó GitHub Actions con matriz `windows-latest`, `macos-latest` y `ubuntu-latest`. **Bloqueo previo**: `npm ci` falla porque `exact-cart-totals@16.0.0` no está publicado en npm (es un paquete local). No se agregó un workflow que fallaría desde el primer día. Para habilitarlo: publicar o vendorizar `exact-cart-totals`, y luego ejecutar `tsc --noEmit` y `jest src/modules/pos_print_manager` en los tres SO (los tests de `platform.test.ts` que dependen de binarios POSIX se omiten en Windows).
