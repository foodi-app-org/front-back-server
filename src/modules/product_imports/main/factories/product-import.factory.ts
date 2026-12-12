import { ProductImportService } from '../../application/product-import.service'
import { enqueueProductImport } from '../../infrastructure/processing/product-import-runner'
import { SequelizeImportCatalogReader, StoreImportSettings } from '../../infrastructure/repositories/sequelize-import-catalog.reader'
import { SequelizeProductImportRepository } from '../../infrastructure/repositories/sequelize-product-import.repository'

/** Casos de uso de borradores de importación del comercio de la sesión. */
export const productImports = (storeId: string): ProductImportService =>
  new ProductImportService(
    new SequelizeProductImportRepository(storeId),
    new SequelizeImportCatalogReader(storeId),
    new StoreImportSettings(storeId),
    { enqueue: jobId => { enqueueProductImport(storeId, jobId) } }
  )
