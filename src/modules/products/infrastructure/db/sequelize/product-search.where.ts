import {
 literal, Op, type Sequelize, type WhereOptions
} from 'sequelize'

import type { ProductSearchPlan } from '../../../domain/services/product-search.service'
import { hasProductSearchIndex, productSearchFtsTable } from './product-search-index'

const quote = (identifier: string): string => `"${identifier.replace(/"/g, '""')}"`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Rollback sin desplegar: `PRODUCT_SEARCH_FTS=false` vuelve al `LIKE` (mismos resultados, sin índice). */
export const productSearchFtsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.PRODUCT_SEARCH_FTS !== 'false'

/**
 * Traduce un plan de búsqueda a un `where` de Sequelize para `product_models`.
 *
 * Coincidencia = nombre contiene el término (mismo `LIKE` histórico) **o** código exacto
 * (`pId`, `pCode`, `ProBarCode`; cada uno con índice B-tree).
 *
 * En SQLite, con plan `partial` y el índice FTS5 instalado, el nombre se resuelve primero
 * con el índice (`rowid IN (SELECT rowid FROM fts …)`) y el `LIKE` se vuelve a evaluar
 * sobre la fila: el resultado es idéntico al histórico aunque el tokenizador pliegue
 * mayúsculas Unicode que `LIKE` no pliega. Sin índice, o con plan `short`, queda el `LIKE`
 * de siempre. En PostgreSQL la consulta no cambia: el índice GIN pg_trgm atiende el `LIKE`.
 *
 * SQL en texto plano solo para la subconsulta FTS (tabla virtual sin modelo); el término
 * se escapa con `sequelize.escape`.
 */
export async function buildProductSearchWhere (
  db: Sequelize,
  schemaName: string,
  plan: ProductSearchPlan
): Promise<WhereOptions> {
  const nameMatches = { pName: { [Op.substring]: plan.term } }
  // `pId` is a uuid column in PostgreSQL: comparing it with arbitrary text raises an error there.
  const exactCodes = [...(UUID.test(plan.term) ? [{ pId: plan.term }] : []), { pCode: plan.term }, { ProBarCode: plan.term }]
  const useFts = plan.kind === 'partial' && db.getDialect() === 'sqlite' && productSearchFtsEnabled() && await hasProductSearchIndex(db, schemaName)

  if (!useFts) return { [Op.or]: [nameMatches, ...exactCodes] }

  const fts = quote(productSearchFtsTable(schemaName))
  const pattern = db.escape(`%${plan.term}%`)

  return {
    [Op.or]: [
      { [Op.and]: [literal(`rowid IN (SELECT rowid FROM ${fts} WHERE "pName" LIKE ${pattern})`), nameMatches] },
      ...exactCodes
    ]
  }
}
