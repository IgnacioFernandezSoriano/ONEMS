-- Informe de operacion: correos extra en copia por cuenta (accounts.ops_report_extra_cc -> account.extra_cc).
\set ON_ERROR_STOP on
SET client_min_messages = error;

CREATE OR REPLACE FUNCTION pg_temp.fail_if(p_cond boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF p_cond IS NOT FALSE THEN RAISE EXCEPTION 'FAIL: %', p_msg; END IF; END $$;

CREATE OR REPLACE FUNCTION pg_temp.rejects(p_list text[]) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.accounts SET ops_report_extra_cc = p_list WHERE id = 'a0000000-0000-0000-0000-000000000001';
  RETURN false;
EXCEPTION WHEN check_violation THEN RETURN true;
END $$;

BEGIN;
\ir fixtures/incident_city.sql

-- 1. Por defecto, lista vacia y el informe trae extra_cc = []
SELECT pg_temp.fail_if(
  (SELECT ops_report_extra_cc FROM public.accounts WHERE id = 'a0000000-0000-0000-0000-000000000001') <> '{}',
  'por defecto la lista debe ser vacia');
SELECT pg_temp.fail_if(
  ops_report._data('a0000000-0000-0000-0000-000000000001', current_date - 7, current_date - 1)->'account'->'extra_cc'
    <> '[]'::jsonb, 'extra_cc vacio en el informe');

-- 2. Correos validos se guardan y llegan al informe; los contactos por rol siguen igual
UPDATE public.accounts SET ops_report_extra_cc = ARRAY['ana@example.com','b.lopez@post.co.ke'],
       email_account_manager = 'am@example.com'
 WHERE id = 'a0000000-0000-0000-0000-000000000001';
SELECT pg_temp.fail_if(
  ops_report._data('a0000000-0000-0000-0000-000000000001', current_date - 7, current_date - 1)->'account'->'extra_cc'
    <> '["ana@example.com","b.lopez@post.co.ke"]'::jsonb, 'extra_cc con los dos correos');
SELECT pg_temp.fail_if(
  ops_report._data('a0000000-0000-0000-0000-000000000001', current_date - 7, current_date - 1)
    ->'account'->'contacts'->>'account_manager' IS DISTINCT FROM 'am@example.com', 'contactos por rol intactos');

-- 3. La restriccion rechaza correos mal formados, mayusculas, comas y mas de 20
SELECT pg_temp.fail_if(NOT pg_temp.rejects(ARRAY['sin-arroba.com']), 'sin arroba');
SELECT pg_temp.fail_if(NOT pg_temp.rejects(ARRAY['a@b']), 'sin dominio con punto');
SELECT pg_temp.fail_if(NOT pg_temp.rejects(ARRAY['Ana@Example.com']), 'mayusculas');
SELECT pg_temp.fail_if(NOT pg_temp.rejects(ARRAY['a@b.com, c@d.com']), 'dos correos en un elemento');
SELECT pg_temp.fail_if(NOT pg_temp.rejects(ARRAY['a b@c.com']), 'espacio');
SELECT pg_temp.fail_if(NOT pg_temp.rejects(ARRAY['']), 'cadena vacia');
SELECT pg_temp.fail_if(NOT pg_temp.rejects(
  (SELECT array_agg('u' || g || '@example.com') FROM generate_series(1, 21) g)), 'mas de 20');
SELECT pg_temp.fail_if(pg_temp.rejects(
  (SELECT array_agg('u' || g || '@example.com') FROM generate_series(1, 20) g)), '20 si se admiten');

ROLLBACK;
