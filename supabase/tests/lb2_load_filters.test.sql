-- Balanceo: RPCs de lectura con filtros de ciudades/producto y marca over_cap.
-- Fixture: C1 = N1..N3, C2 = N4 (+ C3 = N5 y producto 2 con su plan, creados aqui). Actor 99 (cuenta 1, Edit).
\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.fail_if(p_cond boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_cond THEN RAISE EXCEPTION 'FAIL %', p_msg; END IF; END $$;

BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);

INSERT INTO public.cities (id, account_id, region_id, name, code) VALUES
  ('c3000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','City3','C3');
INSERT INTO public.nodes (id, account_id, city_id, auto_id) VALUES
  ('b5000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','c3000000-0000-0000-0000-000000000003','N5');
INSERT INTO public.products (id, account_id, carrier_id, code, description, standard_delivery_hours) VALUES
  ('cb000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','ca000000-0000-0000-0000-000000000001','PR2','Prod2',48);
INSERT INTO public.allocation_plans (id, account_id, plan_name, carrier_id, product_id, total_samples, start_date, end_date) VALUES
  ('cc000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','Mar27b','ca000000-0000-0000-0000-000000000001','cb000000-0000-0000-0000-000000000002',10,'2027-03-01','2027-03-31');

CREATE FUNCTION pg_temp.mk(p_o text, p_d text, p_date date, p_plan text DEFAULT 'cc000000-0000-0000-0000-000000000001', p_status text DEFAULT 'pending')
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.allocation_plan_details
    (id, account_id, plan_id, origin_node_id, destination_node_id, fecha_programada, status)
  SELECT gen_random_uuid(), 'a0000000-0000-0000-0000-000000000001', p_plan::uuid, o.id, d.id, p_date, p_status
    FROM public.nodes o, public.nodes d WHERE o.auto_id = p_o AND d.auto_id = p_d
  RETURNING id;
$$;
SELECT pg_temp.mk('N1', 'N4', '2027-03-04') FROM generate_series(1, 2);   -- C1->C2, producto 1
SELECT pg_temp.mk('N1', 'N2', '2027-03-04');                              -- C1->C1, producto 1
SELECT pg_temp.mk('N1', 'N4', '2027-03-05', 'cc000000-0000-0000-0000-000000000003');  -- producto 2
SELECT pg_temp.mk('N3', 'N4', '2027-03-04', 'cc000000-0000-0000-0000-000000000003') FROM generate_series(1, 2);
SELECT pg_temp.mk('N1', 'N5', '2027-03-10') FROM generate_series(1, 2);   -- C1->C3 (tope)
SELECT pg_temp.mk('N1', 'N5', '2027-03-10', 'cc000000-0000-0000-0000-000000000001', 'cancelled'); -- no cuenta
SELECT pg_temp.mk('N3', 'N5', '2027-03-10');                              -- solo 1 fila

-- ===== Sin filtros: conteos y over_cap false (sin reglas).
CREATE TEMP TABLE r0 AS
  SELECT * FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31');
SELECT pg_temp.fail_if((SELECT count(*) FROM r0) <> 5 * 31, 'sin filtros filas: ' || (SELECT count(*) FROM r0));
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM r0 WHERE node_code = 'N1' AND day = '2027-03-04' AND shipment_count = 3 AND pending_count = 3), 'sin filtros N1 04/03');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM r0 WHERE node_code = 'N1' AND day = '2027-03-05' AND shipment_count = 1), 'sin filtros N1 05/03');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM r0 WHERE node_code = 'N3' AND day = '2027-03-04' AND shipment_count = 2), 'sin filtros N3 04/03');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM r0 WHERE node_code = 'N1' AND day = '2027-03-10' AND shipment_count = 2), 'sin filtros N1 10/03 (cancelado no cuenta)');
SELECT pg_temp.fail_if(EXISTS (SELECT 1 FROM r0 WHERE over_cap), 'sin reglas no hay over_cap');

-- ===== Filtro de producto 2.
CREATE TEMP TABLE rp AS
  SELECT * FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31',
    p_product_id => 'cb000000-0000-0000-0000-000000000002');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM rp WHERE node_code = 'N1' AND day = '2027-03-04' AND shipment_count = 0), 'prod2 N1 04/03 = 0');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM rp WHERE node_code = 'N1' AND day = '2027-03-05' AND shipment_count = 1), 'prod2 N1 05/03 = 1');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM rp WHERE node_code = 'N3' AND day = '2027-03-04' AND shipment_count = 2), 'prod2 N3 04/03 = 2');
SELECT pg_temp.fail_if((SELECT sum(shipment_count) FROM rp) <> 3, 'prod2 total 3');

-- ===== Filtro {C1} only_between: C1->C2 y C1->C3 no cuentan; C2 y C3 no tienen ruta permitida.
CREATE TEMP TABLE rc AS
  SELECT * FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31',
    ARRAY['c1000000-0000-0000-0000-000000000001'::uuid], 'only_between');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM rc WHERE node_code = 'N1' AND day = '2027-03-04' AND shipment_count = 1), 'only_between N1 04/03 = 1');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM rc WHERE node_code = 'N3' AND day = '2027-03-04' AND shipment_count = 0), 'only_between N3 04/03 = 0');
SELECT pg_temp.fail_if(EXISTS (SELECT 1 FROM rc WHERE city_name <> 'City1'), 'solo ciudades con ruta permitida');
SELECT pg_temp.fail_if((SELECT count(*) FROM rc) <> 3 * 31, 'only_between filas: ' || (SELECT count(*) FROM rc));

-- ===== over_cap: regla {C1,C2} except_between max 1.
SELECT pg_temp.fail_if((public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001',
  '[{"city_ids":["c1000000-0000-0000-0000-000000000001","c2000000-0000-0000-0000-000000000002"],"mode":"except_between","max_per_node_day":1}]')->>'success')::boolean
  IS DISTINCT FROM true, 'guardar regla');
CREATE TEMP TABLE ro AS
  SELECT * FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31');
SELECT pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM ro WHERE node_code = 'N1' AND day = '2027-03-10' AND over_cap), 'N1 10/03 2 filas > 1 => over_cap');
SELECT pg_temp.fail_if(EXISTS (SELECT 1 FROM ro WHERE node_code = 'N3' AND day = '2027-03-10' AND over_cap), 'N3 10/03 1 fila => no over_cap');
-- C1->C2 es "entre" las ciudades de la regla: no cuenta aunque haya 3 filas.
SELECT pg_temp.fail_if(EXISTS (SELECT 1 FROM ro WHERE node_code = 'N1' AND day = '2027-03-04' AND over_cap), 'N1 04/03 C1->C2 no cuenta');
SELECT pg_temp.fail_if((SELECT count(*) FROM ro WHERE over_cap) <> 1, 'un unico over_cap');
-- over_cap no depende de los filtros (otro producto, y shipment_count a 0).
SELECT pg_temp.fail_if(NOT EXISTS (
  SELECT 1 FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31',
    p_product_id => 'cb000000-0000-0000-0000-000000000002')
  WHERE node_code = 'N1' AND day = '2027-03-10' AND over_cap AND shipment_count = 0), 'over_cap con filtro de producto');
-- Plan no activo: sus filas no cuentan para el tope.
UPDATE public.allocation_plans SET status = 'archived' WHERE id = 'cc000000-0000-0000-0000-000000000001';
SELECT pg_temp.fail_if(EXISTS (SELECT 1 FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31') WHERE over_cap),
  'plan archivado no cuenta para el tope');
UPDATE public.allocation_plans SET status = 'active' WHERE id = 'cc000000-0000-0000-0000-000000000001';
-- Regla con una sola ciudad inexistente (ids vacios tras limpiar): se ignora, no significa "todas las rutas".
UPDATE public.account_config SET balance_cap_rules =
  '[{"id":"11111111-1111-1111-1111-111111111111","city_ids":["deadbeef-0000-0000-0000-000000000000"],"mode":"except_between","max_per_node_day":1}]'::jsonb
 WHERE account_id = 'a0000000-0000-0000-0000-000000000001';
SELECT pg_temp.fail_if(EXISTS (SELECT 1 FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31') WHERE over_cap),
  'regla con ciudad inexistente se ignora');
-- Ciudad inactiva: se ignora igualmente.
UPDATE public.cities SET status = 'inactive' WHERE id = 'c1000000-0000-0000-0000-000000000001';
UPDATE public.account_config SET balance_cap_rules =
  '[{"id":"11111111-1111-1111-1111-111111111111","city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"exclude","max_per_node_day":1}]'::jsonb
 WHERE account_id = 'a0000000-0000-0000-0000-000000000001';
SELECT pg_temp.fail_if(EXISTS (SELECT 1 FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31') WHERE over_cap),
  'regla con ciudad inactiva se ignora');
UPDATE public.cities SET status = 'active' WHERE id = 'c1000000-0000-0000-0000-000000000001';

-- ===== Reglas mal formadas escritas a mano (misma lectura defensiva que el motor, balance_cap_rules_clean): sin
-- excepcion y sin over_cap. Cada una por separado; bien formada, {C1} except_between max 1 marcaria N1 10/03
-- (2 filas C1->C3).
DO $$
DECLARE v_rules text; v_n int;
BEGIN
  FOREACH v_rules IN ARRAY ARRAY[
    '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":0}]',
    '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":-1}]',
    '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"x","max_per_node_day":1}]',
    '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":1.5}]',
    '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":"abc"}]',
    '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":"1.5"}]',
    '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":99999999999}]',
    '[{"city_ids":"c1000000-0000-0000-0000-000000000001","mode":"except_between","max_per_node_day":1}]',
    '[{"city_ids":{"a":1},"mode":"except_between","max_per_node_day":1}]',
    '[{"city_ids":["no-es-uuid"],"mode":"except_between","max_per_node_day":1}]',
    '[1, "x", null, []]',
    '{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":1}',
    '"nope"',
    'null'
  ] LOOP
    UPDATE public.account_config SET balance_cap_rules = v_rules::jsonb
     WHERE account_id = 'a0000000-0000-0000-0000-000000000001';
    SELECT count(*) INTO v_n
      FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31') WHERE over_cap;
    PERFORM pg_temp.fail_if(v_n <> 0, 'regla mal formada marca over_cap: ' || v_rules);
  END LOOP;
  -- Control: la misma regla bien formada si marca N1 10/03; y mezclada con basura, la valida sigue contando.
  UPDATE public.account_config SET balance_cap_rules =
    '[{"mode":"x"}, 7, {"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"except_between","max_per_node_day":"1"}]'::jsonb
   WHERE account_id = 'a0000000-0000-0000-0000-000000000001';
  PERFORM pg_temp.fail_if(NOT EXISTS (SELECT 1 FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31')
                                       WHERE node_code = 'N1' AND day = '2027-03-10' AND over_cap), 'regla valida entre basura marca N1 10/03');
  PERFORM pg_temp.fail_if((SELECT count(*) FROM public.balance_cap_rules_clean('a0000000-0000-0000-0000-000000000001')) <> 1
                          OR (SELECT rule_no FROM public.balance_cap_rules_clean('a0000000-0000-0000-0000-000000000001')) <> 3,
                          'balance_cap_rules_clean: una regla, rule_no = posicion 3');
END $$;
-- balance_cap_rules_clean no es invocable por clientes (expondria reglas de otra cuenta).
SELECT pg_temp.fail_if(has_function_privilege('anon', 'public.balance_cap_rules_clean(uuid)', 'EXECUTE')
                       OR has_function_privilege('authenticated', 'public.balance_cap_rules_clean(uuid)', 'EXECUTE'),
                       'balance_cap_rules_clean sin EXECUTE para anon/authenticated');
UPDATE public.account_config SET balance_cap_rules = '[]'::jsonb WHERE account_id = 'a0000000-0000-0000-0000-000000000001';

-- ===== rpc_get_node_load_by_period con filtros (suma de semanas del nodo N1).
SELECT pg_temp.fail_if((SELECT sum(shipment_count) FROM public.rpc_get_node_load_by_period('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31') WHERE node_code = 'N1') <> 7,
  'period sin filtros N1 = 7 (cuenta el cancelado: comportamiento previo conservado)');
SELECT pg_temp.fail_if((SELECT sum(shipment_count) FROM public.rpc_get_node_load_by_period('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31',
  p_product_id => 'cb000000-0000-0000-0000-000000000002') WHERE node_code = 'N1') <> 1, 'period prod2 N1 = 1');
SELECT pg_temp.fail_if((SELECT sum(shipment_count) FROM public.rpc_get_node_load_by_period('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31',
  p_city_filter_ids => ARRAY['c1000000-0000-0000-0000-000000000001'::uuid], p_city_filter_mode => 'only_between') WHERE node_code = 'N1') <> 1, 'period only_between N1 = 1');
-- Compatibilidad posicional (useCityNodeLoad): 5 argumentos.
SELECT pg_temp.fail_if((SELECT count(*) FROM public.rpc_get_node_load_by_period('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31', 6, 20)) = 0, 'period compat 5 args');

-- ===== rpc_balance_cities_pending con filtros.
SELECT pg_temp.fail_if((SELECT array_agg(city_name ORDER BY city_name) FROM public.rpc_balance_cities_pending('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31'))
  IS DISTINCT FROM ARRAY['City1'], 'pending sin filtros');
SELECT pg_temp.fail_if((SELECT pending_count FROM public.rpc_balance_cities_pending('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31')) <> 9, 'pending sin filtros cuenta 9');
SELECT pg_temp.fail_if((SELECT pending_count FROM public.rpc_balance_cities_pending('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31',
  p_product_id => 'cb000000-0000-0000-0000-000000000002')) <> 3, 'pending prod2 = 3');
SELECT pg_temp.fail_if((SELECT pending_count FROM public.rpc_balance_cities_pending('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31',
  ARRAY['c1000000-0000-0000-0000-000000000001'::uuid], 'only_between')) <> 1, 'pending only_between = 1');
SELECT pg_temp.fail_if(EXISTS (SELECT 1 FROM public.rpc_balance_cities_pending('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31',
  ARRAY['c1000000-0000-0000-0000-000000000001'::uuid], 'exclude')), 'pending exclude C1: ninguna ciudad con ruta permitida y pendientes');

-- ===== Grants: anon sin EXECUTE; authenticated con EXECUTE; firmas viejas ya no existen.
SELECT pg_temp.fail_if(has_function_privilege('anon', p.oid, 'EXECUTE') OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
  OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE'), 'grants ' || p.proname)
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
   AND p.proname IN ('rpc_get_node_load_by_day', 'rpc_get_node_load_by_period', 'rpc_balance_cities_pending');
SELECT pg_temp.fail_if((SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
  AND proname IN ('rpc_get_node_load_by_day', 'rpc_get_node_load_by_period', 'rpc_balance_cities_pending')) <> 3, 'una sola firma por funcion');

-- ===== Guarda de cuenta se mantiene.
SELECT set_config('request.jwt.claim.sub','98000000-0000-0000-0000-000000000098', true);
DO $$
BEGIN
  PERFORM * FROM public.rpc_get_node_load_by_day('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31');
  RAISE EXCEPTION 'FAIL by_day otra cuenta';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
DO $$
BEGIN
  PERFORM * FROM public.rpc_balance_cities_pending('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31');
  RAISE EXCEPTION 'FAIL pending otra cuenta';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
DO $$
BEGIN
  PERFORM * FROM public.rpc_get_node_load_by_period('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31');
  RAISE EXCEPTION 'FAIL period otra cuenta';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
-- Superadmin y usuario de la propia cuenta si leen.
INSERT INTO auth.users (id, email) VALUES ('97000000-0000-0000-0000-000000000097', 'sa@t.l');
INSERT INTO public.profiles (id, email, full_name, role, account_id)
  VALUES ('97000000-0000-0000-0000-000000000097', 'sa@t.l', 'SA', 'superadmin', NULL);
SELECT set_config('request.jwt.claim.sub','97000000-0000-0000-0000-000000000097', true);
SELECT pg_temp.fail_if((SELECT count(*) FROM public.rpc_get_node_load_by_period('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31')) = 0, 'period superadmin lee');
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.fail_if((SELECT count(*) FROM public.rpc_get_node_load_by_period('a0000000-0000-0000-0000-000000000001', '2027-03-01', '2027-03-31')) = 0, 'period propia cuenta lee');
ROLLBACK;
