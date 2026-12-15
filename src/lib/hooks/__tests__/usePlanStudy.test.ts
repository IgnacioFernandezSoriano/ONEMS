import { describe, it, expect, vi, beforeEach } from 'vitest'

const rpc = vi.fn()
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }))
import { mapPlanStudyError, pollPlanStudy, requestPlanStudy, pdfBase64ToBlob, finishPlanStudy, studyFileName } from '../usePlanStudy'

beforeEach(() => { rpc.mockReset() })

describe('requestPlanStudy', () => {
  it('llama a request_plan_study con los argumentos exactos', async () => {
    rpc.mockResolvedValue({ data: 'req-1', error: null })
    const filters = [{ name: 'Estado', value: 'activo' }]
    const r = await requestPlanStudy('acc', ['a', 'b'], filters, 'es')
    expect(rpc).toHaveBeenCalledWith('request_plan_study', {
      p_account: 'acc', p_detail_ids: ['a', 'b'], p_filters: filters, p_lang: 'es',
    })
    expect(r).toEqual({ id: 'req-1' })
  })
  it('plan_study: too_many => error too_many', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'plan_study: too_many' } })
    expect(await requestPlanStudy('acc', ['a'], [], 'es')).toEqual({ error: 'too_many' })
  })
  it('accountId null no llama a nada', async () => {
    expect(await requestPlanStudy(null, ['a'], [], 'es')).toBeNull()
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('pollPlanStudy', () => {
  it('status done => done', async () => {
    rpc.mockResolvedValue({ data: { status: 'done', error: null }, error: null })
    expect((await pollPlanStudy('r', 0)).kind).toBe('done')
  })
  it('status failed con agent_timeout se muestra tal cual', async () => {
    rpc.mockResolvedValue({ data: { status: 'failed', error: 'agent_timeout' }, error: null })
    expect(await pollPlanStudy('r', 0)).toMatchObject({ kind: 'failed', error: 'agent_timeout' })
  })
  it('tres fallos de red seguidos => failed', async () => {
    rpc.mockImplementation(async () => { throw new Error('network') })
    let n = 0
    let r = await pollPlanStudy('r', n); n = r.netErrors
    expect(r.kind).toBe('pending')
    r = await pollPlanStudy('r', n); n = r.netErrors
    expect(r.kind).toBe('pending')
    r = await pollPlanStudy('r', n)
    expect(r).toMatchObject({ kind: 'failed', error: 'generic' })
  })
})

describe('mapPlanStudyError', () => {
  it('mapea codigos y cae a generic', () => {
    expect(mapPlanStudyError('plan_study: other_account')).toBe('other_account')
    expect(mapPlanStudyError('boom')).toBe('generic')
  })
})

describe('pdfBase64ToBlob', () => {
  it('devuelve un Blob application/pdf con los mismos bytes', async () => {
    const src = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 255, 128, 10])
    const b64 = btoa(String.fromCharCode(...src))
    const blob = pdfBase64ToBlob(b64)
    expect(blob.type).toBe('application/pdf')
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(src)
  })
  it('base64 invalido => bad_pdf', () => {
    expect(() => pdfBase64ToBlob('%%%no-base64%%%')).toThrow('bad_pdf')
  })
})

describe('finishPlanStudy', () => {
  it('descarga y despues refresca, en ese orden', async () => {
    const calls: string[] = []
    await finishPlanStudy('r1', 'f.pdf',
      async (id, name) => { calls.push(`download:${id}:${name}`) },
      async () => { calls.push('refresh') })
    expect(calls).toEqual(['download:r1:f.pdf', 'refresh'])
  })
})

describe('studyFileName', () => {
  it('estudio-<cuenta>-<fecha local>.pdf, cuenta sin acentos ni simbolos', () => {
    expect(studyFileName('Kenya', new Date(2026, 11, 5, 23, 30))).toBe('estudio-kenya-2026-12-05.pdf')
    expect(studyFileName(' Côte d\'Ivoire ', new Date(2026, 0, 9))).toBe('estudio-cote-d-ivoire-2026-01-09.pdf')
  })
  it('sin nombre => cuenta', () => {
    expect(studyFileName(null, new Date(2026, 0, 9))).toBe('estudio-cuenta-2026-01-09.pdf')
    expect(studyFileName('---', new Date(2026, 0, 9))).toBe('estudio-cuenta-2026-01-09.pdf')
  })
})
