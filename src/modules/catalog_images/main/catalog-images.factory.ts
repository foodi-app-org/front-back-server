import { getTenantName } from '../../../shared/utils/tenant.utils'
import { CatalogImagesService } from '../application/catalog-images.service'
import { SequelizeCatalogImageRepository } from '../infrastructure/repositories/sequelize-catalog-image.repository'

/** Gallery service of the caller's store. */
export const CatalogImagesServiceFactory = (idStore: string): CatalogImagesService =>
  new CatalogImagesService(new SequelizeCatalogImageRepository(getTenantName(idStore), idStore))
