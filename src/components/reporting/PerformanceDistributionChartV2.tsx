import { ComposedChart, Bar, Cell, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts';
import type { TimeUnit } from '@/lib/accountTime';
import { unitSuffix } from '@/lib/accountTime';
import { formatNumber } from '@/lib/formatNumber';
import { useTranslation } from '@/hooks/useTranslation';
import { useTimeUnit } from '@/hooks/useTimeUnit';
import { routesInDisplayUnit } from '@/lib/transitMeasure';

interface JKRouteData {
  originCity: string;
  destinationCity: string;
  carrier: string;
  product: string;
  totalSamples: number;
  jkStandard: number;
  jkActual: number;
  onTimeSamples: number;
  beforeStandardSamples: number;
  afterStandardSamples: number;
  onTimePercentage: number;
  deviation: number;
  standardPercentage: number;
  status: 'compliant' | 'warning' | 'critical';
  routeKey: string;
  distribution: Map<number, number>; // day -> count
}

interface PerformanceDistributionChartV2Props {
  unit?: TimeUnit; // unidad de las cubetas de la distribucion (por defecto dias)
  axisLabel?: string; // etiqueta del eje X
  routeData: JKRouteData[];
  maxDays: number;
  carrierFilter?: string;
  productFilter?: string;
}

const GREEN = '#10b981';
const RED = '#ef4444';

/**
 * Distribucion del bloque filtrado como UNA sola grafica: todas las rutas se suman en un unico histograma
 * (items por hora/dia de transito) con su curva de % acumulado. La referencia es un unico estandar: la media
 * de los estandares de las rutas, ponderada por su numero de items (igual el % objetivo). Barras verdes hasta
 * ese estandar y rojas despues; lineas verticales en el estandar y donde el bloque alcanza el % objetivo.
 */
export function PerformanceDistributionChartV2({ routeData: rawRouteData, unit: routeUnit = 'days', axisLabel: rawAxisLabel }: PerformanceDistributionChartV2Props) {
  const { t } = useTranslation();
  const { unit: displayUnit } = useTimeUnit();
  // El selector Horas/Dias de los filtros manda tambien en la escala horizontal
  const { routes: routeData, unit, converted } = routesInDisplayUnit(rawRouteData || [], routeUnit, displayUnit, 'jkStandard');
  const axisLabel = converted ? t('common.unit_days') : rawAxisLabel;
  if (!routeData || routeData.length === 0) {
    return (
      <div className="h-80 flex items-center justify-center text-gray-400">
        {t('hc.performance_distribution_chart_v2.no_data')}
      </div>
    );
  }

  const sfx = unitSuffix(unit);

  // Estandar y % objetivo unicos del bloque: media ponderada por items; las rutas sin estandar no cuentan
  const routesWithStd = routeData.filter(r => r.jkStandard > 0 && r.totalSamples > 0);
  const stdWeight = routesWithStd.reduce((sum, r) => sum + r.totalSamples, 0);
  const weightedStandard = stdWeight > 0
    ? routesWithStd.reduce((sum, r) => sum + r.jkStandard * r.totalSamples, 0) / stdWeight
    : 0;
  const targetPct = stdWeight > 0
    ? routesWithStd.reduce((sum, r) => sum + r.standardPercentage * r.totalSamples, 0) / stdWeight
    : 0;
  const stdShown = Math.round(weightedStandard * 10) / 10;

  // Un unico histograma: se suman los items de todas las rutas por cubeta
  const counts = new Map<number, number>();
  routeData.forEach(route => {
    route.distribution.forEach((count, bucket) => {
      counts.set(bucket, (counts.get(bucket) || 0) + count);
    });
  });

  const sorted = Array.from(counts.entries())
    .sort((a, b) => a[0] - b[0])
    .slice(0, unit === 'hours' ? 120 : 15);
  const total = sorted.reduce((sum, [, c]) => sum + c, 0);

  let cumulative = 0;
  let reachedBucket: number | null = null;
  const chartData = sorted.map(([bucket, count]) => {
    cumulative += count;
    const cumulativePct = total > 0 ? (cumulative / total) * 100 : 0;
    if (reachedBucket === null && targetPct > 0 && cumulativePct >= targetPct) reachedBucket = bucket;
    return {
      bucket,
      label: `${bucket}${sfx}`,
      count,
      cumulativePct,
      withinStandard: weightedStandard > 0 ? bucket <= weightedStandard : true,
    };
  });

  // Las lineas verticales van sobre el eje de categorias: la del estandar se coloca en la ultima cubeta que
  // no lo supera (el estandar ponderado rara vez es un numero entero)
  const stdBucket = weightedStandard > 0
    ? [...chartData].reverse().find(d => d.bucket <= weightedStandard)?.bucket ?? null
    : null;

  const CustomTooltip = ({ active, payload }: any) => {
    if (!active || !payload?.length) return null;
    const d = payload[0]?.payload;
    if (!d) return null;
    return (
      <div className="bg-white border border-gray-200 rounded-lg shadow-lg p-3 text-sm">
        <p className="font-semibold text-gray-900 mb-2">{d.label}</p>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-2 text-gray-600">
            <span className="w-3 h-3 rounded" style={{ backgroundColor: d.withinStandard ? GREEN : RED }} />
            {t('hc.performance_distribution_chart_v2.shipments')}
          </span>
          <span className="font-medium text-gray-900">{d.count.toLocaleString()}</span>
        </div>
        <div className="flex items-center justify-between gap-4 mt-1">
          <span className="text-gray-600">{t('hc.performance_distribution_chart_v2.cumulative')}</span>
          <span className="font-medium text-gray-900">{formatNumber(d.cumulativePct)}%</span>
        </div>
        {targetPct > 0 && (
          <div className="text-xs text-gray-500 mt-1">
            {t('hc.performance_distribution_chart_v2.target', { pct: targetPct.toFixed(0) })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="w-full">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 24, right: 40, left: 0, bottom: 40 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 12, fill: '#6b7280' }}
              label={{ value: axisLabel ?? t('hc.performance_distribution_chart_v2.transit_days_jk'), position: 'insideBottom', offset: -10, style: { fontSize: 12, fill: '#6b7280' } }}
            />
            <YAxis
              yAxisId="left"
              allowDecimals={false}
              tick={{ fontSize: 12, fill: '#6b7280' }}
              label={{ value: t('hc.performance_distribution_chart_v2.shipments'), angle: -90, position: 'insideLeft', style: { fontSize: 12, fill: '#6b7280' } }}
            />
            <YAxis
              yAxisId="right"
              orientation="right"
              domain={[0, 100]}
              tickFormatter={(v: number) => `${v}%`}
              tick={{ fontSize: 12, fill: '#111827' }}
            />
            <Tooltip content={<CustomTooltip />} />

            {stdBucket !== null && (
              <ReferenceLine
                yAxisId="left"
                x={`${stdBucket}${sfx}`}
                stroke="#2563eb"
                strokeWidth={2}
                label={{ value: t('hc.performance_distribution_chart_v2.standard_line', { std: `${formatNumber(stdShown)}${sfx}` }), position: 'top', fill: '#2563eb', fontSize: 11, fontWeight: 'bold' }}
              />
            )}
            {reachedBucket !== null && (
              <ReferenceLine
                yAxisId="left"
                x={`${reachedBucket}${sfx}`}
                stroke="#111827"
                strokeWidth={2}
                strokeDasharray="5 5"
                label={{ value: t('hc.performance_distribution_chart_v2.pct_at_day', { pct: targetPct.toFixed(0), day: `${reachedBucket}${sfx}` }), position: 'insideTopRight', fill: '#111827', fontSize: 11, fontWeight: 'bold' }}
              />
            )}

            <Bar dataKey="count" yAxisId="left" name={t('hc.performance_distribution_chart_v2.shipments')} radius={[3, 3, 0, 0]}>
              {chartData.map(d => (
                <Cell key={d.bucket} fill={d.withinStandard ? GREEN : RED} />
              ))}
            </Bar>
            <Line
              type="monotone"
              dataKey="cumulativePct"
              yAxisId="right"
              stroke="#111827"
              strokeWidth={2}
              dot={false}
              name={t('hc.performance_distribution_chart_v2.cumulative')}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 text-xs text-gray-500 text-center space-y-1">
        <div>{t('hc.performance_distribution_chart_v2.caption')}</div>
        {weightedStandard > 0 && (
          <div>
            {t('hc.performance_distribution_chart_v2.weighted_reference', { std: `${formatNumber(stdShown)}${sfx}`, pct: targetPct.toFixed(0), routes: routesWithStd.length })}
          </div>
        )}
        {reachedBucket !== null && (
          <div className="text-gray-900 font-medium">
            {t('hc.performance_distribution_chart_v2.reached_block', { pct: targetPct.toFixed(0), day: `${reachedBucket}${sfx}`, std: `${formatNumber(stdShown)}${sfx}` })}
          </div>
        )}
      </div>
    </div>
  );
}
