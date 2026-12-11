import { useState, useEffect, useMemo } from 'react'
import { supabase } from '@/lib/supabase'
import type { DeliveryStandardWithDetails, Carrier, Product, City } from '@/lib/types'
import { useEffectiveAccountId } from './useEffectiveAccountId'
import { useLatestRequest } from '@/lib/latestRequest'
import { fetchAllPages } from '@/lib/fetchAllPages'
import { runInChunks } from '@/lib/inChunks'
import { PARENT_STATUS, usableOnly } from '@/lib/activeMasters'

export function useDeliveryStandards() {
  const effectiveAccountId = useEffectiveAccountId()
  const beginLoad = useLatestRequest()
  const [standards, setStandards] = useState<DeliveryStandardWithDetails[]>([])
  const [carriers, setCarriers] = useState<Carrier[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [cities, setCities] = useState<City[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchAll = async () => {
    const isStale = beginLoad()
    try {
      setLoading(true)
      setError(null)

      // Standards are read in pages: a single query stops at 1000 rows (PostgREST max_rows).
      const standardsPage = (from: number, to: number) => {
        let q = supabase
          .from('delivery_standards')
          .select(`
          *,
          carrier:carriers(*),
          product:products(*),
          origin_city:cities!delivery_standards_origin_city_id_fkey(*),
          destination_city:cities!delivery_standards_destination_city_id_fkey(*)
        `)
        if (effectiveAccountId) q = q.eq('account_id', effectiveAccountId)
        return q.order('created_at', { ascending: false }).order('id').range(from, to)
      }

      // Se cargan también los inactivos (con el estado del padre) para poder mostrar marcado el valor de un
      // estándar ya guardado; las listas de opciones (carriers/products/cities) solo llevan los utilizables.
      let carriersQuery = supabase.from('carriers').select('*')
      let productsQuery = supabase.from('products').select(`*, ${PARENT_STATUS.products}`)
      let citiesQuery = supabase.from('cities').select(`*, ${PARENT_STATUS.cities}`)

      if (effectiveAccountId) {
        carriersQuery = carriersQuery.eq('account_id', effectiveAccountId)
        productsQuery = productsQuery.eq('account_id', effectiveAccountId)
        citiesQuery = citiesQuery.eq('account_id', effectiveAccountId)
      }

      const [standardsData, carriersRes, productsRes, citiesRes] = await Promise.all([
        fetchAllPages<DeliveryStandardWithDetails>(standardsPage),
        carriersQuery.order('name'),
        productsQuery.order('code'),
        citiesQuery.order('name'),
      ])

      if (isStale()) return
      if (carriersRes.error) throw carriersRes.error
      if (productsRes.error) throw productsRes.error
      if (citiesRes.error) throw citiesRes.error

      setStandards(standardsData)
      setCarriers(carriersRes.data || [])
      setProducts(productsRes.data || [])
      setCities(citiesRes.data || [])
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

  const createStandard = async (data: {
    carrier_id: string
    product_id: string
    origin_city_id: string
    destination_city_id: string
    standard_time?: number | null
    success_percentage?: number | null
    time_unit: 'hours' | 'days'
    cl_first_mile_time?: number
    cl_last_mile_time?: number
  }) => {
    const { error } = await supabase
      .from('delivery_standards')
      .insert(effectiveAccountId ? { ...data, account_id: effectiveAccountId } : data)
    if (error) throw error
    await fetchAll()
  }

  const generateCombinations = async (
    carrierIds?: string[],
    productIds?: string[],
    originCityIds?: string[],
    destinationCityIds?: string[]
  ) => {
    const { data, error } = await supabase.rpc('generate_delivery_standards', {
      p_carrier_ids: carrierIds && carrierIds.length > 0 ? carrierIds : null,
      p_product_ids: productIds && productIds.length > 0 ? productIds : null,
      p_origin_city_ids: originCityIds && originCityIds.length > 0 ? originCityIds : null,
      p_destination_city_ids: destinationCityIds && destinationCityIds.length > 0 ? destinationCityIds : null,
      p_account_id: effectiveAccountId ?? null,
    })

    if (error) throw error
    await fetchAll() // Refresh data
    return data[0] // Returns { inserted_count, skipped_count }
  }

  const updateStandard = async (
    id: string,
    data: {
      standard_time?: number | null
      success_percentage?: number | null
      time_unit?: 'hours' | 'days'
      cl_first_mile_time?: number
      cl_last_mile_time?: number
    }
  ) => {
    const { error } = await supabase
      .from('delivery_standards')
      .update(data)
      .eq('id', id)

    if (error) throw error
    await fetchAll()
  }

  const updateMultiple = async (
    ids: string[],
    data: {
      standard_time?: number | null
      success_percentage?: number | null
      time_unit?: 'hours' | 'days'
      cl_first_mile_time?: number
      cl_last_mile_time?: number
    }
  ) => {
    // In batches: ~1000 ids in one URL is rejected with "400 Bad Request".
    await runInChunks(ids, part => supabase.from('delivery_standards').update(data).in('id', part))
    await fetchAll()
  }

  const deleteStandard = async (id: string) => {
    const { error } = await supabase.from('delivery_standards').delete().eq('id', id)
    if (error) throw error
    await fetchAll()
  }

  const deleteMultiple = async (ids: string[]) => {
    await runInChunks(ids, part => supabase.from('delivery_standards').delete().in('id', part))
    await fetchAll()
  }

  const activeCarriers = useMemo(() => usableOnly(carriers), [carriers])
  const activeProducts = useMemo(() => usableOnly(products), [products])
  const activeCities = useMemo(() => usableOnly(cities), [cities])

  return {
    standards,
    carriers: activeCarriers,
    products: activeProducts,
    cities: activeCities,
    allCarriers: carriers,
    allProducts: products,
    allCities: cities,
    loading,
    error,
    createStandard,
    generateCombinations,
    updateStandard,
    updateMultiple,
    deleteStandard,
    deleteMultiple,
    refresh: fetchAll,
  }
}
