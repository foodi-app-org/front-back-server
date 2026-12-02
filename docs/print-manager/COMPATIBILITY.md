# Matriz de compatibilidad

Niveles: **Verificado físicamente** · **Validado con pruebas automatizadas** · **Compatible según documentación** · **Experimental** · **No compatible** · **Desconocido**.
Una prueba automatizada valida bytes y contrato, no el papel.

## Sistemas operativos y transportes

| SO | Transporte | Descubrimiento | Impresión | Nivel |
|---|---|---|---|---|
| macOS 26 (Apple Silicon), locale es | CUPS USB (`lp -o raw`) | `lpstat -e` + `lpoptions -p` | RAW | **Verificado físicamente** (Xprinter_USB_Printer_Port, trabajos 8–9) |
| macOS Intel | CUPS | igual | igual | Compatible según documentación |
| Linux (CUPS) | CUPS USB/red | igual (`/usr/bin/lpstat`) | RAW | Validado con pruebas automatizadas (mocks); sin prueba real |
| Windows 10/11 | Spooler, `WritePrinter` RAW | `Win32_Printer` (JSON) | RAW vía `winspool.drv` | Validado con pruebas automatizadas (parser); **sin prueba en Windows real** |
| Windows con controladores v4 (XPS) | Spooler | — | RAW puede rechazarse (se necesita `XPS_PASS`) | Desconocido |
| Cualquiera | TCP/AppSocket 9100 (IP configurada) | Configuración | Socket | Validado con pruebas automatizadas (servidor TCP simulado) |
| Cualquiera | Wi-Fi | Igual que TCP o CUPS | — | Compatible según documentación (es TCP o cola) |
| — | IPP/IPPS directo | — | — | No implementado: usar una cola CUPS |
| — | USB directo, serial, Bluetooth Classic, BLE | — | — | No implementado (requiere módulos nativos y permisos); usar una cola del SO |
| Cualquiera | Virtual (archivo `.bin`) | Configuración | Archivo | Validado con pruebas automatizadas (solo desarrollo y QA) |

## Fabricantes y modelos

Fuente "doc" = `ReceiptPrinterEncoder/data/printers` (MIT): lenguaje, ancho, avance de corte, QR.

| Fabricante / modelo | Protocolo | Ancho | Corte | QR nativo | Nivel |
|---|---|---|---|---|---|
| Digital POS / Xprinter USB (cola `Xprinter_USB_Printer_Port`) | ESC/POS | 58 mm estimado | Desconocido | Sí (impreso) | **Verificado físicamente** (texto, ñ y tildes, QR nativo; lectura del papel pendiente de confirmar por el usuario) |
| Xprinter XP-N160II, XP-T80Q | ESC/POS | 80 | feed 4 | Modelo 2 | Compatible según documentación |
| Epson TM-T20II/III/IV, TM-M30II/III, TM-T88IV–VII, TM-T70(II) | ESC/POS | 80 | feed 4 | 1/2 (TM-T88II/III: no) | Compatible según documentación |
| Epson TM-P20II | ESC/POS | 58 | sin cortador | 1/2 | Compatible según documentación |
| Bixolon SRP-350 / 350III | ESC/POS | 80 | feed 4 | no / 1/2 | Compatible según documentación |
| Citizen CT-S310II | ESC/POS (2 = cp858) | 80 | feed 3 | 1/2 | Compatible según documentación |
| POS-5890 genérica (58 mm) | ESC/POS | 58 | sin cortador | Modelo 2 | Compatible según documentación |
| POS-8360 genérica (80 mm) | ESC/POS | 80 | feed 4 | Modelo 2 | Compatible según documentación |
| Sunmi P2/P3 | ESC/POS | 58/80 | sin cortador | Modelo 2 | Compatible según documentación |
| Fujitsu FP-1000, HP A779, Metapace T1, MPT-II, Youku 58T | ESC/POS | 58/80 | ver doc | ver doc | Compatible según documentación |
| Gprinter, Rongta, HPRT, 3nStar, Jaltech, SAT, Sewoo, Posiflex, POSBANK, Bematech (modo ESC/POS) | ESC/POS (variantes) | estimado | estimado | nativo; `qr: raster` si falla | Experimental |
| Star TSP100/143, mC-Print, mPOP, SM-L200 | StarPRNT | — | — | — | **No compatible** (protocolo sin encoder) |
| Star TSP650/650II/700/800 | Star Line Mode (ESC/POS solo con emulación por DIP) | — | — | — | No compatible por defecto; se habilita si se configura `protocol: escpos` |
| Zebra, Dymo, Brother QL, Bixolon SLP, impresoras de etiquetas | ZPL/TSPL/CPCL/propietario | — | — | — | No compatible |
| Láser, inyección de tinta, PDF, XPS, Fax | — | — | — | — | No compatible (excluidas) |

## Páginas de códigos (`ESC t n`)

`cp437=0`, `cp850=2`, `cp1252=16`, `cp858=19` coinciden en Epson, Xprinter, POS-5890/8360, Bixolon, Sunmi y Youku. **Citizen: 2 = cp858.** Los números no son universales: el perfil guarda `codePageId` explícito.

## Dependencias nativas

| Componente | Requisito | Estado en el `.exe` (`pkg node16-win-x64`) |
|---|---|---|
| `sharp` 0.34 | Node ≥ 18.17 y binario nativo | **No disponible.** Se usa el decodificador JS (pngjs, jpeg-js, omggif). `textSpecial` y `textAsian` responden 503 `IMAGE_ENGINE_UNAVAILABLE`. |
| `qr-image` | JS puro | Disponible (llega a través de `escpos`) |
| PowerShell 5.1 | Windows | Incluido en Windows 10/11 |
| `lpstat`/`lp`/`lpoptions` | CUPS | Incluido en macOS; en Linux requiere `cups-client` |
