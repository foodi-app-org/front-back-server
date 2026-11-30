/**
 * TypeRoad Entity
 * Road type used in addresses (Calle, Carrera, Avenida...).
 */
export interface TypeRoad {
  rId: string
  rName: string
  rState: number
  rDatCre?: Date
  rDatMod?: Date
}
