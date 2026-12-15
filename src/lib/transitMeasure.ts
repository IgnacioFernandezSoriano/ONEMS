// Medida de transito segun la unidad del estandar de la ruta:
// estandar en dias -> se mide en dias laborables; en horas (o sin estandar) -> horas laborables.
import type { TimeUnit } from './accountTime'

export interface TransitShipment {
  business_transit_hours: number | null
  business_transit_days: number | null
}

export interface StandardRef {
  standard_time: number | null
  time_unit: 'hours' | 'days' | null
}

export function measureUnit(std?: StandardRef | null): TimeUnit {
  return std?.time_unit === 'days' ? 'days' : 'hours'
}

export function measureOf(s: TransitShipment, unit: TimeUnit): number | null {
  const v = unit === 'days' ? s.business_transit_days : s.business_transit_hours
  return v === null || v === undefined ? null : Number(v)
}

// La medida expresada en horas (dias * 24), para medias presentables con formatDuration
export function measureHours(s: TransitShipment, unit: TimeUnit): number | null {
  const v = measureOf(s, unit)
  if (v === null) return null
  return unit === 'days' ? v * 24 : v
}

// Horas laborables de un envio sin importar estandar (cae a dias*24 si faltan horas)
export function shipmentHours(s: TransitShipment): number | null {
  if (s.business_transit_hours !== null && s.business_transit_hours !== undefined) {
    return Number(s.business_transit_hours)
  }
  if (s.business_transit_days !== null && s.business_transit_days !== undefined) {
    return Number(s.business_transit_days) * 24
  }
  return null
}

// ---- Helpers de J+K (agregados de rutas con unidades posiblemente distintas) ----

// Unidad comun de un grupo: la de sus elementos si todos coinciden; si mezclan, horas.
export function commonUnit(units: Iterable<TimeUnit>): TimeUnit {
  let found: TimeUnit | null = null
  for (const u of units) {
    if (found === null) found = u
    else if (found !== u) return 'hours'
  }
  return found ?? 'hours'
}

// Convierte un valor entre unidades (dias <-> horas, 1 dia = 24 h)
export function convertUnit(v: number, from: TimeUnit, to: TimeUnit): number {
  if (from === to) return v
  return from === 'days' ? v * 24 : v / 24
}

// Formato de J+K segun la unidad de la fila y el selector global.
// Filas en dias -> J+n (la desviacion conserva signo: +1); filas en horas -> "n.n h" o "n.nn d".
export function formatJK(
  value: number,
  rowUnit: TimeUnit,
  displayUnit: TimeUnit,
  signed = false,
): string {
  const sign = signed && value > 0 ? '+' : ''
  if (rowUnit === 'days') {
    // Rutas: valores enteros -> J+n. Medias de varias rutas: un decimal si no son enteras.
    const txt = Math.abs(value - Math.round(value)) < 0.05 ? String(Math.round(value)) : value.toFixed(1)
    return signed ? `${sign}${txt}` : `D+${txt}`
  }
  return displayUnit === 'hours'
    ? `${sign}${value.toFixed(1)} h`
    : `${sign}${(value / 24).toFixed(2)} d`
}

interface JKItem {
  unit: TimeUnit
  jkStandard: number
  jkActual: number
  totalSamples: number
}

// Acumulador ponderado por muestras: guarda en horas y recuerda las unidades vistas
export function addJK(
  acc: { totalWeightedJKStandard: number; totalWeightedJKActual: number; units?: Set<TimeUnit> },
  item: JKItem,
): void {
  acc.totalWeightedJKStandard += convertUnit(item.jkStandard, item.unit, 'hours') * item.totalSamples
  acc.totalWeightedJKActual += convertUnit(item.jkActual, item.unit, 'hours') * item.totalSamples
  if (!acc.units) acc.units = new Set()
  acc.units.add(item.unit)
}

// Medias ponderadas en la unidad comun del grupo (horas si mezcla)
export function finishJK(acc: {
  totalSamples: number
  totalWeightedJKStandard: number
  totalWeightedJKActual: number
  units?: Set<TimeUnit>
}): { unit: TimeUnit; jkStandard: number; jkActual: number } {
  const unit = commonUnit(acc.units || [])
  const n = acc.totalSamples
  return {
    unit,
    jkStandard: n > 0 ? convertUnit(acc.totalWeightedJKStandard / n, 'hours', unit) : 0,
    jkActual: n > 0 ? convertUnit(acc.totalWeightedJKActual / n, 'hours', unit) : 0,
  }
}

// Media ponderada de J+K de una lista de elementos (p. ej. rutas)
export function aggregateJK(items: JKItem[]): { unit: TimeUnit; jkStandard: number; jkActual: number } {
  const acc = {
    totalSamples: 0,
    totalWeightedJKStandard: 0,
    totalWeightedJKActual: 0,
    units: new Set<TimeUnit>(),
  }
  items.forEach(i => {
    acc.totalSamples += i.totalSamples
    addJK(acc, i)
  })
  return finishJK(acc)
}

// ---- Indice de estandares por nombre de ruta ----

// Clave de ruta por nombres (carrier|producto|origen|destino), sin espacios sobrantes:
// filas antiguas de one_db pueden traer nombres de ciudad con espacios al final.
export function routeKey(
  carrier: string | null | undefined,
  product: string | null | undefined,
  origin: string | null | undefined,
  destination: string | null | undefined,
): string {
  return [carrier, product, origin, destination].map(v => String(v ?? '').trim()).join('|')
}

export interface StandardNames {
  carrier: string | null | undefined
  productCode: string | null | undefined
  productDescription: string | null | undefined
  origin: string | null | undefined
  destination: string | null | undefined
}

// Indice de estandares por clave de ruta. one_db.product_name guarda products.description,
// pero hay datos que usan "code - description" (o solo el codigo): se registran todas las claves
// (el mismo objeto valor en las dos, para poder deduplicar con new Set(map.values())).
export function buildStandardsIndex<S, V>(
  standards: S[],
  namesOf: (s: S) => StandardNames,
  valueOf: (s: S) => V,
): Map<string, V> {
  const index = new Map<string, V>()
  standards.forEach(s => {
    const n = namesOf(s)
    const carrier = String(n.carrier ?? '').trim()
    const origin = String(n.origin ?? '').trim()
    const destination = String(n.destination ?? '').trim()
    const description = String(n.productDescription ?? '').trim()
    const code = String(n.productCode ?? '').trim()
    if (!carrier || !origin || !destination || (!description && !code)) return
    const value = valueOf(s)
    if (description) index.set(routeKey(carrier, description, origin, destination), value)
    if (code && description) index.set(routeKey(carrier, `${code} - ${description}`, origin, destination), value)
    if (code && !index.has(routeKey(carrier, code, origin, destination))) {
      index.set(routeKey(carrier, code, origin, destination), value)
    }
  })
  return index
}

// Valores unicos de un indice (cada estandar aparece bajo varias claves)
export function uniqueStandards<V>(index: Map<string, V>): V[] {
  return Array.from(new Set(index.values()))
}

/**
 * Graficas de distribucion: pasa rutas medidas en horas a dias cuando el usuario elige "Dias" en el selector
 * (misma regla que las tablas: horas / 24). Cada cubeta de horas va a la cubeta de dias que la contiene por
 * arriba (techo): la barra "n d" = entregado en como mucho n dias. El estandar tambien se divide entre 24.
 * Las rutas medidas en dias no se pueden pasar a horas: se devuelven sin cambios.
 */
export function routesInDisplayUnit<T extends { distribution: Map<number, number> }>(
  routes: T[],
  unit: TimeUnit,
  displayUnit: TimeUnit,
  standardKey: keyof T,
): { routes: T[]; unit: TimeUnit; converted: boolean } {
  if (unit !== 'hours' || displayUnit !== 'days') return { routes, unit, converted: false }
  const out = routes.map(r => {
    const dist = new Map<number, number>()
    r.distribution.forEach((count, hours) => {
      const day = Math.max(0, Math.ceil(hours / 24))
      dist.set(day, (dist.get(day) || 0) + count)
    })
    return { ...r, distribution: dist, [standardKey]: Number(r[standardKey]) / 24 } as T
  })
  return { routes: out, unit: 'days', converted: true }
}
