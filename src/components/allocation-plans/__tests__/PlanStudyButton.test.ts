import { describe, it, expect } from 'vitest'
import { studyGate, studyDisabledReason, studyLang, studyErrorKey } from '../planStudyGate'

const mk = (n: number, acc = 'a') => Array.from({ length: n }, (_, i) => ({ id: `d${i}`, account_id: acc }))

describe('planStudyGate', () => {
  it('0 detalles => empty', () => {
    expect(studyDisabledReason([], 'idle')).toBe('empty')
  })
  it('mas de 20 000 => too_many; 20 000 exactos pasa', () => {
    expect(studyDisabledReason(mk(20001), 'idle')).toBe('too_many')
    expect(studyDisabledReason(mk(20000), 'idle')).toBeNull()
  })
  it('dos account_id => mixed', () => {
    expect(studyDisabledReason([...mk(2, 'a'), { id: 'x', account_id: 'b' }], 'idle')).toBe('mixed')
  })
  it('detalles de otra cuenta que la elegida => mixed', () => {
    expect(studyDisabledReason(mk(2, 'a'), 'idle', 'b')).toBe('mixed')
    expect(studyGate(mk(2, 'a'), 'idle', 'a')).toEqual({ reason: null, ids: ['d0', 'd1'] })
  })
  it('habilitado => ids', () => {
    expect(studyGate(mk(3), 'idle')).toEqual({ reason: null, ids: ['d0', 'd1', 'd2'] })
    expect(studyGate(mk(1), 'failed').reason).toBeNull()
  })
  it('las muestras aplazadas (deferred) no se envian: no son envios de allocation_plan_details', () => {
    const rows = [...mk(2), { id: 'x0', account_id: 'a', status: 'deferred' }]
    expect(studyGate(rows, 'idle', 'a')).toEqual({ reason: null, ids: ['d0', 'd1'] })
    expect(studyGate([{ id: 'x0', account_id: 'a', status: 'deferred' }], 'idle', 'a').reason).toBe('empty')
  })
  it('running => running y sin ids', () => {
    expect(studyGate(mk(3), 'running')).toEqual({ reason: 'running', ids: [] })
  })
  it('idioma y errores', () => {
    expect(studyLang('ar')).toBe('ar')
    expect(studyLang('de')).toBe('en')
    expect(studyErrorKey('too_many')).toBe('allocation_plans.study_error_too_many')
    expect(studyErrorKey('agent_timeout')).toBe('allocation_plans.study_error_timeout')
    expect(studyErrorKey('bad_pdf')).toBe('allocation_plans.study_error_generic')
    expect(studyErrorKey(null)).toBeNull()
  })
})
