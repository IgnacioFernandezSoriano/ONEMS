import { useTranslation } from '@/hooks/useTranslation'
import { splitActive, type FilterOption } from '@/lib/filterOptionGroups'

const ACTIVE_STYLE = { color: '#111827' }
const INACTIVE_STYLE = { color: '#9ca3af' }

/**
 * Opciones de un filtro en dos secciones: "Activos" (negro), una raya y "Inactivos" (gris).
 * Si no hay inactivos se pintan las opciones tal cual, sin cabeceras.
 * Va dentro de un <select>, después de la opción "Todos" que ya tenga el filtro.
 */
export function GroupedOptions({ options }: { options: FilterOption[] }) {
  const { t } = useTranslation()
  const { active, inactive } = splitActive(options)

  if (inactive.length === 0) {
    return (
      <>
        {active.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </>
    )
  }

  return (
    <>
      {active.length > 0 && (
        <optgroup label={t('common.filter_group_active')} style={ACTIVE_STYLE}>
          {active.map((o) => (
            <option key={o.value} value={o.value} style={ACTIVE_STYLE}>
              {o.label}
            </option>
          ))}
        </optgroup>
      )}
      {active.length > 0 && (
        <option disabled value="__separator__" style={INACTIVE_STYLE}>
          ──────────────
        </option>
      )}
      <optgroup label={t('common.filter_group_inactive')} style={INACTIVE_STYLE}>
        {inactive.map((o) => (
          <option key={o.value} value={o.value} style={INACTIVE_STYLE}>
            {o.label}
          </option>
        ))}
      </optgroup>
    </>
  )
}
