import { describe, it, expect } from 'vitest'
import { buildMasterIndex, markByName, markById, nameKey, splitActive } from '../filterOptionGroups'

describe('filterOptionGroups', () => {
  it('nameKey ignora mayúsculas y espacios sobrantes', () => {
    expect(nameKey('  KENYA POST ')).toBe('kenya post')
    expect(nameKey('Standard  delivery')).toBe('standard delivery')
  })

  it('un nombre es inactivo solo si todos sus registros lo están', () => {
    const idx = buildMasterIndex(
      [
        { id: '1', name: 'A', status: 'inactive' },
        { id: '2', name: 'A', status: 'active' },
        { id: '3', name: 'B', status: 'inactive' },
      ],
      (r) => [r.name]
    )
    expect(idx.inactiveNames.has('a')).toBe(false)
    expect(idx.inactiveNames.has('b')).toBe(true)
    expect([...idx.inactiveIds].sort()).toEqual(['1', '3'])
  })

  it('cascada: padre inactivo vuelve inactivo al hijo', () => {
    const idx = buildMasterIndex(
      [{ id: '1', description: 'Express', code: 'EXP', status: 'active', parent_carrier: { status: 'inactive' } }],
      (r) => [r.description, r.code]
    )
    expect(idx.inactiveNames.has('express')).toBe(true)
    expect(idx.inactiveNames.has('exp')).toBe(true)
  })

  it('nombre desconocido se trata como activo', () => {
    const idx = buildMasterIndex([{ id: '1', name: 'X', status: 'inactive' }], (r) => [r.name])
    const opts = markByName(['X', 'Desconocido'], idx)
    expect(opts).toEqual([
      { value: 'X', label: 'X', inactive: true },
      { value: 'Desconocido', label: 'Desconocido', inactive: false },
    ])
    expect(splitActive(opts).inactive.map((o) => o.value)).toEqual(['X'])
  })

  it('markById usa los ids', () => {
    const idx = buildMasterIndex([{ id: 7, name: 'C', is_active: false }], (r) => [r.name])
    expect(markById([{ id: 7, name: 'C' }, { id: 8, name: 'D' }], idx, (r) => r.id, (r) => r.name)).toEqual([
      { value: '7', label: 'C', inactive: true },
      { value: '8', label: 'D', inactive: false },
    ])
  })
})
