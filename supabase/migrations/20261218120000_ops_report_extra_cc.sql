-- Informe de operación ("ONE operations report"): direcciones extra en copia, por cuenta.
--
-- Además de los destinatarios estándar por rol (Para: Panellist Manager, Materials Supplier, DO coordinator,
-- Posting Plan Manager; Copia: Account Manager y UPU account manager), cada cuenta puede añadir en su ficha
-- correos sueltos que reciben el informe en copia (CC).
--   ops_report_extra_cc   lista de correos (minúsculas, sin duplicados, máx. 20). Vacía por defecto.
--
-- Solo añade una columna y un campo nuevo en la respuesta de ops_report._data (account.extra_cc);
-- el agente antiguo ignora el campo. Las políticas RLS de accounts cubren la columna nueva.

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS ops_report_extra_cc text[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.accounts'::regclass
                   AND conname = 'accounts_ops_report_extra_cc_check') THEN
    ALTER TABLE public.accounts ADD CONSTRAINT accounts_ops_report_extra_cc_check CHECK (
          cardinality(ops_report_extra_cc) <= 20
      AND (cardinality(ops_report_extra_cc) = 0
           OR array_to_string(ops_report_extra_cc, ',') ~
              '^[^@\s,A-Z]+@[^@\s,A-Z]+\.[^@\s,A-Z]+(,[^@\s,A-Z]+@[^@\s,A-Z]+\.[^@\s,A-Z]+)*$'));
  END IF;
END $$;

COMMENT ON COLUMN public.accounts.ops_report_extra_cc IS
  'Informe de operación: correos extra que lo reciben en copia, además de los roles estándar (minúsculas, máx. 20).';

-- Los datos del informe incluyen las direcciones extra (account.extra_cc).
-- Se cambia solo esa línea sobre la definición viva de ops_report._data (20261124100000_ops_report_gps_place),
-- para no deshacer nada; si la línea no está exactamente una vez, la migración falla y no toca nada.
DO $$
DECLARE
  v_old text := '''allocation_plan_manager'', a.email_allocation_plan_manager))';
  v_new text := '''allocation_plan_manager'', a.email_allocation_plan_manager), ''extra_cc'', to_jsonb(a.ops_report_extra_cc))';
  v_def text := pg_get_functiondef('ops_report._data(uuid,date,date)'::regprocedure);
BEGIN
  IF position(v_new IN v_def) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'ops_report._data: no encuentro la línea de contactos exactamente una vez';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $$;
