import { useState } from 'react'
import { Button } from '@/components/common/Button'
import type { Account, AccountFormData, OpsReportFrequency, SupportedLanguage } from '@/lib/types'
import { SUPPORTED_LANGUAGES } from '@/lib/types'
import { useTranslation } from '@/hooks/useTranslation';
import { RolesAccessTab } from './RolesAccessTab'

interface AccountFormProps {
  account?: Account
  onSubmit: (data: AccountFormData) => Promise<void>
  onCancel: () => void
}

// Días de la semana del informe semanal (ISO 1 = lunes … 7 = domingo) y su clave de traducción.
const WEEKDAYS: { iso: number; key: string }[] = [
  { iso: 1, key: 'common.monday' },
  { iso: 2, key: 'common.tuesday' },
  { iso: 3, key: 'common.wednesday' },
  { iso: 4, key: 'common.thursday' },
  { iso: 5, key: 'common.friday' },
  { iso: 6, key: 'common.saturday' },
  { iso: 7, key: 'common.sunday' },
]

type Tab = 'general' | 'roles'

// Correos extra del informe: mismo formato que exige la base (accounts_ops_report_extra_cc_check).
const EMAIL_RE = /^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/
const MAX_EXTRA_CC = 20

/** Separa por comas, punto y coma o saltos de línea; pasa a minúsculas y quita vacíos y duplicados. */
function parseEmailList(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))]
}

/** Formulario de cuenta del superadmin: pestaña General y pestaña Roles y accesos (contactos, matriz, roles). */
export function AccountForm({ account, onSubmit, onCancel }: AccountFormProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('general')

  const tabClass = (k: Tab) =>
    `px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
      tab === k ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-500 hover:text-gray-700'
    }`

  return (
    <div className="space-y-4">
      <div role="tablist" className="flex border-b border-gray-200">
        <button type="button" role="tab" aria-selected={tab === 'general'} className={tabClass('general')} onClick={() => setTab('general')}>
          {t('roles_access.tab_general')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'roles'} className={tabClass('roles')} onClick={() => setTab('roles')}>
          {t('roles_access.tab_roles')}
        </button>
      </div>
      {/* General se mantiene montado (oculto) para no perder lo escrito al cambiar de pestaña. */}
      <div hidden={tab !== 'general'} className="max-w-xl">
        <GeneralForm account={account} onSubmit={onSubmit} onCancel={onCancel} />
      </div>
      {tab === 'roles' && (
        account ? (
          <RolesAccessTab accountId={account.id} canEdit />
        ) : (
          <div className="bg-amber-50 text-amber-800 p-3 rounded text-sm">{t('roles_access.save_account_first')}</div>
        )
      )}
    </div>
  )
}

function GeneralForm({ account, onSubmit, onCancel }: AccountFormProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(account?.name || '')
  const [slug, setSlug] = useState(account?.slug || '')
  const [status, setStatus] = useState<'active' | 'inactive'>(account?.status || 'active')
  const [defaultLanguage, setDefaultLanguage] = useState<SupportedLanguage>(account?.default_language || 'en')
  const [reportFrequency, setReportFrequency] = useState<OpsReportFrequency>(account?.ops_report_frequency || 'never')
  const [reportWeekdays, setReportWeekdays] = useState<number[]>(account?.ops_report_weekdays || [])
  const [reportMonthDay, setReportMonthDay] = useState<number>(account?.ops_report_month_day || 1)
  const [reportExtraCc, setReportExtraCc] = useState<string>((account?.ops_report_extra_cc || []).join(', '))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (reportFrequency === 'weekly' && reportWeekdays.length === 0) {
      setError(t('hc.account_form.report_weekdays_required'))
      return
    }
    const extraCc = parseEmailList(reportExtraCc)
    const badEmails = extraCc.filter((x) => !EMAIL_RE.test(x))
    if (badEmails.length > 0) {
      setError(t('hc.account_form.report_extra_cc_invalid', { emails: badEmails.join(', ') }))
      return
    }
    if (extraCc.length > MAX_EXTRA_CC) {
      setError(t('hc.account_form.report_extra_cc_too_many', { max: MAX_EXTRA_CC }))
      return
    }
    setLoading(true)

    try {
      await onSubmit({
        name,
        slug,
        status,
        default_language: defaultLanguage,
        ops_report_frequency: reportFrequency,
        ops_report_weekdays: reportFrequency === 'weekly' ? [...reportWeekdays].sort((a, b) => a - b) : [],
        ops_report_month_day: reportFrequency === 'monthly' ? reportMonthDay : null,
        ops_report_extra_cc: extraCc,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : t('hc.account_form.submit_error'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div className="bg-red-50 text-red-500 p-3 rounded text-sm">
          {error}
        </div>
      )}

      <div>
        <label htmlFor="name" className="block text-sm font-medium mb-1">
          {t('hc.account_form.account_name')}
        </label>
        <input
          id="name"
          type="text"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full px-3 py-2 border border-gray-300 rounded-md"
        />
      </div>

      <div>
        <label htmlFor="slug" className="block text-sm font-medium mb-1">
          {t('hc.account_form.slug')}
        </label>
        <input
          id="slug"
          type="text"
          required
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          disabled={!!account}
          className="w-full px-3 py-2 border border-gray-300 rounded-md disabled:bg-gray-100"
        />
        <p className="text-xs text-gray-500 mt-1">
          {t('hc.account_form.slug_help')}
        </p>
      </div>

      <div>
        <label htmlFor="default_language" className="block text-sm font-medium mb-1">
          {t('hc.account_form.default_language')}
        </label>
        <select
          id="default_language"
          value={defaultLanguage}
          onChange={(e) => setDefaultLanguage(e.target.value as SupportedLanguage)}
          className="w-full px-3 py-2 border border-gray-300 rounded-md"
        >
          {SUPPORTED_LANGUAGES.map(lang => (
            <option key={lang.code} value={lang.code}>
              {lang.name}
            </option>
          ))}
        </select>
        <p className="text-xs text-gray-500 mt-1">
          {t('hc.account_form.default_language_help')}
        </p>
      </div>

      <fieldset className="space-y-3 border border-gray-200 rounded-md p-3">
        <legend className="text-sm font-medium px-1">{t('hc.account_form.report_title')}</legend>
        <p className="text-xs text-gray-500">{t('hc.account_form.report_help')}</p>
        <div>
          <label htmlFor="ops_report_frequency" className="block text-sm font-medium mb-1">
            {t('hc.account_form.report_frequency')}
          </label>
          <select
            id="ops_report_frequency"
            value={reportFrequency}
            onChange={(e) => setReportFrequency(e.target.value as OpsReportFrequency)}
            className="w-full px-3 py-2 border border-gray-300 rounded-md"
          >
            <option value="never">{t('hc.account_form.report_never')}</option>
            <option value="weekly">{t('hc.account_form.report_weekly')}</option>
            <option value="monthly">{t('hc.account_form.report_monthly')}</option>
          </select>
        </div>
        {reportFrequency === 'weekly' && (
          <div>
            <span className="block text-sm font-medium mb-1">{t('hc.account_form.report_weekdays')}</span>
            <div className="flex flex-wrap gap-3">
              {WEEKDAYS.map(({ iso, key }) => (
                <label key={iso} className="inline-flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    checked={reportWeekdays.includes(iso)}
                    onChange={(e) =>
                      setReportWeekdays((prev) =>
                        e.target.checked ? [...prev, iso] : prev.filter((d) => d !== iso)
                      )
                    }
                  />
                  {t(key)}
                </label>
              ))}
            </div>
            <p className="text-xs text-gray-500 mt-1">{t('hc.account_form.report_weekly_help')}</p>
          </div>
        )}
        {reportFrequency === 'monthly' && (
          <div>
            <label htmlFor="ops_report_month_day" className="block text-sm font-medium mb-1">
              {t('hc.account_form.report_month_day')}
            </label>
            <select
              id="ops_report_month_day"
              value={reportMonthDay}
              onChange={(e) => setReportMonthDay(Number(e.target.value))}
              className="w-full px-3 py-2 border border-gray-300 rounded-md"
            >
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
            <p className="text-xs text-gray-500 mt-1">{t('hc.account_form.report_monthly_help')}</p>
          </div>
        )}
        <div>
          <label htmlFor="ops_report_extra_cc" className="block text-sm font-medium mb-1">
            {t('hc.account_form.report_extra_cc')}
          </label>
          <textarea
            id="ops_report_extra_cc"
            rows={2}
            value={reportExtraCc}
            onChange={(e) => setReportExtraCc(e.target.value)}
            placeholder="name@example.com, other@example.org"
            className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
          />
          <p className="text-xs text-gray-500 mt-1">{t('hc.account_form.report_extra_cc_help', { max: MAX_EXTRA_CC })}</p>
        </div>
      </fieldset>

      {account && (
        <div>
          <label htmlFor="status" className="block text-sm font-medium mb-1">
            {t('hc.account_form.status')}
          </label>
          <select
            id="status"
            value={status}
            onChange={(e) => setStatus(e.target.value as 'active' | 'inactive')}
            className="w-full px-3 py-2 border border-gray-300 rounded-md"
          >
            <option value="active">{t('common.active')}</option>
            <option value="inactive">{t('common.inactive')}</option>
          </select>
        </div>
      )}

      <div className="flex gap-2 justify-end">
        <Button type="button" variant="secondary" onClick={onCancel}>
          {t('hc.account_form.cancel')}
        </Button>
        <Button type="submit" disabled={loading}>
          {loading ? t('hc.account_form.saving') : account ? t('hc.account_form.update') : t('hc.account_form.create')}
        </Button>
      </div>
    </form>
  )
}
