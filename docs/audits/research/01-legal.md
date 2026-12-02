# 01 — Investigación normativa (Colombia) · Venty POS

Fecha de corte: 2026-12-01. Dimensión: normativa en fuentes oficiales. No se editó código.

## 0. Fuentes y método

| Fuente oficial | Cómo se leyó | Nota |
|---|---|---|
| Estatuto Tributario (ET), compilación DIAN: https://normograma.dian.gov.co/dian/compilacion/docs/estatuto_tributario.htm | Descarga completa y extracción de texto por artículo | El campo "Última actualización" sale vacío. La compilación ya incluye el DL 240/2026 y la Ley 2615/2026 (29-jul-2026), así que está al día al menos hasta ago-2026. |
| Resolución Única DIAN 000227/2025 (compila la 000165/2023, la 000202/2025 y otras): https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0227_2025.htm | Descarga completa | Incluye modificaciones de 2026 (Res. 3, 4, 8, 11, 12, 13, 21 y 33 de 2026). |
| Anexo Técnico Documento Equivalente Electrónico v1.0 (Res. 165/2023), PDF de dian.gov.co: https://www.dian.gov.co/impuestos/factura-electronica/Documents/Anexo-Tecnico-Documento-Equivalente-Electronico-V1-0-final.pdf | Descarga y extracción del texto de 1.546 páginas | Tabla de tributos (§16.5.2), redondeo, CUDE-SHA384. |
| Resolución DIAN 000247/2025 (tarifas IBUA 2026): https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0247_2025.htm | WebFetch | |
| Ley 1480/2011, compilación DIAN: https://normograma.dian.gov.co/dian/compilacion/docs/ley_1480_2011.htm | Descarga | |
| Oficios DIAN 904106/2022, 900727/2022 y 2575/2025 (normograma DIAN) | Descarga | |
| Corte Constitucional C-079/2026: https://www.corteconstitucional.gov.co/relatoria/2026/C-079-26.htm | WebFetch | |
| secretariasenado.gov.co | **Rechazó la conexión** (ECONNREFUSED) | Se usó la compilación oficial de la DIAN en su lugar. |
| funcionpublica.gov.co | Error de certificado TLS | Ley 1935 conocida solo por extractos de búsqueda en sitios oficiales. |

Las reglas leídas en el texto oficial llevan la marca **VALIDADO-OFICIAL**. Las que dependen solo de un extracto de buscador, de una fuente secundaria o de conocimiento previo llevan **PENDIENTE DE VALIDACIÓN LEGAL**. Las cuentas PUC del Decreto 2650/1993 son siempre **referencia** y no se validaron en la fuente.

---

## 1. Reglas (una sección por regla)

### R1. IVA: hecho generador (art. 420 ET) y hechos que se consideran venta (art. 421 ET)
- **Fuente:** ET arts. 420 y 421, compilación DIAN. Modificados por los arts. 173 y 174 de la Ley 1819/2016.
- **Vigencia:** desde 2017; sin cambios a 2026-12-01.
- **Hecho generador:** venta de bienes corporales muebles e inmuebles no excluidos, prestación de servicios no excluidos, importación y juegos de suerte y azar.
- **Retiros y autoconsumo (art. 421 lit. b):** los retiros de bienes que el responsable hace para su uso o para su activo fijo se consideran venta. Lit. a: la transferencia de dominio "a título gratuito u oneroso" también es venta. Las cortesías, obsequios y autoconsumo de bienes gravados causan IVA.
- **Causación del retiro (art. 429 lit. b):** en la fecha del retiro. La base del retiro está en el art. 458 ET (valor comercial), que **no se leyó**.
- **Sujeto responsable:** el comerciante (art. 437).
- **Contable (referencia PUC):** salida de inventario contra gasto (p. ej. 5295 diversos / 5235 publicidad); IVA generado en 2408.
- **Factura:** el retiro no se factura al cliente. El soporte es interno (documento de retiro o autoconsumo).
- **Ejemplo:** cortesía de un producto con costo de $10.000 y precio de venta de $20.000. Si la base es el valor comercial (art. 458, no verificado), el IVA es 20.000 × 19% = $3.800.
- **Estado:** VALIDADO-OFICIAL para 420, 421 y 429. **PENDIENTE DE VALIDACIÓN LEGAL** para la base del retiro (art. 458) y para el tratamiento de cortesías bajo **INC** (el art. 421 es del libro de IVA; no se halló regla equivalente en 512-x).

### R2. IVA: bienes excluidos (art. 424) y servicio excluido de restaurante (art. 426)
- **Fuente:** art. 424 (Ley 1819/2016 art. 175; partida 01.06 modificada por Ley 2277/2022 art. 72). Art. 426 (Ley 2010/2019 art. 2).
- **Vigencia:** el art. 426 rige desde 2020; sin cambios a la fecha.
- **Art. 424:** los bienes listados por nomenclatura arancelaria no causan IVA. Ejemplos: frutas y hortalizas frescas, papa, arroz para consumo humano (10.06 parcial).
- **Art. 426 (texto literal):** el expendio de comidas y bebidas preparadas en restaurantes, cafeterías, autoservicios, heladerías, fruterías, pastelerías y panaderías "para consumo en el lugar, para ser llevadas por el comprador o entregadas a domicilio", catering, y bebidas alcohólicas en bares "se entenderá que la venta se hace como servicio excluido del [IVA] y está sujeta al [INC]".
- **Parágrafo del art. 426:** "no aplica para los contribuyentes que desarrollen contratos de franquicia, los cuales se encuentran sometidos al [IVA]".
- **Base y tarifa:** no hay IVA.
- **Contable (referencia):** ingreso 4135 o 4155. El IVA pagado en compras no es descontable (art. 488) y va a costo o gasto.
- **Factura:** no lleva IVA. En el ítem excluido, el anexo técnico no exige TaxSubtotal de IVA. El detalle de cómo informarlo en XML **no se verificó**.
- **Ejemplo:** 1 kg de papa a $3.000. Base no gravada $3.000, IVA $0, total $3.000.
- **Estado:** VALIDADO-OFICIAL.

### R3. IVA: tarifa general 19% (art. 468) y tarifa del 5% (art. 468-1)
- **Fuente:** art. 468 (Ley 1819/2016 art. 184) y art. 468-1 (Ley 1819/2016 art. 185).
- **Vigencia:** desde 2017. Sin cambios a 2026-12-01; ver reformas en trámite en §2.
- **Tarifa:** 19% general. 5% para la lista cerrada de bienes por partida arancelaria (p. ej. 09.01 café tostado, 10.01 trigo).
- **Base:** valor total de la operación (art. 447), menos los descuentos incondicionados (art. 454).
- **Contable (referencia):** 2408 IVA por pagar, con subcuentas de generado 19% y 5% y de descontable.
- **Factura:** código de tributo **01 (IVA)**, con la tarifa por línea.
- **Ejemplo con precio que incluye impuesto:** 119.000 / 1,19 = base 100.000, IVA 19.000. Al 5%: 105.000 / 1,05 = base 100.000, IVA 5.000.
- **Estado:** VALIDADO-OFICIAL. Que un SKU esté en el 5% depende de su partida arancelaria; esa clasificación la hace el comercio o su contador.

### R4. IVA: bienes exentos (art. 477)
- **Fuente:** art. 477 (Ley 1819/2016 art. 188).
- **Qué grava:** tarifa 0% "con derecho a compensación y devolución". Ejemplos: carne bovina y porcina fresca o congelada (02.01 a 02.07), pollitos de un día, entre otros.
- **Responsable:** parágrafo 2: "Los productores de los bienes de que trata el presente artículo se consideran responsables del [IVA]… y serán susceptibles de devolución o compensación".
- **Distinción frente al excluido:** el exento es una operación gravada a tarifa 0%. Genera derecho a IVA descontable y se reporta como base exenta.
- **Factura:** código 01 con tarifa 0%. No debe usarse como "excluido".
- **Ejemplo:** carne a $10.000. Base exenta $10.000, IVA $0.
- **Estado:** VALIDADO-OFICIAL. **PENDIENTE DE VALIDACIÓN LEGAL**: si un **minorista no productor** que revende bienes exentos tiene derecho a devolución o descuento (el parágrafo 2 lo reserva a productores) y cómo debe reportarlos.

### R5. Responsables del IVA y no responsables (art. 437, parágrafo 3)
- **Fuente:** art. 437 (parágrafo 3 modificado por Ley 2010/2019 art. 4).
- **Vigencia:** desde 2020; sin cambios.
- **Regla:** no son responsables del IVA las personas naturales comerciantes y artesanos minoristas, y los prestadores de servicios, si cumplen **todas** estas condiciones:
  1. ingresos brutos del año anterior **o del año en curso** inferiores a 3.500 UVT;
  2. un solo establecimiento;
  3. sin franquicia, concesión ni regalía;
  4. no ser usuarios aduaneros;
  5. sin contratos individuales iguales o superiores a 3.500 UVT;
  6. consignaciones inferiores a 3.500 UVT.
- **Efecto:** el no responsable **no cobra IVA**. El precio es el valor total.
- **Factura:** sin TaxTotal de IVA. Debe registrar su condición en el RUT.
- **UVT 2026:** $52.374 (Res. DIAN 000238/2025, citada en los considerandos de la Res. 000247/2025; VALIDADO-OFICIAL). Con la UVT 2026, 3.500 UVT = $183.309.000. La UVT del año anterior que aplique a cada condición la determina el contador.
- **Ejemplo:** tienda no responsable que vende un producto "gravado" a $119.000. Cobra $119.000 sin IVA discriminado. El IVA que pagó en compras es costo.
- **Estado:** VALIDADO-OFICIAL.

### R6. Causación (art. 429) y devoluciones o anulaciones (art. 484)
- **Fuente:** arts. 429 y 484 ET.
- **Causación (art. 429):** en la fecha de emisión de la factura o documento equivalente. A falta de documento, en la entrega. En servicios, en la emisión, la terminación o el pago, lo que ocurra primero.
- **Devoluciones (art. 484):** el impuesto se disminuye **en el período de la devolución**, aplicando "la tarifa del impuesto a la que, en su momento, estuvo sujeta la respectiva venta". En devoluciones parciales, la disminución es proporcional.
- **Implicación para el POS:** la devolución usa la tarifa histórica (snapshot) y se registra en el período en que ocurre. Nunca se reescribe el período anterior. Esto cubre los casos 8, 16 y 17.
- **Estado:** VALIDADO-OFICIAL.

### R7. Base gravable (art. 447) y descuentos (art. 454)
- **Fuente:** arts. 447 y 454 ET.
- **Art. 447:** la base es el "valor total de la operación", incluidos "accesorios, acarreos, instalaciones, seguros, comisiones… aunque se facturen o convengan por separado". El acarreo o domicilio integra la base del IVA cuando lo cobra el vendedor.
- **Art. 454:** no forman parte de la base "los descuentos efectivos que consten en la factura o documento equivalente, siempre y cuando no estén sujetos a ninguna condición y resulten normales según la costumbre comercial". Tampoco los empaques y envases retornables "cuando… sean materia de devolución".
- **Descuentos condicionados:** no reducen la base. Ejemplos: pronto pago o descuento posterior sujeto a volumen. Se tratan como gasto financiero o ajuste posterior.
- **Ejemplo:** precio 119.000 con descuento incondicionado del 10% que consta en el documento. Neto 107.100, base 90.000, IVA 17.100.
- **Estado:** VALIDADO-OFICIAL para IVA. **PENDIENTE DE VALIDACIÓN LEGAL** para INC: el art. 454 es del libro de IVA y el art. 512-9 habla de "precio total de consumo". No se halló doctrina oficial sobre descuentos en el INC.

### R8. INC: hecho generador (art. 512-1)
- **Fuente:** art. 512-1 (Ley 1819/2016 art. 200; numeral 3 modificado por Ley 2010/2019 art. 27; numeral 4 adicionado **solo para 2026** por el DL 240/2026, juegos de azar en línea, ajeno al POS).
- **Hecho generador:** venta o prestación al consumidor final de:
  1. telefonía, datos y navegación móvil;
  2. ciertos bienes (vehículos, aerodinos y otros de los arts. 512-3 a 512-5);
  3. expendio de comidas y bebidas preparadas, incluidos para llevar, domicilio, catering y bares.
- **Franquicias:** "Este impuesto no es aplicable a las actividades de expendio de bebidas y comidas bajo franquicias".
- **Causación:** en la entrega, la prestación o la expedición de la factura o documento equivalente al consumidor final.
- **Responsable:** el prestador del servicio de expendio.
- **Naturaleza:** "constituye para el comprador un costo deducible" y "no genera impuestos descontables en el [IVA]".
- **Período:** bimestral (parágrafo 1). Amazonas y San Andrés están excluidos (parágrafo 3).
- **Estado:** VALIDADO-OFICIAL.

### R9. INC restaurantes y bares: base y tarifa (arts. 512-8 a 512-12)
- **Fuente:** art. 512-9 (Ley 1607/2012 art. 79), art. 512-11 y art. 512-12. Texto del 512-9 leído en la compilación DIAN. El texto de los arts. 512-8, 512-10, 512-11 y 512-12 viene de la copia de Colpensiones (Avance Jurídico, 2020).
- **Base (512-9):** "precio total de consumo, incluidas las bebidas acompañantes de todo tipo y demás valores adicionales". Exclusiones literales:
  - "En ningún caso la propina, por ser voluntaria, hará parte de la base".
  - "Tampoco harán parte de la base gravable los alimentos excluidos del [IVA] que se vendan sin transformaciones".
- **Tarifa:** 8% "sobre todo consumo". El impuesto "debe discriminarse" en el documento y "deberá calcularse previamente e incluirse en la lista de precios al público". Esto confirma el precio con impuesto incluido.
- **Bares (512-11):** 8%. La base incluye el precio de entrada.
- **Restaurante y bar en un mismo establecimiento (512-12):** 8% integral.
- **Domicilio:** según el Oficio DIAN 904106/2022, el valor del domicilio "hace parte del precio total de consumo y, en consecuencia, de la base gravable". Agrega que la base "en ningún caso puede ser desagregada, excepto por la propina".
- **Contable (referencia):** INC por pagar en 2495 (otros) o en una subcuenta de 24 que defina el contador; ingreso en 4155. El INC pagado en compras es costo.
- **Factura:** código de tributo **04 (INC)**, tarifa 8%.
- **Ejemplo:** consumo de $100.000 más domicilio de $5.000 con precio incluido 113.400. Base 105.000, INC 8.400. Si se agrega propina de $10.000, el total cobrado es 123.400 y la propina queda fuera de la base.
- **Estado:** VALIDADO-OFICIAL para base, tarifa, propina y domicilio (512-9 y oficio). PENDIENTE DE VALIDACIÓN LEGAL solo para el texto literal de 512-8, 512-10 y 512-11 en la fuente vigente, que no se descargó.

### R10. INC: no responsables (art. 512-13)
- **Fuente:** art. 512-13 (Ley 2010/2019 art. 28; parágrafo 5 adicionado por Ley 2155/2021 art. 57).
- **Regla:** no son responsables del INC de restaurantes y bares las **personas naturales** que cumplan:
  - ingresos brutos del **año anterior** provenientes de la actividad inferiores a 3.500 UVT;
  - máximo un establecimiento.
- **Parágrafos:**
  - Par. 1: operaciones individuales iguales o superiores a 3.500 UVT exigen inscribirse antes como responsable.
  - Par. 2: el retiro exige haber cumplido las condiciones en los 3 años anteriores.
  - **Par. 5:** solo **por el año 2022** se exoneró a los contribuyentes del SIMPLE que únicamente expenden comidas y bebidas. Ya **no rige** (Oficio DIAN 900727/2022).
- **Efecto:** no cobra INC. El total es el precio. No es "exento".
- **Ejemplo:** consumo de $100.000. Total $100.000, INC $0.
- **Estado:** VALIDADO-OFICIAL.

### R11. INC de bolsas plásticas (art. 512-15)
- **Fuente:** art. 512-15 (Ley 1819/2016 art. 207). Tarifa 2026 fijada por la Circular DIAN 000005 del 16-12-2025: https://www.dian.gov.co/normatividad/Normatividad/Circular%20000005%20de%2016-12-2025.pdf
- **Hecho generador:** entrega de bolsas plásticas para cargar productos vendidos por el establecimiento, incluidos los domicilios.
- **Sujeto pasivo y responsable:** el sujeto pasivo es quien recibe la bolsa. El responsable es la persona del **régimen de responsabilidad del IVA**.
- **Tarifa:** **$73 por bolsa en 2026**. Se actualiza con el IPC y se aproxima al peso. Las bolsas con solución ambiental pagan el 0%, 25%, 50% o 75% (parágrafo 1). El art. 512-16 lista las que no causan el impuesto: reutilizables, biodegradables certificadas y las que empacan productos preempacados.
- **Naturaleza:** no es costo, deducción ni descontable.
- **Factura:** debe constar "el número de bolsas y el valor del impuesto". Código de tributo **22 (INC Bolsas)**.
- **Contable (referencia):** pasivo en 2495 o subcuenta de 24.
- **Ejemplo:** 3 bolsas × $73 = $219, que se suman al total. No es porcentual.
- **Estado:** VALIDADO-OFICIAL para el texto del art. 512-15. La tarifa de $73 consta en el extracto del PDF oficial de la DIAN y en el INCP, pero **no se abrió el PDF**: confirmar antes de cerrar.
- **Ojo:** el Impuesto Nacional a Productos Plásticos de un solo uso (INPP o IPUSUI, código 33; Res. DIAN 000005/2026) es otro tributo y lo pagan el productor o el importador.

### R12. Régimen SIMPLE e INC (arts. 907, 908 y 915)
- **Fuente:** art. 907 num. 2, art. 908 parágrafos 1 y 4 (modificado por Ley 2277/2022 art. 44) y art. 915.
- **Regla:**
  - El SIMPLE "comprende e integra" el INC cuando se presta expendio de comidas y bebidas (art. 907).
  - "se adicionará la tarifa del ocho por ciento (8%) por concepto del impuesto de consumo a la tarifa SIMPLE consolidada", que se paga en los anticipos bimestrales (art. 908).
  - Los contribuyentes del SIMPLE "son responsables del [IVA] o del [INC]" y, si expenden comidas, "el impuesto al consumo se declara y paga mediante el SIMPLE" (art. 915).
- **Efecto en el POS:** un restaurante en el SIMPLE **sí** discrimina el INC del 8% en el documento al consumidor (512-9). Lo que cambia es el canal de declaración y pago (recibo SIMPLE, no formulario 310). Si vende bienes gravados con IVA (p. ej. una tienda en el SIMPLE), es responsable del IVA con declaración anual consolidada.
- **Estado:** VALIDADO-OFICIAL.

### R13. Impuesto a bebidas ultraprocesadas azucaradas (IBUA, arts. 513-1 a 513-5)
- **Fuente:** ET arts. 513-1 a 513-5 (Ley 2277/2022 art. 54). Tarifas 2026 en la Res. DIAN 000247/2025.
- **Hecho generador:** la producción (venta, retiro o transferencia **del productor**) y la importación.
- **Responsable (513-2):** "será el productor y/o el importador". No son responsables los productores personas naturales con ingresos inferiores a 10.000 UVT.
- **El minorista no es responsable.**
- **Base (513-3):** gramos de azúcar añadido por 100 ml.
- **Tarifas 2026 (Res. 000247/2025), por cada 100 ml:**

| Azúcar añadido por 100 ml | Tarifa 2026 |
|---|---|
| Menos de 5 g | $0 |
| De 5 g a menos de 9 g | $40 |
| 9 g o más | $68 |

  Para 2025 eran $0, $38 y $65. Desde 2026 se ajustan con el incremento de la UVT.
- **Naturaleza (513-5):** es costo deducible para el comprador, "no genera impuestos descontables" en IVA y debe discriminarse en la factura de venta **del productor o importador**.
- **Factura:** código **34 (IBUA)**, solo en la factura del responsable.
- **Constitucionalidad:** exequible (C-435/2023). Hay cosa juzgada relativa (C-034/2024). Las exclusiones se declararon exequibles en la C-006/2026 y la base de importados en la C-020/2026. No hay suspensión.
- **Ejemplo (productor):** bebida de 400 ml con 10 g por 100 ml. 4 × $68 = $272 por unidad. El minorista que la compra registra los $272 como mayor costo y no lo vuelve a cobrar como tributo separado.
- **Estado:** VALIDADO-OFICIAL para responsable, base y tarifas. La exequibilidad se tomó de extractos del buscador sobre la relatoría y el normograma oficiales: **PENDIENTE** de leer los resolutivos.
- **Reforma en trámite:** el PL 477/2026C propone un nuevo impuesto a "bebidas endulzadas" desde 2028 (ver §2).

### R14. Impuesto a comestibles ultraprocesados (ICUI, arts. 513-6 a 513-13)
- **Fuente:** ET arts. 513-6 a 513-13 (Ley 2277/2022 art. 54).
- **Hecho generador:** producción o importación de comestibles con azúcares, sodio o grasas añadidos que superen los umbrales de la tabla nutricional.
- **Responsable (513-7):** "el productor y/o el importador". Hay umbral de 10.000 UVT para productores personas naturales.
- **Base (513-8):** precio de venta (del productor). En retiros, el valor comercial.
- **Tarifa (513-9):** 10% en 2023, 15% en 2024 y **20% desde 2025**.
- **Naturaleza:** no es descontable en IVA y debe discriminarse en la factura del responsable.
- **Factura:** código **35 (ICUI)**.
- **Ejemplo (productor):** venta de $1.000. ICUI 20% = $200. El minorista lo trata como costo.
- **Estado:** VALIDADO-OFICIAL (texto de 2026). Exequibilidad: igual que R13.

### R15. Documento equivalente electrónico tiquete POS (Res. 165/2023, compilada en la Res. 227/2025)
- **Fuente:** Res. DIAN 000227/2025 (Resolución Única, 23-sep-2025), arts. 1.5.1.3.1.2 a 1.5.1.3.3.1, 1.5.1.5.3.x y 1.5.1.10.2. Proviene de la Res. 165/2023 (arts. 15 a 23) y de la Res. 202/2025.
- **ET art. 616-1, parágrafo 2:**
  - El tiquete POS **no** da derecho a IVA descontable ni a costos al adquirente.
  - Solo puede expedirse si la operación "no supere cinco (5) UVT… sin incluir el importe de ningún impuesto". Con la UVT 2026 ($52.374), son $261.870 antes de impuestos.
  - El adquirente puede exigir factura.
- **Res. 227, art. 1.5.1.3.2.1, parágrafo:**
  - Los documentos equivalentes electrónicos sí dan derecho a descontables y costos.
  - En el POS, para eso "se deberá identificar con nombre o razón social y número de identificación al adquiriente".
  - "quien expida este documento equivalente lo podrá realizar independientemente del valor de la operación".
  - **Esta frase entra en tensión con el tope de 5 UVT del art. 616-1. Ver §4.**
- **Contenido mínimo (art. 1.5.1.3.2.4):**
  1. Denominación "Documento equivalente electrónico tiquete de máquina registradora con sistema P.O.S.".
  2. Nombre o razón social y NIT del vendedor.
  3. **Discriminación de IVA, INC, INC bolsas y otros impuestos, con su tarifa**.
  4. Consecutivo con **número, rango y vigencia autorizados por la DIAN**.
  5. Fecha y hora de generación.
  6. Fecha y hora de expedición (solo se entiende expedido cuando la DIAN lo valida y se entrega al adquirente).
  7. Entrega del XML con el "Documento validado por la DIAN" en el contenedor.
  8. Valor total.
  9. Calidad de agente retenedor de IVA, autorretenedor, gran contribuyente o SIMPLE.
  10. NIT del fabricante del software y nombre del software.
  11. **CUDE**.
  12. URL del QR.
  13. Firma digital.
  14. y 15. Requisitos específicos y anexo técnico.
- **Adquirente sin datos:** puede usarse "consumidor final" con el número **222222222222**, pero así el documento no soporta costos ni descontables (parágrafo 1).
- **Requisitos específicos del POS (art. 1.5.1.3.2.5 num. 1):** cantidad, unidad, descripción y códigos de los bienes. El sistema debe identificar cada bien con "la tarifa del [IVA] e [INC] asociadas a cada bien o servicio" y su departamento o agrupación.
- **Notas de ajuste (art. 1.5.1.3.2.7):** referencian el CUDE y la fecha del documento ajustado. Llevan su propio CUDE y firma. Son "el mecanismo de anulación o corrección… el número del documento anulado no podrá ser utilizado nuevamente". No se permiten notas de ajuste sobre notas de ajuste.
- **Contingencia:**
  - Por fallas del emisor (num. 2.2 del art. 1.5.1.5.x): se expide el documento físico con los requisitos, salvo los num. 10, 11, 12, 13 y 15 (art. 1.5.1.3.2.6). Superado el impedimento, se genera y transmite el XML en un **máximo de 48 horas**.
  - Por fallas de la DIAN (art. 1.5.1.5.3.2): se transmite dentro de las 48 horas siguientes al restablecimiento. Si no se valida por causa de la DIAN, la fecha de expedición es la de generación.
- **Calendario POS (art. 1.5.1.3.3.1):**

| Grupo | Fecha | Contribuyentes |
|---|---|---|
| 1 | 1-may-2024 | Grandes contribuyentes |
| 2 | 1-jun-2024 | Declarantes de renta |
| 3 | 1-jul-2024 | No declarantes y demás |

  **Ya es obligatorio para todos.**
- **Anexo técnico vigente:** **versión 1.0** del "Anexo Técnico de Documento Equivalente Electrónico" y versión 1.9 del de factura electrónica (art. 1.5.1.10.2). No se halló una versión posterior adoptada.
- **CUDE:** literal "CUDE-SHA384" (anexo, §14).
- **Estado:** VALIDADO-OFICIAL.

### R16. Redondeo
- **Fuente:**
  - DUR 1625/2016 **art. 1.3.1.1.1**, citado literalmente en el anexo técnico oficial v1.0 (pág. 20): "cuando el valor del impuesto generado implique el pago de fracciones de diez pesos ($10.00), dicha fracción se podrá aproximar al múltiplo de diez pesos ($10.00) más cercano".
  - Anexo técnico: tolerancia de ±$5 en el `TaxAmount` de IVA y de ±2,00 en los valores monetarios. La validación DIAN usa **round-half-to-even** (NTC 3711). Las diferencias entre totales y parciales se informan en `LegalMonetaryTotal/PayableRoundingAmount`.
  - ET art. 577: las **declaraciones** se aproximan al múltiplo de $1.000 (no aplica por documento).
- **Alcance:** el redondeo a $10 es **facultativo** ("se podrá") y está previsto para el IVA. No se halló una norma equivalente para el INC.
- **Ejemplo:** IVA calculado $1.234,56. Puede cobrarse $1.230; la DIAN tolera ±$5.
- **Implicación:** un half-up a 2 decimales por línea es válido dentro de la tolerancia. Debe documentarse frente al half-even del validador.
- **Estado:** VALIDADO-OFICIAL. El texto del DUR se leyó vía la cita del anexo DIAN, no en la fuente directa del DUR.

### R17. Precio con impuestos incluidos (Ley 1480/2011, art. 26)
- **Fuente:** Ley 1480/2011 art. 26 (compilación DIAN).
- **Regla:** "El proveedor está obligado a informar al consumidor en pesos colombianos el precio de venta al público, incluidos todos los impuestos y costos adicionales… el consumidor solo estará obligado a pagar el precio anunciado". Si hay dos o más precios, se paga el más bajo.
- **Concordancia:** el art. 512-9 ET exige que el INC se incluya en la lista de precios.
- **Ejemplo:** se exhibe $119.000. El cliente paga $119.000 aunque el cálculo interno de IVA redondee distinto.
- **Estado:** VALIDADO-OFICIAL.

### R18. Propina (Ley 1935/2018 y art. 512-9 ET)
- **Fuente:** Ley 1935/2018. Texto oficial en secretariasenado y funcionpublica: **no se pudo abrir**; se conoció por extractos de búsqueda. Instrucciones de la SIC en la Circular Única, título II (actualización de 2022).
- **Regla según los extractos:**
  - Es voluntaria (art. 2).
  - Si el establecimiento la sugiere, no puede superar el 10% del valor del servicio y debe preguntarse al consumidor si la acepta (art. 3, parágrafo).
  - No constituye salario (art. 5, parágrafo 2).
- **Tributario:** en el INC, la propina no forma parte de la base (art. 512-9; Oficio 904106/2022), VALIDADO-OFICIAL. En el IVA (franquicias) no se leyó norma o doctrina oficial que la excluya expresamente: **PENDIENTE**.
- **Contable (referencia):** 2815 ingresos recibidos para terceros. No es ingreso propio.
- **Ejemplo:** cuenta 108.000 más propina 10.000. Base 100.000, INC 8.000, propina 10.000, recaudo 118.000.
- **Estado:** INC VALIDADO-OFICIAL. Ley 1935 y la propina en IVA: **PENDIENTE DE VALIDACIÓN LEGAL**.

### R19. Retenciones sobre ventas con tarjeta y GMF
- **Fuente:** ET art. 437-1 (Ley 2010/2019 art. 5), art. 437-2 num. 5 y arts. 871-872.
- **ReteIVA:** las entidades emisoras de tarjetas, o las adquirentes y pagadoras, retienen IVA al pagar al establecimiento afiliado. La retención es hasta del 50% del IVA y, sin tarifa especial reglamentaria, del **15%**. "El valor del impuesto no hará parte de la base para determinar las comisiones".
- **GMF:** 4×1000 sobre las disposiciones de recursos.
- **Retención en la fuente de renta y de ICA en pagos con tarjeta:** las tarifas reglamentarias (DUR 1625 y acuerdos municipales) **no se leyeron**.
- **Contable (referencia):** 135517 IVA retenido, 135515 retefuente, 135518 ICA retenido, 530515 comisiones, GMF en 5115 o 5305.
- **Estado:** ReteIVA y GMF VALIDADO-OFICIAL. Retefuente y reteICA con tarjeta: **PENDIENTE**.

### R20. Telefonía y datos (art. 512-2)
- **Regla:** INC 4% sobre la totalidad del servicio. Los datos solo se gravan en lo que excede 1,5 UVT al mes.
- **Aplicación:** no aplica al POS minorista; aplica al operador.
- **Estado:** VALIDADO-OFICIAL.

### R21. Marco contable (Decretos 2420/2015 y 2483/2019; PUC del Decreto 2650/1993)
- **Estado:** **PENDIENTE DE VALIDACIÓN LEGAL**. No se leyó la fuente oficial (CTCP o MinCIT) dentro del presupuesto.
- **Referencia no validada:** Grupo 1 aplica NIIF plenas, Grupo 2 NIIF para Pymes y Grupo 3 la contabilidad simplificada de microempresas. Los criterios de cada grupo están en el DUR 2420/2015, con anexos actualizados por el Decreto 2483/2019. El PUC del Decreto 2650/1993 es solo un catálogo de referencia para quien no está obligado a usarlo.
- **Recomendación:** que el plan de cuentas sea configurable por tenant.

---

## 2. Reformas, derogaciones y suspensiones a 2026-12-01

| Norma o proyecto | Estado | Efecto en el POS | Validación |
|---|---|---|---|
| DL 1390/2025 (emergencia económica) y DL 1474/2025 (medidas tributarias) | Suspendidos por los Autos 082 y 084 del 29-ene-2026. **Inexequibles**: C-075/2026 y C-079/2026 (15-abr-2026). Rigieron entre el 30-dic-2025 y el 28-ene-2026. Lo pagado de impuestos indirectos se devuelve a quien lo acredite. | Ninguno vigente. El DL 1474 incluía IVA y consumo según el Procurador. Las ventas de ese mes con tarifas del DL 1474 requieren revisión, si las hubo. | VALIDADO-OFICIAL (C-079/2026) |
| DL 240/2026 | Vigente **solo en 2026**: INC 16% a juegos en línea (512-1 num. 4 y 512-22), impuesto al patrimonio y regularización de facturación (Res. 11/2026). | No afecta tarifas de comercio y restaurantes. | VALIDADO-OFICIAL (texto en el ET de la DIAN) |
| PL 477/2026 Cámara y 328/2026 Senado ("Ley de Rescate Económico", radicado el 29-oct-2026 con mensaje de urgencia) | En comisiones económicas conjuntas, con votación prevista el 1 y 2 de diciembre; plenarias hacia el 17 y 18 de diciembre. | Proponía pasar bienes del 5% al 19% (parte retirada en el debate), IVA 19% más consumo a licores, y un nuevo impuesto a bebidas endulzadas desde 2028. | **PENDIENTE**: solo prensa. Sin efecto jurídico hoy. |
| PL 454/2026 Cámara (sector gastronómico, 21-oct-2026) | Radicado. | IVA del 5% para restaurantes y franquicias, sustituyendo al INC. El INC quedaría integrado al SIMPLE. | **PENDIENTE**: solo prensa. |
| PL 004/2026 Cámara (reforma del 20-jul-2026) | Estado no claro; posiblemente sustituido por el 477/2026. | Elevar el tope del impuesto al consumo. | **PENDIENTE** |

Conclusión: **a 2026-12-01 no hay cambio vigente** en IVA 19/5, INC 8%, bolsas, IBUA ni ICUI frente a 2025, salvo el ajuste anual de tarifas. Las tarifas con vigencia (`validFrom/validTo`) están justificadas: un cambio podría regir desde 2027.

---

## 3. Matriz de cobertura legal

| Tributo | ¿Aplica a un POS minorista o restaurante? | Naturaleza | Quién lo recauda | Código DIAN | Estado |
|---|---|---|---|---|---|
| IVA 19% | Sí (comercio; restaurante en franquicia) | Se cobra al consumidor en el documento | El vendedor responsable | 01 | VALIDADO |
| IVA 5% | Sí (bienes del 468-1) | Se cobra al consumidor | El vendedor responsable | 01 | VALIDADO |
| IVA exento (0%) | Sí (bienes del 477) | Se cobra al 0%; base exenta | El vendedor; la devolución es para productores | 01 (0%) | VALIDADO; reventa por minorista PENDIENTE |
| Excluido | Sí (424; restaurante bajo 426) | No se cobra | — | sin tributo | VALIDADO |
| No sujeto | Marginal | No se cobra | — | — | No se analizó en detalle |
| No responsable de IVA (437 par. 3) | Sí (persona natural pequeña) | No cobra IVA | — | — | VALIDADO |
| INC restaurante y bar 8% | Sí | Se cobra al consumidor; incluido en el precio | El prestador; en el SIMPLE se paga vía SIMPLE | 04 | VALIDADO |
| INC no responsable (512-13) | Sí | No cobra INC | — | — | VALIDADO |
| INC otros bienes (512-3 a 512-5: vehículos, aerodinos) | Raro | Se cobra | El vendedor | 04 | No se profundizó |
| INC telefonía y datos 4% | No (lo cobra el operador) | — | El operador | 04 | VALIDADO |
| INC bolsas | Sí | Valor fijo por unidad que se cobra al consumidor | El responsable de IVA | 22 | VALIDADO (tarifa $73: confirmar PDF) |
| IBUA | No lo recauda el minorista | Obligación del productor o importador; para el minorista es costo | Productor o importador | 34 | VALIDADO |
| ICUI | No lo recauda el minorista | Igual que el IBUA | Productor o importador | 35 | VALIDADO |
| Consumo departamental de licores y cigarrillos (Ley 223/1995, Ley 1816/2016) | No lo recauda el minorista | Obligación del productor o importador; costo para el minorista | Productor o importador ante el departamento | 02 / 08 / 32 | **PENDIENTE** (no leído) |
| ICA | Sí, pero periódico | Declaración municipal; no se cobra como línea al consumidor | El comercio (contribuyente); en el SIMPLE va integrado | 03 (informativo) | **PENDIENTE** (normas municipales) |
| ReteICA | Lo sufre el comercio | Anticipo municipal | El pagador o agente | 07 | **PENDIENTE** |
| Retefuente (renta) | Lo sufre el comercio (tarjetas o clientes empresa) | Anticipo de renta | El agente retenedor | 06 | **PENDIENTE** (tarifas DUR) |
| ReteIVA | Lo sufre el comercio (tarjetas, grandes contribuyentes) | Anticipo de IVA, 15% por defecto | La entidad de tarjeta o el agente | 05 | VALIDADO (437-1, 437-2) |
| SIMPLE | Régimen del comercio | Anticipos bimestrales y declaración anual; integra renta, ICA e INC | El contribuyente | — | VALIDADO |
| GMF 4×1000 | Sí (cuentas del comercio) | Gasto financiero; no va en la factura | El banco | — | VALIDADO |

---

## 4. Validación legal de los 18 casos (AUDIT-BRIEF §24)

| # | Supuesto | Veredicto legal |
|---|---|---|
| 1 | IVA 19% incluido: 119.000 → base 100.000 e IVA 19.000 | **Correcto** (468; 1480 art. 26) |
| 2 | IVA 5%: 105.000 → base 100.000 | **Correcto**, si el bien está en el 468-1 |
| 3 | Restaurante responsable de INC: 108.000 → base 100.000, INC 8.000 | **Correcto** (512-9). Incluye a los contribuyentes del SIMPLE: cobran el INC y lo pagan vía SIMPLE. |
| 4 | Franquicia con IVA 19%, INC 0 | **Correcto** (426 parágrafo; 512-1 num. 3). Exequible según la C-503/2023 (extracto del normograma DIAN). |
| 5 | Restaurante no responsable de INC: total 100.000, no "exento" | **Correcto** (512-13). Solo aplica a **personas naturales** con ingresos del año anterior inferiores a 3.500 UVT y un establecimiento. Una persona jurídica nunca es no responsable. El SIMPLE ya no exime desde 2023. |
| 6 | Carrito mixto con bases diferenciadas | **Correcto conceptualmente.** Exento ≠ excluido (477 vs. 424). Mezclar INC e IVA en un mismo documento solo es legal si el establecimiento tiene ambas actividades (p. ej. restaurante con tienda). Ver caso 13. |
| 7 | Descuento global incondicionado del 10% proporcional reduce la base | **IVA: correcto** (art. 454), si consta en el documento y no está sujeto a condición. Aritmética verificada: 45.000 / 720 / 1.710 / 450 / 47.880. **INC: PENDIENTE.** Es razonable que el "precio total de consumo" sea el neto cobrado, pero no hay norma o doctrina oficial leída. Si el descuento es condicionado (pronto pago, fidelidad redimible después), **no** reduce la base. |
| 8 | Devolución parcial: revierte base 9.000 e IVA 1.710 | **Correcto** (art. 484: tarifa "a la que, en su momento, estuvo sujeta"). En el DEE POS se hace con **nota de ajuste** que referencia el CUDE. El número anulado no se reutiliza. |
| 9 | Propina 10.000 fuera de la base; ingreso propio 100.000 | **Correcto para INC** (512-9; Oficio 904106/2022). Tope sugerido del 10% y aceptación del consumidor (Ley 1935, PENDIENTE de leer). Para franquicias con IVA, la exclusión de la propina de la base está PENDIENTE. |
| 10 | Comisión de pasarela 3.000: no reduce el IVA; liquidación 116.000 | **La comisión no reduce la base** (art. 447: valor total de la operación). Es gasto (530515) y su propio IVA es descontable si hay factura. **La liquidación de 116.000 está incompleta**: la entidad de tarjetas practica ReteIVA (15% de 19.000 = 2.850, art. 437-2 num. 5), posible retefuente y reteICA, y la comisión puede traer IVA. Lo retenido es un anticipo (1355), no una reducción del impuesto. |
| 11 | Pago mixto sin duplicar impuestos | **Correcto.** El medio de pago no altera el hecho generador ni la base. Las retenciones de tarjeta solo aplican sobre la porción pagada con tarjeta. |
| 12 | Redondeo de efectivo | **Parcialmente sustentado.** El IVA puede aproximarse a la decena más cercana (DUR 1.3.1.1.1) y el validador tolera ±$5. No se halló norma que autorice redondear el **total** cobrado en efectivo. Por el art. 26 de la Ley 1480, el consumidor solo paga el precio anunciado: un redondeo hacia arriba sin consentimiento es riesgoso. El redondeo del total no debe tocar base ni impuestos y debe registrarse aparte. "Nunca venta positiva → 0" es correcto. **PENDIENTE** de doctrina SIC sobre vueltas y redondeo. |
| 13 | Misma bebida en tres contextos | (a) **Supermercado:** IVA según la partida (p. ej. 19%); el IBUA lo cobró el productor y para el minorista es costo. (b) **Dentro del servicio de restaurante:** INC 8% sobre el precio de consumo, porque las "bebidas acompañantes de todo tipo" integran la base (512-9). (c) **Comercio mixto que la vende como mercancía independiente:** **PENDIENTE**. El 426 grava como servicio el expendio "para ser llevadas por el comprador"; solo los alimentos **excluidos de IVA** vendidos sin transformación salen de la base del INC (512-9). Una bebida industrial gravada con IVA vendida por un restaurante tiene tratamiento dudoso. Requiere contador. |
| 14 | Saludables según sea productor, importador o minorista | **Correcto.** Responsables solo el productor o importador (513-2, 513-7). El minorista **no** recauda IBUA ni ICUI ni los discrimina como tributo propio. Si el POS lo hace, es cobro indebido. Para el minorista es mayor costo. Un comercio que produce (p. ej. elabora bebidas azucaradas envasadas) sí podría ser responsable: configuración especial. |
| 15 | Compra 60.000 + IVA 11.400; venta 100.000 + IVA 19.000; a pagar 7.600 | **Correcto** si: el vendedor es responsable de IVA; la compra tiene factura electrónica o DEE con adquirente identificado (616-1 par. 2; Res. 227 art. 1.5.1.3.2.4 par. 1); y se destina a operaciones gravadas (art. 488). **Para un restaurante bajo INC es incorrecto**: el IVA de 11.400 no es descontable (512-1: el INC no da descontables; el servicio está excluido de IVA), así que es costo. Antes de retenciones. |
| 16 | Cambio de tarifa histórico | **Correcto.** Causación en la emisión (429). Las devoluciones usan la tarifa original (484). |
| 17 | Cambio de período | **Correcto.** La devolución se descuenta en el período en que ocurre (484). El período anterior no se reescribe. |
| 18 | Facturación fallida | **Correcto.** Contingencia del emisor: documento físico y transmisión en 48 horas tras superar el impedimento. Fallas de la DIAN: 48 horas desde el restablecimiento. El número anulado no se reutiliza. Un webhook o reintento debe ser idempotente por CUDE o consecutivo. |

---

## 5. Decisiones que requieren contador o abogado

1. **INC y descuentos:** si los descuentos incondicionados reducen el "precio total de consumo" (512-9) y cómo se tratan los descuentos condicionados o por fidelización.
2. **Cortesías y autoconsumo en restaurantes bajo INC:** si causan INC, con qué base y con qué soporte (el art. 421 solo cubre IVA).
3. **Comercio mixto** (restaurante con tienda o panadería con productos empacados): qué líneas llevan IVA y cuáles INC (caso 13). Incluye el tratamiento de bebidas industriales gravadas con IVA vendidas sin transformación.
4. **Tope de 5 UVT del tiquete POS** (art. 616-1 par. 2) frente a la frase "independientemente del valor" de la Res. 227 (art. 1.5.1.3.2.1). Definir si el POS bloquea o advierte por encima de 5 UVT antes de impuestos ($261.870 en 2026) y si obliga a emitir factura electrónica.
5. **Redondeo del total en efectivo:** si es legal, quién asume la diferencia y cómo se contabiliza. Doctrina SIC sobre vueltas.
6. **Propina en restaurantes franquiciados con IVA:** si está o no en la base del IVA.
7. **Retenciones con tarjeta** (tarifas de retefuente, reteIVA y reteICA por municipio) y su conciliación en la liquidación de la pasarela.
8. **Minorista que revende bienes exentos (477):** si reporta como exento o como excluido y si tiene derecho a devolución.
9. **Cuentas PUC del INC, la propina y los impuestos saludables en el costo:** catálogo configurable; el default sugerido es 2495, 2815 e inventario (14xx).
10. **Clasificación del grupo NIIF (1, 2 o 3) del tenant** y su efecto en los reportes.
11. **Ventas del 30-dic-2025 al 28-ene-2026 bajo el DL 1474:** si alguna tarifa del POS se modificó en ese lapso, revisar las devoluciones ordenadas por la C-079/2026.
12. **Reforma en trámite (PL 477/2026 y PL 454/2026):** revisar tarifas y vigencias en cuanto se sancione una ley. Las tarifas deben poder programarse por fecha.
13. **Tasas departamentales de licores y cigarrillos:** confirmar que el minorista no las discrimina (fuente oficial no leída).

---

## 6. Pendientes de lectura oficial (para cerrar)

- Ley 1935/2018: texto oficial (secretariasenado no respondió; funcionpublica falló por TLS).
- PDF de la Circular DIAN 000005/2025 (tarifa de bolsas de $73).
- Resolutivos de las sentencias C-435/2023, C-006/2026, C-020/2026 y C-503/2023.
- ET art. 458 (base del retiro).
- DUR 1625/2016: tarifas de retención por pagos con tarjeta.
- Decretos 2420/2015 y 2483/2019 (CTCP o MinCIT).
- Leyes 223/1995 y 1816/2016 (licores y tabaco).
- Estado oficial en la Gaceta del Congreso del PL 477/2026 y del PL 454/2026.
