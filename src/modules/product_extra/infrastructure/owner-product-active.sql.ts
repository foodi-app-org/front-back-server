/**
 * Condición SQL: el producto dueño del complemento está ACTIVO (`pState = 1`).
 *
 * Un extra pertenece a un producto (`products_extras.pId`). Al desactivar el producto sus extras conservan su
 * propio `exState` (así se restauran tal cual), pero NO deben contar como inventario ni salir en lecturas de
 * existencias: sin esta condición el KPI "Unidades en inventario", la vista "Unidades" y los reportes seguían
 * sumando el stock de extras de productos desactivados.
 *
 * `pId` es UUID en `product_models` y texto en `products_extras`: se compara como texto (igual que la
 * reconciliación del kardex).
 *
 * @param productTable - Tabla de productos ya calificada y entrecomillada (p. ej. `"tenant_x.product_models"`).
 * @param extraPidColumn - Columna `pId` del extra en la consulta que la usa.
 * @returns Fragmento booleano para un `WHERE` / `CASE`.
 */
export const ownerProductActiveSql = (productTable: string, extraPidColumn: string = '"pId"'): string =>
  `${extraPidColumn} IN (SELECT CAST("pId" AS VARCHAR(36)) FROM ${productTable} WHERE "pState" = 1)`
