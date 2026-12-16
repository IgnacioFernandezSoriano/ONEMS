import { useEffect, useRef, useState } from 'react'
import { FileText, ChevronDown, Download, Loader2 } from 'lucide-react'
import { useTranslation } from '@/hooks/useTranslation'
import { useLocale } from '@/contexts/LocaleContext'
import { usePlanStudy, studyFileName } from '@/lib/hooks/usePlanStudy'
import { studyGate, studyLang, studyErrorKey, type StudyDetail } from './planStudyGate'

interface Props {
  accountId: string | null
  details: StudyDetail[]
  filterLabels: { name: string, value: string }[]
}

export function PlanStudyButton({ accountId, details, filterLabels }: Props) {
  const { t } = useTranslation()
  const { locale } = useLocale()
  const { state, error, start, download, studies, refresh, accountName } = usePlanStudy(accountId)
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  const { reason, ids } = studyGate(details, state, accountId)
  const disabled = !accountId || reason !== null
  const tip = reason === 'mixed' ? t('allocation_plans.study_disabled_mixed')
    : reason === 'too_many' ? t('allocation_plans.study_error_too_many') : undefined
  const errKey = state === 'failed' ? studyErrorKey(error) : null

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const toggle = () => {
    if (!open) void refresh()
    setOpen(o => !o)
  }

  const statusLabel = (st: string) => {
    const k = st === 'queued' ? 'pending' : st
    return ['pending', 'running', 'done', 'failed'].includes(k) ? t(`allocation_plans.study_status_${k}`) : st
  }

  const fmtDate = (iso: string) => {
    try { return new Date(iso).toLocaleString(locale) } catch { return iso }
  }

  return (
    <div className="relative flex flex-col items-end gap-1" ref={box}>
      <div className="flex items-center">
        <button
          type="button"
          disabled={disabled}
          title={tip}
          onClick={() => void start(ids, filterLabels, studyLang(locale))}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-s-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {state === 'running' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
          {state === 'running' ? t('allocation_plans.study_running') : t('allocation_plans.study_button')}
        </button>
        <button
          type="button"
          aria-label={t('allocation_plans.study_list')}
          title={t('allocation_plans.study_list')}
          onClick={toggle}
          className="px-2 py-2 bg-blue-600 text-white rounded-e-lg border-s border-blue-500 hover:bg-blue-700"
        >
          <ChevronDown className="w-4 h-4" />
        </button>
      </div>
      {errKey && <p className="text-sm text-red-600 max-w-xs text-end">{t(errKey)}</p>}
      {open && (
        <div className="absolute end-0 top-full mt-2 z-30 w-[40rem] max-w-[90vw] bg-white border border-gray-200 rounded-lg shadow-lg p-3">
          <h3 className="text-sm font-semibold text-gray-900 mb-2">{t('allocation_plans.study_list')}</h3>
          {studies.length === 0 ? (
            <p className="text-sm text-gray-500">{t('allocation_plans.study_empty')}</p>
          ) : (
            <div className="max-h-80 overflow-auto">
              <table className="w-full text-xs text-start">
                <thead>
                  <tr className="text-gray-500">
                    <th className="py-1 pe-2 text-start">{t('allocation_plans.study_col_date')}</th>
                    <th className="py-1 pe-2 text-start">{t('allocation_plans.study_col_by')}</th>
                    <th className="py-1 pe-2 text-start">{t('allocation_plans.study_col_filters')}</th>
                    <th className="py-1 pe-2 text-start">{t('allocation_plans.study_col_lang')}</th>
                    <th className="py-1 pe-2 text-start">{t('allocation_plans.study_col_status')}</th>
                    <th className="py-1" />
                  </tr>
                </thead>
                <tbody>
                  {studies.map(s => (
                    <tr key={s.id} className="border-t border-gray-100 align-top">
                      <td className="py-1 pe-2 whitespace-nowrap">{fmtDate(s.created_at)}</td>
                      <td className="py-1 pe-2">{s.requested_by_email ?? ''}</td>
                      <td className="py-1 pe-2">
                        {(s.filters ?? []).map(f => `${f.name}: ${f.value}`).join('; ')}
                      </td>
                      <td className="py-1 pe-2 uppercase">{s.lang}</td>
                      <td className="py-1 pe-2">{statusLabel(s.status)}</td>
                      <td className="py-1">
                        {s.status === 'done' && (
                          <button
                            type="button"
                            onClick={() => void download(s.id, studyFileName(accountName, new Date(s.created_at)))}
                            className="flex items-center gap-1 text-blue-600 hover:text-blue-800"
                          >
                            <Download className="w-3 h-3" />
                            {t('allocation_plans.study_download')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
