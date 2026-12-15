import { GroupedOptions } from '@/components/common/GroupedOptions';
import { markByName } from '@/lib/filterOptionGroups';
import { useMasterStatusIndex } from '@/hooks/useMasterStatusIndex';
import { TimeUnitToggle } from '@/components/common/TimeUnitToggle';
import React, { useEffect, useState } from 'react';
import { Calendar, Filter, RotateCcw, MapPin } from 'lucide-react';
import { SmartTooltip } from '@/components/common/SmartTooltip';
import { useEffectiveAccountId } from '@/hooks/useEffectiveAccountId';
import { supabase } from '@/lib/supabase';
import { applySourceFilter } from '@/lib/e2eCalculations';
import { SourceFilter } from './SourceFilter';

import { useTranslation } from '@/hooks/useTranslation';
interface ReportFiltersProps {
  filters: {
    startDate: string;
    endDate: string;
    carrier: string;
    product: string;
    originCity: string;
    destinationCity: string;
    complianceStatus?: string;
    source?: '' | 'panelist' | 'carrier';
  };
  onChange: (filters: any) => void;
  onReset?: () => void;
}

export function ReportFilters({ filters, onChange, onReset }: ReportFiltersProps) {
  const { t } = useTranslation();
  const accountId = useEffectiveAccountId();
  const masterIdx = useMasterStatusIndex(accountId, ['carriers', 'products', 'cities']);
  const [carriers, setCarriers] = useState<string[]>([]);
  const [products, setProducts] = useState<string[]>([]);
  const [originCities, setOriginCities] = useState<string[]>([]);
  const [destinationCities, setDestinationCities] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [isCollapsed, setIsCollapsed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadFilterOptions() {
      if (!accountId) {
        setLoading(false);
        return;
      }

      try {
        setLoading(true);

        // Get unique carriers from one_db for this account
        const { data: carrierData } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('carrier_name')
          .eq('account_id', accountId)
          .not('carrier_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        // Get unique products from one_db for this account
        const { data: productData } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('product_name')
          .eq('account_id', accountId)
          .not('product_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        // Get unique origin cities
        const { data: originData } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('origin_city_name')
          .eq('account_id', accountId)
          .not('origin_city_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        // Get unique destination cities
        const { data: destinationData } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('destination_city_name')
          .eq('account_id', accountId)
          .not('destination_city_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        // Extract unique values
        const uniqueCarriers = [...new Set(carrierData?.map(d => d.carrier_name) || [])];
        const uniqueProducts = [...new Set(productData?.map(d => d.product_name) || [])];
        const uniqueOrigins = [...new Set(originData?.map(d => d.origin_city_name) || [])];
        const uniqueDestinations = [...new Set(destinationData?.map(d => d.destination_city_name) || [])];

        setCarriers(uniqueCarriers.sort());
        setProducts(uniqueProducts.sort());
        setOriginCities(uniqueOrigins.sort());
        setDestinationCities(uniqueDestinations.sort());
      } catch (error) {
        if (cancelled) return;
        console.error('Error loading filter options:', error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadFilterOptions();
    return () => { cancelled = true; };
  }, [accountId, filters.source]);

  const handleChange = (field: string, value: string) => {
    onChange({
      ...filters,
      [field]: value
    });
  };

  const handleReset = () => {
    if (onReset) {
      onReset();
    } else {
      onChange({
        startDate: '',
        endDate: '',
        carrier: '',
        product: '',
        originCity: '',
        destinationCity: '',
        source: ''
      });
    }
  };



  return (
    <div className="bg-white rounded-lg shadow p-4">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsCollapsed(!isCollapsed)}
            className="p-1 hover:bg-gray-100 rounded transition-colors"
            title={isCollapsed ? t('hc.report_filters.expand_filters') : t('hc.report_filters.collapse_filters')}
          >
            {isCollapsed ? (
              <svg className="w-5 h-5 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            ) : (
              <svg className="w-5 h-5 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
              </svg>
            )}
          </button>
          <Filter className="w-5 h-5 text-gray-600" />
          <h3 className="text-lg font-semibold text-gray-900">{t('stock.filters')}</h3>
          <SmartTooltip content={t('hc.report_filters.filters_tip')} />
        </div>
        <div className="flex items-center gap-3">
          <TimeUnitToggle />
          <button
            onClick={handleReset}
            className="flex items-center gap-2 px-3 py-1.5 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
            title={t('hc.report_filters.reset_all_filters')}
          >
            <RotateCcw className="w-4 h-4" />
            {t('hc.report_filters.reset')}
          </button>
        </div>
      </div>
      
      {!isCollapsed && (
      <>
      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-7 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            <Calendar className="w-4 h-4 inline mr-1" />
            {t('reporting.start_date')}
            <SmartTooltip content={t('hc.report_filters.start_date_tip')} />
          </label>
          <input
            type="date"
            value={filters.startDate}
            onChange={(e) => handleChange('startDate', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            <Calendar className="w-4 h-4 inline mr-1" />
            {t('reporting.end_date')}
            <SmartTooltip content={t('hc.report_filters.end_date_tip')} />
          </label>
          <input
            type="date"
            value={filters.endDate}
            onChange={(e) => handleChange('endDate', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            {t('reporting.carrier')}
            <SmartTooltip content={t('hc.report_filters.carrier_tip')} />
          </label>
          <select
            value={filters.carrier}
            onChange={(e) => handleChange('carrier', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={loading}
          >
            <option value="">{t('reporting.all_carriers')}</option>
            <GroupedOptions options={markByName(carriers, masterIdx.carriers)} />
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            {t('reporting.product')}
            <SmartTooltip content={t('hc.report_filters.product_tip')} />
          </label>
          <select
            value={filters.product}
            onChange={(e) => handleChange('product', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={loading}
          >
            <option value="">{t('reporting.all_products')}</option>
            <GroupedOptions options={markByName(products, masterIdx.products)} />
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            <MapPin className="w-4 h-4 inline mr-1" />
            {t('reporting.origin_city')}
            <SmartTooltip content={t('hc.report_filters.origin_tip')} />
          </label>
          <select
            value={filters.originCity}
            onChange={(e) => handleChange('originCity', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={loading}
          >
            <option value="">{t('reporting.all_origins')}</option>
            <GroupedOptions options={markByName(originCities, masterIdx.cities)} />
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            <MapPin className="w-4 h-4 inline mr-1" />
            {t('reporting.destination_city')}
            <SmartTooltip content={t('hc.report_filters.destination_tip')} />
          </label>
          <select
            value={filters.destinationCity}
            onChange={(e) => handleChange('destinationCity', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={loading}
          >
            <option value="">{t('reporting.all_destinations')}</option>
            <GroupedOptions options={markByName(destinationCities, masterIdx.cities)} />
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            {t('reporting.compliance_status')}
            <SmartTooltip content={t('hc.report_filters.compliance_tip')} />
          </label>
          <div className="border border-gray-300 rounded-lg p-2 bg-white">
            <label className="flex items-center gap-2 py-1 cursor-pointer hover:bg-gray-50 px-2 rounded">
              <input
                type="checkbox"
                checked={(filters.complianceStatus || '').includes('compliant')}
                onChange={(e) => {
                  const current = (filters.complianceStatus || '').split(',').filter(Boolean);
                  const updated = e.target.checked
                    ? [...current, 'compliant']
                    : current.filter(s => s !== 'compliant');
                  handleChange('complianceStatus', updated.join(','));
                }}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
              />
              <span className="text-sm">✅ {t('reporting.compliant')}</span>
            </label>
            <label className="flex items-center gap-2 py-1 cursor-pointer hover:bg-gray-50 px-2 rounded">
              <input
                type="checkbox"
                checked={(filters.complianceStatus || '').includes('warning')}
                onChange={(e) => {
                  const current = (filters.complianceStatus || '').split(',').filter(Boolean);
                  const updated = e.target.checked
                    ? [...current, 'warning']
                    : current.filter(s => s !== 'warning');
                  handleChange('complianceStatus', updated.join(','));
                }}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
              />
              <span className="text-sm">⚠️ {t('reporting.warning')}</span>
            </label>
            <label className="flex items-center gap-2 py-1 cursor-pointer hover:bg-gray-50 px-2 rounded">
              <input
                type="checkbox"
                checked={(filters.complianceStatus || '').includes('critical')}
                onChange={(e) => {
                  const current = (filters.complianceStatus || '').split(',').filter(Boolean);
                  const updated = e.target.checked
                    ? [...current, 'critical']
                    : current.filter(s => s !== 'critical');
                  handleChange('complianceStatus', updated.join(','));
                }}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
              />
              <span className="text-sm">🔴 {t('reporting.critical')}</span>
            </label>
          </div>
        </div>
      </div>

      <SourceFilter
        accountId={accountId ?? undefined}
        value={filters.source ?? ''}
        onChange={(value) => handleChange('source', value)}
      />

      {/* Filter Guidance */}
      <div className="mt-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
        <h4 className="text-sm font-semibold text-blue-900 mb-1">{t('reporting.filter_analysis_guide')}</h4>
        <ul className="text-xs text-blue-800 space-y-1">
          <li>• <strong>{t('reporting.no_filters')}:</strong> {t('reporting.no_filters_desc')}</li>
          <li>• <strong>{t('reporting.origin_only')}:</strong> {t('reporting.origin_only_desc')}</li>
          <li>• <strong>{t('reporting.destination_only')}:</strong> {t('reporting.destination_only_desc')}</li>
          <li>• <strong>{t('reporting.both_cities')}:</strong> {t('reporting.both_cities_desc')}</li>
          <li>• <strong>{t('reporting.carrier_product')}:</strong> {t('reporting.carrier_product_desc')}</li>
        </ul>
      </div>
      </>
      )}
    </div>
  );
}
