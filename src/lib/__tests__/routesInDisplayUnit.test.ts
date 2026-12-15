import { describe, it, expect } from 'vitest'
import { routesInDisplayUnit } from '../transitMeasure'

describe('routesInDisplayUnit', () => {
  const route = { jkStandard: 96, distribution: new Map([[23, 1], [24, 2], [25, 1], [97, 3]]) }

  it('pasa horas a dias (techo) y divide el estandar entre 24', () => {
    const r = routesInDisplayUnit([route], 'hours', 'days', 'jkStandard')
    expect(r.unit).toBe('days')
    expect(r.converted).toBe(true)
    expect(r.routes[0].jkStandard).toBe(4)
    expect(Array.from(r.routes[0].distribution.entries())).toEqual([[1, 3], [2, 1], [5, 3]])
  })

  it('no toca rutas en horas si se muestran horas, ni rutas en dias', () => {
    expect(routesInDisplayUnit([route], 'hours', 'hours', 'jkStandard').converted).toBe(false)
    expect(routesInDisplayUnit([route], 'days', 'days', 'jkStandard').routes[0]).toBe(route)
  })
})
