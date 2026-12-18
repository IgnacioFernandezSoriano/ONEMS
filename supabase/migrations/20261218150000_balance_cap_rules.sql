-- Balanceo: topes diarios por nodo (panelista) segun origen/destino (2026-12-18).
--   * account_config.balance_cap_rules jsonb: [{"id": uuid, "city_ids": uuid[], "mode": "only_between" |
--     "except_between" | "exclude", "max_per_node_day": int >= 1}]. Vacio = sin topes.
--   * balance_route_allowed(origen, destino, ciudades, modo): true si la ruta entra en la regla.
--   * rpc_get_balance_cap_rules / rpc_set_balance_cap_rules (misma guarda y permisos que los de reparto POBOX).
--   * balance_cap_rules_clean(cuenta): lectura defensiva de las reglas (la usan la RPC de lectura por dia y el motor).
--   * Motivo 'daily_cap' en deferred_samples, anulacion y reasignacion.

-- ALTER y VALIDATE sobre tablas grandes: no esperar indefinidamente a un candado.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE public.account_config
  ADD COLUMN IF NOT EXISTS balance_cap_rules jsonb NOT NULL DEFAULT '[]'::jsonb;

-- only_between: origen Y destino en la lista; except_between: no (origen Y destino en la lista);
-- exclude: ni origen ni destino en la lista. Lista NULL o vacia = true. Modo desconocido (con lista) = false:
-- un filtro mal formado no deja pasar nada (los filtros siempre envian modo y lista juntos).
CREATE OR REPLACE FUNCTION public.balance_route_allowed(p_origin_city uuid, p_dest_city uuid, p_city_ids uuid[], p_mode text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_city_ids IS NULL OR cardinality(p_city_ids) = 0 THEN true
    WHEN p_mode = 'only_between'   THEN (p_origin_city = ANY (p_city_ids)) AND (p_dest_city = ANY (p_city_ids))
    WHEN p_mode = 'except_between' THEN NOT ((p_origin_city = ANY (p_city_ids)) AND (p_dest_city = ANY (p_city_ids)))
    WHEN p_mode = 'exclude'        THEN NOT (p_origin_city = ANY (p_city_ids)) AND NOT (p_dest_city = ANY (p_city_ids))
    ELSE false
  END
$$;
REVOKE ALL ON FUNCTION public.balance_route_allowed(uuid, uuid, uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.balance_route_allowed(uuid, uuid, uuid[], text) TO authenticated, service_role;

-- Reglas de tope de una cuenta, leidas de forma defensiva (dato escrito a mano o corrupto nunca lanza excepcion):
--   * balance_cap_rules que no es array => sin reglas; elemento que no es objeto => se ignora;
--   * maximo: numero o texto entero de 1 a 9 cifras y >= 1 (0, negativo, decimal o texto => regla ignorada;
--     nunca un maximo 0, que apartaria todo);
--   * modo: only_between / except_between / exclude (otro => regla ignorada);
--   * ciudades: city_ids que no es array => vacio; solo ciudades existentes y ACTIVAS de la cuenta; una regla que
--     se queda sin ciudades se descarta (nunca significa "todas las rutas");
--   * rule_no = posicion en el array (WITH ORDINALITY): deterministico.
-- SECURITY INVOKER a proposito: solo la llaman funciones SECURITY DEFINER (rpc_get_node_load_by_day,
-- rpc_balance_city_v2), que ya han comprobado la cuenta y se ejecutan como el propietario. No se concede a
-- clientes: con una cuenta arbitraria expondria reglas de otra cuenta.
CREATE OR REPLACE FUNCTION public.balance_cap_rules_clean(p_account_id uuid)
RETURNS TABLE(rule_no integer, ids uuid[], mode text, maxn integer)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT x.ord, x.ids, x.mode, x.mx
    FROM (SELECT r.ord::int AS ord,
                 CASE WHEN jsonb_typeof(r.value) = 'object' THEN r.value->>'mode' END AS mode,
                 CASE WHEN jsonb_typeof(r.value) = 'object'
                           AND jsonb_typeof(r.value->'max_per_node_day') IN ('number', 'string')
                           AND (r.value->>'max_per_node_day') ~ '^[0-9]{1,9}$'
                      THEN (r.value->>'max_per_node_day')::int END AS mx,
                 ARRAY(SELECT c.id FROM public.cities c
                        WHERE c.account_id = p_account_id AND c.status = 'active'
                          AND c.id::text IN (SELECT jsonb_array_elements_text(
                                               CASE WHEN jsonb_typeof(r.value) = 'object'
                                                         AND jsonb_typeof(r.value->'city_ids') = 'array'
                                                    THEN r.value->'city_ids' ELSE '[]'::jsonb END))
                        ORDER BY c.id) AS ids
            FROM public.account_config ac
            CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(ac.balance_cap_rules) = 'array'
                                                         THEN ac.balance_cap_rules ELSE '[]'::jsonb END)
                               WITH ORDINALITY r(value, ord)
           WHERE ac.account_id = p_account_id) x
   WHERE cardinality(x.ids) > 0 AND x.mx >= 1
     AND x.mode IN ('only_between', 'except_between', 'exclude')
$$;
REVOKE ALL ON FUNCTION public.balance_cap_rules_clean(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rpc_get_balance_cap_rules(p_account_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rules jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_superadmin()
     AND p_account_id IS DISTINCT FROM (SELECT p.account_id FROM public.profiles p WHERE p.id = auth.uid()) THEN
    RAISE EXCEPTION 'No autorizado para esta cuenta' USING ERRCODE = '42501';
  END IF;
  SELECT ac.balance_cap_rules INTO v_rules FROM public.account_config ac WHERE ac.account_id = p_account_id;
  RETURN COALESCE(v_rules, '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_get_balance_cap_rules(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_get_balance_cap_rules(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rpc_set_balance_cap_rules(p_account_id uuid, p_rules jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rule  jsonb;
  v_clean jsonb := '[]'::jsonb;
  v_ids   jsonb;
  v_id    text;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_superadmin()
     AND p_account_id IS DISTINCT FROM (SELECT p.account_id FROM public.profiles p WHERE p.id = auth.uid()) THEN
    RAISE EXCEPTION 'No autorizado para esta cuenta' USING ERRCODE = '42501';
  END IF;
  PERFORM public.require_edit(p_account_id, 'load_balancing');
  IF NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = p_account_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Account not found');
  END IF;
  IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'array' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_rules');
  END IF;

  FOR v_rule IN SELECT e FROM jsonb_array_elements(p_rules) e LOOP
    IF jsonb_typeof(v_rule) <> 'object' OR jsonb_typeof(v_rule->'city_ids') IS DISTINCT FROM 'array' THEN
      RETURN jsonb_build_object('success', false, 'error', 'invalid_rules');
    END IF;
    IF v_rule->>'mode' IS NULL OR v_rule->>'mode' NOT IN ('only_between', 'except_between', 'exclude') THEN
      RETURN jsonb_build_object('success', false, 'error', 'invalid_mode');
    END IF;
    IF jsonb_typeof(v_rule->'max_per_node_day') IS DISTINCT FROM 'number'
       OR (v_rule->>'max_per_node_day')::numeric <> floor((v_rule->>'max_per_node_day')::numeric)
       OR (v_rule->>'max_per_node_day')::numeric < 1 THEN
      RETURN jsonb_build_object('success', false, 'error', 'invalid_max');
    END IF;
    v_ids := v_rule->'city_ids';
    IF jsonb_array_length(v_ids) = 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'no_cities');
    END IF;
    FOR v_id IN SELECT jsonb_array_elements_text(v_ids) LOOP
      IF NOT EXISTS (SELECT 1 FROM public.cities c WHERE c.id::text = v_id AND c.account_id = p_account_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'city_not_in_account');
      END IF;
    END LOOP;
    v_clean := v_clean || jsonb_build_array(jsonb_build_object(
      'id', COALESCE(v_rule->>'id', gen_random_uuid()::text),
      'city_ids', v_ids,
      'mode', v_rule->>'mode',
      'max_per_node_day', (v_rule->>'max_per_node_day')::int));
  END LOOP;

  INSERT INTO public.account_config AS ac (account_id, calculation_mode, balance_cap_rules, created_by, updated_by)
  VALUES (p_account_id, 'natural_days', v_clean, auth.uid(), auth.uid())
  ON CONFLICT (account_id) DO UPDATE
     SET balance_cap_rules = v_clean, updated_at = now(), updated_by = auth.uid();
  RETURN jsonb_build_object('success', true, 'rules', v_clean);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_set_balance_cap_rules(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_set_balance_cap_rules(uuid, jsonb) TO authenticated, service_role;

-- Motivo 'daily_cap' en los tres CHECK (se conservan los valores existentes).
ALTER TABLE public.deferred_samples DROP CONSTRAINT IF EXISTS deferred_samples_reason_check;
ALTER TABLE public.deferred_samples
  ADD CONSTRAINT deferred_samples_reason_check
  CHECK (reason IN ('origin_no_panelist', 'dest_no_panelist', 'no_valid_day',
                    'pobox_absent_unavailable', 'pobox_absent_no_visit',
                    'receipt_before_sent', 'received_wrong_city', 'daily_cap')) NOT VALID;
ALTER TABLE public.deferred_samples VALIDATE CONSTRAINT deferred_samples_reason_check;

-- 'removed_from_plan' exists in production via 20261204155353_plan_delete_keeps_sent (another branch); keep it.
ALTER TABLE public.allocation_plan_details DROP CONSTRAINT IF EXISTS allocation_plan_details_cancellation_reason_check;
ALTER TABLE public.allocation_plan_details ADD CONSTRAINT allocation_plan_details_cancellation_reason_check
  CHECK (cancellation_reason IS NULL OR cancellation_reason IN
         ('pobox_absent_unavailable', 'pobox_absent_no_visit', 'receipt_before_sent', 'received_wrong_city',
          'not_received_timeout', 'removed_from_plan', 'daily_cap')) NOT VALID;
ALTER TABLE public.allocation_plan_details VALIDATE CONSTRAINT allocation_plan_details_cancellation_reason_check;

ALTER TABLE public.allocation_plan_details DROP CONSTRAINT IF EXISTS allocation_plan_details_reassignment_reason_check;
ALTER TABLE public.allocation_plan_details ADD CONSTRAINT allocation_plan_details_reassignment_reason_check
  CHECK (reassignment_reason IN ('panelist_unavailable','manual','rebalancing','pobox_move','sender_wrong_address','daily_cap')) NOT VALID;
ALTER TABLE public.allocation_plan_details VALIDATE CONSTRAINT allocation_plan_details_reassignment_reason_check;
