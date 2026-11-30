import { QueryInterface } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { ECONOMIC_ACTIVITY_MODEL, StateEconomicActivityEnum } from '../../../models/sequelize-economic-activity.model'
import { LogInfo } from '@shared/utils/logger.utils'

const SECTIONS: Record<string, string> = {
  C: 'Industrias manufactureras',
  G: 'Comercio al por mayor y al por menor; reparación de vehículos automotores y motocicletas',
  H: 'Transporte y almacenamiento',
  I: 'Alojamiento y servicios de comida',
  J: 'Información y comunicaciones',
  S: 'Otras actividades de servicios'
}

/**
 * Subconjunto CIIU Rev. 4 A.C. (DANE) relevante para comercios que venden
 * por la plataforma. Para ampliar el catálogo agrega una nueva migración DML.
 */
const ACTIVITIES: Array<[code: string, section: string, name: string]> = [
  ['1011', 'C', 'Procesamiento y conservación de carne y productos cárnicos'],
  ['1040', 'C', 'Elaboración de productos lácteos'],
  ['1081', 'C', 'Elaboración de productos de panadería'],
  ['1082', 'C', 'Elaboración de cacao, chocolate y productos de confitería'],
  ['1089', 'C', 'Elaboración de otros productos alimenticios n.c.p.'],
  ['1104', 'C', 'Elaboración de bebidas no alcohólicas, producción de aguas minerales y de otras aguas embotelladas'],
  ['1410', 'C', 'Confección de prendas de vestir, excepto prendas de piel'],
  ['4711', 'G', 'Comercio al por menor en establecimientos no especializados con surtido compuesto principalmente por alimentos, bebidas o tabaco'],
  ['4719', 'G', 'Comercio al por menor en establecimientos no especializados, con surtido compuesto principalmente por productos diferentes de alimentos, bebidas y tabaco'],
  ['4721', 'G', 'Comercio al por menor de productos agrícolas para el consumo en establecimientos especializados'],
  ['4722', 'G', 'Comercio al por menor de leche, productos lácteos y huevos, en establecimientos especializados'],
  ['4723', 'G', 'Comercio al por menor de carnes (incluye aves de corral), productos cárnicos, pescados y productos de mar, en establecimientos especializados'],
  ['4724', 'G', 'Comercio al por menor de bebidas y productos del tabaco, en establecimientos especializados'],
  ['4729', 'G', 'Comercio al por menor de otros productos alimenticios n.c.p., en establecimientos especializados'],
  ['4741', 'G', 'Comercio al por menor de computadores, equipos periféricos, programas de informática y equipos de telecomunicaciones en establecimientos especializados'],
  ['4752', 'G', 'Comercio al por menor de artículos de ferretería, pinturas y productos de vidrio en establecimientos especializados'],
  ['4761', 'G', 'Comercio al por menor de libros, periódicos, materiales y artículos de papelería y escritorio, en establecimientos especializados'],
  ['4771', 'G', 'Comercio al por menor de prendas de vestir y sus accesorios (incluye artículos de piel) en establecimientos especializados'],
  ['4772', 'G', 'Comercio al por menor de todo tipo de calzado y artículos de cuero y sucedáneos del cuero en establecimientos especializados'],
  ['4773', 'G', 'Comercio al por menor de productos farmacéuticos y medicinales, cosméticos y artículos de tocador en establecimientos especializados'],
  ['4774', 'G', 'Comercio al por menor de otros productos nuevos en establecimientos especializados'],
  ['4781', 'G', 'Comercio al por menor de alimentos, bebidas y tabaco, en puestos de venta móviles'],
  ['4791', 'G', 'Comercio al por menor realizado a través de internet'],
  ['4792', 'G', 'Comercio al por menor realizado a través de casas de venta o por correo'],
  ['4799', 'G', 'Otros tipos de comercio al por menor no realizado en establecimientos, puestos de venta o mercados'],
  ['5320', 'H', 'Actividades de mensajería'],
  ['5611', 'I', 'Expendio a la mesa de comidas preparadas'],
  ['5612', 'I', 'Expendio por autoservicio de comidas preparadas'],
  ['5613', 'I', 'Expendio de comidas preparadas en cafeterías'],
  ['5619', 'I', 'Otros tipos de expendio de comidas preparadas n.c.p.'],
  ['5621', 'I', 'Catering para eventos'],
  ['5629', 'I', 'Actividades de otros servicios de comidas'],
  ['5630', 'I', 'Expendio de bebidas alcohólicas para el consumo dentro del establecimiento'],
  ['6201', 'J', 'Actividades de desarrollo de sistemas informáticos (planificación, análisis, diseño, programación, pruebas)'],
  ['9601', 'S', 'Lavado y limpieza, incluso la limpieza en seco, de productos textiles y de piel'],
  ['9602', 'S', 'Peluquería y otros tratamientos de belleza']
]

export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  const now = new Date()
  await queryInterface.bulkInsert(
    { schema: schemaName, tableName: ECONOMIC_ACTIVITY_MODEL },
    ACTIVITIES.map(([eaCode, eaSection, eaName]) => ({
      eaId: uuidv4(),
      eaCode,
      eaName,
      eaSection,
      eaSectionName: SECTIONS[eaSection],
      eaState: StateEconomicActivityEnum.ACTIVE,
      eaDatCre: now,
      eaDatMod: now
    }))
  )
  LogInfo('Economic activities (CIIU) inserted successfully.')
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.bulkDelete(
    { schema: schemaName, tableName: ECONOMIC_ACTIVITY_MODEL },
    { eaCode: ACTIVITIES.map(([code]) => code) },
    {}
  )
}
