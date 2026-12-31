/** @jest-environment node */
import {
 mkdtemp, rm, writeFile
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { defaultProfile } from '@modules/pos_print_manager/domain/types'
import {
 decodeBase64Image, imageToMono, setSharpForTests
} from '@modules/pos_print_manager/infrastructure/images'

import { loadLogoBase64 } from '../infrastructure/receipt-settings.reader'

const findStore = jest.fn()

jest.mock('@modules/app_configurations/main/factories/app-configuration-services.factory', () => ({
  AppConfigurationServices: {}
}))
jest.mock('@modules/store/main/factories/store-services.factory', () => ({
  StoreServicesPublic: { findById: { execute: (...args: unknown[]) => findStore(...args) } }
}))

describe('logo de la tirilla', () => {
  const previous = process.env.PATH_EXTERNAL_OS
  let directory: string

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'receipt-logo-'))
    process.env.PATH_EXTERNAL_OS = relative(homedir(), directory)
    setSharpForTests(null)
  })

  afterAll(async () => {
    if (previous === undefined) delete process.env.PATH_EXTERNAL_OS
    else process.env.PATH_EXTERNAL_OS = previous
    setSharpForTests(undefined)
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  it('prepara el archivo de la ficha pública para imprimirlo centrado en la tirilla', async () => {
    const { PNG } = require('pngjs')
    const image = new PNG({ width: 512, height: 128 })

    image.data.fill(255)
    image.data.set(Buffer.from([0, 0, 0, 255]))
    await writeFile(join(directory, 'store_shop-1.png'), PNG.sync.write(image))
    findStore.mockResolvedValueOnce({ Image: 'store_shop-1.png' })

    const logo = await loadLogoBase64('shop-1')

    expect(findStore).toHaveBeenCalledWith('shop-1')
    expect(logo).toEqual(expect.any(String))
    const raster = await imageToMono(decodeBase64Image(logo!), 'IMG_DEFAULT', { ...defaultProfile, widthDots: 384 })

    expect(raster).toMatchObject({ width: 256, height: 64 })
  })

  it('ignora un archivo corrupto o una referencia a otra tienda', async () => {
    await writeFile(join(directory, 'store_shop-2.png'), 'imagen inválida')
    findStore.mockResolvedValue({ Image: 'store_shop-2.png' })
    await expect(loadLogoBase64('shop-2')).resolves.toBeNull()
    await expect(loadLogoBase64('shop-1')).resolves.toBeNull()
  })
})
