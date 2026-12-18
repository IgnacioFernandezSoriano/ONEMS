import type { CityFilterMode } from './allocationPlanCalculator'

/** Regla de tope diario: máximo de envíos por nodo (panelista) y día para un conjunto de ciudades. */
export interface CapRule {
  id?: string
  city_ids: string[]
  mode: CityFilterMode
  max_per_node_day: number
}

export type CapRuleError = 'no_cities' | 'invalid_max'

export function validateCapRule(r: CapRule): CapRuleError | null {
  if (!r.city_ids || r.city_ids.length === 0) return 'no_cities'
  if (!Number.isInteger(r.max_per_node_day) || r.max_per_node_day < 1) return 'invalid_max'
  return null
}

/** Filtro de balanceo/lectura: ciudades (con modo) y/o producto. */
export interface BalanceFilter {
  cityIds: string[]
  mode: CityFilterMode
  productId: string | null
}

export function filterToRpcParams(f: BalanceFilter | null): {
  p_city_filter_ids: string[] | null
  p_city_filter_mode: CityFilterMode | null
  p_product_id: string | null
} {
  if (!f) return { p_city_filter_ids: null, p_city_filter_mode: null, p_product_id: null }
  const hasCities = f.cityIds.length > 0
  return {
    p_city_filter_ids: hasCities ? f.cityIds : null,
    p_city_filter_mode: hasCities ? f.mode : null,
    p_product_id: f.productId,
  }
}
