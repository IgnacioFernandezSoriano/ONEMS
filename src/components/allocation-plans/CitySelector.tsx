import { useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import { useTranslation } from '@/hooks/useTranslation'
import type { City } from '@/lib/types'
import type { CityFilterMode } from '@/lib/allocationPlanCalculator'
import { matchCities } from '@/lib/citySelection'

type CityClass = 'A' | 'B' | 'C'

interface CitySelectorProps {
  cities: City[]
  regions: Array<{ id: string; name: string }>
  classOf: (c: City) => CityClass
  selected: Set<string>
  onChange: (next: Set<string>) => void
  mode: CityFilterMode
  onModeChange: (mode: CityFilterMode) => void
  /** Prefix of the translation keys used by this instance. */
  keyPrefix?: string
  /** `name` of the route-mode radio group; must be unique per page when several instances are rendered. */
  radioName?: string
}

const MODES: CityFilterMode[] = ['only_between', 'except_between', 'exclude']
const CLASSES: CityClass[] = ['A', 'B', 'C']

const btn =
  'px-2 py-1 text-xs font-medium rounded-md border border-gray-300 bg-white hover:bg-blue-50 hover:border-blue-500 disabled:opacity-40 disabled:hover:bg-white disabled:hover:border-gray-300'

/** Multi-city picker with search and bulk actions, plus the route mode applied to the selection. */
export function CitySelector({
  cities,
  regions,
  classOf,
  selected,
  onChange,
  mode,
  onModeChange,
  keyPrefix = 'allocation_generator.city_filter.',
  radioName = 'city-filter-mode',
}: CitySelectorProps) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')

  const visible = useMemo(() => matchCities(cities, query), [cities, query])
  const regionName = useMemo(() => new Map(regions.map(r => [r.id, r.name])), [regions])
  const usedRegions = useMemo(
    () => regions.filter(r => cities.some(c => c.region_id === r.id)),
    [regions, cities]
  )
  const selectedCities = useMemo(() => cities.filter(c => selected.has(c.id)), [cities, selected])

  const setMany = (ids: string[], on: boolean) => {
    const next = new Set(selected)
    ids.forEach(id => (on ? next.add(id) : next.delete(id)))
    onChange(next)
  }
  const toggle = (id: string) => setMany([id], !selected.has(id))
  // Toggle a group: if all of it is already selected, unselect it; otherwise select all of it.
  const toggleGroup = (ids: string[]) => setMany(ids, !ids.every(id => selected.has(id)))

  const visibleIds = visible.map(c => c.id)
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selected.has(id))

  return (
    <div className="border rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">{t(`${keyPrefix}title`)}</h3>
        <span className="text-xs text-gray-600">
          {t(`${keyPrefix}selected_count`, { selected: selected.size, total: cities.length })}
        </span>
      </div>

      {/* Search + bulk actions */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[12rem]">
          <Search className="w-4 h-4 text-gray-400 absolute left-2 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t(`${keyPrefix}search_placeholder`)}
            className="w-full pl-8 pr-2 py-1.5 border rounded-md text-sm"
          />
        </div>
        <button type="button" className={btn} onClick={() => onChange(new Set(cities.map(c => c.id)))}>
          {t(`${keyPrefix}select_all`)}
        </button>
        <button type="button" className={btn} onClick={() => onChange(new Set())} disabled={selected.size === 0}>
          {t(`${keyPrefix}select_none`)}
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => onChange(new Set(cities.filter(c => !selected.has(c.id)).map(c => c.id)))}
        >
          {t(`${keyPrefix}invert`)}
        </button>
        {query.trim() !== '' && (
          <button type="button" className={btn} onClick={() => setMany(visibleIds, !allVisibleSelected)} disabled={visibleIds.length === 0}>
            {t(allVisibleSelected ? `${keyPrefix}unselect_results` : `${keyPrefix}select_results`, { count: visibleIds.length })}
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {usedRegions.length > 0 && (
          <select
            value=""
            onChange={e => {
              const id = e.target.value
              if (id) toggleGroup(cities.filter(c => c.region_id === id).map(c => c.id))
            }}
            className="border rounded-md py-1 px-2 text-xs"
          >
            <option value="">{t(`${keyPrefix}by_region`)}</option>
            {usedRegions.map(r => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        <span className="text-xs text-gray-600">{t(`${keyPrefix}by_class`)}</span>
        {CLASSES.map(cls => {
          const ids = cities.filter(c => classOf(c) === cls).map(c => c.id)
          const all = ids.length > 0 && ids.every(id => selected.has(id))
          return (
            <button
              key={cls}
              type="button"
              disabled={ids.length === 0}
              onClick={() => toggleGroup(ids)}
              className={`${btn} ${all ? 'bg-blue-100 border-blue-500' : ''}`}
            >
              {cls} ({ids.length})
            </button>
          )
        })}
      </div>

      {/* Selected chips */}
      {selectedCities.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {selectedCities.map(c => (
            <span key={c.id} className="inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full bg-blue-100 text-blue-900">
              {c.name}
              <button type="button" onClick={() => toggle(c.id)} aria-label={t(`${keyPrefix}remove_city`, { city: c.name })}>
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* List */}
      <div className="max-h-64 overflow-y-auto border rounded-md divide-y">
        {visible.length === 0 ? (
          <p className="p-3 text-sm text-gray-500">{t(`${keyPrefix}no_results`)}</p>
        ) : (
          visible.map(c => (
            <label key={c.id} className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50 cursor-pointer">
              <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
              <span className="flex-1">
                {c.name} <span className="text-gray-400">({c.code})</span>
              </span>
              <span className="text-xs text-gray-500">
                {regionName.get(c.region_id) ? `${regionName.get(c.region_id)} · ` : ''}
                {classOf(c)}
              </span>
            </label>
          ))
        )}
      </div>

      {/* Mode */}
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium mb-1">{t(`${keyPrefix}mode_label`)}</legend>
        {MODES.map(m => (
          <label key={m} className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="radio" name={radioName} className="mt-1" checked={mode === m} onChange={() => onModeChange(m)} />
            <span>
              <span className="font-medium">{t(`${keyPrefix}mode_${m}`)}</span>
              <span className="block text-xs text-gray-500">{t(`${keyPrefix}mode_${m}_help`)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {selected.size === 0 && <p className="text-xs text-gray-500">{t(`${keyPrefix}none_selected_hint`)}</p>}
    </div>
  )
}
