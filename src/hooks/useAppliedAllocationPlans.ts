import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'
import type { AllocationPlanWithDetails } from '@/lib/types'
import { useEffectiveAccountId } from './useEffectiveAccountId'
import { useLatestRequest } from '@/lib/latestRequest'

export function useAppliedAllocationPlans() {
  const effectiveAccountId = useEffectiveAccountId()
  const beginLoad = useLatestRequest()
  const [appliedPlans, setAppliedPlans] = useState<AllocationPlanWithDetails[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchAll = useCallback(async () => {
    const isStale = beginLoad()
    try {
      setLoading(true)
      setError(null)

      // Fetch applied plans with relations
      // RLS lets a superadmin see every account, so filter by the selected one
      let plansQuery = supabase
        .from('allocation_plans')
        .select('*, carriers(*), products(*)')
        .order('applied_date', { ascending: false })

      if (effectiveAccountId) {
        plansQuery = plansQuery.eq('account_id', effectiveAccountId)
      }

      const { data: plansData, error: plansError } = await plansQuery
      if (isStale()) return

      if (plansError) throw plansError

      // Count details for each plan
      const plansWithCounts = await Promise.all(
        (plansData || []).map(async (plan) => {
          const { count } = await supabase
            .from('allocation_plan_details')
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

      setAppliedPlans(plansWithCounts)
    } catch (err: any) {
      if (isStale()) return
      setError(err.message)
    } finally {
      if (!isStale()) setLoading(false)
    }
  }, [effectiveAccountId, beginLoad])

  useEffect(() => {
    fetchAll()
  }, [fetchAll])

  const getPlanDetails = async (planId: string) => {
    // Implement pagination to handle more than 1000 records
    const allDetails: any[] = []
    let hasMore = true
    let page = 0
    const pageSize = 1000

    while (hasMore) {
      const { data, error } = await supabase
        .from('allocation_plan_details')
        .select('*')
        .eq('plan_id', planId)
        .order('fecha_programada')
        .order('id')
        .range(page * pageSize, (page + 1) * pageSize - 1)

      if (error) throw error
      
      if (data && data.length > 0) {
        allDetails.push(...data)
        hasMore = data.length === pageSize
        page++
      } else {
        hasMore = false
      }
    }

    return allDetails
  }

  return {
    appliedPlans,
    loading,
    error,
    getPlanDetails,
    refresh: fetchAll,
  }
}
