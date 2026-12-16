-- ============================================================
-- Estudio del allocation plan en PDF — 2026-12-15, Task 1
-- ============================================================
-- La pantalla Allocation Plans encola una peticion con los ids de los envios filtrados; el agente (servidor, clave
-- anon + token de ops_test) la reclama, lee los datos agregados (ops_study_data), genera el PDF y lo devuelve
-- (ops_study_finish). La web consulta el estado, descarga el PDF y lista los estudios de la cuenta.
-- Mismo patron que case_analysis_request (20261110121000_ops_case_analysis.sql): cola con caducidad de 10 min,
-- limpieza dentro del claim, cierre unico. Acceso de la web: misma cuenta + derecho View en allocation_plans.
-- Errores de negocio con prefijo "plan_study:". Forward-only. NO toca el baseline.
-- ============================================================

CREATE TABLE public.plan_study_request (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  requested_by  uuid,
  lang          text NOT NULL CHECK (lang IN ('en','es','fr','pt','ar')),
  filters       jsonb NOT NULL DEFAULT '[]'::jsonb,
  detail_ids    uuid[] NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  error         text,
  pdf           bytea,
  cost_usd      numeric,
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz
);
CREATE INDEX plan_study_request_queue_idx ON public.plan_study_request (created_at) WHERE status = 'queued';
CREATE INDEX plan_study_request_account_idx ON public.plan_study_request (account_id, created_at DESC);
-- Sin politicas ni grants: solo se accede por las funciones SECURITY DEFINER de abajo.
ALTER TABLE public.plan_study_request ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.plan_study_request FROM PUBLIC, anon, authenticated;

-- ===== Web (authenticated) =====

-- Encola un estudio. Una sola peticion viva por usuario y cuenta: doble clic o reintento devuelve la misma.
CREATE OR REPLACE FUNCTION public.request_plan_study(p_account uuid, p_detail_ids uuid[], p_filters jsonb, p_lang text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ids uuid[]; v_n int; v_ok int; v_id uuid; v_uid uuid := auth.uid(); v_filters jsonb;
BEGIN
  PERFORM public.assert_same_account(p_account);
  PERFORM public.require_access(p_account, 'view', 'allocation_plans');
  IF p_lang IS NULL OR p_lang NOT IN ('en','es','fr','pt','ar') THEN RAISE EXCEPTION 'plan_study: bad_lang'; END IF;
  v_ids := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(p_detail_ids, '{}'::uuid[])) x WHERE x IS NOT NULL);
  v_n := cardinality(v_ids);
  IF v_n = 0 THEN RAISE EXCEPTION 'plan_study: no_details'; END IF;
  IF v_n > 20000 THEN RAISE EXCEPTION 'plan_study: too_many'; END IF;
  -- todos los ids deben ser envios de esta cuenta (nunca se mezclan cuentas)
  SELECT count(*) INTO v_ok FROM public.allocation_plan_details d WHERE d.id = ANY (v_ids) AND d.account_id = p_account;
  IF v_ok <> v_n THEN RAISE EXCEPTION 'plan_study: other_account'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('plan_study:' || p_account::text || ':' || COALESCE(v_uid::text, ''), 0));
  SELECT r.id INTO v_id FROM public.plan_study_request r
   WHERE r.account_id = p_account AND r.requested_by IS NOT DISTINCT FROM v_uid
     AND r.status IN ('queued','running') AND r.created_at > now() - interval '10 minutes'
   ORDER BY r.created_at DESC LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  -- filtros (solo para la portada): como mucho 30 pares {name, value} de texto, recortados; lo demas se descarta
  SELECT COALESCE(jsonb_agg(jsonb_build_object('name', left(e.f->>'name', 100), 'value', left(e.f->>'value', 300))
                            ORDER BY e.o), '[]'::jsonb)
    INTO v_filters
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_filters) = 'array' THEN p_filters ELSE '[]'::jsonb END)
         WITH ORDINALITY AS e(f, o)
   WHERE e.o <= 30 AND jsonb_typeof(e.f) = 'object'
     AND jsonb_typeof(e.f->'name') = 'string' AND jsonb_typeof(e.f->'value') = 'string';
  INSERT INTO public.plan_study_request (account_id, requested_by, lang, filters, detail_ids)
  VALUES (p_account, v_uid, p_lang, v_filters, v_ids)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Estado de una peticion: {status, error}. Caduca aqui la peticion sin atender (agente caido).
CREATE OR REPLACE FUNCTION public.plan_study_status(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.plan_study_request;
BEGIN
  SELECT * INTO r FROM public.plan_study_request WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_study: not_found'; END IF;
  PERFORM public.assert_same_account(r.account_id);
  PERFORM public.require_access(r.account_id, 'view', 'allocation_plans');
  -- UPDATE condicionado: nunca pisa una peticion que acaba de terminar
  UPDATE public.plan_study_request SET status = 'failed', error = 'agent_timeout', finished_at = now()
   WHERE id = r.id AND status IN ('queued','running') AND created_at < now() - interval '10 minutes';
  SELECT * INTO r FROM public.plan_study_request WHERE id = p_request_id;
  RETURN jsonb_build_object('status', r.status, 'error', r.error);
END $$;

-- PDF en base64 (null si la peticion no esta terminada con exito).
CREATE OR REPLACE FUNCTION public.plan_study_pdf(p_request_id uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_acc uuid; v_status text; v_pdf bytea;
BEGIN
  SELECT r.account_id, r.status, r.pdf INTO v_acc, v_status, v_pdf FROM public.plan_study_request r WHERE r.id = p_request_id;
  IF v_acc IS NULL THEN RAISE EXCEPTION 'plan_study: not_found'; END IF;
  PERFORM public.assert_same_account(v_acc);
  PERFORM public.require_access(v_acc, 'view', 'allocation_plans');
  IF v_status <> 'done' OR v_pdf IS NULL THEN RETURN NULL; END IF;
  RETURN translate(encode(v_pdf, 'base64'), E'\n', '');
END $$;

-- Estudios de la cuenta (sin pdf ni detail_ids), mas recientes primero.
CREATE OR REPLACE FUNCTION public.list_plan_studies(p_account uuid)
RETURNS TABLE(id uuid, created_at timestamptz, requested_by_email text, lang text, filters jsonb, n_details int,
              status text, error text, finished_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.assert_same_account(p_account);
  PERFORM public.require_access(p_account, 'view', 'allocation_plans');
  UPDATE public.plan_study_request q SET status = 'failed', error = 'agent_timeout', finished_at = now()
   WHERE q.account_id = p_account AND q.status IN ('queued','running') AND q.created_at < now() - interval '10 minutes';
  RETURN QUERY
    SELECT q.id, q.created_at, COALESCE(u.email::text, pr.email), q.lang, q.filters, cardinality(q.detail_ids),
           q.status, q.error, q.finished_at
      FROM public.plan_study_request q
      LEFT JOIN auth.users u ON u.id = q.requested_by
      LEFT JOIN public.profiles pr ON pr.id = q.requested_by
     WHERE q.account_id = p_account
     ORDER BY q.created_at DESC;
END $$;

-- ===== Agente (anon + token) =====

-- Reclama la peticion mas antigua: {request_id, account, lang, expires_in_s} o {}. Antes caduca y limpia.
-- expires_in_s = segundos que le quedan antes de caducar (a los 10 min de crearse): el agente ajusta a eso su
-- tiempo de IA, porque un cierre tras la caducidad se ignora.
CREATE OR REPLACE FUNCTION public.ops_study_claim(p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.plan_study_request;
BEGIN
  PERFORM ops_test._check(p_token);
  -- caducan las peticiones sin atender (agente caido) y las abandonadas en running
  UPDATE public.plan_study_request SET status = 'failed', error = 'agent_timeout', finished_at = now()
   WHERE status IN ('queued','running') AND created_at < now() - interval '10 minutes';
  -- retencion: terminadas 90 dias, fallidas 30
  DELETE FROM public.plan_study_request
   WHERE (status = 'done' AND created_at < now() - interval '90 days')
      OR (status = 'failed' AND created_at < now() - interval '30 days');
  -- solo se reclama lo que tiene al menos 2 minutos antes de caducar (a los 10)
  SELECT * INTO r FROM public.plan_study_request
   WHERE status = 'queued' AND created_at > now() - interval '8 minutes'
   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
  UPDATE public.plan_study_request SET status = 'running', started_at = now() WHERE id = r.id;
  RETURN jsonb_build_object('request_id', r.id,
    'account', (SELECT a.name FROM public.accounts a WHERE a.id = r.account_id),
    'lang', r.lang,
    'expires_in_s', greatest(0, floor(extract(epoch FROM (r.created_at + interval '10 minutes' - now()))))::int);
END $$;

-- Datos agregados del estudio (contrato de shared-context.md). Todo sale de los envios de la peticion y de SU cuenta;
-- empty_active_plans, holidays.configured y masters son de toda la cuenta.
CREATE OR REPLACE FUNCTION public.ops_study_data(p_token text, p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.plan_study_request; v_tz text; v_name text; v_today date; v_out jsonb;
BEGIN
  PERFORM ops_test._check(p_token);
  SELECT * INTO r FROM public.plan_study_request WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_study: not_found'; END IF;
  SELECT a.name, a.timezone INTO v_name, v_tz FROM public.accounts a WHERE a.id = r.account_id;
  v_today := (now() AT TIME ZONE COALESCE(v_tz, 'UTC'))::date;

  -- Una sola pasada (rendimiento: corre como anon, con statement_timeout de 3 s): los envios de la peticion se
  -- leen una vez (rid -> dd), los nodos con su ciudad y region una vez (ngeo) y el panelista de reserva de cada
  -- nodo una vez (node_pan), sin subconsultas por fila.
  WITH rid AS MATERIALIZED (SELECT DISTINCT u.id FROM unnest(r.detail_ids) AS u(id)),
  dd AS MATERIALIZED (
    SELECT d.id, d.plan_id, d.status, d.generation_source AS gs, d.fecha_programada AS f, d.sent_at, d.received_at,
           d.cancellation_reason, d.reassignment_reason, d.origin_node_id, d.destination_node_id,
           d.origin_panelist_id, d.destination_panelist_id
      FROM rid JOIN public.allocation_plan_details d ON d.id = rid.id
     WHERE d.account_id = r.account_id),
  act AS MATERIALIZED (SELECT * FROM dd WHERE dd.status <> 'cancelled'),
  pl AS MATERIALIZED (
    SELECT ap.id, ap.plan_name, ap.status, ap.total_samples, pr.description AS product, pr.status AS product_status,
           pr.standard_delivery_hours AS std_hours
      FROM public.allocation_plans ap
      LEFT JOIN public.products pr ON pr.id = ap.product_id AND pr.account_id = r.account_id
     WHERE ap.account_id = r.account_id AND ap.id IN (SELECT DISTINCT dd.plan_id FROM dd)),
  -- nodos de la cuenta con su ciudad (nombre, clase) y region
  ngeo AS MATERIALIZED (
    SELECT n.id, n.city_id, btrim(c.name) AS city, btrim(rg.name) AS region, c.classification AS class
      FROM public.nodes n
      LEFT JOIN public.cities c ON c.id = n.city_id AND c.account_id = r.account_id
      LEFT JOIN public.regions rg ON rg.id = c.region_id AND rg.account_id = r.account_id
     WHERE n.account_id = r.account_id),
  -- primer panelista activo de cada nodo (por codigo): el de reserva cuando el envio no trae panelista
  node_pan AS MATERIALIZED (
    SELECT DISTINCT ON (p.node_id) p.node_id, p.id
      FROM public.panelists p
     WHERE p.account_id = r.account_id AND p.status = 'active' AND p.node_id IS NOT NULL
     ORDER BY p.node_id, p.panelist_code, p.id),
  -- un lado (origen / destino) de cada envio activo, con su ciudad y su panelista (el del envio o el activo del nodo)
  sides AS (
    SELECT s.side, s.gs, g.city_id, g.city, g.region, g.class, COALESCE(po.id, np.id) AS pan
      FROM (SELECT 'o' AS side, act.gs, act.origin_node_id AS node, act.origin_panelist_id AS pid FROM act
            UNION ALL
            SELECT 'd', act.gs, act.destination_node_id, act.destination_panelist_id FROM act) s
      LEFT JOIN ngeo g ON g.id = s.node
      LEFT JOIN public.panelists po ON po.id = s.pid AND po.account_id = r.account_id
      LEFT JOIN node_pan np ON np.node_id = s.node),
  city_load AS (
    SELECT s.city, s.region, s.class, p.panelist_code, p.name AS panelist_name,
           count(*) FILTER (WHERE s.side = 'o' AND s.gs <> 'pobox') AS orig_plan,
           count(*) FILTER (WHERE s.side = 'o' AND s.gs = 'pobox') AS orig_pobox,
           count(*) FILTER (WHERE s.side = 'd') AS dest,
           count(*) AS load
      FROM sides s
      LEFT JOIN public.panelists p ON p.id = s.pan
     GROUP BY s.city_id, s.pan, s.city, s.region, s.class, p.panelist_code, p.name),
  geo AS MATERIALIZED (
    SELECT act.id, act.plan_id, og.city AS ocity, dg.city AS dcity, og.region AS oreg, dg.region AS dreg
      FROM act
      LEFT JOIN ngeo og ON og.id = act.origin_node_id
      LEFT JOIN ngeo dg ON dg.id = act.destination_node_id),
  per AS (SELECT min(act.f) AS dfrom, max(act.f) AS dto FROM act),
  -- festivos de la cuenta (no los cierres de un centro postal concreto)
  nwd AS MATERIALIZED (
    SELECT w.date, min(w.reason) AS reason
      FROM public.non_working_days w
     WHERE w.account_id = r.account_id AND w.postal_center_id IS NULL AND w.type IS DISTINCT FROM 'weekend'
     GROUP BY w.date)
  SELECT jsonb_build_object(
    'account', jsonb_build_object('name', v_name, 'timezone', v_tz),
    'lang', r.lang,
    'today', v_today,
    'filters', COALESCE(r.filters, '[]'::jsonb),
    'period', (SELECT jsonb_build_object('from', per.dfrom, 'to', per.dto) FROM per),
    'totals', (SELECT jsonb_build_object('rows', count(*), 'active', count(*) FILTER (WHERE dd.status <> 'cancelled'),
                        'cancelled', count(*) FILTER (WHERE dd.status = 'cancelled'),
                        'pobox', count(*) FILTER (WHERE dd.status <> 'cancelled' AND dd.gs = 'pobox')) FROM dd),
    'plans', (SELECT COALESCE(jsonb_agg(jsonb_build_object('plan', x.plan_name, 'status', x.status, 'product', x.product,
                        'product_status', x.product_status, 'std_hours', x.std_hours, 'target', x.total_samples,
                        'plan_rows', x.plan_rows, 'pobox_rows', x.pobox_rows, 'active', x.active, 'cancelled', x.cancelled)
                        ORDER BY x.active DESC, x.plan_name), '[]'::jsonb)
                FROM (SELECT pl.*,
                             count(*) FILTER (WHERE dd.status <> 'cancelled' AND dd.gs = 'plan') AS plan_rows,
                             count(*) FILTER (WHERE dd.status <> 'cancelled' AND dd.gs = 'pobox') AS pobox_rows,
                             count(*) FILTER (WHERE dd.status <> 'cancelled') AS active,
                             count(*) FILTER (WHERE dd.status = 'cancelled') AS cancelled
                        FROM pl JOIN dd ON dd.plan_id = pl.id
                       GROUP BY pl.id, pl.plan_name, pl.status, pl.total_samples, pl.product, pl.product_status, pl.std_hours) x),
    'empty_active_plans', (SELECT COALESCE(jsonb_agg(jsonb_build_object('plan', ap.plan_name, 'product', pr.description)
                                   ORDER BY ap.plan_name), '[]'::jsonb)
                             FROM public.allocation_plans ap
                             LEFT JOIN public.products pr ON pr.id = ap.product_id AND pr.account_id = r.account_id
                            WHERE ap.account_id = r.account_id AND ap.status = 'active'
                              AND NOT EXISTS (SELECT 1 FROM public.allocation_plan_details x
                                               WHERE x.plan_id = ap.id AND x.account_id = r.account_id AND x.status <> 'cancelled')),
    'weekday', (SELECT COALESCE(jsonb_agg(jsonb_build_object('dow', x.dow, 'shipments', x.n, 'days', x.days) ORDER BY x.dow), '[]'::jsonb)
                  FROM (SELECT extract(isodow FROM act.f)::int AS dow, count(*) AS n, count(DISTINCT act.f) AS days
                          FROM act GROUP BY 1) x),
    'weekly', (SELECT COALESCE(jsonb_agg(jsonb_build_object('week', x.wk, 'shipments', x.n) ORDER BY x.wk), '[]'::jsonb)
                 FROM (SELECT date_trunc('week', act.f)::date AS wk, count(*) AS n FROM act GROUP BY 1) x),
    'cities', (SELECT COALESCE(jsonb_agg(jsonb_build_object('city', cl.city, 'region', cl.region, 'class', cl.class,
                        'panelist_code', cl.panelist_code, 'panelist_name', cl.panelist_name, 'orig_plan', cl.orig_plan,
                        'orig_pobox', cl.orig_pobox, 'dest', cl.dest, 'load', cl.load)
                        ORDER BY cl.load DESC, cl.city, cl.panelist_code), '[]'::jsonb) FROM city_load cl),
    'regions', (SELECT COALESCE(jsonb_agg(jsonb_build_object('origin_region', x.oreg, 'dest_region', x.dreg, 'plan', x.plan_name,
                         'shipments', x.n) ORDER BY x.n DESC, x.oreg, x.dreg, x.plan_name), '[]'::jsonb)
                  FROM (SELECT g.oreg, g.dreg, pl.plan_name, count(*) AS n FROM geo g JOIN pl ON pl.id = g.plan_id
                         GROUP BY g.oreg, g.dreg, pl.plan_name) x),
    'pairs', (SELECT COALESCE(jsonb_agg(jsonb_build_object('plan', x.plan_name, 'origin', x.ocity, 'destination', x.dcity,
                       'shipments', x.n) ORDER BY x.n DESC, x.plan_name, x.ocity, x.dcity), '[]'::jsonb)
                FROM (SELECT pl.plan_name, g.ocity, g.dcity, count(*) AS n FROM geo g JOIN pl ON pl.id = g.plan_id
                       GROUP BY pl.plan_name, g.ocity, g.dcity) x),
    'execution', (SELECT COALESCE(jsonb_agg(jsonb_build_object('status', x.status, 'n', x.n) ORDER BY x.n DESC, x.status), '[]'::jsonb)
                    FROM (SELECT dd.status, count(*) AS n FROM dd WHERE dd.f <= v_today GROUP BY dd.status) x),
    'transit', (SELECT COALESCE(jsonb_agg(jsonb_build_object('plan', x.plan_name, 'std_hours', x.std_hours, 'received', x.received,
                         'median_business_hours', x.med, 'on_time_pct', x.pct) ORDER BY x.plan_name), '[]'::jsonb)
                  FROM (SELECT pl.plan_name, pl.std_hours, count(o.id) AS received,
                               round((percentile_cont(0.5) WITHIN GROUP (ORDER BY o.measured_business_hours))::numeric, 1) AS med,
                               round(100.0 * count(*) FILTER (WHERE o.on_time_delivery)
                                     / NULLIF(count(o.on_time_delivery), 0), 1) AS pct
                          FROM pl JOIN act ON act.plan_id = pl.id
                          LEFT JOIN public.one_db o ON o.allocation_detail_id = act.id AND o.account_id = r.account_id
                         GROUP BY pl.id, pl.plan_name, pl.std_hours) x),
    'overdue_in_transit', (SELECT COALESCE(jsonb_agg(jsonb_build_object('plan', x.plan_name, 'n', x.n) ORDER BY x.n DESC, x.plan_name), '[]'::jsonb)
                             FROM (SELECT pl.plan_name, count(*) AS n FROM act JOIN pl ON pl.id = act.plan_id
                                    WHERE act.status = 'sent' AND act.received_at IS NULL AND act.f <= v_today
                                      AND act.sent_at IS NOT NULL AND pl.std_hours IS NOT NULL
                                      AND act.sent_at + make_interval(hours => pl.std_hours) < now()
                                    GROUP BY pl.plan_name) x),
    'cancellations', (SELECT COALESCE(jsonb_agg(jsonb_build_object('reason', x.reason, 'n', x.n) ORDER BY x.n DESC, x.reason), '[]'::jsonb)
                        FROM (SELECT COALESCE(dd.cancellation_reason, 'none') AS reason, count(*) AS n
                                FROM dd WHERE dd.status = 'cancelled' GROUP BY 1) x),
    'reassignments', (SELECT COALESCE(jsonb_agg(jsonb_build_object('reason', x.reason, 'n', x.n) ORDER BY x.n DESC, x.reason), '[]'::jsonb)
                        FROM (SELECT act.reassignment_reason AS reason, count(*) AS n
                                FROM act WHERE act.reassignment_reason IS NOT NULL GROUP BY 1) x),
    -- configured = festivos de la cuenta dentro del periodo del estudio (0 = no hay festivos cargados para esas fechas)
    'holidays', jsonb_build_object(
        'configured', (SELECT count(*) FROM nwd, per WHERE nwd.date BETWEEN per.dfrom AND per.dto),
        'hits', (SELECT COALESCE(jsonb_agg(jsonb_build_object('date', x.date, 'reason', x.reason, 'n', x.n) ORDER BY x.date), '[]'::jsonb)
                   FROM (SELECT nwd.date, nwd.reason, count(*) AS n FROM act JOIN nwd ON nwd.date = act.f
                          GROUP BY nwd.date, nwd.reason) x)),
    'weekend', (SELECT COALESCE(jsonb_agg(jsonb_build_object('date', x.f, 'n', x.n) ORDER BY x.f), '[]'::jsonb)
                  FROM (SELECT act.f, count(*) AS n FROM act WHERE extract(isodow FROM act.f) IN (6, 7) GROUP BY act.f) x),
    'masters', jsonb_build_object(
        'duplicate_panelists', (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', x.k, 'codes', x.codes) ORDER BY x.k), '[]'::jsonb)
                                  FROM (SELECT lower(btrim(p.name)) AS k, array_agg(p.panelist_code::text ORDER BY p.panelist_code) AS codes
                                          FROM public.panelists p
                                         WHERE p.account_id = r.account_id AND p.status = 'active'
                                         GROUP BY 1 HAVING count(*) > 1) x),
        'trailing_spaces', (SELECT COALESCE(jsonb_agg(jsonb_build_object('entity', x.entity, 'value', x.value) ORDER BY x.entity, x.value), '[]'::jsonb)
                              FROM (SELECT 'carrier' AS entity, ca.name AS value FROM public.carriers ca WHERE ca.account_id = r.account_id
                                    UNION ALL SELECT 'product', pr.description FROM public.products pr WHERE pr.account_id = r.account_id
                                    UNION ALL SELECT 'city', c.name FROM public.cities c WHERE c.account_id = r.account_id
                                    UNION ALL SELECT 'region', rg.name FROM public.regions rg WHERE rg.account_id = r.account_id
                                    UNION ALL SELECT 'plan', ap.plan_name FROM public.allocation_plans ap WHERE ap.account_id = r.account_id) x
                             WHERE x.value <> btrim(x.value)),
        'active_cities_without_node', (SELECT COALESCE(jsonb_agg(btrim(c.name) ORDER BY btrim(c.name)), '[]'::jsonb)
                                         FROM public.cities c
                                        WHERE c.account_id = r.account_id AND COALESCE(c.status, 'active') = 'active'
                                          AND NOT EXISTS (SELECT 1 FROM public.nodes n WHERE n.city_id = c.id AND n.account_id = r.account_id
                                                            AND COALESCE(n.status, 'active') = 'active')),
        'inactive_cities_with_node', (SELECT COALESCE(jsonb_agg(btrim(c.name) ORDER BY btrim(c.name)), '[]'::jsonb)
                                        FROM public.cities c
                                       WHERE c.account_id = r.account_id AND c.status = 'inactive'
                                         AND EXISTS (SELECT 1 FROM public.nodes n WHERE n.city_id = c.id AND n.account_id = r.account_id
                                                       AND COALESCE(n.status, 'active') = 'active')),
        'nodes_without_panelist', (SELECT COALESCE(jsonb_agg(n.auto_id ORDER BY n.auto_id), '[]'::jsonb)
                                     FROM public.nodes n
                                    WHERE n.account_id = r.account_id AND COALESCE(n.status, 'active') = 'active'
                                      AND NOT EXISTS (SELECT 1 FROM public.panelists p WHERE p.node_id = n.id
                                                        AND p.account_id = r.account_id AND p.status = 'active')))
  ) INTO v_out;
  RETURN v_out;
END $$;

-- Cierra la peticion una sola vez: con error => failed; con PDF => done; sin PDF ni error => failed/no_pdf.
CREATE OR REPLACE FUNCTION public.ops_study_finish(p_token text, p_request_id uuid, p_pdf_base64 text, p_cost_usd numeric, p_error text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.plan_study_request; v_pdf bytea; v_err text;
BEGIN
  PERFORM ops_test._check(p_token);
  SELECT * INTO r FROM public.plan_study_request WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_study: not_found'; END IF;
  -- solo se cierra una peticion viva: un reintento o un cierre tardio no hace nada
  IF r.status NOT IN ('queued','running') THEN RETURN; END IF;
  v_err := NULLIF(left(btrim(COALESCE(p_error, '')), 1000), '');
  IF v_err IS NULL AND btrim(COALESCE(p_pdf_base64, '')) <> '' THEN
    BEGIN
      v_pdf := decode(p_pdf_base64, 'base64');
    EXCEPTION WHEN OTHERS THEN
      v_err := 'bad_pdf';
    END;
  END IF;
  IF v_err IS NULL AND (v_pdf IS NULL OR length(v_pdf) = 0) THEN v_err := 'no_pdf'; END IF;
  UPDATE public.plan_study_request
     SET status = CASE WHEN v_err IS NULL THEN 'done' ELSE 'failed' END,
         pdf = CASE WHEN v_err IS NULL THEN v_pdf END,
         error = v_err, cost_usd = p_cost_usd, finished_at = now()
   WHERE id = r.id;
END $$;

-- ===== Permisos =====
REVOKE ALL ON FUNCTION public.request_plan_study(uuid, uuid[], jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.plan_study_status(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.plan_study_pdf(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_plan_studies(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ops_study_claim(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ops_study_data(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ops_study_finish(text, uuid, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_plan_study(uuid, uuid[], jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.plan_study_status(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.plan_study_pdf(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_plan_studies(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ops_study_claim(text) TO anon;
GRANT EXECUTE ON FUNCTION public.ops_study_data(text, uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.ops_study_finish(text, uuid, text, numeric, text) TO anon;
