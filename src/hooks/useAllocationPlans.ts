import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { useEffectiveAccountId } from './useEffectiveAccountId'
import { useLatestRequest } from '@/lib/latestRequest'
import { scopeToAccount } from '@/lib/accountScope'
import { PARENT_STATUS, usableOnly } from '@/lib/activeMasters'
import type {
  GeneratedAllocationPlan,
  GeneratedAllocationPlanDetail,
  GeneratedAllocationPlanWithDetails,
  Carrier,
  Product,
  City,
  Node,
} from '@/lib/types'
import { workingDowsFromSchedule, unavailabilityKeys, type DatePolicy } from '@/lib/workingDays'

export interface AccountPolicyRow {
  date_policy: DatePolicy
  pobox_enabled: boolean
}

export interface CityPolicyRow {
  id: string
  date_policy: DatePolicy | null
  pobox_enabled: boolean | null
}

const PAGE = 1000

/** Reads every row of a query, 1000 at a time (Supabase caps a response at 1000 rows). */
async function fetchAllRows<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  return out
}

export function useAllocationPlans() {
  const effectiveAccountId = useEffectiveAccountId()
  const beginLoad = useLatestRequest()
  const [generatedPlans, setGeneratedPlans] = useState<GeneratedAllocationPlanWithDetails[]>([])
  const [carriers, setCarriers] = useState<Carrier[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [cities, setCities] = useState<City[]>([])
  const [regions, setRegions] = useState<Array<{ id: string; name: string }>>([])
  const [nodes, setNodes] = useState<Node[]>([])
  // Nodes that have an active (or temporarily unavailable) panelist: the generator only uses these.
  const [panelistNodeIds, setPanelistNodeIds] = useState<string[]>([])
  // Account non-working days (yyyy-MM-dd): the generator never schedules on them.
  const [nonWorkingDays, setNonWorkingDays] = useState<string[]>([])
  // Policies of the generator (same ones as the load balancer). All of these tolerate a failed query
  // (e.g. the v2 columns missing on the live DB): the generator then runs with the defaults.
  const [workingDows, setWorkingDows] = useState<Set<number>>(new Set([1, 2, 3, 4, 5]))
  const [accountPolicy, setAccountPolicy] = useState<AccountPolicyRow | null>(null)
  const [cityPolicies, setCityPolicies] = useState<CityPolicyRow[]>([])
  const [unavailabilityByNode, setUnavailabilityByNode] = useState<Map<string, Set<string>>>(new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchPolicies = async (isStale: () => boolean) => {
    // Working weekdays of the account (rows not tied to a postal center)
    try {
      let q = supabase.from('weekly_schedule').select('day_of_week, is_working_day').is('postal_center_id', null)
      if (effectiveAccountId) q = q.eq('account_id', effectiveAccountId)
      const { data, error: e } = await q
      if (isStale()) return
      if (e) throw e
      setWorkingDows(workingDowsFromSchedule(data || []))
    } catch (err) {
      if (isStale()) return
      console.error('[useAllocationPlans] working days:', err)
      setWorkingDows(new Set([1, 2, 3, 4, 5]))
    }

    // Account policy (v2 columns; may not exist yet)
    try {
      if (!effectiveAccountId) throw new Error('no account')
      // Por RPC: el SELECT de account_config (RLS) no deja ver la fila a un superadmin.
      const rpc = await supabase.rpc('rpc_get_account_balance_policy', { p_account_id: effectiveAccountId })
      if (isStale()) return
      if (!rpc.error && rpc.data) {
        setAccountPolicy(rpc.data as AccountPolicyRow)
      } else {
        // RPC aun no desplegada: lectura directa
        const { data, error: e } = await supabase
          .from('account_config')
          .select('date_policy, pobox_enabled')
          .eq('account_id', effectiveAccountId)
          .maybeSingle()
        if (isStale()) return
        if (e) throw e
        setAccountPolicy((data as AccountPolicyRow | null) ?? null)
      }
    } catch (err) {
      if (isStale()) return
      console.error('[useAllocationPlans] account policy:', err)
      setAccountPolicy(null)
    }

    // Per-city policy overrides (v2 columns; may not exist yet)
    try {
      if (!effectiveAccountId) throw new Error('no account')
      const rows = await fetchAllRows<CityPolicyRow>((from, to) =>
        supabase.from('cities').select('id, date_policy, pobox_enabled').eq('account_id', effectiveAccountId).order('id').range(from, to)
      )
      if (isStale()) return
      setCityPolicies(rows)
    } catch (err) {
      if (isStale()) return
      console.error('[useAllocationPlans] city policies:', err)
      setCityPolicies([])
    }

    // Active absences of panelists, keyed by their node
    try {
      if (!effectiveAccountId) throw new Error('no account')
      const absences = await fetchAllRows<{ panelist_id: string; start_date: string; end_date: string }>((from, to) =>
        supabase.from('panelist_unavailability').select('panelist_id, start_date, end_date')
          .eq('account_id', effectiveAccountId).eq('status', 'active').order('id').range(from, to)
      )
      if (isStale()) return
      if (absences.length === 0) {
        setUnavailabilityByNode(new Map())
      } else {
        const panelists = await fetchAllRows<{ id: string; node_id: string | null }>((from, to) =>
          supabase.from('panelists').select('id, node_id').eq('account_id', effectiveAccountId).not('node_id', 'is', null).order('id').range(from, to)
        )
        if (isStale()) return
        const nodeOf = new Map(panelists.map(p => [p.id, p.node_id as string]))
        const periods = absences
          .filter(a => nodeOf.has(a.panelist_id))
          .map(a => ({ node_id: nodeOf.get(a.panelist_id)!, start_date: a.start_date, end_date: a.end_date }))
        setUnavailabilityByNode(unavailabilityKeys(periods))
      }
    } catch (err) {
      if (isStale()) return
      console.error('[useAllocationPlans] unavailability:', err)
      setUnavailabilityByNode(new Map())
    }
  }

  const fetchAll = async () => {
    const isStale = beginLoad()
    try {
      setLoading(true)
      setError(null)

      // Fetch generated plans with relations
      let plansQuery = supabase
        .from('generated_allocation_plans')
        .select('*, carriers(*), products(*)')

      // Filter by account if effectiveAccountId is set
      if (effectiveAccountId) {
        plansQuery = plansQuery.eq('account_id', effectiveAccountId)
      }

      const { data: plansData, error: plansError } = await plansQuery.order('created_at', { ascending: false })
      if (isStale()) return

      if (plansError) throw plansError

      // Count details for each plan
      const plansWithCounts = await Promise.all(
        (plansData || []).map(async (plan) => {
          const { count } = await supabase
            .from('generated_allocation_plan_details')
            .select('*', { count: 'exact', head: true })
            .eq('plan_id', plan.id)

          return {
            ...plan,
            carrier: plan.carriers,
            product: plan.products,
            details_count: count || 0,
          }
        })
      )
      if (isStale()) return

      setGeneratedPlans(plansWithCounts)

      // Fetch carriers
      const { data: carriersData, error: carriersError } = await scopeToAccount(
        supabase.from('carriers').select('*').eq('status', 'active'),
        effectiveAccountId,
      ).order('name')
      if (isStale()) return

      if (carriersError) throw carriersError
      setCarriers(carriersData || [])

      // Fetch products
      const { data: productsData, error: productsError } = await scopeToAccount(
        supabase.from('products').select(`*, ${PARENT_STATUS.products}`).eq('status', 'active'),
        effectiveAccountId,
      ).order('description')
      if (isStale()) return

      if (productsError) throw productsError
      // Cascada: fuera los productos de un transportista inactivo
      setProducts(usableOnly(productsData))

      // Fetch cities
      const { data: citiesData, error: citiesError } = await scopeToAccount(
        supabase.from('cities').select(`*, ${PARENT_STATUS.cities}`).eq('status', 'active'),
        effectiveAccountId,
      ).order('name')
      if (isStale()) return

      if (citiesError) throw citiesError
      // Cascada: fuera las ciudades de una región inactiva
      setCities(usableOnly(citiesData))

      // Fetch regions (only for grouping cities in the generator's city filter)
      const regionsQuery = supabase.from('regions').select('id, name').eq('status', 'active')
      const { data: regionsData, error: regionsError } = await (
        effectiveAccountId ? regionsQuery.eq('account_id', effectiveAccountId) : regionsQuery
      ).order('name')
      if (isStale()) return

      // Regions only feed the "by region" shortcut: a failure must not block the generator.
      if (regionsError) console.error('Error loading regions:', regionsError)
      setRegions(regionsData || [])

      // Fetch nodes
      const { data: nodesData, error: nodesError } = await scopeToAccount(
        supabase.from('nodes').select(`*, ${PARENT_STATUS.nodes}`).eq('status', 'active'),
        effectiveAccountId,
      ).order('auto_id')
      if (isStale()) return

      if (nodesError) throw nodesError
      // Cascada: fuera los nodos de una ciudad o región inactiva
      setNodes(usableOnly(nodesData))

      // Panelists' nodes
      let panelistsQuery = supabase
        .from('panelists')
        .select('node_id')
        .in('status', ['active', 'unavailable_temp'])
        .not('node_id', 'is', null)
      if (effectiveAccountId) panelistsQuery = panelistsQuery.eq('account_id', effectiveAccountId)
      const { data: panelistsData, error: panelistsError } = await panelistsQuery
      if (isStale()) return
      if (panelistsError) throw panelistsError
      setPanelistNodeIds(Array.from(new Set((panelistsData || []).map((p: { node_id: string }) => p.node_id))))

      // Non-working days (whole account, not tied to a postal center)
      let nwdQuery = supabase
        .from('non_working_days')
        .select('date')
        .is('postal_center_id', null)
      if (effectiveAccountId) nwdQuery = nwdQuery.eq('account_id', effectiveAccountId)
      const { data: nwdData, error: nwdError } = await nwdQuery
      if (isStale()) return
      if (nwdError) throw nwdError
      setNonWorkingDays((nwdData || []).map((d: { date: string }) => d.date))

      await fetchPolicies(isStale)
    } catch (err: any) {
      if (isStale()) return
      setError(err.message)
    } finally {
      if (!isStale()) setLoading(false)
    }
  }

  useEffect(() => {
    fetchAll()
  }, [effectiveAccountId])

  const createPlan = async (data: {
    plan_name: string
    carrier_id: string
    product_id: string
    total_samples: number
    start_date: string
    end_date: string
  }) => {
    try {
      // Get current user
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('User not authenticated')

      // Get account_id: use effectiveAccountId if available (superadmin with selected account),
      // otherwise use profile.account_id (normal user)
      let accountId = effectiveAccountId
      
      if (!accountId) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('account_id')
          .eq('id', user.id)
          .single()
        accountId = profile?.account_id
      }

      if (!accountId) throw new Error('User account not found')

      const { data: plan, error } = await supabase
        .from('generated_allocation_plans')
        .insert({
          ...data,
          account_id: accountId,
          created_by: user.id,
        })
        .select()
        .single()

      if (error) throw error
      await fetchAll()
      return plan
    } catch (err: any) {
      setError(err.message)
      console.error('Error creating allocation plan:', err)
      throw err
    }
  }

  const createPlanDetails = async (planId: string, details: any[]) => {
    // Insert in batches to handle Supabase 1000 records limit
    const batchSize = 1000
    // Cuenta explicita: un superadmin no tiene account_id en su perfil y el trigger la dejaria nula.
    const detailsToInsert = details.map((d) => ({
      plan_id: planId,
      ...(effectiveAccountId ? { account_id: effectiveAccountId } : {}),
      ...d,
    }))

    for (let i = 0; i < detailsToInsert.length; i += batchSize) {
      const batch = detailsToInsert.slice(i, i + batchSize)
      const { error } = await supabase.from('generated_allocation_plan_details').insert(batch)
      if (error) throw error
    }

    await fetchAll()
  }

  const updatePlan = async (id: string, data: Partial<GeneratedAllocationPlan>) => {
    const { error } = await supabase
      .from('generated_allocation_plans')
      .update(data)
      .eq('id', id)

    if (error) throw error
    await fetchAll()
  }

  const deletePlan = async (id: string) => {
    // Delete details first (cascade should handle this, but being explicit)
    await supabase.from('generated_allocation_plan_details').delete().eq('plan_id', id)

    const { error } = await supabase.from('generated_allocation_plans').delete().eq('id', id)

    if (error) throw error
    await fetchAll()
  }

  const getPlanDetails = async (planId: string) => {
    const { data, error } = await supabase
      .from('generated_allocation_plan_details')
      .select('*')
      .eq('plan_id', planId)
      .order('fecha_programada')

    if (error) throw error
    return data || []
  }

  const updatePlanDetail = async (id: string, data: Partial<GeneratedAllocationPlanDetail>) => {
    const { error } = await supabase
      .from('generated_allocation_plan_details')
      .update(data)
      .eq('id', id)

    if (error) throw error
  }

  const deletePlanDetail = async (id: string) => {
    const { error } = await supabase
      .from('generated_allocation_plan_details')
      .delete()
      .eq('id', id)

    if (error) throw error
  }

  const applyPlan = async (planId: string, appliedBy: string) => {
    // Get plan and details
    const { data: plan, error: planError } = await supabase
      .from('generated_allocation_plans')
      .select('*')
      .eq('id', planId)
      .single()

    if (planError) throw planError

    // Fetch all details with pagination (Supabase SELECT limit: 1000)
    const allDetails: any[] = []
    let hasMore = true
    let page = 0
    const pageSize = 1000

    while (hasMore) {
      const { data: details, error: detailsError } = await supabase
        .from('generated_allocation_plan_details')
        .select('*')
        .eq('plan_id', planId)
        .order('id')
        .range(page * pageSize, (page + 1) * pageSize - 1)

      if (detailsError) throw detailsError
      
      if (details && details.length > 0) {
        allDetails.push(...details)
        hasMore = details.length === pageSize
        page++
      } else {
        hasMore = false
      }
    }

    // Un plan sin envios no se aplica: quedaria un plan aplicado vacio (caso Senegal)
    if (allDetails.length === 0) throw new Error('NO_DETAILS')

    // Create applied plan
    const { data: appliedPlan, error: appliedPlanError } = await supabase
      .from('allocation_plans')
      .insert({
        plan_name: plan.plan_name,
        carrier_id: plan.carrier_id,
        product_id: plan.product_id,
        total_samples: plan.total_samples,
        start_date: plan.start_date,
        end_date: plan.end_date,
        status: 'active',
        created_by: plan.created_by,
        applied_by: appliedBy,
        account_id: plan.account_id,
      })
      .select()
      .single()

    if (appliedPlanError) throw appliedPlanError

    // Create applied plan details in batches (Supabase limit: 1000 per request)
    const batchSize = 1000
    const detailsToInsert = allDetails.map((d) => ({
      plan_id: appliedPlan.id,
      account_id: plan.account_id,
      origin_node_id: d.origin_node_id,
      destination_node_id: d.destination_node_id,
      fecha_programada: d.fecha_programada,
      week_number: d.week_number,
      month: d.month,
      year: d.year,
      status: d.status,
      // Conserva el origen del envio ('pobox' = creado para cubrir un dia). REQUIERE la migracion
      // 20261027120000_load_balancing_v2 aplicada antes de desplegar este frontend (columna generation_source).
      generation_source: d.generation_source ?? 'plan',
    }))

    for (let i = 0; i < detailsToInsert.length; i += batchSize) {
      const batch = detailsToInsert.slice(i, i + batchSize)
      const { error: batchError } = await supabase
        .from('allocation_plan_details')
        .insert(batch)

      if (batchError) {
        // No dejar un plan aplicado a medias: se retira lo ya insertado y la cabecera
        await supabase.from('allocation_plan_details').delete().eq('plan_id', appliedPlan.id)
        await supabase.from('allocation_plans').delete().eq('id', appliedPlan.id)
        throw batchError
      }
    }

    // Update generated plan status
    await updatePlan(planId, { status: 'applied' })
    await fetchAll()
    return appliedPlan
  }

  return {
    generatedPlans,
    carriers,
    products,
    cities,
    regions,
    nodes,
    panelistNodeIds,
    nonWorkingDays,
    workingDows,
    accountPolicy,
    cityPolicies,
    unavailabilityByNode,
    loading,
    error,
    createPlan,
    createPlanDetails,
    updatePlan,
    deletePlan,
    getPlanDetails,
    updatePlanDetail,
    deletePlanDetail,
    applyPlan,
    refresh: fetchAll,
  }
}
