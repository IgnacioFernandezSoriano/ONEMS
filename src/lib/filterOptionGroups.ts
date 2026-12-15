/**
 * Filtros con dos secciones: "Activos" arriba y "Inactivos" abajo (separados por una raya).
 *
 * Muchos filtros listan nombres sacados de los datos (p. ej. one_db.product_name), no ids. Para saber si
 * un nombre corresponde a un maestro inactivo se busca por nombre en la tabla maestra: un nombre es
 * inactivo solo si TODOS los registros con ese nombre están inactivos (o su padre lo está, cascada).
 * Un nombre que no aparece en el maestro se considera activo (no se esconde nada por falta de datos).
 */
import { isUsable } from './activeMasters'

export interface FilterOption {
  value: string
  label: string
  inactive?: boolean
}

export type MasterKind = 'carriers' | 'products' | 'cities' | 'regions' | 'postalCenters' | 'panelists' | 'nodes' | 'materials'

/** Clave de comparación por nombre: sin espacios sobrantes y sin mayúsculas. */
export function nameKey(name: string | null | undefined): string {
  return (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

export interface MasterIndex {
  /** Nombres (nameKey) cuyos registros están todos inactivos. */
  inactiveNames: Set<string>
  /** Ids de registros inactivos. */
  inactiveIds: Set<string>
}

/**
 * Construye el índice de un maestro. `names(row)` devuelve los nombres con los que puede aparecer la fila
 * en los datos (p. ej. un producto por su descripción y por su código).
 */
export function buildMasterIndex<T extends { id?: string | number | null }>(
  rows: T[],
  names: (row: T) => Array<string | null | undefined>
): MasterIndex {
  const activeNames = new Set<string>()
  const seenInactive = new Set<string>()
  const inactiveIds = new Set<string>()
  for (const r of rows) {
    const usable = isUsable(r)
    if (!usable && r.id != null) inactiveIds.add(String(r.id))
    for (const n of names(r)) {
      const k = nameKey(n)
      if (!k) continue
      if (usable) activeNames.add(k)
      else seenInactive.add(k)
    }
  }
  const inactiveNames = new Set([...seenInactive].filter((k) => !activeNames.has(k)))
  return { inactiveNames, inactiveIds }
}

/** Marca como inactivas las opciones cuyo nombre está en el índice. */
export function markByName(
  values: string[],
  index: MasterIndex | undefined,
  label: (v: string) => string = (v) => v
): FilterOption[] {
  return values.map((v) => ({ value: v, label: label(v), inactive: !!index?.inactiveNames.has(nameKey(v)) }))
}

/** Marca como inactivas las opciones cuyo id está en el índice. */
export function markById<T>(
  rows: T[],
  index: MasterIndex | undefined,
  id: (r: T) => string | number,
  label: (r: T) => string,
  value: (r: T) => string = (r) => String(id(r))
): FilterOption[] {
  return rows.map((r) => ({ value: value(r), label: label(r), inactive: !!index?.inactiveIds.has(String(id(r))) }))
}

/** Separa activos e inactivos conservando el orden de entrada. */
export function splitActive(options: FilterOption[]): { active: FilterOption[]; inactive: FilterOption[] } {
  return { active: options.filter((o) => !o.inactive), inactive: options.filter((o) => o.inactive) }
}

/** Opciones a partir de filas que ya traen su estado (status / is_active y padres embebidos). */
export function markRows<T>(rows: T[], value: (r: T) => string, label: (r: T) => string): FilterOption[] {
  return rows.map((r) => ({ value: value(r), label: label(r), inactive: !isUsable(r) }))
}
