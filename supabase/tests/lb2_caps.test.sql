-- Balanceo: topes diarios por nodo (balance_cap_rules) y filtros de ciudades/producto en rpc_balance_city_v2.
-- Fixture: C1 = N1..N3, C2 = N4 (+ C3 = N5 con panelista P5, producto 2 con plan Mar27b y plan MarApr27 del
-- producto 1, creados aqui). Semana del lunes 8/3/2027. Periodo por defecto 8..9/3 (lunes y martes).
-- POBOX desactivado salvo en K6. Llamadas con p_apply_changes => true, p_enforce_caps => true salvo que se diga.
-- Para que la equidad no mueva nada, cada celda (nodo, dia) del periodo tiene la misma carga; las filas que no
-- cuentan para la regla {C1} except_between van dentro de C1.
\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.fail_if(p_cond boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_cond THEN RAISE EXCEPTION 'FAIL %', p_msg; END IF; END $$;
CREATE FUNCTION pg_temp.extra() RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.cities (id, account_id, region_id, name, code) VALUES
    ('c3000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','City3','C3');
  INSERT INTO public.nodes (id, account_id, city_id, auto_id) VALUES
    ('b5000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','c3000000-0000-0000-0000-000000000003','N5');
  INSERT INTO public.panelists (id, account_id, panelist_code, name, email, mobile, node_id, status, language, address_country) VALUES
    ('e5000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','P5','Pan5','p5@t.l','5','b5000000-0000-0000-0000-000000000005','active','en',NULL);
  INSERT INTO public.products (id, account_id, carrier_id, code, description, standard_delivery_hours) VALUES
    ('cb000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','ca000000-0000-0000-0000-000000000001','PR2','Prod2',48);
  INSERT INTO public.allocation_plans (id, account_id, plan_name, carrier_id, product_id, total_samples, start_date, end_date) VALUES
    ('cc000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','Mar27b','ca000000-0000-0000-0000-000000000001','cb000000-0000-0000-0000-000000000002',10,'2027-03-01','2027-03-31'),
    ('cc000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','MarApr27','ca000000-0000-0000-0000-000000000001','cb000000-0000-0000-0000-000000000001',10,'2027-03-01','2027-04-30');
$$;
-- p_n filas de p_o a p_d el dia p_date.
CREATE FUNCTION pg_temp.mk(p_o text, p_d text, p_date date, p_n int DEFAULT 1, p_src text DEFAULT 'plan',
                           p_status text DEFAULT 'pending', p_plan text DEFAULT 'cc000000-0000-0000-0000-000000000001')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.allocation_plan_details
    (id, account_id, plan_id, origin_node_id, destination_node_id, fecha_programada, status, generation_source)
  SELECT gen_random_uuid(), 'a0000000-0000-0000-0000-000000000001', p_plan::uuid, o.id, d.id, p_date, p_status, p_src
    FROM public.nodes o, public.nodes d, generate_series(1, p_n)
   WHERE o.auto_id = p_o AND d.auto_id = p_d;
$$;
CREATE FUNCTION pg_temp.rules(p jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.account_config (account_id, balance_cap_rules)
  VALUES ('a0000000-0000-0000-0000-000000000001', p)
  ON CONFLICT (account_id) DO UPDATE SET balance_cap_rules = EXCLUDED.balance_cap_rules;
$$;
-- Regla {C1} except_between max 1: cuenta toda ruta que sale de C1 hacia otra ciudad.
CREATE FUNCTION pg_temp.rule_c1() RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.rules('[{"id":"11111111-1111-1111-1111-111111111111","city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":1}]');
$$;
-- Filas no canceladas de p_o el dia p_date con destino fuera de C1.
CREATE FUNCTION pg_temp.n_out(p_o text, p_date date) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.allocation_plan_details a
    JOIN public.nodes o ON o.id = a.origin_node_id JOIN public.nodes d ON d.id = a.destination_node_id
   WHERE o.auto_id = p_o AND a.fecha_programada = p_date AND a.status <> 'cancelled'
     AND d.city_id <> 'c1000000-0000-0000-0000-000000000001';
$$;
CREATE FUNCTION pg_temp.bal(p_apply boolean DEFAULT true, p_from date DEFAULT '2027-03-08', p_to date DEFAULT '2027-03-09',
                            p_fence date DEFAULT NULL, p_product uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.rpc_balance_city_v2('c1000000-0000-0000-0000-000000000001', p_from, p_to, p_apply, p_fence,
                                    p_product_id => p_product, p_enforce_caps => true);
$$;

-- ===== K1: dos reglas (Kenya). N1 el 8/3 con 1 fila ->C2 (only_between) y 1 ->C3 (except_between): cada regla
-- esta en 1 => no se mueve nada.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rules('[{"id":"11111111-1111-1111-1111-111111111111","city_ids":["c1000000-0000-0000-0000-000000000001","c2000000-0000-0000-0000-000000000002"],"mode":"only_between","max_per_node_day":1},
                       {"id":"22222222-2222-2222-2222-222222222222","city_ids":["c1000000-0000-0000-0000-000000000001","c2000000-0000-0000-0000-000000000002"],"mode":"except_between","max_per_node_day":1}]');
SELECT pg_temp.mk(n, 'N4', d), pg_temp.mk(n, 'N5', d)
  FROM unnest(ARRAY['N1','N2','N3']) n, unnest(ARRAY['2027-03-08','2027-03-09']::date[]) d;
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal();
  PERFORM pg_temp.fail_if((r->>'success')::boolean IS DISTINCT FROM true, 'K1 success: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'rules')::int IS DISTINCT FROM 2, 'K1 caps.rules = 2: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 0, 'K1 plan_moved = 0: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'over_cap_unfixable')::int IS DISTINCT FROM 0, 'K1 unfixable = 0: ' || r::text);
END $$;
SELECT pg_temp.fail_if(pg_temp.n_out('N1', '2027-03-08') <> 2, 'K1 N1 sigue con 2 filas el 8/3');
SELECT pg_temp.fail_if(count(*) > 0, 'K1 nada reasignado') FROM public.allocation_plan_details WHERE reassigned_at IS NOT NULL;
ROLLBACK;

-- ===== K2: {C1} except_between 1. N1 el 8/3 con 2 filas ->C2; el 9/3 sin filas que cuenten => una pasa al 9/3.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 2);
SELECT pg_temp.mk('N1', 'N2', '2027-03-09', 2);
SELECT pg_temp.mk('N2', 'N3', d, 2), pg_temp.mk('N3', 'N1', d, 2) FROM unnest(ARRAY['2027-03-08','2027-03-09']::date[]) d;
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal(false);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 1, 'K2 preview plan_moved = 1: ' || r::text);
  PERFORM pg_temp.fail_if((SELECT count(*) FROM public.allocation_plan_details WHERE reassigned_at IS NOT NULL) <> 0,
                          'K2 la vista previa escribio');
  r := pg_temp.bal();
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 1, 'K2 plan_moved = 1: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'pobox_cancelled')::int IS DISTINCT FROM 0
                          OR (r->'caps'->>'plan_deferred')::int IS DISTINCT FROM 0, 'K2 sin cancelar ni apartar: ' || r::text);
  PERFORM pg_temp.fail_if((r->'deferred'->'by_reason'->>'daily_cap')::int IS DISTINCT FROM 0, 'K2 by_reason.daily_cap: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 1, 'K2 una fila con daily_cap: ' || count(*))
  FROM public.allocation_plan_details WHERE reassignment_reason = 'daily_cap';
SELECT pg_temp.fail_if(count(*) <> 1, 'K2 la fila movida va de N1 8/3 a N1 9/3 con destino N4')
  FROM public.allocation_plan_details
 WHERE reassignment_reason = 'daily_cap' AND fecha_programada = '2027-03-09'
   AND origin_node_id = 'b1000000-0000-0000-0000-000000000001'
   AND destination_node_id = 'b4000000-0000-0000-0000-000000000004'
   AND original_fecha_programada = '2027-03-08';
SELECT pg_temp.fail_if(pg_temp.n_out('N1', '2027-03-08') <> 1 OR pg_temp.n_out('N1', '2027-03-09') <> 1, 'K2 N1 queda en 1/1');
ROLLBACK;

-- ===== K3: como K2, pero N1 el 8/3 tiene 2 'pobox' + 1 'plan' (todas ->C2): se cancelan las 2 pobox antes de
-- mover nada.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 2, 'pobox');
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 1);
SELECT pg_temp.mk('N1', 'N2', '2027-03-09', 3);
SELECT pg_temp.mk('N2', 'N3', d, 3), pg_temp.mk('N3', 'N1', d, 3) FROM unnest(ARRAY['2027-03-08','2027-03-09']::date[]) d;
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal();
  PERFORM pg_temp.fail_if((r->'caps'->>'pobox_cancelled')::int IS DISTINCT FROM 2, 'K3 pobox_cancelled = 2: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 0, 'K3 plan_moved = 0: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_deferred')::int IS DISTINCT FROM 0, 'K3 plan_deferred = 0: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 2, 'K3 dos pobox canceladas por daily_cap: ' || count(*))
  FROM public.allocation_plan_details
 WHERE generation_source = 'pobox' AND status = 'cancelled' AND cancellation_reason = 'daily_cap' AND cancelled_at IS NOT NULL;
SELECT pg_temp.fail_if(count(*) <> 1, 'K3 la fila plan sigue en N1 8/3')
  FROM public.allocation_plan_details
 WHERE generation_source = 'plan' AND status = 'pending' AND fecha_programada = '2027-03-08'
   AND origin_node_id = 'b1000000-0000-0000-0000-000000000001' AND reassigned_at IS NULL;
ROLLBACK;

-- ===== K4: N1 el 8/3 con 2 filas 'sent' ->C2: nada se mueve, over_cap_unfixable = 1. Igual con 2 pendientes en
-- el fence.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 2, 'plan', 'sent');
DO $$
DECLARE r jsonb; w jsonb;
BEGIN
  r := pg_temp.bal();
  PERFORM pg_temp.fail_if((r->'caps'->>'over_cap_unfixable')::int IS DISTINCT FROM 1, 'K4 unfixable = 1: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'over_cap_outside_filter')::int IS DISTINCT FROM 0, 'K4 outside = 0: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 0, 'K4 plan_moved = 0: ' || r::text);
  SELECT x INTO w FROM jsonb_array_elements(r->'warnings') x WHERE x->>'code' = 'over_cap_unfixable';
  PERFORM pg_temp.fail_if(w IS NULL OR w->>'detail' NOT LIKE '%N1 08/03%', 'K4 aviso over_cap_unfixable: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 2, 'K4 las enviadas no cambian')
  FROM public.allocation_plan_details WHERE status = 'sent' AND fecha_programada = '2027-03-08' AND reassigned_at IS NULL;
ROLLBACK;
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 2);
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal(true, '2027-03-08', '2027-03-09', '2027-03-08');
  PERFORM pg_temp.fail_if((r->'caps'->>'over_cap_unfixable')::int IS DISTINCT FROM 1, 'K4 fence unfixable = 1: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 0, 'K4 fence plan_moved = 0: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 2, 'K4 las del fence no cambian')
  FROM public.allocation_plan_details WHERE status = 'pending' AND fecha_programada = '2027-03-08' AND reassigned_at IS NULL;
ROLLBACK;

-- ===== K5: filtro de producto A. N1 el 8/3: 1 fila A + 1 fila B (->C2): la A se mueve al 9/3, la B no cambia.
-- N2 el 8/3: 2 filas B ->C2 y su fila A no cuenta => solo B en exceso => over_cap_outside_filter = 1.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.mk('N1', 'N4', '2027-03-08');
SELECT pg_temp.mk('N1', 'N2', '2027-03-09');
SELECT pg_temp.mk('N2', 'N3', d), pg_temp.mk('N3', 'N1', d) FROM unnest(ARRAY['2027-03-08','2027-03-09']::date[]) d;
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 1, 'plan', 'pending', 'cc000000-0000-0000-0000-000000000003');
SELECT pg_temp.mk('N2', 'N4', '2027-03-08', 2, 'plan', 'pending', 'cc000000-0000-0000-0000-000000000003');
DO $$
DECLARE r jsonb; w jsonb;
BEGIN
  r := pg_temp.bal(true, '2027-03-08', '2027-03-09', NULL, 'cb000000-0000-0000-0000-000000000001');
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 1, 'K5 plan_moved = 1: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'over_cap_outside_filter')::int IS DISTINCT FROM 1, 'K5 outside = 1: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'over_cap_unfixable')::int IS DISTINCT FROM 0, 'K5 unfixable = 0: ' || r::text);
  SELECT x INTO w FROM jsonb_array_elements(r->'warnings') x WHERE x->>'code' = 'over_cap_outside_filter';
  PERFORM pg_temp.fail_if(w IS NULL OR w->>'detail' NOT LIKE '%N2 08/03%', 'K5 aviso outside_filter: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 0, 'K5 las filas B no cambian')
  FROM public.allocation_plan_details
 WHERE plan_id = 'cc000000-0000-0000-0000-000000000003' AND (reassigned_at IS NOT NULL OR fecha_programada <> '2027-03-08');
SELECT pg_temp.fail_if(count(*) <> 1, 'K5 la fila A de N1 ->C2 pasa al 9/3 con daily_cap')
  FROM public.allocation_plan_details
 WHERE plan_id = 'cc000000-0000-0000-0000-000000000001' AND reassignment_reason = 'daily_cap'
   AND origin_node_id = 'b1000000-0000-0000-0000-000000000001' AND fecha_programada = '2027-03-09'
   AND destination_node_id = 'b4000000-0000-0000-0000-000000000004';
ROLLBACK;

-- ===== K6: POBOX on y {C1} except_between 1. El 8/3 N1..N3 tienen 1 fila 'notified' cada uno hacia N5, que se
-- queda sin panelista activo: cuentan para el tope pero no cubren el dia. El 9/3 esta vacio. POBOX no crea el
-- 8/3 (todos los nodos a tope hacia la unica ciudad destino, C2) y si el 9/3.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
UPDATE public.account_config SET pobox_enabled = true WHERE account_id = 'a0000000-0000-0000-0000-000000000001';
SELECT pg_temp.mk(n, 'N5', '2027-03-08', 1, 'plan', 'notified') FROM unnest(ARRAY['N1','N2','N3']) n;
UPDATE public.panelists SET status = 'inactive' WHERE id = 'e5000000-0000-0000-0000-000000000005';
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal();
  PERFORM pg_temp.fail_if((r->'pobox'->>'days_created')::int IS DISTINCT FROM 1
                          OR (r->'pobox'->>'days_uncovered')::int IS DISTINCT FROM 1, 'K6 pobox: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 0, 'K6 POBOX creo en un nodo a tope el 8/3')
  FROM public.allocation_plan_details WHERE generation_source = 'pobox' AND fecha_programada = '2027-03-08';
SELECT pg_temp.fail_if(count(*) <> 1, 'K6 POBOX crea el 9/3')
  FROM public.allocation_plan_details WHERE generation_source = 'pobox' AND fecha_programada = '2027-03-09';
ROLLBACK;
-- K6 bis: llamada posicional (agente de operaciones, p_enforce_caps por defecto false) con un nodo a 2: termina
-- sin error y no mueve ni aparta nada por tope.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
UPDATE public.account_config SET pobox_enabled = true WHERE account_id = 'a0000000-0000-0000-0000-000000000001';
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 2);
SELECT pg_temp.mk('N1', 'N2', '2027-03-09', 2);
SELECT pg_temp.mk('N2', 'N3', d, 2), pg_temp.mk('N3', 'N1', d, 2) FROM unnest(ARRAY['2027-03-08','2027-03-09']::date[]) d;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.rpc_balance_city_v2('c1000000-0000-0000-0000-000000000001', '2027-03-08', '2027-03-09', true, NULL);
  PERFORM pg_temp.fail_if((r->>'success')::boolean IS DISTINCT FROM true, 'K6 bis success: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 0
                          OR (r->'caps'->>'plan_deferred')::int IS DISTINCT FROM 0, 'K6 bis sin pasada 6C: ' || r::text);
END $$;
SELECT pg_temp.fail_if(pg_temp.n_out('N1', '2027-03-08') <> 2, 'K6 bis N1 sigue con 2 el 8/3');
ROLLBACK;

-- ===== K7: regla cuyas unicas ciudades estan inactivas => se ignora (caps.rules = 0, mismo resultado).
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
INSERT INTO public.cities (id, account_id, region_id, name, code, status) VALUES
  ('c9000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','City9','C9','inactive');
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 5);
DO $$
DECLARE r0 jsonb; r jsonb;
BEGIN
  r0 := pg_temp.bal(false);
  PERFORM pg_temp.rules('[{"id":"11111111-1111-1111-1111-111111111111","city_ids":["c9000000-0000-0000-0000-000000000009"],"mode":"only_between","max_per_node_day":1}]');
  r := pg_temp.bal(false);
  PERFORM pg_temp.fail_if((r->'caps'->>'rules')::int IS DISTINCT FROM 0, 'K7 caps.rules = 0: ' || r::text);
  PERFORM pg_temp.fail_if((r0->>'movements_count')::int = 0, 'K7 el caso debe mover algo: ' || r0::text);
  PERFORM pg_temp.fail_if(r->'movements_count' IS DISTINCT FROM r0->'movements_count'
                          OR r->'matrix_after' IS DISTINCT FROM r0->'matrix_after', 'K7 mismo resultado: ' || r::text || ' / ' || r0::text);
END $$;
ROLLBACK;

-- ===== K8: el unico dia con hueco cae en el mes siguiente => la fila se aparta (daily_cap) y no cambia de mes.
-- Plan MarApr27 (1/3..30/4), periodo 31/3..1/4.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.mk('N1', 'N4', '2027-03-31', 2, 'plan', 'pending', 'cc000000-0000-0000-0000-000000000004');
SELECT pg_temp.mk('N2', 'N3', '2027-03-31', 2, 'plan', 'pending', 'cc000000-0000-0000-0000-000000000004');
SELECT pg_temp.mk('N3', 'N1', '2027-03-31', 2, 'plan', 'pending', 'cc000000-0000-0000-0000-000000000004');
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal(true, '2027-03-31', '2027-04-01');
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_deferred')::int IS DISTINCT FROM 1, 'K8 plan_deferred = 1: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 0, 'K8 plan_moved = 0: ' || r::text);
  PERFORM pg_temp.fail_if((r->'deferred'->'by_reason'->>'daily_cap')::int IS DISTINCT FROM 1, 'K8 by_reason.daily_cap: ' || r::text);
  PERFORM pg_temp.fail_if((r->'deferred'->>'removed')::int IS DISTINCT FROM 1, 'K8 deferred.removed: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 1, 'K8 una anotacion daily_cap: ' || count(*))
  FROM public.deferred_samples WHERE reason = 'daily_cap' AND status = 'pending'
   AND origin_node_id = 'b1000000-0000-0000-0000-000000000001' AND fecha_programada = '2027-03-31';
SELECT pg_temp.fail_if(count(*) <> 0, 'K8 nada pasa a abril') FROM public.allocation_plan_details WHERE fecha_programada >= '2027-04-01';
SELECT pg_temp.fail_if(pg_temp.n_out('N1', '2027-03-31') <> 1, 'K8 N1 queda con 1 el 31/3');
ROLLBACK;

-- ===== K9: politica semanal. {C1} except_between 2 y N1..N3 con 1 fila ->C2 cada dia 8..12/3: el reparto semanal
-- las junta en el primer dia del tramo => por encima del tope, pero la pasada 6C solo avisa (over_cap_weekly_policy):
-- no cancela, mueve ni aparta nada.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
UPDATE public.cities SET date_policy = 'weekly' WHERE id = 'c1000000-0000-0000-0000-000000000001';
SELECT pg_temp.rules('[{"id":"11111111-1111-1111-1111-111111111111","city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":2}]');
SELECT pg_temp.mk(n, 'N4', d::date) FROM unnest(ARRAY['N1','N2','N3']) n,
       generate_series('2027-03-08'::date, '2027-03-12'::date, interval '1 day') d;
DO $$
DECLARE r jsonb; i int;
BEGIN
  FOR i IN 1..2 LOOP   -- vista previa y aplicacion
    r := pg_temp.bal(i = 2, '2027-03-08', '2027-03-12');
    PERFORM pg_temp.fail_if(r->'policy'->>'date_policy' IS DISTINCT FROM 'weekly', 'K9 politica semanal: ' || r::text);
    PERFORM pg_temp.fail_if((r->'deferred'->>'removed')::int IS DISTINCT FROM 0
                            OR (r->'caps'->>'plan_moved')::int IS DISTINCT FROM 0
                            OR (r->'caps'->>'plan_deferred')::int IS DISTINCT FROM 0
                            OR (r->'caps'->>'pobox_cancelled')::int IS DISTINCT FROM 0, 'K9 nada por tope: ' || r::text);
    PERFORM pg_temp.fail_if(COALESCE((r->'caps'->>'over_cap_weekly_policy')::int, 0) = 0, 'K9 over_cap_weekly_policy > 0: ' || r::text);
    PERFORM pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'warnings') x WHERE x->>'code' = 'over_cap_weekly_policy'),
                            'K9 aviso over_cap_weekly_policy: ' || r::text);
  END LOOP;
END $$;
SELECT pg_temp.fail_if(count(*) <> 0, 'K9 nada al registro') FROM public.deferred_samples;
SELECT pg_temp.fail_if(count(*) <> 15, 'K9 las 15 filas siguen pendientes')
  FROM public.allocation_plan_details WHERE status = 'pending' AND reassignment_reason IS DISTINCT FROM 'daily_cap';
ROLLBACK;

-- ===== K10: reglas mal formadas escritas a mano (maximo 0, modo desconocido, maximo 1.5, maximo texto) => se
-- ignoran todas (caps.rules = 0), sin excepcion y sin cambios por tope.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rules('[{"id":"1","city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":0},
                       {"id":"2","city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"x","max_per_node_day":1},
                       {"id":"3","city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":1.5},
                       {"id":"4","city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":"abc"},
                       {"id":"5","city_ids":"nope","mode":"except_between","max_per_node_day":1}]');
SELECT pg_temp.mk('N1', 'N4', '2027-03-08', 2);
SELECT pg_temp.mk('N1', 'N2', '2027-03-09', 2);
SELECT pg_temp.mk('N2', 'N3', d, 2), pg_temp.mk('N3', 'N1', d, 2) FROM unnest(ARRAY['2027-03-08','2027-03-09']::date[]) d;
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal();
  PERFORM pg_temp.fail_if((r->>'success')::boolean IS DISTINCT FROM true, 'K10 success: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'rules')::int IS DISTINCT FROM 0, 'K10 caps.rules = 0: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int <> 0 OR (r->'caps'->>'plan_deferred')::int <> 0
                          OR (r->'deferred'->>'removed')::int <> 0, 'K10 sin cambios por tope: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 0, 'K10 nada reasignado') FROM public.allocation_plan_details WHERE reassigned_at IS NOT NULL;
SELECT pg_temp.fail_if(pg_temp.n_out('N1', '2027-03-08') <> 2, 'K10 N1 sigue con 2 el 8/3');
ROLLBACK;

-- ===== K11: filtro de ciudades {C1,C3} only_between (C1->C1 y C1->C3 dentro, C1->C2 fuera) y {C1} except_between 1.
-- N1 el 8/3: 1 ->N5 (dentro) + 1 ->N4 (fuera): se mueve la de dentro. N2 el 8/3: 2 'pobox' ->N4 (fuera) + 1 ->N3:
-- por encima solo por filas fuera del filtro => no se cancelan ni mueven, aviso over_cap_outside_filter.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.mk('N1', 'N5', '2027-03-08');
SELECT pg_temp.mk('N1', 'N2', '2027-03-09');
SELECT pg_temp.mk('N2', 'N3', d), pg_temp.mk('N3', 'N1', d) FROM unnest(ARRAY['2027-03-08','2027-03-09']::date[]) d;
SELECT pg_temp.mk('N1', 'N4', '2027-03-08');
SELECT pg_temp.mk('N2', 'N4', '2027-03-08', 2, 'pobox');
DO $$
DECLARE r jsonb;
BEGIN
  r := public.rpc_balance_city_v2('c1000000-0000-0000-0000-000000000001', '2027-03-08', '2027-03-09', true, NULL,
         ARRAY['c1000000-0000-0000-0000-000000000001', 'c3000000-0000-0000-0000-000000000003']::uuid[], 'only_between',
         NULL, true);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 1, 'K11 plan_moved = 1: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'pobox_cancelled')::int IS DISTINCT FROM 0, 'K11 pobox fuera del filtro no se cancelan: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'over_cap_outside_filter')::int IS DISTINCT FROM 1, 'K11 outside = 1: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 0, 'K11 las filas ->C2 (fuera del filtro) no cambian')
  FROM public.allocation_plan_details
 WHERE destination_node_id = 'b4000000-0000-0000-0000-000000000004'
   AND (status <> 'pending' OR reassigned_at IS NOT NULL OR fecha_programada <> '2027-03-08');
SELECT pg_temp.fail_if(count(*) <> 1, 'K11 la fila ->N5 de N1 pasa al 9/3 con daily_cap')
  FROM public.allocation_plan_details
 WHERE destination_node_id = 'b5000000-0000-0000-0000-000000000005' AND reassignment_reason = 'daily_cap'
   AND fecha_programada = '2027-03-09' AND origin_node_id = 'b1000000-0000-0000-0000-000000000001';
ROLLBACK;

-- p_n filas con id fijo (p_id) de p_o a p_d el dia p_date (para fijar que fila sale de una celda: 6a ordena por id).
CREATE FUNCTION pg_temp.mkid(p_id text, p_o text, p_d text, p_date date, p_status text DEFAULT 'pending',
                             p_plan text DEFAULT 'cc000000-0000-0000-0000-000000000001')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.allocation_plan_details
    (id, account_id, plan_id, origin_node_id, destination_node_id, fecha_programada, status, generation_source)
  SELECT p_id::uuid, 'a0000000-0000-0000-0000-000000000001', p_plan::uuid, o.id, d.id, p_date, p_status, 'plan'
    FROM public.nodes o, public.nodes d WHERE o.auto_id = p_o AND d.auto_id = p_d;
$$;
-- (nodo, dia) con mas filas que cuentan para {C1} except_between que p_max.
CREATE FUNCTION pg_temp.over(p_max int) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM (SELECT a.origin_node_id, a.fecha_programada FROM public.allocation_plan_details a
                          JOIN public.nodes d ON d.id = a.destination_node_id
                         WHERE a.status <> 'cancelled' AND d.city_id <> 'c1000000-0000-0000-0000-000000000001'
                         GROUP BY 1, 2 HAVING count(*) > p_max) x;
$$;
-- Fixture K12/K13: 12 filas en 6 celdas (objetivo 2 por celda). N1 8/3 tiene 3 (2 ->N2 dentro de C1 y la de id
-- mayor ->N4, que cuenta); N2 8/3 tiene 1 ->N4 (en el tope 1). La equidad mueve la ->N4 de N1 8/3 a N2 8/3.
CREATE FUNCTION pg_temp.k12() RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.mkid('d0000000-0000-0000-0000-000000000001', 'N1', 'N2', '2027-03-08');
  SELECT pg_temp.mkid('d0000000-0000-0000-0000-000000000002', 'N1', 'N2', '2027-03-08');
  SELECT pg_temp.mkid('dfffffff-0000-0000-0000-000000000003', 'N1', 'N4', '2027-03-08');
  SELECT pg_temp.mkid('d0000000-0000-0000-0000-000000000004', 'N2', 'N4', '2027-03-08');
  SELECT pg_temp.mk('N3', 'N1', '2027-03-08', 2);
  SELECT pg_temp.mk('N1', 'N2', '2027-03-09', 2);
  SELECT pg_temp.mk('N2', 'N3', '2027-03-09', 2);
  SELECT pg_temp.mk('N3', 'N1', '2027-03-09', 2);
$$;

-- ===== K12 (R10): ciudad que cumple + regla {C1} except_between 1; llamada posicional de 5 argumentos (agente de
-- operaciones, sin pasada 6C) aplicando: la equidad no lleva la fila ->N4 a N2 8/3 (ya en el tope); se queda en
-- su celda original y ningun (nodo, dia) supera el tope.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.k12();
SELECT pg_temp.fail_if(pg_temp.over(1) <> 0, 'K12 la ciudad cumple antes');
DO $$
DECLARE r jsonb;
BEGIN
  r := public.rpc_balance_city_v2('c1000000-0000-0000-0000-000000000001', '2027-03-08', '2027-03-09', true, NULL);
  PERFORM pg_temp.fail_if((r->>'success')::boolean IS DISTINCT FROM true, 'K12 success: ' || r::text);
  PERFORM pg_temp.fail_if((r->>'movements_count')::int IS DISTINCT FROM 0, 'K12 nada se mueve: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'plan_moved')::int IS DISTINCT FROM 0
                          OR (r->'caps'->>'plan_deferred')::int IS DISTINCT FROM 0, 'K12 sin pasada 6C: ' || r::text);
END $$;
SELECT pg_temp.fail_if(pg_temp.over(1) <> 0, 'K12 ningun (nodo, dia) por encima del tope tras aplicar');
SELECT pg_temp.fail_if(count(*) <> 1, 'K12 la fila ->N4 sigue en N1 8/3 sin reasignar')
  FROM public.allocation_plan_details
 WHERE id = 'dfffffff-0000-0000-0000-000000000003' AND origin_node_id = 'b1000000-0000-0000-0000-000000000001'
   AND fecha_programada = '2027-03-08' AND reassigned_at IS NULL;
ROLLBACK;

-- ===== K13: el mismo caso sin reglas => la equidad la mueve exactamente como antes (N1 8/3 -> N2 8/3).
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.k12();
DO $$
DECLARE r jsonb;
BEGIN
  r := public.rpc_balance_city_v2('c1000000-0000-0000-0000-000000000001', '2027-03-08', '2027-03-09', true, NULL);
  PERFORM pg_temp.fail_if((r->>'movements_count')::int IS DISTINCT FROM 1, 'K13 una fila movida: ' || r::text);
  PERFORM pg_temp.fail_if((r->'caps'->>'rules')::int IS DISTINCT FROM 0, 'K13 sin reglas: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 1, 'K13 la fila ->N4 pasa a N2 8/3 (rebalancing)')
  FROM public.allocation_plan_details
 WHERE id = 'dfffffff-0000-0000-0000-000000000003' AND origin_node_id = 'b2000000-0000-0000-0000-000000000002'
   AND fecha_programada = '2027-03-08' AND reassignment_reason = 'rebalancing';
SELECT pg_temp.fail_if(pg_temp.over(1) <> 1, 'K13 sin reglas N2 8/3 queda con 2 ->C2');
ROLLBACK;

-- ===== K14: 6P mover respeta el tope. POBOX on, {C1} except_between 1, plan MarApr27, periodo 31/3..1/4. El 31/3
-- N1 ->N4 (id menor: la primera candidata a mover), N2 ->N3 y N3 ->N1; el 1/4 queda sin cubrir (la equidad es por
-- mes) y N1 ya tiene ese dia una 'notified' ->N5 (sin panelista activo: cuenta para el tope, no cubre el dia).
-- POBOX no mueve la de N1 (N1 1/4 en el tope para C1->C2) y mueve la de N2 (ruta dentro de C1, no cuenta).
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
UPDATE public.account_config SET pobox_enabled = true WHERE account_id = 'a0000000-0000-0000-0000-000000000001';
SELECT pg_temp.mkid('d0000000-0000-0000-0000-000000000001', 'N1', 'N4', '2027-03-31', 'pending', 'cc000000-0000-0000-0000-000000000004');
SELECT pg_temp.mkid('d0000000-0000-0000-0000-000000000002', 'N2', 'N3', '2027-03-31', 'pending', 'cc000000-0000-0000-0000-000000000004');
SELECT pg_temp.mkid('d0000000-0000-0000-0000-000000000003', 'N3', 'N1', '2027-03-31', 'pending', 'cc000000-0000-0000-0000-000000000004');
SELECT pg_temp.mkid('d0000000-0000-0000-0000-000000000009', 'N1', 'N5', '2027-04-01', 'notified', 'cc000000-0000-0000-0000-000000000004');
UPDATE public.panelists SET status = 'inactive' WHERE id = 'e5000000-0000-0000-0000-000000000005';
DO $$
DECLARE r jsonb;
BEGIN
  r := public.rpc_balance_city_v2('c1000000-0000-0000-0000-000000000001', '2027-03-31', '2027-04-01', true, NULL);
  PERFORM pg_temp.fail_if((r->'pobox'->>'days_moved')::int IS DISTINCT FROM 1, 'K14 pobox days_moved = 1: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 1, 'K14 la de N1 ->N4 sigue el 31/3')
  FROM public.allocation_plan_details
 WHERE id = 'd0000000-0000-0000-0000-000000000001' AND fecha_programada = '2027-03-31' AND reassigned_at IS NULL;
SELECT pg_temp.fail_if(count(*) <> 1, 'K14 la de N2 ->N3 pasa al 1/4 (pobox_move)')
  FROM public.allocation_plan_details
 WHERE id = 'd0000000-0000-0000-0000-000000000002' AND fecha_programada = '2027-04-01' AND reassignment_reason = 'pobox_move';
SELECT pg_temp.fail_if(pg_temp.over(1) <> 0, 'K14 ningun (nodo, dia) por encima del tope');
ROLLBACK;

-- ===== K15: 6R (reintroduccion) respeta el tope. {C1} except_between 1; N1 tiene 1 fila ->N4 el 8/3 y el 9/3 (en el
-- tope los dos dias). Anotacion pendiente N1 ->N4: su origen N1 es valido ambos dias (solo puede ir a N1) => no
-- se coloca y espera con no_capacity. Control: con N1 9/3 ->N2 (no cuenta) se coloca el 9/3.
CREATE FUNCTION pg_temp.k15(p_n1_9_dest text) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.mk('N1', 'N4', '2027-03-08');
  SELECT pg_temp.mk('N1', p_n1_9_dest, '2027-03-09');
  SELECT pg_temp.mk('N2', 'N3', d), pg_temp.mk('N3', 'N1', d) FROM unnest(ARRAY['2027-03-08','2027-03-09']::date[]) d;
  INSERT INTO public.deferred_samples (account_id, plan_id, origin_city_id, dest_city_id, origin_node_id, destination_node_id,
                                       fecha_programada, reason, row_snapshot)
  VALUES ('a0000000-0000-0000-0000-000000000001', 'cc000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001',
          'c2000000-0000-0000-0000-000000000002', 'b1000000-0000-0000-0000-000000000001', 'b4000000-0000-0000-0000-000000000004',
          '2027-03-05', 'origin_no_panelist', '{}');
$$;
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.k15('N4');
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal();
  PERFORM pg_temp.fail_if((r->'deferred'->>'reintroduced')::int IS DISTINCT FROM 0, 'K15 no se reintroduce: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 1, 'K15 la anotacion sigue pendiente con no_capacity')
  FROM public.deferred_samples WHERE status = 'pending' AND waiting_reason = 'no_capacity';
SELECT pg_temp.fail_if(count(*) <> 0, 'K15 ninguna compensation creada')
  FROM public.allocation_plan_details WHERE generation_source = 'compensation';
SELECT pg_temp.fail_if(pg_temp.over(1) <> 0, 'K15 ningun (nodo, dia) por encima del tope');
ROLLBACK;
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.extra();
SELECT pg_temp.rule_c1();
SELECT pg_temp.k15('N2');
DO $$
DECLARE r jsonb;
BEGIN
  r := pg_temp.bal();
  PERFORM pg_temp.fail_if((r->'deferred'->>'reintroduced')::int IS DISTINCT FROM 1, 'K15 control: se reintroduce: ' || r::text);
END $$;
SELECT pg_temp.fail_if(count(*) <> 1, 'K15 control: compensation en N1 9/3')
  FROM public.allocation_plan_details
 WHERE generation_source = 'compensation' AND origin_node_id = 'b1000000-0000-0000-0000-000000000001'
   AND fecha_programada = '2027-03-09';
SELECT pg_temp.fail_if(pg_temp.over(1) <> 0, 'K15 control: ningun (nodo, dia) por encima del tope');
ROLLBACK;
