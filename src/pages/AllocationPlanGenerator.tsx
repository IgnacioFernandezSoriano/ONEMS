import { Fragment, useEffect, useRef, useState } from 'react'
import { useAllocationPlans } from '@/hooks/useAllocationPlans'
import { useAppliedAllocationPlans } from '@/hooks/useAppliedAllocationPlans'
import { AllocationPlanGeneratorForm } from '@/components/allocation-plans/AllocationPlanGeneratorForm'
import type { Capture } from '@/lib/carrierCapture'
import { isCarrierLinkEnabled } from '@/lib/featureFlags'
import {
  carrierLinkCaptureAvailable,
  generatorCarriers,
  clGeneratedPlans,
  clAppliedPlans,
} from '@/lib/carrierLink/generatorCapture'
import { quotasToCsv } from '@/lib/carrierLink/quotaCsv'
import { setQuotasErrorKey, type PlanForm } from '@/lib/carrierLink/planView'
import { clErrorKey } from '@/lib/carrierLink/clErrors'
import type { ClQuota } from '@/lib/carrierLink/quotaCalculator'
import { useEffectiveAccountId } from '@/hooks/useEffectiveAccountId'
import { useClPlans, type ClPlan } from '@/hooks/carrierLink/useClPlans'
import { useClFeedOptions } from '@/hooks/carrierLink/useClFeedOptions'
import type { ClGeneratorSupport } from '@/hooks/carrierLink/useClGeneratorFlow'
import { ClPlanActionPanel, type ClPlanAction } from '@/components/carrier-link/ClPlanActionPanel'

import { CSVHandler } from '@/components/allocation-plans/CSVHandler'
import { PageHeader } from '@/components/common/PageHeader'
import { Button } from '@/components/common/Button'
import { downloadCSV, convertToCSV, type CSVExportData } from '@/lib/csvExport'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { ReadOnlyBadge } from '@/components/common/ReadOnlyBadge'
import { usePermissions } from '@/contexts/PermissionsContext'
import { useTranslation } from '@/hooks/useTranslation'
import { ClHelpLink } from '@/components/carrier-link/ClHelpLink'

// Sin Carrier Link (producción) el generador no depende de capture_method: ofrece todos los carriers, como siempre.
const carrierLinkOn = isCarrierLinkEnabled()

export function AllocationPlanGenerator() {
  const { t } = useTranslation()
  const { profile } = useAuth()
  const { canEdit } = usePermissions()
  const readOnly = !canEdit('allocation_generator')
  const [activeTabState, setActiveTab] = useState<'generator' | 'generated' | 'applied'>('generator')
  // En modo consulta la pestaña del generador no existe: se muestra la de planes generados.
  const activeTab = readOnly && activeTabState === 'generator' ? 'generated' : activeTabState
  const {
    generatedPlans,
    carriers,
    products,
    cities,
    nodes,
    panelistNodeIds,
    nonWorkingDays,
    workingDows,
    accountPolicy,
    cityPolicies,
    regions,
    unavailabilityByNode,
    loading,
    createPlan,
    createPlanDetails,
    deletePlan,
    applyPlan,
  } = useAllocationPlans()

  const { appliedPlans, loading: appliedLoading } = useAppliedAllocationPlans()

  // ---- Carrier Link: solo en DEV, con Edit en cl_plans y algún carrier de Carrier Link. Si no, la página es la de siempre.
  const accountId = useEffectiveAccountId()
  const clOn = carrierLinkCaptureAvailable({ flagOn: carrierLinkOn, canEditPlans: canEdit('cl_plans'), accountId, carriers })
  const cl = useClPlans(clOn ? accountId : null)
  const { feeds: clFeeds } = useClFeedOptions(clOn ? accountId : null)
  const [capture, setCapture] = useState<Capture>('panelists')
  const [clAction, setClAction] = useState<{ plan: ClPlan; action: ClPlanAction } | null>(null)
  const [clMessage, setClMessage] = useState<{ kind: 'error' | 'info'; key: string; vars?: Record<string, string | number> } | null>(null)
  const clPanelRef = useRef<HTMLDivElement | null>(null)
  const clMessageRef = useRef<HTMLParagraphElement | null>(null)
  // El panel de confirmación sale bajo la fila del plan: traerlo a la vista al abrirse.
  useEffect(() => {
    if (clAction) clPanelRef.current?.scrollIntoView({ block: 'nearest' })
  }, [clAction])
  // Y el resultado (éxito o error) también, al terminar la acción.
  useEffect(() => {
    if (clMessage) clMessageRef.current?.scrollIntoView({ block: 'nearest' })
  }, [clMessage])
  // Aplicar/Eliminar de un plan de Carrier Link: como los de panelistas (no en modo consulta) y con Edit en cl_plans.
  const clCanAct = clOn && !readOnly && canEdit('cl_plans')
  const clGenerated = clOn ? clGeneratedPlans(cl.plans) : []
  const clApplied = clOn ? clAppliedPlans(cl.plans) : []

  const saveClPlan = async (form: PlanForm, quotas: ClQuota[]): Promise<{ ok: true } | { ok: false; key: string }> => {
    const created = await cl.create(form)
    if (!created.success) return { ok: false, key: created.key ?? clErrorKey(created.error) }
    if (!created.id) return { ok: false, key: 'cl.error.generic' }
    const res = await cl.setQuotas(created.id, quotas)
    if (!res.success) {
      // Sin cuotas el borrador no sirve: se quita (como un plan de panelistas sin envíos).
      await cl.remove(created.id)
      return { ok: false, key: setQuotasErrorKey(res.error) }
    }
    return { ok: true }
  }

  const clSupport: ClGeneratorSupport | undefined =
    clOn && accountId ? { accountId, feeds: clFeeds, standardRoutes: cl.standardRoutes, save: saveClPlan } : undefined

  const cityCode = (id: string) => cities.find((c) => c.id === id)?.code || cl.cityName(id)

  const handleClDownload = async (plan: ClPlan) => {
    setClMessage(null)
    try {
      const quotas = await cl.quotas(plan.id)
      if (quotas.length === 0) {
        setClMessage({ kind: 'error', key: 'cl.generator.no_quotas' })
        return
      }
      const filename = `${plan.plan_name.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.csv`
      downloadCSV(filename, quotasToCsv(quotas, cityCode))
    } catch (e) {
      setClMessage({ kind: 'error', key: clErrorKey(e as { message?: string; code?: string }) })
    }
  }

  const clCaptureCell = (c: Capture) =>
    clOn ? <td className="px-6 py-4">{t(`cl.capture_method.${c}`)}</td> : null
  const clCaptureHeader = clOn ? (
    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">{t('cl.generator.capture_column')}</th>
  ) : null
  const clStatusBadge = (p: ClPlan) => (
    <span
      className={`px-2 py-1 rounded text-xs ${
        p.status === 'draft' ? 'bg-yellow-100 text-yellow-800' : p.status === 'active' ? 'bg-green-100 text-green-800' : 'bg-blue-100 text-blue-800'
      }`}
    >
      {t(`cl.plans.status.${p.status}`)}
    </span>
  )

  const handleGenerate = async (planData: any, details: any[]) => {
    const plan = await createPlan(planData)
    try {
      await createPlanDetails(plan.id, details)
    } catch (err) {
      // Si los envios no se guardan, no dejar la cabecera del plan vacia
      await deletePlan(plan.id).catch(() => undefined)
      throw err
    }
  }

  const handleApplyPlan = async (planId: string) => {
    if (!confirm(t('allocation_generator.confirm_apply'))) return
    try {
      if (!profile?.id) {
        alert(t('allocation_generator.user_not_authenticated'))
        return
      }
      await applyPlan(planId, profile.id)
      alert(t('allocation_generator.plan_applied_success'))
    } catch (error: any) {
      const message = error.message === 'NO_DETAILS' ? t('allocation_generator.no_details_found') : error.message
      alert(`${t('allocation_generator.error')}: ${message}`)
    }
  }

  const handleDeletePlan = async (planId: string) => {
    if (!confirm(t('allocation_generator.confirm_delete'))) return
    try {
      await deletePlan(planId)
      alert(t('allocation_generator.plan_deleted_success'))
    } catch (error: any) {
      alert(`${t('allocation_generator.error')}: ${error.message}`)
    }
  }

  const handleDownloadPlan = async (planId: string, planName: string) => {
    try {
      // Fetch plan details with joins using pagination (Supabase SELECT limit: 1000)
      const allDetails: any[] = []
      let hasMore = true
      let page = 0
      const pageSize = 1000

      while (hasMore) {
        const { data: details, error } = await supabase
          .from('generated_allocation_plan_details')
          .select(`
            *,
            plan:generated_allocation_plans(
              plan_name,
              carrier:carriers(code),
              product:products(code)
            ),
            origin_node:nodes!generated_allocation_plan_details_origin_node_id_fkey(
              auto_id,
              city:cities(code)
            ),
            destination_node:nodes!generated_allocation_plan_details_destination_node_id_fkey(
              auto_id,
              city:cities(code)
            )
          `)
          .eq('plan_id', planId)
          .order('id')
          .range(page * pageSize, (page + 1) * pageSize - 1)

        if (error) throw error
        
        if (details && details.length > 0) {
          allDetails.push(...details)
          hasMore = details.length === pageSize
          page++
        } else {
          hasMore = false
        }
      }

      if (allDetails.length === 0) {
        alert(t('allocation_generator.no_details_found'))
        return
      }

      // Convert to CSV format
      const csvData: CSVExportData[] = allDetails.map((detail: any) => ({
        plan_name: detail.plan?.plan_name || '',
        account_code: 'ACCOUNT', // TODO: Get from account
        carrier_code: detail.plan?.carrier?.code || '',
        product_code: detail.plan?.product?.code || '',
        origin_city_code: detail.origin_node?.city?.code || '',
        origin_node_code: detail.origin_node?.auto_id || '',
        destination_city_code: detail.destination_node?.city?.code || '',
        destination_node_code: detail.destination_node?.auto_id || '',
        fecha_programada: detail.fecha_programada,
        week_number: detail.week_number,
        month: detail.month,
        year: detail.year,
        status: detail.status,
      }))

      const csv = convertToCSV(csvData)
      const filename = `${planName.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.csv`
      downloadCSV(filename, csv)
    } catch (error: any) {
      alert(`${t('allocation_generator.error_downloading')}: ${error.message}`)
    }
  }

  const handleDownloadTemplate = () => {
    const headers = [
      'account_code',
      'carrier_code',
      'product_code',
      'origin_city_code',
      'origin_node_code',
      'destination_city_code',
      'destination_node_code',
      'fecha_programada',
      'status',
    ]
    const csv = headers.join(',')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'allocation_plan_template.csv'
    a.click()
  }

  const handleImportCSV = async (file: File) => {
    alert(t('allocation_generator.csv_import_coming_soon'))
    // TODO: Implement CSV parsing and import
  }

  if (loading || appliedLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-gray-600">{t('allocation_generator.loading')}</div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header with Tooltip */}
      <div className="flex items-center gap-3">
        <h1 className="text-3xl font-bold text-gray-900">{t('allocation_generator.title')}</h1>
        {readOnly && <ReadOnlyBadge />}
        {clOn && capture === 'carrier_link' && <ClHelpLink section="generator" />}
        <span className="group relative">
          <svg
            className="w-5 h-5 text-gray-400 cursor-help"
            fill="currentColor"
            viewBox="0 0 20 20"
          >
            <path
              fillRule="evenodd"
              d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
              clipRule="evenodd"
            />
          </svg>
          <div className="invisible group-hover:visible absolute z-10 w-96 p-3 bg-gray-900 text-white text-sm rounded-lg shadow-lg top-0 left-8">
            <p className="font-semibold mb-2">{t('allocation_generator.tooltip_title')}</p>
            <p className="mb-2">
              <strong>{t('allocation_generator.tooltip_purpose')}</strong> {t('allocation_generator.tooltip_purpose_text')}
            </p>
            <p className="mb-2">
              <strong>{t('allocation_generator.tooltip_how_it_works')}</strong> {t('allocation_generator.tooltip_how_it_works_text')}
            </p>
            <p>
              <strong>{t('allocation_generator.tooltip_usage')}</strong> {t('allocation_generator.tooltip_usage_text')}
            </p>
          </div>
        </span>
      </div>
      <p className="text-gray-600">{t('allocation_generator.description')}</p>

      {/* Tabs */}
      <div className="border-b">
        <div className="flex gap-4">
          {!readOnly && (<>
          <button
            onClick={() => setActiveTab('generator')}
            className={`px-4 py-2 border-b-2 ${
              activeTab === 'generator'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-600'
            }`}
          >
            {t('allocation_generator.tab_generator')}
          </button>
          </>)}
          <button
            onClick={() => setActiveTab('generated')}
            className={`px-4 py-2 border-b-2 ${
              activeTab === 'generated'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-600'
            }`}
          >
            {t('allocation_generator.tab_generated_plans')} ({generatedPlans.length + clGenerated.length})
          </button>
          <button
            onClick={() => setActiveTab('applied')}
            className={`px-4 py-2 border-b-2 ${
              activeTab === 'applied'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-600'
            }`}
          >
            {t('allocation_generator.tab_applied_plans')} ({appliedPlans.length + clApplied.length})
          </button>
        </div>
      </div>

      {/* Tab Content */}
      {!readOnly && activeTab === 'generator' && (
        <div className="space-y-6">
          <div className="bg-white rounded-lg shadow p-6">
            <h2 className="text-lg font-medium mb-4">{t('allocation_generator.automatic_generator')}</h2>
            <AllocationPlanGeneratorForm
              carriers={generatorCarriers(carriers, { flagOn: carrierLinkOn, clAvailable: clOn })}
              products={products}
              cities={cities}
              regions={regions}
              nodes={nodes}
              panelistNodeIds={panelistNodeIds}
              nonWorkingDays={nonWorkingDays}
              workingDows={workingDows}
              accountPolicy={accountPolicy}
              cityPolicies={cityPolicies}
              unavailabilityByNode={unavailabilityByNode}
              onGenerate={handleGenerate}
              carrierLink={clSupport}
              onCaptureChange={setCapture}
            />
          </div>

          {!(clOn && capture === 'carrier_link') && (
          <div className="bg-white rounded-lg shadow p-6">
            <h2 className="text-lg font-medium mb-4">{t('allocation_generator.manual_import')}</h2>
            <CSVHandler onImport={handleImportCSV} onDownloadTemplate={handleDownloadTemplate} />
          </div>
          )}
        </div>
      )}

      {activeTab === 'generated' && (
        <div className="bg-white rounded-lg shadow">
          <div className="p-6">
            <h2 className="text-lg font-medium mb-4">{t('allocation_generator.generated_plans_title')}</h2>
            {clOn && clMessage && (
              <p ref={clMessageRef} className={`mb-4 text-sm ${clMessage.kind === 'error' ? 'text-red-600' : 'text-green-700'}`}>
                {t(clMessage.key, clMessage.vars)}
              </p>
            )}
            {generatedPlans.length + clGenerated.length === 0 ? (
              <div className="text-gray-500 text-center py-8">{t('allocation_generator.no_generated_plans')}</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead>
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.plan_name')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.carrier')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.product')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.samples')}
                      </th>
                      {clCaptureHeader}
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.period')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.status')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.actions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {generatedPlans.map((plan) => (
                      <tr key={plan.id}>
                        <td className="px-6 py-4">{plan.plan_name}</td>
                        <td className="px-6 py-4">{plan.carrier?.name}</td>
                        <td className="px-6 py-4">{plan.product?.description}</td>
                        <td className="px-6 py-4">{plan.details_count}</td>
                        {clCaptureCell('panelists')}
                        <td className="px-6 py-4">
                          {plan.start_date} {t('allocation_generator.to')} {plan.end_date}
                        </td>
                        <td className="px-6 py-4">
                          <span
                            className={`px-2 py-1 rounded text-xs ${
                              plan.status === 'applied'
                                ? 'bg-green-100 text-green-800'
                                : 'bg-yellow-100 text-yellow-800'
                            }`}
                          >
                            {plan.status}
                          </span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex gap-2">
                            <button
                              onClick={() => handleDownloadPlan(plan.id, plan.plan_name)}
                              className="text-blue-600 hover:text-blue-800 text-sm"
                            >
                              {t('allocation_generator.download_csv')}
                            </button>
                            {!readOnly && plan.status !== 'applied' && (
                              <>
                                <button
                                  onClick={() => handleApplyPlan(plan.id)}
                                  className="text-green-600 hover:text-green-800 text-sm"
                                >
                                  {t('allocation_generator.apply')}
                                </button>
                                <button
                                  onClick={() => handleDeletePlan(plan.id)}
                                  className="text-red-600 hover:text-red-800 text-sm"
                                >
                                  {t('allocation_generator.delete')}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {clGenerated.map((plan) => (
                      <Fragment key={`cl-${plan.id}`}>
                      <tr>
                        <td className="px-6 py-4">{plan.plan_name}</td>
                        <td className="px-6 py-4">{plan.carrier_name}</td>
                        <td className="px-6 py-4">{plan.product_label}</td>
                        <td className="px-6 py-4">{plan.total_samples}</td>
                        {clCaptureCell('carrier_link')}
                        <td className="px-6 py-4">
                          {plan.start_date} {t('allocation_generator.to')} {plan.end_date}
                        </td>
                        <td className="px-6 py-4">{clStatusBadge(plan)}</td>
                        <td className="px-6 py-4">
                          <div className="flex gap-2">
                            <button
                              onClick={() => void handleClDownload(plan)}
                              className="text-blue-600 hover:text-blue-800 text-sm"
                            >
                              {t('allocation_generator.download_csv')}
                            </button>
                            {clCanAct && plan.status === 'draft' && (
                              <>
                                <button
                                  onClick={() => {
                                    setClMessage(null)
                                    setClAction({ plan, action: 'activate' })
                                  }}
                                  className="text-green-600 hover:text-green-800 text-sm"
                                >
                                  {t('allocation_generator.apply')}
                                </button>
                                <button
                                  onClick={() => {
                                    setClMessage(null)
                                    setClAction({ plan, action: 'delete' })
                                  }}
                                  className="text-red-600 hover:text-red-800 text-sm"
                                >
                                  {t('allocation_generator.delete')}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    {clCanAct && clAction?.plan.id === plan.id && (
                      <tr key={`cl-panel-${plan.id}`}>
                        <td colSpan={100} className="px-6 py-4 bg-gray-50">
                          <div ref={clPanelRef}>
                <ClPlanActionPanel
                  plan={clAction.plan}
                  action={clAction.action}
                  cityName={cl.cityName}
                  quotaCount={cl.quotaCount}
                  missingPoints={cl.missingPoints}
                  missingStandards={cl.missingStandards}
                  activate={cl.activate}
                  remove={cl.remove}
                  onClose={(m) => {
                    setClAction(null)
                    if (m) setClMessage(m)
                  }}
                />
                          </div>
                        </td>
                      </tr>
                    )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'applied' && (
        <div className="bg-white rounded-lg shadow">
          <div className="p-6">
            <h2 className="text-lg font-medium mb-4">{t('allocation_generator.applied_plans_historical')}</h2>
            {appliedPlans.length + clApplied.length === 0 ? (
              <div className="text-gray-500 text-center py-8">{t('allocation_generator.no_applied_plans')}</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead>
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.plan_name')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.carrier')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.product')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.samples')}
                      </th>
                      {clCaptureHeader}
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.applied_date')}
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        {t('allocation_generator.status')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {appliedPlans.map((plan) => (
                      <tr key={plan.id}>
                        <td className="px-6 py-4">{plan.plan_name}</td>
                        <td className="px-6 py-4">{plan.carrier?.name}</td>
                        <td className="px-6 py-4">{plan.product?.description}</td>
                        <td className="px-6 py-4">{plan.details_count}</td>
                        {clCaptureCell('panelists')}
                        <td className="px-6 py-4">
                          {new Date(plan.applied_date).toLocaleDateString()}
                        </td>
                        <td className="px-6 py-4">
                          <span className="px-2 py-1 rounded text-xs bg-green-100 text-green-800">
                            {plan.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                    {clApplied.map((plan) => (
                      <tr key={`cl-${plan.id}`}>
                        <td className="px-6 py-4">{plan.plan_name}</td>
                        <td className="px-6 py-4">{plan.carrier_name}</td>
                        <td className="px-6 py-4">{plan.product_label}</td>
                        <td className="px-6 py-4">{plan.total_samples}</td>
                        {clCaptureCell('carrier_link')}
                        {/* cl_plans no guarda fecha de activación */}
                        <td className="px-6 py-4">—</td>
                        <td className="px-6 py-4">{clStatusBadge(plan)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
