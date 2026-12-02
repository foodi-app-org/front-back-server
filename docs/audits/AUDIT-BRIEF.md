# Enunciado de la auditoría integral (referencia para consolidar y re-auditar)

Origen: prompt del propietario del proyecto, 2026-12-01. Este archivo conserva lo necesario para consolidar y repetir la auditoría; el texto completo vive en la conversación.

## Prioridades (en orden)
1. Cumplimiento legal · 2. Integridad financiera · 3. Exactitud matemática · 4. Integridad contable · 5. Seguridad · 6. Trazabilidad · 7. UX · 8. Rendimiento · 9. Mantenibilidad.

## Reglas
- No asumir que algo funciona por existir interfaz/entidad/test: evidencia de extremo a extremo.
- No modificar código antes del diagnóstico + SPEC. No duplicar motores. Conservar funcionalidades.
- Backend = autoridad de ventas e impuestos; el front solo previsualiza.
- CIIU sugiere perfil, no sustituye responsabilidades RUT, clasificación de producto ni naturaleza de la operación.
- No convertir ICA/ReteICA/retenciones/renta/SIMPLE/GMF en recargos al consumidor.
- No recalcular ventas históricas con tarifas actuales; no inventar impuestos históricos.
- No publicar paquetes, desplegar, transmitir documentos fiscales reales ni migraciones destructivas sin autorización.
- Validaciones que requieran contador, credenciales o habilitación DIAN quedan PENDIENTES explícitas.

## Secciones auditadas
3 normativa · 4 onboarding · 5 perfil fiscal · 6 cobertura de impuestos · 7 productos · 8 multiactividad · 9 precisión monetaria · 10 descuentos · 11 propinas/domicilios/cargos · 12 mesas/pedidos/reservas · 13 pagos/caja/redondeo · 14 cancelaciones/devoluciones · 15 contabilidad · 16 compras/inventario/costo · 17 reportes · 18 facturación electrónica · 19 datos · 20 arquitectura · 21 seguridad multi-tenant · 22 concurrencia · 23 UX.

## Sección 24 — casos monetarios obligatorios (valores esperados independientes del motor; validar legalmente los supuestos)
1. IVA 19 % incluido: precio 119.000 → base 100.000, IVA 19.000, total 119.000.
2. IVA 5 % incluido: 105.000 → base 100.000, IVA 5.000.
3. Restaurante responsable de INC: 108.000 → base 100.000, INC 8.000.
4. Restaurante en franquicia, operación gravada con IVA 19 %: 119.000 → base 100.000, IVA 19.000, INC 0.
5. Restaurante no responsable de INC: 100.000 → importe 100.000, INC 0, total 100.000 (no clasificarlo como exento).
6. Carrito mixto: servicio restaurante INC 10.800; IVA19 11.900; IVA5 10.500; excluido 10.000; exento 10.000 → antes de impuestos 50.000; INC 800; IVA19 1.900; IVA5 500; impuestos 3.200; total 53.200. Bases gravadas, exentas e importes excluidos diferenciados.
7. Caso 6 con descuento global incondicionado 10 % proporcional → descuento sobre precio final 5.320; antes de impuestos 45.000; INC 720; IVA19 1.710; IVA5 450; impuestos 2.880; total 47.880.
8. Devolución parcial del producto IVA19 del caso 7 → base revertida 9.000; IVA revertido 1.710; devolución 10.710; neto restante 37.170. Conservar documentos originales y registrar ajustes.
9. Propina voluntaria: venta 108.000 (INC) + propina 10.000 → base 100.000, INC 8.000, propina 10.000, recaudo 118.000, ingreso propio 100.000.
10. Comisión de pasarela 3.000 sobre venta 119.000 (IVA incluido) → ingreso antes de impuestos 100.000; IVA generado 19.000; venta 119.000; liquidación bancaria 116.000. La comisión no reduce el IVA generado; clasificarla contablemente.
11. Pago mixto 119.000 = efectivo 50.000 + tarjeta 69.000: impuestos no se duplican.
12. Redondeo de efectivo con 1, 30, 49, 50, 99, 101, 1.049, 1.051, 19.999, fraccionarios y montos elevados: sin pérdidas arbitrarias, sin alterar impuestos, nunca venta positiva → 0.
13. Misma bebida: mercancía en supermercado / parte del servicio integral de restaurante / mercancía independiente en comercio mixto → impuesto legal en cada caso.
14. Impuestos saludables: productor / importador / minorista → no recaudar de nuevo indebidamente.
15. Compra base 60.000 + IVA 11.400 = 71.400; venta base 100.000 + IVA 19.000 = 119.000 → utilidad bruta 40.000; IVA generado 19.000; descontable 11.400; diferencia 7.600.
16. Cambio tributario histórico: venta con tarifa vigente; programar cambio; segunda venta; consultar ambas; devolver parcialmente la primera → cada una conserva su información.
17. Cambio de periodo: venta el último día del mes, devolución el primero del siguiente; consultar ambos periodos; conciliar documentos, impuestos, caja, inventario; no reescribir el periodo anterior.
18. Facturación fallida: error de transmisión, reintento, webhook duplicado, recuperación → sin duplicar pagos, ventas, impuestos ni documentos.

## Sección 25–26
Matriz de casos extremos (carrito vacío … manipulación GraphQL) y pruebas de propiedades con semillas reproducibles (invariantes: base+impuestos=total; desglose=consolidado; descuento ≤ elegible; devolución ≤ saldo; devolución total revierte exacto; pagos no alteran impuestos; residuos deterministas; idempotencia; asientos balanceados; reproducibilidad; aislamiento tenant; consistencia GraphQL/PDF/Excel/reportes/documentos).

## Formato de hallazgo (sección 27)
ID · módulo · pregunta · estado · esperado · actual · evidencia · archivo:línea · repositorio · función/entidad · fuente normativa · impacto financiero/contable/tributario/operativo · riesgo · reproducción · resultado esperado/obtenido · solución · prueba.
Estados: CUMPLE · CUMPLE PARCIALMENTE · NO CUMPLE · NO IMPLEMENTADO · NO APLICA · NO VERIFICADO · PENDIENTE DE VALIDACIÓN LEGAL.
Gravedad: P0 bloqueante de distribución/riesgo fiscal/pérdida crítica · P1 defecto importante · P2 funcional/mantenibilidad · P3 mejora.

## Entregables
- `docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md` — 43 secciones (resumen, estado, alcance, actividades soportadas/parciales/no soportadas, marco normativo, matriz tributaria, RF/RNF, reglas, fórmulas, redondeo, arquitectura, entidades, flujos, ciclos de vida venta/devolución/documento fiscal, resolución de reglas, jerarquía, GraphQL, caché, suscripciones, seguridad, concurrencia, contabilidad, facturación electrónica, onboarding, UX, compatibilidad, migraciones, repos, despliegue, rollback, pruebas, casos de uso, extremos, aceptación, riesgos, dependencias, validaciones legales, criterios de distribución).
- `docs/checklists/POS-TAX-FINANCIAL-READINESS.md` — tareas por fases 0–10 con id, hallazgo, descripción, prioridad, repo, dependencias, archivos, aceptación, pruebas, estado, evidencia.
- `docs/audits/POS-PRODUCTION-READINESS.md` — cada actividad/modalidad: APTA PARA PRODUCCIÓN · APTA CON RESTRICCIONES · NO APTA · PENDIENTE DE VALIDACIÓN, con criterios de la sección 32.
- Respuestas explícitas a las 24 preguntas finales (sección 33), con veredicto por modalidad.

## Migración de comercios existentes (sección 31)
Diagnóstico previo, backfill seguro, simulación, idempotencia, validación por tenant, respaldo, despliegue progresivo, rollback, conciliación. No inventar impuestos históricos.

## Red team §51 — preguntas finales (respuestas en `FINANCIAL-RED-TEAM-REPORT.md` §24)
1. ¿Cuántas pruebas existían antes?
2. ¿Cuántas pruebas nuevas creaste?
3. ¿Cuántos casos generativos ejecutaste?
4. ¿Cuántos mutantes financieros detectaste?
5. ¿Cuántos mutantes sobrevivieron?
6. ¿Cuántos bugs nuevos descubriste?
7. ¿Cuántos P0, P1, P2 y P3?
8. ¿Cuántos corregiste?
9. ¿Qué diferencias financieras detectaste?
10. ¿Se produjeron asientos contables incorrectos?
11. ¿Se duplicaron ventas o pagos?
12. ¿Se duplicaron impuestos?
13. ¿Se detectaron errores en devoluciones?
14. ¿Se detectaron errores de caja?
15. ¿Se detectaron errores de inventario?
16. ¿Se detectaron errores históricos?
17. ¿Se detectaron discrepancias entre frontend y backend?
18. ¿Se detectaron problemas de permisos?
19. ¿El P&G representa correctamente los datos disponibles?
20. ¿El sistema informa cuando un resultado financiero es incompleto?
21. ¿Los reportes cuadran con sus registros originales?
22. ¿Qué escenarios no pudieron probarse?
23. ¿Qué riesgos permanecen?
24. ¿Qué funcionalidades actuales pueden considerarse técnicamente verificadas?
