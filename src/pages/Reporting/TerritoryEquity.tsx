import { GroupedOptions } from '@/components/common/GroupedOptions';
import { markByName } from '@/lib/filterOptionGroups';
import { useMasterStatusIndex } from '@/hooks/useMasterStatusIndex';
import { useState, useEffect, useMemo } from 'react';
import { useEffectiveAccountId } from '@/hooks/useEffectiveAccountId';
import { supabase } from '@/lib/supabase';
import { useTerritoryEquityDataV2 as useTerritoryEquityData } from '@/hooks/reporting/useTerritoryEquityDataV2';
import { TerritoryEquityTable } from '@/components/reporting/TerritoryEquityTable';
import { RegionalEquityTable } from '@/components/reporting/RegionalEquityTable';
import { InboundOutboundChart } from '@/components/reporting/InboundOutboundChart';
import { RegionalEquityTreemap } from '@/components/reporting/RegionalEquityTreemap';
import { CityDetailModal } from '@/components/reporting/CityDetailModal';
import { RegionDetailModal } from '@/components/reporting/RegionDetailModal';
import { TerritoryEquityFilters } from '@/components/reporting/TerritoryEquityFilters';
import { TerritoryEquityTreemap } from '@/components/reporting/TerritoryEquityTreemap';
import { TerritoryEquityMap } from '@/components/reporting/TerritoryEquityMap';
import { ProductAnalysisTable } from '@/components/reporting/ProductAnalysisTable';
import { PerformanceDistributionChart } from '@/components/reporting/PerformanceDistributionChart';
import { CumulativeDistributionChart } from '@/components/reporting/CumulativeDistributionChart';
import { CumulativeDistributionTable } from '@/components/reporting/CumulativeDistributionTable';
import { RoutePerformanceTable } from '@/components/reporting/RoutePerformanceTable';
import { PerformanceTrendChart } from '@/components/reports/PerformanceTrendChart';
import { useEquityAuditExport } from '@/hooks/reporting/useEquityAuditExport';
import { tooltips } from '@/components/reporting/TerritoryEquityTooltips';
import { Info, Download, TrendingUp, Users, AlertTriangle, Award, FileText, Map, Package } from 'lucide-react';
import { SmartTooltip } from '@/components/common/SmartTooltip';
import type { CityEquityData, RegionEquityData, TerritoryEquityFilters as Filters } from '@/types/reporting';

import { useTranslation } from '@/hooks/useTranslation';
import { useFilterScenario } from '@/hooks/reporting/useFilterScenario';
import { useSearchParams } from 'react-router-dom';
import { useTimeUnit } from '@/hooks/useTimeUnit';
import { toUnit, unitSuffix } from '@/lib/accountTime';
import type { TimeUnit } from '@/lib/accountTime';
import { convertUnit, formatJK } from '@/lib/transitMeasure';

export default function TerritoryEquity() {
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const effectiveAccountId = useEffectiveAccountId();
  const masterIdx = useMasterStatusIndex(effectiveAccountId, ['regions']);
  const { unit: displayUnit } = useTimeUnit();
  // Unidad de las graficas de distribucion (solo si hay rutas en horas Y en dias se puede elegir)
  const [chartUnitChoice, setChartUnitChoice] = useState<TimeUnit | null>(null);
  // J+K en su unidad (sin unidad = horas, regla de medida): CSV en la unidad del selector; pantalla con formatJK
  const jkCsv = (v: number, u?: TimeUnit) => toUnit(convertUnit(v, u ?? 'hours', 'hours'), displayUnit).toFixed(1);
  const fmtJKU = (v: number, u?: TimeUnit) => formatJK(v, u ?? 'hours', displayUnit);
  // Read URL params
  const urlTab = searchParams.get('tab') as 'city' | 'regional' | 'map' | 'product' | 'jk' | null;
  const urlOrigin = searchParams.get('origin');
  const urlDestination = searchParams.get('destination');
  const urlCarrier = searchParams.get('carrier');
  const urlProduct = searchParams.get('product');

  const [activeTab, setActiveTab] = useState<'city' | 'regional' | 'map' | 'product' | 'jk'>(urlTab || 'city');
  const [cumulativeView, setCumulativeView] = useState<'chart' | 'table'>('chart');
  const [filtersExpanded, setFiltersExpanded] = useState(true);
  const [selectedCity, setSelectedCity] = useState<CityEquityData | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<RegionEquityData | null>(null);
  const [availableRegions, setAvailableRegions] = useState<string[]>([]);
  const [filters, setFilters] = useState<Filters>({
    startDate: '',
    endDate: '',
    carrier: urlCarrier || '',
    product: urlProduct || '',
    region: '',
    direction: (urlOrigin && urlDestination) ? 'outbound' : undefined,
    equityStatus: [],
    originCity: urlOrigin || undefined,
    destinationCity: urlDestination || undefined,
  });

  // Load available regions
  useEffect(() => {
    let cancelled = false;
    async function loadRegions() {
      if (!effectiveAccountId) return;
      
      try {
        const { data } = await supabase
          .from('regions')
          .select('name')
          .eq('account_id', effectiveAccountId)
          .order('name');
        if (cancelled) return;
        
        setAvailableRegions(data?.map(r => r.name) || []);
      } catch (error) {
        if (cancelled) return;
        console.error('Error loading regions:', error);
      }
    }
    
    loadRegions();
    return () => { cancelled = true; };
  }, [effectiveAccountId]);

  // Prepare filters based on active tab - region filter only applies in Regional Analysis
  const effectiveFilters = useMemo(() => {
    if (activeTab === 'regional') {
      return filters;
    }
    // For City Analysis and Map, exclude region filter
    const { region, ...filtersWithoutRegion } = filters;
    return filtersWithoutRegion;
  }, [filters, activeTab]);

  const { 
    cityData, 
    regionData, 
    metrics, 
    routeData,
    trendData,
    shipments,
    loading, 
    error, 
    globalWarningThreshold, 
    globalCriticalThreshold,
    scenarioDescription,
    scenarioInfo: hookScenarioInfo
  } = useTerritoryEquityData(
    effectiveAccountId || undefined,
    effectiveFilters
  );

  // J+K Performance uses the same routeData from useTerritoryEquityData for consistency
  const jkLoading = loading;

  const { generateMarkdownReport, downloadMarkdown } = useEquityAuditExport();

  // Detect current filter scenario
  const scenarioInfo = useFilterScenario(filters);

  const handleExportAuditReport = () => {
    if (!metrics || cityData.length === 0) return;

    const markdown = generateMarkdownReport({
      cityData,
      regionData,
      metrics,
      filters,
    });

    downloadMarkdown(markdown, `equity-audit-report-${new Date().toISOString().split('T')[0]}.md`);
  };



  const handleExportCSV = () => {
    if (cityData.length === 0) return;

    const headers = [
      'City',
      'Direction',
      'Region',
      'Classification',
      'Population',
      'Test Items',
      'Compliant',
      'Standard %',
      'Actual %',
      'Deviation',
      `D+n Std (${unitSuffix(displayUnit)})`,
      `Achieved D+n (${unitSuffix(displayUnit)})`,
      'Status',
      'Operator',
      'Product',
      'CP Test Items',
      'CP Compliant',
      'CP Standard %',
      'CP Actual %',
      'CP Deviation',
      `CP D+n Std (${unitSuffix(displayUnit)})`,
      `CP Achieved D+n (${unitSuffix(displayUnit)})`,
    ];

    const rows: string[][] = [];
    cityData.forEach((city) => {
      const hasBreakdown = city.carrierProductBreakdown && city.carrierProductBreakdown.length > 0;
      
      if (hasBreakdown) {
        // Inbound rows with carrier/product breakdown
        const inboundBreakdown = city.carrierProductBreakdown?.filter(cp => cp.inboundPercentage > 0) || [];
        if (inboundBreakdown.length > 0) {
          inboundBreakdown.forEach(cp => {
            rows.push([
              city.cityName,
              'Inbound',
              city.regionName || '',
              city.classification || '',
              city.population?.toString() || '',
              city.inboundShipments.toString(),
              city.inboundCompliant.toString(),
              city.inboundStandardPercentage.toFixed(1),
              city.inboundPercentage.toFixed(1),
              city.inboundDeviation.toFixed(1),
              jkCsv(city.inboundStandardDays, city.inboundUnit),
              jkCsv(city.inboundActualDays, city.inboundUnit),
              city.inboundPercentage >= globalWarningThreshold ? 'compliant' : (city.inboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
              cp.carrier,
              cp.product,
              cp.totalShipments.toString(),
              cp.compliantShipments.toString(),
              cp.standardPercentage.toFixed(1),
              cp.actualPercentage.toFixed(1),
              cp.deviation.toFixed(1),
              jkCsv(cp.standardDays, cp.unit),
              jkCsv(cp.actualDays, cp.unit),
            ]);
          });
        } else {
          // Inbound row without breakdown
          rows.push([
            city.cityName,
            'Inbound',
            city.regionName || '',
            city.classification || '',
            city.population?.toString() || '',
            city.inboundShipments.toString(),
            city.inboundCompliant.toString(),
            city.inboundStandardPercentage.toFixed(1),
            city.inboundPercentage.toFixed(1),
            city.inboundDeviation.toFixed(1),
            jkCsv(city.inboundStandardDays, city.inboundUnit),
            jkCsv(city.inboundActualDays, city.inboundUnit),
            city.inboundPercentage >= globalWarningThreshold ? 'compliant' : (city.inboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
            '', '', '', '', '', '', '', '', '',
          ]);
        }
        
        // Outbound rows with carrier/product breakdown
        const outboundBreakdown = city.carrierProductBreakdown?.filter(cp => cp.outboundPercentage > 0) || [];
        if (outboundBreakdown.length > 0) {
          outboundBreakdown.forEach(cp => {
            rows.push([
              city.cityName,
              'Outbound',
              city.regionName || '',
              city.classification || '',
              city.population?.toString() || '',
              city.outboundShipments.toString(),
              city.outboundCompliant.toString(),
              city.outboundStandardPercentage.toFixed(1),
              city.outboundPercentage.toFixed(1),
              city.outboundDeviation.toFixed(1),
              jkCsv(city.outboundStandardDays, city.outboundUnit),
              jkCsv(city.outboundActualDays, city.outboundUnit),
              city.outboundPercentage >= globalWarningThreshold ? 'compliant' : (city.outboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
              cp.carrier,
              cp.product,
              cp.totalShipments.toString(),
              cp.compliantShipments.toString(),
              cp.standardPercentage.toFixed(1),
              cp.actualPercentage.toFixed(1),
              cp.deviation.toFixed(1),
              jkCsv(cp.standardDays, cp.unit),
              jkCsv(cp.actualDays, cp.unit),
            ]);
          });
        } else {
          // Outbound row without breakdown
          rows.push([
            city.cityName,
            'Outbound',
            city.regionName || '',
            city.classification || '',
            city.population?.toString() || '',
            city.outboundShipments.toString(),
            city.outboundCompliant.toString(),
            city.outboundStandardPercentage.toFixed(1),
            city.outboundPercentage.toFixed(1),
            city.outboundDeviation.toFixed(1),
            jkCsv(city.outboundStandardDays, city.outboundUnit),
            jkCsv(city.outboundActualDays, city.outboundUnit),
            city.outboundPercentage >= globalWarningThreshold ? 'compliant' : (city.outboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
            '', '', '', '', '', '', '', '', '',
          ]);
        }
      } else {
        // No breakdown - just inbound and outbound rows
        rows.push([
          city.cityName,
          'Inbound',
          city.regionName || '',
          city.classification || '',
          city.population?.toString() || '',
          city.inboundShipments.toString(),
          city.inboundCompliant.toString(),
          city.inboundStandardPercentage.toFixed(1),
          city.inboundPercentage.toFixed(1),
          city.inboundDeviation.toFixed(1),
          jkCsv(city.inboundStandardDays, city.inboundUnit),
          jkCsv(city.inboundActualDays, city.inboundUnit),
          city.inboundPercentage >= globalWarningThreshold ? 'compliant' : (city.inboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
          '', '', '', '', '', '', '', '', '',
        ]);
        
        rows.push([
          city.cityName,
          'Outbound',
          city.regionName || '',
          city.classification || '',
          city.population?.toString() || '',
          city.outboundShipments.toString(),
          city.outboundCompliant.toString(),
          city.outboundStandardPercentage.toFixed(1),
          city.outboundPercentage.toFixed(1),
          city.outboundDeviation.toFixed(1),
          jkCsv(city.outboundStandardDays, city.outboundUnit),
          jkCsv(city.outboundActualDays, city.outboundUnit),
          city.outboundPercentage >= globalWarningThreshold ? 'compliant' : (city.outboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
          '', '', '', '', '', '', '', '', '',
        ]);
      }
    });

    const csv = [headers, ...rows].map((row) => row.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `territory-equity-report-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportRegionalCSV = () => {
    if (regionData.length === 0) return;

    const headers = [
      'Region',
      'Direction',
      'Cities',
      'Population',
      'Standard %',
      'Actual %',
      'Deviation',
      `D+n Std (${unitSuffix(displayUnit)})`,
      `Achieved D+n (${unitSuffix(displayUnit)})`,
      'Status',
      'Underserved Cities',
      'Operator',
      'Product',
      'CP Test Items',
      'CP Compliant',
      'CP Standard %',
      'CP Actual %',
      'CP Deviation',
      `CP D+n Std (${unitSuffix(displayUnit)})`,
      `CP Achieved D+n (${unitSuffix(displayUnit)})`,
    ];

    const rows: string[][] = [];
    regionData.forEach((region) => {
      const hasBreakdown = region.carrierProductBreakdown && region.carrierProductBreakdown.length > 0;
      
      if (hasBreakdown) {
        // Inbound rows with carrier/product breakdown
        const inboundBreakdown = region.carrierProductBreakdown?.filter(cp => cp.inboundPercentage > 0) || [];
        if (inboundBreakdown.length > 0) {
          inboundBreakdown.forEach(cp => {
            rows.push([
              region.regionName,
              'Inbound',
              region.totalCities.toString(),
              region.totalPopulation?.toString() || '',
              region.inboundStandardPercentage.toFixed(1),
              region.inboundPercentage.toFixed(1),
              region.inboundDeviation.toFixed(1),
              jkCsv(region.inboundStandardDays, region.inboundUnit),
              jkCsv(region.inboundActualDays, region.inboundUnit),
              region.inboundPercentage >= globalWarningThreshold ? 'compliant' : (region.inboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
              region.underservedCitiesCount.toString(),
              cp.carrier,
              cp.product,
              cp.totalShipments.toString(),
              cp.compliantShipments.toString(),
              cp.standardPercentage.toFixed(1),
              cp.actualPercentage.toFixed(1),
              cp.deviation.toFixed(1),
              jkCsv(cp.standardDays, cp.unit),
              jkCsv(cp.actualDays, cp.unit),
            ]);
          });
        } else {
          rows.push([
            region.regionName,
            'Inbound',
            region.totalCities.toString(),
            region.totalPopulation?.toString() || '',
            region.inboundStandardPercentage.toFixed(1),
            region.inboundPercentage.toFixed(1),
            region.inboundDeviation.toFixed(1),
            jkCsv(region.inboundStandardDays, region.inboundUnit),
            jkCsv(region.inboundActualDays, region.inboundUnit),
            region.inboundPercentage >= globalWarningThreshold ? 'compliant' : (region.inboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
            region.underservedCitiesCount.toString(),
            '', '', '', '', '', '', '', '', '',
          ]);
        }
        
        // Outbound rows with carrier/product breakdown
        const outboundBreakdown = region.carrierProductBreakdown?.filter(cp => cp.outboundPercentage > 0) || [];
        if (outboundBreakdown.length > 0) {
          outboundBreakdown.forEach(cp => {
            rows.push([
              region.regionName,
              'Outbound',
              region.totalCities.toString(),
              region.totalPopulation?.toString() || '',
              region.outboundStandardPercentage.toFixed(1),
              region.outboundPercentage.toFixed(1),
              region.outboundDeviation.toFixed(1),
              jkCsv(region.outboundStandardDays, region.outboundUnit),
              jkCsv(region.outboundActualDays, region.outboundUnit),
              region.outboundPercentage >= globalWarningThreshold ? 'compliant' : (region.outboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
              region.underservedCitiesCount.toString(),
              cp.carrier,
              cp.product,
              cp.totalShipments.toString(),
              cp.compliantShipments.toString(),
              cp.standardPercentage.toFixed(1),
              cp.actualPercentage.toFixed(1),
              cp.deviation.toFixed(1),
              jkCsv(cp.standardDays, cp.unit),
              jkCsv(cp.actualDays, cp.unit),
            ]);
          });
        } else {
          rows.push([
            region.regionName,
            'Outbound',
            region.totalCities.toString(),
            region.totalPopulation?.toString() || '',
            region.outboundStandardPercentage.toFixed(1),
            region.outboundPercentage.toFixed(1),
            region.outboundDeviation.toFixed(1),
            jkCsv(region.outboundStandardDays, region.outboundUnit),
            jkCsv(region.outboundActualDays, region.outboundUnit),
            region.outboundPercentage >= globalWarningThreshold ? 'compliant' : (region.outboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
            region.underservedCitiesCount.toString(),
            '', '', '', '', '', '', '', '', '',
          ]);
        }
      } else {
        // No breakdown
        rows.push([
          region.regionName,
          'Inbound',
          region.totalCities.toString(),
          region.totalPopulation?.toString() || '',
          region.inboundStandardPercentage.toFixed(1),
          region.inboundPercentage.toFixed(1),
          region.inboundDeviation.toFixed(1),
          jkCsv(region.inboundStandardDays, region.inboundUnit),
          jkCsv(region.inboundActualDays, region.inboundUnit),
          region.inboundPercentage >= globalWarningThreshold ? 'compliant' : (region.inboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
          region.underservedCitiesCount.toString(),
          '', '', '', '', '', '', '', '', '',
        ]);
        
        rows.push([
          region.regionName,
          'Outbound',
          region.totalCities.toString(),
          region.totalPopulation?.toString() || '',
          region.outboundStandardPercentage.toFixed(1),
          region.outboundPercentage.toFixed(1),
          region.outboundDeviation.toFixed(1),
          jkCsv(region.outboundStandardDays, region.outboundUnit),
          jkCsv(region.outboundActualDays, region.outboundUnit),
          region.outboundPercentage >= globalWarningThreshold ? 'compliant' : (region.outboundPercentage > globalCriticalThreshold ? 'warning' : 'critical'),
          region.underservedCitiesCount.toString(),
          '', '', '', '', '', '', '', '', '',
        ]);
      }
    });

    const csv = [headers, ...rows].map((row) => row.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `regional-equity-report-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Tooltip component replaced with SmartTooltip for consistency

  // Graficas de distribucion: una sola unidad a la vez (cubetas de 1 h o de 1 dia)
  const hasHoursRoutes = routeData.some(r => r.unit === 'hours');
  const hasDaysRoutes = routeData.some(r => r.unit === 'days');
  const chartUnit: TimeUnit = chartUnitChoice && (chartUnitChoice === 'hours' ? hasHoursRoutes : hasDaysRoutes)
    ? chartUnitChoice
    : (hasDaysRoutes && !hasHoursRoutes ? 'days' : 'hours');
  const chartRoutes = routeData.filter(r => r.unit === chartUnit);
  const chartAxisLabel = chartUnit === 'hours' ? t('common.unit_hours') : t('common.unit_days');

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-lg text-gray-600">{t('hc.territory_equity.loading_data')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-lg text-red-600">{t('hc.territory_equity.error_loading', { message: error.message })}</div>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
      <div className="flex justify-between items-center">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-bold text-gray-900">
              {scenarioInfo.isRouteView
                ? t('hc.territory_equity.route_title', { origin: scenarioInfo.originCityName, destination: scenarioInfo.destinationCityName })
                : scenarioInfo.isOriginView
                ? t('hc.territory_equity.outbound_title', { origin: scenarioInfo.originCityName })
                : scenarioInfo.isDestinationView
                ? t('hc.territory_equity.inbound_title', { destination: scenarioInfo.destinationCityName })
                : t('reporting.territory_equity_report')}
            </h1>
          </div>
          <p className="text-gray-600 mt-1">
            {scenarioInfo.isRouteView
              ? t('hc.territory_equity.route_desc', { origin: scenarioInfo.originCityName, destination: scenarioInfo.destinationCityName })
              : scenarioInfo.isOriginView
              ? t('hc.territory_equity.outbound_desc', { origin: scenarioInfo.originCityName })
              : scenarioInfo.isDestinationView
              ? t('hc.territory_equity.inbound_desc', { destination: scenarioInfo.destinationCityName })
              : t('reporting.analyze_service_equity_across_cities_and_regions')}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            disabled
            className="flex items-center gap-2 px-4 py-2 bg-gray-300 text-gray-500 rounded-lg cursor-not-allowed"
            title={t('hc.territory_equity.coming_soon')}
          >
            <FileText className="w-4 h-4" />
            {t('reporting.export_audit_report')}
          </button>
        </div>
      </div>

      {/* Collapsible Filters and KPIs */}
      <div className="mb-4">
        <button
          onClick={() => setFiltersExpanded(!filtersExpanded)}
          className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 hover:bg-gray-100 transition-colors rounded-lg mb-2"
        >
          <span className="text-sm font-medium text-gray-700">
            {filtersExpanded ? t('hc.territory_equity.hide_filters') : t('hc.territory_equity.show_filters')}
          </span>
          <svg
            className={`w-5 h-5 text-gray-500 transition-transform ${filtersExpanded ? 'rotate-180' : ''}`}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {filtersExpanded && (
          <div className="space-y-4">
            {/* Filters */}
            <TerritoryEquityFilters
              filters={filters}
              onChange={setFilters}
              onReset={() => setFilters({
                startDate: '',
                endDate: '',
                carrier: '',
                product: '',
                region: '',
                direction: undefined,
                equityStatus: [],
              })}
            />

            {/* KPIs - Reorganized */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-4">
        {/* KPI 2: Underserved Cities + Citizens Affected (Unified) */}
        <div className="bg-white rounded-lg shadow p-6 col-span-1 md:col-span-1 lg:col-span-1">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium text-gray-600">{t('reporting.underserved_cities')}</h3>
            <SmartTooltip content={tooltips.underservedCities} />
          </div>
          <div className="text-3xl font-bold text-red-600">
            {metrics?.underservedCitiesCount || 0}
          </div>
          <div className="flex items-center gap-1 mt-1">
            <AlertTriangle className="w-4 h-4 text-red-500" />
            <span className="text-sm text-gray-500">
              {t('hc.territory_equity.of_cities', { count: metrics?.totalCities || 0 })}
            </span>
          </div>
          <div className="border-t mt-3 pt-3">
            <div className="text-sm text-gray-600 mb-1">{t('reporting.citizens_affected')}</div>
            <div className="text-2xl font-bold text-red-600">
              {metrics?.citizensAffected.toLocaleString() || '0'}
            </div>
            <div className="flex items-center gap-1 mt-1">
              <Users className="w-4 h-4 text-red-500" />
              <span className="text-xs text-gray-500">{t('hc.territory_equity.citizens_underserved')}</span>
            </div>
          </div>
        </div>

        {/* KPI 3: Top 3 Best & Worst Cities (Combined) */}
        <div className="bg-white rounded-lg shadow p-6 col-span-1 md:col-span-2 lg:col-span-2">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-medium text-gray-600">
              {t('hc.territory_equity.top_cities_performance')}
            </h3>
            <SmartTooltip content={tooltips.topBestServed} />
          </div>
          
          {/* Best Cities */}
          <div className="mb-3">
            <div className="flex items-center gap-1 mb-2">
              <Award className="w-3 h-3 text-green-600" />
              <span className="text-xs font-medium text-green-600">{t('hc.territory_equity.best_served')}</span>
            </div>
            <div className="space-y-1">
              <div className="grid grid-cols-7 gap-1 text-[10px] font-medium text-gray-500 border-b pb-1">
                <div>{t('hc.territory_equity.col_city')}</div>
                <div className="text-right">{t('hc.territory_equity.col_compl')}</div>
                <div className="text-right">{t('hc.territory_equity.col_std')}</div>
                <div className="text-right">{t('hc.territory_equity.col_jk_std')}</div>
                <div className="text-right">{t('hc.territory_equity.col_jk_act')}</div>
                <div className="text-right">{t('hc.territory_equity.col_inb')}</div>
                <div className="text-right">{t('hc.territory_equity.col_outb')}</div>
              </div>
              {metrics?.topBestCities.slice(0, 3).map((city, idx) => {
                const relevantPercentage = hookScenarioInfo.isOriginView 
                  ? city.inboundPercentage 
                  : city.outboundPercentage;
                
                return (
                  <div key={idx} className="grid grid-cols-7 gap-1 text-[10px]">
                    <div className="font-medium truncate">{city.cityName}</div>
                    <div className="text-right font-semibold text-green-600">
                      {relevantPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {city.standardPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {fmtJKU(city.standardDays, city.unit)}
                    </div>
                    <div className="text-right text-gray-600">
                      {fmtJKU(city.actualDays, city.unit)}
                    </div>
                    <div className="text-right text-gray-600">
                      {city.inboundPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {city.outboundPercentage.toFixed(1)}%
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Worst Cities */}
          <div>
            <div className="flex items-center gap-1 mb-2">
              <AlertTriangle className="w-3 h-3 text-red-600" />
              <span className="text-xs font-medium text-red-600">{t('hc.territory_equity.worst_served')}</span>
            </div>
            <div className="space-y-1">
              {metrics?.topWorstCities.filter(c => c.status === 'critical' || c.status === 'warning').slice(0, 3).map((city, idx) => {
                const relevantPercentage = hookScenarioInfo.isOriginView 
                  ? city.inboundPercentage 
                  : city.outboundPercentage;
                
                return (
                  <div key={idx} className="grid grid-cols-7 gap-1 text-[10px]">
                    <div className="font-medium truncate">{city.cityName}</div>
                    <div className="text-right font-semibold text-red-600">
                      {relevantPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {city.standardPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {fmtJKU(city.standardDays, city.unit)}
                    </div>
                    <div className="text-right text-gray-600">
                      {fmtJKU(city.actualDays, city.unit)}
                    </div>
                    <div className="text-right text-gray-600">
                      {city.inboundPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {city.outboundPercentage.toFixed(1)}%
                    </div>
                  </div>
                );
              })}
              {(!metrics?.topWorstCities || metrics.topWorstCities.filter(c => c.status === 'critical' || c.status === 'warning').length === 0) && (
                <div className="text-[10px] text-gray-500 text-center py-1">{t('reporting.no_underserved_cities')}</div>
              )}
            </div>
          </div>
        </div>

        {/* KPI 4: Top 3 Best & Worst Regions (Combined - NEW) */}
        <div className="bg-white rounded-lg shadow p-6 col-span-1 md:col-span-2 lg:col-span-2">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-medium text-gray-600">
              {t('hc.territory_equity.top_regions_performance')}
            </h3>
            <SmartTooltip content={t('hc.territory_equity.regions_ranking_tooltip')} />
          </div>
          
          {/* Best Regions */}
          <div className="mb-3">
            <div className="flex items-center gap-1 mb-2">
              <Award className="w-3 h-3 text-green-600" />
              <span className="text-xs font-medium text-green-600">{t('hc.territory_equity.best_served')}</span>
            </div>
            <div className="space-y-1">
              <div className="grid grid-cols-7 gap-1 text-[10px] font-medium text-gray-500 border-b pb-1">
                <div>{t('hc.territory_equity.col_region')}</div>
                <div className="text-right">{t('hc.territory_equity.col_compl')}</div>
                <div className="text-right">{t('hc.territory_equity.col_std')}</div>
                <div className="text-right">{t('hc.territory_equity.col_jk_std')}</div>
                <div className="text-right">{t('hc.territory_equity.col_jk_act')}</div>
                <div className="text-right">{t('hc.territory_equity.col_inb')}</div>
                <div className="text-right">{t('hc.territory_equity.col_outb')}</div>
              </div>
              {metrics?.topBestRegions.slice(0, 3).map((region, idx) => {
                const relevantPercentage = hookScenarioInfo.isOriginView 
                  ? region.inboundPercentage 
                  : region.outboundPercentage;
                
                return (
                  <div key={idx} className="grid grid-cols-7 gap-1 text-[10px]">
                    <div className="font-medium truncate">{region.regionName}</div>
                    <div className="text-right font-semibold text-green-600">
                      {relevantPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {region.standardPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {fmtJKU(region.standardDays, region.unit)}
                    </div>
                    <div className="text-right text-gray-600">
                      {fmtJKU(region.actualDays, region.unit)}
                    </div>
                    <div className="text-right text-gray-600">
                      {region.inboundPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {region.outboundPercentage.toFixed(1)}%
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Worst Regions */}
          <div>
            <div className="flex items-center gap-1 mb-2">
              <AlertTriangle className="w-3 h-3 text-red-600" />
              <span className="text-xs font-medium text-red-600">{t('hc.territory_equity.worst_served')}</span>
            </div>
            <div className="space-y-1">
              {metrics?.topWorstRegions.filter(r => r.status === 'critical' || r.status === 'warning').slice(0, 3).map((region, idx) => {
                const relevantPercentage = hookScenarioInfo.isOriginView 
                  ? region.inboundPercentage 
                  : region.outboundPercentage;
                
                return (
                  <div key={idx} className="grid grid-cols-7 gap-1 text-[10px]">
                    <div className="font-medium truncate">{region.regionName}</div>
                    <div className="text-right font-semibold text-red-600">
                      {relevantPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {region.standardPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {fmtJKU(region.standardDays, region.unit)}
                    </div>
                    <div className="text-right text-gray-600">
                      {fmtJKU(region.actualDays, region.unit)}
                    </div>
                    <div className="text-right text-gray-600">
                      {region.inboundPercentage.toFixed(1)}%
                    </div>
                    <div className="text-right text-gray-600">
                      {region.outboundPercentage.toFixed(1)}%
                    </div>
                  </div>
                );
              })}
              {(!metrics?.topWorstRegions || metrics.topWorstRegions.filter(r => r.status === 'critical' || r.status === 'warning').length === 0) && (
                <div className="text-[10px] text-gray-500 text-center py-1">{t('hc.territory_equity.no_underserved_regions')}</div>
              )}
            </div>
          </div>
        </div>
            </div>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div className="bg-white rounded-lg shadow">
        <div className="border-b">
          <div className="flex">
            <button
              onClick={() => setActiveTab('city')}
              className={`px-6 py-3 font-medium transition-colors ${
                activeTab === 'city'
                  ? 'border-b-2 border-blue-600 text-blue-600'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              {t('reporting.city_analysis')}
            </button>
            <button
              onClick={() => setActiveTab('regional')}
                className={`px-6 py-3 font-medium transition-colors ${
                  activeTab === 'regional'
                    ? 'border-b-2 border-blue-600 text-blue-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {t('reporting.regional_analysis')}
            </button>
            <button
              onClick={() => setActiveTab('map')}
                className={`px-6 py-3 font-medium transition-colors flex items-center gap-2 ${
                  activeTab === 'map'
                    ? 'border-b-2 border-blue-600 text-blue-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Map className="w-4 h-4" />
                {t('reporting.geographic_view')}
            </button>
            <button
              onClick={() => setActiveTab('product')}
              className={`px-6 py-3 font-medium transition-colors ${
                activeTab === 'product'
                  ? 'border-b-2 border-blue-600 text-blue-600'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              {t('hc.territory_equity.low_profile_routes')}
            </button>
            <button
              onClick={() => setActiveTab('jk')}
              className={`px-6 py-3 font-medium transition-colors ${
                activeTab === 'jk'
                  ? 'border-b-2 border-blue-600 text-blue-600'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              {t('hc.territory_equity.jk_performance')}
            </button>
          </div>
        </div>

        <div className="p-6">
          {activeTab === 'city' && (
            <div className="space-y-6">
              {/* Treemap Visualization */}
              <div>
                <div className="flex items-center gap-2 mb-4">
                  <h3 className="text-lg font-semibold">{t('reporting.city_service_equity_treemap')}</h3>
                  <SmartTooltip content={tooltips.treemap} />
                </div>
                <TerritoryEquityTreemap 
                  data={cityData} 
                  scenarioInfo={hookScenarioInfo}
                  globalWarningThreshold={globalWarningThreshold}
                  globalCriticalThreshold={globalCriticalThreshold}
                  scenarioDescription={scenarioDescription}
                />
              </div>

              {/* Performance Trend Chart */}
              <div>
                <PerformanceTrendChart data={trendData} />
              </div>

              {/* Inbound vs Outbound Chart */}
              <div>
                <div className="flex items-center gap-2 mb-4">
                  <h3 className="text-lg font-semibold">
                    {t('reporting.inbound_vs_outbound_comparison_top_10_by_direction')}
                  </h3>
                  <SmartTooltip content={tooltips.inboundOutboundChart} />
                </div>
                <InboundOutboundChart data={cityData} scenarioDescription={scenarioDescription} />
              </div>

              {/* City Table */}
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-semibold">{t('reporting.city_equity_details')}</h3>
                    <SmartTooltip content={tooltips.cityTable} />
                  </div>
                  <button
                    onClick={handleExportCSV}
                    className="flex items-center gap-2 px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    {t('common.export_csv')}
                  </button>
                </div>
                <TerritoryEquityTable 
                  data={cityData} 
                  onCityClick={setSelectedCity} 
                  globalWarningThreshold={globalWarningThreshold}
                  globalCriticalThreshold={globalCriticalThreshold}
                  scenarioInfo={hookScenarioInfo}
                  scenarioDescription={scenarioDescription}
                  showProductBreakdown={filters.equityStatus && filters.equityStatus.length > 0}
                  equityStatusFilter={filters.equityStatus || []}
                />
              </div>
            </div>
          )}

          {activeTab === 'regional' && (
            <div className="space-y-6">
              {/* Regional Treemap - Always visible */}
              <div>
                <div className="flex items-center gap-2 mb-4">
                  <h3 className="text-lg font-semibold">{t('reporting.regional_service_equity_treemap')}</h3>
                  <SmartTooltip content={tooltips.treemap} />
                </div>
                <RegionalEquityTreemap 
                  data={regionData} 
                  scenarioInfo={hookScenarioInfo}
                  globalWarningThreshold={globalWarningThreshold}
                  globalCriticalThreshold={globalCriticalThreshold}
                  scenarioDescription={scenarioDescription}
                />
              </div>

              {/* Performance Trend Chart */}
              <div>
                <PerformanceTrendChart data={trendData} title={t('hc.territory_equity.regional_trend')} />
              </div>

              {/* Region Filter */}
              <div className="bg-white p-4 rounded-lg border border-gray-200">
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  {t('hc.territory_equity.region_filter_label')}
                </label>
                <select
                  value={filters.region || ''}
                  onChange={(e) => setFilters({ ...filters, region: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  <option value="">{t('hc.territory_equity.all_regions_treemap')}</option>
                  <GroupedOptions options={markByName(availableRegions, masterIdx.regions)} />
                </select>
              </div>

              {/* City Table - Only when region is selected */}
              {filters.region && (() => {
                const filteredCities = cityData.filter(c => c.regionName === filters.region);
                return (
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <h3 className="text-lg font-semibold">
                        {t('hc.territory_equity.cities_in_region', { region: filters.region })}
                      </h3>
                      <SmartTooltip content={t('hc.territory_equity.cities_in_region_tooltip')} />
                    </div>
                    <button
                      onClick={handleExportCSV}
                      className="flex items-center gap-2 px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
                    >
                      <Download className="w-4 h-4" />
                      {t('common.export_csv')}
                    </button>
                  </div>
                  <TerritoryEquityTable 
                    data={filteredCities}
                    onCityClick={setSelectedCity}
                    globalWarningThreshold={globalWarningThreshold}
                    globalCriticalThreshold={globalCriticalThreshold}
                    scenarioInfo={{
                      scenario: 'origin',
                      isOriginView: true,
                      isDestinationView: false,
                      isRouteView: false,
                      isGeneralView: false
                    }}
                    scenarioDescription={t('hc.territory_equity.showing_cities_in_region', { region: filters.region })}
                  />
                </div>
                );
              })()}
            </div>
          )}

          {activeTab === 'map' && (
            <div className="space-y-6">
              <div>
                <div className="mb-4">
                  <h3 className="text-lg font-semibold mb-2">{t('reporting.geographic_distribution')}</h3>
                  {/* Scenario Description */}
                  <div className="mb-3 px-4 py-3 bg-blue-50 border border-blue-100 rounded-lg">
                    <p className="text-sm text-blue-800">{scenarioDescription}</p>
                  </div>
                  <p className="text-sm text-gray-600">
                    {t('reporting.map_interactive_description')}
                  </p>
                </div>
                <TerritoryEquityMap data={cityData} />
              </div>
            </div>
          )}

          {activeTab === 'product' && (
            <div className="space-y-6">
              <div>
                <div className="mb-4">
                  <h3 className="text-lg font-semibold mb-2">{t('hc.territory_equity.low_profile_routes')}</h3>
                  <p className="text-sm text-gray-600">
                    {t('hc.territory_equity.low_profile_desc')}
                  </p>
                </div>
                <ProductAnalysisTable 
                  routeData={routeData}
                  shipments={shipments}
                  globalWarningThreshold={globalWarningThreshold}
                  globalCriticalThreshold={globalCriticalThreshold}
                />
              </div>
            </div>
          )}

          {activeTab === 'jk' && (
            <div className="space-y-6">
              {/* Distribution Analysis */}
              <div>
                <div className="mb-4">
                  <h3 className="text-lg font-semibold mb-2">{t('hc.territory_equity.distribution_analysis')}</h3>
                  <p className="text-sm text-gray-600">
                    {t('hc.territory_equity.distribution_desc')}
                  </p>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
                  {/* Left: Performance Distribution */}
                  <div className="bg-white p-6 rounded-lg border border-gray-200">
                    <h4 className="text-md font-semibold mb-4">{t('hc.territory_equity.performance_distribution')}</h4>
                    {hasHoursRoutes && hasDaysRoutes && (
                      <div role="group" className="inline-flex mb-3">
                        {(['hours', 'days'] as TimeUnit[]).map(u => (
                          <button
                            key={u}
                            type="button"
                            aria-pressed={chartUnit === u}
                            onClick={() => setChartUnitChoice(u)}
                            className={`px-3 py-1 text-xs font-medium border border-gray-300 first:rounded-l-md last:rounded-r-md ${chartUnit === u ? 'bg-blue-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
                          >
                            {u === 'hours' ? t('common.unit_hours') : t('common.unit_days')}
                          </button>
                        ))}
                      </div>
                    )}
                    <PerformanceDistributionChart
                      routeData={chartRoutes}
                      unit={chartUnit}
                      axisLabel={chartAxisLabel}
                      carrierFilter={effectiveFilters.carrier}
                      productFilter={effectiveFilters.product}
                    />
                  </div>

                  {/* Right: Cumulative Distribution with toggle */}
                  <div className="bg-white p-6 rounded-lg border border-gray-200">
                    <div className="flex items-center justify-between mb-4">
                      <h4 className="text-md font-semibold">{t('hc.territory_equity.cumulative_distribution')}</h4>
                      <div className="flex gap-2">
                        <button
                          onClick={() => setCumulativeView('chart')}
                          className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors ${
                            cumulativeView === 'chart'
                              ? 'bg-blue-600 text-white'
                              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                          }`}
                        >
                          {t('hc.territory_equity.chart')}
                        </button>
                        <button
                          onClick={() => setCumulativeView('table')}
                          className={`px-3 py-1.5 text-sm font-medium rounded-lg transition-colors ${
                            cumulativeView === 'table'
                              ? 'bg-blue-600 text-white'
                              : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                          }`}
                        >
                          {t('hc.territory_equity.table')}
                        </button>
                      </div>
                    </div>
                    {cumulativeView === 'chart' ? (
                      <CumulativeDistributionChart routes={chartRoutes} unit={chartUnit} axisLabel={chartAxisLabel} />
                    ) : (
                      <CumulativeDistributionTable routes={chartRoutes} unit={chartUnit} />
                    )}
                  </div>
                </div>

                {/* Route Performance Table */}
                <div className="bg-white p-6 rounded-lg border border-gray-200">
                  <div className="mb-4">
                    <h4 className="text-md font-semibold mb-2">{t('hc.territory_equity.route_performance')}</h4>
                    <p className="text-sm text-gray-600">
                      {t('hc.territory_equity.route_performance_desc')}
                    </p>
                  </div>
                  <ProductAnalysisTable 
                    routeData={routeData}
                    shipments={shipments}
                    globalWarningThreshold={globalWarningThreshold}
                    globalCriticalThreshold={globalCriticalThreshold}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* City Detail Modal */}
      {selectedCity && (
        <CityDetailModal
          city={selectedCity}
          onClose={() => setSelectedCity(null)}
        />
      )}

      {/* Region Detail Modal */}
      {selectedRegion && (
        <RegionDetailModal
          region={selectedRegion}
          onClose={() => setSelectedRegion(null)}
        />
      )}
    </div>
  );
}
