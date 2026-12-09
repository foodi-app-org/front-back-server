/**
 * Recognized merchandise of a sale in minor units: the persisted net (after
 * discount) or, for legacy rows without it, gross minus discount (never < 0).
 * Rounded once, in SQL, from the decimal column; everything after is integer.
 */
export const ORIGINAL_MINOR_SQL = `CAST(ROUND(100 * CASE
    WHEN o."netTotal" IS NOT NULL THEN CASE WHEN o."netTotal" < 0 THEN 0 ELSE o."netTotal" END
    WHEN COALESCE(o."totalProductsPrice", 0) - COALESCE(o."discountAmount", 0) < 0 THEN 0
    ELSE COALESCE(o."totalProductsPrice", 0) - COALESCE(o."discountAmount", 0)
  END) AS BIGINT)`
