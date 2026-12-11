import { useState, useEffect } from 'react'
import { parseEquivalenceInput } from '@/lib/carrierLink/equivalenceInput'
import type { DeliveryStandard, Carrier, Product, City } from '@/lib/types'
import { withCurrent } from '@/lib/activeMasters'

import { useTranslation } from '@/hooks/useTranslation';
interface DeliveryStandardFormProps {
  standard?: DeliveryStandard
  carriers: Carrier[]
  products: Product[]
  cities: City[]
  onSubmit: (data: any) => Promise<void>
  onCancel: () => void
}

export function DeliveryStandardForm({
  standard,
  carriers: allCarriers,
  products: allProducts,
  cities: allCities,
  onSubmit,
  onCancel,
}: DeliveryStandardFormProps) {
  const { t } = useTranslation();
  // Opciones: solo activos, salvo el valor ya guardado del estándar (se muestra marcado "(inactivo)")
  const carrierOpts = withCurrent(allCarriers, standard?.carrier_id)
  const productOpts = withCurrent(allProducts, standard?.product_id)
  const cityOpts = withCurrent(allCities, [standard?.origin_city_id, standard?.destination_city_id])
  const carriers = carrierOpts.options
  const products = productOpts.options
  const cities = cityOpts.options
  const inactiveIds = new Set([...carrierOpts.inactiveIds, ...productOpts.inactiveIds, ...cityOpts.inactiveIds])
  const mark = (id: string) => (inactiveIds.has(id) ? ` (${t('common.inactive')})` : '')
  const [formData, setFormData] = useState({
    carrier_id: standard?.carrier_id || '',
    product_id: standard?.product_id || '',
    origin_city_id: standard?.origin_city_id || '',
    destination_city_id: standard?.destination_city_id || '',
    standard_time: standard?.standard_time?.toString() || '',
    success_percentage: standard?.success_percentage?.toString() || '',
    time_unit: standard?.time_unit || 'hours',
    cl_first_mile_time: standard?.cl_first_mile_time?.toString() || '',
    cl_last_mile_time: standard?.cl_last_mile_time?.toString() || '',
    warning_threshold: standard?.warning_threshold?.toString() || '',
    critical_threshold: standard?.critical_threshold?.toString() || '',
    threshold_type: standard?.threshold_type || 'absolute',
  })
  const [loading, setLoading] = useState(false)

  // Filter products by selected carrier
  const availableProducts = products.filter(
    (p) => !formData.carrier_id || p.carrier_id === formData.carrier_id
  )

  // Reset product if carrier changes and product doesn't belong to new carrier
  useEffect(() => {
    if (formData.carrier_id && formData.product_id) {
      const product = products.find((p) => p.id === formData.product_id)
      if (product && product.carrier_id !== formData.carrier_id) {
        setFormData((prev) => ({ ...prev, product_id: '' }))
      }
    }
  }, [formData.carrier_id, formData.product_id, products])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    // Validation
    if (formData.origin_city_id === formData.destination_city_id) {
      alert(t('hc.delivery_standard_form.cities_different'))
      return
    }

    const firstMile = parseEquivalenceInput(formData.cl_first_mile_time)
    const lastMile = parseEquivalenceInput(formData.cl_last_mile_time)
    if (firstMile === null || lastMile === null) {
      alert(t('hc.delivery_standard_form.cl_equivalence_invalid'))
      return
    }

    setLoading(true)
    try {
      const data: any = {
        carrier_id: formData.carrier_id,
        product_id: formData.product_id,
        origin_city_id: formData.origin_city_id,
        destination_city_id: formData.destination_city_id,
        standard_time: formData.standard_time ? parseFloat(formData.standard_time) : null,
        success_percentage: formData.success_percentage
          ? parseFloat(formData.success_percentage)
          : null,
        time_unit: formData.time_unit,
        cl_first_mile_time: firstMile,
        cl_last_mile_time: lastMile,
        warning_threshold: formData.warning_threshold ? parseFloat(formData.warning_threshold) : null,
        critical_threshold: formData.critical_threshold ? parseFloat(formData.critical_threshold) : null,
        threshold_type: formData.threshold_type,
      }

      await onSubmit(data)
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.carrier')}</label>
          <select
            required
            disabled={!!standard}
            value={formData.carrier_id}
            onChange={(e) => setFormData({ ...formData, carrier_id: e.target.value })}
            className="w-full px-3 py-2 border rounded-md disabled:bg-gray-100"
          >
            <option value="">{t('hc.delivery_standard_form.select_carrier')}</option>
            {carriers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.code}){mark(c.id)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.product')}</label>
          <select
            required
            disabled={!!standard}
            value={formData.product_id}
            onChange={(e) => setFormData({ ...formData, product_id: e.target.value })}
            className="w-full px-3 py-2 border rounded-md disabled:bg-gray-100"
          >
            <option value="">{t('hc.delivery_standard_form.select_product')}</option>
            {availableProducts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.description} ({p.code}){mark(p.id)}
              </option>
            ))}
          </select>
          {formData.carrier_id && availableProducts.length === 0 && (
            <p className="text-xs text-amber-600 mt-1">{t('hc.delivery_standard_form.no_products')}</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.origin_city')}</label>
          <select
            required
            disabled={!!standard}
            value={formData.origin_city_id}
            onChange={(e) => setFormData({ ...formData, origin_city_id: e.target.value })}
            className="w-full px-3 py-2 border rounded-md disabled:bg-gray-100"
          >
            <option value="">{t('hc.delivery_standard_form.select_origin')}</option>
            {cities.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.code}){mark(c.id)}
                {c.classification && ` - ${t('hc.delivery_standard_form.type_value', { value: c.classification })}`}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.destination_city')}</label>
          <select
            required
            disabled={!!standard}
            value={formData.destination_city_id}
            onChange={(e) => setFormData({ ...formData, destination_city_id: e.target.value })}
            className="w-full px-3 py-2 border rounded-md disabled:bg-gray-100"
          >
            <option value="">{t('hc.delivery_standard_form.select_destination')}</option>
            {cities
              .filter((c) => c.id !== formData.origin_city_id)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.code}){mark(c.id)}
                  {c.classification && ` - ${t('hc.delivery_standard_form.type_value', { value: c.classification })}`}
                </option>
              ))}
          </select>
        </div>
      </div>

      {standard && (
        <div className="bg-blue-50 border border-blue-200 rounded p-3 text-sm text-blue-800">
          ℹ️ {t('hc.delivery_standard_form.cannot_change')}
        </div>
      )}

      <div className="grid grid-cols-3 gap-4">
        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.standard_time')}</label>
          <input
            type="number"
            step="0.01"
            min="0"
            value={formData.standard_time}
            onChange={(e) => setFormData({ ...formData, standard_time: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
            placeholder={t('hc.delivery_standard_form.eg_24')}
          />
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.success_pct')}</label>
          <input
            type="number"
            step="0.01"
            min="0"
            max="100"
            value={formData.success_percentage}
            onChange={(e) => setFormData({ ...formData, success_percentage: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
            placeholder={t('hc.delivery_standard_form.eg_85')}
          />
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.time_unit')}</label>
          <select
            required
            value={formData.time_unit}
            onChange={(e) =>
              setFormData({ ...formData, time_unit: e.target.value as 'hours' | 'days' })
            }
            className="w-full px-3 py-2 border rounded-md"
          >
            <option value="hours">{t('deliverystandards.hours')}</option>
            <option value="days">{t('deliverystandards.days')}</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.cl_first_mile_time')}</label>
          <input
            type="number"
            step="0.01"
            min="0"
            value={formData.cl_first_mile_time}
            onChange={(e) => setFormData({ ...formData, cl_first_mile_time: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
            placeholder="0"
          />
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.cl_last_mile_time')}</label>
          <input
            type="number"
            step="0.01"
            min="0"
            value={formData.cl_last_mile_time}
            onChange={(e) => setFormData({ ...formData, cl_last_mile_time: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
            placeholder="0"
          />
        </div>
      </div>
      <p className="text-xs text-gray-500 -mt-2">{t('hc.delivery_standards.cl_equivalence_tip')}</p>

      <div className="grid grid-cols-3 gap-4">
        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.warning_pct')}</label>
          <input
            type="number"
            step="0.01"
            min="0"
            max="100"
            value={formData.warning_threshold}
            onChange={(e) => setFormData({ ...formData, warning_threshold: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
            placeholder={t('hc.delivery_standard_form.eg_5')}
          />
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.critical_pct')}</label>
          <input
            type="number"
            step="0.01"
            min="0"
            max="100"
            value={formData.critical_threshold}
            onChange={(e) => setFormData({ ...formData, critical_threshold: e.target.value })}
            className="w-full px-3 py-2 border rounded-md"
            placeholder={t('hc.delivery_standard_form.eg_20')}
          />
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">{t('hc.delivery_standard_form.type')}</label>
          <select
            value={formData.threshold_type}
            onChange={(e) => setFormData({ ...formData, threshold_type: e.target.value as 'absolute' | 'relative' })}
            className="w-full px-3 py-2 border rounded-md"
          >
            <option value="absolute">{t('hc.delivery_standard_form.abs')}</option>
            <option value="relative">{t('hc.delivery_standard_form.rel')}</option>
          </select>
        </div>
      </div>

      <div className="flex gap-2 justify-end pt-4 border-t">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-gray-700 hover:bg-gray-100 rounded-md"
        >
          {t('hc.delivery_standard_form.cancel')}
        </button>
        <button
          type="submit"
          disabled={loading}
          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:opacity-50"
        >
          {loading ? t('hc.delivery_standard_form.saving') : standard ? t('hc.delivery_standard_form.update') : t('hc.delivery_standard_form.create')}
        </button>
      </div>
    </form>
  )
}
