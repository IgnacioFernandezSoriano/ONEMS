import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine, Cell, Legend } from 'recharts';
import type { TimeUnit } from '@/lib/accountTime';
import { unitSuffix } from '@/lib/accountTime';
import { useMemo } from 'react';
import { formatNumber } from '@/lib/formatNumber';
import { useTranslation } from '@/hooks/useTranslation';
import { useTimeUnit } from '@/hooks/useTimeUnit';
import { routesInDisplayUnit } from '@/lib/transitMeasure';

interface RouteDistribution {
  origin: string;
  destination: string;
  carrier: string;
  product: string;
  standardDays: number;
  standardPercentage: number; // target percentage (e.g., 85%)
  distribution: Map<number, number>; // day -> count
  totalShipments: number;
}

interface CumulativeDistributionChartProps {
  unit?: TimeUnit; // unidad de las cubetas de la distribucion (por defecto dias)
  axisLabel?: string; // etiqueta del eje X
  routes: RouteDistribution[];
}

export function CumulativeDistributionChart({ routes: rawRoutes, unit: routeUnit = 'days', axisLabel: rawAxisLabel }: CumulativeDistributionChartProps) {
  const { t } = useTranslation();
  const { unit: displayUnit } = useTimeUnit();
  // El selector Horas/Dias de los filtros manda tambien en la escala horizontal
  const { routes, unit, converted } = useMemo(
    () => routesInDisplayUnit(rawRoutes || [], routeUnit, displayUnit, 'standardDays'),
    [rawRoutes, routeUnit, displayUnit],
  );
  const axisLabel = converted ? t('common.unit_days') : rawAxisLabel;
  const { chartData, standardDay, standardPercentage, totalItems } = useMemo(() => {
    if (!routes || routes.length === 0) {
      return { chartData: [], standardDay: 0, standardPercentage: 85, totalItems: 0 };
    }

    // Calculate aggregated distribution
    const aggregatedDistribution = new Map<number, number>();
    let totalSamples = 0;
    let stdWeight = 0;
    let avgStandard = 0;
    let avgStandardPercentage = 0;

    routes.forEach(route => {
      route.distribution.forEach((count, day) => {
        aggregatedDistribution.set(day, (aggregatedDistribution.get(day) || 0) + count);
        totalSamples += count;
      });
      // Estandar unico del bloque: media ponderada por items, sin las rutas que no tienen estandar
      // (antes contaban como estandar 0 y hundian la media)
      if (route.standardDays > 0 && route.totalShipments > 0) {
        stdWeight += route.totalShipments;
        avgStandard += route.standardDays * route.totalShipments;
        avgStandardPercentage += route.standardPercentage * route.totalShipments;
      }
    });

    avgStandard = stdWeight > 0 ? avgStandard / stdWeight : 0;
    avgStandardPercentage = stdWeight > 0 ? avgStandardPercentage / stdWeight : 85;

    // Build cumulative chart data
    const maxDisplayDays = Math.max(...Array.from(aggregatedDistribution.keys()), 10);
    const maxDisplayDaysLimit = Math.min(maxDisplayDays, unit === 'hours' ? 120 : 20);
    
    // Find first day with data
    let minDayWithData = maxDisplayDaysLimit;
    for (let day = 0; day <= maxDisplayDaysLimit; day++) {
      const count = aggregatedDistribution.get(day) || 0;
      if (count > 0) {
        minDayWithData = day;
        break;
      }
    }
    
    const data: any[] = [];
    let cumulativeCount = 0;

    for (let day = minDayWithData; day <= maxDisplayDaysLimit; day++) {
      const count = aggregatedDistribution.get(day) || 0;
      cumulativeCount += count;
      const cumulativePercentage = totalSamples > 0 ? (cumulativeCount / totalSamples) * 100 : 0;

      data.push({
        day,
        dayLabel: `${day}${unitSuffix(unit)}`,
        count,
        cumulativeCount,
        cumulativePercentage,
        isBeforeOrAtStandard: day <= Math.round(avgStandard),
      });

      // Stop when we reach 100%
      if (cumulativePercentage >= 99.9) break;
    }

    return {
      chartData: data,
      standardDay: Math.round(avgStandard),
      standardPercentage: avgStandardPercentage,
      totalItems: totalSamples,
    };
  }, [routes, unit]);

  if (chartData.length === 0) {
    return (
      <div className="h-80 flex items-center justify-center text-gray-400">
        {t('hc.cumulative_distribution_chart.no_data')}
      </div>
    );
  }

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="bg-white border border-gray-200 rounded-lg shadow-lg p-3">
          <p className="font-semibold text-gray-900 mb-1">{data.dayLabel}</p>
          <div className="text-sm text-gray-600">
            {t('hc.cumulative_distribution_chart.items_in_bar')} <span className="font-medium text-gray-900">{data.count.toLocaleString()}</span>
          </div>
          <div className="text-sm text-gray-600">
            {t('hc.cumulative_distribution_chart.cumulative')} <span className="font-medium text-gray-900">{data.cumulativeCount.toLocaleString()} / {totalItems.toLocaleString()} ({formatNumber(data.cumulativePercentage)}%)</span>
          </div>
          {data.day === standardDay && (
            <div className="mt-1 text-xs text-green-600 font-medium">
              {t('hc.cumulative_distribution_chart.jk_standard')}
            </div>
          )}
        </div>
      );
    }
    return null;
  };

  // Calculate chart width based on number of bars
  const chartWidth = Math.max(400, Math.min(800, chartData.length * 80 + 150));

  return (
    <div className="w-full h-80 flex justify-center">
      <div style={{ width: chartWidth, height: '100%' }}>
        <BarChart
          width={chartWidth}
          height={320}
          data={chartData}
          margin={{ top: 20, right: 30, left: 60, bottom: 20 }}
          barSize={40}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
          <XAxis 
            dataKey="dayLabel" 
            tick={{ fontSize: 12, fill: '#6b7280' }}
            label={{ 
              value: axisLabel ?? t('hc.cumulative_distribution_chart.transit_days_jk'), 
              position: 'insideBottom', 
              offset: -15, 
              style: { fontSize: 13, fill: '#374151', fontWeight: 500 } 
            }}
            height={60}
          />
          <YAxis 
            tick={{ fontSize: 12, fill: '#6b7280' }}
            domain={[0, 100]}
            label={{ 
              value: t('hc.cumulative_distribution_chart.cumulative_pct'), 
              angle: -90, 
              position: 'insideLeft', 
              style: { fontSize: 13, fill: '#374151', fontWeight: 500 } 
            }}
          />
          <Tooltip content={<CustomTooltip />} />

          
          {/* Reference line for standard percentage */}
          <ReferenceLine 
            y={standardPercentage} 
            stroke="#3b82f6" 
            strokeDasharray="5 5" 
            strokeWidth={2}
            label={{ 
              value: t('hc.cumulative_distribution_chart.target_label', { pct: standardPercentage.toFixed(0) }), 
              position: 'right',
              fill: '#3b82f6',
              fontSize: 11,
              fontWeight: 600,
            }}
          />

          {/* Reference line for standard day */}
          <ReferenceLine 
            x={`${standardDay}${unitSuffix(unit)}`} 
            stroke="#10b981" 
            strokeWidth={2}
            label={{ 
              value: t('hc.cumulative_distribution_chart.std_label', { days: `${standardDay}${unitSuffix(unit)}` }), 
              position: 'top',
              fill: '#10b981',
              fontSize: 11,
              fontWeight: 600,
            }}
          />

          <Bar dataKey="cumulativePercentage" radius={[4, 4, 0, 0]} barSize={40}>
            {chartData.map((entry, index) => (
              <Cell 
                key={`cell-${index}`} 
                fill={entry.day === standardDay ? '#3b82f6' : (entry.isBeforeOrAtStandard ? '#10b981' : '#ef4444')} 
              />
            ))}
          </Bar>
        </BarChart>
      </div>
      <div className="text-xs text-gray-500 text-center mt-1">
        {t('hc.cumulative_distribution_chart.total_items', { n: totalItems.toLocaleString() })}
      </div>
    </div>
  );
}
