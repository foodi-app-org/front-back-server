/**
 * EconomicActivity Entity
 * Actividad económica CIIU Rev. 4 A.C. (DANE / DIAN) que un comercio
 * declara en su RUT y que exigen las pasarelas (p. ej. Wompi) al vincularlo.
 */
export interface EconomicActivity {
  eaId: string
  /** Código CIIU de 4 dígitos, p. ej. "5611". */
  eaCode: string
  eaName: string
  /** Letra de la sección CIIU, p. ej. "I". */
  eaSection: string
  eaSectionName: string
  eaState: number
  eaDatCre?: Date
  eaDatMod?: Date
}
