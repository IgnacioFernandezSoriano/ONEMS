-- Balanceo: las tres RPCs de lectura de la pantalla de balanceo aceptan filtro de ciudades (modo
-- only_between / except_between / exclude, ver balance_route_allowed) y de producto; by_day devuelve ademas
-- over_cap (el nodo y dia superan alguna regla balance_cap_rules de la cuenta). Con todos los filtros NULL el
-- resultado es el de antes.
--   * Cambia la firma => DROP de la vieja + CREATE + REVOKE/GRANT (nunca CREATE OR REPLACE con parametros nuevos).
--   * over_cap cuenta todas las filas no canceladas de planes activos (cualquier producto, enviadas incluidas),
--     dia = fecha_programada, nodo = origen, SIN aplicar los filtros. De las reglas se ignoran las ciudades
--     inexistentes o inactivas; una regla que se queda sin ciudades se descarta (lista vacia = todas las rutas).
--   * Ruta de un envio = (ciudad del nodo origen, ciudad del nodo destino).
--   * Reglas de tope: public.balance_cap_rules_clean (misma lectura defensiva que el motor).

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- ------------------------------------------------------------------------------------------------ huella
-- Si el cuerpo vivo de alguna de las tres funciones que se sustituyen no es el del repo, se detiene sin tocar nada.
DO $$
DECLARE r record; v_oid regprocedure; v_bad text := '';
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('rpc_get_node_load_by_day(uuid,date,date)', '06e9bd3d6aa6d52ee6f5d5cf13328e02'),
    ('rpc_get_node_load_by_period(uuid,date,date,numeric,numeric)', '5bb7dc140115201f156382e89bb51e30'),
    ('rpc_balance_cities_pending(uuid,date,date)', '7feb4499af6a7da9f84c6ba334ef96b6')
  ) h(sig, md5) LOOP
    v_oid := to_regprocedure('public.' || r.sig);
    IF v_oid IS NULL THEN
      v_bad := v_bad || ' ' || r.sig || ' (no existe)';
    ELSIF (SELECT md5(regexp_replace(p.prosrc, '\s', '', 'g')) FROM pg_proc p WHERE p.oid = v_oid) <> r.md5 THEN
      v_bad := v_bad || ' ' || r.sig;
    END IF;
  END LOOP;
  IF v_bad <> '' THEN
    RAISE EXCEPTION 'El cuerpo vivo difiere del repo, revisar antes de aplicar:%', v_bad;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.rpc_get_node_load_by_day(uuid, date, date);
DROP FUNCTION IF EXISTS public.rpc_get_node_load_by_period(uuid, date, date, numeric, numeric);
DROP FUNCTION IF EXISTS public.rpc_balance_cities_pending(uuid, date, date);

CREATE FUNCTION public.rpc_get_node_load_by_day(
  p_account_id uuid, p_start_date date, p_end_date date,
  p_city_filter_ids uuid[] DEFAULT NULL, p_city_filter_mode text DEFAULT NULL, p_product_id uuid DEFAULT NULL)
RETURNS TABLE(city_id uuid, city_name text, node_id uuid, node_code text, panelist_name text, day date,
              shipment_count integer, pending_count integer, is_working_day boolean, is_unavailable boolean,
              over_cap boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_superadmin()
     AND p_account_id IS DISTINCT FROM (SELECT p.account_id FROM public.profiles p WHERE p.id = auth.uid()) THEN
    RAISE EXCEPTION 'No autorizado para esta cuenta' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH days AS (
    SELECT d::date AS d, public.is_account_working_day(p_account_id, d::date) AS wd
      FROM generate_series(p_start_date, p_end_date, interval '1 day') d
  ),
  nds AS (
    SELECT n.id, n.auto_id, c.id AS cid, c.name AS cname,
           (SELECT pa.name::text FROM public.panelists pa
             WHERE pa.node_id = n.id AND pa.account_id = p_account_id AND pa.status = 'active'
             ORDER BY pa.created_at LIMIT 1) AS pname
      FROM public.nodes n
      JOIN public.cities c ON c.id = n.city_id AND c.account_id = p_account_id
     WHERE n.account_id = p_account_id
       -- con filtro de ciudades: solo ciudades con alguna ruta permitida
       AND (p_city_filter_ids IS NULL OR cardinality(p_city_filter_ids) = 0
            OR EXISTS (SELECT 1 FROM public.cities dc
                        WHERE dc.account_id = p_account_id
                          AND public.balance_route_allowed(c.id, dc.id, p_city_filter_ids, p_city_filter_mode)))
  ),
  ship AS (
    SELECT a.origin_node_id AS nid, a.fecha_programada AS d,
           count(*)::int AS total, (count(*) FILTER (WHERE a.status = 'pending'))::int AS pend
      FROM public.allocation_plan_details a
      JOIN public.nodes onode ON onode.id = a.origin_node_id
      LEFT JOIN public.nodes dnode ON dnode.id = a.destination_node_id
     WHERE a.account_id = p_account_id
       AND a.status <> 'cancelled'
       AND a.fecha_programada BETWEEN p_start_date AND p_end_date
       AND (p_product_id IS NULL OR EXISTS (SELECT 1 FROM public.allocation_plans ap
                                             WHERE ap.id = a.plan_id AND ap.product_id = p_product_id))
       AND (p_city_filter_ids IS NULL OR cardinality(p_city_filter_ids) = 0
            OR COALESCE(public.balance_route_allowed(onode.city_id, dnode.city_id, p_city_filter_ids, p_city_filter_mode), false))
     GROUP BY a.origin_node_id, a.fecha_programada
  ),
  -- reglas de tope de la cuenta (lectura defensiva compartida con el motor: reglas mal formadas se ignoran,
  -- sin ciudades inexistentes/inactivas; se descartan las que quedan vacias)
  rules AS (
    SELECT cr.rule_no AS rn, cr.mode, cr.maxn AS mx, cr.ids
      FROM public.balance_cap_rules_clean(p_account_id) cr
  ),
  capped AS (
    SELECT DISTINCT cc.nid, cc.d
      FROM (
        SELECT a.origin_node_id AS nid, a.fecha_programada AS d, rl.rn, rl.mx, count(*) AS n
          FROM public.allocation_plan_details a
          JOIN public.allocation_plans ap ON ap.id = a.plan_id AND ap.status = 'active'
          JOIN public.nodes onode ON onode.id = a.origin_node_id
          LEFT JOIN public.nodes dnode ON dnode.id = a.destination_node_id
          JOIN rules rl ON cardinality(rl.ids) > 0 AND rl.mx IS NOT NULL
                       AND public.balance_route_allowed(onode.city_id, dnode.city_id, rl.ids, rl.mode)
         WHERE a.account_id = p_account_id
           AND a.status <> 'cancelled'
           AND a.fecha_programada BETWEEN p_start_date AND p_end_date
         GROUP BY a.origin_node_id, a.fecha_programada, rl.rn, rl.mx
      ) cc
     WHERE cc.n > cc.mx
  ),
  una AS (
    SELECT DISTINCT pa.node_id AS nid, dd.d
      FROM public.panelist_unavailability u
      JOIN public.panelists pa ON pa.id = u.panelist_id AND pa.account_id = p_account_id AND pa.status = 'active'
      JOIN days dd ON dd.d BETWEEN u.start_date AND u.end_date
     WHERE u.account_id = p_account_id AND u.status = 'active' AND pa.node_id IS NOT NULL
  )
  SELECT nds.cid, nds.cname, nds.id, nds.auto_id, nds.pname, days.d,
         COALESCE(ship.total, 0), COALESCE(ship.pend, 0), days.wd, (una.nid IS NOT NULL),
         (capped.nid IS NOT NULL)
    FROM nds
    CROSS JOIN days
    LEFT JOIN ship   ON ship.nid   = nds.id AND ship.d   = days.d
    LEFT JOIN una    ON una.nid    = nds.id AND una.d    = days.d
    LEFT JOIN capped ON capped.nid = nds.id AND capped.d = days.d
   -- Orden total (auto_id es unico por cuenta): el cliente pagina con .range() porque PostgREST corta el
   -- resultado (max_rows) y una cuenta grande tiene mas de 10k filas nodo x dia.
   ORDER BY nds.cname, nds.auto_id, days.d;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_get_node_load_by_day(uuid, date, date, uuid[], text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_get_node_load_by_day(uuid, date, date, uuid[], text, uuid) TO authenticated, service_role;


CREATE FUNCTION public.rpc_get_node_load_by_period(p_account_id uuid, p_start_date date, p_end_date date, p_reference_load numeric DEFAULT 6, p_deviation_percent numeric DEFAULT 20,
  p_city_filter_ids uuid[] DEFAULT NULL, p_city_filter_mode text DEFAULT NULL, p_product_id uuid DEFAULT NULL)
 RETURNS TABLE(account_id uuid, node_id uuid, node_code text, panelist_name text, city_name text, city_id uuid, week_number integer, week_start_date date, week_end_date date, shipment_count integer, sent_count integer, received_count integer, pending_count integer, city_weekly_avg numeric, city_weekly_stddev numeric, city_weekly_total integer, city_node_count integer, city_period_avg numeric, city_period_stddev numeric, city_period_total integer, total_weeks_in_period integer, saturation_level text, load_percentage numeric, excess_load numeric, reference_load numeric, deviation_threshold numeric, node_period_avg numeric)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_total_weeks INTEGER;
  v_high_threshold NUMERIC;
  v_saturated_threshold NUMERIC;
BEGIN
  -- Guarda de cuenta (igual que rpc_get_node_load_by_day): con sesion de usuario solo miembros de la cuenta o superadmin.
  IF auth.uid() IS NOT NULL AND NOT public.is_superadmin()
     AND p_account_id IS DISTINCT FROM (SELECT p.account_id FROM public.profiles p WHERE p.id = auth.uid()) THEN
    RAISE EXCEPTION 'No autorizado para esta cuenta' USING ERRCODE = '42501';
  END IF;

  -- Calculate total weeks in the period
  v_total_weeks := CEIL((p_end_date - p_start_date + 1) / 7.0);

  -- Calculate thresholds based on reference and deviation
  v_high_threshold := p_reference_load * (1 + p_deviation_percent / 100.0);
  v_saturated_threshold := p_reference_load * (1 + (p_deviation_percent * 1.5) / 100.0);

  RETURN QUERY
  WITH
  -- Get all weeks in the period
  week_series AS (
    SELECT
      generate_series(
        date_trunc('week', p_start_date::timestamp),
        date_trunc('week', p_end_date::timestamp),
        '1 week'::interval
      )::date AS week_start
  ),
  weeks_numbered AS (
    SELECT
      week_start,
      (week_start + interval '6 days')::date AS week_end,
      EXTRACT(WEEK FROM week_start)::INTEGER AS week_num
    FROM week_series
    WHERE week_start <= p_end_date
      AND (week_start + interval '6 days')::date >= p_start_date
  ),
  -- Get shipments from allocation_plan_details grouped by node and week
  -- Count shipments where this node is ORIGIN (sent shipments)
  shipments_by_week AS (
    SELECT
      p_account_id AS account_id,
      n.id AS node_id,
      n.auto_id AS node_code,
      pan.name::TEXT AS panelist_name,
      c.name AS city_name,
      c.id AS city_id,
      w.week_num,
      w.week_start,
      w.week_end,
      -- Count shipments where this node is origin
      COUNT(DISTINCT apd.id) AS shipment_count,
      -- Sent: where node is origin
      COUNT(DISTINCT apd.id) AS sent_count,
      -- Received: envíos donde el nodo es DESTINO en la misma ventana de la semana.
      -- Subconsulta correlacionada (n.id, w.* son columnas de agrupación) para no
      -- multiplicar filas con el JOIN de origen y no alterar sent_count.
      (SELECT COUNT(DISTINCT apd_r.id)
         FROM allocation_plan_details apd_r
         WHERE apd_r.destination_node_id = n.id
           AND apd_r.account_id = p_account_id
           AND apd_r.fecha_programada >= GREATEST(w.week_start, p_start_date)
           AND apd_r.fecha_programada <= LEAST(w.week_end, p_end_date)
           AND (p_product_id IS NULL OR EXISTS (SELECT 1 FROM allocation_plans ap_r
                                                 WHERE ap_r.id = apd_r.plan_id AND ap_r.product_id = p_product_id))
           AND (p_city_filter_ids IS NULL OR cardinality(p_city_filter_ids) = 0
                OR COALESCE(balance_route_allowed(
                     (SELECT no_r.city_id FROM nodes no_r WHERE no_r.id = apd_r.origin_node_id),
                     n.city_id, p_city_filter_ids, p_city_filter_mode), false)))::INTEGER AS received_count,
      -- Pending: status = pending/assigned/planned
      COUNT(DISTINCT CASE
        WHEN apd.status IN ('pending', 'assigned', 'planned')
        THEN apd.id
      END) AS pending_count
    FROM weeks_numbered w
    CROSS JOIN nodes n
    LEFT JOIN panelists pan ON pan.node_id = n.id AND pan.status = 'active' AND pan.account_id = p_account_id
    LEFT JOIN allocation_plan_details apd ON
      apd.origin_node_id = n.id AND
      apd.account_id = p_account_id AND
      apd.fecha_programada >= GREATEST(w.week_start, p_start_date) AND
      apd.fecha_programada <= LEAST(w.week_end, p_end_date) AND
      (p_product_id IS NULL OR EXISTS (SELECT 1 FROM allocation_plans ap_s
                                        WHERE ap_s.id = apd.plan_id AND ap_s.product_id = p_product_id)) AND
      (p_city_filter_ids IS NULL OR cardinality(p_city_filter_ids) = 0
       OR COALESCE(balance_route_allowed(
            n.city_id,
            (SELECT nd_s.city_id FROM nodes nd_s WHERE nd_s.id = apd.destination_node_id),
            p_city_filter_ids, p_city_filter_mode), false))
    LEFT JOIN cities c ON n.city_id = c.id
    WHERE n.account_id = p_account_id
      AND n.city_id IS NOT NULL
    GROUP BY n.id, n.auto_id, pan.name, c.name, c.id, w.week_num, w.week_start, w.week_end
  ),
  -- Calculate NODE period average (total shipments / number of weeks)
  node_period_avg AS (
    SELECT
      sbw_npa.node_id,
      sbw_npa.city_id,
      AVG(sbw_npa.shipment_count) AS period_avg
    FROM shipments_by_week sbw_npa
    GROUP BY sbw_npa.node_id, sbw_npa.city_id
  ),
  -- Calculate city-level statistics
  city_stats AS (
    SELECT
      sbw.city_id,
      sbw.week_num,
      AVG(sbw.shipment_count) AS weekly_avg,
      STDDEV(sbw.shipment_count) AS weekly_stddev,
      SUM(sbw.shipment_count) AS weekly_total,
      COUNT(DISTINCT sbw.node_id) AS node_count
    FROM shipments_by_week sbw
    GROUP BY sbw.city_id, sbw.week_num
  ),
  city_period_stats AS (
    SELECT
      npa.city_id,
      AVG(npa.period_avg) AS period_avg,
      STDDEV(npa.period_avg) AS period_stddev,
      (SELECT SUM(sbw3.shipment_count) FROM shipments_by_week sbw3 WHERE sbw3.city_id = npa.city_id) AS period_total,
      COUNT(DISTINCT npa.node_id) AS node_count
    FROM node_period_avg npa
    GROUP BY npa.city_id
  )
  -- Final result with saturation classification based on NODE PERIOD AVERAGE
  SELECT
    p_account_id AS account_id,
    sbw.node_id,
    sbw.node_code,
    sbw.panelist_name,
    sbw.city_name,
    sbw.city_id,
    sbw.week_num::INTEGER,
    sbw.week_start,
    sbw.week_end,
    sbw.shipment_count::INTEGER,
    sbw.sent_count::INTEGER,
    sbw.received_count::INTEGER,
    sbw.pending_count::INTEGER,
    COALESCE(cs.weekly_avg, 0)::NUMERIC AS city_weekly_avg,
    COALESCE(cs.weekly_stddev, 0)::NUMERIC AS city_weekly_stddev,
    COALESCE(cs.weekly_total, 0)::INTEGER AS city_weekly_total,
    COALESCE(cs.node_count, 0)::INTEGER AS city_node_count,
    COALESCE(cps.period_avg, 0)::NUMERIC AS city_period_avg,
    COALESCE(cps.period_stddev, 0)::NUMERIC AS city_period_stddev,
    COALESCE(cps.period_total, 0)::INTEGER AS city_period_total,
    v_total_weeks AS total_weeks_in_period,
    -- Classify based on NODE PERIOD AVERAGE, not individual week
    CASE
      WHEN COALESCE(npa.period_avg, 0) >= v_saturated_threshold THEN 'saturated'
      WHEN COALESCE(npa.period_avg, 0) >= v_high_threshold THEN 'high'
      ELSE 'normal'
    END AS saturation_level,
    CASE
      WHEN p_reference_load > 0 THEN (COALESCE(npa.period_avg, 0) / p_reference_load * 100)
      ELSE 0
    END AS load_percentage,
    CASE
      WHEN COALESCE(npa.period_avg, 0) > p_reference_load THEN (COALESCE(npa.period_avg, 0) - p_reference_load)
      ELSE 0
    END AS excess_load,
    p_reference_load AS reference_load,
    v_high_threshold AS deviation_threshold,
    COALESCE(npa.period_avg, 0)::NUMERIC AS node_period_avg
  FROM shipments_by_week sbw
  LEFT JOIN node_period_avg npa ON sbw.node_id = npa.node_id
  LEFT JOIN city_stats cs ON sbw.city_id = cs.city_id AND sbw.week_num = cs.week_num
  LEFT JOIN city_period_stats cps ON sbw.city_id = cps.city_id
  WHERE sbw.week_start <= p_end_date AND sbw.week_end >= p_start_date
  ORDER BY sbw.city_name, sbw.week_num, sbw.node_code;
END;
$function$;
REVOKE ALL ON FUNCTION public.rpc_get_node_load_by_period(uuid, date, date, numeric, numeric, uuid[], text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_get_node_load_by_period(uuid, date, date, numeric, numeric, uuid[], text, uuid) TO authenticated, service_role;


-- rpc_balance_cities_pending: solo ciudades con alguna ruta permitida; los pendientes respetan los filtros.
CREATE FUNCTION public.rpc_balance_cities_pending(
  p_account_id uuid, p_start_date date, p_end_date date,
  p_city_filter_ids uuid[] DEFAULT NULL, p_city_filter_mode text DEFAULT NULL, p_product_id uuid DEFAULT NULL)
RETURNS TABLE(city_id uuid, city_name text, pending_count integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_superadmin()
     AND p_account_id IS DISTINCT FROM (SELECT p.account_id FROM public.profiles p WHERE p.id = auth.uid()) THEN
    RAISE EXCEPTION 'No autorizado para esta cuenta' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT c.id, c.name::text, COALESCE(x.n, 0)::int
    FROM public.cities c
    LEFT JOIN public.account_config ac ON ac.account_id = c.account_id
    LEFT JOIN (SELECT n.city_id AS cid, count(*) AS n
                 FROM public.allocation_plan_details a
                 JOIN public.nodes n ON n.id = a.origin_node_id AND n.account_id = p_account_id
                 LEFT JOIN public.nodes dn ON dn.id = a.destination_node_id
                WHERE a.account_id = p_account_id
                  AND a.status = 'pending'
                  AND a.fecha_programada BETWEEN p_start_date AND p_end_date
                  AND (p_product_id IS NULL OR EXISTS (SELECT 1 FROM public.allocation_plans ap
                                                        WHERE ap.id = a.plan_id AND ap.product_id = p_product_id))
                  AND (p_city_filter_ids IS NULL OR cardinality(p_city_filter_ids) = 0
                       OR COALESCE(public.balance_route_allowed(n.city_id, dn.city_id, p_city_filter_ids, p_city_filter_mode), false))
                GROUP BY n.city_id) x ON x.cid = c.id
   WHERE c.account_id = p_account_id
     AND (x.n > 0 OR COALESCE(c.pobox_enabled, ac.pobox_enabled, false))
     AND (p_city_filter_ids IS NULL OR cardinality(p_city_filter_ids) = 0
          OR EXISTS (SELECT 1 FROM public.cities dc
                      WHERE dc.account_id = p_account_id
                        AND public.balance_route_allowed(c.id, dc.id, p_city_filter_ids, p_city_filter_mode)))
   ORDER BY c.name, c.id;
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_balance_cities_pending(uuid, date, date, uuid[], text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_balance_cities_pending(uuid, date, date, uuid[], text, uuid) TO authenticated, service_role;
