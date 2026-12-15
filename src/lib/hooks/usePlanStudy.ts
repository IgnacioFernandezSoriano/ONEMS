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
const PDF_ERRORS = new Set(['bad_pdf', 'not_found', 'agent_timeout'])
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

// Nombre del PDF: estudio-<cuenta>-<fecha local AAAA-MM-DD>.pdf (cuenta en minusculas, sin acentos ni simbolos)
export function studyFileName(accountName: string | null | undefined, date: Date): string {
  const slug = (accountName ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'cuenta'
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `estudio-${slug}-${day}.pdf`
}

export function pdfBase64ToBlob(b64: string): Blob {
  let bin: string
  try { bin = atob(b64) } catch { throw new Error('bad_pdf') }
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: 'application/pdf' })
}

// Los errores salen siempre como codigo (Error.message), nunca como texto del navegador
export async function downloadPlanStudyPdf(id: string, fileName: string): Promise<void> {
  const { data, error } = await supabase.rpc('plan_study_pdf', { p_request_id: id })
  if (error) throw new Error(mapPlanStudyError(error.message))
  if (!data) throw new Error('not_found')
  const blob = pdfBase64ToBlob(data as string)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revocar en el mismo tick puede cancelar la descarga en algunos navegadores
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Secuencia al terminar un estudio: descarga y luego refresca la lista
export async function finishPlanStudy(
  id: string, fileName: string,
  download: (id: string, fileName: string) => Promise<void>,
  refresh: () => Promise<void>,
): Promise<void> {
  await download(id, fileName)
  await refresh()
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

  // Nombre de la cuenta, solo para el nombre del fichero PDF
  const [accountName, setAccountName] = useState<string | null>(null)
  useEffect(() => {
    setAccountName(null)
    if (!accountId) return
    let cancelled = false
    supabase.from('accounts').select('name').eq('id', accountId).maybeSingle()
      .then(({ data }) => { if (!cancelled) setAccountName((data as { name?: string } | null)?.name ?? null) },
        () => { /* sin nombre: el fichero usa "cuenta" */ })
    return () => { cancelled = true }
  }, [accountId])
  // el sondeo lee el nombre por ref: que llegue el nombre no reinicia el sondeo
  const nameRef = useRef<string | null>(null)
  nameRef.current = accountName

  // Cambio de cuenta: se parte de cero
  useEffect(() => {
    setState('idle'); setError(null); setRequestId(null)
  }, [accountId])

  const download = useCallback(async (id: string, fileName: string) => {
    try {
      await downloadPlanStudyPdf(id, fileName)
    } catch (err: any) {
      if (alive.current) { setError(PDF_ERRORS.has(err?.message) ? err.message : 'generic'); setState('failed') }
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
          await finishPlanStudy(requestId, studyFileName(nameRef.current, new Date()), download, refresh)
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

  return { state, error, start, download, studies, refresh, accountName }
}
