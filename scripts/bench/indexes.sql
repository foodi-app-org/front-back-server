-- Índices candidatos (V1). __T__ = prefijo del comercio. Cada uno se valida con EXPLAIN QUERY PLAN en run.js.
CREATE INDEX IF NOT EXISTS "bx_carts_ref" ON "__T__.shopping_carts" ("shoppingCartRefCode");
CREATE INDEX IF NOT EXISTS "bx_carts_pid" ON "__T__.shopping_carts" ("pId");
CREATE INDEX IF NOT EXISTS "bx_sold_ref" ON "__T__.product_models_sold" ("pCodeRef");
CREATE INDEX IF NOT EXISTS "bx_extras_sold_pid" ON "__T__.products_extras_sold" ("pId");
CREATE INDEX IF NOT EXISTS "bx_optional_sold_pid" ON "__T__.products_optional_extras_sold" ("pId");
CREATE INDEX IF NOT EXISTS "bx_sub_optional_sold_parent" ON "__T__.products_sub_optional_extras_sold" ("opExPid");
CREATE INDEX IF NOT EXISTS "bx_kardex_unit_date" ON "__T__.stock_history" ("pId", "createdAt");
CREATE INDEX IF NOT EXISTS "bx_kardex_source" ON "__T__.stock_history" ("sourceDocType", "sourceDocId");
CREATE INDEX IF NOT EXISTS "bx_kardex_date_cover" ON "__T__.stock_history" ("createdAt", "type", "delta");
CREATE INDEX IF NOT EXISTS "bx_product_barcode" ON "__T__.product_models" ("ProBarCode");
CREATE INDEX IF NOT EXISTS "bx_product_code" ON "__T__.product_models" ("pCode");
CREATE INDEX IF NOT EXISTS "bx_product_category" ON "__T__.product_models" ("carProId", "pState");
CREATE INDEX IF NOT EXISTS "bx_product_state_name" ON "__T__.product_models" ("pState", "pName");
CREATE INDEX IF NOT EXISTS "bx_extras_pid" ON "__T__.products_extras" ("pId");
CREATE INDEX IF NOT EXISTS "bx_optional_pid" ON "__T__.products_optional_extras" ("pId");
CREATE INDEX IF NOT EXISTS "bx_sub_optional_parent" ON "__T__.products_sub_optional_extras" ("opExPid");
CREATE INDEX IF NOT EXISTS "bx_journal_lines_sale" ON "__T__.journal_entry_lines" ("saleId");
CREATE INDEX IF NOT EXISTS "bx_refunds_reference" ON "__T__.sale_refunds" ("saleReference");
