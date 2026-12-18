-- Topes diarios por nodo: balance_route_allowed, rpc_get/set_balance_cap_rules y motivo 'daily_cap' en los CHECK.
-- Fixture: C1 = N1..N3, C2 = N4 (cuenta 1); actor 99 (cuenta 1, Edit), actor 98 (cuenta 2).
\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.fail_if(p_cond boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_cond THEN RAISE EXCEPTION 'FAIL %', p_msg; END IF; END $$;

-- ===== Caso 1: helper de ruta.
DO $$
DECLARE
  c1 uuid := 'c1000000-0000-0000-0000-000000000001'; c2 uuid := 'c2000000-0000-0000-0000-000000000002';
  c3 uuid := 'c3000000-0000-0000-0000-000000000003'; c4 uuid := 'c4000000-0000-0000-0000-000000000004';
BEGIN
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c2, ARRAY[c1, c2], 'only_between') IS DISTINCT FROM true, 'only c1-c2');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c3, ARRAY[c1, c2], 'only_between') IS DISTINCT FROM false, 'only c1-c3');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c3, ARRAY[c1, c2], 'except_between') IS DISTINCT FROM true, 'except c1-c3');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c2, ARRAY[c1, c2], 'except_between') IS DISTINCT FROM false, 'except c1-c2');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c3, c4, ARRAY[c1], 'exclude') IS DISTINCT FROM true, 'exclude c3-c4');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c3, ARRAY[c1], 'exclude') IS DISTINCT FROM false, 'exclude c1-c3');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c3, NULL, 'exclude') IS DISTINCT FROM true, 'exclude NULL');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c3, '{}'::uuid[], 'only_between') IS DISTINCT FROM true, 'only vacio');
  -- modo desconocido o NULL con lista => false (un filtro mal formado no deja pasar nada); sin lista => true
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c3, ARRAY[c1], 'x') IS DISTINCT FROM false, 'modo desconocido');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c3, ARRAY[c1], NULL) IS DISTINCT FROM false, 'modo NULL con lista');
  PERFORM pg_temp.fail_if(public.balance_route_allowed(c1, c3, NULL, 'x') IS DISTINCT FROM true, 'modo desconocido sin lista');
END $$;

-- ===== Caso 2: set/get, validaciones, permisos.
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
SELECT pg_temp.fail_if((public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001',
  '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"only_between","max_per_node_day":1}]')->>'success')::boolean
  IS DISTINCT FROM true, 'c2 guardar');
SELECT pg_temp.fail_if(jsonb_array_length(public.rpc_get_balance_cap_rules('a0000000-0000-0000-0000-000000000001')) <> 1
  OR public.rpc_get_balance_cap_rules('a0000000-0000-0000-0000-000000000001')->0->>'id' IS NULL, 'c2 lectura con id');
SELECT pg_temp.fail_if(public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001',
  '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"only_between","max_per_node_day":0}]')->>'error'
  IS DISTINCT FROM 'invalid_max', 'c2 max 0');
SELECT pg_temp.fail_if(public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001',
  '[{"city_ids":["c1000000-0000-0000-0000-000000000001"],"mode":"x","max_per_node_day":1}]')->>'error'
  IS DISTINCT FROM 'invalid_mode', 'c2 modo');
SELECT pg_temp.fail_if(public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001',
  '[{"city_ids":[],"mode":"exclude","max_per_node_day":1}]')->>'error'
  IS DISTINCT FROM 'no_cities', 'c2 sin ciudades');
-- ciudad de otra cuenta
INSERT INTO public.regions (id, account_id, name, code) VALUES
  ('e9000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','RegX','RX');
INSERT INTO public.cities (id, account_id, region_id, name, code) VALUES
  ('c9000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','e9000000-0000-0000-0000-000000000009','CityX','CX');
SELECT pg_temp.fail_if(public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001',
  '[{"city_ids":["c9000000-0000-0000-0000-000000000009"],"mode":"exclude","max_per_node_day":1}]')->>'error'
  IS DISTINCT FROM 'city_not_in_account', 'c2 ciudad ajena');
SELECT pg_temp.fail_if(public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001', '{"a":1}')->>'error'
  IS DISTINCT FROM 'invalid_rules', 'c2 no array');
SELECT pg_temp.fail_if(public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001', '[5]')->>'error'
  IS DISTINCT FROM 'invalid_rules', 'c2 elemento malformado');
-- las rechazadas no tocaron lo guardado
SELECT pg_temp.fail_if(jsonb_array_length(public.rpc_get_balance_cap_rules('a0000000-0000-0000-0000-000000000001')) <> 1, 'c2 intacto');
-- vaciar
SELECT pg_temp.fail_if((public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001', '[]')->>'success')::boolean
  IS DISTINCT FROM true, 'c2 vaciar');
SELECT pg_temp.fail_if(public.rpc_get_balance_cap_rules('a0000000-0000-0000-0000-000000000001') <> '[]'::jsonb, 'c2 vaciar lectura');
-- motivo daily_cap permitido en deferred_samples
INSERT INTO public.deferred_samples (account_id, plan_id, origin_city_id, dest_city_id, origin_node_id, destination_node_id,
                                     fecha_programada, reason, row_snapshot) VALUES
  ('a0000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001','c1000000-0000-0000-0000-000000000001',
   'c2000000-0000-0000-0000-000000000002','b1000000-0000-0000-0000-000000000001','b4000000-0000-0000-0000-000000000004',
   '2027-03-02','daily_cap','{}');
-- otra cuenta: ni lee ni escribe
SELECT set_config('request.jwt.claim.sub','98000000-0000-0000-0000-000000000098', true);
DO $$
BEGIN
  PERFORM public.rpc_get_balance_cap_rules('a0000000-0000-0000-0000-000000000001');
  RAISE EXCEPTION 'FAIL c2 lectura cruzada permitida';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
DO $$
BEGIN
  PERFORM public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001', '[]');
  RAISE EXCEPTION 'FAIL c2 escritura cruzada permitida';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
ROLLBACK;

-- ===== Caso 3: usuario de la cuenta sin Edit en load_balancing -> 42501.
\set fixture_sin_roles 1
BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
SELECT set_config('request.jwt.claim.sub','99000000-0000-0000-0000-000000000099', true);
DO $$
BEGIN
  PERFORM public.rpc_set_balance_cap_rules('a0000000-0000-0000-0000-000000000001', '[]');
  RAISE EXCEPTION 'FAIL c3 set sin Edit permitido';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
ROLLBACK;
