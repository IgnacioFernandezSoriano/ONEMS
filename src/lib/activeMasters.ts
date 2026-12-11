/**
 * Maestros inactivos: no se ofrecen como opción en las pantallas de gestión (desplegables, listas para
 * elegir, botones de "añadir hijo"). Los informes y el diagnóstico NO usan esto: la historia se conserva.
 *
 * Un registro no se puede usar si está inactivo él o su "padre" (cascada):
 *   región inactiva → sus ciudades y nodos; ciudad inactiva → sus nodos;
 *   transportista inactivo → sus productos; centro postal inactivo → sus lectores.
 * Para la cascada, la consulta debe traer el padre embebido (ver PARENT_STATUS).
 *
 * Al editar algo ya guardado que apunta a un registro inactivo, ese valor se sigue mostrando marcado
 * "(inactivo)" para no perderlo ni cambiarlo sin querer (ver withCurrent).
 */

export interface StatusFlags {
  status?: string | null
  is_active?: boolean | null
}

interface WithParents extends StatusFlags {
  carrier?: StatusFlags | null
  carriers?: StatusFlags | null
  region?: StatusFlags | null
  regions?: StatusFlags | null
  city?: (StatusFlags & { region?: StatusFlags | null; regions?: StatusFlags | null; parent_region?: StatusFlags | null }) | null
  cities?: (StatusFlags & { region?: StatusFlags | null; regions?: StatusFlags | null; parent_region?: StatusFlags | null }) | null
  postal_center?: StatusFlags | null
  postal_centers?: StatusFlags | null
  // Alias propios de PARENT_STATUS (no chocan con campos existentes como `city` o `carrier`)
  parent_carrier?: StatusFlags | null
  parent_region?: StatusFlags | null
  parent_city?: (StatusFlags & { parent_region?: StatusFlags | null }) | null
  parent_pc?: StatusFlags | null
}

/** Embeds de PostgREST para traer el estado del padre junto al registro (cascada). */
export const PARENT_STATUS = {
  products: 'parent_carrier:carriers(status)',
  cities: 'parent_region:regions(status)',
  nodes: 'parent_city:cities(status, parent_region:regions(status))',
  readers: 'parent_pc:postal_centers(is_active)',
} as const

/** El propio registro está activo (status 'active' o is_active true; sin marca = activo). */
export function isActiveRow(r: StatusFlags | null | undefined): boolean {
  if (!r) return true
  if (r.is_active === false) return false
  if (r.status != null && r.status !== 'active') return false
  return true
}

/** Activo él y todos los padres que vengan embebidos en la fila. */
export function isUsable(r: unknown): boolean {
  if (!r || typeof r !== 'object') return false
  const row = r as WithParents
  if (!isActiveRow(row)) return false
  const city = row.city ?? row.cities
  return (
    isActiveRow(row.carrier ?? row.carriers) &&
    isActiveRow(row.region ?? row.regions) &&
    isActiveRow(city) &&
    isActiveRow(city?.region ?? city?.regions) &&
    isActiveRow(city?.parent_region) &&
    isActiveRow(row.postal_center ?? row.postal_centers) &&
    isActiveRow(row.parent_carrier) &&
    isActiveRow(row.parent_region) &&
    isActiveRow(row.parent_city) &&
    isActiveRow(row.parent_city?.parent_region) &&
    isActiveRow(row.parent_pc)
  )
}

/** Solo las filas utilizables. */
export function usableOnly<T>(rows: T[] | null | undefined): T[] {
  return (rows ?? []).filter(isUsable)
}

/**
 * Opciones para un desplegable: las utilizables, más el valor ya guardado (currentIds) aunque esté
 * inactivo, para que al editar se vea y no se pierda. `inactiveIds` dice cuáles marcar "(inactivo)".
 */
export function withCurrent<T extends { id: string }>(
  rows: T[] | null | undefined,
  currentIds: string | null | undefined | Array<string | null | undefined>
): { options: T[]; inactiveIds: Set<string> } {
  const keep = new Set((Array.isArray(currentIds) ? currentIds : [currentIds]).filter((x): x is string => !!x))
  const options: T[] = []
  const inactiveIds = new Set<string>()
  for (const r of rows ?? []) {
    if (isUsable(r)) options.push(r)
    else if (keep.has(r.id)) {
      options.push(r)
      inactiveIds.add(r.id)
    }
  }
  return { options, inactiveIds }
}

/**
 * Añade a una lista de opciones (ya filtrada) el valor actual si falta porque está inactivo, para que al
 * editar se siga viendo. Devuelve también su id para marcarlo "(inactivo)".
 */
export function ensureCurrent<T extends { id: string }>(
  options: T[],
  current: T | null | undefined
): { options: T[]; inactiveId: string | null } {
  if (!current?.id || options.some((o) => o.id === current.id)) return { options, inactiveId: null }
  return { options: [current, ...options], inactiveId: current.id }
}
