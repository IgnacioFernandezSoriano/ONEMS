import { describe, it, expect } from 'vitest'
import { normalizeSearch, matchCities, keepSelectable } from '../citySelection'

describe('citySelection', () => {
  it('normalizeSearch quita acentos, mayusculas y signos', () => {
    expect(normalizeSearch("Murang'a")).toBe('muranga')
    expect(normalizeSearch('Éèê')).toBe('eee')
  })

  it('matchCities busca por nombre o codigo', () => {
    const list = [{ name: 'Nairobi', code: 'NBO' }, { name: 'Mombasa', code: 'MBA' }]
    expect(matchCities(list, 'nbo')).toEqual([list[0]])
    expect(matchCities(list, 'BASA')).toEqual([list[1]])
    expect(matchCities(list, '')).toEqual(list)
    expect(matchCities(list, '  ')).toEqual(list)
  })

  it('keepSelectable descarta ids que ya no se pueden elegir (cambio de cuenta)', () => {
    const cities = [{ id: 'a' }, { id: 'b' }]
    expect([...keepSelectable(new Set(['a', 'x']), cities)]).toEqual(['a'])
    expect(keepSelectable(new Set(['x']), cities).size).toBe(0)
  })
})
