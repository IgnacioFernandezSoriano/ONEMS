-- Balanceo: topes diarios por nodo (balance_cap_rules) y filtros de ciudades/producto en rpc_balance_city_v2.
-- Spec: docs/superpowers/specs/2026-12-18-balanceo-topes-y-filtros-design.md
--
-- Parte del cuerpo de 20261119100200_account_access_writes.sql (seccion 4d, con require_edit). Cambios:
--   * Firma nueva: + p_city_filter_ids uuid[], p_city_filter_mode text, p_product_id uuid, p_enforce_caps boolean
--     (todas con DEFAULT: las llamadas de 5 argumentos del agente de operaciones siguen igual, sin pasada 6C).
--   * Filtro: solo entran en el calculo (lb2_ship) las filas con ruta permitida y, si hay producto, de ese producto.
--     POBOX: el "dia cubierto" sigue contando todas las filas de la ciudad; solo crea en planes del producto y hacia
--     ciudades con ruta permitida. La reintroduccion solo coloca anotaciones dentro del filtro.
--   * Topes: lb2_rules (reglas de la cuenta sin ciudades inexistentes/inactivas; las vacias se descartan) y
--     lb2_capn (conteo por nodo, dia y regla). 6E: la equidad no lleva ninguna fila a un (nodo, dia) en su maximo
--     (se revierte a su celda original; con o sin p_enforce_caps; politica diaria). Restriccion al colocar en 6R (sustitucion y extra), 6P mover y
--     6P crear. Pasada 6C (solo con p_enforce_caps): cancelar 'pobox', mover 'plan'/'compensation' al dia mas
--     cercano con hueco del mismo mes y apartar (deferred_samples, motivo 'daily_cap') si no hay; avisos
--     over_cap_unfixable / over_cap_outside_filter. Politica semanal: la pasada 6C solo avisa (over_cap_weekly_policy).
--   * Resultado: + caps {rules, pobox_cancelled, plan_moved, plan_deferred, over_cap_unfixable,
--     over_cap_outside_filter, over_cap_weekly_policy}; deferred.by_reason + daily_cap.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- ------------------------------------------------------------------------------------------------ huella
-- Si el cuerpo vivo no es el del repo (20261119100200, seccion 4d), se detiene sin tocar nada.
DO $$
DECLARE r record; v_oid regprocedure; v_bad text := '';
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('rpc_balance_city_v2(uuid,date,date,boolean,date)', 'f020ee1306a4d4f6c53be12856d12844')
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

DROP FUNCTION public.rpc_balance_city_v2(uuid, date, date, boolean, date);

CREATE FUNCTION public.rpc_balance_city_v2(p_city_id uuid, p_start_date date, p_end_date date, p_apply_changes boolean DEFAULT false, p_fence_until date DEFAULT NULL::date,
  p_city_filter_ids uuid[] DEFAULT NULL, p_city_filter_mode text DEFAULT NULL, p_product_id uuid DEFAULT NULL,
  p_enforce_caps boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_account_id    uuid;
  v_tz            text;
  v_today         date;
  v_from          date;
  v_fence         date;   -- ultimo dia congelado (NULL = sin fence)
  v_pb_replaced   integer := 0;   -- filas 'pobox' convertidas en 'compensation'
  v_pb_conv       integer := 0;
  v_offset        integer;
  v_date_policy   text;
  v_pobox         boolean;
  v_n_nodes       integer;
  v_had_remainder boolean := false;
  v_total         integer;
  v_stddev_before numeric := 0;
  v_stddev_after  numeric := 0;
  v_improvement   numeric := 0;
  v_movements     jsonb;
  v_movements_count integer := 0;
  v_matrix_before jsonb;
  v_matrix_after  jsonb;
  v_warnings      jsonb;
  v_conf          record;
  v_cur           record;
  v_other         record;
  -- POBOX
  v_day           date;
  v_wk            date;
  v_mv_id         uuid;
  v_mv_cell       integer;
  v_plan          uuid;
  v_org_node      uuid;
  v_org_cell      integer;
  v_dst_node      uuid;
  v_new_id        uuid;
  v_fb_cell       integer;
  v_pb_missing    integer := 0;
  v_pb_moved      integer := 0;
  v_pb_created    integer := 0;
  v_pb_uncovered  integer := 0;
  v_pb_unc_dates  text[] := '{}';
  -- Muestras por compensar (fase 0)
  v_def_removed    integer := 0;
  v_def_origin     integer := 0;
  v_def_dest       integer := 0;
  v_def_day        integer := 0;
  v_def_reassigned integer := 0;
  v_def_waiting    integer := 0;
  v_def_ins        integer := 0;
  v_def_del        integer := 0;
  v_def_blocked    integer := 0;
  v_def_bad        text;
  -- Reintroduccion (fase R y POBOX)
  v_rc             record;
  v_rc_any         boolean := false;   -- la ciudad tiene anotaciones pendientes (existe lb2_rcand)
  v_r_onode        uuid;
  v_r_dnode        uuid;
  v_r_day          date;
  v_r_cell         integer;
  v_reint          integer := 0;
  v_reint_ins      integer := 0;
  v_reint_upd      integer := 0;
  v_pb_reint       integer := 0;
  v_wait_by        jsonb;
  -- Filtros y topes diarios por nodo (2026-12-18)
  v_filter         boolean := COALESCE(cardinality(p_city_filter_ids), 0) > 0;
  v_cap_rules      integer := 0;
  v_cap_cancelled  integer := 0;
  v_cap_moved      integer := 0;
  v_cap_deferred   integer := 0;
  v_cap_unfix      integer := 0;
  v_cap_outside    integer := 0;
  v_cap_weekly     integer := 0;
  v_mv_from        date;
  v_mv_dcity       uuid;
  v_mv_node        uuid;
  v_mv_capon       boolean;
  v_cap            record;
  v_cn             integer;
  v_eq             record;   -- 6E: fila movida por la equidad
BEGIN
  SELECT c.account_id, COALESCE(a.timezone, 'UTC'), c.balance_rotation_offset
    INTO v_account_id, v_tz, v_offset
    FROM public.cities c JOIN public.accounts a ON a.id = c.account_id
   WHERE c.id = p_city_id;

  IF v_account_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'City not found', 'message', 'City not found',
      'movements_count', 0, 'stddev_before', 0, 'stddev_after', 0, 'improvement_percentage', 0,
      'movements', '[]'::jsonb, 'matrix_before', '[]'::jsonb, 'matrix_after', '[]'::jsonb, 'warnings', '[]'::jsonb,
      'policy', jsonb_build_object('date_policy', NULL, 'pobox_enabled', NULL),
      'pobox', jsonb_build_object('days_missing', 0, 'days_moved', 0, 'days_created', 0, 'days_uncovered', 0,
                                  'days_reintroduced', 0),
      'fence_until', NULL,
      'deferred', jsonb_build_object('removed', 0, 'reassigned_dest', 0, 'reintroduced', 0, 'replaced_pobox', 0,
                                     'waiting', 0, 'blocked', 0,
                                     'by_reason', jsonb_build_object('origin_no_panelist', 0, 'dest_no_panelist', 0,
                                                                     'no_valid_day', 0, 'daily_cap', 0),
                                     'waiting_by_reason', jsonb_build_object('no_origin_panelist', 0, 'no_dest_panelist', 0,
                                                                             'no_capacity', 0, 'plan_inactive', 0,
                                                                             'outside_period', 0)),
      'caps', jsonb_build_object('rules', 0, 'pobox_cancelled', 0, 'plan_moved', 0, 'plan_deferred', 0,
                                 'over_cap_unfixable', 0, 'over_cap_outside_filter', 0, 'over_cap_weekly_policy', 0));
  END IF;

  -- Guarda de cuenta (igual que rpc_get_node_load_by_day): con sesion de usuario solo miembros de la cuenta
  -- de la ciudad o superadmin; auth.uid() NULL = llamada interna / service_role.
  IF auth.uid() IS NOT NULL AND NOT public.is_superadmin()
     AND v_account_id IS DISTINCT FROM (SELECT p.account_id FROM public.profiles p WHERE p.id = auth.uid()) THEN
    RAISE EXCEPTION 'No autorizado para esta cuenta' USING ERRCODE = '42501';
  END IF;
  PERFORM public.require_edit(v_account_id, 'load_balancing');  -- fase 3: derecho Edit/View de la matriz

  -- Dos aplicaciones concurrentes sobre la misma ciudad se serializan (la segunda calcula sobre lo que dejo la
  -- primera). La vista previa no bloquea. El offset se relee tras el bloqueo.
  IF p_apply_changes THEN
    PERFORM pg_advisory_xact_lock(hashtext(p_city_id::text));
    SELECT c.balance_rotation_offset INTO v_offset FROM public.cities c WHERE c.id = p_city_id;
  END IF;

  SELECT ep.date_policy, ep.pobox_enabled INTO v_date_policy, v_pobox
    FROM public.effective_city_policy(p_city_id) ep;
  v_today := (now() AT TIME ZONE v_tz)::date;
  -- Fence: de hoy a p_fence_until (incluidos) no se toca nada; se reparte desde el dia siguiente.
  v_fence := CASE WHEN p_fence_until >= v_today THEN p_fence_until END;
  v_from  := GREATEST(p_start_date, v_today, COALESCE(v_fence + 1, v_today));   -- nunca en el pasado ni en el fence

  DROP TABLE IF EXISTS pg_temp.lb2_nodes, pg_temp.lb2_days, pg_temp.lb2_absent, pg_temp.lb2_cells, pg_temp.lb2_segs, pg_temp.lb2_ship,
                       pg_temp.lb2_new, pg_temp.lb2_pb, pg_temp.lb2_plans, pg_temp.lb2_routes, pg_temp.lb2_dest,
                       pg_temp.lb2_dabsent, pg_temp.lb2_dload, pg_temp.lb2_sdabs,
                       pg_temp.lb2_alt, pg_temp.lb2_altload, pg_temp.lb2_altabs, pg_temp.lb2_defer, pg_temp.lb2_hz,
                       pg_temp.lb2_reint, pg_temp.lb2_rcand, pg_temp.lb2_rload, pg_temp.lb2_rday,
                       pg_temp.lb2_rdest, pg_temp.lb2_rdslot, pg_temp.lb2_rpb, pg_temp.lb2_pshare,
                       pg_temp.lb2_rules, pg_temp.lb2_capbase, pg_temp.lb2_capn, pg_temp.lb2_cancel, pg_temp.lb2_capwarn;

  -- ===== 1-2. Nodos de la ciudad (todos, para codigos) y validez (activo + panelista activo).
  CREATE TEMP TABLE pg_temp.lb2_nodes (
    node_id uuid PRIMARY KEY, node_code text, all_rank integer, valid boolean, valid_rank integer,
    panelist_id uuid, panelist_name text
  ) ON COMMIT DROP;
  INSERT INTO pg_temp.lb2_nodes (node_id, node_code, all_rank, valid, panelist_id, panelist_name)
  SELECT n.id, n.auto_id, (row_number() OVER (ORDER BY n.auto_id, n.id))::int - 1,
         (n.status = 'active' AND pan.id IS NOT NULL), pan.id, pan.name::text
    FROM public.nodes n
    LEFT JOIN LATERAL (SELECT p.id, p.name FROM public.panelists p
                        WHERE p.node_id = n.id AND p.account_id = v_account_id AND p.status = 'active'
                        ORDER BY p.created_at, p.id LIMIT 1) pan ON true
   WHERE n.city_id = p_city_id AND n.account_id = v_account_id;
  UPDATE pg_temp.lb2_nodes t SET valid_rank = x.r
    FROM (SELECT node_id, (row_number() OVER (ORDER BY all_rank))::int - 1 AS r FROM pg_temp.lb2_nodes WHERE valid) x
   WHERE x.node_id = t.node_id;
  SELECT count(*) INTO v_n_nodes FROM pg_temp.lb2_nodes WHERE valid;

  -- Dias laborables de la cuenta en [v_from, fin].
  CREATE TEMP TABLE pg_temp.lb2_days (d date PRIMARY KEY, week_start date, month_start date) ON COMMIT DROP;
  INSERT INTO pg_temp.lb2_days
  SELECT g::date, date_trunc('week', g)::date, date_trunc('month', g)::date
    FROM generate_series(v_from, p_end_date, interval '1 day') g
   WHERE public.is_account_working_day(v_account_id, g::date);

  -- Ausencias activas (cualquier panelista activo del nodo, como la vista diaria).
  CREATE TEMP TABLE pg_temp.lb2_absent (node_id uuid, d date, PRIMARY KEY (node_id, d)) ON COMMIT DROP;
  INSERT INTO pg_temp.lb2_absent
  SELECT DISTINCT p.node_id, dd.d
    FROM public.panelist_unavailability u
    JOIN public.panelists p ON p.id = u.panelist_id AND p.account_id = v_account_id AND p.status = 'active'
    JOIN pg_temp.lb2_nodes n ON n.node_id = p.node_id AND n.valid
    JOIN pg_temp.lb2_days dd ON dd.d BETWEEN u.start_date AND u.end_date
   WHERE u.account_id = v_account_id AND u.status = 'active';

  -- ===== 4. Celdas. Tramo = (week_start, month_start).
  CREATE TEMP TABLE pg_temp.lb2_cells (
    cell_id serial PRIMARY KEY, node_id uuid, node_code text, valid_rank integer,
    week_start date, month_start date, cell_date date,
    day_idx integer, node_cells integer,
    current_load integer NOT NULL DEFAULT 0, target integer NOT NULL DEFAULT 0,
    kept integer NOT NULL DEFAULT 0, new_load integer NOT NULL DEFAULT 0,
    fixed integer NOT NULL DEFAULT 0,  -- envios congelados (no movibles) que ya estan en la celda
    -- el dia cae dentro de las fechas del plan de algun envio de la ciudad (si no, la celda no recibe objetivo)
    in_plan boolean NOT NULL DEFAULT true
  ) ON COMMIT DROP;
  IF v_date_policy = 'weekly' THEN
    INSERT INTO pg_temp.lb2_cells (node_id, node_code, valid_rank, week_start, month_start, cell_date)
    SELECT n.node_id, n.node_code, n.valid_rank, d.week_start, d.month_start, min(d.d)
      FROM pg_temp.lb2_nodes n CROSS JOIN pg_temp.lb2_days d
     WHERE n.valid AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_absent a WHERE a.node_id = n.node_id AND a.d = d.d)
     GROUP BY n.node_id, n.node_code, n.valid_rank, d.week_start, d.month_start
     ORDER BY n.valid_rank, d.week_start, d.month_start;
  ELSE
    INSERT INTO pg_temp.lb2_cells (node_id, node_code, valid_rank, week_start, month_start, cell_date)
    SELECT n.node_id, n.node_code, n.valid_rank, d.week_start, d.month_start, d.d
      FROM pg_temp.lb2_nodes n CROSS JOIN pg_temp.lb2_days d
     WHERE n.valid AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_absent a WHERE a.node_id = n.node_id AND a.d = d.d)
     ORDER BY n.valid_rank, d.d;
  END IF;
  CREATE INDEX ON pg_temp.lb2_cells (node_id, cell_date);
  -- Posicion del dia dentro del nodo y del tramo (para repartir los +1 en dias distintos).
  UPDATE pg_temp.lb2_cells c SET day_idx = x.i, node_cells = x.k
    FROM (SELECT cell_id,
                 (row_number() OVER (PARTITION BY node_id, week_start, month_start ORDER BY cell_date))::int - 1 AS i,
                 (count(*) OVER (PARTITION BY node_id, week_start, month_start))::int AS k
            FROM pg_temp.lb2_cells) x
   WHERE x.cell_id = c.cell_id;

  -- ===== 3. Envios pendientes de la ciudad en el periodo (origen en cualquier nodo de la ciudad).
  CREATE TEMP TABLE pg_temp.lb2_ship (
    id uuid PRIMARY KEY, cur_node uuid, cur_code text, cur_rank integer, dest_node uuid, fecha date,
    month_key date, cur_cell integer, new_cell integer, keep boolean NOT NULL DEFAULT false,
    od_conflict boolean NOT NULL DEFAULT false, pobox_move boolean NOT NULL DEFAULT false,
    dest_bad boolean NOT NULL DEFAULT false,
    -- congelado: no se puede mover (destino sin panelista activo, origen = destino sin arreglo o sin celda
    -- valida); se queda donde esta y cuenta como carga fija de su celda actual (si la tiene).
    frozen boolean NOT NULL DEFAULT false,
    dest_city uuid,
    -- fechas del plan del envio; NULL = sin restriccion (el envio ya esta fuera de su plan: dato incoherente que
    -- no se castiga borrandolo)
    plan_start date, plan_end date,
    pl_end date,   -- fin real del plan (para el horizonte de R3 cuando el envio esta fuera de su plan)
    def_blocked boolean NOT NULL DEFAULT false,   -- se apartaria pero tiene dependientes (R2): se queda
    -- fase 0: motivo para apartarlo al registro (NULL = se queda en el plan)
    defer_reason text,
    -- fase 0: destino reasignado dentro de la ciudad destino (dest_node ya es el nuevo)
    new_dest boolean NOT NULL DEFAULT false, new_dest_pid uuid, new_dest_pname text,
    -- muestra reintroducida (generation_source = 'compensation'); comp_frozen = fija en su hueco valido (R7)
    comp boolean NOT NULL DEFAULT false, comp_frozen boolean NOT NULL DEFAULT false,
    -- topes: cuenta para el tope (plan 'active'), fila 'pobox' (la unica que se cancela) y movida por la pasada 6C
    cap_on boolean NOT NULL DEFAULT false, is_pobox boolean NOT NULL DEFAULT false,
    cap_move boolean NOT NULL DEFAULT false
  ) ON COMMIT DROP;
  INSERT INTO pg_temp.lb2_ship (id, cur_node, cur_code, cur_rank, dest_node, dest_city, fecha, month_key, dest_bad,
                                plan_start, plan_end, pl_end, comp, cap_on, is_pobox)
  SELECT a.id, a.origin_node_id, n.node_code, n.all_rank, a.destination_node_id, dn.city_id, a.fecha_programada,
         date_trunc('month', GREATEST(a.fecha_programada, v_from))::date,
         -- destino sin panelista activo: ninguna fecha es valida para el (spec 5.3)
         NOT EXISTS (SELECT 1 FROM public.panelists p
                      WHERE p.node_id = a.destination_node_id AND p.account_id = v_account_id AND p.status = 'active'),
         CASE WHEN a.fecha_programada BETWEEN pl.start_date AND pl.end_date THEN pl.start_date END,
         CASE WHEN a.fecha_programada BETWEEN pl.start_date AND pl.end_date THEN pl.end_date END,
         pl.end_date, a.generation_source = 'compensation',
         COALESCE(pl.status = 'active', false), a.generation_source = 'pobox'
    FROM public.allocation_plan_details a
    JOIN pg_temp.lb2_nodes n ON n.node_id = a.origin_node_id
    LEFT JOIN public.nodes dn ON dn.id = a.destination_node_id
    LEFT JOIN public.allocation_plans pl ON pl.id = a.plan_id
   WHERE a.account_id = v_account_id
     AND a.status = 'pending'
     AND a.fecha_programada BETWEEN p_start_date AND p_end_date
     -- las del fence se quedan como estan (no entran en el calculo)
     AND (v_fence IS NULL OR a.fecha_programada NOT BETWEEN v_today AND v_fence)
     -- filtros: fuera del filtro no se toca (cuenta como carga fija para los topes, lb2_capbase)
     AND (NOT v_filter OR COALESCE(public.balance_route_allowed(p_city_id, dn.city_id, p_city_filter_ids, p_city_filter_mode), false))
     AND (p_product_id IS NULL OR pl.product_id = p_product_id);
  SELECT count(*) INTO v_total FROM pg_temp.lb2_ship;

  -- ===== 0. Muestras por compensar (spec 2026-10-28, 3.1). Orden de prioridad: origen, destino, dia.
  -- 0a. Ciudad sin ningun nodo valido: el origen no se puede reasignar => todas al registro.
  IF v_n_nodes = 0 THEN
    UPDATE pg_temp.lb2_ship SET defer_reason = 'origin_no_panelist' WHERE TRUE;
  END IF;

  -- 0b. Destino sin panelista activo: otro nodo activo con panelista activo de la MISMA ciudad destino (distinto
  -- del nodo origen), el de menos recepciones en la semana ISO del envio (empate: en el periodo, luego codigo);
  -- se prefieren los no ausentes ese dia. Sin alternativa => al registro.
  IF EXISTS (SELECT 1 FROM pg_temp.lb2_ship WHERE dest_bad AND defer_reason IS NULL) THEN
    CREATE TEMP TABLE pg_temp.lb2_alt (
      node_id uuid PRIMARY KEY, city_id uuid, node_code text, panelist_id uuid, panelist_name text
    ) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_alt
    SELECT n.id, n.city_id, n.auto_id, pan.id, pan.name::text
      FROM public.nodes n
      JOIN LATERAL (SELECT p.id, p.name FROM public.panelists p
                     WHERE p.node_id = n.id AND p.account_id = v_account_id AND p.status = 'active'
                     ORDER BY p.created_at, p.id LIMIT 1) pan ON true
     WHERE n.account_id = v_account_id AND n.status = 'active'
       AND n.city_id IN (SELECT DISTINCT s.dest_city FROM pg_temp.lb2_ship s WHERE s.dest_bad AND s.defer_reason IS NULL);

    UPDATE pg_temp.lb2_ship s SET defer_reason = 'dest_no_panelist'
     WHERE s.dest_bad AND s.defer_reason IS NULL
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_alt t WHERE t.city_id = s.dest_city AND t.node_id <> s.cur_node);

    IF EXISTS (SELECT 1 FROM pg_temp.lb2_ship WHERE dest_bad AND defer_reason IS NULL) THEN
      CREATE TEMP TABLE pg_temp.lb2_altload (node_id uuid, d date, n integer) ON COMMIT DROP;
      INSERT INTO pg_temp.lb2_altload
      SELECT a.destination_node_id, a.fecha_programada, count(*)::int
        FROM public.allocation_plan_details a
        JOIN pg_temp.lb2_alt t ON t.node_id = a.destination_node_id
       WHERE a.account_id = v_account_id AND a.status <> 'cancelled'
         AND a.fecha_programada BETWEEN date_trunc('week', p_start_date)::date AND p_end_date + 6
       GROUP BY a.destination_node_id, a.fecha_programada;
      CREATE INDEX ON pg_temp.lb2_altload (node_id, d);
      CREATE TEMP TABLE pg_temp.lb2_altabs (node_id uuid, d date, PRIMARY KEY (node_id, d)) ON COMMIT DROP;
      INSERT INTO pg_temp.lb2_altabs
      SELECT DISTINCT p.node_id, g::date
        FROM public.panelist_unavailability u
        JOIN public.panelists p ON p.id = u.panelist_id AND p.account_id = v_account_id AND p.status = 'active'
        JOIN pg_temp.lb2_alt t ON t.node_id = p.node_id
        CROSS JOIN LATERAL generate_series(GREATEST(u.start_date, p_start_date), LEAST(u.end_date, p_end_date),
                                           interval '1 day') g
       WHERE u.account_id = v_account_id AND u.status = 'active'
         AND u.start_date <= p_end_date AND u.end_date >= p_start_date;

      -- Uno a uno (por fecha) para que la carga de los ya reasignados cuente en los siguientes.
      FOR v_conf IN
        SELECT s.id FROM pg_temp.lb2_ship s WHERE s.dest_bad AND s.defer_reason IS NULL ORDER BY s.fecha, s.id
      LOOP
        SELECT s.fecha, s.cur_node, s.dest_city INTO v_cur FROM pg_temp.lb2_ship s WHERE s.id = v_conf.id;
        v_wk := date_trunc('week', v_cur.fecha)::date;
        SELECT t.node_id, t.panelist_id, t.panelist_name INTO v_other
          FROM pg_temp.lb2_alt t
         WHERE t.city_id = v_cur.dest_city AND t.node_id <> v_cur.cur_node
         ORDER BY EXISTS (SELECT 1 FROM pg_temp.lb2_altabs x WHERE x.node_id = t.node_id AND x.d = v_cur.fecha),
                  (SELECT COALESCE(sum(l.n), 0) FROM pg_temp.lb2_altload l
                    WHERE l.node_id = t.node_id AND l.d BETWEEN v_wk AND v_wk + 6),
                  (SELECT COALESCE(sum(l.n), 0) FROM pg_temp.lb2_altload l
                    WHERE l.node_id = t.node_id AND l.d BETWEEN p_start_date AND p_end_date),
                  t.node_code, t.node_id
         LIMIT 1;
        IF NOT FOUND THEN   -- no deberia ocurrir (filtrado arriba); por seguridad, al registro
          UPDATE pg_temp.lb2_ship SET defer_reason = 'dest_no_panelist' WHERE id = v_conf.id;
          CONTINUE;
        END IF;
        UPDATE pg_temp.lb2_ship
           SET dest_node = v_other.node_id, dest_bad = false, new_dest = true,
               new_dest_pid = v_other.panelist_id, new_dest_pname = v_other.panelist_name
         WHERE id = v_conf.id;
        INSERT INTO pg_temp.lb2_altload VALUES (v_other.node_id, v_cur.fecha, 1);
      END LOOP;
    END IF;
  END IF;
  -- Sin efecto tras 0b (todo destino sin panelista se reasigna o se aparta); se conserva por seguridad.
  UPDATE pg_temp.lb2_ship SET frozen = true WHERE dest_bad AND defer_reason IS NULL;

  -- Ausencias de los nodos DESTINO de esos envios (spec 5.3: no se programa un dia de ausencia ni como origen
  -- ni como destino). Un envio no puede ir a una celda cuya fecha este aqui para su destino.
  CREATE TEMP TABLE pg_temp.lb2_sdabs (node_id uuid, d date, PRIMARY KEY (node_id, d)) ON COMMIT DROP;
  INSERT INTO pg_temp.lb2_sdabs
  SELECT DISTINCT p.node_id, dd.d
    FROM public.panelist_unavailability u
    JOIN public.panelists p ON p.id = u.panelist_id AND p.account_id = v_account_id AND p.status = 'active'
    JOIN (SELECT DISTINCT dest_node FROM pg_temp.lb2_ship) sd ON sd.dest_node = p.node_id
    JOIN pg_temp.lb2_days dd ON dd.d BETWEEN u.start_date AND u.end_date
   WHERE u.account_id = v_account_id AND u.status = 'active';

  -- Atrasados: cuentan en el mes de v_from; si ese mes ya no tiene celdas, en el primer mes siguiente que las tenga.
  UPDATE pg_temp.lb2_ship s SET month_key = m.next_month
    FROM (SELECT min(month_start) AS next_month FROM pg_temp.lb2_cells
           WHERE month_start > date_trunc('month', v_from)::date) m
   WHERE s.fecha < v_from AND m.next_month IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_cells c WHERE c.month_start = s.month_key);

  -- R7. Una reintroducida pendiente ('compensation') que esta en un hueco valido se queda FIJA donde esta: no la
  -- mueven ni el reparto equitativo, ni el paso al primer dia del tramo (politica semanal), ni POBOX. Asi los
  -- topes totales de la fase R (1 compensation por (nodo origen, dia) y por (nodo destino, dia)) se mantienen al
  -- repetir el balanceo. Hueco valido: dia laborable del periodo dentro de su plan, nodo origen valido y no
  -- ausente, nodo destino activo con panelista activo, no ausente y distinto del origen. Cuenta como carga fija
  -- (objetivos, desviaciones, matrices, topes) y no se avisa como no_valid_cell. Si deja de estar en un hueco
  -- valido (baja declarada despues, nodo sin panelista...) se trata como cualquier otra muestra movible.
  -- Politica semanal: por esto la reintroducida conserva para siempre su dia real.
  UPDATE pg_temp.lb2_ship s SET frozen = true, comp_frozen = true
   WHERE s.comp AND s.defer_reason IS NULL AND NOT s.frozen AND NOT s.dest_bad
     AND (s.plan_start IS NOT NULL OR s.fecha > s.pl_end)  -- fecha dentro de su plan o posterior a su fin (spec 3.4 bis)
     AND s.dest_node <> s.cur_node
     AND EXISTS (SELECT 1 FROM pg_temp.lb2_days dd WHERE dd.d = s.fecha)
     AND EXISTS (SELECT 1 FROM pg_temp.lb2_nodes n WHERE n.node_id = s.cur_node AND n.valid)
     AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_absent x WHERE x.node_id = s.cur_node AND x.d = s.fecha)
     AND EXISTS (SELECT 1 FROM public.nodes dn WHERE dn.id = s.dest_node AND dn.status = 'active')
     AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = s.dest_node AND x.d = s.fecha);

  -- 0c. Sin dia valido. Celda compatible = de otro nodo que el destino, sin ausencia del destino ese dia y dentro
  -- de las fechas del plan. Si el mes del envio no tiene ninguna, se busca en los demas meses del periodo (la
  -- celda compatible mas cercana decide el mes; el reparto normal elige luego la celda dentro de ese mes). Si no
  -- hay en ningun mes => al registro, salvo que el unico obstaculo sea origen = destino (celdas del propio nodo
  -- destino: se mantiene el aviso origin_equals_destination / no_valid_cell, no se borra). Si el periodo no
  -- tiene ningun dia laborable >= hoy (periodo pasado) no se aparta nada por este motivo.
  IF EXISTS (SELECT 1 FROM pg_temp.lb2_days) THEN
    UPDATE pg_temp.lb2_ship s SET month_key = x.m
      FROM (SELECT s2.id,
                   (SELECT c.month_start FROM pg_temp.lb2_cells c
                     WHERE c.node_id <> s2.dest_node
                       AND (s2.plan_start IS NULL OR c.cell_date BETWEEN s2.plan_start AND s2.plan_end)
                       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs a WHERE a.node_id = s2.dest_node AND a.d = c.cell_date)
                     ORDER BY abs(c.cell_date - GREATEST(s2.fecha, v_from)), c.cell_date, c.valid_rank
                     LIMIT 1) AS m
              FROM pg_temp.lb2_ship s2
             WHERE s2.defer_reason IS NULL AND NOT s2.comp_frozen
               AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_cells c
                                WHERE c.month_start = s2.month_key AND c.node_id <> s2.dest_node
                                  AND (s2.plan_start IS NULL OR c.cell_date BETWEEN s2.plan_start AND s2.plan_end)
                                  AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs a
                                                   WHERE a.node_id = s2.dest_node AND a.d = c.cell_date))) x
     WHERE x.id = s.id AND x.m IS NOT NULL;
    UPDATE pg_temp.lb2_ship s SET defer_reason = 'no_valid_day'
     WHERE s.defer_reason IS NULL AND NOT s.comp_frozen
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_cells c
                        WHERE c.month_start = s.month_key AND c.node_id <> s.dest_node
                          AND (s.plan_start IS NULL OR c.cell_date BETWEEN s.plan_start AND s.plan_end)
                          AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs a WHERE a.node_id = s.dest_node AND a.d = c.cell_date))
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_cells c
                        WHERE c.node_id = s.dest_node
                          AND (s.plan_start IS NULL OR c.cell_date BETWEEN s.plan_start AND s.plan_end));
  END IF;

  -- 0c bis (R3). no_valid_day solo borra si no hay NINGUN hueco en el resto del horizonte del plan, no solo en el
  -- periodo de la pantalla: dia laborable en [max(v_from, inicio del plan), fin del plan] con algun nodo valido de
  -- esta ciudad no ausente y algun nodo valido (activo + panelista activo) de la ciudad destino no ausente. Si lo
  -- hay, la muestra se queda donde esta (carga fija, aviso no_valid_cell) para balancear con un periodo mas ancho.
  -- Por combinacion distinta (ciudad destino, horizonte), no por fila.
  IF EXISTS (SELECT 1 FROM pg_temp.lb2_ship WHERE defer_reason = 'no_valid_day') THEN
    CREATE TEMP TABLE pg_temp.lb2_hz (
      dest_city uuid, h_from date, h_to date, has_slot boolean NOT NULL DEFAULT false
    ) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_hz (dest_city, h_from, h_to)
    SELECT DISTINCT s.dest_city, GREATEST(v_from, COALESCE(s.plan_start, v_from)),
           COALESCE(s.plan_end, GREATEST(s.pl_end, p_end_date))
      FROM pg_temp.lb2_ship s WHERE s.defer_reason = 'no_valid_day';
    UPDATE pg_temp.lb2_hz h
       SET has_slot = EXISTS (
             SELECT 1 FROM generate_series(h.h_from, h.h_to, interval '1 day') g
              WHERE public.is_account_working_day(v_account_id, g::date)
                AND EXISTS (SELECT 1 FROM pg_temp.lb2_nodes n
                             WHERE n.valid
                               AND NOT EXISTS (SELECT 1 FROM public.panelist_unavailability u
                                                 JOIN public.panelists p ON p.id = u.panelist_id
                                                  AND p.account_id = v_account_id AND p.status = 'active'
                                                WHERE p.node_id = n.node_id AND u.account_id = v_account_id
                                                  AND u.status = 'active' AND g::date BETWEEN u.start_date AND u.end_date))
                AND EXISTS (SELECT 1 FROM public.nodes dn
                             WHERE dn.city_id = h.dest_city AND dn.account_id = v_account_id AND dn.status = 'active'
                               AND EXISTS (SELECT 1 FROM public.panelists p
                                            WHERE p.node_id = dn.id AND p.account_id = v_account_id AND p.status = 'active')
                               AND NOT EXISTS (SELECT 1 FROM public.panelist_unavailability u
                                                 JOIN public.panelists p ON p.id = u.panelist_id
                                                  AND p.account_id = v_account_id AND p.status = 'active'
                                                WHERE p.node_id = dn.id AND u.account_id = v_account_id
                                                  AND u.status = 'active' AND g::date BETWEEN u.start_date AND u.end_date)))
     WHERE h.h_from <= h.h_to;
    UPDATE pg_temp.lb2_ship s SET defer_reason = NULL, frozen = true
      FROM pg_temp.lb2_hz h
     WHERE s.defer_reason = 'no_valid_day' AND h.has_slot
       AND h.dest_city = s.dest_city
       AND h.h_from = GREATEST(v_from, COALESCE(s.plan_start, v_from))
       AND h.h_to = COALESCE(s.plan_end, GREATEST(s.pl_end, p_end_date));
  END IF;

  -- 0c ter (R2). Nunca se borra una muestra con dependientes que el borrado arrastraria o desenlazaria:
  -- material_hold.allocation_plan_detail_id (CASCADE), shipment_incident.parcel_id (CASCADE),
  -- panelist_incident.allocation_plan_detail_id y one_db.allocation_detail_id (SET NULL). Se queda donde esta
  -- (congelada, carga fija) y se avisa con deferred_blocked. Las propuestas de panelist_reassignment_proposal SI
  -- caen en cascada: se refieren a una muestra que deja de existir en el plan (la anotacion conserva la fila).
  UPDATE pg_temp.lb2_ship s SET defer_reason = NULL, frozen = true, def_blocked = true
   WHERE s.defer_reason IS NOT NULL
     AND s.id IN (SELECT m.allocation_plan_detail_id FROM public.material_hold m
                   WHERE m.allocation_plan_detail_id IN (SELECT c.id FROM pg_temp.lb2_ship c WHERE c.defer_reason IS NOT NULL)
                  UNION
                  SELECT si.parcel_id FROM public.shipment_incident si
                   WHERE si.parcel_id IN (SELECT c.id FROM pg_temp.lb2_ship c WHERE c.defer_reason IS NOT NULL)
                  UNION
                  SELECT pi.allocation_plan_detail_id FROM public.panelist_incident pi
                   WHERE pi.allocation_plan_detail_id IN (SELECT c.id FROM pg_temp.lb2_ship c WHERE c.defer_reason IS NOT NULL)
                  UNION
                  SELECT o.allocation_detail_id FROM public.one_db o
                   WHERE o.allocation_detail_id IN (SELECT c.id FROM pg_temp.lb2_ship c WHERE c.defer_reason IS NOT NULL));
  SELECT count(*) INTO v_def_blocked FROM pg_temp.lb2_ship WHERE def_blocked;

  -- 0d. Las apartadas salen del calculo: no cuentan en totales del mes, objetivos, desviaciones ni matrices.
  CREATE TEMP TABLE pg_temp.lb2_defer (id uuid PRIMARY KEY, reason text NOT NULL) ON COMMIT DROP;
  INSERT INTO pg_temp.lb2_defer SELECT s.id, s.defer_reason FROM pg_temp.lb2_ship s WHERE s.defer_reason IS NOT NULL;
  SELECT count(*), count(*) FILTER (WHERE reason = 'origin_no_panelist'),
         count(*) FILTER (WHERE reason = 'dest_no_panelist'), count(*) FILTER (WHERE reason = 'no_valid_day')
    INTO v_def_removed, v_def_origin, v_def_dest, v_def_day
    FROM pg_temp.lb2_defer;
  DELETE FROM pg_temp.lb2_ship WHERE defer_reason IS NOT NULL;
  SELECT count(*) INTO v_def_reassigned FROM pg_temp.lb2_ship WHERE new_dest;
  SELECT count(*) INTO v_def_waiting FROM public.deferred_samples d
   WHERE d.account_id = v_account_id AND d.origin_city_id = p_city_id AND d.status = 'pending';
  v_def_waiting := v_def_waiting + v_def_removed;

  -- Filtro por fechas del plan en el reparto normal: una celda fuera de las fechas del plan de todos los envios
  -- de la ciudad no recibe objetivo (sin restricciones de plan no cambia nada).
  UPDATE pg_temp.lb2_cells c
     SET in_plan = EXISTS (SELECT 1 FROM pg_temp.lb2_ship s
                            WHERE s.plan_start IS NULL OR c.cell_date BETWEEN s.plan_start AND s.plan_end)
   WHERE TRUE;

  -- Celda actual de cada envio (si la tiene).
  IF v_date_policy = 'weekly' THEN
    UPDATE pg_temp.lb2_ship s SET cur_cell = c.cell_id
      FROM pg_temp.lb2_cells c
     WHERE c.node_id = s.cur_node
       AND c.week_start = date_trunc('week', s.fecha)::date
       AND c.month_start = date_trunc('month', s.fecha)::date
       AND c.month_start = s.month_key;
  ELSE
    UPDATE pg_temp.lb2_ship s SET cur_cell = c.cell_id
      FROM pg_temp.lb2_cells c
     WHERE c.node_id = s.cur_node AND c.cell_date = s.fecha;
  END IF;
  UPDATE pg_temp.lb2_cells c SET current_load = x.n
    FROM (SELECT cur_cell, count(*)::int AS n FROM pg_temp.lb2_ship WHERE cur_cell IS NOT NULL GROUP BY cur_cell) x
   WHERE x.cur_cell = c.cell_id;

  -- ===== 5. Objetivos. Tramos con al menos una celda; peso = dias laborables del tramo en el periodo.
  CREATE TEMP TABLE pg_temp.lb2_segs (
    week_start date, month_start date, seg_from date, wdays integer, ncells integer,
    share integer NOT NULL DEFAULT 0, base integer NOT NULL DEFAULT 0, rem integer NOT NULL DEFAULT 0,
    g integer NOT NULL DEFAULT 0, PRIMARY KEY (week_start, month_start)
  ) ON COMMIT DROP;
  INSERT INTO pg_temp.lb2_segs (week_start, month_start, seg_from, wdays, ncells)
  SELECT d.week_start, d.month_start, min(d.d), count(*)::int, x.ncells
    FROM pg_temp.lb2_days d
    JOIN (SELECT week_start, month_start, count(*)::int AS ncells FROM pg_temp.lb2_cells WHERE in_plan GROUP BY 1, 2) x
      ON x.week_start = d.week_start AND x.month_start = d.month_start
   WHERE EXISTS (SELECT 1 FROM pg_temp.lb2_ship s
                  WHERE s.plan_start IS NULL OR d.d BETWEEN s.plan_start AND s.plan_end)
   GROUP BY d.week_start, d.month_start, x.ncells;

  -- Envios congelados ANTES de calcular objetivos: destino sin panelista activo (ya marcados) y envios cuyo
  -- mes tiene celdas pero ninguna compatible (todas del nodo destino o en dias de ausencia del destino). Se
  -- quedan donde estan y cuentan como carga fija de su celda actual, si la tienen.
  UPDATE pg_temp.lb2_ship s SET frozen = true
   WHERE NOT s.frozen
     AND EXISTS (SELECT 1 FROM pg_temp.lb2_cells c WHERE c.month_start = s.month_key)
     AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_cells c
                      WHERE c.month_start = s.month_key AND c.node_id <> s.dest_node
                        AND (s.plan_start IS NULL OR c.cell_date BETWEEN s.plan_start AND s.plan_end)
                        AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = s.dest_node AND x.d = c.cell_date));
  UPDATE pg_temp.lb2_cells c SET fixed = x.n
    FROM (SELECT cur_cell, count(*)::int AS n FROM pg_temp.lb2_ship WHERE frozen AND cur_cell IS NOT NULL GROUP BY cur_cell) x
   WHERE x.cur_cell = c.cell_id;

  -- 5a. Total del mes -> tramos (suelo + resto mayor; empate -> tramo mas temprano). El total es la carga
  -- final del mes: envios movibles + envios congelados que ya ocupan una celda del mes (carga fija). Los
  -- congelados fuera de toda celda no cuentan.
  WITH mt AS (SELECT month_key, sum(n)::numeric AS t
                FROM (SELECT month_key, count(*) AS n FROM pg_temp.lb2_ship WHERE NOT frozen GROUP BY month_key
                      UNION ALL
                      SELECT month_start, sum(fixed) FROM pg_temp.lb2_cells WHERE fixed > 0 GROUP BY month_start) u
               GROUP BY month_key),
  w AS (SELECT s.week_start, s.month_start, s.seg_from, mt.t,
               s.wdays * mt.t / sum(s.wdays) OVER (PARTITION BY s.month_start) AS raw
          FROM pg_temp.lb2_segs s JOIN mt ON mt.month_key = s.month_start),
  f AS (SELECT w.*, floor(w.raw)::int AS fl FROM w),
  r AS (SELECT f.*, f.t::int - sum(f.fl) OVER (PARTITION BY f.month_start) AS leftover,
               row_number() OVER (PARTITION BY f.month_start ORDER BY f.raw - f.fl DESC, f.seg_from) AS rk
          FROM f)
  UPDATE pg_temp.lb2_segs s SET share = r.fl + CASE WHEN r.rk <= r.leftover THEN 1 ELSE 0 END
    FROM r WHERE r.week_start = s.week_start AND r.month_start = s.month_start;
  UPDATE pg_temp.lb2_segs SET base = share / ncells, rem = share % ncells WHERE ncells > 0;
  v_had_remainder := EXISTS (SELECT 1 FROM pg_temp.lb2_segs WHERE rem > 0);

  -- 5b. Puntero de rotacion por tramo: empieza en balance_rotation_offset mod N y avanza tantos nodos como +1
  -- se repartieron en los tramos anteriores (asi los +1 no caen siempre en los mismos nodos).
  UPDATE pg_temp.lb2_segs s SET g = x.g
    FROM (SELECT week_start, month_start,
                 ((v_offset + COALESCE(sum(rem) OVER (ORDER BY seg_from ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))
                   % NULLIF(v_n_nodes, 0))::int AS g
            FROM pg_temp.lb2_segs) x
   WHERE x.week_start = s.week_start AND x.month_start = s.month_start;

  -- 5c. Tramo -> celdas: base para todas; los rem +1 van por orden (vuelta, nodo rotado). La "vuelta" de una
  -- celda desplaza el dia segun el nodo, para que los +1 de nodos distintos caigan en dias distintos.
  WITH q AS (
    SELECT c.cell_id, c.week_start, c.month_start, c.cell_date, s.base, s.rem,
           (((c.valid_rank - s.g) % v_n_nodes) + v_n_nodes) % v_n_nodes AS qn, c.day_idx, c.node_cells
      FROM pg_temp.lb2_cells c JOIN pg_temp.lb2_segs s ON s.week_start = c.week_start AND s.month_start = c.month_start
     WHERE c.in_plan),
  o AS (
    SELECT q.cell_id, q.base, q.rem,
           row_number() OVER (PARTITION BY q.week_start, q.month_start
                              ORDER BY (((q.day_idx - q.qn) % q.node_cells) + q.node_cells) % q.node_cells,
                                       q.qn, q.cell_date) AS ord
      FROM q)
  UPDATE pg_temp.lb2_cells c SET target = o.base + CASE WHEN o.ord <= o.rem THEN 1 ELSE 0 END
    FROM o WHERE o.cell_id = c.cell_id;

  -- 5d. Carga fija: el objetivo de cada celda pasa a ser de envios MOVIBLES = objetivo total - fijos (>= 0).
  -- Si una celda tiene mas fijos que su objetivo, sobran huecos en el mes: se quitan los de nivel final
  -- (fijos + k) mas alto, de modo que cada mes tenga exactamente tantos huecos como envios movibles. Sin
  -- congelados no cambia nada.
  IF EXISTS (SELECT 1 FROM pg_temp.lb2_cells WHERE fixed > 0) THEN
    UPDATE pg_temp.lb2_cells SET target = GREATEST(target - fixed, 0)
     WHERE TRUE;
    WITH mm AS (SELECT month_key, count(*)::int AS m FROM pg_temp.lb2_ship WHERE NOT frozen GROUP BY month_key),
    u AS (SELECT c.cell_id, c.month_start,
                 row_number() OVER (PARTITION BY c.month_start ORDER BY c.fixed + k.k, c.cell_date, c.valid_rank, k.k) AS rn
            FROM pg_temp.lb2_cells c CROSS JOIN LATERAL generate_series(1, c.target) k(k)),
    kp AS (SELECT u.cell_id, count(*)::int AS n
             FROM u LEFT JOIN mm ON mm.month_key = u.month_start
            WHERE u.rn <= COALESCE(mm.m, 0) GROUP BY u.cell_id)
    UPDATE pg_temp.lb2_cells c SET target = COALESCE(kp.n, 0)
      FROM pg_temp.lb2_cells c2 LEFT JOIN kp ON kp.cell_id = c2.cell_id
     WHERE c2.cell_id = c.cell_id;
  END IF;

  -- ===== 6. Asignacion con minimos movimientos.
  -- 6a. En cada celda se quedan hasta 'target' envios (los de fecha mas temprana; sale primero el mas lejano).
  -- Un envio cuyo destino esta ausente ese dia (o no tiene panelista activo) no puede quedarse: es excedente.
  WITH k AS (
    SELECT s.id, c.target,
           row_number() OVER (PARTITION BY s.cur_cell ORDER BY s.fecha, s.id) AS rn
      FROM pg_temp.lb2_ship s JOIN pg_temp.lb2_cells c ON c.cell_id = s.cur_cell
     WHERE NOT s.frozen
       AND c.month_start = s.month_key
       AND (s.plan_start IS NULL OR c.cell_date BETWEEN s.plan_start AND s.plan_end)
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = s.dest_node AND x.d = c.cell_date))
  UPDATE pg_temp.lb2_ship s SET keep = true, new_cell = s.cur_cell
    FROM k WHERE k.id = s.id AND k.rn <= k.target;
  UPDATE pg_temp.lb2_cells c SET kept = x.n
    FROM (SELECT cur_cell, count(*)::int AS n FROM pg_temp.lb2_ship WHERE keep GROUP BY cur_cell) x
   WHERE x.cur_cell = c.cell_id;

  -- 6b. Excedentes (sobrantes de celdas por encima del objetivo + envios fuera de toda celda) contra huecos de
  -- celdas deficitarias del MISMO mes. Ambos lados ordenados por fecha: el emparejamiento ordenado minimiza la
  -- distancia total en dias. Por construccion, en cada mes con celdas hay tantos huecos como excedentes.
  WITH ex AS (
    SELECT s.id, s.month_key,
           row_number() OVER (PARTITION BY s.month_key ORDER BY s.fecha, s.cur_rank, s.id) AS rk
      FROM pg_temp.lb2_ship s WHERE NOT s.keep AND NOT s.frozen),
  sl AS (
    SELECT c.cell_id, c.month_start,
           row_number() OVER (PARTITION BY c.month_start ORDER BY c.cell_date, c.valid_rank, k.k) AS rk
      FROM pg_temp.lb2_cells c CROSS JOIN LATERAL generate_series(1, c.target - c.kept) k(k)
     WHERE c.target > c.kept)
  UPDATE pg_temp.lb2_ship s SET new_cell = sl.cell_id
    FROM ex JOIN sl ON sl.month_start = ex.month_key AND sl.rk = ex.rk
   WHERE s.id = ex.id;

  -- 6c. Celda incompatible con el envio: origen = destino (ruta dentro de la ciudad), destino ausente ese dia o
  -- destino sin panelista activo. Se intercambia la celda con otro excedente del mismo mes compatible en ambos
  -- sentidos. Si no hay: origen = destino => el envio se queda donde esta (aviso origin_equals_destination);
  -- destino ausente => celda compatible mas cercana del mismo mes (la menos cargada), y si no existe o el destino
  -- no tiene panelista activo, el envio se queda donde esta (aviso no_valid_cell). Bucle vacio con datos normales.
  FOR v_conf IN
    SELECT s.id FROM pg_temp.lb2_ship s JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell
     WHERE NOT s.keep
       AND (c.node_id = s.dest_node OR s.dest_bad
            OR EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = s.dest_node AND x.d = c.cell_date)
            OR (s.plan_start IS NOT NULL AND c.cell_date NOT BETWEEN s.plan_start AND s.plan_end))
     ORDER BY s.fecha, s.id
  LOOP
    -- dabs: dia no valido para el envio (destino ausente o fuera de las fechas de su plan)
    SELECT s.new_cell, s.month_key, s.dest_node, s.dest_bad, s.fecha, s.plan_start, s.plan_end, c.node_id, c.cell_date,
           (EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = s.dest_node AND x.d = c.cell_date)
            OR (s.plan_start IS NOT NULL AND c.cell_date NOT BETWEEN s.plan_start AND s.plan_end)) AS dabs
      INTO v_cur FROM pg_temp.lb2_ship s JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell WHERE s.id = v_conf.id;
    -- ya resuelto por un intercambio previo
    CONTINUE WHEN NOT FOUND OR (v_cur.node_id <> v_cur.dest_node AND NOT v_cur.dest_bad AND NOT v_cur.dabs);
    IF v_cur.dest_bad THEN
      UPDATE pg_temp.lb2_ship SET new_cell = NULL WHERE id = v_conf.id;
      CONTINUE;
    END IF;
    SELECT s2.id, s2.new_cell INTO v_other
      FROM pg_temp.lb2_ship s2 JOIN pg_temp.lb2_cells c2 ON c2.cell_id = s2.new_cell
     WHERE NOT s2.keep AND s2.month_key = v_cur.month_key AND s2.id <> v_conf.id AND NOT s2.dest_bad
       AND c2.node_id <> v_cur.dest_node AND s2.dest_node IS DISTINCT FROM v_cur.node_id
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = v_cur.dest_node AND x.d = c2.cell_date)
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = s2.dest_node AND x.d = v_cur.cell_date)
       AND (v_cur.plan_start IS NULL OR c2.cell_date BETWEEN v_cur.plan_start AND v_cur.plan_end)
       AND (s2.plan_start IS NULL OR v_cur.cell_date BETWEEN s2.plan_start AND s2.plan_end)
     ORDER BY abs(c2.cell_date - v_cur.fecha), c2.cell_date
     LIMIT 1;
    IF FOUND THEN
      UPDATE pg_temp.lb2_ship SET new_cell = v_cur.new_cell WHERE id = v_other.id;
      UPDATE pg_temp.lb2_ship SET new_cell = v_other.new_cell WHERE id = v_conf.id;
    ELSIF NOT v_cur.dabs THEN
      UPDATE pg_temp.lb2_ship SET new_cell = NULL, od_conflict = true WHERE id = v_conf.id;
    ELSE
      v_fb_cell := NULL;
      SELECT c3.cell_id INTO v_fb_cell
        FROM pg_temp.lb2_cells c3
       WHERE c3.month_start = v_cur.month_key AND c3.node_id <> v_cur.dest_node
         AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = v_cur.dest_node AND x.d = c3.cell_date)
         AND (v_cur.plan_start IS NULL OR c3.cell_date BETWEEN v_cur.plan_start AND v_cur.plan_end)
       ORDER BY abs(c3.cell_date - v_cur.cell_date),
                (SELECT count(*) FROM pg_temp.lb2_ship x WHERE x.new_cell = c3.cell_id) + c3.fixed, c3.cell_date, c3.valid_rank
       LIMIT 1;
      UPDATE pg_temp.lb2_ship SET new_cell = v_fb_cell WHERE id = v_conf.id;
    END IF;
  END LOOP;

  -- Los que 6c deja sin celda (origen = destino sin intercambio posible; raro, porque tienen celdas
  -- compatibles) se quedan donde estan: tambien cuentan como carga fija en su celda actual para new_load,
  -- matrix_after y stddev_after. No se recalculan los objetivos: repetir la asignacion congelaria en cascada
  -- envios que si se podian mover (su hueco queda libre; ver aviso origin_equals_destination).
  UPDATE pg_temp.lb2_ship SET frozen = true WHERE NOT frozen AND new_cell IS NULL;

  -- ===== TOPES diarios por nodo (2026-12-18). Cuenta para el tope: fila no cancelada de un plan 'active' (cualquier
  -- producto, enviadas, fence y fuera del filtro incluidas); dia = fecha_programada, nodo = nodo origen. Una ruta
  -- con destino NULL no entra en ninguna regla. Sin reglas las tablas quedan vacias y nada cambia.
  -- Reglas de la cuenta sin ciudades inexistentes o inactivas; una regla que se queda sin ciudades se descarta
  -- (nunca significa "todas las rutas").
  CREATE TEMP TABLE pg_temp.lb2_rules (rule_id integer PRIMARY KEY, ids uuid[], mode text, maxn integer) ON COMMIT DROP;
  -- Lectura defensiva compartida con la RPC de lectura por dia (balance_cap_rules_clean, migracion 20261218150000):
  -- regla mal formada (maximo no entero >= 1, modo desconocido, city_ids no array...) => se ignora, nunca excepcion.
  INSERT INTO pg_temp.lb2_rules
  SELECT cr.rule_no, cr.ids, cr.mode, cr.maxn FROM public.balance_cap_rules_clean(v_account_id) cr;
  SELECT count(*) INTO v_cap_rules FROM pg_temp.lb2_rules;
  -- Carga fija: filas que cuentan de los nodos de la ciudad en [max(inicio, hoy), fin] que NO estan en el calculo
  -- (enviadas, fence, fuera del filtro; las apartadas en la fase 0 ya no cuentan). n_out = de ellas, las que un
  -- balanceo sin filtro podria mover (pendientes fuera del fence: solo las deja fuera el filtro). Incluye los dias
  -- del fence para poder avisar de ellos.
  CREATE TEMP TABLE pg_temp.lb2_capbase (
    node_id uuid, d date, rule_id integer, n integer, n_out integer, PRIMARY KEY (node_id, d, rule_id)
  ) ON COMMIT DROP;
  INSERT INTO pg_temp.lb2_capbase
  SELECT a.origin_node_id, a.fecha_programada, r.rule_id, count(*)::int,
         (count(*) FILTER (WHERE a.status = 'pending'
                             AND (v_fence IS NULL OR a.fecha_programada NOT BETWEEN v_today AND v_fence)))::int
    FROM public.allocation_plan_details a
    JOIN public.allocation_plans ap ON ap.id = a.plan_id AND ap.status = 'active'
    JOIN pg_temp.lb2_nodes n ON n.node_id = a.origin_node_id
    JOIN public.nodes dn ON dn.id = a.destination_node_id
    JOIN pg_temp.lb2_rules r ON COALESCE(public.balance_route_allowed(p_city_id, dn.city_id, r.ids, r.mode), false)
   WHERE a.account_id = v_account_id AND a.status <> 'cancelled'
     AND a.fecha_programada BETWEEN GREATEST(p_start_date, v_today) AND p_end_date
     AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_ship s WHERE s.id = a.id)
     AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_defer x WHERE x.id = a.id)
   GROUP BY a.origin_node_id, a.fecha_programada, r.rule_id;
  -- Conteo por (nodo, dia, regla) = carga fija + filas del calculo donde quedan tras la equidad. Se mantiene al
  -- colocar (fase R, POBOX) y en la pasada 6C; las filas creadas en esta ejecucion suman al colocarse.
  CREATE TEMP TABLE pg_temp.lb2_capn (
    node_id uuid, d date, rule_id integer, n integer NOT NULL DEFAULT 0, n_out integer NOT NULL DEFAULT 0,
    PRIMARY KEY (node_id, d, rule_id)
  ) ON COMMIT DROP;
  -- 6E. La equidad no puede romper un tope (R10). Con reglas y politica diaria (semanal: el tope por dia no se
  -- aplica, R7) el conteo parte de la posicion ORIGINAL de cada fila del calculo; despues, una a una (por dia
  -- nuevo, nodo nuevo, id), cada fila que la equidad cambia de (nodo, dia) se acepta solo si en su (nodo, dia)
  -- nuevo ninguna regla de su ruta esta ya en su maximo (entonces el conteo pasa del sitio original al nuevo); si
  -- no, se REVIERTE: se queda en su celda original (o, sin celda original valida, congelada donde esta). Asi un
  -- (nodo, dia) que cumplia sigue cumpliendo y uno que no cumplia no empeora; con o sin p_enforce_caps (el agente
  -- de operaciones llama sin la pasada 6C). Sin reglas no se hace nada y la equidad queda exactamente igual.
  IF v_cap_rules > 0 AND v_date_policy IS DISTINCT FROM 'weekly' THEN
    INSERT INTO pg_temp.lb2_capn (node_id, d, rule_id, n, n_out)
    SELECT u.node_id, u.d, u.rule_id, sum(u.n)::int, sum(u.n_out)::int
      FROM (SELECT b.node_id, b.d, b.rule_id, b.n, b.n_out FROM pg_temp.lb2_capbase b
            UNION ALL
            SELECT s.cur_node, s.fecha, r.rule_id, 1, 0
              FROM pg_temp.lb2_ship s
              JOIN pg_temp.lb2_rules r ON COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, r.ids, r.mode), false)
             WHERE s.cap_on) u
     GROUP BY u.node_id, u.d, u.rule_id;
    FOR v_eq IN
      SELECT s.id, s.cur_node, s.fecha, s.cur_cell, s.dest_city, c.node_id AS nn, c.cell_date AS nd
        FROM pg_temp.lb2_ship s
        JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell
       WHERE NOT s.frozen AND s.cap_on
         AND (c.node_id <> s.cur_node OR c.cell_date <> s.fecha)
         AND EXISTS (SELECT 1 FROM pg_temp.lb2_rules r
                      WHERE COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, r.ids, r.mode), false))
       ORDER BY c.cell_date, c.valid_rank, s.id
    LOOP
      IF EXISTS (SELECT 1 FROM pg_temp.lb2_capn k JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
                  WHERE k.node_id = v_eq.nn AND k.d = v_eq.nd AND k.n >= r.maxn
                    AND COALESCE(public.balance_route_allowed(p_city_id, v_eq.dest_city, r.ids, r.mode), false)) THEN
        IF v_eq.cur_cell IS NOT NULL THEN
          UPDATE pg_temp.lb2_ship SET new_cell = cur_cell WHERE id = v_eq.id;
        ELSE
          UPDATE pg_temp.lb2_ship SET new_cell = NULL, frozen = true WHERE id = v_eq.id;
        END IF;
      ELSE
        UPDATE pg_temp.lb2_capn k SET n = k.n - 1
          FROM pg_temp.lb2_rules r
         WHERE r.rule_id = k.rule_id AND k.node_id = v_eq.cur_node AND k.d = v_eq.fecha
           AND COALESCE(public.balance_route_allowed(p_city_id, v_eq.dest_city, r.ids, r.mode), false);
        INSERT INTO pg_temp.lb2_capn AS k (node_id, d, rule_id, n)
        SELECT v_eq.nn, v_eq.nd, r.rule_id, 1 FROM pg_temp.lb2_rules r
         WHERE COALESCE(public.balance_route_allowed(p_city_id, v_eq.dest_city, r.ids, r.mode), false)
        ON CONFLICT (node_id, d, rule_id) DO UPDATE SET n = k.n + 1;
      END IF;
    END LOOP;
  ELSE
    INSERT INTO pg_temp.lb2_capn (node_id, d, rule_id, n, n_out)
    SELECT u.node_id, u.d, u.rule_id, sum(u.n)::int, sum(u.n_out)::int
      FROM (SELECT b.node_id, b.d, b.rule_id, b.n, b.n_out FROM pg_temp.lb2_capbase b
            UNION ALL
            SELECT COALESCE(c.node_id, s.cur_node), COALESCE(c.cell_date, s.fecha), r.rule_id, 1, 0
              FROM pg_temp.lb2_ship s
              LEFT JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell AND NOT s.frozen
              JOIN pg_temp.lb2_rules r ON COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, r.ids, r.mode), false)
             WHERE s.cap_on) u
     GROUP BY u.node_id, u.d, u.rule_id;
  END IF;
  -- 6C: 'pobox' a cancelar y avisos por (nodo, dia) que siguen por encima ('unfix' / 'outside' / 'weekly').
  CREATE TEMP TABLE pg_temp.lb2_cancel (id uuid PRIMARY KEY) ON COMMIT DROP;
  CREATE TEMP TABLE pg_temp.lb2_capwarn (node_id uuid, d date, kind text, PRIMARY KEY (node_id, d, kind)) ON COMMIT DROP;
  -- Comprobacion al colocar una fila (nodo N, dia D, ciudad destino X): se descarta si alguna regla cuya ruta
  -- (ciudad, X) la incluye ya esta en su maximo en (N, D):
  --   NOT EXISTS (SELECT 1 FROM pg_temp.lb2_capn k JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
  --                WHERE k.node_id = N AND k.d = D AND k.n >= r.maxn
  --                  AND COALESCE(public.balance_route_allowed(p_city_id, X, r.ids, r.mode), false))

  -- ===== 6R. REINTRODUCCION de muestras por compensar (spec 2026-10-28, 3.2). Despues de la equidad y antes de
  -- POBOX. Candidatas: anotaciones 'pending' cuya ciudad origen es esta. Cada una se coloca en un hueco valido:
  --   * dia laborable de la cuenta en [v_from, fin] y desde el inicio de su plan (plan 'active'; el fin del plan no acota);
  --   * nodo origen: el original si es valido y no esta ausente ese dia; si no, el menos cargado de la ciudad;
  --   * nodo destino: el original si es valido y no esta ausente ese dia; si no, el de menos recepciones ese dia
  --     de la ciudad destino de la anotacion (la ruta ciudad->ciudad no cambia); siempre distinto del nodo origen;
  --   * dia con menos envios del nodo origen (empate: menos recepciones del destino ese dia, menos envios de la
  --     ciudad, fecha); topes TOTALES: como maximo 1 fila 'compensation' por (nodo origen, dia) y 1 por (nodo
  --     destino, dia), contando las que ya existen en el plan (repetir el balanceo no las apila).
  -- La fecha de fin del plan NO acota la ventana (solo el inicio del plan, v_from, manana y p_end_date).
  -- Las que no caben esperan con un motivo (plan_inactive, outside_period, no_origin_panelist,
  -- no_dest_panelist, no_capacity) que solo se escribe al aplicar. Las anotaciones apartadas en ESTA ejecucion
  -- (fase 0) aun no estan en el registro: no se reintroducen hasta el siguiente balanceo.
  -- (Sin indices: pocas filas; cada objeto temporal cuesta tiempo de catalogo en cada llamada.)
  CREATE TEMP TABLE pg_temp.lb2_reint (
    id uuid NOT NULL, ds_id uuid NOT NULL, plan_id uuid, o_node uuid, d_node uuid, d date,
    o_pid uuid, o_pname text, d_pid uuid, d_pname text, ds_o_node uuid, ds_d_node uuid, cell_id integer,
    -- sustitucion: id de la fila 'pobox' que se convierte (id = pb_id) y su destino anterior; NULL = fila nueva
    pb_id uuid, pb_old_dest uuid
  ) ON COMMIT DROP;

  -- Al aplicar, las anotaciones de la ciudad se bloquean antes de leerlas (ademas del candado por ciudad).
  IF p_apply_changes THEN
    PERFORM 1 FROM public.deferred_samples d
     WHERE d.account_id = v_account_id AND d.origin_city_id = p_city_id AND d.status = 'pending'
       FOR UPDATE;
  END IF;
  v_rc_any := EXISTS (SELECT 1 FROM public.deferred_samples d
                       WHERE d.account_id = v_account_id AND d.origin_city_id = p_city_id AND d.status = 'pending');
  IF v_rc_any THEN
    CREATE TEMP TABLE pg_temp.lb2_rcand (
      ds_id uuid NOT NULL, ord integer, plan_id uuid, o_node uuid, d_node uuid, dest_city uuid,
      ps date, pe date, plan_ok boolean NOT NULL, placed boolean NOT NULL DEFAULT false, waiting text
    ) ON COMMIT DROP;
    -- Nunca HOY (R9): los avisos del dia (n8n, fecha_programada = hoy) pueden haber salido ya y una muestra
    -- colocada hoy despues quedaria sin notificar y atrasada. La fase R empieza manana (el primer dia laborable
    -- >= manana). La cobertura de HOY por POBOX (mover/crear) no cambia (comportamiento previo).
    INSERT INTO pg_temp.lb2_rcand (ds_id, ord, plan_id, o_node, d_node, dest_city, ps, pe, plan_ok)
    SELECT d.id, (row_number() OVER (ORDER BY d.fecha_programada, d.created_at, d.id))::int, d.plan_id,
           d.origin_node_id, d.destination_node_id, d.dest_city_id,
           GREATEST(pl.start_date, v_from, v_today + 1), p_end_date,
           COALESCE(pl.status = 'active', false)
      FROM public.deferred_samples d
      LEFT JOIN public.allocation_plans pl ON pl.id = d.plan_id AND pl.account_id = v_account_id
     WHERE d.account_id = v_account_id AND d.origin_city_id = p_city_id AND d.status = 'pending'
       -- con filtro solo se reintroducen anotaciones dentro de el (las demas siguen esperando sin cambios)
       AND (NOT v_filter OR COALESCE(public.balance_route_allowed(p_city_id, d.dest_city_id, p_city_filter_ids, p_city_filter_mode), false))
       AND (p_product_id IS NULL OR pl.product_id = p_product_id);
    UPDATE pg_temp.lb2_rcand SET waiting = 'plan_inactive' WHERE NOT plan_ok;
    UPDATE pg_temp.lb2_rcand c SET waiting = 'outside_period'
     WHERE c.waiting IS NULL
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_days dd WHERE dd.d BETWEEN c.ps AND c.pe);
    -- Ciudad origen sin ningun nodo valido: esperan sin construir la fase R.
    IF v_n_nodes = 0 THEN
      UPDATE pg_temp.lb2_rcand SET waiting = 'no_origin_panelist' WHERE waiting IS NULL;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_temp.lb2_rcand WHERE waiting IS NULL) THEN
      -- Rejilla (nodo origen valido, dia laborable sin ausencia) con la carga tras la equidad. cell_id = celda de la
      -- matriz donde cuenta (diaria: la del dia; semanal: la del tramo). Politica semanal: la reintroducida
      -- conserva su dia real (no se lleva al primer dia del tramo; la spec no lo fija) y cuenta en su tramo.
      CREATE TEMP TABLE pg_temp.lb2_rload (
        node_id uuid, d date, vrank integer, cell_id integer,
        base integer NOT NULL DEFAULT 0, added integer NOT NULL DEFAULT 0
      ) ON COMMIT DROP;
      IF v_date_policy = 'weekly' THEN
        INSERT INTO pg_temp.lb2_rload (node_id, d, vrank, cell_id)
        SELECT n.node_id, dd.d, n.valid_rank, c.cell_id
          FROM pg_temp.lb2_nodes n
          CROSS JOIN pg_temp.lb2_days dd
          JOIN pg_temp.lb2_cells c ON c.node_id = n.node_id AND c.week_start = dd.week_start AND c.month_start = dd.month_start
         WHERE n.valid
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_absent a WHERE a.node_id = n.node_id AND a.d = dd.d);
      ELSE
        -- diaria: las celdas ya son exactamente (nodo valido, dia laborable sin ausencia)
        INSERT INTO pg_temp.lb2_rload (node_id, d, vrank, cell_id)
        SELECT c.node_id, c.cell_date, c.valid_rank, c.cell_id FROM pg_temp.lb2_cells c;
      END IF;
      -- Envios no cancelados con origen en la ciudad tras la equidad: los del periodo en su nueva celda (los
      -- congelados donde estan) y el resto (no pendientes) donde estan; las apartadas no cuentan. Tope TOTAL
      -- (no por ejecucion): 'added' parte de las filas 'compensation' que YA hay en ese (nodo, dia) y 'base' cuenta
      -- el resto; asi repetir el balanceo sobre el mismo periodo no apila mas de 1 compensation por (nodo, dia).
      -- Una sola sentencia: carga por (nodo, dia) en lb2_rload y carga de la ciudad por dia en lb2_rday.
      CREATE TEMP TABLE pg_temp.lb2_rday (d date NOT NULL, n integer NOT NULL DEFAULT 0) ON COMMIT DROP;
      WITH src AS (
        SELECT COALESCE(c.node_id, s.cur_node) AS node_id, COALESCE(c.cell_date, s.fecha) AS d,
               (a.generation_source = 'compensation') AS comp
          FROM pg_temp.lb2_ship s
          JOIN public.allocation_plan_details a ON a.id = s.id
          LEFT JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell AND NOT s.frozen
        UNION ALL
        SELECT a.origin_node_id, a.fecha_programada, (a.generation_source = 'compensation')
          FROM public.allocation_plan_details a
          JOIN pg_temp.lb2_nodes n ON n.node_id = a.origin_node_id
         WHERE a.account_id = v_account_id AND a.status <> 'cancelled'
           AND a.fecha_programada BETWEEN v_from AND p_end_date
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_ship s WHERE s.id = a.id)
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_defer x WHERE x.id = a.id)),
      upd AS (
        UPDATE pg_temp.lb2_rload g SET base = x.nb, added = x.nc
          FROM (SELECT node_id, d, (count(*) FILTER (WHERE NOT comp))::int AS nb,
                       (count(*) FILTER (WHERE comp))::int AS nc
                  FROM src GROUP BY node_id, d) x
         WHERE x.node_id = g.node_id AND x.d = g.d
        RETURNING 1)
      INSERT INTO pg_temp.lb2_rday (d, n)
      SELECT dd.d, COALESCE(x.n, 0)
        FROM pg_temp.lb2_days dd
        LEFT JOIN (SELECT d, count(*)::int AS n FROM src GROUP BY d) x ON x.d = dd.d;

      -- Destinos posibles: nodos activos con panelista activo de las ciudades destino de las candidatas.
      CREATE TEMP TABLE pg_temp.lb2_rdest (
        node_id uuid NOT NULL, city_id uuid, node_code text, panelist_id uuid, panelist_name text
      ) ON COMMIT DROP;
      INSERT INTO pg_temp.lb2_rdest
      SELECT n.id, n.city_id, n.auto_id, pan.id, pan.name::text
        FROM public.nodes n
        JOIN LATERAL (SELECT p.id, p.name FROM public.panelists p
                       WHERE p.node_id = n.id AND p.account_id = v_account_id AND p.status = 'active'
                       ORDER BY p.created_at, p.id LIMIT 1) pan ON true
       WHERE n.account_id = v_account_id AND n.status = 'active'
         AND n.city_id IN (SELECT DISTINCT c.dest_city FROM pg_temp.lb2_rcand c WHERE c.waiting IS NULL);
      -- Huecos de destino: (nodo destino valido, dia laborable del periodo sin ausencia). recv = recepciones no
      -- canceladas ese dia (las de esta ciudad en su dia tras la equidad); comp = de ellas, 'compensation' (de
      -- cualquier ciudad origen). Tope TOTAL de recepcion: como mucho 1 compensation por (nodo destino, dia).
      CREATE TEMP TABLE pg_temp.lb2_rdslot (
        city_id uuid, node_id uuid, node_code text, d date,
        recv integer NOT NULL DEFAULT 0, comp integer NOT NULL DEFAULT 0
      ) ON COMMIT DROP;
      INSERT INTO pg_temp.lb2_rdslot (city_id, node_id, node_code, d)
      SELECT t.city_id, t.node_id, t.node_code, dd.d
        FROM pg_temp.lb2_rdest t CROSS JOIN pg_temp.lb2_days dd
       WHERE NOT EXISTS (SELECT 1 FROM public.panelist_unavailability u
                           JOIN public.panelists p ON p.id = u.panelist_id AND p.account_id = v_account_id AND p.status = 'active'
                          WHERE p.node_id = t.node_id AND u.account_id = v_account_id AND u.status = 'active'
                            AND dd.d BETWEEN u.start_date AND u.end_date);
      WITH rc AS (
        SELECT s.dest_node AS node_id, COALESCE(c.cell_date, s.fecha) AS d, (a.generation_source = 'compensation') AS comp
          FROM pg_temp.lb2_ship s
          JOIN public.allocation_plan_details a ON a.id = s.id
          LEFT JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell AND NOT s.frozen
        UNION ALL
        SELECT a.destination_node_id, a.fecha_programada, (a.generation_source = 'compensation')
          FROM public.allocation_plan_details a
         WHERE a.account_id = v_account_id AND a.status <> 'cancelled'
           AND a.destination_node_id IN (SELECT t.node_id FROM pg_temp.lb2_rdest t)
           AND a.fecha_programada BETWEEN v_from AND p_end_date
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_ship s WHERE s.id = a.id)
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_defer x WHERE x.id = a.id))
      UPDATE pg_temp.lb2_rdslot r SET recv = x.n, comp = x.nc
        FROM (SELECT node_id, d, count(*)::int AS n, (count(*) FILTER (WHERE comp))::int AS nc
                FROM rc GROUP BY node_id, d) x
       WHERE x.node_id = r.node_id AND x.d = r.d;
      -- Estadisticas para que el planificador elija bien las uniones de la busqueda por candidata.
      ANALYZE pg_temp.lb2_rload;
      ANALYZE pg_temp.lb2_rdslot;
      ANALYZE pg_temp.lb2_rday;

      -- Sustitucion (antes que colocar como extra): las anotaciones ocupan el hueco de una fila 'pobox' pendiente
      -- de esta ciudad, en su (nodo origen, dia) tras la equidad. Solo filas sin material, incidencias ni lecturas
      -- enlazadas y en un (nodo, dia) valido de la rejilla (lb2_rload ya excluye hoy-fence, ausencias y no laborables;
      -- el dia >= manana lo pone c.ps). La ruta es la de la anotacion: destino original si es valido ese dia, si no otro
      -- de su ciudad destino. Mismos topes de 1 compensation por (nodo origen, dia) y (nodo destino, dia).
      CREATE TEMP TABLE pg_temp.lb2_rpb (
        id uuid NOT NULL, node_id uuid, d date, dest_node uuid, used boolean NOT NULL DEFAULT false
      ) ON COMMIT DROP;
      INSERT INTO pg_temp.lb2_rpb (id, node_id, d, dest_node)
      SELECT s.id, COALESCE(c.node_id, s.cur_node), COALESCE(c.cell_date, s.fecha), s.dest_node
        FROM pg_temp.lb2_ship s
        JOIN public.allocation_plan_details a ON a.id = s.id AND a.generation_source = 'pobox'
        LEFT JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell AND NOT s.frozen
       WHERE NOT EXISTS (SELECT 1 FROM public.material_hold m WHERE m.allocation_plan_detail_id = s.id)
         AND NOT EXISTS (SELECT 1 FROM public.shipment_incident si WHERE si.parcel_id = s.id)
         AND NOT EXISTS (SELECT 1 FROM public.panelist_incident pi WHERE pi.allocation_plan_detail_id = s.id)
         AND NOT EXISTS (SELECT 1 FROM public.one_db o WHERE o.allocation_detail_id = s.id);
      IF EXISTS (SELECT 1 FROM pg_temp.lb2_rpb) THEN
        FOR v_rc IN
          SELECT c.ds_id, c.plan_id, c.o_node, c.d_node, c.dest_city, c.ps, c.pe
            FROM pg_temp.lb2_rcand c WHERE c.waiting IS NULL ORDER BY c.ord
        LOOP
          SELECT p.id, p.node_id, p.d, p.dest_node, t.node_id, g.cell_id
            INTO v_mv_id, v_r_onode, v_r_day, v_dst_node, v_r_dnode, v_r_cell
            FROM pg_temp.lb2_rpb p
            JOIN pg_temp.lb2_rload g ON g.node_id = p.node_id AND g.d = p.d
            JOIN pg_temp.lb2_rdslot t ON t.city_id = v_rc.dest_city AND t.d = p.d AND t.node_id <> p.node_id
            LEFT JOIN pg_temp.lb2_rdslot td ON td.node_id = v_rc.d_node AND td.d = p.d AND td.node_id <> p.node_id
            JOIN pg_temp.lb2_ship sp ON sp.id = p.id
           WHERE NOT p.used
             AND p.d BETWEEN v_rc.ps AND v_rc.pe
             AND g.added = 0
             AND t.comp = 0
             AND (t.node_id = v_rc.d_node OR td.node_id IS NULL)
             -- topes: la ruta nueva no supera ninguna regla (la 'pobox' sustituida deja de contar en su ruta)
             AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_capn k JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
                              WHERE k.node_id = p.node_id AND k.d = p.d
                                AND COALESCE(public.balance_route_allowed(p_city_id, v_rc.dest_city, r.ids, r.mode), false)
                                AND k.n - CASE WHEN sp.cap_on AND COALESCE(public.balance_route_allowed(p_city_id, sp.dest_city, r.ids, r.mode), false)
                                               THEN 1 ELSE 0 END >= r.maxn)
           ORDER BY p.d, t.recv, t.node_code, t.node_id, p.id
           LIMIT 1;
          CONTINUE WHEN NOT FOUND;
          UPDATE pg_temp.lb2_capn k SET n = k.n - 1
            FROM pg_temp.lb2_rules r, pg_temp.lb2_ship s
           WHERE s.id = v_mv_id AND s.cap_on AND r.rule_id = k.rule_id AND k.node_id = v_r_onode AND k.d = v_r_day
             AND COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, r.ids, r.mode), false);
          INSERT INTO pg_temp.lb2_capn AS k (node_id, d, rule_id, n)
          SELECT v_r_onode, v_r_day, r.rule_id, 1 FROM pg_temp.lb2_rules r
           WHERE COALESCE(public.balance_route_allowed(p_city_id, v_rc.dest_city, r.ids, r.mode), false)
          ON CONFLICT (node_id, d, rule_id) DO UPDATE SET n = k.n + 1;
          INSERT INTO pg_temp.lb2_reint (id, ds_id, plan_id, o_node, d_node, d, o_pid, o_pname, d_pid, d_pname,
                                         ds_o_node, ds_d_node, cell_id, pb_id, pb_old_dest)
          SELECT v_mv_id, v_rc.ds_id, v_rc.plan_id, v_r_onode, v_r_dnode, v_r_day, n.panelist_id, n.panelist_name,
                 t.panelist_id, t.panelist_name, v_rc.o_node, v_rc.d_node, NULL, v_mv_id, v_dst_node
            FROM pg_temp.lb2_nodes n, pg_temp.lb2_rdest t
           WHERE n.node_id = v_r_onode AND t.node_id = v_r_dnode;
          UPDATE pg_temp.lb2_rpb SET used = true WHERE id = v_mv_id;
          -- el envio ya contaba en la carga del origen: pasa de 'base' a 'added' (sin envio extra)
          UPDATE pg_temp.lb2_rload SET base = base - 1, added = added + 1 WHERE node_id = v_r_onode AND d = v_r_day;
          UPDATE pg_temp.lb2_rdslot SET recv = recv + 1, comp = comp + 1 WHERE node_id = v_r_dnode AND d = v_r_day;
          UPDATE pg_temp.lb2_rdslot SET recv = recv - 1 WHERE node_id = v_dst_node AND d = v_r_day;
        END LOOP;
      END IF;
      SELECT count(*) INTO v_pb_replaced FROM pg_temp.lb2_reint WHERE pb_id IS NOT NULL;

      -- Una a una (orden: fecha original, alta) para que la carga de las ya colocadas cuente en las siguientes.
      -- Se elige (nodo origen, dia, nodo destino) a la vez:
      --   * origen: el original si ese dia es valido; si no, cualquier nodo valido de la ciudad ese dia;
      --   * destino: el original si ese dia es valido (y distinto del origen); si no, otro de la ciudad destino;
      --   * topes totales: 0 compensation previas en (origen, dia) y en (destino, dia);
      --   * orden: menos envios del nodo origen ese dia, menos recepciones del destino ese dia, menos envios de la
      --     ciudad ese dia (prefiere los dias vacios), fecha.
      FOR v_rc IN
        SELECT c.ds_id, c.plan_id, c.o_node, c.d_node, c.dest_city, c.ps, c.pe
          FROM pg_temp.lb2_rcand c WHERE c.waiting IS NULL
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_reint r WHERE r.ds_id = c.ds_id)   -- ya sustituyo a una 'pobox'
         ORDER BY c.ord
      LOOP
        SELECT g.node_id, g.d, g.cell_id, t.node_id INTO v_r_onode, v_r_day, v_r_cell, v_r_dnode
          FROM pg_temp.lb2_rload g
          JOIN pg_temp.lb2_rday y ON y.d = g.d
          JOIN pg_temp.lb2_rdslot t ON t.city_id = v_rc.dest_city AND t.d = g.d AND t.node_id <> g.node_id
          -- el nodo origen / destino original, si ese dia es valido (si lo es, solo se usa el original)
          LEFT JOIN pg_temp.lb2_rload go ON go.node_id = v_rc.o_node AND go.d = g.d
          LEFT JOIN pg_temp.lb2_rdslot td ON td.node_id = v_rc.d_node AND td.d = g.d AND td.node_id <> g.node_id
         WHERE g.d BETWEEN v_rc.ps AND v_rc.pe
           AND g.added = 0                                       -- tope origen: 1 compensation por (nodo, dia)
           AND t.comp = 0                                        -- tope destino: 1 compensation por (nodo, dia)
           AND (g.node_id = v_rc.o_node OR go.node_id IS NULL)
           AND (t.node_id = v_rc.d_node OR td.node_id IS NULL)
           -- topes diarios por nodo: (nodo origen, dia) sin regla en su maximo para la ruta de la anotacion
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_capn k JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
                            WHERE k.node_id = g.node_id AND k.d = g.d AND k.n >= r.maxn
                              AND COALESCE(public.balance_route_allowed(p_city_id, v_rc.dest_city, r.ids, r.mode), false))
         ORDER BY g.base + g.added, t.recv, y.n, g.d, g.vrank, t.node_code, t.node_id
         LIMIT 1;
        IF NOT FOUND THEN
          -- Sin ningun (nodo origen, dia) con hueco: las demas tampoco caben.
          EXIT WHEN NOT EXISTS (SELECT 1 FROM pg_temp.lb2_rload WHERE added = 0);
          CONTINUE;
        END IF;
        INSERT INTO pg_temp.lb2_reint (id, ds_id, plan_id, o_node, d_node, d, o_pid, o_pname, d_pid, d_pname,
                                       ds_o_node, ds_d_node, cell_id)
        SELECT gen_random_uuid(), v_rc.ds_id, v_rc.plan_id, v_r_onode, v_r_dnode, v_r_day, n.panelist_id,
               n.panelist_name, t.panelist_id, t.panelist_name, v_rc.o_node, v_rc.d_node, v_r_cell
          FROM pg_temp.lb2_nodes n, pg_temp.lb2_rdest t
         WHERE n.node_id = v_r_onode AND t.node_id = v_r_dnode;
        UPDATE pg_temp.lb2_rload SET added = added + 1 WHERE node_id = v_r_onode AND d = v_r_day;
        UPDATE pg_temp.lb2_rday SET n = n + 1 WHERE d = v_r_day;
        INSERT INTO pg_temp.lb2_capn AS k (node_id, d, rule_id, n)
        SELECT v_r_onode, v_r_day, r.rule_id, 1 FROM pg_temp.lb2_rules r
         WHERE COALESCE(public.balance_route_allowed(p_city_id, v_rc.dest_city, r.ids, r.mode), false)
        ON CONFLICT (node_id, d, rule_id) DO UPDATE SET n = k.n + 1;
        UPDATE pg_temp.lb2_rdslot SET recv = recv + 1, comp = comp + 1 WHERE node_id = v_r_dnode AND d = v_r_day;
      END LOOP;
      UPDATE pg_temp.lb2_rcand c SET placed = true WHERE c.ds_id IN (SELECT r.ds_id FROM pg_temp.lb2_reint r);

      -- Motivo de espera de las que no se colocaron.
      UPDATE pg_temp.lb2_rcand c
         SET waiting = CASE
               WHEN NOT EXISTS (SELECT 1 FROM pg_temp.lb2_rload g WHERE g.d BETWEEN c.ps AND c.pe)
                 THEN 'no_origin_panelist'
               WHEN NOT EXISTS (SELECT 1 FROM pg_temp.lb2_rload g
                                  JOIN pg_temp.lb2_rdslot t ON t.city_id = c.dest_city AND t.d = g.d
                                                           AND t.node_id <> g.node_id
                                 WHERE g.d BETWEEN c.ps AND c.pe)
                 THEN 'no_dest_panelist'
               ELSE 'no_capacity' END
       WHERE NOT c.placed AND c.waiting IS NULL;
    END IF;
  END IF;   -- v_rc_any

  -- ===== 6P. FASE POBOX (spec seccion 6). Con POBOX efectiva la politica es 'daily': una celda (nodo, dia)
  -- existe si y solo si el nodo es valido y esta disponible ese dia laborable >= v_from.
  CREATE TEMP TABLE pg_temp.lb2_new (
    id uuid PRIMARY KEY, plan_id uuid, origin_node uuid, origin_cell integer, dest_node uuid, d date
  ) ON COMMIT DROP;

  IF v_pobox THEN
    -- Estado tras la equidad: un registro por envio no cancelado con origen en la ciudad. Los pendientes del
    -- periodo (lb2_ship) son movibles y llevan el rango de su plan; el resto es fijo. Ventana: desde el lunes
    -- de la semana de v_from hasta fin + 6 (para contar la carga de semanas completas).
    CREATE TEMP TABLE pg_temp.lb2_pb (
      id uuid PRIMARY KEY, node_id uuid, d date, movable boolean, plan_start date, plan_end date,
      dest_node uuid, dest_bad boolean NOT NULL DEFAULT false,
      reint boolean NOT NULL DEFAULT false,  -- muestra reintroducida en esta ejecucion (fase R)
      comp boolean NOT NULL DEFAULT false    -- fila 'compensation' (ya existente o de esta ejecucion)
    ) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_pb (id, node_id, d, movable, plan_start, plan_end, dest_node, dest_bad, comp)
    SELECT s.id, COALESCE(c.node_id, s.cur_node), COALESCE(c.cell_date, s.fecha), NOT s.frozen, p.start_date, p.end_date,
           s.dest_node, s.dest_bad, s.comp
      FROM pg_temp.lb2_ship s
      LEFT JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell
      JOIN public.allocation_plan_details a ON a.id = s.id
      LEFT JOIN public.allocation_plans p ON p.id = a.plan_id;
    INSERT INTO pg_temp.lb2_pb (id, node_id, d, movable, plan_start, plan_end, dest_node, dest_bad, comp)
    SELECT a.id, a.origin_node_id, a.fecha_programada, false, NULL, NULL, a.destination_node_id,
           -- pendiente/avisada hacia un destino sin panelista activo: no saldra (el bot no la avisa)
           a.status IN ('pending', 'notified')
             AND NOT EXISTS (SELECT 1 FROM public.panelists p WHERE p.node_id = a.destination_node_id
                               AND p.account_id = v_account_id AND p.status = 'active'),
           a.generation_source = 'compensation'
      FROM public.allocation_plan_details a
      JOIN pg_temp.lb2_nodes n ON n.node_id = a.origin_node_id
     WHERE a.account_id = v_account_id
       AND a.status <> 'cancelled'
       AND a.fecha_programada BETWEEN date_trunc('week', v_from)::date AND p_end_date + 6
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_ship s WHERE s.id = a.id)
       -- las que se apartan al registro ya no cubren su dia
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_defer d WHERE d.id = a.id);
    CREATE INDEX ON pg_temp.lb2_pb (d);
    CREATE INDEX ON pg_temp.lb2_pb (node_id, d);

    -- Planes activos de la cuenta que tocan el periodo y su avance (no pendientes / total).
    CREATE TEMP TABLE pg_temp.lb2_plans (
      plan_id uuid PRIMARY KEY, start_date date, end_date date, progress numeric, product_id uuid
    ) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_plans
    SELECT p.id, p.start_date, p.end_date,
           COALESCE((SELECT (count(*) FILTER (WHERE x.status <> 'pending'))::numeric / NULLIF(count(*), 0)
                       FROM public.allocation_plan_details x
                      WHERE x.plan_id = p.id AND x.account_id = v_account_id), 0),
           p.product_id
      FROM public.allocation_plans p
     WHERE p.account_id = v_account_id AND p.status = 'active'
       AND p.start_date <= p_end_date AND p.end_date >= v_from
       AND (p_product_id IS NULL OR p.product_id = p_product_id);   -- filtro de producto: solo crea en sus planes

    -- Reparto de las 'pobox' por producto (account_config.pobox_product_shares). cnt = 'pobox' no canceladas de la
    -- cuenta por producto; se suman las que se crean en esta ejecucion. Sin reparto la tabla queda vacia.
    CREATE TEMP TABLE pg_temp.lb2_pshare (product_id uuid PRIMARY KEY, pct integer, cnt integer) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_pshare
    SELECT (s->>'product_id')::uuid, (s->>'pct')::int,
           (SELECT count(*) FROM public.allocation_plan_details a
              JOIN public.allocation_plans ap ON ap.id = a.plan_id
             WHERE a.account_id = v_account_id AND a.generation_source = 'pobox' AND a.status <> 'cancelled'
               AND ap.product_id = (s->>'product_id')::uuid)::int
      FROM public.account_config ac CROSS JOIN LATERAL jsonb_array_elements(ac.pobox_product_shares) s
     WHERE ac.account_id = v_account_id AND (s->>'pct')::int > 0
    ON CONFLICT DO NOTHING;

    -- Ciudades que ya son destino de esta ciudad en cada plan (rutas existentes).
    CREATE TEMP TABLE pg_temp.lb2_routes (plan_id uuid, city_id uuid, PRIMARY KEY (plan_id, city_id)) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_routes
    SELECT DISTINCT x.plan_id, dn.city_id
      FROM public.allocation_plan_details x
      JOIN pg_temp.lb2_nodes o ON o.node_id = x.origin_node_id
      JOIN public.nodes dn ON dn.id = x.destination_node_id AND dn.account_id = v_account_id
      JOIN pg_temp.lb2_plans pl ON pl.plan_id = x.plan_id
     WHERE x.account_id = v_account_id AND x.status <> 'cancelled' AND dn.city_id <> p_city_id;

    -- Destinos posibles: nodos activos con panelista activo de OTRA ciudad de la cuenta.
    CREATE TEMP TABLE pg_temp.lb2_dest (
      node_id uuid PRIMARY KEY, city_id uuid, node_code text, panelist_id uuid, panelist_name text
    ) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_dest
    SELECT n.id, n.city_id, n.auto_id, pan.id, pan.name::text
      FROM public.nodes n
      JOIN public.cities c ON c.id = n.city_id AND c.account_id = v_account_id
      JOIN LATERAL (SELECT p.id, p.name FROM public.panelists p
                     WHERE p.node_id = n.id AND p.account_id = v_account_id AND p.status = 'active'
                     ORDER BY p.created_at, p.id LIMIT 1) pan ON true
     WHERE n.account_id = v_account_id AND n.city_id <> p_city_id AND n.status = 'active'
       -- filtro de ciudades: solo destinos con ruta permitida
       AND (NOT v_filter OR COALESCE(public.balance_route_allowed(p_city_id, n.city_id, p_city_filter_ids, p_city_filter_mode), false));
    CREATE TEMP TABLE pg_temp.lb2_dabsent (node_id uuid, d date, PRIMARY KEY (node_id, d)) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_dabsent
    SELECT DISTINCT p.node_id, dd.d
      FROM public.panelist_unavailability u
      JOIN public.panelists p ON p.id = u.panelist_id AND p.account_id = v_account_id AND p.status = 'active'
      JOIN pg_temp.lb2_dest t ON t.node_id = p.node_id
      JOIN pg_temp.lb2_days dd ON dd.d BETWEEN u.start_date AND u.end_date
     WHERE u.account_id = v_account_id AND u.status = 'active';
    -- Recepciones por nodo destino y dia (no canceladas) en la ventana; los envios creados se suman aqui.
    CREATE TEMP TABLE pg_temp.lb2_dload (node_id uuid, d date, n integer) ON COMMIT DROP;
    INSERT INTO pg_temp.lb2_dload
    SELECT a.destination_node_id, a.fecha_programada, count(*)::int
      FROM public.allocation_plan_details a
      JOIN pg_temp.lb2_dest t ON t.node_id = a.destination_node_id
     WHERE a.account_id = v_account_id AND a.status <> 'cancelled'
       AND a.fecha_programada BETWEEN date_trunc('week', v_from)::date AND p_end_date + 6
       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_defer d WHERE d.id = a.id)
     GROUP BY a.destination_node_id, a.fecha_programada;
    -- Las reintroducidas por la fase R cubren su dia, cargan su nodo origen y su destino (no son movibles).
    INSERT INTO pg_temp.lb2_pb (id, node_id, d, movable, dest_node, reint, comp)
    SELECT r.id, r.o_node, r.d, false, r.d_node, true, true FROM pg_temp.lb2_reint r WHERE r.pb_id IS NULL;
    -- Las 'pobox' convertidas ya estan (cubren su dia): pasan a 'compensation' fija con el destino nuevo.
    UPDATE pg_temp.lb2_pb b SET movable = false, comp = true, dest_node = r.d_node, dest_bad = false
      FROM pg_temp.lb2_reint r WHERE r.pb_id = b.id;
    INSERT INTO pg_temp.lb2_dload SELECT r.d_node, r.d, 1 FROM pg_temp.lb2_reint r;
    INSERT INTO pg_temp.lb2_dload SELECT r.pb_old_dest, r.d, -1 FROM pg_temp.lb2_reint r WHERE r.pb_id IS NOT NULL;
    CREATE INDEX ON pg_temp.lb2_dload (node_id, d);

    -- Dias sin cubrir tras la equidad (antes de reintroducir), en orden. Mover solo saca de dias con >= 2 y
    -- reintroducir/crear solo cubre el dia tratado, asi que la lista inicial no cambia durante el bucle.
    FOR v_day IN
      SELECT dd.d FROM pg_temp.lb2_days dd
       WHERE NOT EXISTS (SELECT 1 FROM pg_temp.lb2_pb b WHERE b.d = dd.d AND NOT b.reint AND NOT b.dest_bad)
       ORDER BY dd.d
    LOOP
      v_pb_missing := v_pb_missing + 1;
      v_wk := date_trunc('week', v_day)::date;

      -- (0) Ya cubierto por una muestra reintroducida en la fase R (que prefiere los dias vacios de la ciudad):
      -- el dia se cubre compensando la deuda, sin mover ni crear (spec 3.2 bis). Es la unica via por la que POBOX
      -- usa el registro: una anotacion que pudiera servir un dia vacio ya la ha colocado la fase R.
      IF EXISTS (SELECT 1 FROM pg_temp.lb2_pb b WHERE b.d = v_day AND b.reint) THEN
        v_pb_reint := v_pb_reint + 1;
        CONTINUE;
      END IF;

      -- (a) Mover: pendiente del dia mas cercano con >= 2 envios; misma semana primero (atras, luego delante),
      -- despues semanas +-1, +-2...; su nodo debe tener celda ese dia y el dia debe caer en su plan.
      SELECT b.id, cl.cell_id, b.node_id, b.d, s.dest_city, s.cap_on
        INTO v_mv_id, v_mv_cell, v_mv_node, v_mv_from, v_mv_dcity, v_mv_capon
        FROM pg_temp.lb2_pb b
        JOIN (SELECT x.d FROM pg_temp.lb2_pb x WHERE x.d BETWEEN v_from AND p_end_date AND NOT x.dest_bad
               GROUP BY x.d HAVING count(*) >= 2) dc ON dc.d = b.d
        JOIN pg_temp.lb2_cells cl ON cl.node_id = b.node_id AND cl.cell_date = v_day
        JOIN pg_temp.lb2_ship s ON s.id = b.id
       WHERE b.movable AND NOT b.dest_bad
         -- topes diarios por nodo: el dia nuevo no tiene ninguna regla de su ruta en el maximo
         AND (NOT s.cap_on
              OR NOT EXISTS (SELECT 1 FROM pg_temp.lb2_capn k JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
                              WHERE k.node_id = b.node_id AND k.d = v_day AND k.n >= r.maxn
                                AND COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, r.ids, r.mode), false)))
         -- una 'compensation' movible no va a un (nodo destino, dia) que ya recibe una (tope R5)
         AND (NOT b.comp
              OR (NOT EXISTS (SELECT 1 FROM pg_temp.lb2_pb x WHERE x.comp AND x.dest_node = b.dest_node AND x.d = v_day)
                  AND NOT EXISTS (SELECT 1 FROM public.allocation_plan_details a
                                   WHERE a.account_id = v_account_id AND a.generation_source = 'compensation'
                                     AND a.status <> 'cancelled' AND a.destination_node_id = b.dest_node
                                     AND a.fecha_programada = v_day
                                     AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_pb y WHERE y.id = a.id))))
         AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = b.dest_node AND x.d = v_day)
         AND v_day BETWEEN COALESCE(b.plan_start, v_day) AND COALESCE(b.plan_end, v_day)
       ORDER BY abs(date_trunc('week', b.d)::date - v_wk), (b.d > v_day), abs(b.d - v_day), b.id
       LIMIT 1;
      IF FOUND THEN
        UPDATE pg_temp.lb2_pb SET d = v_day WHERE id = v_mv_id;
        UPDATE pg_temp.lb2_ship SET new_cell = v_mv_cell, pobox_move = true WHERE id = v_mv_id;
        IF v_mv_capon THEN
          UPDATE pg_temp.lb2_capn k SET n = k.n - 1
            FROM pg_temp.lb2_rules r
           WHERE r.rule_id = k.rule_id AND k.node_id = v_mv_node AND k.d = v_mv_from
             AND COALESCE(public.balance_route_allowed(p_city_id, v_mv_dcity, r.ids, r.mode), false);
          INSERT INTO pg_temp.lb2_capn AS k (node_id, d, rule_id, n)
          SELECT v_mv_node, v_day, r.rule_id, 1 FROM pg_temp.lb2_rules r
           WHERE COALESCE(public.balance_route_allowed(p_city_id, v_mv_dcity, r.ids, r.mode), false)
          ON CONFLICT (node_id, d, rule_id) DO UPDATE SET n = k.n + 1;
        END IF;
        v_pb_moved := v_pb_moved + 1;
        CONTINUE;
      END IF;

      -- (b) Crear. Con reparto por producto: el producto mas por debajo de su porcentaje (deficit = pct% del total
      -- tras crear esta - las que ya tiene; empate: mayor pct) con un plan que cubra el dia, y dentro de el el plan
      -- menos avanzado. Sin reparto, o si ningun producto del reparto tiene plan ese dia: plan menos avanzado que
      -- cubre el dia (empate: fin mas lejano).
      v_plan := NULL; v_org_node := NULL; v_org_cell := NULL; v_dst_node := NULL;
      SELECT p.plan_id INTO v_plan FROM pg_temp.lb2_plans p
        JOIN pg_temp.lb2_pshare s ON s.product_id = p.product_id
       WHERE v_day BETWEEN p.start_date AND p.end_date
       ORDER BY s.pct * ((SELECT sum(x.cnt) FROM pg_temp.lb2_pshare x) + 1)::numeric / 100 - s.cnt DESC, s.pct DESC,
                p.progress, p.end_date DESC, p.plan_id
       LIMIT 1;
      IF v_plan IS NULL THEN
        SELECT p.plan_id INTO v_plan FROM pg_temp.lb2_plans p
         WHERE v_day BETWEEN p.start_date AND p.end_date
         ORDER BY p.progress, p.end_date DESC, p.plan_id LIMIT 1;
      END IF;
      -- Origen: nodo de la ciudad disponible ese dia con menos envios en la semana (empate: en el periodo).
      -- Topes: solo nodos con algun destino disponible ese dia cuya ruta no rompa ninguna regla.
      SELECT cl.node_id, cl.cell_id INTO v_org_node, v_org_cell
        FROM pg_temp.lb2_cells cl
       WHERE cl.cell_date = v_day
         AND EXISTS (SELECT 1 FROM pg_temp.lb2_dest t
                      WHERE NOT EXISTS (SELECT 1 FROM pg_temp.lb2_dabsent x WHERE x.node_id = t.node_id AND x.d = v_day)
                        AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_capn k JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
                                         WHERE k.node_id = cl.node_id AND k.d = v_day AND k.n >= r.maxn
                                           AND COALESCE(public.balance_route_allowed(p_city_id, t.city_id, r.ids, r.mode), false)))
       ORDER BY (SELECT count(*) FROM pg_temp.lb2_pb b WHERE b.node_id = cl.node_id AND b.d BETWEEN v_wk AND v_wk + 6),
                (SELECT count(*) FROM pg_temp.lb2_pb b WHERE b.node_id = cl.node_id AND b.d BETWEEN v_from AND p_end_date),
                cl.valid_rank
       LIMIT 1;
      -- Destino: nodo valido y disponible de otra ciudad; primero ciudades ya emparejadas en el plan, luego menos
      -- recepciones en la semana, luego en el periodo.
      IF v_plan IS NOT NULL THEN
        SELECT t.node_id, t.city_id INTO v_dst_node, v_mv_dcity
          FROM pg_temp.lb2_dest t
         WHERE NOT EXISTS (SELECT 1 FROM pg_temp.lb2_dabsent x WHERE x.node_id = t.node_id AND x.d = v_day)
           -- topes: solo ciudades destino cuya ruta no rompe ninguna regla en (origen, dia)
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_capn k JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
                            WHERE k.node_id = v_org_node AND k.d = v_day AND k.n >= r.maxn
                              AND COALESCE(public.balance_route_allowed(p_city_id, t.city_id, r.ids, r.mode), false))
         ORDER BY EXISTS (SELECT 1 FROM pg_temp.lb2_routes r WHERE r.plan_id = v_plan AND r.city_id = t.city_id) DESC,
                  (SELECT COALESCE(sum(l.n), 0) FROM pg_temp.lb2_dload l
                    WHERE l.node_id = t.node_id AND l.d BETWEEN v_wk AND v_wk + 6),
                  (SELECT COALESCE(sum(l.n), 0) FROM pg_temp.lb2_dload l
                    WHERE l.node_id = t.node_id AND l.d BETWEEN v_from AND p_end_date),
                  t.node_code, t.node_id
         LIMIT 1;
      END IF;

      IF v_plan IS NULL OR v_org_node IS NULL OR v_dst_node IS NULL THEN
        v_pb_uncovered := v_pb_uncovered + 1;
        v_pb_unc_dates := v_pb_unc_dates || v_day::text;
        CONTINUE;
      END IF;

      v_new_id := gen_random_uuid();
      INSERT INTO pg_temp.lb2_new VALUES (v_new_id, v_plan, v_org_node, v_org_cell, v_dst_node, v_day);
      INSERT INTO pg_temp.lb2_pb VALUES (v_new_id, v_org_node, v_day, false, NULL, NULL, v_dst_node, false);
      INSERT INTO pg_temp.lb2_dload VALUES (v_dst_node, v_day, 1);
      UPDATE pg_temp.lb2_pshare s SET cnt = cnt + 1
        FROM pg_temp.lb2_plans p WHERE p.plan_id = v_plan AND s.product_id = p.product_id;
      INSERT INTO pg_temp.lb2_capn AS k (node_id, d, rule_id, n)
      SELECT v_org_node, v_day, r.rule_id, 1 FROM pg_temp.lb2_rules r
       WHERE COALESCE(public.balance_route_allowed(p_city_id, v_mv_dcity, r.ids, r.mode), false)
      ON CONFLICT (node_id, d, rule_id) DO UPDATE SET n = k.n + 1;
      v_pb_created := v_pb_created + 1;
    END LOOP;
  END IF;

  -- ===== 6C. CUMPLIMIENTO DE TOPES (solo con p_enforce_caps: lo envia la UI; el agente de operaciones, que llama
  -- con 5 argumentos, no la ejecuta). Para cada (nodo, dia, regla) por encima del maximo, por fecha y nodo, de una
  -- en una hasta bajar al maximo, solo con filas del calculo (dentro del filtro, fuera del fence, pendientes):
  --   1. quitar 'pobox' creadas en esta ejecucion y cancelar 'pobox' pendientes (las de relleno se eliminan
  --      primero); nunca una sustituida por la fase R ni una con material, incidencias o lecturas;
  --   2. mover una 'plan'/'compensation' (no congelada) al dia mas cercano del mismo nodo (delante, luego detras:
  --      +1, -1, +2...) del mismo mes, dentro de su plan y del periodo, con el destino disponible y sin superar
  --      ninguna regla (una 'compensation' ademas sin otra 'compensation' ese dia en su origen ni en su destino);
  --   3. si no hay dia, apartarla al registro (deferred_samples, motivo 'daily_cap'; nunca una con dependientes);
  --   4. lo que siga por encima se avisa: 'outside' si hay filas que solo deja fuera el filtro, si no 'unfix'
  --      (politica semanal: 'weekly', sin pasos 1-3).
  -- Una test letter del plan nunca se cancela.
  -- Politica semanal: el reparto pone todas las filas de un tramo en su primer dia (por diseno), asi que un tope por
  -- dia no tiene sentido: no se cancela, mueve ni aparta nada; solo se avisa (over_cap_weekly_policy).
  IF p_enforce_caps AND v_cap_rules > 0 THEN
    -- Indices y estadisticas solo cuando hay pasada: cada busqueda por (nodo, dia) va por indice.
    CREATE INDEX ON pg_temp.lb2_ship (new_cell);
    CREATE INDEX ON pg_temp.lb2_ship (cur_node, fecha);
    ANALYZE pg_temp.lb2_ship;
    ANALYZE pg_temp.lb2_capn;
    FOR v_cap IN
      SELECT k.node_id, k.d, k.rule_id, r.ids, r.mode, r.maxn
        FROM pg_temp.lb2_capn k
        JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
        JOIN pg_temp.lb2_nodes n ON n.node_id = k.node_id
       WHERE k.n > r.maxn AND k.d BETWEEN GREATEST(p_start_date, v_today) AND p_end_date
       ORDER BY k.d, n.node_code, k.node_id, k.rule_id
    LOOP
      IF v_date_policy = 'weekly' THEN
        INSERT INTO pg_temp.lb2_capwarn (node_id, d, kind) VALUES (v_cap.node_id, v_cap.d, 'weekly')
        ON CONFLICT DO NOTHING;
        CONTINUE;
      END IF;
      LOOP
        SELECT k.n INTO v_cn FROM pg_temp.lb2_capn k
         WHERE k.node_id = v_cap.node_id AND k.d = v_cap.d AND k.rule_id = v_cap.rule_id;
        EXIT WHEN v_cn <= v_cap.maxn;

        -- 1a. 'pobox' creada en esta ejecucion (no deberia ocurrir: se crean respetando los topes).
        IF v_pobox THEN
          v_new_id := NULL;
          SELECT w.id, t.city_id INTO v_new_id, v_mv_dcity
            FROM pg_temp.lb2_new w JOIN pg_temp.lb2_dest t ON t.node_id = w.dest_node
           WHERE w.origin_node = v_cap.node_id AND w.d = v_cap.d
             AND COALESCE(public.balance_route_allowed(p_city_id, t.city_id, v_cap.ids, v_cap.mode), false)
           ORDER BY w.id LIMIT 1;
          IF v_new_id IS NOT NULL THEN
            DELETE FROM pg_temp.lb2_new WHERE id = v_new_id;
            UPDATE pg_temp.lb2_capn k SET n = k.n - 1
              FROM pg_temp.lb2_rules r
             WHERE r.rule_id = k.rule_id AND k.node_id = v_cap.node_id AND k.d = v_cap.d
               AND COALESCE(public.balance_route_allowed(p_city_id, v_mv_dcity, r.ids, r.mode), false);
            v_pb_created := v_pb_created - 1;
            v_pb_uncovered := v_pb_uncovered + 1;
            v_pb_unc_dates := v_pb_unc_dates || v_cap.d::text;
            CONTINUE;
          END IF;
        END IF;

        -- 1b. 'pobox' pendiente del calculo en ese nodo y dia dentro de la regla: se cancela.
        v_mv_id := NULL;
        -- posicion = celda nueva (no congeladas) o la actual (congeladas); dos busquedas por indice
        SELECT s.id, s.dest_city INTO v_mv_id, v_mv_dcity
          FROM pg_temp.lb2_ship s
         WHERE s.is_pobox AND s.cap_on
           AND ((NOT s.frozen AND s.new_cell IN (SELECT c.cell_id FROM pg_temp.lb2_cells c
                                                  WHERE c.node_id = v_cap.node_id AND c.cell_date = v_cap.d))
                OR ((s.frozen OR s.new_cell IS NULL) AND s.cur_node = v_cap.node_id AND s.fecha = v_cap.d))
           AND COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, v_cap.ids, v_cap.mode), false)
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_reint ri WHERE ri.pb_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM public.material_hold m WHERE m.allocation_plan_detail_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM public.shipment_incident si WHERE si.parcel_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM public.panelist_incident pi WHERE pi.allocation_plan_detail_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM public.one_db o WHERE o.allocation_detail_id = s.id)
         ORDER BY s.fecha DESC, s.id
         LIMIT 1;
        IF v_mv_id IS NOT NULL THEN
          INSERT INTO pg_temp.lb2_cancel VALUES (v_mv_id);
          DELETE FROM pg_temp.lb2_ship WHERE id = v_mv_id;
          UPDATE pg_temp.lb2_capn k SET n = k.n - 1
            FROM pg_temp.lb2_rules r
           WHERE r.rule_id = k.rule_id AND k.node_id = v_cap.node_id AND k.d = v_cap.d
             AND COALESCE(public.balance_route_allowed(p_city_id, v_mv_dcity, r.ids, r.mode), false);
          v_cap_cancelled := v_cap_cancelled + 1;
          CONTINUE;
        END IF;

        -- 2. Mover una 'plan'/'compensation' al dia mas cercano con hueco.
        v_mv_id := NULL;
        SELECT s.id, cl.cell_id, cl.cell_date, s.dest_city INTO v_mv_id, v_mv_cell, v_mv_from, v_mv_dcity
          FROM pg_temp.lb2_ship s
          JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell
          JOIN pg_temp.lb2_cells cl ON cl.node_id = c.node_id AND cl.month_start = s.month_key AND cl.cell_date <> c.cell_date
         WHERE NOT s.frozen AND NOT s.is_pobox AND s.cap_on
           AND c.node_id = v_cap.node_id AND c.cell_date = v_cap.d
           AND COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, v_cap.ids, v_cap.mode), false)
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_reint ri WHERE ri.pb_id = s.id)
           AND (s.plan_start IS NULL OR cl.cell_date BETWEEN s.plan_start AND s.plan_end)
           AND cl.node_id <> s.dest_node
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_sdabs x WHERE x.node_id = s.dest_node AND x.d = cl.cell_date)
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_capn k JOIN pg_temp.lb2_rules r ON r.rule_id = k.rule_id
                            WHERE k.node_id = cl.node_id AND k.d = cl.cell_date AND k.n >= r.maxn
                              AND COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, r.ids, r.mode), false))
           -- 'compensation': como mucho 1 por (nodo origen, dia) y por (nodo destino, dia)
           AND (NOT s.comp
                OR (NOT EXISTS (SELECT 1 FROM pg_temp.lb2_ship x
                                  LEFT JOIN pg_temp.lb2_cells xc ON xc.cell_id = x.new_cell AND NOT x.frozen
                                 WHERE x.comp AND x.id <> s.id AND COALESCE(xc.cell_date, x.fecha) = cl.cell_date
                                   AND (x.dest_node = s.dest_node OR COALESCE(xc.node_id, x.cur_node) = cl.node_id))
                    AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_reint ri
                                     WHERE ri.d = cl.cell_date AND (ri.d_node = s.dest_node OR ri.o_node = cl.node_id))
                    AND NOT EXISTS (SELECT 1 FROM public.allocation_plan_details a
                                     WHERE a.account_id = v_account_id AND a.generation_source = 'compensation'
                                       AND a.status <> 'cancelled' AND a.fecha_programada = cl.cell_date
                                       AND (a.destination_node_id = s.dest_node OR a.origin_node_id = cl.node_id)
                                       AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_ship y WHERE y.id = a.id))))
         ORDER BY abs(cl.cell_date - c.cell_date), (cl.cell_date < c.cell_date), s.comp, s.fecha DESC, s.id
         LIMIT 1;
        IF v_mv_id IS NOT NULL THEN
          UPDATE pg_temp.lb2_ship SET new_cell = v_mv_cell, cap_move = true WHERE id = v_mv_id;
          UPDATE pg_temp.lb2_capn k SET n = k.n - 1
            FROM pg_temp.lb2_rules r
           WHERE r.rule_id = k.rule_id AND k.node_id = v_cap.node_id AND k.d = v_cap.d
             AND COALESCE(public.balance_route_allowed(p_city_id, v_mv_dcity, r.ids, r.mode), false);
          INSERT INTO pg_temp.lb2_capn AS k (node_id, d, rule_id, n)
          SELECT v_cap.node_id, v_mv_from, r.rule_id, 1 FROM pg_temp.lb2_rules r
           WHERE COALESCE(public.balance_route_allowed(p_city_id, v_mv_dcity, r.ids, r.mode), false)
          ON CONFLICT (node_id, d, rule_id) DO UPDATE SET n = k.n + 1;
          v_cap_moved := v_cap_moved + 1;
          CONTINUE;
        END IF;

        -- 3. Sin dia con hueco: se aparta al registro (bloque 7.0) con motivo 'daily_cap'.
        v_mv_id := NULL;
        SELECT s.id, s.dest_city INTO v_mv_id, v_mv_dcity
          FROM pg_temp.lb2_ship s
          JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell
         WHERE NOT s.frozen AND NOT s.is_pobox AND s.cap_on
           AND c.node_id = v_cap.node_id AND c.cell_date = v_cap.d
           AND COALESCE(public.balance_route_allowed(p_city_id, s.dest_city, v_cap.ids, v_cap.mode), false)
           AND NOT EXISTS (SELECT 1 FROM pg_temp.lb2_reint ri WHERE ri.pb_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM public.material_hold m WHERE m.allocation_plan_detail_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM public.shipment_incident si WHERE si.parcel_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM public.panelist_incident pi WHERE pi.allocation_plan_detail_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM public.one_db o WHERE o.allocation_detail_id = s.id)
         ORDER BY s.comp, s.fecha DESC, s.id
         LIMIT 1;
        IF v_mv_id IS NOT NULL THEN
          INSERT INTO pg_temp.lb2_defer VALUES (v_mv_id, 'daily_cap');
          DELETE FROM pg_temp.lb2_ship WHERE id = v_mv_id;
          UPDATE pg_temp.lb2_capn k SET n = k.n - 1
            FROM pg_temp.lb2_rules r
           WHERE r.rule_id = k.rule_id AND k.node_id = v_cap.node_id AND k.d = v_cap.d
             AND COALESCE(public.balance_route_allowed(p_city_id, v_mv_dcity, r.ids, r.mode), false);
          v_cap_deferred := v_cap_deferred + 1;
          CONTINUE;
        END IF;

        -- 4. Lo que queda no se puede corregir en esta pasada: aviso.
        INSERT INTO pg_temp.lb2_capwarn (node_id, d, kind)
        SELECT v_cap.node_id, v_cap.d, CASE WHEN k.n_out > 0 THEN 'outside' ELSE 'unfix' END
          FROM pg_temp.lb2_capn k
         WHERE k.node_id = v_cap.node_id AND k.d = v_cap.d AND k.rule_id = v_cap.rule_id
        ON CONFLICT DO NOTHING;
        EXIT;
      END LOOP;
    END LOOP;
    SELECT count(DISTINCT (node_id, d)) FILTER (WHERE kind = 'unfix'),
           count(DISTINCT (node_id, d)) FILTER (WHERE kind = 'outside'),
           count(DISTINCT (node_id, d)) FILTER (WHERE kind = 'weekly')
      INTO v_cap_unfix, v_cap_outside, v_cap_weekly
      FROM pg_temp.lb2_capwarn;
    -- Las apartadas por tope cuentan como las de la fase 0 (registro, totales y escritura 7.0).
    v_def_removed := v_def_removed + v_cap_deferred;
    v_def_waiting := v_def_waiting + v_cap_deferred;
  END IF;

  UPDATE pg_temp.lb2_cells c SET new_load = x.n
    FROM (SELECT cell, count(*)::int AS n
            FROM (SELECT new_cell AS cell FROM pg_temp.lb2_ship WHERE new_cell IS NOT NULL AND NOT frozen
                  UNION ALL
                  -- carga fija: los congelados cuentan en la celda donde ya estan
                  SELECT cur_cell FROM pg_temp.lb2_ship WHERE frozen AND cur_cell IS NOT NULL
                  UNION ALL
                  SELECT origin_cell FROM pg_temp.lb2_new
                  UNION ALL
                  -- reintroducidas (fase R y POBOX): entran en matrix_after y stddev_after
                  SELECT cell_id FROM pg_temp.lb2_reint WHERE cell_id IS NOT NULL) u
           GROUP BY cell) x
   WHERE x.cell = c.cell_id;
  SELECT count(*) INTO v_reint FROM pg_temp.lb2_reint;

  -- ===== 7. Escritura (solo al aplicar).
  IF p_apply_changes THEN
    -- 7.0 Muestras apartadas: copia completa al registro y borrado del plan, en la misma transaccion y sobre el
    -- mismo conjunto (ids apartados, solo 'pending'). Se bloquean antes las filas; si lo anotado no coincide con
    -- lo calculado o con lo borrado, se aborta TODO el balanceo (nada queda a medias).
    IF v_def_removed > 0 THEN
      PERFORM 1 FROM public.allocation_plan_details a
        JOIN pg_temp.lb2_defer d ON d.id = a.id
       WHERE a.account_id = v_account_id
         FOR UPDATE OF a;
      -- Ya bloqueadas: si alguna dejo de estar pendiente, no tiene nodo destino o gano un dependiente (R2) entre la
      -- lectura y el bloqueo, se aborta nombrando las muestras.
      SELECT string_agg(d.id::text, ', ' ORDER BY d.id) INTO v_def_bad
        FROM pg_temp.lb2_defer d
        LEFT JOIN public.allocation_plan_details a ON a.id = d.id AND a.account_id = v_account_id AND a.status = 'pending'
        LEFT JOIN public.nodes dn ON dn.id = a.destination_node_id
       WHERE dn.id IS NULL;
      IF v_def_bad IS NOT NULL THEN
        RAISE EXCEPTION 'Balanceo abortado: muestras a apartar que ya no estan pendientes o sin nodo destino: %', v_def_bad;
      END IF;
      SELECT string_agg(d.id::text, ', ' ORDER BY d.id) INTO v_def_bad
        FROM pg_temp.lb2_defer d
       WHERE EXISTS (SELECT 1 FROM public.material_hold m WHERE m.allocation_plan_detail_id = d.id)
          OR EXISTS (SELECT 1 FROM public.shipment_incident si WHERE si.parcel_id = d.id)
          OR EXISTS (SELECT 1 FROM public.panelist_incident pi WHERE pi.allocation_plan_detail_id = d.id)
          OR EXISTS (SELECT 1 FROM public.one_db o WHERE o.allocation_detail_id = d.id);
      IF v_def_bad IS NOT NULL THEN
        RAISE EXCEPTION 'Balanceo abortado: muestras a apartar con incidencias, material o lecturas asociadas: %', v_def_bad;
      END IF;
      INSERT INTO public.deferred_samples
        (account_id, plan_id, origin_city_id, dest_city_id, origin_node_id, destination_node_id, fecha_programada,
         reason, row_snapshot, created_by)
      SELECT a.account_id, a.plan_id, p_city_id, dn.city_id, a.origin_node_id, a.destination_node_id,
             a.fecha_programada, d.reason, to_jsonb(a.*), auth.uid()
        FROM pg_temp.lb2_defer d
        JOIN public.allocation_plan_details a ON a.id = d.id
        JOIN public.nodes dn ON dn.id = a.destination_node_id
       WHERE a.account_id = v_account_id AND a.status = 'pending';
      GET DIAGNOSTICS v_def_ins = ROW_COUNT;
      -- OJO: el trigger AFTER DELETE recompute_incidents_on_plan_delete recalcula las bajas activas que tocan
      -- estas filas; borrar la ultima muestra afectada de una baja puede pasar su incidencia a 'auto_resolved'
      -- (los tests desactivan los triggers de incidencias y no lo cubren).
      DELETE FROM public.allocation_plan_details a
       USING pg_temp.lb2_defer d
       WHERE a.id = d.id AND a.account_id = v_account_id AND a.status = 'pending';
      GET DIAGNOSTICS v_def_del = ROW_COUNT;
      IF v_def_ins <> v_def_removed OR v_def_del <> v_def_ins THEN
        RAISE EXCEPTION 'Balanceo abortado: muestras a apartar %, anotadas %, borradas % (reintentar)',
          v_def_removed, v_def_ins, v_def_del;
      END IF;
    END IF;

    -- 7.0 bis 'pobox' canceladas por tope diario (pasada 6C). Solo si siguen pendientes.
    IF v_cap_cancelled > 0 THEN
      UPDATE public.allocation_plan_details a
         SET status = 'cancelled', cancellation_reason = 'daily_cap', cancelled_at = now(), updated_at = now()
       WHERE a.id IN (SELECT c.id FROM pg_temp.lb2_cancel c)
         AND a.account_id = v_account_id AND a.status = 'pending';
    END IF;

    -- El panelista origen solo se refresca si cambia el nodo (un cambio solo de fecha lo conserva).
    UPDATE public.allocation_plan_details a
       SET origin_node_id = c.node_id,
           origin_panelist_name = CASE WHEN a.origin_node_id <> c.node_id THEN n.panelist_name
                                       ELSE a.origin_panelist_name END,
           origin_panelist_id = CASE WHEN a.origin_node_id = c.node_id THEN a.origin_panelist_id
                                     WHEN a.origin_panelist_id IS NOT NULL THEN n.panelist_id END,
           fecha_programada = c.cell_date,
           week_number = EXTRACT(week FROM c.cell_date)::int,
           month = EXTRACT(month FROM c.cell_date)::int,
           year = EXTRACT(year FROM c.cell_date)::int,
           original_fecha_programada = COALESCE(a.original_fecha_programada, a.fecha_programada),
           original_origin_node_id = COALESCE(a.original_origin_node_id, a.origin_node_id),
           reassignment_reason = CASE WHEN s.cap_move THEN 'daily_cap' WHEN s.pobox_move THEN 'pobox_move' ELSE 'rebalancing' END,
           reassigned_at = now(),
           reassigned_by = auth.uid(),
           updated_at = now()
      FROM pg_temp.lb2_ship s
      JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell
      JOIN pg_temp.lb2_nodes n ON n.node_id = c.node_id
     WHERE a.id = s.id
       AND a.status = 'pending'
       AND (a.origin_node_id <> c.node_id OR a.fecha_programada <> c.cell_date);
    GET DIAGNOSTICS v_movements_count = ROW_COUNT;

    -- 7.1 Destinos reasignados en la fase 0 (dentro de la ciudad destino). La primera vez se guarda el original.
    IF v_def_reassigned > 0 THEN
      UPDATE public.allocation_plan_details a
         SET destination_node_id = s.dest_node,
             original_destination_node_id = COALESCE(a.original_destination_node_id, a.destination_node_id),
             destination_panelist_id = s.new_dest_pid,
             destination_panelist_name = s.new_dest_pname,
             reassignment_reason = CASE WHEN s.cap_move THEN 'daily_cap' WHEN s.pobox_move THEN 'pobox_move' ELSE 'rebalancing' END,
             reassigned_at = now(),
             reassigned_by = auth.uid(),
             updated_at = now()
        FROM pg_temp.lb2_ship s
       WHERE a.id = s.id AND s.new_dest
         AND a.status = 'pending'
         AND a.destination_node_id <> s.dest_node;
    END IF;

    -- Envios creados por POBOX: muestras normales del plan; la unica traza es generation_source = 'pobox'.
    IF v_pb_created > 0 THEN
      INSERT INTO public.allocation_plan_details
        (id, account_id, plan_id, origin_node_id, destination_node_id, fecha_programada, week_number, month, year,
         status, origin_panelist_id, origin_panelist_name, destination_panelist_id, destination_panelist_name,
         generation_source)
      SELECT w.id, v_account_id, w.plan_id, w.origin_node, w.dest_node, w.d,
             EXTRACT(week FROM w.d)::int, EXTRACT(month FROM w.d)::int, EXTRACT(year FROM w.d)::int,
             'pending', o.panelist_id, o.panelist_name, t.panelist_id, t.panelist_name, 'pobox'
        FROM pg_temp.lb2_new w
        JOIN pg_temp.lb2_nodes o ON o.node_id = w.origin_node
        JOIN pg_temp.lb2_dest t ON t.node_id = w.dest_node;
    END IF;

    -- 7.2 Reintroducidas: fila nueva 'compensation' en el plan original y la anotacion pasa a 'reintroduced'
    -- enlazada a ella, en la misma transaccion y con recuento exacto (si no cuadra, se aborta TODO el balanceo).
    -- Los nodos originales de la anotacion se guardan en original_* solo si cambian.
    IF v_reint > 0 THEN
      INSERT INTO public.allocation_plan_details
        (id, account_id, plan_id, origin_node_id, destination_node_id, fecha_programada, week_number, month, year,
         status, origin_panelist_id, origin_panelist_name, destination_panelist_id, destination_panelist_name,
         original_origin_node_id, original_destination_node_id, generation_source)
      SELECT r.id, v_account_id, r.plan_id, r.o_node, r.d_node, r.d,
             EXTRACT(week FROM r.d)::int, EXTRACT(month FROM r.d)::int, EXTRACT(year FROM r.d)::int,
             'pending', r.o_pid, r.o_pname, r.d_pid, r.d_pname,
             CASE WHEN r.o_node <> r.ds_o_node
                   AND EXISTS (SELECT 1 FROM public.nodes x WHERE x.id = r.ds_o_node) THEN r.ds_o_node END,
             CASE WHEN r.d_node <> r.ds_d_node
                   AND EXISTS (SELECT 1 FROM public.nodes x WHERE x.id = r.ds_d_node) THEN r.ds_d_node END,
             'compensation'
        FROM pg_temp.lb2_reint r
       WHERE r.pb_id IS NULL;
      GET DIAGNOSTICS v_reint_ins = ROW_COUNT;
      -- Sustituciones: la fila 'pobox' (ya en su nodo y dia tras la equidad) pasa a ser la muestra compensada.
      IF v_pb_replaced > 0 THEN
        UPDATE public.allocation_plan_details a
           SET plan_id = r.plan_id,
               destination_node_id = r.d_node,
               destination_panelist_id = r.d_pid,
               destination_panelist_name = r.d_pname,
               original_origin_node_id = CASE WHEN r.o_node <> r.ds_o_node
                     AND EXISTS (SELECT 1 FROM public.nodes x WHERE x.id = r.ds_o_node) THEN r.ds_o_node END,
               original_destination_node_id = CASE WHEN r.d_node <> r.ds_d_node
                     AND EXISTS (SELECT 1 FROM public.nodes x WHERE x.id = r.ds_d_node) THEN r.ds_d_node END,
               generation_source = 'compensation',
               updated_at = now()
          FROM pg_temp.lb2_reint r
         WHERE a.id = r.pb_id AND a.account_id = v_account_id AND a.status = 'pending'
           AND a.generation_source = 'pobox' AND a.origin_node_id = r.o_node AND a.fecha_programada = r.d;
        GET DIAGNOSTICS v_pb_conv = ROW_COUNT;
        IF v_pb_conv <> v_pb_replaced THEN
          RAISE EXCEPTION 'Balanceo abortado: muestras POBOX a sustituir %, convertidas % (reintentar)',
            v_pb_replaced, v_pb_conv;
        END IF;
        v_reint_ins := v_reint_ins + v_pb_conv;
      END IF;
      UPDATE public.deferred_samples d
         SET status = 'reintroduced', reintroduced_at = now(), reintroduced_detail_id = r.id, waiting_reason = NULL
        FROM pg_temp.lb2_reint r
       WHERE d.id = r.ds_id AND d.account_id = v_account_id AND d.status = 'pending';
      GET DIAGNOSTICS v_reint_upd = ROW_COUNT;
      IF v_reint_ins <> v_reint OR v_reint_upd <> v_reint THEN
        RAISE EXCEPTION 'Balanceo abortado: muestras a reintroducir %, insertadas %, anotaciones actualizadas % (reintentar)',
          v_reint, v_reint_ins, v_reint_upd;
      END IF;
    END IF;
    -- Motivo de espera de las anotaciones que no se reintroducen (solo al aplicar).
    IF v_rc_any THEN
      UPDATE public.deferred_samples d
         SET waiting_reason = c.waiting
        FROM pg_temp.lb2_rcand c
       WHERE d.id = c.ds_id AND NOT c.placed AND d.account_id = v_account_id AND d.status = 'pending'
         AND d.waiting_reason IS DISTINCT FROM c.waiting;
    END IF;

    -- Solo si hubo sobrante Y se movio algo: re-aplicar sobre una ciudad ya equilibrada no rota.
    IF v_had_remainder AND v_movements_count > 0 THEN
      UPDATE public.cities SET balance_rotation_offset = balance_rotation_offset + 1 WHERE id = p_city_id;
    END IF;
  ELSE
    SELECT count(*) INTO v_movements_count
      FROM pg_temp.lb2_ship s JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell
     WHERE s.cur_node <> c.node_id OR s.fecha <> c.cell_date;
  END IF;

  -- ===== 8. Resultado.
  SELECT COALESCE(stddev(current_load), 0), COALESCE(stddev(new_load), 0)
    INTO v_stddev_before, v_stddev_after FROM pg_temp.lb2_cells;
  v_improvement := CASE WHEN v_stddev_before > 0
                        THEN (v_stddev_before - v_stddev_after) / v_stddev_before * 100 ELSE 0 END;

  IF v_date_policy = 'weekly' THEN
    SELECT jsonb_agg(jsonb_build_object('node_code', node_code, 'week_num', EXTRACT(week FROM week_start)::int,
                                        'week_start', week_start, 'day', NULL, 'load_count', lb)
                     ORDER BY node_code, week_start),
           jsonb_agg(jsonb_build_object('node_code', node_code, 'week_num', EXTRACT(week FROM week_start)::int,
                                        'week_start', week_start, 'day', NULL, 'load_count', la)
                     ORDER BY node_code, week_start)
      INTO v_matrix_before, v_matrix_after
      FROM (SELECT node_code, week_start, sum(current_load)::int AS lb, sum(new_load)::int AS la
              FROM pg_temp.lb2_cells GROUP BY node_code, week_start) x;
  ELSE
    SELECT jsonb_agg(jsonb_build_object('node_code', node_code, 'week_num', EXTRACT(week FROM week_start)::int,
                                        'week_start', week_start, 'day', cell_date, 'load_count', current_load)
                     ORDER BY node_code, cell_date),
           jsonb_agg(jsonb_build_object('node_code', node_code, 'week_num', EXTRACT(week FROM week_start)::int,
                                        'week_start', week_start, 'day', cell_date, 'load_count', new_load)
                     ORDER BY node_code, cell_date)
      INTO v_matrix_before, v_matrix_after
      FROM pg_temp.lb2_cells;
  END IF;

  SELECT jsonb_agg(m ORDER BY m->>'from_date', m->>'to_date', m->>'from_node_code', m->>'to_node_code')
    INTO v_movements
    FROM (SELECT jsonb_build_object('from_node_code', s.cur_code, 'from_date', s.fecha,
                                    'to_node_code', c.node_code, 'to_date', c.cell_date, 'count', count(*)) AS m
            FROM pg_temp.lb2_ship s JOIN pg_temp.lb2_cells c ON c.cell_id = s.new_cell
           WHERE s.cur_node <> c.node_id OR s.fecha <> c.cell_date
           GROUP BY s.cur_code, s.fecha, c.node_code, c.cell_date
           ORDER BY s.fecha, c.cell_date, s.cur_code, c.node_code
           LIMIT 100) sub;

  SELECT jsonb_agg(w) INTO v_warnings
    FROM (SELECT jsonb_build_object('code', 'no_valid_cell', 'count', count(*),
                                    'detail', string_agg(DISTINCT cur_code, ', ' ORDER BY cur_code)) AS w
            FROM pg_temp.lb2_ship WHERE new_cell IS NULL AND NOT od_conflict AND NOT comp_frozen HAVING count(*) > 0
          UNION ALL
          SELECT jsonb_build_object('code', 'origin_equals_destination', 'count', count(*),
                                    'detail', string_agg(DISTINCT cur_code, ', ' ORDER BY cur_code))
            FROM pg_temp.lb2_ship WHERE od_conflict HAVING count(*) > 0
          UNION ALL
          SELECT jsonb_build_object('code', 'pobox_uncovered', 'count', v_pb_uncovered,
                                    'detail', array_to_string(v_pb_unc_dates, ', '))
           WHERE v_pb_uncovered > 0
          UNION ALL
          SELECT jsonb_build_object('code', 'deferred_removed', 'count', v_def_removed,
                                    'detail', concat_ws(', ',
                                      CASE WHEN v_def_origin > 0 THEN 'origin_no_panelist=' || v_def_origin END,
                                      CASE WHEN v_def_dest > 0 THEN 'dest_no_panelist=' || v_def_dest END,
                                      CASE WHEN v_def_day > 0 THEN 'no_valid_day=' || v_def_day END,
                                      CASE WHEN v_cap_deferred > 0 THEN 'daily_cap=' || v_cap_deferred END))
           WHERE v_def_removed > 0
          UNION ALL
          SELECT jsonb_build_object('code', 'deferred_blocked', 'count', count(*),
                                    'detail', string_agg(DISTINCT cur_code, ', ' ORDER BY cur_code))
            FROM pg_temp.lb2_ship WHERE def_blocked HAVING count(*) > 0
          UNION ALL
          -- topes: (nodo, dia) que siguen por encima tras la pasada 6C; detail = "NODO dd/mm"
          SELECT jsonb_build_object('code', CASE w.kind WHEN 'unfix' THEN 'over_cap_unfixable'
                                                        WHEN 'weekly' THEN 'over_cap_weekly_policy'
                                                        ELSE 'over_cap_outside_filter' END,
                                    'count', count(DISTINCT (w.node_id, w.d)),
                                    'detail', string_agg(DISTINCT n.node_code || ' ' || to_char(w.d, 'DD/MM'), ', '
                                                         ORDER BY n.node_code || ' ' || to_char(w.d, 'DD/MM')))
            FROM pg_temp.lb2_capwarn w JOIN pg_temp.lb2_nodes n ON n.node_id = w.node_id
           GROUP BY w.kind) x;

  IF v_rc_any THEN
    SELECT jsonb_build_object('no_origin_panelist', count(*) FILTER (WHERE waiting = 'no_origin_panelist'),
                              'no_dest_panelist', count(*) FILTER (WHERE waiting = 'no_dest_panelist'),
                              'no_capacity', count(*) FILTER (WHERE waiting = 'no_capacity'),
                              'plan_inactive', count(*) FILTER (WHERE waiting = 'plan_inactive'),
                              'outside_period', count(*) FILTER (WHERE waiting = 'outside_period'))
      INTO v_wait_by
      FROM pg_temp.lb2_rcand WHERE NOT placed;
  ELSE
    v_wait_by := jsonb_build_object('no_origin_panelist', 0, 'no_dest_panelist', 0, 'no_capacity', 0,
                                    'plan_inactive', 0, 'outside_period', 0);
  END IF;

  DROP TABLE IF EXISTS pg_temp.lb2_nodes, pg_temp.lb2_days, pg_temp.lb2_absent, pg_temp.lb2_cells, pg_temp.lb2_segs, pg_temp.lb2_ship,
                       pg_temp.lb2_new, pg_temp.lb2_pb, pg_temp.lb2_plans, pg_temp.lb2_routes, pg_temp.lb2_dest,
                       pg_temp.lb2_dabsent, pg_temp.lb2_dload, pg_temp.lb2_sdabs,
                       pg_temp.lb2_alt, pg_temp.lb2_altload, pg_temp.lb2_altabs, pg_temp.lb2_defer, pg_temp.lb2_hz,
                       pg_temp.lb2_reint, pg_temp.lb2_rcand, pg_temp.lb2_rload, pg_temp.lb2_rday,
                       pg_temp.lb2_rdest, pg_temp.lb2_rdslot, pg_temp.lb2_rpb, pg_temp.lb2_pshare,
                       pg_temp.lb2_rules, pg_temp.lb2_capbase, pg_temp.lb2_capn, pg_temp.lb2_cancel, pg_temp.lb2_capwarn;

  RETURN jsonb_build_object('success', true,
    'movements_count', v_movements_count,
    'stddev_before', v_stddev_before, 'stddev_after', v_stddev_after,
    'improvement_percentage', v_improvement,
    'movements', COALESCE(v_movements, '[]'::jsonb),
    'matrix_before', COALESCE(v_matrix_before, '[]'::jsonb),
    'matrix_after', COALESCE(v_matrix_after, '[]'::jsonb),
    'warnings', COALESCE(v_warnings, '[]'::jsonb),
    'policy', jsonb_build_object('date_policy', v_date_policy, 'pobox_enabled', v_pobox),
    'fence_until', v_fence,
    -- days_missing = dias sin envios tras la equidad; se cubren moviendo (days_moved), reintroduciendo anotadas
    -- (days_reintroduced: cubiertos por la fase R), creando (days_created) o quedan sin cubrir.
    'pobox', jsonb_build_object('days_missing', v_pb_missing, 'days_moved', v_pb_moved,
                                'days_created', v_pb_created, 'days_uncovered', v_pb_uncovered,
                                'days_reintroduced', v_pb_reint),
    -- reintroduced = anotaciones reintroducidas en esta ejecucion (fase R); waiting = anotaciones pendientes
    -- de la ciudad origen tras esta ejecucion (en la vista previa, incluidas las que se apartarian);
    -- waiting_by_reason = motivo de las anotaciones previas que siguen esperando.
    'deferred', jsonb_build_object('removed', v_def_removed, 'reassigned_dest', v_def_reassigned,
                                   'reintroduced', v_reint, 'replaced_pobox', v_pb_replaced,
                                   'waiting', v_def_waiting - v_reint, 'blocked', v_def_blocked,
                                   'by_reason', jsonb_build_object('origin_no_panelist', v_def_origin,
                                                                   'dest_no_panelist', v_def_dest,
                                                                   'no_valid_day', v_def_day,
                                                                   'daily_cap', v_cap_deferred),
                                   'waiting_by_reason', v_wait_by),
    -- topes diarios por nodo: reglas vigentes y pasada 6C (solo con p_enforce_caps)
    'caps', jsonb_build_object('rules', v_cap_rules, 'pobox_cancelled', v_cap_cancelled, 'plan_moved', v_cap_moved,
                               'plan_deferred', v_cap_deferred, 'over_cap_unfixable', v_cap_unfix,
                               'over_cap_outside_filter', v_cap_outside, 'over_cap_weekly_policy', v_cap_weekly),
    'message', CASE WHEN v_total = 0 AND v_pb_created = 0 AND v_reint = 0 THEN 'No shipments found in the specified period'
                    ELSE format('Balanced %s shipments across nodes', v_movements_count) END,
    'error', NULL);
END;
$function$;

REVOKE ALL ON FUNCTION public.rpc_balance_city_v2(uuid, date, date, boolean, date, uuid[], text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_balance_city_v2(uuid, date, date, boolean, date, uuid[], text, uuid, boolean) TO authenticated, service_role;
