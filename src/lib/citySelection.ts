/** Search key: lowercase, no accents, letters and digits only ("Murang'a" -> "muranga"). */
export function normalizeSearch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

/** Cities whose name or code contains the query (empty query = all). */
export function matchCities<T extends { name: string; code: string }>(cities: T[], query: string): T[] {
  const q = normalizeSearch(query)
  if (!q) return cities
  return cities.filter(c => normalizeSearch(c.name).includes(q) || normalizeSearch(c.code).includes(q))
}

/** The selected ids that are still among the selectable cities (e.g. after switching account). */
export function keepSelectable(selected: Set<string>, cities: Array<{ id: string }>): Set<string> {
  return new Set(cities.filter(c => selected.has(c.id)).map(c => c.id))
}
