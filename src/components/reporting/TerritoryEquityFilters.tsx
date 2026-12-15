import { GroupedOptions } from '@/components/common/GroupedOptions';
import { markByName } from '@/lib/filterOptionGroups';
import { useMasterStatusIndex } from '@/hooks/useMasterStatusIndex';
import { TimeUnitToggle } from '@/components/common/TimeUnitToggle';
import { useState, useEffect, useRef, useCallback } from 'react';
import { Calendar, Filter, RotateCcw, MapPin, Navigation, AlertCircle } from 'lucide-react';
import { SmartTooltip } from '@/components/common/SmartTooltip';
import { QuickMonthSelector } from '@/components/common/QuickMonthSelector';
import { useEffectiveAccountId } from '@/hooks/useEffectiveAccountId';
import { supabase } from '@/lib/supabase';
import { applySourceFilter } from '@/lib/e2eCalculations';
import { SourceFilter } from './SourceFilter';
import type { TerritoryEquityFilters as Filters } from '@/types/reporting';

import { useTranslation } from '@/hooks/useTranslation';
interface TerritoryEquityFiltersProps {
  filters: Filters;
  onChange: (filters: Filters) => void;
  onReset?: () => void;
}

export function TerritoryEquityFilters({ filters, onChange, onReset }: TerritoryEquityFiltersProps) {
  const { t } = useTranslation();
  const accountId = useEffectiveAccountId();
  const masterIdx = useMasterStatusIndex(accountId, ['carriers', 'products', 'cities']);
  const [carriers, setCarriers] = useState<string[]>([]);
  const [products, setProducts] = useState<string[]>([]);
  const [regions, setRegions] = useState<string[]>([]);
  const [originCities, setOriginCities] = useState<string[]>([]);
  const [destinationCities, setDestinationCities] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [filteredProducts, setFilteredProducts] = useState<string[]>([]);
  const prevCarrierRef = useRef<string>();
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear());

  useEffect(() => {
    let cancelled = false;
    async function loadFilterOptions() {
      if (!accountId) {
        setLoading(false);
        return;
      }

      try {
        setLoading(true);

        // Get unique carriers
        const { data: carrierData } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('carrier_name')
          .eq('account_id', accountId)
          .not('carrier_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        // Get unique products
        const { data: productData } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('product_name')
          .eq('account_id', accountId)
          .not('product_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        // Get regions
        const { data: regionData } = await supabase
          .from('regions')
          .select('name')
          .eq('account_id', accountId);
        if (cancelled) return;

        // Get unique origin cities
        const { data: originCityData } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('origin_city_name')
          .eq('account_id', accountId)
          .not('origin_city_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        // Get unique destination cities
        const { data: destCityData } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('destination_city_name')
          .eq('account_id', accountId)
          .not('destination_city_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        const uniqueCarriers = [...new Set(carrierData?.map(d => d.carrier_name) || [])];
        const uniqueProducts = [...new Set(productData?.map(d => d.product_name) || [])];
        const uniqueRegions = regionData?.map(r => r.name) || [];
        const uniqueOriginCities = [...new Set(originCityData?.map(d => d.origin_city_name) || [])];
        const uniqueDestCities = [...new Set(destCityData?.map(d => d.destination_city_name) || [])];

        setCarriers(uniqueCarriers.sort());
        setProducts(uniqueProducts.sort());
        setRegions(uniqueRegions.sort());
        setOriginCities(uniqueOriginCities.sort());
        setDestinationCities(uniqueDestCities.sort());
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

  // Filter products by selected carrier
  useEffect(() => {
    let cancelled = false;
    async function filterProductsByCarrier() {
      if (!accountId) return;
      
      if (!filters.carrier) {
        setFilteredProducts(products);
        return;
      }

      try {
        const { data } = await applySourceFilter(
          supabase
          .from('one_db')
          .select('product_name')
          .eq('account_id', accountId)
          .eq('carrier_name', filters.carrier)
          .not('product_name', 'is', null),
          filters.source ?? ''
        );
        if (cancelled) return;

        const uniqueProducts = [...new Set(data?.map(d => d.product_name) || [])];
        setFilteredProducts(uniqueProducts.sort());

        // Reset product if it's not in the filtered list and carrier changed
        if (prevCarrierRef.current !== undefined && 
            prevCarrierRef.current !== filters.carrier && 
            filters.product && 
            !uniqueProducts.includes(filters.product)) {
          handleChange('product', '');
        }
      } catch (error) {
        if (cancelled) return;
        console.error('Error filtering products:', error);
        setFilteredProducts(products);
      }

      prevCarrierRef.current = filters.carrier;
    }

    filterProductsByCarrier();
    return () => { cancelled = true; };
  }, [filters.carrier, filters.source, products, accountId]);

  const handleChange = useCallback((field: keyof Filters, value: string | string[] | undefined) => {
    onChange({
      ...filters,
      [field]: value
    } as Filters);
  }, [filters, onChange]);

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
        region: '',
        direction: undefined,
        equityStatus: [],
        source: '',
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
            title={isCollapsed ? t('hc.territory_equity_filters.expand_filters') : t('hc.territory_equity_filters.collapse_filters')}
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
          <SmartTooltip content={t('hc.territory_equity_filters.filters_tip')} />
        </div>
        <div className="flex items-center gap-3">
          <TimeUnitToggle />
          <button
            onClick={handleReset}
            className="flex items-center gap-2 px-3 py-1.5 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
            title={t('hc.territory_equity_filters.reset_all_filters')}
          >
            <RotateCcw className="w-4 h-4" />
            {t('hc.territory_equity_filters.reset')}
          </button>
        </div>
      </div>
      
      {!isCollapsed && (
      <>
      <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-9 gap-4">
        {/* Start Date */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            <Calendar className="w-4 h-4 inline mr-1" />
            {t('hc.territory_equity_filters.start_date')}
            <SmartTooltip content={t('hc.territory_equity_filters.start_date_tip')} />
          </label>
          <input
            type="date"
            value={filters.startDate || ''}
            onChange={(e) => handleChange('startDate', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
        </div>

        {/* End Date */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            <Calendar className="w-4 h-4 inline mr-1" />
            {t('hc.territory_equity_filters.end_date')}
            <SmartTooltip content={t('hc.territory_equity_filters.end_date_tip')} />
          </label>
          <input
            type="date"
            value={filters.endDate || ''}
            onChange={(e) => handleChange('endDate', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          />
        </div>

        {/* Carrier */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            {t('hc.territory_equity_filters.carrier')}
            <SmartTooltip content={t('hc.territory_equity_filters.carrier_tip')} />
          </label>
          <select
            value={filters.carrier || ''}
            onChange={(e) => handleChange('carrier', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={loading}
          >
            <option value="">{t('hc.territory_equity_filters.all_carriers')}</option>
            <GroupedOptions options={markByName(carriers, masterIdx.carriers)} />
          </select>
        </div>

        {/* Product */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            {t('hc.territory_equity_filters.product')}
            <SmartTooltip content={t('hc.territory_equity_filters.product_tip')} />
          </label>
          <select
            value={filters.product || ''}
            onChange={(e) => handleChange('product', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={loading}
          >
            <option value="">{t('hc.territory_equity_filters.all_products')}</option>
            <GroupedOptions options={markByName(filteredProducts, masterIdx.products)} />
          </select>
        </div>

        {/* Origin City */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            <MapPin className="w-4 h-4 inline mr-1" />
            {t('hc.territory_equity_filters.origin_city')}
            <SmartTooltip content={t('hc.territory_equity_filters.origin_city_tip')} />
          </label>
          <select
            value={filters.originCity || ''}
            onChange={(e) => handleChange('originCity', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={loading}
          >
            <option value="">{t('hc.territory_equity_filters.all_origins')}</option>
            <GroupedOptions options={markByName(originCities, masterIdx.cities)} />
          </select>
        </div>

        {/* Destination City */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            <MapPin className="w-4 h-4 inline mr-1" />
            {t('hc.territory_equity_filters.destination_city')}
            <SmartTooltip content={t('hc.territory_equity_filters.destination_city_tip')} />
          </label>
          <select
            value={filters.destinationCity || ''}
            onChange={(e) => handleChange('destinationCity', e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={loading}
          >
            <option value="">{t('hc.territory_equity_filters.all_destinations')}</option>
            <GroupedOptions options={markByName(destinationCities, masterIdx.cities)} />
          </select>
        </div>

        {/* Region and Direction filters removed - now in Regional Analysis tab */}

        {/* Equity Status moved to Product Analysis tab */}
      </div>

      {/* Quick Month Selector */}
      <div className="mt-4 pt-4 border-t border-gray-200">
        <QuickMonthSelector
          selectedYear={selectedYear}
          onYearChange={setSelectedYear}
          onMonthSelect={(year, month) => {
            const firstDay = new Date(year, month - 1, 1);
            const lastDay = new Date(year, month, 0);
            const formatDate = (d: Date) => {
              const y = d.getFullYear();
              const m = String(d.getMonth() + 1).padStart(2, '0');
              const day = String(d.getDate()).padStart(2, '0');
              return `${y}-${m}-${day}`;
            };
            onChange({
              ...filters,
              startDate: formatDate(firstDay),
              endDate: formatDate(lastDay),
            });
          }}
          onFirstSemesterSelect={() => {
            const firstDay = new Date(selectedYear, 0, 1);
            const lastDay = new Date(selectedYear, 6, 0); // Last day of June
            const formatDate = (d: Date) => {
              const y = d.getFullYear();
              const m = String(d.getMonth() + 1).padStart(2, '0');
              const day = String(d.getDate()).padStart(2, '0');
              return `${y}-${m}-${day}`;
            };
            onChange({
              ...filters,
              startDate: formatDate(firstDay),
              endDate: formatDate(lastDay),
            });
          }}
          onSecondSemesterSelect={() => {
            const firstDay = new Date(selectedYear, 6, 1);
            const lastDay = new Date(selectedYear, 11, 31);
            const formatDate = (d: Date) => {
              const y = d.getFullYear();
              const m = String(d.getMonth() + 1).padStart(2, '0');
              const day = String(d.getDate()).padStart(2, '0');
              return `${y}-${m}-${day}`;
            };
            onChange({
              ...filters,
              startDate: formatDate(firstDay),
              endDate: formatDate(lastDay),
            });
          }}
          onYearSelect={() => {
            const firstDay = new Date(selectedYear, 0, 1);
            const lastDay = new Date(selectedYear, 11, 31);
            const formatDate = (d: Date) => {
              const y = d.getFullYear();
              const m = String(d.getMonth() + 1).padStart(2, '0');
              const day = String(d.getDate()).padStart(2, '0');
              return `${y}-${m}-${day}`;
            };
            onChange({
              ...filters,
              startDate: formatDate(firstDay),
              endDate: formatDate(lastDay),
            });
          }}
        />
      </div>

      <SourceFilter
        accountId={accountId ?? undefined}
        value={filters.source ?? ''}
        onChange={(value) => handleChange('source', value)}
      />
      </>
      )}
    </div>
  );
}
