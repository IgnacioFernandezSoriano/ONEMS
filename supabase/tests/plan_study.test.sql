-- Estudio del allocation plan en PDF (Task 1): cola plan_study_request, RPC de la web y del agente.
-- Escenario (cuenta 1, zona UTC, plan Mar27 de 48 h): 7 lineas P1/P2/P3 (City1) -> P4 (City2):
--   d1, d2 recibidas (one_db 30 h a tiempo / 60 h tarde), d3 enviada hace 72 h (vencida), d4 enviada hace 1 h,
--   d5 pobox en festivo, d6 cancelada sin motivo, d7 reasignada por rebalanceo. Una linea de la cuenta 2.
\set ON_ERROR_STOP on
SET client_min_messages = error;
CREATE OR REPLACE FUNCTION pg_temp.fail_if(p_cond boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_cond THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF; END $$;
CREATE OR REPLACE FUNCTION pg_temp.act(p text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub', p, true) $$;
-- mensaje de la excepcion de una sentencia ('' si no falla)
CREATE OR REPLACE FUNCTION pg_temp.err_of(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  EXECUTE p_sql; RETURN '';
EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v = MESSAGE_TEXT; RETURN v;
END $$;

BEGIN;
\ir fixtures/incident_city.sql
\ir fixtures/no_incident_triggers.sql
INSERT INTO ops_test.secret(token_sha256) VALUES (encode(extensions.digest('t0ken-de-prueba','sha256'),'hex'));
UPDATE public.accounts SET timezone = 'UTC' WHERE id = 'a0000000-0000-0000-0000-000000000001';
-- usuario sin derecho a allocation_plans (panelist_manager)
INSERT INTO auth.users (id, email) VALUES ('96000000-0000-0000-0000-000000000096', 'user@t.l');
INSERT INTO public.profiles (id, email, full_name, role, account_id) VALUES
  ('96000000-0000-0000-0000-000000000096', 'user@t.l', 'Normal', 'user', 'a0000000-0000-0000-0000-000000000001');
INSERT INTO public.account_user_role (account_id, user_id, role) VALUES
  ('a0000000-0000-0000-0000-000000000001', '96000000-0000-0000-0000-000000000096', 'panelist_manager');

-- maestros con defectos: nombre duplicado, espacio final, ciudad activa sin nodo, inactiva con nodo, nodo sin panelista
UPDATE public.panelists SET name = 'pan1' WHERE panelist_code = 'P2';
UPDATE public.carriers SET name = 'Carrier ' WHERE id = 'ca000000-0000-0000-0000-000000000001';
INSERT INTO public.cities (id, account_id, region_id, name, code, status) VALUES
  ('c3000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','City3','C3','active'),
  ('c4000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','e0000000-0000-0000-0000-000000000001','City4','C4','inactive');
INSERT INTO public.nodes (id, account_id, city_id, auto_id, status) VALUES
  ('b5000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','c4000000-0000-0000-0000-000000000004','N5','active');

-- cuenta 2: plan y una linea
INSERT INTO public.regions (id, account_id, name, code) VALUES ('e0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000002','Reg2','R2');
INSERT INTO public.cities (id, account_id, region_id, name, code) VALUES ('c9000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','e0000000-0000-0000-0000-000000000002','City9','C9');
INSERT INTO public.nodes (id, account_id, city_id, auto_id) VALUES ('b9000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','c9000000-0000-0000-0000-000000000009','N9');
INSERT INTO public.carriers (id, account_id, code, name) VALUES ('ca000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','CA9','Carrier9');
INSERT INTO public.products (id, account_id, carrier_id, code, description, standard_delivery_hours) VALUES
  ('cb000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','ca000000-0000-0000-0000-000000000009','PR9','Prod9',24);
INSERT INTO public.allocation_plans (id, account_id, plan_name, carrier_id, product_id, total_samples, start_date, end_date) VALUES
  ('cc000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','Otra','ca000000-0000-0000-0000-000000000009','cb000000-0000-0000-0000-000000000009',5,'2027-03-01','2027-03-31');
INSERT INTO public.allocation_plan_details (id, account_id, plan_id, origin_node_id, destination_node_id, fecha_programada, status) VALUES
  ('d9000000-0000-0000-0000-000000000009','a0000000-0000-0000-0000-000000000002','cc000000-0000-0000-0000-000000000009',
   'b9000000-0000-0000-0000-000000000009','b9000000-0000-0000-0000-000000000009', current_date, 'pending');

-- cuenta 1: las 7 lineas del plan Mar27 (Apr27 queda activo y vacio)
INSERT INTO public.allocation_plan_details (id, account_id, plan_id, origin_node_id, destination_node_id, fecha_programada, status,
    generation_source, sent_at, received_at, transferred_to_one_db_at, cancellation_reason, reassignment_reason,
    origin_panelist_id, destination_panelist_id) VALUES
  ('d1000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001','b1000000-0000-0000-0000-000000000001','b4000000-0000-0000-0000-000000000004',
   current_date - 3,'received','plan', now() - interval '3 days', now() - interval '1 day', now(), NULL, NULL, 'e1000000-0000-0000-0000-000000000001','e4000000-0000-0000-0000-000000000004'),
  ('d2000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001','b1000000-0000-0000-0000-000000000001','b4000000-0000-0000-0000-000000000004',
   current_date - 3,'received','plan', now() - interval '3 days', now() - interval '1 day', now(), NULL, NULL, NULL, NULL),
  ('d3000000-0000-0000-0000-000000000003','a0000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001','b1000000-0000-0000-0000-000000000001','b4000000-0000-0000-0000-000000000004',
   current_date - 2,'sent','plan', now() - interval '72 hours', NULL, NULL, NULL, NULL, NULL, NULL),
  ('d4000000-0000-0000-0000-000000000004','a0000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001','b1000000-0000-0000-0000-000000000001','b4000000-0000-0000-0000-000000000004',
   current_date - 1,'sent','plan', now() - interval '1 hour', NULL, NULL, NULL, NULL, NULL, NULL),
  ('d5000000-0000-0000-0000-000000000005','a0000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001','b3000000-0000-0000-0000-000000000003','b4000000-0000-0000-0000-000000000004',
   current_date + 5,'pending','pobox', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
  ('d6000000-0000-0000-0000-000000000006','a0000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001','b1000000-0000-0000-0000-000000000001','b4000000-0000-0000-0000-000000000004',
   current_date + 5,'cancelled','plan', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
  ('d7000000-0000-0000-0000-000000000007','a0000000-0000-0000-0000-000000000001','cc000000-0000-0000-0000-000000000001','b2000000-0000-0000-0000-000000000002','b4000000-0000-0000-0000-000000000004',
   current_date + 6,'pending','plan', NULL, NULL, NULL, NULL, 'rebalancing', NULL, NULL);
-- valores de transito fijos (sin el calculo del trigger)
ALTER TABLE public.one_db DISABLE TRIGGER one_db_compute_transit;
INSERT INTO public.one_db (account_id, allocation_detail_id, tag_id, plan_name, carrier_name, product_name, origin_city_name, destination_city_name,
                           sent_at, received_at, total_transit_days, source_data_snapshot, measured_business_hours, measured_business_days, on_time_delivery) VALUES
  ('a0000000-0000-0000-0000-000000000001','d1000000-0000-0000-0000-000000000001','00000001','Mar27','Carrier','Prod','City1','City2',
   now() - interval '3 days', now() - interval '1 day', 2, '{}', 30, 2, true),
  ('a0000000-0000-0000-0000-000000000001','d2000000-0000-0000-0000-000000000002','00000002','Mar27','Carrier','Prod','City1','City2',
   now() - interval '3 days', now() - interval '1 day', 2, '{}', 60, 3, false);
INSERT INTO public.non_working_days (account_id, date, reason, type) VALUES
  ('a0000000-0000-0000-0000-000000000001', current_date + 5, 'Fiesta', 'holiday');
-- cierre de un centro postal concreto (no es festivo de la cuenta): no cuenta en holidays
INSERT INTO public.postal_centers (id, account_id, code, name) VALUES
  ('fc000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'PC1', 'Centro1');
INSERT INTO public.non_working_days (account_id, postal_center_id, date, reason, type) VALUES
  ('a0000000-0000-0000-0000-000000000001', 'fc000000-0000-0000-0000-000000000001', current_date + 6, 'Cierre centro', 'holiday');

DO $$
DECLARE
  t text := 't0ken-de-prueba'; v_err text; r jsonb; c jsonb; v_req uuid; v_req2 uuid; v_req3 uuid; n int;
  a1 uuid := 'a0000000-0000-0000-0000-000000000001';
  a2 uuid := 'a0000000-0000-0000-0000-000000000002';
  ids uuid[] := ARRAY['d1000000-0000-0000-0000-000000000001','d2000000-0000-0000-0000-000000000002','d3000000-0000-0000-0000-000000000003',
                      'd4000000-0000-0000-0000-000000000004','d5000000-0000-0000-0000-000000000005','d6000000-0000-0000-0000-000000000006',
                      'd7000000-0000-0000-0000-000000000007']::uuid[];
  filt jsonb := '[{"name":"Plan","value":"Mar27"}]';
  k text;
BEGIN
  -- ===== validaciones de request_plan_study =====
  PERFORM pg_temp.act('99000000-0000-0000-0000-000000000099');
  v_err := pg_temp.err_of(format('SELECT public.request_plan_study(%L, %L::uuid[] || %L::uuid, %L, %L)', a1, ids, 'd9000000-0000-0000-0000-000000000009', filt, 'es'));
  PERFORM pg_temp.fail_if(v_err <> 'plan_study: other_account', 'other_account: ' || v_err);
  v_err := pg_temp.err_of(format('SELECT public.request_plan_study(%L, ARRAY(SELECT gen_random_uuid() FROM generate_series(1,20001)), %L, %L)', a1, filt, 'es'));
  PERFORM pg_temp.fail_if(v_err <> 'plan_study: too_many', 'too_many: ' || v_err);
  v_err := pg_temp.err_of(format('SELECT public.request_plan_study(%L, %L::uuid[], %L, %L)', a1, ids, filt, 'de'));
  PERFORM pg_temp.fail_if(v_err <> 'plan_study: bad_lang', 'bad_lang: ' || v_err);
  v_err := pg_temp.err_of(format('SELECT public.request_plan_study(%L, %L::uuid[], %L, %L)', a1, '{}', filt, 'es'));
  PERFORM pg_temp.fail_if(v_err <> 'plan_study: no_details', 'no_details: ' || v_err);
  v_err := pg_temp.err_of(format('SELECT public.request_plan_study(%L, NULL, %L, %L)', a1, filt, 'es'));
  PERFORM pg_temp.fail_if(v_err <> 'plan_study: no_details', 'no_details null: ' || v_err);
  -- otra cuenta (usuario de la cuenta 2) y usuario sin derecho a allocation_plans
  PERFORM pg_temp.act('98000000-0000-0000-0000-000000000098');
  v_err := pg_temp.err_of(format('SELECT public.request_plan_study(%L, %L::uuid[], %L, %L)', a1, ids, filt, 'es'));
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'Cross-tenant%', 'cross-tenant: ' || v_err);
  PERFORM pg_temp.act('96000000-0000-0000-0000-000000000096');
  v_err := pg_temp.err_of(format('SELECT public.request_plan_study(%L, %L::uuid[], %L, %L)', a1, ids, filt, 'es'));
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'Forbidden%', 'sin derecho: ' || v_err);
  PERFORM pg_temp.fail_if((SELECT count(*) FROM public.plan_study_request) <> 0, 'ninguna fila tras errores');

  -- ===== peticion idempotente =====
  PERFORM pg_temp.act('99000000-0000-0000-0000-000000000099');
  v_req := public.request_plan_study(a1, ids, filt, 'es');
  v_req2 := public.request_plan_study(a1, ids, filt, 'es');
  PERFORM pg_temp.fail_if(v_req IS NULL OR v_req <> v_req2, 'request idempotente');
  PERFORM pg_temp.fail_if((SELECT count(*) FROM public.plan_study_request) <> 1, 'una sola fila');
  PERFORM pg_temp.fail_if((SELECT requested_by FROM public.plan_study_request WHERE id = v_req) <> '99000000-0000-0000-0000-000000000099', 'requested_by');
  r := public.plan_study_status(v_req);
  PERFORM pg_temp.fail_if(r <> '{"status":"queued","error":null}'::jsonb, 'status queued: ' || r::text);
  -- status de otra cuenta
  PERFORM pg_temp.act('98000000-0000-0000-0000-000000000098');
  v_err := pg_temp.err_of(format('SELECT public.plan_study_status(%L)', v_req));
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'Cross-tenant%', 'status cross-tenant: ' || v_err);
  v_err := pg_temp.err_of(format('SELECT public.plan_study_pdf(%L)', v_req));
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'Cross-tenant%', 'pdf cross-tenant: ' || v_err);
  v_err := pg_temp.err_of(format('SELECT * FROM public.list_plan_studies(%L)', a1));
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'Cross-tenant%', 'list cross-tenant: ' || v_err);
  PERFORM pg_temp.act('99000000-0000-0000-0000-000000000099');

  -- ===== agente: claim con retencion =====
  v_err := pg_temp.err_of('SELECT public.ops_study_claim(''malo'')');
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'ops_test: token no valido%', 'claim token malo: ' || v_err);
  INSERT INTO public.plan_study_request (id, account_id, lang, detail_ids, status, created_at) VALUES
    ('f0000000-0000-0000-0000-000000000001', a1, 'en', '{}', 'done',   now() - interval '91 days'),
    ('f0000000-0000-0000-0000-000000000002', a1, 'en', '{}', 'done',   now() - interval '89 days'),
    ('f0000000-0000-0000-0000-000000000003', a1, 'en', '{}', 'failed', now() - interval '31 days'),
    ('f0000000-0000-0000-0000-000000000004', a1, 'en', '{}', 'failed', now() - interval '29 days');
  r := public.ops_study_claim(t);
  PERFORM pg_temp.fail_if(r->>'request_id' <> v_req::text OR r->>'account' <> 'Acc' OR r->>'lang' <> 'es', 'claim: ' || r::text);
  PERFORM pg_temp.fail_if((r->>'expires_in_s')::int NOT BETWEEN 590 AND 600, 'claim expires_in_s: ' || r::text);
  PERFORM pg_temp.fail_if(EXISTS (SELECT 1 FROM public.plan_study_request WHERE id IN ('f0000000-0000-0000-0000-000000000001','f0000000-0000-0000-0000-000000000003')), 'retencion borra viejas');
  PERFORM pg_temp.fail_if((SELECT count(*) FROM public.plan_study_request WHERE id IN ('f0000000-0000-0000-0000-000000000002','f0000000-0000-0000-0000-000000000004')) <> 2, 'retencion conserva recientes');
  PERFORM pg_temp.fail_if(public.ops_study_claim(t) <> '{}'::jsonb, 'cola vacia = {}');
  r := public.plan_study_status(v_req);
  PERFORM pg_temp.fail_if(r->>'status' <> 'running', 'status running: ' || r::text);
  PERFORM pg_temp.fail_if(public.plan_study_pdf(v_req) IS NOT NULL, 'pdf de running = null');
  -- mientras corre, una nueva peticion del mismo usuario devuelve la viva
  PERFORM pg_temp.fail_if(public.request_plan_study(a1, ids, filt, 'fr') <> v_req, 'running = misma peticion');

  -- ===== datos del estudio =====
  v_err := pg_temp.err_of(format('SELECT public.ops_study_data(''malo'', %L)', v_req));
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'ops_test: token no valido%', 'data token malo: ' || v_err);
  r := public.ops_study_data(t, v_req);
  FOREACH k IN ARRAY ARRAY['account','lang','today','filters','period','totals','plans','empty_active_plans','weekday','weekly','cities',
                           'regions','pairs','execution','transit','overdue_in_transit','cancellations','reassignments','holidays','weekend','masters'] LOOP
    PERFORM pg_temp.fail_if(NOT r ? k, 'falta clave ' || k);
  END LOOP;
  PERFORM pg_temp.fail_if(r->'account' <> '{"name":"Acc","timezone":"UTC"}'::jsonb OR r->>'lang' <> 'es'
                          OR r->>'today' <> current_date::text OR r->'filters' <> filt, 'cabecera: ' || r::text);
  PERFORM pg_temp.fail_if(r->'period' <> jsonb_build_object('from', current_date - 3, 'to', current_date + 6), 'period: ' || (r->'period')::text);
  PERFORM pg_temp.fail_if(r->'totals' <> '{"rows":7,"active":6,"cancelled":1,"pobox":1}'::jsonb, 'totals: ' || (r->'totals')::text);
  PERFORM pg_temp.fail_if(r->'plans' <> '[{"plan":"Mar27","status":"active","product":"Prod","product_status":"active","std_hours":48,
                          "target":10,"plan_rows":5,"pobox_rows":1,"active":6,"cancelled":1}]'::jsonb, 'plans: ' || (r->'plans')::text);
  PERFORM pg_temp.fail_if(r->'empty_active_plans' <> '[{"plan":"Apr27","product":"Prod"}]'::jsonb, 'empty_active_plans: ' || (r->'empty_active_plans')::text);
  PERFORM pg_temp.fail_if((SELECT sum((x->>'shipments')::int) FROM jsonb_array_elements(r->'weekday') x) <> 6
                          OR (SELECT sum((x->>'shipments')::int) FROM jsonb_array_elements(r->'weekly') x) <> 6, 'weekday/weekly suman 6');
  PERFORM pg_temp.fail_if(EXISTS (SELECT 1 FROM jsonb_array_elements(r->'weekday') x WHERE (x->>'dow')::int NOT BETWEEN 1 AND 7 OR (x->>'days')::int < 1), 'weekday dow/days');
  c := r->'cities';
  PERFORM pg_temp.fail_if(jsonb_array_length(c) <> 4, 'cities 4: ' || c::text);
  PERFORM pg_temp.fail_if(c->0 <> '{"city":"City2","region":"Reg","class":null,"panelist_code":"P4","panelist_name":"Pan4",
                          "orig_plan":0,"orig_pobox":0,"dest":6,"load":6}'::jsonb, 'cities[0]: ' || (c->0)::text);
  PERFORM pg_temp.fail_if(NOT c @> '[{"city":"City1","panelist_code":"P1","orig_plan":4,"orig_pobox":0,"dest":0,"load":4},
                                    {"city":"City1","panelist_code":"P3","orig_plan":0,"orig_pobox":1,"load":1},
                                    {"city":"City1","panelist_code":"P2","orig_plan":1,"load":1}]'::jsonb, 'cities: ' || c::text);
  PERFORM pg_temp.fail_if(r->'regions' <> '[{"origin_region":"Reg","dest_region":"Reg","plan":"Mar27","shipments":6}]'::jsonb, 'regions: ' || (r->'regions')::text);
  PERFORM pg_temp.fail_if(r->'pairs' <> '[{"plan":"Mar27","origin":"City1","destination":"City2","shipments":6}]'::jsonb, 'pairs: ' || (r->'pairs')::text);
  PERFORM pg_temp.fail_if(r->'execution' <> '[{"status":"received","n":2},{"status":"sent","n":2}]'::jsonb, 'execution: ' || (r->'execution')::text);
  PERFORM pg_temp.fail_if(r->'transit' <> '[{"plan":"Mar27","std_hours":48,"received":2,"median_business_hours":45,"on_time_pct":50}]'::jsonb, 'transit: ' || (r->'transit')::text);
  PERFORM pg_temp.fail_if(r->'overdue_in_transit' <> '[{"plan":"Mar27","n":1}]'::jsonb, 'overdue: ' || (r->'overdue_in_transit')::text);
  PERFORM pg_temp.fail_if(r->'cancellations' <> '[{"reason":"none","n":1}]'::jsonb, 'cancellations: ' || (r->'cancellations')::text);
  PERFORM pg_temp.fail_if(r->'reassignments' <> '[{"reason":"rebalancing","n":1}]'::jsonb, 'reassignments: ' || (r->'reassignments')::text);
  PERFORM pg_temp.fail_if(r->'holidays' <> jsonb_build_object('configured', 1, 'hits', jsonb_build_array(
                          jsonb_build_object('date', current_date + 5, 'reason', 'Fiesta', 'n', 1))), 'holidays: ' || (r->'holidays')::text);
  PERFORM pg_temp.fail_if(COALESCE((SELECT sum((x->>'n')::int) FROM jsonb_array_elements(r->'weekend') x), 0)
                          <> (SELECT count(*) FROM public.allocation_plan_details d WHERE d.id = ANY (ids) AND d.status <> 'cancelled'
                                AND extract(isodow FROM d.fecha_programada) IN (6, 7)), 'weekend: ' || (r->'weekend')::text);
  PERFORM pg_temp.fail_if(r->'masters'->'duplicate_panelists' <> '[{"name":"pan1","codes":["P1","P2"]}]'::jsonb, 'duplicados: ' || (r->'masters')::text);
  PERFORM pg_temp.fail_if(r->'masters'->'trailing_spaces' <> '[{"entity":"carrier","value":"Carrier "}]'::jsonb, 'espacios: ' || (r->'masters')::text);
  PERFORM pg_temp.fail_if(r->'masters'->'active_cities_without_node' <> '["City3"]'::jsonb, 'ciudad sin nodo: ' || (r->'masters')::text);
  PERFORM pg_temp.fail_if(r->'masters'->'inactive_cities_with_node' <> '["City4"]'::jsonb, 'inactiva con nodo: ' || (r->'masters')::text);
  PERFORM pg_temp.fail_if(r->'masters'->'nodes_without_panelist' <> '["N5"]'::jsonb, 'nodo sin panelista: ' || (r->'masters')::text);
  PERFORM pg_temp.fail_if(r::text LIKE '%Otra%' OR r::text LIKE '%City9%' OR r::text LIKE '%Carrier9%', 'fuga de cuenta 2');

  -- ===== finish: una sola vez =====
  v_err := pg_temp.err_of(format('SELECT public.ops_study_finish(''malo'', %L, ''JVBERi0='', 0.1, NULL)', v_req));
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'ops_test: token no valido%', 'finish token malo: ' || v_err);
  PERFORM public.ops_study_finish(t, v_req, 'JVBERi0=', 0.12, NULL);
  r := public.plan_study_status(v_req);
  PERFORM pg_temp.fail_if(r <> '{"status":"done","error":null}'::jsonb, 'done: ' || r::text);
  PERFORM public.ops_study_finish(t, v_req, NULL, 9, 'boom');
  r := public.plan_study_status(v_req);
  PERFORM pg_temp.fail_if(r <> '{"status":"done","error":null}'::jsonb, 'segundo finish no cambia: ' || r::text);
  PERFORM pg_temp.fail_if((SELECT cost_usd FROM public.plan_study_request WHERE id = v_req) <> 0.12, 'coste');
  PERFORM pg_temp.fail_if(public.plan_study_pdf(v_req) <> 'JVBERi0=', 'pdf base64');

  -- ===== listado: sin pdf ni detail_ids, solo la cuenta =====
  SELECT count(*) INTO n FROM public.list_plan_studies(a1);
  PERFORM pg_temp.fail_if(n <> 3, 'list 3 filas (la nueva + 2 antiguas conservadas): ' || n);
  SELECT to_jsonb(l) INTO r FROM public.list_plan_studies(a1) l WHERE l.id = v_req;
  PERFORM pg_temp.fail_if(r ? 'pdf' OR r ? 'detail_ids', 'list expone pdf/detail_ids: ' || r::text);
  PERFORM pg_temp.fail_if(r->>'requested_by_email' <> 'actor@t.l' OR (r->>'n_details')::int <> 7 OR r->>'status' <> 'done'
                          OR r->>'lang' <> 'es' OR r->'filters' <> filt OR r->>'finished_at' IS NULL, 'list fila: ' || r::text);
  v_err := pg_temp.err_of(format('SELECT * FROM public.list_plan_studies(%L)', a2));
  PERFORM pg_temp.fail_if(v_err NOT LIKE 'Cross-tenant%', 'list de otra cuenta: ' || v_err);
END $$;

DO $$
DECLARE r jsonb; v_req uuid; v_req2 uuid; v_err text; f jsonb;
  a1 uuid := 'a0000000-0000-0000-0000-000000000001';
BEGIN
  -- ===== caducidad: peticion de 11 min => failed/agent_timeout =====
  PERFORM pg_temp.act('99000000-0000-0000-0000-000000000099');
  v_req := public.request_plan_study(a1, ARRAY['d1000000-0000-0000-0000-000000000001']::uuid[], '[]', 'ar');
  PERFORM pg_temp.fail_if(v_req IS NULL OR (SELECT status FROM public.plan_study_request WHERE id = v_req) <> 'queued', 'nueva peticion tras done');
  UPDATE public.plan_study_request SET created_at = now() - interval '11 minutes' WHERE id = v_req;
  r := public.plan_study_status(v_req);
  PERFORM pg_temp.fail_if(r <> '{"status":"failed","error":"agent_timeout"}'::jsonb, 'timeout: ' || r::text);
  PERFORM pg_temp.fail_if(public.plan_study_pdf(v_req) IS NOT NULL, 'pdf de failed = null');
  -- una peticion caducada no bloquea una nueva
  -- filtros saneados: como mucho 30 pares {name, value} de texto, recortados; el resto se descarta
  v_req2 := public.request_plan_study(a1, ARRAY['d1000000-0000-0000-0000-000000000001']::uuid[],
    jsonb_build_array(jsonb_build_object('name', 'N', 'value', repeat('x', 500)), 'basura', jsonb_build_object('name', 1, 'value', 'v'))
      || (SELECT jsonb_agg(jsonb_build_object('name', 'F' || i, 'value', 'v')) FROM generate_series(1, 40) i), 'pt');
  PERFORM pg_temp.fail_if(v_req2 = v_req, 'caducada no se reutiliza');
  f := (SELECT q.filters FROM public.plan_study_request q WHERE q.id = v_req2);
  PERFORM pg_temp.fail_if(jsonb_array_length(f) <> 28 OR length(f->0->>'value') <> 300 OR f->1 <> '{"name":"F1","value":"v"}'::jsonb,
                          'filtros saneados: ' || left(f::text, 200));
  -- inexistente
  v_err := pg_temp.err_of('SELECT public.plan_study_status(gen_random_uuid())');
  PERFORM pg_temp.fail_if(v_err <> 'plan_study: not_found', 'not_found: ' || v_err);

  -- ===== privilegios =====
  PERFORM pg_temp.fail_if(NOT has_function_privilege('authenticated', 'public.request_plan_study(uuid,uuid[],jsonb,text)', 'EXECUTE'), 'auth request');
  PERFORM pg_temp.fail_if(NOT has_function_privilege('authenticated', 'public.plan_study_status(uuid)', 'EXECUTE'), 'auth status');
  PERFORM pg_temp.fail_if(NOT has_function_privilege('authenticated', 'public.plan_study_pdf(uuid)', 'EXECUTE'), 'auth pdf');
  PERFORM pg_temp.fail_if(NOT has_function_privilege('authenticated', 'public.list_plan_studies(uuid)', 'EXECUTE'), 'auth list');
  PERFORM pg_temp.fail_if(has_function_privilege('anon', 'public.request_plan_study(uuid,uuid[],jsonb,text)', 'EXECUTE')
                          OR has_function_privilege('anon', 'public.plan_study_status(uuid)', 'EXECUTE')
                          OR has_function_privilege('anon', 'public.plan_study_pdf(uuid)', 'EXECUTE')
                          OR has_function_privilege('anon', 'public.list_plan_studies(uuid)', 'EXECUTE'), 'anon no ejecuta las de la web');
  PERFORM pg_temp.fail_if(NOT has_function_privilege('anon', 'public.ops_study_claim(text)', 'EXECUTE')
                          OR NOT has_function_privilege('anon', 'public.ops_study_data(text,uuid)', 'EXECUTE')
                          OR NOT has_function_privilege('anon', 'public.ops_study_finish(text,uuid,text,numeric,text)', 'EXECUTE'), 'anon agente');
  PERFORM pg_temp.fail_if(has_function_privilege('authenticated', 'public.ops_study_claim(text)', 'EXECUTE')
                          OR has_function_privilege('authenticated', 'public.ops_study_data(text,uuid)', 'EXECUTE')
                          OR has_function_privilege('authenticated', 'public.ops_study_finish(text,uuid,text,numeric,text)', 'EXECUTE'), 'authenticated no agente');
  PERFORM pg_temp.fail_if(has_table_privilege('authenticated', 'public.plan_study_request', 'SELECT')
                          OR has_table_privilege('anon', 'public.plan_study_request', 'SELECT'), 'tabla sin grants directos');
  PERFORM pg_temp.fail_if(NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.plan_study_request'::regclass), 'RLS activada');
  PERFORM pg_temp.fail_if(EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname IN ('request_plan_study','plan_study_status','plan_study_pdf','list_plan_studies',
                            'ops_study_claim','ops_study_data','ops_study_finish') AND p.pronamespace = 'public'::regnamespace
                            AND (NOT p.prosecdef OR NOT (p.proconfig @> ARRAY['search_path=""']))), 'SECURITY DEFINER con search_path vacio');
END $$;
ROLLBACK;
\echo plan_study OK
