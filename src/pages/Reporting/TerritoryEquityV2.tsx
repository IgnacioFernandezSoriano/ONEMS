import { applySourceFilter } from '@/lib/e2eCalculations';
import React, { useState, useMemo } from 'react';
import { useEffectiveAccountId } from '@/hooks/useEffectiveAccountId';
import { supabase } from '@/lib/supabase';
import { useTerritoryEquityDataV2 as useTerritoryEquityData } from '@/hooks/reporting/useTerritoryEquityDataV2';
import { TerritoryEquityTable } from '@/components/reporting/TerritoryEquityTable';
import { RegionalEquityTable } from '@/components/reporting/RegionalEquityTable';
import { InboundOutboundChart } from '@/components/reporting/InboundOutboundChart';
import { RegionalEquityChart } from '@/components/reporting/RegionalEquityChart';
import { CityDetailModal } from '@/components/reporting/CityDetailModal';
import { RegionDetailModal } from '@/components/reporting/RegionDetailModal';
import { TerritoryEquityFilters } from '@/components/reporting/TerritoryEquityFilters';
import { TerritoryEquityTreemap } from '@/components/reporting/TerritoryEquityTreemap';
import { TerritoryEquityMap } from '@/components/reporting/TerritoryEquityMap';
import { useEquityAuditExport } from '@/hooks/reporting/useEquityAuditExport';
import { tooltips } from '@/components/reporting/TerritoryEquityTooltips';
import { Info, Download, Users, Award, FileText, Map as MapIcon } from 'lucide-react';
import { SmartTooltip } from '@/components/common/SmartTooltip';
import type { CityEquityData, RegionEquityData, TerritoryEquityFilters as Filters } from '@/types/reporting';

import { useTranslation } from '@/hooks/useTranslation';
import { useAccount } from '@/contexts/AccountContext';
import { useTimeUnit } from '@/hooks/useTimeUnit';
import { TimeUnitToggle } from '@/components/common/TimeUnitToggle';
import { startOfDayInTz, endOfDayInTz } from '@/lib/dateUtils';
import { formatInTz, toUnit, unitSuffix } from '@/lib/accountTime';
import type { TimeUnit } from '@/lib/accountTime';
import { aggregateJK, convertUnit, formatJK } from '@/lib/transitMeasure';

import { PerformanceDistributionChartV2 } from '@/components/reporting/PerformanceDistributionChartV2';
import { CumulativeDistributionChartV2 } from '@/components/reporting/CumulativeDistributionChartV2';
import { RoutePerformanceTableV2 } from '@/components/reporting/RoutePerformanceTableV2';
import { KPICard } from '@/components/reporting/KPICard';
import { Package, Clock, CheckCircle, AlertTriangle as AlertTriangleIcon, TrendingUp } from 'lucide-react';
export default function TerritoryEquity() {
  const { t } = useTranslation();
  const effectiveAccountId = useEffectiveAccountId();
  const { accountTimezone } = useAccount();
  const { unit: displayUnit } = useTimeUnit();
  // Unidad de las graficas de distribucion (solo si hay rutas en horas Y en dias se puede elegir)
  const [chartUnitChoice, setChartUnitChoice] = useState<TimeUnit | null>(null);
  // J+K en su unidad (sin unidad = horas, regla de medida): CSV en la unidad del selector; pantalla con formatJK
  const jkCsv = (v: number, u?: TimeUnit) => toUnit(convertUnit(v, u ?? 'hours', 'hours'), displayUnit).toFixed(1);
  const fmtJKU = (v: number, u?: TimeUnit) => formatJK(v, u ?? 'hours', displayUnit);
  const [activeTab, setActiveTab] = useState<'city' | 'regional' | 'map' | 'jk-performance'>('city');
  const [selectedCity, setSelectedCity] = useState<CityEquityData | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<RegionEquityData | null>(null);
  const [filters, setFilters] = useState<Filters>({
    startDate: '',
    endDate: '',
    carrier: '',
    product: '',
    originCity: '',
    destinationCity: '',
    region: '',
    direction: undefined,
    equityStatus: [],
  });

  const { 
    cityData, 
    regionData, 
    metrics, 
    routeData,
    loading, 
    error, 
    globalWarningThreshold, 
    globalCriticalThreshold,
    scenarioDescription,
    scenarioInfo: hookScenarioInfo,
    populationWeightedCitizensAffected
  } = useTerritoryEquityData(
    effectiveAccountId || undefined,
    filters
  );

  const { generateMarkdownReport, downloadMarkdown } = useEquityAuditExport();

  // Calculate J+K Performance metrics from routeData
  const jkMetrics = useMemo(() => {
    if (!routeData || routeData.length === 0) return null;
    
    const totalSamples = routeData.reduce((sum, r) => sum + r.totalShipments, 0);
    const totalCompliant = routeData.reduce((sum, r) => sum + (r.totalShipments * r.actualPercentage / 100), 0);
    // Media ponderada de J+K en la unidad comun de las rutas (horas si mezclan)
    const jkAgg = aggregateJK(routeData.map(r => ({
      unit: r.unit as TimeUnit,
      jkStandard: r.jkStandard,
      jkActual: r.jkActual,
      totalSamples: r.totalShipments,
    })));
    const onTimePercentage = totalSamples > 0 ? (totalCompliant / totalSamples) * 100 : 0;

    return {
      totalSamples,
      unit: jkAgg.unit,
      avgJKStandard: jkAgg.jkStandard,
      avgJKActual: jkAgg.jkActual,
      onTimePercentage,
    };
  }, [routeData]);


  // Adapt routeData for V2 components
  const adaptedRouteData = useMemo(() => {
    if (!routeData) return [];
    const adapted = routeData.map(r => ({
      routeKey: `${r.origin}|${r.destination}|${r.carrier}|${r.product}`,
      origin: r.origin,
      destination: r.destination,
      originCity: r.origin,
      destinationCity: r.destination,
      carrier: r.carrier,
      product: r.product,
      totalSamples: r.totalShipments,
      totalShipments: r.totalShipments,
      unit: r.unit as TimeUnit, // unidad del estandar de la ruta
      jkStandard: r.jkStandard,
      standardDays: r.jkStandard,
      jkActual: r.jkActual,
      actualDays: r.jkActual,
      actualPercentage: r.actualPercentage,
      onTimeSamples: Math.round(r.totalShipments * r.actualPercentage / 100),
      beforeStandardSamples: 0,
      afterStandardSamples: Math.round(r.totalShipments * (100 - r.actualPercentage) / 100),
      onTimePercentage: r.actualPercentage,
      deviation: r.jkActual - r.jkStandard, // desviacion de J+K (en la unidad de la ruta)
      standardPercentage: r.standardPercentage,
      status: r.status,
      distribution: r.distribution as Map<number, number>,
      warningThreshold: globalWarningThreshold,
      criticalThreshold: globalCriticalThreshold,
    }));
    return adapted;
  }, [routeData, globalWarningThreshold, globalCriticalThreshold]);

  // Graficas de distribucion: una sola unidad a la vez (cubetas de 1 h o de 1 dia)
  const hasHoursRoutes = adaptedRouteData.some(r => r.unit === 'hours');
  const hasDaysRoutes = adaptedRouteData.some(r => r.unit === 'days');
  const chartUnit: TimeUnit = chartUnitChoice && (chartUnitChoice === 'hours' ? hasHoursRoutes : hasDaysRoutes)
    ? chartUnitChoice
    : (hasDaysRoutes && !hasHoursRoutes ? 'days' : 'hours');
  const chartRoutes = adaptedRouteData.filter(r => r.unit === chartUnit);
  const chartAxisLabel = chartUnit === 'hours' ? t('common.unit_hours') : t('common.unit_days');
  const jkMaxDays = chartRoutes.length === 0
    ? 10
    : Math.ceil(Math.max(...chartRoutes.map(r => Math.max(
        r.jkStandard,
        r.jkActual,
        ...Array.from(r.distribution.keys()),
      )))) + 2;

  // Use scenarioInfo from the hook (hookScenarioInfo)
  const scenarioInfo = hookScenarioInfo;

  // Switch to city tab when city filters are applied (regional tab should be hidden)
  React.useEffect(() => {
    if ((filters.originCity || filters.destinationCity) && activeTab === 'regional') {
      setActiveTab('city');
    }
  }, [filters.originCity, filters.destinationCity, activeTab]);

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

  const handleExportRawSamples = async () => {
    if (!effectiveAccountId) return;

    try {
      // Build query
      let query = supabase
        .from('one_db')
        .select(`
          id,
          tag_id,
          sent_at,
          received_at,
          origin_city_name,
          destination_city_name,
          carrier_name,
          product_name,
          business_transit_days,
          business_transit_hours,
          on_time_delivery,
          created_at
        `)
        .eq('account_id', effectiveAccountId);
      query = applySourceFilter(query, filters.source ?? '');

      // Apply filters (mismos criterios que el hook: nombres y sent_at)
      if (filters.startDate) {
        query = query.gte('sent_at', startOfDayInTz(filters.startDate.slice(0, 10), accountTimezone));
      }
      if (filters.endDate) {
        query = query.lte('sent_at', endOfDayInTz(filters.endDate.slice(0, 10), accountTimezone));
      }
      if (filters.carrier) {
        query = query.eq('carrier_name', filters.carrier);
      }
      if (filters.product) {
        query = query.eq('product_name', filters.product);
      }
      if (filters.originCity) {
        query = query.eq('origin_city_name', filters.originCity);
      }
      if (filters.destinationCity) {
        query = query.eq('destination_city_name', filters.destinationCity);
      }

      const { data, error } = await query;

      if (error) throw error;
      if (!data || data.length === 0) {
        alert(t('hc.territory_equity_v2.no_samples_found'));
        return;
      }

      // Convert to CSV
      const headers = [
        'ID',
        'Tag',
        'Posted At',
        'Received At',
        'Origin City',
        'Destination City',
        'Operator',
        'Product',
        'Business Transit Days',
        `Business time (${unitSuffix(displayUnit)})`,
        'On Time',
        'Created At',
      ];

      const rows = data.map(row => [
        row.id,
        row.tag_id,
        formatInTz(row.sent_at, accountTimezone),
        formatInTz(row.received_at, accountTimezone),
        row.origin_city_name,
        row.destination_city_name,
        row.carrier_name,
        row.product_name,
        row.business_transit_days ?? '',
        row.business_transit_hours != null
          ? toUnit(Number(row.business_transit_hours), displayUnit).toFixed(displayUnit === 'hours' ? 1 : 2)
          : '',
        row.on_time_delivery == null ? '' : row.on_time_delivery ? 'Yes' : 'No',
        formatInTz(row.created_at, accountTimezone),
      ]);

      const csv = [headers, ...rows].map(row => row.join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `one-db-samples-${new Date().toISOString().split('T')[0]}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Error exporting raw samples:', err);
      alert(t('hc.territory_equity_v2.export_raw_failed'));
    }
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

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-lg text-gray-600">{t('hc.territory_equity_v2.loading')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-lg text-red-600">{t('hc.territory_equity_v2.error_loading', { message: error.message })}</div>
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
                ? t('hc.territory_equity_v2.title_route', { origin: scenarioInfo.originCityName, destination: scenarioInfo.destinationCityName })
                : scenarioInfo.isOriginView
                ? t('hc.territory_equity_v2.title_outbound', { city: scenarioInfo.originCityName })
                : scenarioInfo.isDestinationView
                ? t('hc.territory_equity_v2.title_inbound', { city: scenarioInfo.destinationCityName })
                : t('reporting.territory_equity_report')}
            </h1>
            <TimeUnitToggle />
          </div>
          <p className="text-gray-600 mt-1">
            {scenarioInfo.isRouteView
              ? t('hc.territory_equity_v2.sub_route', { origin: scenarioInfo.originCityName, destination: scenarioInfo.destinationCityName })
              : scenarioInfo.isOriginView
              ? t('hc.territory_equity_v2.sub_outbound', { city: scenarioInfo.originCityName })
              : scenarioInfo.isDestinationView
              ? t('hc.territory_equity_v2.sub_inbound', { city: scenarioInfo.destinationCityName })
              : t('reporting.analyze_service_equity_across_cities_and_regions')}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={handleExportRawSamples}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
            title={t('hc.territory_equity_v2.export_raw_title')}
          >
            <Download className="w-4 h-4" />
            {t('hc.territory_equity_v2.export_raw')}
          </button>
          <button
            onClick={handleExportAuditReport}
            className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors"
          >
            <FileText className="w-4 h-4" />
            {t('reporting.export_audit_report')}
          </button>
        </div>
      </div>

      {/* Filters */}
      <TerritoryEquityFilters
        filters={filters}
        onChange={setFilters}
        onReset={() => setFilters({
          startDate: '',
          endDate: '',
          carrier: '',
          product: '',
          originCity: '',
          destinationCity: '',
          region: '',
          direction: undefined,
          equityStatus: [],
        })}
      />

      {/* KPIs */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* KPI 1: Service Equity Index */}
        {scenarioInfo.isGeneralView && (
        <div className="bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium text-gray-600">{t('reporting.service_equity_index')}</h3>
            <SmartTooltip content={tooltips.serviceEquityIndex} />
          </div>
          <div className="text-3xl font-bold text-gray-900">
            {metrics?.serviceEquityIndex.toFixed(1) || '0.0'}
          </div>
          <div className="flex items-center gap-1 mt-1">
            <TrendingUp className="w-4 h-4 text-gray-500" />
            <span className="text-sm text-gray-500">{t('reporting.population_weighted')}</span>
          </div>
        </div>
        )}

        {/* KPI 2: Population-Weighted Compliance */}
        <div className="bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium text-gray-600">
              {scenarioInfo.isRouteView ? t('hc.territory_equity_v2.route_compliance') : t('reporting.population_weighted_compliance')}
            </h3>
            <SmartTooltip content={tooltips.populationWeightedCompliance} />
          </div>
          <div className="text-3xl font-bold text-gray-900">
            {metrics?.populationWeightedCompliance.toFixed(1) || '0.0'}%
          </div>
          <div className="flex items-center gap-1 mt-1">
            <Users className="w-4 h-4 text-gray-500" />
            <span className="text-sm text-gray-500">
              {t('reporting.citizens_count', { count: populationWeightedCitizensAffected?.toLocaleString() || '0' })}
            </span>
          </div>
        </div>

        {/* KPI 3: Underserved Cities */}
        {scenarioInfo.isGeneralView && (
        <div className="bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium text-gray-600">{t('reporting.underserved_cities')}</h3>
            <SmartTooltip content={tooltips.underservedCities} />
          </div>
          <div className="text-3xl font-bold text-red-600">
            {metrics?.underservedCitiesCount || 0}
          </div>
          <div className="flex items-center gap-1 mt-1">
            <AlertTriangleIcon className="w-4 h-4 text-red-500" />
            <span className="text-sm text-gray-500">
              {t('reporting.of_cities', { count: metrics?.totalCities || 0 })}
            </span>
          </div>
        </div>
        )}

        {/* KPI 5: Citizens Affected (moved here to be next to Underserved Cities) */}
        {scenarioInfo.isGeneralView && (
        <div className="bg-white rounded-lg shadow p-6">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-sm font-medium text-gray-600">{t('reporting.citizens_affected')}</h3>
            <SmartTooltip content={tooltips.citizensAffected} />
          </div>
          <div className="text-3xl font-bold text-red-600">
            {metrics?.citizensAffected.toLocaleString() || '0'}
          </div>
          <div className="flex items-center gap-1 mt-1">
            <Users className="w-4 h-4 text-red-500" />
            <span className="text-sm text-gray-500">{t('reporting.in_critical_cities')}</span>
          </div>
        </div>
        )}

        {/* KPI 4: Top 3 Best Served Cities */}
        {!scenarioInfo.isRouteView && (
        <div className="bg-white rounded-lg shadow p-6 col-span-1 md:col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-medium text-gray-600 flex items-center gap-2">
              <Award className="w-4 h-4 text-green-600" />
              {t('reporting.top_3_best_served_cities')}
            </h3>
            <SmartTooltip content={tooltips.topBestServed} />
          </div>
          <div className="space-y-2">
            <div className="grid grid-cols-7 gap-1 text-xs font-medium text-gray-500 border-b pb-1">
              <div>{t('topology.city')}</div>
              <div className="text-right">{t('reporting.compliant_abbr')}</div>
              <div className="text-right">{t('reporting.std_abbr')}</div>
              <div className="text-right">{t('reporting.jk_std')}</div>
              <div className="text-right">{t('reporting.jk_actual')}</div>
              <div className="text-right">{t('reporting.inbound_abbr')}</div>
              <div className="text-right">{t('reporting.outbound_abbr')}</div>            </div>
            {metrics?.topBestCities.slice(0, 3).map((city, idx) => (
              <div key={idx} className="grid grid-cols-7 gap-1 text-xs">
                <div className="font-medium truncate">{city.cityName}</div>
                <div className="text-right font-semibold text-green-600">
                  {city.actualPercentage.toFixed(1)}%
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
            ))}
            {(!metrics?.topBestCities || metrics.topBestCities.length === 0) && (
              <div className="text-sm text-gray-500 text-center py-2">{t('hc.territory_equity_v2.no_data')}</div>
            )}
          </div>
        </div>
        )}

        {/* KPI 6: Top 3 Worst Served Cities */}
        {!scenarioInfo.isRouteView && (
        <div className="bg-white rounded-lg shadow p-6 col-span-1 md:col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-medium text-gray-600 flex items-center gap-2">
              <AlertTriangleIcon className="w-4 h-4 text-red-600" />
              {t('reporting.top_3_worst_served_cities')}
            </h3>
            <SmartTooltip content={tooltips.topWorstServed} />
          </div>
          <div className="space-y-2">
            <div className="grid grid-cols-7 gap-1 text-xs font-medium text-gray-500 border-b pb-1">
              <div>{t('topology.city')}</div>
              <div className="text-right">{t('reporting.compliant_abbr')}</div>
              <div className="text-right">{t('reporting.std_abbr')}</div>
              <div className="text-right">{t('reporting.jk_std')}</div>
              <div className="text-right">{t('reporting.jk_actual')}</div>
              <div className="text-right">{t('reporting.inbound_abbr')}</div>
              <div className="text-right">{t('reporting.outbound_abbr')}</div>
            </div>
            {metrics?.topWorstCities.filter(c => c.status === 'critical' || c.status === 'warning').slice(0, 3).map((city, idx) => (
              <div key={idx} className="grid grid-cols-7 gap-1 text-xs">
                <div className="font-medium truncate">{city.cityName}</div>
                <div className="text-right font-semibold text-red-600">
                  {city.actualPercentage.toFixed(1)}%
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
            ))}
            {(!metrics?.topWorstCities || metrics.topWorstCities.filter(c => c.status === 'critical' || c.status === 'warning').length === 0) && (
              <div className="text-sm text-gray-500 text-center py-2">{t('reporting.no_underserved_cities')}</div>
            )}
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
            {!filters.originCity && !filters.destinationCity && (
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
            )}
            <button
              onClick={() => setActiveTab('map')}
                className={`px-6 py-3 font-medium transition-colors flex items-center gap-2 ${
                  activeTab === 'map'
                    ? 'border-b-2 border-blue-600 text-blue-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <MapIcon className="w-4 h-4" />
                {t('reporting.geographic_view')}
            </button>
            <button
              onClick={() => setActiveTab('jk-performance')}
                className={`px-6 py-3 font-medium transition-colors flex items-center gap-2 ${
                  activeTab === 'jk-performance'
                    ? 'border-b-2 border-blue-600 text-blue-600'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <TrendingUp className="w-4 h-4" />
                {t('hc.territory_equity_v2.jk_performance')}
            </button>
          </div>
        </div>

        <div className="p-6">
          {activeTab === 'city' && (
            <div className="space-y-6">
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
                />
              </div>
            </div>
          )}

          {activeTab === 'regional' && (
            <div className="space-y-6">
              {/* Regional Chart */}
              <div>
                <div className="flex items-center gap-2 mb-4">
                  <h3 className="text-lg font-semibold">{t('reporting.regional_equity_comparison')}</h3>
                  <SmartTooltip content={tooltips.regionalChart} />
                </div>
                <RegionalEquityChart data={regionData} />
              </div>

              {/* Regional Table */}
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-semibold">{t('reporting.regional_equity_details')}</h3>
                    <SmartTooltip content={tooltips.regionalTable} />
                  </div>
                  <button
                    onClick={handleExportRegionalCSV}
                    className="flex items-center gap-2 px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    {t('common.export_csv')}
                  </button>
                </div>
                <RegionalEquityTable 
                  data={regionData} 
                  onRegionClick={setSelectedRegion} 
                  globalWarningThreshold={globalWarningThreshold}
                  globalCriticalThreshold={globalCriticalThreshold}
                  scenarioInfo={hookScenarioInfo}
                  scenarioDescription={scenarioDescription}
                />
              </div>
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

          {activeTab === 'jk-performance' && (
            <div className="space-y-6">
              {loading ? (
                <div className="flex items-center justify-center h-64">
                  <div className="text-gray-500">{t('hc.territory_equity_v2.loading_jk')}</div>
                </div>
              ) : error ? (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                  <p className="text-red-800">{t('hc.territory_equity_v2.error_loading_jk')}</p>
                </div>
              ) : (
                <>
                  {/* KPI Cards */}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    <KPICard
                      title={t('hc.territory_equity_v2.kpi_total_samples')}
                      value={jkMetrics?.totalSamples?.toLocaleString() || '0'}
                      icon={Package}
                      trend="neutral"
                      trendValue=""
                      color="blue"
                    />
                    <KPICard
                      title={t('hc.territory_equity_v2.kpi_avg_actual')}
                      value={jkMetrics ? fmtJKU(jkMetrics.avgJKActual, jkMetrics.unit) : '-'}
                      icon={Clock}
                      trend="neutral"
                      trendValue=""
                      color="indigo"
                    />
                    <KPICard
                      title={t('hc.territory_equity_v2.kpi_avg_standard')}
                      value={jkMetrics ? fmtJKU(jkMetrics.avgJKStandard, jkMetrics.unit) : '-'}
                      icon={Clock}
                      trend="neutral"
                      trendValue=""
                      color="purple"
                    />
                    <KPICard
                      title={t('hc.territory_equity_v2.kpi_ontime')}
                      value={`${jkMetrics?.onTimePercentage?.toFixed(1) || '0'}%`}
                      icon={CheckCircle}
                      trend={(jkMetrics?.onTimePercentage ?? 0) >= 85 ? 'up' : (jkMetrics?.onTimePercentage ?? 0) >= 75 ? 'neutral' : 'down'}
                      trendValue=""
                      color={(jkMetrics?.onTimePercentage ?? 0) >= 85 ? 'green' : (jkMetrics?.onTimePercentage ?? 0) >= 75 ? 'amber' : 'red'}
                    />
                  </div>

                  {/* Performance Distribution Chart */}
                  <div className="bg-white rounded-lg border p-6">
                    <h3 className="text-lg font-semibold mb-4">{t('hc.territory_equity_v2.perf_distribution')}</h3>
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
                    <PerformanceDistributionChartV2
                      routeData={chartRoutes}
                      maxDays={jkMaxDays}
                      unit={chartUnit}
                      axisLabel={chartAxisLabel}
                      carrierFilter={filters.carrier}
                      productFilter={filters.product}
                    />
                  </div>

                  {/* Cumulative Distribution Chart */}
                  <div className="bg-white rounded-lg border p-6">
                    <h3 className="text-lg font-semibold mb-4">{t('hc.territory_equity_v2.cum_distribution')}</h3>
                    <CumulativeDistributionChartV2
                      routes={chartRoutes}
                      maxDays={jkMaxDays}
                      unit={chartUnit}
                      axisLabel={chartAxisLabel}
                    />
                  </div>

                  {/* Route Performance Table */}
                  <div className="bg-white rounded-lg border p-6">
                    <h3 className="text-lg font-semibold mb-4">{t('hc.territory_equity_v2.route_performance')}</h3>
                    <RoutePerformanceTableV2
                      data={adaptedRouteData}
                    />
                  </div>
                </>
              )}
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
