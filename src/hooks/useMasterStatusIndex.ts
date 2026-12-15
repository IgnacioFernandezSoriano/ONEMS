import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { fetchAllPages } from '@/lib/fetchAllPages'
import { PARENT_STATUS } from '@/lib/activeMasters'
import { buildMasterIndex, type MasterIndex, type MasterKind } from '@/lib/filterOptionGroups'

type Indexes = Partial<Record<MasterKind, MasterIndex>>

const LOADERS: Record<MasterKind, (accountId: string) => Promise<MasterIndex>> = {
  carriers: async (a) =>
    buildMasterIndex(
      await fetchAllPages<any>((f, t) => supabase.from('carriers').select('id, name, code, status').eq('account_id', a).range(f, t)),
      (r) => [r.name, r.code]
    ),
  products: async (a) =>
    buildMasterIndex(
      await fetchAllPages<any>((f, t) =>
        supabase.from('products').select(`id, code, description, status, ${PARENT_STATUS.products}`).eq('account_id', a).range(f, t)
      ),
      (r) => [r.description, r.code, r.code && r.description ? `${r.code} - ${r.description}` : null]
    ),
  cities: async (a) =>
    buildMasterIndex(
      await fetchAllPages<any>((f, t) =>
        supabase.from('cities').select(`id, name, code, status, ${PARENT_STATUS.cities}`).eq('account_id', a).range(f, t)
      ),
      (r) => [r.name]
    ),
  regions: async (a) =>
    buildMasterIndex(
      await fetchAllPages<any>((f, t) => supabase.from('regions').select('id, name, code, status').eq('account_id', a).range(f, t)),
      (r) => [r.name]
    ),
  postalCenters: async (a) =>
    buildMasterIndex(
      (
        await fetchAllPages<any>((f, t) =>
          supabase.from('postal_centers').select('id, name, code, is_active, deleted_at').eq('account_id', a).range(f, t)
        )
      ).map((r) => ({ ...r, is_active: r.is_active !== false && !r.deleted_at })),
      (r) => [r.name, r.code]
    ),
  panelists: async (a) =>
    buildMasterIndex(
      await fetchAllPages<any>((f, t) => supabase.from('panelists').select('id, name, panelist_code, status').eq('account_id', a).range(f, t)),
      (r) => [r.name, r.panelist_code]
    ),
  nodes: async (a) =>
    buildMasterIndex(
      await fetchAllPages<any>((f, t) =>
        supabase.from('nodes').select(`id, auto_id, status, ${PARENT_STATUS.nodes}`).eq('account_id', a).range(f, t)
      ),
      (r) => [r.auto_id]
    ),
  materials: async (a) =>
    buildMasterIndex(
      await fetchAllPages<any>((f, t) => supabase.from('material_catalog').select('id, code, name, status').eq('account_id', a).range(f, t)),
      (r) => [r.name, r.code]
    ),
}

/**
 * Índices de activo/inactivo de los maestros pedidos, para pintar los filtros en dos secciones.
 * Si falla la carga, los índices quedan vacíos y todo se muestra como activo (nunca se esconde nada).
 */
export function useMasterStatusIndex(accountId: string | null | undefined, kinds: MasterKind[]): Indexes {
  const [indexes, setIndexes] = useState<Indexes>({})
  const kindsKey = kinds.join(',')

  useEffect(() => {
    let cancelled = false
    setIndexes({})
    if (!accountId) return
    const list = kindsKey.split(',').filter(Boolean) as MasterKind[]
    Promise.all(
      list.map((k) =>
        LOADERS[k](accountId).then(
          (idx) => [k, idx] as const,
          (err) => {
            console.warn(`useMasterStatusIndex: no se pudo cargar ${k}`, err)
            return null
          }
        )
      )
    ).then((pairs) => {
      if (cancelled) return
      const out: Indexes = {}
      for (const p of pairs) if (p) out[p[0]] = p[1]
      setIndexes(out)
    })
    return () => {
      cancelled = true
    }
  }, [accountId, kindsKey])

  return indexes
}
