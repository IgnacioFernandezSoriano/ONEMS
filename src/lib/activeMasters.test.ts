import { describe, it, expect } from 'vitest'
import { isUsable, usableOnly, withCurrent, ensureCurrent } from './activeMasters'

describe('activeMasters', () => {
  it('status/is_active del propio registro', () => {
    expect(isUsable({ id: 'a', status: 'active' })).toBe(true)
    expect(isUsable({ id: 'a', status: 'inactive' })).toBe(false)
    expect(isUsable({ id: 'a', is_active: true })).toBe(true)
    expect(isUsable({ id: 'a', is_active: false })).toBe(false)
    expect(isUsable({ id: 'a' })).toBe(true) // sin marca = activo
  })

  it('cascada: producto de transportista inactivo', () => {
    expect(isUsable({ id: 'p', status: 'active', parent_carrier: { status: 'inactive' } })).toBe(false)
    expect(isUsable({ id: 'p', status: 'active', parent_carrier: { status: 'active' } })).toBe(true)
  })

  it('cascada: nodo de ciudad o región inactiva', () => {
    const node = (city: string, region: string) => ({
      id: 'n', status: 'active', parent_city: { status: city, parent_region: { status: region } },
    })
    expect(isUsable(node('active', 'active'))).toBe(true)
    expect(isUsable(node('inactive', 'active'))).toBe(false)
    expect(isUsable(node('active', 'inactive'))).toBe(false)
    // Panelists: city:cities(*, parent_region:regions(status))
    expect(isUsable({ id: 'n', status: 'active', city: { status: 'active', parent_region: { status: 'inactive' } } })).toBe(false)
  })

  it('cascada: lector de centro postal inactivo', () => {
    expect(isUsable({ id: 'r', is_active: true, parent_pc: { is_active: false } })).toBe(false)
  })

  it('campos de texto con nombre de padre no rompen (p. ej. postal_centers.city)', () => {
    expect(isUsable({ id: 'pc', is_active: true, city: 'Nairobi' })).toBe(true)
  })

  it('usableOnly filtra', () => {
    expect(usableOnly([{ id: 'a', status: 'active' }, { id: 'b', status: 'inactive' }]).map((r) => r.id)).toEqual(['a'])
    expect(usableOnly(null)).toEqual([])
  })

  it('withCurrent conserva el valor guardado inactivo y lo marca', () => {
    const rows = [
      { id: 'a', status: 'active' },
      { id: 'b', status: 'inactive' },
      { id: 'c', status: 'inactive' },
    ]
    const r = withCurrent(rows, 'b')
    expect(r.options.map((o) => o.id)).toEqual(['a', 'b'])
    expect([...r.inactiveIds]).toEqual(['b'])
    expect(withCurrent(rows, [null, undefined]).options.map((o) => o.id)).toEqual(['a'])
  })

  it('ensureCurrent añade el actual si falta', () => {
    const opts = [{ id: 'a' }]
    expect(ensureCurrent(opts, { id: 'a' })).toEqual({ options: opts, inactiveId: null })
    expect(ensureCurrent(opts, { id: 'z' })).toEqual({ options: [{ id: 'z' }, { id: 'a' }], inactiveId: 'z' })
    expect(ensureCurrent(opts, null).inactiveId).toBeNull()
  })
})
