# Estudio del allocation plan en PDF — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Botón «Estudio del plan (PDF)» en Allocation Plans que pide al agente del Hetzner un estudio de los envíos filtrados y devuelve un PDF en el idioma del usuario, guardado y visible para la cuenta.

**Architecture:** La web encola una petición (`plan_study_request`) con los ids filtrados. El agente (cola en el bot del Hetzner, junto a la de «Analizar») reclama la petición, pide las agregaciones a la base (`ops_study_data`), aplica reglas fijas, pide la redacción a Sonnet 5.5 (nombres sustituidos por códigos), monta HTML con SVG y lo pasa a PDF con WeasyPrint, y lo guarda con `ops_study_finish`. La web consulta el estado, descarga el PDF y lista los estudios de la cuenta.

**Tech Stack:** Postgres/Supabase (plpgsql, RLS), React 18 + TS + vitest, Python 3.14 + anthropic + pydantic + WeasyPrint + pytest.

**Spec:** `docs/superpowers/specs/2026-12-15-estudio-allocation-plan-pdf-design.md`

## Global Constraints

- Base única `onems-dev` (`sehbnpgzqljrsqimwyuz`): la migración se aplica **solo tras confirmación explícita de Ignacio**; forward-only, timestamp `20261215120000`.
- Funciones nuevas: `REVOKE ALL … FROM PUBLIC, anon, authenticated`; `GRANT EXECUTE` a `authenticated` las de la web y a `anon` solo las `ops_study_*` (agente, protegidas por `ops_test._check(p_token)`). Comprobar `proacl` tras aplicar.
- Toda RPC de la web: `assert_same_account(account)` + `require_access(account, 'view', 'allocation_plans')`.
- Idiomas: `en`, `es`, `fr`, `pt`, `ar` (árabe `dir="rtl"`).
- Máximo **20 000** ids por petición; caducidad **10 min** (`agent_timeout`); retención **90 días** (fallidas 30).
- Modelo `models.plan_study: claude-sonnet-5-5`; gasto con `account=<nombre cuenta>`, `actor="onems"`; tope `case.manager_monthly_cap_usd` (compartido). Tope alcanzado o IA fallida dos veces ⇒ PDF sin texto de IA con aviso en portada (nunca error).
- A la IA nunca llegan nombres de panelista: solo ciudad y `panelist_code`.
- Guía de lectura y rótulos: texto fijo en `study_i18n.py`, nunca generado.
- ONEMS: textos UI en los 5 `public/locales/*.csv` (CRLF). `npm run lint`, `npm run build`, `npx vitest run` en verde.
- Agente: trabajar en un worktree nuevo `panelist_n8n_wt_study` desde `origin/main` (el checkout principal tiene trabajo sin commit). Desplegar copiando solo los ficheros cambiados (nunca `deploy.ps1`).
- No commitear secretos; no push ni PR sin que Ignacio lo pida.

## Review Focus

1. Superadmin sin cuenta elegida o filtro que mezcla cuentas ⇒ botón deshabilitado y la RPC rechaza ids de otra cuenta (test SQL en Task 1).
2. Filtro con 0 envíos o con >20 000 ⇒ botón deshabilitado / error traducido `too_many`, no petición colgada (Task 1 y Task 3).
3. Datos sin recepciones ni one_db (plan recién aplicado) ⇒ las secciones de tránsito dicen «aún sin datos», sin dividir por cero (Task 5, Task 7).
4. Árabe: el PDF sale en RTL con glifos árabes legibles, cifras en dígitos occidentales (Task 7).
5. Dos usuarios piden a la vez el mismo estudio / doble clic ⇒ una sola petición viva por usuario y cuenta (Task 1).

---

## Contrato de datos `ops_study_data` (Task 1 lo produce, Tasks 5-7 lo consumen)

```json
{
  "account": {"name": "Kenya", "timezone": "Africa/Nairobi"}, "lang": "es", "today": "2026-12-15",
  "filters": [{"name": "Plan", "value": "ORDINARY LETTERS 24 HOURS"}],
  "period": {"from": "2026-12-07", "to": "2027-03-31"},
  "totals": {"rows": 2913, "active": 2882, "cancelled": 31, "pobox": 413},
  "plans": [{"plan": "…", "status": "active", "product": "…", "product_status": "active", "std_hours": 96,
             "target": 2000, "plan_rows": 2000, "pobox_rows": 330, "active": 2307, "cancelled": 23}],
  "empty_active_plans": [{"plan": "…", "product": "…"}],
  "weekday": [{"dow": 1, "shipments": 987, "days": 17}],
  "weekly": [{"week": "2026-12-07", "shipments": 25}],
  "cities": [{"city": "Bungoma", "region": "Western", "class": "C", "panelist_code": "PAN-KEN-010",
              "panelist_name": "…", "orig_plan": 142, "orig_pobox": 0, "dest": 132, "load": 274}],
  "regions": [{"origin_region": "Coast", "dest_region": "Western", "plan": "…", "shipments": 40}],
  "pairs": [{"plan": "…", "origin": "JKIA", "destination": "Embu", "shipments": 71}],
  "execution": [{"status": "sent", "n": 158}],
  "transit": [{"plan": "…", "std_hours": 24, "received": 3, "median_business_hours": 119, "on_time_pct": 0}],
  "overdue_in_transit": [{"plan": "…", "n": 76}],
  "cancellations": [{"reason": "none", "n": 17}],
  "reassignments": [{"reason": "rebalancing", "n": 189}],
  "holidays": {"configured": 0, "hits": [{"date": "2026-12-25", "reason": "…", "n": 26}]},
  "weekend": [{"date": "2026-12-12", "n": 29}],
  "masters": {"duplicate_panelists": [{"name": "…", "codes": ["PAN-KEN-032", "PAN-KEN-062"]}],
              "trailing_spaces": [{"entity": "carrier", "value": "KENYA POST "}],
              "active_cities_without_node": ["Lamu"], "inactive_cities_with_node": ["Busia"],
              "nodes_without_panelist": []}
}
```
Todas las agregaciones excluyen `cancelled` salvo `totals.cancelled`, `plans[].cancelled`, `execution` y `cancellations`. `execution`/`overdue_in_transit` solo con `fecha_programada <= today` (zona de la cuenta). `transit` sale de `one_db` (`allocation_detail_id`, `measured_business_hours`, `on_time_delivery`). `empty_active_plans` es de toda la cuenta. `masters` de toda la cuenta.

---

### Task 1: Migración — tabla, RPC de la web y del agente

**Files:**
- Create: `supabase/migrations/20261215120000_plan_study.sql`
- Create: `supabase/tests/plan_study_test.sql`

**Interfaces:**
- Produces (web, `authenticated`): `request_plan_study(p_account uuid, p_detail_ids uuid[], p_filters jsonb, p_lang text) returns uuid`; `plan_study_status(p_request_id uuid) returns jsonb {status, error}`; `plan_study_pdf(p_request_id uuid) returns text` (base64); `list_plan_studies(p_account uuid) returns table(id uuid, created_at timestamptz, requested_by_email text, lang text, filters jsonb, n_details int, status text, error text, finished_at timestamptz)`.
- Produces (agente, `anon` + token): `ops_study_claim(p_token text) returns jsonb {request_id, account, lang}` o `{}`; `ops_study_data(p_token text, p_request_id uuid) returns jsonb` (contrato de arriba); `ops_study_finish(p_token text, p_request_id uuid, p_pdf_base64 text, p_cost_usd numeric, p_error text) returns void`.
- Errores con prefijo `plan_study:` (`too_many`, `other_account`, `bad_lang`, `no_details`).

- [ ] **Step 1: Escribir `supabase/tests/plan_study_test.sql`** (sobre el baseline local con el shim) con aserciones `DO $$ … ASSERT … $$`: ids de dos cuentas ⇒ excepción `plan_study: other_account`; 20 001 ids ⇒ `too_many`; `p_lang='de'` ⇒ `bad_lang`; dos llamadas seguidas del mismo usuario ⇒ mismo uuid; `list_plan_studies` no expone `pdf` ni `detail_ids`; `plan_study_pdf` de una petición `running` ⇒ null; `ops_study_claim` con token malo ⇒ excepción; `ops_study_finish` dos veces ⇒ la segunda no cambia nada; petición de 11 min ⇒ `plan_study_status` devuelve `failed/agent_timeout`.
- [ ] **Step 2: Ejecutar** `powershell supabase/tests/replay_baseline.ps1` + el test ⇒ FALLA (funciones no existen).
- [ ] **Step 3: Escribir la migración**: tabla `plan_study_request(id, account_id, requested_by, lang, filters, detail_ids uuid[], status, error, pdf bytea, cost_usd numeric, created_at, started_at, finished_at)` con CHECK de `status` y `lang`, índice de cola `WHERE status='queued'`, RLS activada sin grants directos; las 7 funciones siguiendo `20261110121000_ops_case_analysis.sql` (claim con `FOR UPDATE SKIP LOCKED`, caducidad 10 min, limpieza 90/30 días dentro de `ops_study_claim`); `ops_study_data` construye el contrato con CTEs sobre `allocation_plan_details d WHERE d.id = ANY(r.detail_ids) AND d.account_id = r.account_id`; grants del §Global Constraints.
- [ ] **Step 4: Ejecutar el replay + test** ⇒ todas las aserciones pasan; además `select ops_study_data(...)` sobre datos de ejemplo devuelve todas las claves del contrato.
- [ ] **Step 5: Commit** `feat(plan-study): cola y datos del estudio del allocation plan (BD)`.

### Task 2: Hook `usePlanStudy`

**Files:**
- Create: `src/lib/hooks/usePlanStudy.ts`
- Test: `src/lib/hooks/__tests__/usePlanStudy.test.ts`

**Interfaces:**
- Consumes: RPCs de Task 1.
- Produces: `usePlanStudy(accountId: string | null) => { state: 'idle'|'running'|'done'|'failed', error: string | null, start(ids: string[], filters: {name: string, value: string}[], lang: string): Promise<void>, download(id: string, fileName: string): Promise<void>, studies: PlanStudyRow[], refresh(): Promise<void> }` y `type PlanStudyRow` con las columnas de `list_plan_studies`.

- [ ] **Step 1: Tests** (supabase mockeado con `vi.mock('@/lib/supabase')`): `start` llama a `request_plan_study` con los argumentos exactos; con estado `done` en el sondeo llama a `download` y a `refresh`; error `plan_study: too_many` ⇒ `error === 'too_many'`; tres fallos de red seguidos ⇒ `failed`; `accountId` null ⇒ `start` no llama a nada.
- [ ] **Step 2: `npx vitest run src/lib/hooks/__tests__/usePlanStudy.test.ts`** ⇒ FALLA.
- [ ] **Step 3: Implementar** copiando el sondeo de `useCaseAnalysis.ts` (5 s, tolera 2 errores); `download` decodifica base64 a `Blob('application/pdf')` y dispara la descarga con un `<a>` temporal.
- [ ] **Step 4: Ejecutar** ⇒ PASA.
- [ ] **Step 5: Commit** `feat(plan-study): hook usePlanStudy`.

### Task 3: Botón, lista «Estudios generados» y textos

**Files:**
- Create: `src/components/allocation-plans/PlanStudyButton.tsx`
- Modify: `src/pages/AllocationPlans.tsx` (bloque `header`, ~línea 642: el `div` externo pasa a tener el botón a la derecha)
- Modify: `public/locales/{en,es,fr,pt,ar}.csv`

**Interfaces:**
- Consumes: `usePlanStudy` (Task 2); `filteredDetails` de `AllocationPlans.tsx` (lista ya filtrada que usa el CSV); `useEffectiveAccountId()`; `locale` de `LocaleContext`.
- Produces: `<PlanStudyButton accountId={string|null} details={{id: string, account_id: string}[]} filterLabels={{name,value}[]} />`.

- [ ] **Step 1: Test** `src/components/allocation-plans/__tests__/PlanStudyButton.test.tsx`: deshabilitado con 0 detalles, con >20 000 y con detalles de dos `account_id`; habilitado y al pulsar llama a `start` con los ids; en `running` muestra `allocation_plans.study_running`.
- [ ] **Step 2: Ejecutar** ⇒ FALLA.
- [ ] **Step 3: Implementar** el botón (icono `FileText`, `allocation_plans.study_button`) y un desplegable `allocation_plans.study_list` con fecha, quién, filtros, idioma, estado y descarga. Visible solo si el usuario tiene `view` en `allocation_plans` (mismo control de derechos que usa la página). `filterLabels` se arma en la página con los nombres visibles de los filtros activos. Claves nuevas (5 idiomas): `study_button`, `study_running`, `study_list`, `study_empty`, `study_error_too_many`, `study_error_timeout`, `study_error_generic`, `study_disabled_mixed`, `study_col_date`, `study_col_by`, `study_col_filters`, `study_col_lang`, `study_col_status`, `study_download`.
- [ ] **Step 4: Ejecutar** `npx vitest run` (incluido `accessAdmin.test.ts` con CSV en CRLF), `npm run lint`, `npm run build` ⇒ todo en verde.
- [ ] **Step 5: Commit** `feat(plan-study): botón y lista de estudios en Allocation Plans`.

### Task 4: Cliente del agente `StudyClient`

**Files (worktree `panelist_n8n_wt_study`, carpeta `ops-agent/`):**
- Create: `src/ops_agent/study_client.py`
- Test: `tests/test_study_client.py`

**Interfaces:**
- Produces: `class StudyError(ReportError)`; `class StudyClient(_Rpc)` con `claim() -> dict | None`, `data(request_id: str) -> dict`, `finish(request_id: str, pdf: bytes | None, cost_usd: float, error: str | None) -> None` (codifica base64), prefijo de error `plan_study:`.

- [ ] **Step 1: Tests** con el transporte falso de `tests/test_case_client.py`: `claim` con `{}` ⇒ None; `data` que no es objeto ⇒ `StudyError`; `finish` envía `p_pdf_base64` = base64 de los bytes y `p_cost_usd`.
- [ ] **Step 2: `uv run pytest tests/test_study_client.py`** ⇒ FALLA.
- [ ] **Step 3: Implementar** como `CaseClient`.
- [ ] **Step 4: Ejecutar** ⇒ PASA.
- [ ] **Step 5: Commit** `feat(plan-study): cliente de la cola de estudios`.

### Task 5: Reglas fijas `study_rules.py`

**Files:**
- Create: `src/ops_agent/study_rules.py`
- Create: `tests/fixtures/study_kenya.json` (datos del 15/12 con el contrato; nombres ficticios)
- Test: `tests/test_study_rules.py`
- Modify: `playbook/config.yaml` (bloque `study:`)

**Interfaces:**
- Produces: `@dataclass Finding(rule: str, severity: Literal['high','medium','info'], facts: dict, annex: bool = False)`; `evaluate(data: dict, cfg: dict) -> list[Finding]` donde `cfg = study_cfg(settings, account)` mezcla `study.defaults` con `study.accounts.<cuenta>`.
- Reglas (id → dispara cuando): `empty_active_plan` (hay `empty_active_plans`); `plan_hours_mismatch` (número de horas en el nombre ≠ `std_hours`); `weekend` (`weekend` no vacío); `holiday` (`holidays.hits`); `no_holidays` (`holidays.configured == 0`); `weekday_peak` (un día > `weekday_peak_ratio`=1.5 × media de los demás laborables); `region_missing` (un plan con ≥3 regiones no incluye una región que sí está en otro plan); `pair_concentration` (par > `pair_concentration_ratio`=2.0 × media de su plan); `load_imbalance` (max/min de `cities.load` > `load_ratio`=1.3); `few_per_pair` (media por par < `min_per_pair`=6); `low_receipt` (en un plan, recibidos/(recibidos+atrasados) < `low_receipt_pct`=50 %); `cancel_no_reason` (`cancellations` con `none`); `masters` (cualquier lista de `masters` no vacía; `annex=True`).

- [ ] **Step 1: Tests**: con el fixture de Kenya salen exactamente `empty_active_plan`, `plan_hours_mismatch`, `weekend`, `no_holidays`, `weekday_peak`, `region_missing` (Nairobi en 96 h), `pair_concentration` (JKIA→Embu), `load_imbalance`, `few_per_pair`, `low_receipt`, `cancel_no_reason`, `masters`; con `study.accounts.Kenya.load_ratio: 2` no sale `load_imbalance`; datos sin `transit` ni `execution` no lanzan excepción.
- [ ] **Step 2: Ejecutar** ⇒ FALLA. **Step 3: Implementar.** **Step 4: Ejecutar** ⇒ PASA.
- [ ] **Step 5: Commit** `feat(plan-study): reglas fijas del estudio`.

### Task 6: Redacción con IA `study_ai.py` + playbook

**Files:**
- Create: `src/ops_agent/study_ai.py`, `playbook/estudio-allocation-plan.md`
- Modify: `src/ops_agent/llm.py` (`parse` acepta `system: str | list[dict]` para pasar bloques con `cache_control`), `playbook/config.yaml` (`models.plan_study: claude-sonnet-5-5`, precio ya existe)
- Test: `tests/test_study_ai.py`

**Interfaces:**
- Consumes: `Finding` (Task 5); `LLM.parse`; `_charge`-equivalente para gasto.
- Produces: `class StudyText(BaseModel)`: `summary: str`, `findings: list[FindingText]` (`rule, title, explanation, recommendation`), `extra: list[ExtraText]` (`title, explanation, recommendation`); `write_study(llm, settings, store, data, findings, now, account) -> tuple[StudyText | None, float, str | None]` (texto o None, coste USD, motivo de no-IA: `account_cap` | `ai_failed` | None); `mask_names(data) -> dict` (quita `panelist_name`).

- [ ] **Step 1: Tests** con LLM falso: el `user` enviado no contiene ningún `panelist_name` del fixture; `system` es una lista con `cache_control` en el bloque del playbook; texto con un número que no está en los datos ⇒ reintento; dos veces mal ⇒ `(None, coste, 'ai_failed')`; tope alcanzado ⇒ `(None, 0, 'account_cap')` sin llamar al LLM; gasto anotado con `actor="onems"`.
- [ ] **Step 2: Ejecutar** ⇒ FALLA.
- [ ] **Step 3: Implementar**; el playbook (en español, Ignacio lo revisa) describe el lector (gestor de cuenta sin conocimientos internos), tono llano, una recomendación accionable por regla, prohibido inventar cifras, idioma de salida = `lang`.
- [ ] **Step 4: Ejecutar** ⇒ PASA. **Step 5: Commit** `feat(plan-study): redacción con IA y playbook`.

### Task 7: Textos fijos, HTML y PDF

**Files:**
- Create: `src/ops_agent/study_i18n.py`, `src/ops_agent/study_render.py`, `src/ops_agent/study_pdf.py`
- Modify: `pyproject.toml` / `uv.lock` (`weasyprint`)
- Test: `tests/test_study_render.py`

**Interfaces:**
- Produces: `TEXTS: dict[lang, dict[key, str]]` (rótulos, título/recomendación por defecto de cada regla con `{placeholders}`, aviso sin IA, **guía de lectura** completa); `render_html(data: dict, findings: list[Finding], text: StudyText | None, no_ai_reason: str | None, lang: str) -> str`; `to_pdf(html: str) -> bytes`.
- Secciones en este orden: portada (cuenta, fecha, filtros, aviso sin IA si aplica), resumen, planes y productos, volúmenes y equilibrio (día de la semana, semanas, carga por ciudad con nombre y código del panelista, pares, regiones), ejecución y tiempos, incongruencias con «Qué hacer», guía de lectura, anexo «Para el gestor de la cuenta» (maestros). Pie: «Cifras calculadas por ONEMS; textos redactados por IA».

- [ ] **Step 1: Tests**: las 5 lenguas tienen las mismas claves; `render_html(..., lang='ar')` tiene `dir="rtl"`; sin texto de IA aparece el aviso y los textos por defecto de cada regla; con `transit` vacío aparece `TEXTS[lang]['no_transit_yet']`; los nombres de panelista sí aparecen en el HTML; `to_pdf` devuelve bytes que empiezan por `%PDF`.
- [ ] **Step 2: Ejecutar** ⇒ FALLA. **Step 3: Implementar** (gráficos SVG de barras horizontales generados en Python, estilo del artifact de Kenya). **Step 4: Ejecutar** ⇒ PASA.
- [ ] **Step 5: Commit** `feat(plan-study): textos fijos, HTML y PDF`.

### Task 8: Worker y arranque

**Files:**
- Create: `src/ops_agent/study_worker.py`
- Modify: `src/ops_agent/telegram_io.py` (`start_queue`: lanzar también `study_queue_loop` si `ctx.study_client`), el contexto del bot (crear `StudyClient` con la misma URL/anon/token que `CaseClient`)
- Test: `tests/test_study_worker.py`

**Interfaces:**
- Consumes: Tasks 4-7.
- Produces: `async process_one(ctx) -> bool`; `async study_queue_loop(ctx, interval: float) -> None`.

- [ ] **Step 1: Tests**: cola vacía ⇒ False; petición normal ⇒ `finish` con PDF y coste; IA falla ⇒ `finish` con PDF y sin error; excepción en `data` ⇒ `finish(error='error interno del agente')`; el bucle no muere por una excepción.
- [ ] **Step 2: Ejecutar** ⇒ FALLA. **Step 3: Implementar** (calcado de `case_worker.py`). **Step 4: `uv run pytest`** completo ⇒ PASA.
- [ ] **Step 5: Commit** `feat(plan-study): cola del estudio en el agente`.

### Task 9: Despliegue y prueba real

- [ ] **Step 1:** Pedir a Ignacio confirmación para aplicar `20261215120000_plan_study.sql` en **onems-dev `sehbnpgzqljrsqimwyuz`**; aplicar; comprobar `proacl` (sin `anon` en las de la web).
- [ ] **Step 2:** Servidor: backup de los ficheros a tocar; instalar `weasyprint` en `/opt/onems-ops-agent/.venv` (y `fonts-noto-core` si el árabe sale mal); copiar solo los ficheros nuevos/cambiados (Tasks 4-8 + `playbook/`), sin tocar los 3 ficheros WIP del servidor; reiniciar `onems-ops-agent-bot`; ver el log.
- [ ] **Step 3:** Prueba con Kenya (filtro plan 96 h) en `es` y `ar` desde onem-dev (rama en `develop` vía PR, con permiso de Ignacio): PDF descargado, aparece en «Estudios generados», coste anotado ≈0,10 $.
- [ ] **Step 4:** Avisar a Ignacio de qué verán Kenya/Senegal antes de cualquier PR a `main`.
