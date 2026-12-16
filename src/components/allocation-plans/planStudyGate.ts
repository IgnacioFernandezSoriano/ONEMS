import type { PlanStudyState } from '@/lib/hooks/usePlanStudy'
import { isDeferredStatus } from '@/lib/planStatus'

export const MAX_STUDY_DETAILS = 20000
export const STUDY_LANGS = ['en', 'es', 'fr', 'pt', 'ar'] as const

export type StudyDisabledReason = 'empty' | 'too_many' | 'mixed' | 'running'

export interface StudyDetail { id: string, account_id: string, status?: string | null }

// Decide si se puede pedir el estudio; con detalles validos devuelve tambien los ids a enviar.
// Con accountId, todos los detalles deben ser de esa cuenta (al cambiar de cuenta la lista puede traer
// un momento los de la anterior): si no, 'mixed'.
export function studyGate(
  details: StudyDetail[], state: PlanStudyState, accountId?: string | null,
): { reason: StudyDisabledReason | null, ids: string[] } {
  if (state === 'running') return { reason: 'running', ids: [] }
  // Las muestras aplazadas (deferred) son filas sinteticas de la vista (tabla deferred_samples): no son envios
  // del plan y la BD rechazaria la peticion entera (other_account). Se excluyen del estudio.
  details = details.filter(d => !isDeferredStatus(d.status))
  if (details.length === 0) return { reason: 'empty', ids: [] }
  if (details.length > MAX_STUDY_DETAILS) return { reason: 'too_many', ids: [] }
  const first = accountId ?? details[0].account_id
  if (details.some(d => d.account_id !== first)) return { reason: 'mixed', ids: [] }
  return { reason: null, ids: details.map(d => d.id) }
}

export function studyDisabledReason(
  details: StudyDetail[], state: PlanStudyState, accountId?: string | null,
): StudyDisabledReason | null {
  return studyGate(details, state, accountId).reason
}

export function studyLang(locale: string): string {
  return (STUDY_LANGS as readonly string[]).includes(locale) ? locale : 'en'
}

// Codigo de error del hook => clave i18n
export function studyErrorKey(code: string | null): string | null {
  if (!code) return null
  if (code === 'too_many') return 'allocation_plans.study_error_too_many'
  if (code === 'agent_timeout') return 'allocation_plans.study_error_timeout'
  return 'allocation_plans.study_error_generic'
}
