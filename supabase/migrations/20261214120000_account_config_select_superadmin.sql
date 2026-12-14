-- El superadmin (sin cuenta en su perfil) no podía leer account_config de ninguna cuenta:
-- la pantalla Account Working Days mostraba "Natural Days" por defecto y el Save no
-- actualizaba ninguna fila (sin error). Misma regla que weekly_schedule y non_working_days.
-- Aplicada en onems-dev (sehbnpgzqljrsqimwyuz) el 2026-12-14.
create policy account_config_select_superadmin on public.account_config
  for select to authenticated
  using ((select is_superadmin()));
