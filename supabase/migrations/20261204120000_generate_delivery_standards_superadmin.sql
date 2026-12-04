-- Generate Combinations (E2E: SLA) fallaba para el superadmin:
-- la función tomaba la cuenta del perfil del usuario (NULL en el superadmin)
-- y el INSERT dejaba account_id vacío → "null value in column account_id".
--
-- Arreglo: parámetro opcional p_account_id (la cuenta elegida en la web).
--  * Usuario normal: se sigue usando su propia cuenta; si manda otra, se rechaza.
--  * Superadmin: usa la cuenta que envía la web.
-- Además, se guarda account_id explícitamente y solo se aceptan transportistas,
-- productos y ciudades de esa misma cuenta (nunca mezclar cuentas).

DROP FUNCTION IF EXISTS public.generate_delivery_standards(uuid[], uuid[], uuid[], uuid[]);

CREATE OR REPLACE FUNCTION public.generate_delivery_standards(
  p_carrier_ids uuid[] DEFAULT NULL,
  p_product_ids uuid[] DEFAULT NULL,
  p_origin_city_ids uuid[] DEFAULT NULL,
  p_destination_city_ids uuid[] DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
RETURNS TABLE(inserted_count integer, skipped_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_account_id UUID;
  v_carrier_id UUID;
  v_product_id UUID;
  v_origin_city_id UUID;
  v_destination_city_id UUID;
  v_inserted INTEGER := 0;
  v_skipped INTEGER := 0;
  v_carriers UUID[];
  v_origin_cities UUID[];
  v_destination_cities UUID[];
  v_carrier_products UUID[];
BEGIN
  v_account_id := COALESCE(p_account_id, current_user_account_id());
  IF v_account_id IS NULL THEN
    RAISE EXCEPTION 'No account selected' USING ERRCODE = '22023';
  END IF;
  PERFORM public.assert_same_account(v_account_id);       -- no cruzar cuentas
  PERFORM public.require_edit(v_account_id, 'e2e_sla');   -- derecho Edit de la matriz

  SELECT ARRAY_AGG(id) INTO v_carriers
  FROM carriers
  WHERE account_id = v_account_id AND status = 'active'
    AND (p_carrier_ids IS NULL OR array_length(p_carrier_ids, 1) IS NULL OR id = ANY(p_carrier_ids));

  SELECT ARRAY_AGG(id) INTO v_origin_cities
  FROM cities
  WHERE account_id = v_account_id AND status = 'active'
    AND (p_origin_city_ids IS NULL OR array_length(p_origin_city_ids, 1) IS NULL OR id = ANY(p_origin_city_ids));

  SELECT ARRAY_AGG(id) INTO v_destination_cities
  FROM cities
  WHERE account_id = v_account_id AND status = 'active'
    AND (p_destination_city_ids IS NULL OR array_length(p_destination_city_ids, 1) IS NULL OR id = ANY(p_destination_city_ids));

  IF v_carriers IS NULL OR v_origin_cities IS NULL OR v_destination_cities IS NULL THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  FOREACH v_carrier_id IN ARRAY v_carriers LOOP
    SELECT ARRAY_AGG(id) INTO v_carrier_products
    FROM products
    WHERE carrier_id = v_carrier_id AND account_id = v_account_id AND status = 'active'
      AND (p_product_ids IS NULL OR array_length(p_product_ids, 1) IS NULL OR id = ANY(p_product_ids));

    IF v_carrier_products IS NULL THEN
      CONTINUE;
    END IF;

    FOREACH v_product_id IN ARRAY v_carrier_products LOOP
      FOREACH v_origin_city_id IN ARRAY v_origin_cities LOOP
        FOREACH v_destination_city_id IN ARRAY v_destination_cities LOOP
          IF v_origin_city_id <> v_destination_city_id THEN
            BEGIN
              INSERT INTO delivery_standards (
                account_id, carrier_id, product_id, origin_city_id, destination_city_id
              ) VALUES (
                v_account_id, v_carrier_id, v_product_id, v_origin_city_id, v_destination_city_id
              );
              v_inserted := v_inserted + 1;
            EXCEPTION WHEN unique_violation THEN
              v_skipped := v_skipped + 1;
            END;
          END IF;
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;

  RETURN QUERY SELECT v_inserted, v_skipped;
END;
$function$;

REVOKE ALL ON FUNCTION public.generate_delivery_standards(uuid[], uuid[], uuid[], uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_delivery_standards(uuid[], uuid[], uuid[], uuid[], uuid) TO authenticated, service_role;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'baptiste_admin') THEN
    GRANT EXECUTE ON FUNCTION public.generate_delivery_standards(uuid[], uuid[], uuid[], uuid[], uuid) TO baptiste_admin;
  END IF;
END $$;
