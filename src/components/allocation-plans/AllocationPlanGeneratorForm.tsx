import { useState, useMemo, useEffect } from 'react'
import { format } from 'date-fns'
import { useTranslation } from '@/hooks/useTranslation'
import { Button } from '@/components/common/Button'
import type { Carrier, Product, City, Node } from '@/lib/types'
import {
  generateAllocationPlan,
  autoFillMatrix,
  autoFillSeasonal,
  type CityDistributionMatrix,
  summarizeGeneration,
  type SeasonalDistribution,
  type CityFilterMode,
} from '@/lib/allocationPlanCalculator'
import { CitySelector } from './CitySelector'
import { keepSelectable } from '@/lib/citySelection'
import { effectivePolicy, type DatePolicy } from '@/lib/workingDays'
import type { Capture } from '@/lib/carrierCapture'
import { resolveCapture } from '@/lib/carrierLink/generatorCapture'
import type { PlanForm } from '@/lib/carrierLink/planView'
import { useClGeneratorFlow, type ClGeneratorSupport } from '@/hooks/carrierLink/useClGeneratorFlow'
import { ClGeneratorPanel } from '@/components/carrier-link/ClGeneratorPanel'

interface AllocationPlanGeneratorFormProps {
  carriers: Carrier[]
  products: Product[]
  cities: City[]
  /** Account regions, to select the cities of a region at once in the city filter. */
  regions: Array<{ id: string; name: string }>
  nodes: Node[]
  /** Nodes with an active panelist; the rest are left out of the plan. */
  panelistNodeIds: string[]
  /** Account non-working days (yyyy-MM-dd). */
  nonWorkingDays: string[]
  /** Account working weekdays (getDay() convention). */
  workingDows: Set<number>
  /** Account date policy / POBOX; null = not loaded (defaults: daily, no POBOX). */
  accountPolicy: { date_policy: DatePolicy; pobox_enabled: boolean } | null
  /** Per-city overrides (null fields inherit the account policy). */
  cityPolicies: Array<{ id: string; date_policy: DatePolicy | null; pobox_enabled: boolean | null }>
  /** nodeId -> blocked days (yyyy-MM-dd) of its panelist. */
  unavailabilityByNode: Map<string, Set<string>>
  onGenerate: (planData: any, details: any[]) => Promise<void>
  /**
   * Solo cuando la cuenta puede generar planes de Carrier Link (DEV, permiso y carriers de Carrier Link):
   * aparece el campo "Forma de captura". Sin él el formulario es exactamente el de panelistas.
   */
  carrierLink?: ClGeneratorSupport
  onCaptureChange?: (capture: Capture) => void
}

export function AllocationPlanGeneratorForm({
  carriers,
  products,
  cities,
  regions,
  nodes,
  panelistNodeIds,
  nonWorkingDays,
  workingDows,
  accountPolicy,
  cityPolicies,
  unavailabilityByNode,
  onGenerate,
  carrierLink,
  onCaptureChange,
}: AllocationPlanGeneratorFormProps) {
  const { t } = useTranslation()
  // Active nodes without any panelist: the plan skips them (they would get shipments nobody can send).
  const nodesWithoutPanelist = useMemo(() => {
    const withPanelist = new Set(panelistNodeIds)
    return nodes.filter((n) => n.status === 'active' && !withPanelist.has(n.id))
  }, [nodes, panelistNodeIds])
  const [formData, setFormData] = useState({
    plan_name: '',
    carrier_id: '',
    product_id: '',
    total_samples: '',
    start_date: '',
    end_date: '',
  })

  const [matrix, setMatrix] = useState<Partial<CityDistributionMatrix>>({})
  const [useSeasonalDist, setUseSeasonalDist] = useState(false)
  const [seasonal, setSeasonal] = useState<Partial<SeasonalDistribution>>({})
  const [loading, setLoading] = useState(false)
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear())
  // What the last generation applied: shown under the form.
  const [notice, setNotice] = useState<{
    policy: DatePolicy
    days: number[]
    pobox: number
    dropped: number
    poboxUncovered: number
    redistributed: string[]
    filter: { mode: CityFilterMode; count: number } | null
  } | null>(null)

  // City filter: which cities and what to do with them (no city selected = every route, as before).
  const [cityFilterIds, setCityFilterIds] = useState<Set<string>>(new Set())
  const [cityFilterMode, setCityFilterMode] = useState<CityFilterMode>('only_between')
  // Same eligibility as the generator: active city with at least one node that has a panelist.
  const selectableCities = useMemo(() => {
    const withPanelist = new Set(panelistNodeIds)
    const cityIds = new Set(nodes.filter((n) => n.status === 'active' && withPanelist.has(n.id)).map((n) => n.city_id))
    return cities.filter((c) => c.status === 'active' && cityIds.has(c.id))
  }, [cities, nodes, panelistNodeIds])
  // Drop ids that are no longer selectable (account switch, city without panelist), so the counter, the
  // chips and the "no city selected" hint always match the filter that will really be applied.
  const effectiveCityFilterIds = useMemo(
    () => keepSelectable(cityFilterIds, selectableCities),
    [cityFilterIds, selectableCities]
  )
  // Same fallback as the calculator when a city has no class.
  const classOf = (c: City): 'A' | 'B' | 'C' => c.classification ?? 'B'

  // ---- Forma de captura (solo con carrierLink). Panelistas = el flujo de siempre, sin cambios.
  const [chosenCapture, setChosenCapture] = useState<Capture>('panelists')
  const [feedId, setFeedId] = useState('')
  // Diagnostico (R33): todas las lecturas de los envios sorteados entran en el diagnostico de red.
  const [feedDiagnosis, setFeedDiagnosis] = useState(false)
  const selectedCarrier = carriers.find((c) => c.id === formData.carrier_id) ?? null
  const captureState = resolveCapture(selectedCarrier, chosenCapture)
  const capture: Capture = carrierLink ? captureState.capture : 'panelists'
  const clMode = capture === 'carrier_link'
  const clFlow = useClGeneratorFlow({
    support: carrierLink,
    carrierId: clMode ? formData.carrier_id || null : null,
    cities,
    workingDows,
    nonWorkingDays,
  })
  const clFeeds = carrierLink ? carrierLink.feeds.filter((f) => f.carrier_id === formData.carrier_id) : []
  const cityNames = useMemo(() => new Map(cities.map((c) => [c.id, c.name])), [cities])

  useEffect(() => {
    onCaptureChange?.(capture)
  }, [capture, onCaptureChange])

  // El conector depende del carrier.
  useEffect(() => {
    setFeedId('')
  }, [formData.carrier_id])

  // La vista previa de Carrier Link guarda nombre, fechas, producto, total, matriz, estacionalidad y conector:
  // si cambia cualquiera deja de valer (el cambio de carrier ya lo descarta el propio flujo).
  const { discard: discardClPreview } = clFlow
  useEffect(() => {
    if (clMode) discardClPreview()
  }, [clMode, formData, matrix, seasonal, useSeasonalDist, feedId, feedDiagnosis, discardClPreview])

  const availableProducts = products.filter(
    (p) => !formData.carrier_id || p.carrier_id === formData.carrier_id
  )

  const handleMatrixChange = (key: keyof CityDistributionMatrix, value: string) => {
    setMatrix({ ...matrix, [key]: value === '' ? undefined : parseInt(value, 10) })
  }

  const handleSeasonalChange = (month: keyof SeasonalDistribution, value: string) => {
    setSeasonal({ ...seasonal, [month]: value === '' ? undefined : parseInt(value, 10) })
  }

  const autoFillMatrixHandler = () => {
    const filled = autoFillMatrix(matrix)
    setMatrix(filled)
  }

  const clearMatrixHandler = () => {
    setMatrix({})
  }

  const autoFillSeasonalHandler = () => {
    const filled = autoFillSeasonal(seasonal)
    setSeasonal(filled)
  }

  const clearSeasonalHandler = () => {
    setSeasonal({})
  }

  // Quick period selection helpers
  const months = [
    { name: 'Jan', num: 1 }, { name: 'Feb', num: 2 }, { name: 'Mar', num: 3 },
    { name: 'Apr', num: 4 }, { name: 'May', num: 5 }, { name: 'Jun', num: 6 },
    { name: 'Jul', num: 7 }, { name: 'Aug', num: 8 }, { name: 'Sep', num: 9 },
    { name: 'Oct', num: 10 }, { name: 'Nov', num: 11 }, { name: 'Dec', num: 12 }
  ]

  const yearRange = useMemo(() => {
    const currentYear = new Date().getFullYear()
    const years = []
    for (let i = currentYear; i <= currentYear + 10; i++) {
      years.push(i)
    }
    return years
  }, [])

  const formatDateLocal = (date: Date) => {
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, '0')
    const d = String(date.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }

  const handleMonthSelect = (year: number, month: number) => {
    const firstDay = new Date(year, month - 1, 1)
    const lastDay = new Date(year, month, 0)
    setFormData({
      ...formData,
      start_date: formatDateLocal(firstDay),
      end_date: formatDateLocal(lastDay)
    })
  }

  const handleFirstSemesterSelect = () => {
    const firstDay = new Date(selectedYear, 0, 1) // Jan 1
    const lastDay = new Date(selectedYear, 5, 30) // Jun 30
    setFormData({
      ...formData,
      start_date: formatDateLocal(firstDay),
      end_date: formatDateLocal(lastDay)
    })
  }

  const handleSecondSemesterSelect = () => {
    const firstDay = new Date(selectedYear, 6, 1) // Jul 1
    const lastDay = new Date(selectedYear, 11, 31) // Dec 31
    setFormData({
      ...formData,
      start_date: formatDateLocal(firstDay),
      end_date: formatDateLocal(lastDay)
    })
  }

  const handleYearSelect = () => {
    const firstDay = new Date(selectedYear, 0, 1) // Jan 1
    const lastDay = new Date(selectedYear, 11, 31) // Dec 31
    setFormData({
      ...formData,
      start_date: formatDateLocal(firstDay),
      end_date: formatDateLocal(lastDay)
    })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)

    try {
      const filledMatrix = autoFillMatrix(matrix)
      const filledSeasonal = useSeasonalDist ? autoFillSeasonal(seasonal) : undefined

      const account = accountPolicy ?? { date_policy: 'daily' as DatePolicy, pobox_enabled: false }
      const accountEffective = effectivePolicy(account, null)
      const cityEffective = new Map(
        cityPolicies.map((c) => [c.id, effectivePolicy(account, c)] as const)
      )
      const warnings = { dropped_sample: 0, pobox_uncovered: 0 }
      let redistributed: string[] = []
      // Only cities still offered by the selector count (a stale id would otherwise act as a filter).
      const filterIds = [...effectiveCityFilterIds]
      const cityFilter = filterIds.length > 0 ? { mode: cityFilterMode, cityIds: filterIds } : null

      const entries = generateAllocationPlan({
        totalSamples: parseInt(formData.total_samples),
        // 'T00:00:00' parses as LOCAL midnight; a bare 'yyyy-MM-dd' would be read as UTC.
        startDate: new Date(`${formData.start_date}T00:00:00`),
        endDate: new Date(`${formData.end_date}T00:00:00`),
        cities,
        nodes,
        eligibleNodeIds: panelistNodeIds,
        nonWorkingDays,
        cityDistributionMatrix: filledMatrix,
        useSeasonalDistribution: useSeasonalDist,
        seasonalDistribution: filledSeasonal,
        maxSamplesPerWeek: 5, // Default capacity
        workingDows,
        datePolicy: accountEffective.datePolicy,
        pobox: accountEffective.pobox,
        cityPolicies: cityEffective,
        unavailabilityByNode,
        onWarning: ({ code, count, detail }) => {
          if (code === 'dropped_sample' || code === 'pobox_uncovered') warnings[code] += count
          if (code === 'matrix_redistributed') redistributed = detail ?? []
        },
        cityFilter,
      })

      const planData = {
        plan_name: formData.plan_name,
        carrier_id: formData.carrier_id,
        product_id: formData.product_id,
        total_samples: parseInt(formData.total_samples),
        start_date: formData.start_date,
        end_date: formData.end_date,
      }

      const details = entries.map((entry) => ({
        origin_node_id: entry.originNodeId,
        destination_node_id: entry.destinationNodeId,
        // Format in local time: toISOString() converts to UTC, which moves a
        // local-midnight Monday back to Sunday for users east of UTC
        fecha_programada: format(entry.fechaProgramada, 'yyyy-MM-dd'),
        week_number: entry.weekNumber,
        month: entry.month,
        year: entry.year,
        status: 'pending',
        // 'plan' | 'pobox'. REQUIERE la migracion 20261027120000_load_balancing_v2 aplicada ANTES de desplegar
        // este frontend: sin la columna generation_source el insert de los detalles falla.
        generation_source: entry.generationSource,
      }))

      await onGenerate(planData, details)

      setNotice({
        policy: accountEffective.datePolicy,
        days: Array.from(workingDows).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)),
        pobox: summarizeGeneration(entries).pobox,
        dropped: warnings.dropped_sample,
        poboxUncovered: warnings.pobox_uncovered,
        redistributed,
        filter: cityFilter ? { mode: cityFilter.mode, count: cityFilter.cityIds.length } : null,
      })

      // Reset form
      setFormData({
        plan_name: '',
        carrier_id: '',
        product_id: '',
        total_samples: '',
        start_date: '',
        end_date: '',
      })
      setMatrix({})
      setSeasonal({})
      setUseSeasonalDist(false)
      setCityFilterIds(new Set())
      setCityFilterMode('only_between')

      alert(t('hc.allocation_plan_generator_form.plan_generated', { count: details.length }))
    } catch (error: any) {
      if (error?.message === 'NO_VALID_ROUTES') {
        alert(t('allocation_generator.city_filter.no_valid_routes'))
      } else {
        alert(t('hc.allocation_plan_generator_form.error_message', { message: error.message }))
      }
    } finally {
      setLoading(false)
    }
  }

  const clPlanForm = (): PlanForm => ({
    plan_name: formData.plan_name,
    carrier_id: formData.carrier_id,
    product_id: formData.product_id,
    feed_id: feedId,
    start_date: formData.start_date,
    end_date: formData.end_date,
    total_samples: parseInt(formData.total_samples, 10) || 0,
    feed_diagnosis: feedDiagnosis,
  })

  const handleClSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await clFlow.generate(
      clPlanForm(),
      autoFillMatrix(matrix),
      useSeasonalDist,
      useSeasonalDist ? autoFillSeasonal(seasonal) : undefined,
    )
  }

  const handleClSave = async () => {
    if (!(await clFlow.save())) return
    setFormData({ plan_name: '', carrier_id: '', product_id: '', total_samples: '', start_date: '', end_date: '' })
    setMatrix({})
    setSeasonal({})
    setUseSeasonalDist(false)
    setFeedDiagnosis(false)
    setChosenCapture('panelists')
  }

  return (
    <>
    <form onSubmit={clMode ? handleClSubmit : handleSubmit} className="space-y-6">
      {/* Basic Info */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="flex items-center gap-1 text-sm font-medium mb-1">
            {t('allocation_generator.plan_name')} *
            <span className="group relative">
              <svg className="w-3 h-3 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <div className="invisible group-hover:visible absolute z-10 w-64 p-2 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
                {t('hc.allocation_plan_generator_form.tt_plan_name')}
              </div>
            </span>
          </label>
          <input
            type="text"
            required
            value={formData.plan_name}
            onChange={(e) => setFormData({ ...formData, plan_name: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
          />
        </div>

        <div>
          <label className="flex items-center gap-1 text-sm font-medium mb-1">
            {t('allocation_generator.total_samples')} *
            <span className="group relative">
              <svg className="w-3 h-3 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <div className="invisible group-hover:visible absolute z-10 w-64 p-2 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
                {t('hc.allocation_plan_generator_form.tt_total_samples')}
              </div>
            </span>
          </label>
          <input
            type="number"
            required
            min="1"
            value={formData.total_samples}
            onChange={(e) => setFormData({ ...formData, total_samples: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="flex items-center gap-1 text-sm font-medium mb-1">
            {t('hc.allocation_plan_generator_form.carrier')} *
            <span className="group relative">
              <svg className="w-3 h-3 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <div className="invisible group-hover:visible absolute z-10 w-64 p-2 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
                {t('hc.allocation_plan_generator_form.tt_carrier')}
              </div>
            </span>
          </label>
          <select
            required
            value={formData.carrier_id}
            onChange={(e) => setFormData({ ...formData, carrier_id: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
          >
            <option value="">{t('allocation_plans.select_carrier')}</option>
            {carriers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="flex items-center gap-1 text-sm font-medium mb-1">
            {t('hc.allocation_plan_generator_form.product')} *
            <span className="group relative">
              <svg className="w-3 h-3 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <div className="invisible group-hover:visible absolute z-10 w-64 p-2 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
                {t('hc.allocation_plan_generator_form.tt_product')}
              </div>
            </span>
          </label>
          <select
            required
            value={formData.product_id}
            onChange={(e) => setFormData({ ...formData, product_id: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
          >
            <option value="">{t('allocation_plans.select_product')}</option>
            {availableProducts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.description}
              </option>
            ))}
          </select>
        </div>
      </div>

      {carrierLink && (
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">{t('cl.capture_method.label')} *</label>
            <select
              value={capture}
              disabled={captureState.fixed}
              onChange={(e) => setChosenCapture(e.target.value as Capture)}
              className="w-full px-3 py-2 border rounded-md disabled:bg-gray-100"
            >
              {captureState.options.map((o) => (
                <option key={o} value={o}>
                  {t(`cl.capture_method.${o}`)}
                </option>
              ))}
            </select>
            {!formData.carrier_id && <p className="text-xs text-gray-500 mt-1">{t('cl.generator.capture_hint')}</p>}
          </div>
          {clMode && (
            <div>
              <label className="block text-sm font-medium mb-1">{t('cl.plans.connector')} *</label>
              <select required value={feedId} onChange={(e) => setFeedId(e.target.value)} className="w-full px-3 py-2 border rounded-md">
                <option value="">{clFeeds.length === 0 ? t('cl.plans.no_connector') : t('cl.plans.select')}</option>
                {clFeeds.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">{t('cl.plans.connector_hint')}</p>
              <label className="mt-3 flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={feedDiagnosis}
                  onChange={(e) => setFeedDiagnosis(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium">{t('cl.generator.diagnosis')}</span>
                  <span className="block text-xs text-gray-500">{t('cl.generator.diagnosis_hint')}</span>
                </span>
              </label>
            </div>
          )}
        </div>
      )}
      {clMode && (
        <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">{t('cl.generator.cl_hint')}</div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="flex items-center gap-1 text-sm font-medium mb-1">
            {t('allocation_generator.start_date')} *
            <span className="group relative">
              <svg className="w-3 h-3 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <div className="invisible group-hover:visible absolute z-10 w-64 p-2 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
                {t('hc.allocation_plan_generator_form.tt_start_date')}
              </div>
            </span>
          </label>
          <input
            type="date"
            required
            value={formData.start_date}
            onChange={(e) => setFormData({ ...formData, start_date: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
          />
        </div>

        <div>
          <label className="flex items-center gap-1 text-sm font-medium mb-1">
            {t('allocation_generator.end_date')} *
            <span className="group relative">
              <svg className="w-3 h-3 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <div className="invisible group-hover:visible absolute z-10 w-64 p-2 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
                {t('hc.allocation_plan_generator_form.tt_end_date')}
              </div>
            </span>
          </label>
          <input
            type="date"
            required
            value={formData.end_date}
            onChange={(e) => setFormData({ ...formData, end_date: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
          />
        </div>
      </div>

      {/* Quick Period Selection */}
      <div className="border rounded-lg p-4 bg-gray-50">
        <label className="flex items-center gap-2 text-sm font-medium mb-3">
          {t('hc.allocation_plan_generator_form.quick_period')}
          <span className="group relative">
            <svg className="w-3 h-3 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
            </svg>
            <div className="invisible group-hover:visible absolute z-10 w-64 p-2 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
              {t('hc.allocation_plan_generator_form.tt_quick_period')}
            </div>
          </span>
        </label>
        <div className="flex items-center gap-2">
          <select
            value={selectedYear}
            onChange={(e) => setSelectedYear(parseInt(e.target.value))}
            className="border border-gray-300 rounded-md shadow-sm py-1 px-2 text-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
          >
            {yearRange.map(year => (
              <option key={year} value={year}>{year}</option>
            ))}
          </select>
          <div className="flex flex-wrap gap-1">
            {months.map(month => (
              <button
                key={month.num}
                type="button"
                onClick={() => handleMonthSelect(selectedYear, month.num)}
                className="px-3 py-1 text-sm font-medium rounded-md border border-gray-300 hover:bg-blue-50 hover:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {t(`hc.allocation_plan_generator_form.month_${month.name.toLowerCase()}`)}
              </button>
            ))}
            <button
              type="button"
              onClick={handleFirstSemesterSelect}
              className="px-3 py-1 text-sm font-medium rounded-md border border-green-300 bg-green-50 hover:bg-green-100 hover:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-500"
            >
              {t('hc.allocation_plan_generator_form.first_semester')}
            </button>
            <button
              type="button"
              onClick={handleSecondSemesterSelect}
              className="px-3 py-1 text-sm font-medium rounded-md border border-teal-300 bg-teal-50 hover:bg-teal-100 hover:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500"
            >
              {t('hc.allocation_plan_generator_form.second_semester')}
            </button>
            <button
              type="button"
              onClick={handleYearSelect}
              className="px-3 py-1 text-sm font-medium rounded-md border border-purple-300 bg-purple-50 hover:bg-purple-100 hover:border-purple-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
            >
              {t('hc.allocation_plan_generator_form.year')}
            </button>
          </div>
        </div>
      </div>

      {!clMode && (
        <CitySelector
          cities={selectableCities}
          regions={regions}
          classOf={classOf}
          selected={effectiveCityFilterIds}
          onChange={setCityFilterIds}
          mode={cityFilterMode}
          onModeChange={setCityFilterMode}
        />
      )}

      {/* City Distribution Matrix */}
      <div className="border rounded-lg p-4">
        <div className="flex justify-between items-center mb-3">
          <div className="flex items-center gap-2">
            <h3 className="font-medium">{t('allocation_plans.city_distribution_matrix_a_b_c')}</h3>
            <span className="group relative">
              <svg className="w-4 h-4 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <div className="invisible group-hover:visible absolute z-10 w-80 p-3 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
                <p className="font-semibold mb-1">{t('hc.allocation_plan_generator_form.matrix_title')}</p>
                <p className="mb-2">{t('hc.allocation_plan_generator_form.matrix_desc')}</p>
                <p className="mb-1"><strong>{t('hc.allocation_plan_generator_form.example')}</strong></p>
                <p className="mb-1">{t('hc.allocation_plan_generator_form.matrix_ex_aa')}</p>
                <p className="mb-1">{t('hc.allocation_plan_generator_form.matrix_ex_ab')}</p>
                <p>{t('hc.allocation_plan_generator_form.matrix_fill_hint', { action: t('allocation_plans.auto_fill_to_100') })}</p>
              </div>
            </span>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={clearMatrixHandler}
              className="px-3 py-1.5 text-sm font-medium text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 focus:ring-offset-2 transition-colors"
            >
              {t('allocation_generator.clear')}
            </button>
            <button
              type="button"
              onClick={autoFillMatrixHandler}
              className="px-3 py-1.5 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 transition-colors"
            >
              {t('allocation_generator.auto_fill')}
            </button>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {(['AA', 'AB', 'AC', 'BA', 'BB', 'BC', 'CA', 'CB', 'CC'] as const).map((key) => (
            <div key={key}>
              <label className="block text-xs mb-1">
                {key[0]} → {key[1]} (%)
              </label>
              <input
                type="number"
                step="1"
                min="0"
                max="100"
                value={matrix[key] ?? ''}
                onChange={(e) => handleMatrixChange(key, e.target.value)}
                className="w-full px-2 py-1 border rounded text-sm"
              />
            </div>
          ))}
        </div>
      </div>

      {/* Seasonal Distribution */}
      <div className="border rounded-lg p-4">
        <div className="flex justify-between items-center mb-3">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={useSeasonalDist}
              onChange={(e) => setUseSeasonalDist(e.target.checked)}
            />
            <div className="flex items-center gap-2">
              <span className="font-medium">{t('allocation_plans.seasonal_distribution')}</span>
              <span className="group relative">
                <svg className="w-4 h-4 text-gray-400 cursor-help" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                </svg>
                <div className="invisible group-hover:visible absolute z-10 w-80 p-3 bg-gray-900 text-white text-xs rounded shadow-lg -top-1 left-5 normal-case font-normal">
                  <p className="font-semibold mb-1">{t('allocation_plans.seasonal_distribution')}</p>
                  <p className="mb-2">{t('hc.allocation_plan_generator_form.seasonal_desc')}</p>
                  <p className="mb-1"><strong>{t('hc.allocation_plan_generator_form.example')}</strong></p>
                  <p className="mb-1">{t('hc.allocation_plan_generator_form.seasonal_ex_dec')}</p>
                  <p className="mb-1">{t('hc.allocation_plan_generator_form.seasonal_ex_jan')}</p>
                  <p>{t('hc.allocation_plan_generator_form.seasonal_fill_hint', { action: t('allocation_plans.auto_fill_to_100') })}</p>
                </div>
              </span>
            </div>
          </label>
          {useSeasonalDist && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={clearSeasonalHandler}
                className="px-3 py-1.5 text-sm font-medium text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 focus:ring-offset-2 transition-colors"
              >
                {t('hc.allocation_plan_generator_form.clear')}
              </button>
              <button
                type="button"
                onClick={autoFillSeasonalHandler}
                className="px-3 py-1.5 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 transition-colors"
              >
                {t('hc.allocation_plan_generator_form.auto_fill_100')}
              </button>
            </div>
          )}
        </div>

        {useSeasonalDist && (
          <div className="grid grid-cols-4 gap-3">
            {(
              [
                'jan',
                'feb',
                'mar',
                'apr',
                'may',
                'jun',
                'jul',
                'aug',
                'sep',
                'oct',
                'nov',
                'dec',
              ] as const
            ).map((month) => (
              <div key={month}>
                <label className="block text-xs mb-1 capitalize">{t(`hc.allocation_plan_generator_form.month_${month}`)} (%)</label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  max="100"
                  value={seasonal[month] ?? ''}
                  onChange={(e) => handleSeasonalChange(month, e.target.value)}
                  className="w-full px-2 py-1 border rounded text-sm"
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {!clMode && nodesWithoutPanelist.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-medium">
            {t('allocation_generator.nodes_without_panelist_excluded', { count: nodesWithoutPanelist.length })}
          </p>
          <p className="mt-1">{nodesWithoutPanelist.map((n) => n.auto_id).join(', ')}</p>
        </div>
      )}

      {!clMode && notice && (
        <div className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 space-y-1">
          <p>
            {t('allocation_generator.policy_summary', {
              policy: t(`lb2.date_policy_${notice.policy}`),
              days: notice.days.map((d) => t(`lb2.day_short.${d}`)).join(', '),
            })}
          </p>
          {notice.filter && (
            <p>
              {t('allocation_generator.city_filter.filter_summary', {
                mode: t(`allocation_generator.city_filter.mode_${notice.filter.mode}`),
                count: notice.filter.count,
              })}
            </p>
          )}
          {notice.redistributed.length > 0 && (
            <p className="text-amber-800">
              {t('allocation_generator.city_filter.redistributed', {
                routes: notice.redistributed.map((k) => `${k[0]}→${k[1]}`).join(', '),
              })}
            </p>
          )}
          {notice.pobox > 0 && <p>{t('allocation_generator.pobox_added', { count: notice.pobox })}</p>}
          {notice.dropped > 0 && (
            <p className="text-amber-800">{t('allocation_generator.warning_dropped', { count: notice.dropped })}</p>
          )}
          {notice.poboxUncovered > 0 && (
            <p className="text-amber-800">
              {t('allocation_generator.warning_pobox_uncovered', { count: notice.poboxUncovered })}
            </p>
          )}
        </div>
      )}

      <div className="flex justify-end">
        {clMode ? (
          <Button type="submit" disabled={clFlow.busy || clFlow.saving || !clFlow.pointsReady}>
            {clFlow.busy ? t('common.loading') : t('cl.generator.generate_preview')}
          </Button>
        ) : (
          <Button type="submit" disabled={loading}>
            {loading ? t('common.loading') : t('allocation_generator.generate_plan')}
          </Button>
        )}
      </div>
    </form>
    {clMode && (
      <ClGeneratorPanel
        cityName={(id) => cityNames.get(id) ?? id}
        preview={clFlow.preview}
        message={clFlow.message}
        csvErrors={clFlow.csvErrors}
        busy={clFlow.busy}
        saving={clFlow.saving}
        canImport={clFlow.pointsReady && !clFlow.busy && !clFlow.saving}
        onImport={(file) => void clFlow.importCsv(file, clPlanForm())}
        onSave={() => void handleClSave()}
        onDiscard={clFlow.discard}
      />
    )}
    </>
  )
}
