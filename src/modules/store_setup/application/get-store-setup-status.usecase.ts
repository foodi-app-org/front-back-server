import {
 buildStoreSetupStatus, StoreSetupReader, StoreSetupStatus
} from '../domain/store-setup'

export class GetStoreSetupStatusUseCase {
  constructor(private readonly reader: StoreSetupReader) {}

  async execute(idStore: string): Promise<StoreSetupStatus> {
    if (!idStore) throw new Error('El comercio es requerido')

    return buildStoreSetupStatus(await this.reader.snapshot(idStore))
  }
}
