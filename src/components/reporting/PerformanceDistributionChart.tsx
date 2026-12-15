import type { TimeUnit } from '@/lib/accountTime';
import { PerformanceDistributionChartV2 } from './PerformanceDistributionChartV2';

interface RouteData {
  origin: string;
  destination: string;
  carrier: string;
  product: string;
  totalShipments: number;
  standardDays: number;
  actualDays: number;
  standardPercentage: number;
  actualPercentage: number;
  deviation: number;
  status: 'compliant' | 'warning' | 'critical';
  distribution: Map<number, number>; // day -> count
}

interface PerformanceDistributionChartProps {
  unit?: TimeUnit; // unidad de las cubetas de la distribucion (por defecto dias)
  axisLabel?: string; // etiqueta del eje X
  routeData: RouteData[];
  maxDays?: number;
  carrierFilter?: string;
  productFilter?: string;
}

/**
 * Pantallas del menu (Equidad territorial, Rendimiento D+n, Segmentos): misma grafica unica que la V2.
 * Todas las rutas filtradas forman un solo bloque con un unico estandar de referencia (media ponderada por
 * items), igual que la Distribucion acumulada; antes cada item se coloreaba con el estandar de su ruta.
 */
export function PerformanceDistributionChart({ routeData, unit = 'days', axisLabel, maxDays = 0, carrierFilter, productFilter }: PerformanceDistributionChartProps) {
  const routes = (routeData || []).map(r => ({
    originCity: r.origin,
    destinationCity: r.destination,
    carrier: r.carrier,
    product: r.product,
    totalSamples: r.totalShipments,
    jkStandard: r.standardDays,
    jkActual: r.actualDays,
    onTimeSamples: 0,
    beforeStandardSamples: 0,
    afterStandardSamples: 0,
    onTimePercentage: r.actualPercentage,
    deviation: r.deviation,
    standardPercentage: r.standardPercentage,
    status: r.status,
    routeKey: `${r.carrier}|${r.product}|${r.origin}|${r.destination}`,
    distribution: r.distribution,
  }));
  return (
    <PerformanceDistributionChartV2
      routeData={routes}
      unit={unit}
      axisLabel={axisLabel}
      maxDays={maxDays}
      carrierFilter={carrierFilter}
      productFilter={productFilter}
    />
  );
}
