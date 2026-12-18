import { describe, it, expect } from 'vitest'
import { validateCapRule, filterToRpcParams } from '../balanceCaps'

describe('validateCapRule', () => {
  it('no_cities', () => {
    expect(validateCapRule({ city_ids: [], mode: 'only_between', max_per_node_day: 1 })).toBe('no_cities')
  })
  it('invalid_max', () => {
    expect(validateCapRule({ city_ids: ['a'], mode: 'only_between', max_per_node_day: 0 })).toBe('invalid_max')
    expect(validateCapRule({ city_ids: ['a'], mode: 'only_between', max_per_node_day: 1.5 })).toBe('invalid_max')
  })
  it('valida', () => {
    expect(validateCapRule({ city_ids: ['a'], mode: 'exclude', max_per_node_day: 3 })).toBeNull()
  })
})

describe('filterToRpcParams', () => {
  const nulls = { p_city_filter_ids: null, p_city_filter_mode: null, p_product_id: null }
  it('null / vacío', () => {
    expect(filterToRpcParams(null)).toEqual(nulls)
    expect(filterToRpcParams({ cityIds: [], mode: 'exclude', productId: null })).toEqual(nulls)
  })
  it('con ciudades y producto', () => {
    expect(filterToRpcParams({ cityIds: ['a'], mode: 'except_between', productId: 'p' })).toEqual({
      p_city_filter_ids: ['a'], p_city_filter_mode: 'except_between', p_product_id: 'p',
    })
  })
})
