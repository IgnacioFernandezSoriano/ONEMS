import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useEffectiveAccountId } from './useEffectiveAccountId'
import { useLatestRequest } from '../lib/latestRequest'
import { effectivePolicy, type DatePolicy } from '../lib/workingDays'
import { isUsable, usableOnly, PARENT_STATUS } from '../lib/activeMasters'
import type { City } from '../lib/types'
import type { CapRule } from '../lib/balanceCaps'

export interface AccountBalancePolicy {
  date_policy: DatePolicy
  pobox_enabled: boolean
}

export interface CityBalancePolicy {
  id: string
  name: string
  date_policy: DatePolicy | null
  pobox_enabled: boolean | null
}

/** Producto en el reparto de las muestras POBOX extra (pct 0 = no recibe; los pct > 0 suman 100). */
export interface PoboxProductShare {
  product_id: string
  code: string
  description: string | null
  pct: number
  /** Muestras POBOX no canceladas que ya tiene el producto */
  pobox_count: number
  /** Producto (o su transportista) inactivo: solo aparece si aún tiene %, para poder quitárselo */
  inactive?: boolean
}

export interface BalanceProduct {
  id: string
  code: string
  description: string | null
}

const DEFAULT_ACCOUNT_POLICY: AccountBalancePolicy = { date_policy: 'daily', pobox_enabled: false }

export function useBalancePolicies() {
  const accountId = useEffectiveAccountId()
  const beginLoad = useLatestRequest()
  const [account, setAccount] = useState<AccountBalancePolicy | null>(null)
  const [cities, setCities] = useState<CityBalancePolicy[]>([])
  const [poboxShares, setPoboxShares] = useState<PoboxProductShare[]>([])
  const [capRules, setCapRules] = useState<CapRule[]>([])
  const [products, setProducts] = useState<BalanceProduct[]>([])
  const [selectorCities, setSelectorCities] = useState<City[]>([])
  const [regions, setRegions] = useState<Array<{ id: string; name: string }>>([])
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    const isStale = beginLoad()
    if (!accountId) {
      setAccount(null)
      setCities([])
      setPoboxShares([])
      setCapRules([])
      setProducts([])
      setSelectorCities([])
      setRegions([])
      setLoading(false)
      return
    }
    setLoading(true)
    // Ciudades activas y regiones para los selectores de ciudades (reglas de tope, filtro de balanceo).
    // No bloquean el resto: si fallan, el selector queda vacio.
    Promise.all([
      supabase.from('cities').select(`*, ${PARENT_STATUS.cities}`).eq('status', 'active').eq('account_id', accountId).order('name'),
      supabase.from('regions').select('id, name').eq('status', 'active').eq('account_id', accountId).order('name'),
    ]).then(([cts, regs]) => {
      if (isStale()) return
      if (cts.error) console.warn('[useBalancePolicies] ciudades del selector no disponibles:', cts.error)
      if (regs.error) console.warn('[useBalancePolicies] regiones no disponibles:', regs.error)
      setSelectorCities(cts.error ? [] : usableOnly(cts.data as unknown as City[]))
      setRegions(regs.error ? [] : ((regs.data as Array<{ id: string; name: string }> | null) ?? []))
    })
    // Reparto de POBOX por producto (no bloquea el resto si la RPC aun no existe)
    Promise.all([
      supabase.rpc('rpc_get_pobox_product_shares', { p_account_id: accountId }),
      supabase.from('products').select(`id, code, description, status, ${PARENT_STATUS.products}`).eq('account_id', accountId),
      supabase.rpc('rpc_get_balance_cap_rules', { p_account_id: accountId }),
    ]).then(([{ data, error }, prods, caps]) => {
      if (isStale()) return
      if (caps.error) console.warn('[useBalancePolicies] rpc_get_balance_cap_rules no disponible:', caps.error)
      // Tolerante a un dato corrupto en la BD: solo un array de objetos (cada regla se pinta de forma defensiva)
      setCapRules(caps.error || !Array.isArray(caps.data)
        ? []
        : (caps.data as unknown[]).filter((r): r is CapRule => !!r && typeof r === 'object' && !Array.isArray(r)))
      if (!prods.error) {
        setProducts(
          (prods.data ?? [])
            .filter(isUsable)
            .map((p) => {
              const r = p as unknown as BalanceProduct
              return { id: r.id, code: r.code, description: r.description ?? null }
            })
        )
      }
      if (error) console.warn('[useBalancePolicies] rpc_get_pobox_product_shares no disponible:', error)
      const shares = error ? [] : ((data as PoboxProductShare[] | null) ?? [])
      if (prods.error) {
        setPoboxShares(shares)
        return
      }
      // Productos inactivos (o de transportista inactivo) fuera del reparto, salvo que aún tengan % guardado:
      // entonces se muestran marcados para poder quitárselo.
      const usable = new Set((prods.data ?? []).filter(isUsable).map((p) => (p as { id: string }).id))
      setPoboxShares(
        shares
          .map((s) => ({ ...s, inactive: !usable.has(s.product_id) }))
          .filter((s) => !s.inactive || s.pct > 0)
      )
    })
    try {
      // La politica de cuenta se lee por RPC: el SELECT de account_config (RLS) no deja ver la fila a un
      // superadmin (no tiene account_id) y la casilla POBOX parecia no guardarse.
      const [cfg, cts] = await Promise.all([
        supabase.rpc('rpc_get_account_balance_policy', { p_account_id: accountId }),
        supabase.from('cities').select('id, name, date_policy, pobox_enabled').eq('account_id', accountId).order('name'),
      ])
      if (isStale()) return
      if (cts.error) throw cts.error
      let accountPolicy: AccountBalancePolicy = DEFAULT_ACCOUNT_POLICY
      if (!cfg.error && cfg.data) {
        accountPolicy = cfg.data as AccountBalancePolicy
      } else {
        // RPC aun no desplegada: lectura directa (sirve para usuarios con cuenta propia)
        console.warn('[useBalancePolicies] rpc_get_account_balance_policy no disponible, lectura directa:', cfg.error)
        const direct = await supabase
          .from('account_config').select('date_policy, pobox_enabled').eq('account_id', accountId).maybeSingle()
        if (isStale()) return
        if (direct.error) throw direct.error
        accountPolicy = (direct.data as AccountBalancePolicy | null) ?? DEFAULT_ACCOUNT_POLICY
      }
      setAccount(accountPolicy)
      setCities((cts.data as CityBalancePolicy[]) ?? [])
    } catch (err) {
      if (isStale()) return
      console.error('[useBalancePolicies] Error loading policies:', err)
    } finally {
      if (!isStale()) setLoading(false)
    }
  }, [accountId, beginLoad])

  useEffect(() => {
    refetch()
  }, [refetch])

  const updateAccountPolicy = async (p: Partial<AccountBalancePolicy>) => {
    if (!accountId) return { success: false, error: 'No account selected' }
    // RPC SECURITY DEFINER (RLS solo deja insertar a admin y deja fuera al superadmin): hace upsert y
    // escribe solo date_policy / pobox_enabled (NULL = no cambiar); nunca pisa calculation_mode.
    const { data, error } = await supabase.rpc('rpc_set_account_balance_policy', {
      p_account_id: accountId,
      p_date_policy: p.date_policy ?? null,
      p_pobox_enabled: p.pobox_enabled ?? null,
    })
    if (error) return { success: false, error: error.message }
    const res = data as { success?: boolean; error?: string } | null
    if (res && res.success === false) return { success: false, error: res.error ?? 'Error' }
    await refetch()
    return { success: true }
  }

  const updateCityPolicy = async (
    cityId: string,
    p: { date_policy?: DatePolicy | null; pobox_enabled?: boolean | null }
  ) => {
    // RPC SECURITY DEFINER (UPDATE de cities por RLS es solo admin). Solo se escriben las claves definidas
    // en p; null = la ciudad hereda de la cuenta.
    const { data, error } = await supabase.rpc('rpc_set_city_balance_policy', {
      p_city_id: cityId,
      p_set_date_policy: p.date_policy !== undefined,
      p_date_policy: p.date_policy ?? null,
      p_set_pobox: p.pobox_enabled !== undefined,
      p_pobox_enabled: p.pobox_enabled ?? null,
    })
    if (error) return { success: false, error: error.message }
    const res = data as { success?: boolean; error?: string } | null
    if (res && res.success === false) return { success: false, error: res.error ?? 'Error' }
    await refetch()
    return { success: true }
  }

  /** Guarda el reparto (solo pct > 0; deben sumar 100, o todo 0 = sin reparto). */
  const savePoboxShares = async (shares: { product_id: string; pct: number }[]) => {
    if (!accountId) return { success: false, error: 'No account selected' }
    const { data, error } = await supabase.rpc('rpc_set_pobox_product_shares', {
      p_account_id: accountId,
      p_shares: shares.filter((s) => s.pct > 0),
    })
    if (error) return { success: false, error: error.message }
    const res = data as { success?: boolean; error?: string } | null
    if (res && res.success === false) return { success: false, error: res.error ?? 'Error' }
    await refetch()
    return { success: true }
  }

  /** Guarda las reglas de tope diario por nodo (sustituye el conjunto completo de la cuenta). */
  const saveCapRules = async (rules: CapRule[]) => {
    if (!accountId) return { success: false, error: 'No account selected' }
    const { data, error } = await supabase.rpc('rpc_set_balance_cap_rules', {
      p_account_id: accountId,
      p_rules: rules.map((r) => ({ city_ids: r.city_ids, mode: r.mode, max_per_node_day: r.max_per_node_day })),
    })
    if (error) return { success: false, error: error.message }
    const res = data as { success?: boolean; error?: string } | null
    if (res && res.success === false) return { success: false, error: res.error ?? 'Error' }
    await refetch()
    return { success: true }
  }

  const effectiveFor = (cityId: string): { datePolicy: DatePolicy; pobox: boolean } =>
    effectivePolicy(account ?? DEFAULT_ACCOUNT_POLICY, cities.find((c) => c.id === cityId))

  return {
    account, cities, poboxShares, updateAccountPolicy, updateCityPolicy, savePoboxShares, effectiveFor,
    capRules, saveCapRules, products, selectorCities, regions, loading, refetch,
  }
}
