# Workload Balancing: topes diarios por nodo y filtros — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reglas de tope diario por nodo guardadas por cuenta, que el balanceo E2E cumple siempre, y filtros de ciudades (3 modos) y producto en Workload Balancing.

**Architecture:**
- Las reglas viven en `account_config.balance_cap_rules` (jsonb) con RPCs get/set, igual que `pobox_product_shares`.
- Una función SQL `balance_route_allowed` replica `isRouteAllowed`.
- Las RPCs de lectura y `rpc_balance_city_v2` ganan parámetros opcionales de filtro. El motor también aplica los topes:
  - como restricción en POBOX (move y create) y en la reintroducción de compensaciones;
  - en una pasada final nueva "6C" (cancelar POBOX → mover plan → apartar a `deferred_samples`).
- El frontend añade un bloque de reglas en Balancing policies, los filtros en Filters y los contadores nuevos en la vista previa.

**Tech Stack:** Postgres 17 (PL/pgSQL, Supabase), React 18 + TS + Vite + Tailwind, vitest, tests SQL con `supabase/tests/run_tests.sh`.

**Spec:** `docs/superpowers/specs/2026-12-18-balanceo-topes-y-filtros-design.md`

## Global Constraints

- Trabajo en la rama `feat/balanceo-topes-filtros` (worktree `C:\Users\fernandezi\projects\ONEMS_wt_topes`), creada desde `origin/develop`.
- Una sola BD real: `onems-dev` (`sehbnpgzqljrsqimwyuz`). **Ninguna escritura en ella sin confirmación explícita del usuario** (solo en la Task 8). Todo lo anterior se valida en el Postgres local `127.0.0.1:5433` con `bash supabase/tests/run_tests.sh`.
- Migraciones forward-only, con nombre `2026121812XXXX_*.sql`. No tocar el baseline ni migraciones existentes.
- Cambiar la firma de una función = `DROP FUNCTION` de la firma vieja + `CREATE` + `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated, service_role;`. Nunca `CREATE OR REPLACE` con parámetros nuevos, porque deja dos versiones.
- `rpc_balance_city_v2` conserva el guard de cuenta y `PERFORM public.require_edit(v_account_id, 'load_balancing');`. Las setters RPC nuevas usan el mismo patrón que `rpc_set_pobox_product_shares` (`20261119100200_account_access_writes.sql:562-566`).
- Carrier Link queda fuera: no se toca `cl_*` ni `ClQuotaBalancing.tsx`.
- Las test letters del plan (`generation_source` 'plan' o 'compensation') **nunca** se cancelan por tope. Solo se cancelan las `pobox`.
- Qué cuenta para el tope:
  - Fila de `allocation_plan_details` con `status <> 'cancelled'`, de un plan con `allocation_plans.status = 'active'`, de cualquier producto.
  - El día es `fecha_programada` y el nodo es `origin_node_id`.
  - Cuentan también las enviadas, las del fence y las de fuera del filtro.
- Textos: toda cadena visible va en las 5 `public/locales/{en,es,fr,ar,pt}.csv` (formato `key,translation`, CRLF, `{var}`).
- Calidad: `npm test`, `npm run lint` (máx. 48 warnings) y `npm run build` deben pasar. Todos los tests SQL existentes deben seguir pasando.

## Review Focus

1. **Kenya, dos reglas solapadas** (metro Only between 1 + metro Except between 1): un nodo metro puede tener 1 dentro + 1 fuera el mismo día. No debe recortarse a 1 en total. → test `lb2_caps.sql` caso K1.
2. **Envíos ya enviados o dentro del fence que superan el tope:** no se mueven ni cancelan; se informan como `over_cap_unfixable`. → caso K4.
3. **Balanceo filtrado por producto con exceso causado por otro producto:** no toca nada fuera del filtro y avisa `over_cap_outside_filter`. → caso K5.
4. **Agente de operaciones** (llamada posicional de 5 argumentos): sigue funcionando, no mueve ni aparta test letters del plan por tope y no crea POBOX por encima del tope. → caso K6 + `ops_agent_fixes.sql` en verde.
5. **Sin reglas, o regla con ciudades borradas o inactivas:** resultado idéntico al actual. → todos los tests `lb2_*`/`ds_*` existentes en verde + caso K7.

---

### Task 1: Almacenamiento de reglas y helper de ruta (SQL)

**Files:**
- Create: `supabase/migrations/20261218120000_balance_cap_rules.sql`
- Create: `supabase/tests/lb2_cap_rules.sql`
- Modify: `src/lib/__tests__/migrationsSafeUpdate.test.ts` (añadir `20261218` al regex de ficheros vigilados)

**Interfaces:**
- Produces:
  - `account_config.balance_cap_rules jsonb NOT NULL DEFAULT '[]'`. Cada elemento: `{id uuid, city_ids uuid[], mode 'only_between'|'except_between'|'exclude', max_per_node_day int>=1}`.
  - `public.balance_route_allowed(p_origin_city uuid, p_dest_city uuid, p_city_ids uuid[], p_mode text) RETURNS boolean IMMUTABLE`.
    - `p_city_ids` NULL o vacío = true.
    - only_between = o AND d; except_between = NOT (o AND d); exclude = NOT o AND NOT d.
  - `public.rpc_get_balance_cap_rules(p_account_id uuid) RETURNS jsonb`. Array guardado, sin filtrar ciudades. Guard de miembro/superadmin como el getter de shares.
  - `public.rpc_set_balance_cap_rules(p_account_id uuid, p_rules jsonb) RETURNS jsonb`.
    - Devuelve `{success:true, rules}` o `{success:false, error}`.
    - Errores: `invalid_rules` (no array o elemento malformado), `invalid_mode`, `invalid_max` (no entero o < 1), `no_cities`, `city_not_in_account`.
    - Asigna `gen_random_uuid()` a las reglas sin `id`.
    - Hace upsert en `account_config` igual que shares, con `require_edit(p_account_id,'load_balancing')`.
  - Las CHECK amplían, cada una con `'daily_cap'` (DROP + ADD ... NOT VALID + VALIDATE, como en `20261104120000_receipt_cases.sql:34-40`):
    - `deferred_samples_reason_check`
    - `allocation_plan_details_cancellation_reason_check`
    - `reassignment_reason_check`

- [ ] **Step 1: Escribir `supabase/tests/lb2_cap_rules.sql`** con el patrón de los tests existentes (`\set ON_ERROR_STOP on`, `pg_temp.fail_if`, fixtures `incident_city.sql`, JWT del admin de la cuenta `a0..01`). Asserts:
  - `balance_route_allowed(c1,c2,'{c1,c2}','only_between')` es true; `(c1,c3,'{c1,c2}','only_between')` es false; `(c1,c3,'{c1,c2}','except_between')` es true; `(c1,c2,'{c1,c2}','except_between')` es false; `(c3,c4,'{c1}','exclude')` es true; `(c1,c3,NULL,'exclude')` es true.
  - Set con `[{"city_ids":[C1],"mode":"only_between","max_per_node_day":1}]` → `success` true, y el get devuelve 1 regla con `id` no nulo.
  - Set con `max_per_node_day:0` → `error='invalid_max'`. Con `mode:'x'` → `invalid_mode`. Con `city_ids:[]` → `no_cities`. Con una ciudad de otra cuenta → `city_not_in_account`.
  - Set `[]` → get devuelve `[]`.
  - Un usuario sin edición en `load_balancing` recibe error 42501 al hacer set.
  - Se puede insertar un `deferred_samples` con `reason='daily_cap'`.
- [ ] **Step 2:** `bash supabase/tests/run_tests.sh lb2_cap_rules` → FALLA (función no existe).
- [ ] **Step 3:** Escribir la migración (columna, helper, 2 RPCs con grants, 3 CHECK ampliadas).
- [ ] **Step 4:** `bash supabase/tests/run_tests.sh lb2_cap_rules` → PASA. `npm test -- migrationsSafeUpdate` → PASA.
- [ ] **Step 5: Commit** `feat(balanceo): reglas de tope diario por nodo guardadas por cuenta`.

---

### Task 2: RPCs de lectura con filtros y marca de tope superado

**Files:**
- Create: `supabase/migrations/20261218120100_balance_load_filters.sql`
- Create: `supabase/tests/lb2_load_filters.sql`

**Interfaces:**
- Consumes: `balance_route_allowed`, `balance_cap_rules` (Task 1).
- Produces. Las tres añaden al final `p_city_filter_ids uuid[] DEFAULT NULL, p_city_filter_mode text DEFAULT NULL, p_product_id uuid DEFAULT NULL`. Con todo NULL, el resultado es idéntico al actual.
  - `rpc_get_node_load_by_day(p_account_id, p_start_date, p_end_date, <filtros>)`: mismas columnas + `over_cap boolean`.
    - `over_cap` = el nodo y día supera alguna regla de la cuenta, contando según Global Constraints y **sin** aplicar filtros.
    - Los conteos `shipment_count`/`pending_count` sí respetan los filtros.
    - Una ciudad entra en el resultado si tiene alguna ruta permitida.
  - `rpc_get_node_load_by_period(p_account_id, p_start_date, p_end_date, p_reference_load DEFAULT 6, p_deviation_percent DEFAULT 20, <filtros>)`: mismas columnas. Conserva su comportamiento actual con los cancelados; no se corrige aquí. Sigue siendo compatible con `src/lib/hooks/useCityNodeLoad.ts`.
  - `rpc_balance_cities_pending(p_account_id, p_start_date, p_end_date, <filtros>)`: solo las ciudades con alguna ruta permitida.
  - Filtro de ruta = `balance_route_allowed(ciudad_origen, ciudad_destino, ids, mode)`. Filtro de producto = `allocation_plans.product_id = p_product_id`.

- [ ] **Step 1: Escribir `lb2_load_filters.sql`.** Usa los fixtures C1 (N1..N3), C2 (N4) y el plan con producto `cb..01`; añade un segundo producto con su plan y filas. Asserts:
  - Sin filtros, `by_day` da los mismos conteos que antes de la migración (fijar los valores esperados del fixture).
  - Con `p_product_id` del producto 2, solo cuenta sus filas.
  - Con `{C1}` + `only_between`, las rutas C1→C2 no cuentan.
  - Con una regla `{C1,C2} except_between max 1` y 2 filas no canceladas N1→(otra ciudad) el mismo día, `over_cap` es true para N1 ese día.
  - Con 1 fila, `over_cap` es false.
  - `over_cap` sigue siendo true aunque se filtre por otro producto.
- [ ] **Step 2:** Ejecutar → FALLA.
- [ ] **Step 3:** Migración: `DROP FUNCTION` de las 3 firmas viejas, `CREATE` de las nuevas (copiando el cuerpo vigente: `20261027120000_load_balancing_v2.sql:104-158` y `:879-907`, `20260806123000_node_load_received_count.sql:13-172`), y grants como en el estado actual.
- [ ] **Step 4:** `bash supabase/tests/run_tests.sh lb2_load_filters lb2_day_view lb2_policy_rpcs` → PASA.
- [ ] **Step 5: Commit** `feat(balanceo): filtros de ciudades y producto en las RPCs de carga`.

---

### Task 3: Motor — filtros y topes en `rpc_balance_city_v2`

**Files:**
- Create: `supabase/migrations/20261218120200_balance_city_caps.sql`
- Create: `supabase/tests/lb2_caps.sql`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `rpc_balance_city_v2(p_city_id uuid, p_start_date date, p_end_date date, p_apply_changes boolean DEFAULT false, p_fence_until date DEFAULT NULL, p_city_filter_ids uuid[] DEFAULT NULL, p_city_filter_mode text DEFAULT NULL, p_product_id uuid DEFAULT NULL, p_enforce_caps boolean DEFAULT false) RETURNS jsonb`.
  - `p_enforce_caps`:
    - false (el valor del agente de operaciones, que llama con 5 posicionales) = solo restricción en POBOX y en la reintroducción, sin pasada 6C;
    - true (lo envía la UI) = también la pasada 6C.
  - El resultado añade `caps: {rules: int, pobox_cancelled: int, plan_moved: int, plan_deferred: int, over_cap_unfixable: int, over_cap_outside_filter: int}` y los warnings con code `over_cap_unfixable` / `over_cap_outside_filter` (detail = lista `"NODE dd/mm"`).
  - `deferred.by_reason` añade `daily_cap`.

**Algoritmo** (sobre el cuerpo vigente, `20261119100200_account_access_writes.sql:1683-3136`):
- **Guard de huella.** Bloque md5 como el de `20261119100200:37-80`, con el md5 **vivo actual** de `rpc_balance_city_v2(uuid,date,date,boolean,date)`, que incluye `require_edit`. Calcúlalo en local tras `run_tests.sh` con `SELECT md5(regexp_replace(prosrc,'\s','','g')) FROM pg_proc WHERE oid='public.rpc_balance_city_v2(uuid,date,date,boolean,date)'::regprocedure;`. En la Task 8 se compara con la BD viva.
- **Filtro (lb2_ship, L1874-1915).** Añadir el JOIN a `allocation_plans`. Solo entran filas con `balance_route_allowed(...)` y, si hay `p_product_id`, de ese producto.
  - POBOX (L2614-2830): `lb2_pb` sigue cargando **todas** las filas de la ciudad, porque "día cubierto" no depende del filtro. Pero `movable` exige estar en el filtro, `lb2_plans` se limita al producto y `lb2_dest` a las ciudades con ruta permitida.
- **Carga de tope.**
  - Tabla `lb2_rules(rule_id, ids uuid[], mode, maxn)`: las reglas de la cuenta, quitando de `ids` las ciudades inexistentes o inactivas y descartando las reglas que quedan vacías.
  - Si `lb2_rules` está vacía, todo lo de topes se salta.
  - Tabla `lb2_capbase(node_id, d, rule_id, n)`: filas que cuentan (Global Constraints) de los nodos de la ciudad en [v_from, p_end_date] **que no están en lb2_ship**. Son fijas: enviadas, fence, fuera del filtro.
  - Función local de conteo: `n(node, d, rule)` = capbase + filas de lb2_ship colocadas en (node, d) con ruta en la regla + lb2_new en (node, d) con ruta en la regla.
- **Restricción en colocación.**
  - En 6P move (L2750-2775) y create (L2777-2828), y en 6R al elegir la celda de reintroducción, se descarta un candidato (nodo origen, día, ciudad destino) si, para alguna regla cuya ruta lo incluye, `n >= maxn`.
  - En create, el destino se elige entre las ciudades cuya ruta no rompe ninguna regla.
- **Pasada 6C** (solo con `p_enforce_caps`, después de 6P y antes de L2832). Para cada (node, d, rule) con `n > maxn`, en orden de fecha y nodo:
  1. Quitar filas de `lb2_new` de ese nodo y día dentro de la regla. Después marcar para cancelar (`lb2_cancel(id)`) las filas `pobox` pendientes de lb2_ship en ese nodo y día dentro de la regla, hasta bajar a `maxn`.
  2. Mover filas `plan`/`compensation` de lb2_ship (no frozen) al día más cercano (primero hacia delante, luego hacia atrás, alternando ±1, ±2…). El día destino cumple: mismo `month_key`, dentro de [plan_start, plan_end] y de [v_from, p_end_date], con celda del mismo nodo y sin superar ninguna regla. Se ponen `new_cell` y `reassignment_reason='daily_cap'`.
  3. Si no hay día: `lb2_defer(id, 'daily_cap')`.
  4. Lo que siga por encima: si el exceso lo causan filas de capbase que están fuera del filtro → `over_cap_outside_filter`; si no → `over_cap_unfixable`.
- **Escrituras (L2847-3024).**
  - `lb2_cancel` → `UPDATE allocation_plan_details SET status='cancelled', cancellation_reason='daily_cap', cancelled_at=now() WHERE id IN (SELECT id FROM lb2_cancel) AND status='pending'`.
  - `daily_cap` defer reutiliza el bloque 7.0. Moves: el UPDATE existente, con el `reassignment_reason` de la fila.
- Añadir las tablas nuevas a las dos listas de `DROP TABLE IF EXISTS pg_temp.lb2_*` (L1798-1803 y L3100-3105).
- `DROP FUNCTION public.rpc_balance_city_v2(uuid,date,date,boolean,date);` + CREATE de la nueva firma + grants `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated, service_role;`.

- [ ] **Step 1: Escribir `lb2_caps.sql`.** Fixtures C1 (N1..N3), C2 (N4), una C3 nueva con nodo N5 y panelista. POBOX off salvo en K6. Todas las llamadas con `p_apply_changes=>true, p_enforce_caps=>true` salvo que se diga otra cosa. Casos:
  - **K1:** reglas `{C1,C2} only_between 1` + `{C1,C2} except_between 1`. N1 tiene el día D 1 fila →C2 y 1 fila →C3. Tras balancear, N1 sigue con 2 filas el día D. `caps.plan_moved=0`.
  - **K2:** regla `{C1} except_between 1`. N1 tiene el día D 2 filas plan →C2 y el día D+1 0 filas, ambos laborables. Una pasa a D+1, `reassignment_reason='daily_cap'`, `caps.plan_moved=1`.
  - **K3:** igual que K2, pero N1 tiene D 2 filas `pobox` + 1 `plan`. Se cancelan las 2 pobox antes de mover nada: quedan `cancellation_reason='daily_cap'`, `caps.pobox_cancelled=2` y `plan_moved=0`.
  - **K4:** N1 tiene D 2 filas `status='sent'` → nada se mueve, `caps.over_cap_unfixable=1`. Con fence que cubre D, el resultado es el mismo.
  - **K5:** N1 tiene D 1 fila del producto A + 1 del producto B, con regla max 1, y se llama con `p_product_id=>A`. La fila B no cambia y la A se mueve si hay hueco (si no, aviso). Si solo la fila B está en exceso, `caps.over_cap_outside_filter=1`.
  - **K6:** POBOX on en C1 y regla `{C1} except_between 1`. Un día con N1..N3 ya a 1 fila cada uno fuera de C1 y otro día vacío: POBOX no crea filas en nodos que están a tope. Llamada posicional `rpc_balance_city_v2(C1, d0, d1, true, NULL)` con un nodo a 2: termina sin error, `caps.plan_moved=0` y `plan_deferred=0`.
  - **K7:** regla cuyas únicas ciudades están inactivas → `caps.rules=0` y el resultado es igual al de sin reglas (mismo `movements_count`).
  - **K8:** mes: el único día con hueco cae en el mes siguiente → la fila se aparta (`deferred_samples.reason='daily_cap'`, `caps.plan_deferred=1`) y no se mueve de mes.
- [ ] **Step 2:** `bash supabase/tests/run_tests.sh lb2_caps` → FALLA.
- [ ] **Step 3:** Escribir la migración según el algoritmo.
- [ ] **Step 4:** `bash supabase/tests/run_tests.sh lb2_caps lb2_balance_city lb2_pobox lb2_pobox_product_shares lb2_pobox_dest_sin_panelista lb2_fence_pobox_replace ds_balance_defer ds_reintroduce pobox_receipt_after_absence ops_agent_fixes` → todo PASA.
- [ ] **Step 5:** `npm test -- migrationsSafeUpdate` → PASA (ningún UPDATE/DELETE sin WHERE).
- [ ] **Step 6: Commit** `feat(balanceo): el motor respeta los topes diarios por nodo y los filtros`.

---

### Task 4: Tipos, validación y hooks de reglas y productos (frontend)

**Files:**
- Create: `src/lib/balanceCaps.ts`
- Create: `src/lib/__tests__/balanceCaps.test.ts`
- Modify: `src/hooks/useBalancePolicies.ts`

**Interfaces:**
- Produces:
  - `export interface CapRule { id?: string; city_ids: string[]; mode: CityFilterMode; max_per_node_day: number }` (`CityFilterMode` de `src/lib/allocationPlanCalculator.ts`).
  - `export type CapRuleError = 'no_cities' | 'invalid_max'` y `export function validateCapRule(r: CapRule): CapRuleError | null`. `max` debe ser un entero ≥ 1.
  - `export interface BalanceFilter { cityIds: string[]; mode: CityFilterMode; productId: string | null }` y `export function filterToRpcParams(f: BalanceFilter | null): { p_city_filter_ids: string[] | null; p_city_filter_mode: CityFilterMode | null; p_product_id: string | null }` (cityIds vacío → ids y mode null).
  - `useBalancePolicies()` añade:
    - `capRules: CapRule[]` (vía `rpc_get_balance_cap_rules`);
    - `saveCapRules(rules: CapRule[]): Promise<{success:boolean; error?:string}>` (vía `rpc_set_balance_cap_rules`, y luego refetch);
    - `products: {id:string; code:string; description:string|null}[]`, ampliando el select de products de L55 con `code, description` y solo los usables.

- [ ] **Step 1: Tests en `balanceCaps.test.ts`:**
  - `validateCapRule({city_ids:[],mode:'only_between',max_per_node_day:1})==='no_cities'`.
  - Con `max 0` → `'invalid_max'`; con `1.5` → `'invalid_max'`; una regla válida → `null`.
  - `filterToRpcParams(null)` y `filterToRpcParams({cityIds:[],mode:'exclude',productId:null})` devuelven los 3 campos a null.
  - `filterToRpcParams({cityIds:['a'],mode:'except_between',productId:'p'})` → `{p_city_filter_ids:['a'],p_city_filter_mode:'except_between',p_product_id:'p'}`.
- [ ] **Step 2:** `npm test -- balanceCaps` → FALLA.
- [ ] **Step 3:** Implementar `balanceCaps.ts` y ampliar el hook.
- [ ] **Step 4:** `npm test -- balanceCaps` → PASA; `npx tsc --noEmit` → sin errores.
- [ ] **Step 5: Commit** `feat(balanceo): tipos y hook de reglas de tope y productos`.

---

### Task 5: `CitySelector` reutilizable

**Files:**
- Modify: `src/components/allocation-plans/CitySelector.tsx`
- Test: `src/components/allocation-plans/__tests__/` (los tests existentes, p. ej. `citySelection`)

**Interfaces:**
- Produces: props nuevas opcionales en `CitySelector`:
  - `keyPrefix?: string`, por defecto `'allocation_generator.city_filter.'`;
  - `radioName?: string`, por defecto `'city-filter-mode'`.
  - El componente usa `keyPrefix` en lugar de la constante `K`, y `radioName` en el `name` del radio (L168).
  - El generador no cambia nada: sin props nuevas se ve igual.
- [ ] **Step 1:** Añadir las 2 props con sus valores por defecto.
- [ ] **Step 2:** `npm test` → los tests existentes PASAN; `npx tsc --noEmit` → OK.
- [ ] **Step 3: Commit** `refactor(generador): CitySelector con prefijo de textos y nombre de radio configurables`.

---

### Task 6: Bloque "Daily caps per node" en Balancing policies

**Files:**
- Create: `src/components/NodeLoadBalancing/CapRulesSection.tsx`
- Modify: `src/components/NodeLoadBalancing/BalancePoliciesPanel.tsx` (renderizar debajo de `<PoboxProductShares>`, L176)
- Modify: `src/pages/NodeLoadBalancing.tsx` (pasar props desde `useBalancePolicies`, L103 y L558-574)
- Modify: `public/locales/{en,es,fr,ar,pt}.csv`
- Create: `src/lib/__tests__/balanceCapsI18n.test.ts` (patrón de `accessAdmin.test.ts:117-122`)

**Interfaces:**
- Consumes: `CapRule`, `validateCapRule`, `capRules`, `saveCapRules` (Task 4); `CitySelector` con `keyPrefix='lb2.caps.city_filter.'` y `radioName='lb2-cap-rule-mode'` (Task 5).
- Produces: `CapRulesSection({ rules, cities, regions, onSave, locked, readOnly })`.
  - Muestra una tabla con ciudades (2 nombres + "(+n)"), modo, máximo, editar y borrar, y un botón "Add rule".
  - El editor inline usa CitySelector + un input numérico. El guardado llama `onSave(listaCompleta)` y muestra el error traducido (`lb2.caps.error.<code>`).
  - Las ciudades y regiones vienen de la misma fuente que usa el generador (ciudades activas de la cuenta y `regions` `select('id, name')`). Se añade su carga a `useBalancePolicies` si la página no las tiene ya.
- Claves nuevas (las 5 CSV):
  - `lb2.caps.title` = "Daily caps per node", `lb2.caps.help`, `lb2.caps.add_rule`, `lb2.caps.col_cities`, `lb2.caps.col_mode`, `lb2.caps.col_max`, `lb2.caps.empty` = "No caps: nodes can send any number of test items per day.", `lb2.caps.save`, `lb2.caps.cancel`, `lb2.caps.delete_confirm`;
  - `lb2.caps.error.{no_cities,invalid_max,invalid_mode,city_not_in_account,invalid_rules}`;
  - y el juego completo `lb2.caps.city_filter.*`, con las mismas subclaves que usa CitySelector (ver Task 5) y textos de "regla" en lugar de "plan".
- [ ] **Step 1:** Test i18n: todas las claves anteriores existen en las 5 CSV → FALLA.
- [ ] **Step 2:** Añadir las claves a las 5 CSV (CRLF, comillas si hay comas). Implementar el componente y conectarlo, bloqueado con `locked`/`readOnly` como el resto del panel.
- [ ] **Step 3:** `npm test` → PASA; `npm run lint`; `npx tsc --noEmit`.
- [ ] **Step 4:** Verificación manual con `npm run dev` contra la BD local o sin aplicar. Si la RPC aún no está en vivo, el bloque muestra el error sin romper la página (mismo patrón tolerante que `rpc_get_pobox_product_shares`).
- [ ] **Step 5: Commit** `feat(balanceo): editor de reglas de tope diario en Balancing policies`.

---

### Task 7: Filtros en Filters, envío al motor, vista previa y vista día

**Files:**
- Modify: `src/pages/NodeLoadBalancing.tsx` (estado de filtros junto a startDate/endDate L57-58 y `applied` L75-87; bloque Filters L577-700)
- Modify: `src/hooks/useNodeLoadBalancing.ts` (firma L146, `fetchLoadData` L190-223, `callBalanceV2` L325-340, `listPendingCities` L350-359, dependencias L394; tipos `BalanceResult` L126 y `BalanceWarning` L77)
- Modify: `src/components/NodeLoadBalancing/BalancePreviewModal.tsx` (bloque caps junto a pobox L207-210 y columnas en la tabla de todas las ciudades L300-335)
- Modify: la vista día (componente que pinta `dayData`; mismo sitio que el 0 rojo POBOX de `f47e6bb`)
- Modify: `public/locales/*.csv`, `src/lib/__tests__/balanceCapsI18n.test.ts`

**Interfaces:**
- Consumes: `BalanceFilter`, `filterToRpcParams`, `products` (Task 4); RPCs de las Tasks 2 y 3.
- Produces:
  - `useNodeLoadBalancing(accountId, startDate, endDate, referenceLoad, deviationPercent, fenceUntil, filter: BalanceFilter | null = null)`.
  - Cada RPC recibe `...filterToRpcParams(filter)`; `callBalanceV2` además `p_enforce_caps: true`.
  - `BalanceResult.caps?: { rules:number; pobox_cancelled:number; plan_moved:number; plan_deferred:number; over_cap_unfixable:number; over_cap_outside_filter:number }`.
  - Las filas de `dayData` llevan `over_cap: boolean`.
  - El filtro forma parte de `applied`: solo se consulta al aplicar, como las fechas.
- UI:
  - En Filters: `CitySelector` (`keyPrefix='lb2.filter.city_filter.'`, `radioName='lb2-filter-mode'`) y un select de producto ("All products" + `code — description`).
  - Banner `lb2.filter.active_summary` ("Filter active: {mode}, {count} cities, product {product}") visible sobre las tarjetas cuando hay filtro.
  - Vista previa: sección "Daily caps" con las 5 cifras cuando `caps.rules > 0`. Los warnings nuevos `over_cap_unfixable` / `over_cap_outside_filter` se traducen como los existentes (`lb2.warning.<code>`).
  - Vista día: una celda con `over_cap` se pinta con borde rojo y title `lb2.caps.over_cap_cell`.
- [ ] **Step 1:** Ampliar el test i18n con las claves nuevas: `lb2.filter.*` (product_label, all_products, active_summary y el juego `lb2.filter.city_filter.*`), `lb2.caps.preview_title`, `lb2.caps.preview.{pobox_cancelled,plan_moved,plan_deferred,over_cap_unfixable,over_cap_outside_filter}`, `lb2.warning.over_cap_unfixable`, `lb2.warning.over_cap_outside_filter`, `lb2.caps.over_cap_cell` → FALLA.
- [ ] **Step 2:** Implementar las claves, el estado, el cableado del hook, la vista previa y la vista día.
- [ ] **Step 3:** `npm test`, `npm run lint`, `npm run build` → PASAN.
- [ ] **Step 4:** Verificación manual con `npm run dev`:
  - Sin filtro, todo se ve igual que antes.
  - Con producto, las tarjetas y "Balance all" solo recorren lo filtrado y el banner se ve.
- [ ] **Step 5: Commit** `feat(balanceo): filtros de ciudades y producto, avisos de tope en vista previa y vista día`.

---

### Task 8: Manual, verificación completa y despliegue de migraciones

**Files:**
- Modify: el manual de balanceo del Centro de ayuda (ficheros tocados por `bab5087` y `fc50edc`, en los 5 idiomas): sección "Daily caps per node" + "Filters", con el ejemplo de Kenya.

- [ ] **Step 1:** Actualizar el manual. Commit `docs(help): topes diarios por nodo y filtros del balanceo`.
- [ ] **Step 2:** Verificación completa:
  - `bash supabase/tests/run_tests.sh` (todos) → PASA;
  - `npm test`, `npm run lint`, `npm run build` → PASAN.
- [ ] **Step 3: Comprobar las huellas en vivo (solo lectura).** Leer de `sehbnpgzqljrsqimwyuz` (Management API o CLI) el md5 de `rpc_balance_city_v2(uuid,date,date,boolean,date)` y los cuerpos vivos de las 3 RPCs de lectura. Si difieren del repo, PARAR e informar al usuario.
- [ ] **Step 4: PEDIR CONFIRMACIÓN EXPLÍCITA AL USUARIO**, nombrando `onems-dev` / `sehbnpgzqljrsqimwyuz` y las 3 migraciones. Solo con su sí, aplicarlas en orden (`20261218120000`, `…120100`, `…120200`).
- [ ] **Step 5:** Tras aplicarlas, en vivo y solo lectura, comprobar:
  - `rpc_get_balance_cap_rules` devuelve `[]` para Kenya;
  - una vista previa (`p_apply_changes=false`) de una ciudad de Kenya devuelve `caps.rules=0` y el mismo `movements_count` que antes.
- [ ] **Step 6:** Push de la rama y PR a `develop`, solo si el usuario lo pide.
