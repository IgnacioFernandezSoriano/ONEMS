import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'

export type PlanStudyState = 'idle' | 'running' | 'done' | 'failed'

export interface PlanStudyFilter { name: string, value: string }

export interface PlanStudyRow {
  id: string
  created_at: string
  requested_by_email: string | null
  lang: string
  filters: PlanStudyFilter[] | null
  n_details: number
  status: string
  error: string | null
  finished_at: string | null
}

const POLL_MS = 5000
const MAX_NET_ERRORS = 2

// "plan_study: too_many" => "too_many"; agent_timeout se muestra tal cual; el resto => "generic"
export function mapPlanStudyError(raw: string | null | undefined): string {
  if (!raw) return 'generic'
  if (raw === 'agent_timeout') return raw
  const m = /plan_study:\s*([a-z_]+)/.exec(raw)
  return m ? m[1] : 'generic'
}

export type PollResult =
  | { kind: 'pending', netErrors: number }
  | { kind: 'done', netErrors: number }
  | { kind: 'failed', netErrors: number, error: string }

// Una vuelta del sondeo: tolera 2 errores seguidos de red; el 3o da el estudio por fallido
export async function pollPlanStudy(requestId: string, netErrors: number): Promise<PollResult> {
  const fail = (raw: string): PollResult => {
    const n = netErrors + 1
    return n > MAX_NET_ERRORS
      ? { kind: 'failed', netErrors: n, error: mapPlanStudyError(raw) }
      : { kind: 'pending', netErrors: n }
  }
  try {
    const { data, error } = await supabase.rpc('plan_study_status', { p_request_id: requestId })
    if (error) return fail(error.message)
    const st = data as { status: string, error: string | null } | null
    if (st?.status === 'done') return { kind: 'done', netErrors: 0 }
    if (st?.status === 'failed') return { kind: 'failed', netErrors: 0, error: mapPlanStudyError(st.error ?? 'generic') }
    return { kind: 'pending', netErrors: 0 }
  } catch (err: any) {
    return fail(err?.message ?? String(err))
  }
}

// Lanza la peticion; devuelve el id (el servidor puede reutilizar uno vivo) o un codigo de error
export async function requestPlanStudy(
  accountId: string | null, ids: string[], filters: PlanStudyFilter[], lang: string,
): Promise<{ id: string } | { error: string } | null> {
  if (!accountId) return null
  try {
    const { data, error } = await supabase.rpc('request_plan_study', {
      p_account: accountId, p_detail_ids: ids, p_filters: filters, p_lang: lang,
    })
    if (error || !data) return { error: mapPlanStudyError(error?.message) }
    return { id: data as string }
  } catch (err: any) {
    return { error: mapPlanStudyError(err?.message) }
  }
}

export async function downloadPlanStudyPdf(id: string, fileName: string): Promise<void> {
  const { data, error } = await supabase.rpc('plan_study_pdf', { p_request_id: id })
  if (error) throw new Error(mapPlanStudyError(error.message))
  if (!data) throw new Error('not_found')
  const bin = atob(data as string)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function usePlanStudy(accountId: string | null) {
  const [state, setState] = useState<PlanStudyState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [requestId, setRequestId] = useState<string | null>(null)
  const [studies, setStudies] = useState<PlanStudyRow[]>([])
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const refresh = useCallback(async () => {
    if (!accountId) { setStudies([]); return }
    try {
      const { data, error: e } = await supabase.rpc('list_plan_studies', { p_account: accountId })
      if (!alive.current) return
      if (!e) setStudies((data ?? []) as PlanStudyRow[])
    } catch { /* la lista es secundaria */ }
  }, [accountId])

  useEffect(() => { void refresh() }, [refresh])

  // Cambio de cuenta: se parte de cero
  useEffect(() => {
    setState('idle'); setError(null); setRequestId(null)
  }, [accountId])

  const download = useCallback(async (id: string, fileName: string) => {
    try {
      await downloadPlanStudyPdf(id, fileName)
    } catch (err: any) {
      if (alive.current) { setError(err?.message || 'generic'); setState('failed') }
    }
  }, [])

  useEffect(() => {
    if (state !== 'running' || !requestId) return
    let stopped = false
    let inFlight = false
    let netErrors = 0
    const tick = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const r = await pollPlanStudy(requestId, netErrors)
        if (stopped || !alive.current) return
        netErrors = r.netErrors
        if (r.kind === 'done') {
          stopped = true
          setError(null); setState('done')
          await download(requestId, `plan-study-${new Date().toISOString().slice(0, 10)}.pdf`)
          await refresh()
        } else if (r.kind === 'failed') {
          stopped = true
          setError(r.error); setState('failed')
          void refresh()
        }
      } finally { inFlight = false }
    }
    void tick()
    const id = setInterval(tick, POLL_MS)
    return () => { stopped = true; clearInterval(id) }
  }, [state, requestId, download, refresh])

  const start = useCallback(async (ids: string[], filters: PlanStudyFilter[], lang: string) => {
    if (!accountId) return
    setError(null); setRequestId(null); setState('running')
    const r = await requestPlanStudy(accountId, ids, filters, lang)
    if (!alive.current || !r) return
    if ('error' in r) { setError(r.error); setState('failed'); return }
    setRequestId(r.id)
  }, [accountId])

  return { state, error, start, download, studies, refresh }
}
