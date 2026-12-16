import { useState, useEffect, useMemo } from 'react'
import { supabase } from '@/lib/supabase'
import type { AllocationPlanDetailWithRelations } from '@/lib/types'
import { useEffectiveAccountId } from '@/hooks/useEffectiveAccountId'
import { notifyDeferredSamplesChanged } from '@/hooks/useDeferredSamples'
import { useLatestRequest } from '@/lib/latestRequest'
import { scopeToAccount } from '@/lib/accountScope'
import { PARENT_STATUS, usableOnly } from '@/lib/activeMasters'

// Columnas reales de allocation_plan_details que el cliente puede cambiar. Los parches de la UI pueden traer
// campos enriquecidos (plan, origin_node, carrier_id, origin_city_id...) que plan_action_update rechazaría.
const PLAN_DETAIL_COLUMNS = new Set([
  'plan_id', 'origin_node_id', 'destination_node_id', 'fecha_programada', 'week_number', 'month', 'year',
  'status', 'origin_panelist_name', 'destination_panelist_name', 'sent_date', 'delivery_date', 'idtag', 'tag_id',
  'origin_panelist_id', 'destination_panelist_id', 'assigned_at', 'sent_at', 'delivered_at',
  'original_origin_node_id', 'original_destination_node_id', 'reassignment_reason', 'reassigned_at',
  'reassigned_by', 'received_at', 'validation_errors', 'transferred_to_one_db_at', 'transfer_error_message',
])

const toColumnPatch = (updates: Record<string, any>) =>
  Object.fromEntries(Object.entries(updates).filter(([k, v]) => PLAN_DETAIL_COLUMNS.has(k) && v !== undefined))

export function useAllocationPlanDetails() {
  const effectiveAccountId = useEffectiveAccountId()
  const [details, setDetails] = useState<AllocationPlanDetailWithRelations[]>([])
  const [plans, setPlans] = useState<any[]>([])
  const [carriers, setCarriers] = useState<any[]>([])
  const [products, setProducts] = useState<any[]>([])
  const [cities, setCities] = useState<any[]>([])
  const [nodes, setNodes] = useState<any[]>([])
  const [panelists, setPanelists] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Only the most recent load may write state: a slow earlier load (e.g. the previous account's)
  // must not overwrite the selected account's data.
  const beginLoad = useLatestRequest()

  const fetchAll = async () => {
    const isStale = beginLoad()
    try {
      setLoading(true)
      setError(null)

      // Fetch allocation plan details with availability status from view with pagination
      const allDetailsData: any[] = []
      let hasMore = true
      let page = 0
      const pageSize = 1000

      while (hasMore) {
        let query = supabase
          .from('v_allocation_details_with_availability')
          .select('*')
        
        // CRITICAL SECURITY FIX: Filter by account_id to prevent cross-account data access
        if (effectiveAccountId) {
          query = query.eq('account_id', effectiveAccountId)
        }
        
        const { data: detailsData, error: detailsError } = await query
          .order('fecha_programada', { ascending: true })
          .order('id', { ascending: true })
          .range(page * pageSize, (page + 1) * pageSize - 1)

        if (detailsError) throw detailsError
        if (isStale()) return
        
        if (detailsData && detailsData.length > 0) {
          allDetailsData.push(...detailsData)
          hasMore = detailsData.length === pageSize
          page++
        } else {
          hasMore = false
        }
      }

      // Fetch additional data for filters and selectors.
      // RLS lets a superadmin see every account, so scope each list to the selected one
      // (normal users are already limited to their own account by RLS).
      const scoped = (q: any) => scopeToAccount(q, effectiveAccountId)
      const [plansRes, carriersRes, productsRes, citiesRes, nodesRes, panelistsRes] = await Promise.all([
        scoped(supabase.from('allocation_plans').select('id, plan_name, carrier_id, product_id').eq('status', 'active')).order('plan_name'),
        // Maestros completos (también inactivos) para poder mostrar los envíos ya planificados; las listas de
        // opciones que devuelve el hook solo llevan los utilizables (activos y con padre activo).
        scoped(supabase.from('carriers').select('id, code, name, status')).order('name'),
        scoped(supabase.from('products').select(`id, code, description, carrier_id, status, ${PARENT_STATUS.products}`)).order('description'),
        scoped(supabase.from('cities').select(`id, code, name, status, ${PARENT_STATUS.cities}`)).order('name'),
        scoped(supabase.from('nodes').select(`id, auto_id, city_id, status, ${PARENT_STATUS.nodes}`)).order('auto_id'),
        scoped(supabase.from('panelists').select('id, panelist_code, name, node_id, status')).order('name'),
      ])

      if (isStale()) return
      if (plansRes.error) throw plansRes.error
      if (carriersRes.error) throw carriersRes.error
      if (productsRes.error) throw productsRes.error
      if (citiesRes.error) throw citiesRes.error
      if (nodesRes.error) throw nodesRes.error
      if (panelistsRes.error) throw panelistsRes.error

      // Enrich details with related data
      const enrichedDetails = allDetailsData.filter((detail: any) => plansRes.data?.some((p: any) => p.id === detail.plan_id)).map((detail: any) => {
        const plan = plansRes.data?.find((p: any) => p.id === detail.plan_id)
        const originNode = nodesRes.data?.find((n: any) => n.id === detail.origin_node_id)
        const destinationNode = nodesRes.data?.find((n: any) => n.id === detail.destination_node_id)
        const originCity = citiesRes.data?.find((c: any) => c.id === detail.origin_city_id)
        const destinationCity = citiesRes.data?.find((c: any) => c.id === detail.destination_city_id)
        const carrier = carriersRes.data?.find((c: any) => c.id === plan?.carrier_id)
        const product = productsRes.data?.find((p: any) => p.id === plan?.product_id)

        return {
          ...detail,
          plan,
          origin_node: originNode,
          destination_node: destinationNode,
          origin_city: originCity,
          destination_city: destinationCity,
          carrier,
          product,
        }
      })

      setDetails(enrichedDetails)
      setPlans(plansRes.data || [])
      setCarriers(carriersRes.data || [])
      setProducts(productsRes.data || [])
      setCities(citiesRes.data || [])
      setNodes(nodesRes.data || [])
      setPanelists(panelistsRes.data || [])
    } catch (err: any) {
      if (isStale()) return
      setError(err.message)
      console.error('Error fetching allocation plan details:', err)
    } finally {
      if (!isStale()) setLoading(false)
    }
  }

  useEffect(() => {
    fetchAll()
  }, [effectiveAccountId])

  const updateDetail = async (id: string, updates: Partial<AllocationPlanDetailWithRelations>) => {
    try {
      // If status is being set to 'received', delete the record instead of updating
      // (the database trigger will have already transferred it to one_db)
      if (updates.status === 'received') {
        // First update to 'received' to trigger the one_db transfer
        const { error: updateError } = await supabase
          .from('allocation_plan_details')
          .update(updates)
          .eq('id', id)

        if (updateError) throw updateError

        // Then delete the record from allocation_plan_details
        const { error: deleteError } = await supabase
          .from('allocation_plan_details')
          .delete()
          .eq('id', id)

        if (deleteError) throw deleteError
      } else if (updates.status === 'sent') {
        // Marcar enviado dispara la transferencia a one_db y avisos: va directo y NO entra en la pila de Deshacer
        const { error } = await supabase
          .from('allocation_plan_details')
          .update(updates)
          .eq('id', id)

        if (error) throw error
      } else {
        // Edición normal: por RPC para que quede en la pila de Deshacer. Si el parche no trae ninguna columna
        // real no hay nada que cambiar (la RPC rechazaría el cambio vacío).
        const patch = toColumnPatch(updates as Record<string, any>)
        if (Object.keys(patch).length === 0) return
        const { error } = await supabase.rpc('plan_action_update', {
          p_ids: [id],
          p_patch: patch,
          p_action: 'edit',
        })

        if (error) throw error
      }

      await fetchAll()
    } catch (err: any) {
      throw new Error(`Failed to update detail: ${err.message}`)
    }
  }

  const bulkUpdateDetails = async (
    ids: string[],
    updates: Partial<AllocationPlanDetailWithRelations>,
    action: 'update' | 'cancel' = 'update'
  ) => {
    try {
      if (!ids || ids.length === 0) return
      const { error } = await supabase.rpc('plan_action_update', {
        p_ids: ids,
        p_patch: toColumnPatch(updates as Record<string, any>),
        p_action: action,
      })

      if (error) throw error
      await fetchAll()
    } catch (err: any) {
      throw new Error(`Failed to bulk update details: ${err.message}`)
    }
  }

  // deferredIds: filas 'deferred' de la lista (muestras por compensar, tabla deferred_samples). Se borran junto
  // con las demás en una sola RPC (plan_action_delete), que además deja la acción en la pila de Deshacer.
  const bulkDeleteDetails = async (ids: string[], deferredIds: string[] = []) => {
    try {
      // Validate IDs
      if ((!ids || ids.length === 0) && deferredIds.length === 0) {
        throw new Error('No IDs provided for deletion')
      }

      // Filter out invalid IDs
      const validIds = (ids || []).filter(id => id && typeof id === 'string' && id.length > 0)
      const validDeferred = deferredIds.filter(id => id && typeof id === 'string' && id.length > 0)

      if (validIds.length === 0 && validDeferred.length === 0) {
        throw new Error('No valid IDs provided for deletion')
      }

      const { error } = await supabase.rpc('plan_action_delete', {
        p_detail_ids: validIds,
        p_deferred_ids: validDeferred,
      })
      if (error) throw error
      if (validDeferred.length > 0) notifyDeferredSamplesChanged()

      await fetchAll()
    } catch (err: any) {
      console.error('Bulk delete error:', err)
      throw new Error(`Failed to bulk delete details: ${err.message}`)
    }
  }

  // Opciones de gestión: solo maestros utilizables; panelistas dados de baja fuera (los temporalmente no
  // disponibles siguen, como en el generador)
  const activeCarriers = useMemo(() => usableOnly(carriers), [carriers])
  const activeProducts = useMemo(() => usableOnly(products), [products])
  const activeCities = useMemo(() => usableOnly(cities), [cities])
  const activeNodes = useMemo(() => usableOnly(nodes), [nodes])
  const activePanelists = useMemo(() => panelists.filter((p) => p.status !== 'inactive'), [panelists])

  const getNodesByCity = (cityId: string) => {
    return activeNodes.filter((node) => node.city_id === cityId)
  }

  const createDetail = async (newDetail: any) => {
    try {
      // Get account_id from current user
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('User not authenticated')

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

      // Only include fields that exist in allocation_plan_details table
      const validFields = {
        plan_id: newDetail.plan_id,
        account_id: accountId,
        origin_node_id: newDetail.origin_node_id,
        destination_node_id: newDetail.destination_node_id,
        fecha_programada: newDetail.fecha_programada,
        week_number: newDetail.week_number,
        month: newDetail.month,
        year: newDetail.year,
        status: newDetail.status || 'pending',
        tag_id: newDetail.tag_id || null,
      }

      const { data: newId, error } = await supabase.rpc('plan_action_create', { p_row: validFields })
      if (error) throw error

      const { data, error: readError } = await supabase
        .from('allocation_plan_details')
        .select()
        .eq('id', newId)
        .single()
      if (readError) throw readError

      // Refresh data after creation
      await fetchAll()
      
      return data
    } catch (err: any) {
      console.error('Error creating allocation plan detail:', err)
      throw err
    }
  }

  const markAsSent = async (
    detailId: string,
    data: {
      tag_id: string
      sent_at: string
      origin_panelist_id: string
      origin_panelist_name: string
    }
  ) => {
    try {
      // 1. Get allocation plan detail
      const detail = details.find(d => d.id === detailId)
      if (!detail) throw new Error('Allocation plan detail not found')

      // 2. Get product_id from plan
      const plan = plans.find(p => p.id === detail.plan_id)
      if (!plan || !plan.product_id) throw new Error('Product not found for this allocation plan')

      // 3. Get materials needed for this product
      const { data: productMaterials, error: materialsError } = await supabase
        .from('product_materials')
        .select('material_id, quantity, material_catalog(*)')
        .eq('product_id', plan.product_id)

      if (materialsError) throw materialsError

      if (!productMaterials || productMaterials.length === 0) {
        console.warn('No materials defined for this product')
      } else {
        // 4. For each material, deduct from panelist stock
        for (const pm of productMaterials) {
          // 4a. Get current stock of panelist
          const { data: currentStock } = await supabase
            .from('panelist_material_stocks')
            .select('id, quantity')
            .eq('panelist_id', data.origin_panelist_id)
            .eq('material_id', pm.material_id)
            .maybeSingle()

          const currentQuantity = currentStock?.quantity || 0
          const newQuantity = currentQuantity - pm.quantity

          // 4b. Update or create stock
          if (currentStock) {
            await supabase
              .from('panelist_material_stocks')
              .update({
                quantity: newQuantity,
                last_updated: new Date().toISOString()
              })
              .eq('id', currentStock.id)
          } else {
            await supabase
              .from('panelist_material_stocks')
              .insert({
                account_id: detail.account_id,
                panelist_id: data.origin_panelist_id,
                material_id: pm.material_id,
                quantity: newQuantity,
                last_updated: new Date().toISOString()
              })
          }

          // 4c. Create material movement
          const isNegative = newQuantity < 0
          const catalog = pm.material_catalog as any
          const movementNotes = isNegative
            ? `⚠️ STOCK ALERT: Negative stock after allocation shipment. Current: ${newQuantity} ${catalog?.unit_measure || 'units'}. Material: ${catalog?.name || pm.material_id}. Panelist: ${data.origin_panelist_name}. Tag: ${data.tag_id}`
            : `Allocation shipment - Tag: ${data.tag_id}, Panelist: ${data.origin_panelist_name}`

          await supabase
            .from('material_movements')
            .insert({
              account_id: detail.account_id,
              material_id: pm.material_id,
              movement_type: 'allocation_shipment',
              quantity: pm.quantity,
              from_location_type: 'panelist',
              from_location_id: data.origin_panelist_id,
              to_location_type: 'in_transit',
              to_location_id: null,
              reference_id: detailId,
              reference_type: 'allocation_plan_detail',
              notes: movementNotes,
              created_by: null
            })

          // Create stock alert if negative
          if (isNegative) {
            await supabase
              .from('stock_alerts')
              .insert({
                account_id: detail.account_id,
                material_id: pm.material_id,
                alert_type: 'panelist_negative',
                location_id: data.origin_panelist_id,
                current_quantity: newQuantity,
                expected_quantity: pm.quantity,
                reference_id: detailId,
                reference_type: 'allocation_plan_detail',
                notes: movementNotes
              })
          }
        }
      }

      // 5. Update allocation_plan_details status
      await updateDetail(detailId, {
        ...data,
        status: 'sent'
      })

    } catch (err: any) {
      throw new Error(`Failed to mark as sent: ${err.message}`)
    }
  }

  return {
    details,
    plans,
    carriers: activeCarriers,
    products: activeProducts,
    cities: activeCities,
    nodes: activeNodes,
    panelists: activePanelists,
    loading,
    error,
    updateDetail,
    createDetail,
    markAsSent,
    bulkUpdateDetails,
    bulkDeleteDetails,
    getNodesByCity,
    refresh: fetchAll,
  }
}
