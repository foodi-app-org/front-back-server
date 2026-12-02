# Changelog — pos_print_manager

## Ticket de venta (pos_print_core) — 2026-12-01

- Rediseño de `ReceiptPrinter`: columnas calculadas (los importes nunca se parten), moneda de la tienda (COP sin centavos), nombre del comercio en doble alto, cliente, detalle por línea con unitario, extras con precio, opciones y subopciones, nota, etiquetas `[CORTESÍA]` y `[DESCUENTO]`, total destacado, pagos reales (`sale_payments`: método, recibido, cambio, referencia), ahorro total e impuestos por tarifa.
- Comandas sin precios ni totales, con opciones y notas resaltadas.
- El ancho lo define la impresora (Configuración → Impresoras) cuando se conoce; si no, el papel configurado en la tienda.
- Corregido: «Método pago: N/A» siempre, subextras en $0,00, importes ≥ $10.000 partidos a 58 mm.

## 2.2.0 — 2026-12-01

### Agregado
- Administración GraphQL (`printerOverview`, `refreshPrinters`, `savePrinterSettings`, `resetPrinterSettings`, `setDefaultPrinter`, `assignPrinterRole`, `printTestTicket`) y página Configuración → Impresoras. Permisos: lectura `settings:read` u `orders:read`; cambios `settings:update`.
- Roles `receipt` y `kitchen` usados por ticket de venta, precuenta y comanda; nunca redirigen.

### Corregido
- Ancho del ticket limitado a la impresora destino (comanda en 58 mm con comercio en 80 mm), solo con ancho conocido. El 384 conservador para nombres sin pistas pasa a procedencia `default` (antes `estimated`).
- La regla de la virtual (rol solo si es la predeterminada) se valida dentro de la escritura serializada de `config.json`; los roles heredados no bloquean `setDefaultPrinter` y se pueden quitar.
- Rol leído de `config.json` cuando el manager corre en otro proceso; ilegible → fallo explícito.
- `assignPrinterRole` rechaza roles no conectados y la impresora virtual si no es la predeterminada; `setDefaultPrinter` no deja un rol apuntando a la virtual no listada.
- `refreshPrinters` / `POST /v1/printers/refresh` limitados (1 cada 2 s).

## 2.1.0 — 2026-12-01

### Agregado
- Puerto preferido con respaldo aleatorio (`PRINT_MANAGER_PORT_FALLBACK`), `PRINT_MANAGER_PORT=0`, y puerto real publicado en `runtime.json` y `/health`.
- `PosPrinter`: cliente con la misma API que `esc-pos-printer`, en proceso o por `node:http`.

### Corregido
- El adaptador de `pos_print_core` usaba `esc-pos-printer`, que depende de `fetch` global, ausente en el `.exe` (Node 16): la impresión desde el back nunca funcionaba empaquetada. Ahora llama al manager en el mismo proceso.

## 2.0.0 — 2026-12-01

### Corregido
- El descubrimiento en macOS dependía del idioma de `lpstat`; ahora usa `lpstat -e` y `lpoptions -p`.
- Las páginas en `localhost` recibían 403 por el `Origin`; ahora se admiten los orígenes loopback y se responde al preflight de Private Network Access.
- `PRINT_MANAGER_VIRTUAL` y `DISCOVER_ALL=false` desactivaban el auto-descubrimiento.
- El corte usaba la función A (`GS V 0`); ahora usa la función B (`GS V 65|66 n`).
- La impresora virtual podía quedar primera y "imprimir" sin papel; ahora solo aparece si es la predeterminada explícita.
- Star TSP6xx/7xx/8xx se trataba como ESC/POS; ahora se reconoce Star Line y StarPRNT, y no se les envía ESC/POS.
- La raya `—` de la leyenda no fiscal hacía fallar el ticket sin `sharp`; ahora se translitera.
- Las imágenes (logo) fallaban en el `.exe` (Node 16 sin `sharp`); ahora hay decodificadores en JS puro.
- Una cola en pausa podía quedar como `[0]`; ahora las colas no disponibles van al final.
- Un nombre duplicado entre drivers dejaba todo el descubrimiento en 503.
- `close` rechazaba los comandos posteriores; `feed 0` no avanzaba.
- Con más de 64 conexiones simultáneas se cortaban sockets; ahora se responde 429 controlado.
- `SIGINT` y `SIGTERM` cortaban trabajos en curso; ahora se drenan con un tope de 3 s.
- Hallazgos de las auditorías independientes: token que bloqueaba al back, ReDoS en modelos propios, caracteres de control, `__proto__`, `URIError`, detalles sin autorización, RST TCP tomado como éxito, idempotencia que bloqueaba reintentos, alias que esquivaba la cola, discovery desactualizada, cupsd caído oculto, falta de `fsync`, Unicode recortado.

### Agregado
- Registro de modelos y protocolos con datos documentados (39 modelos de ReceiptPrinterEncoder) y procedencia por valor.
- Configuración local en `~/app_data/print-manager/config.json`: predeterminada, roles, alias, perfiles y modelos propios. Endpoints `/v1/config` y `/v1/printers/refresh`.
- Estados de trabajo (`QUEUED…ACCEPTED|FAILED|UNKNOWN`), `/v1/jobs/:id`, métricas en `/health` y log estructurado sin contenido del ticket.
- Errores con la marca `uncertain`; los trabajos inciertos nunca se reintentan.
- Motivos de estado normalizados (CUPS IPP y Windows CIM) y alias por `ShareName`.
- `FS .` por defecto, QR raster, dithering Floyd–Steinberg, umbral, bandas raster, CODE128.
- Fallas simuladas en la impresora virtual (`PRINT_MANAGER_VIRTUAL_FAULT`) y retención de 24 h / 200 archivos.
- Refresco periódico de impresoras (30 s), detección de puerto ocupado (`ALREADY_RUNNING`/`PORT_IN_USE`).
- Adaptador de `pos_print_core`: opción `printer` explícita; sin impresoras o sin la impresora pedida falla de forma explícita.
