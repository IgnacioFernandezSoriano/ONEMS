# Estudio del allocation plan en PDF (botón + agente) — diseño

Fecha: 2026-12-15 · Estado: borrador para aprobación de Ignacio

## 1. Qué y por qué

En **Allocation Plans** se añade un botón **«Estudio del plan (PDF)»** a la derecha del título. Al pulsarlo, el
agente de operaciones (Hetzner) estudia **los envíos que la pantalla tiene filtrados en ese momento** y devuelve
un **PDF en el idioma del usuario** (en/es/fr/pt/ar) con:

1. Resumen en dos o tres frases.
2. Planes y productos (objetivo, envíos del plan, POBOX, activos, cancelados).
3. Volúmenes y equilibrio: por día de la semana, por semana, carga por ciudad/panelista, pares origen→destino,
   flujos entre regiones.
4. Ejecución hasta hoy (enviados, recibidos, cancelados, en tránsito antiguo, tiempos frente al estándar).
5. **Incongruencias y cosas raras**, cada una con su **recomendación de qué hacer**.
6. **Guía de lectura** (última página): qué mide cada apartado, cómo se calcula y qué es normal o señal de alarma.

El modelo es el estudio de Kenya del 15/12/2026 (artifact «Kenya — estudio del allocation plan»).

**Por qué:** el gestor de la cuenta (y quien él quiera, también regulador u operador) necesita revisar un plan
antes y durante su ejecución sin saber SQL. Las recomendaciones salen de un **playbook** del agente, como en los
demás agentes del Hetzner, para que las reglas se afinen en un solo sitio.

**Lectores del PDF (decisión de Ignacio, 15/12):** las personas con acceso a la vista Allocation Plans de esa
cuenta. El informe queda guardado y lo pueden abrir todas ellas, con la política RLS por cuenta. Como ya ven a
los panelistas en la pantalla, el PDF **sí lleva nombres** de panelista (no direcciones ni teléfonos). Lenguaje
llano, sin nombres internos (`generation_source`, `pobox compensation`…).

## 2. Objetivos, no-objetivos, anti-objetivos

**Objetivos**
- Un clic, ~1 minuto, PDF descargado; cubre exactamente lo filtrado.
- Cifras siempre calculadas por código (SQL), nunca inventadas por la IA.
- La IA solo redacta: resumen, lectura de las incongruencias y recomendaciones, en el idioma del usuario.
- Coste ~0,10 $ por informe (Sonnet 5.5).

**No-objetivos (por ahora)**
- No envía el PDF por correo ni Telegram (el diseño lo deja fácil para después).
- No aplica arreglos (no toca planes ni envíos): solo recomienda.
- No cubre planes de Carrier Link.

**Anti-objetivos (sería un fracaso aunque funcione)**
- Que el PDF muestre una cifra que no sale de los datos.
- Que se mezclen cuentas o que alguien descargue el PDF de otra cuenta.
- Que los nombres de los panelistas lleguen a la IA (Anthropic): a la IA solo le llegan ciudades y códigos
  (`PAN-KEN-032`); el nombre lo pone el código al montar el PDF.
- Que la guía de lectura cambie de un informe a otro o se traduzca mal: es texto fijo revisado.

## 3. Restricciones

- Una sola base (`onems-dev`, `sehbnpgzqljrsqimwyuz`) para prod y dev: migración forward-only, aplicar solo con
  confirmación de Ignacio. Funciones nuevas: revocar `anon` salvo las del agente (que usan anon + token).
- Aislamiento por `account_id`: todas las RPC comprueban la cuenta (`assert_same_account`) y el derecho
  (`require_access(account, 'view', 'allocation_plans')`).
- Agente en Hetzner: no desplegar la carpeta entera (hay ficheros del servidor más nuevos que `main`); copiar solo
  los ficheros cambiados. Servicio `onems-ops-agent-bot` (el bot del propietario, `ops-agent bot`, que tiene `OPS_TEST_TOKEN` y ya corre la cola
  de «Analizar»); no `onems-ops-agent-managerbot`, que por diseño nunca tiene ese token.
- Tope de gasto: el mismo de «Analizar», `case.manager_monthly_cap_usd` = 5 $/mes por cuenta.
- Textos de la web en los 5 CSV `public/locales/*.csv` (CRLF).
- Prod y dev comparten base: el botón llega a Kenya/Senegal solo cuando se lleve `develop` → `main`, tras avisar.

## 4. Enfoques considerados

- **A. Todo en el agente (ELEGIDO por Ignacio, 15/12):** cola en BD → el agente calcula cifras, pide la lectura
  a la IA, monta HTML y lo convierte a PDF en el servidor (WeasyPrint; el servidor ya tiene pango y DejaVu).
  Un solo sitio para reglas y diseño; reutilizable para correo/Telegram.
- **B. El agente devuelve texto y la web monta el PDF:** mismo coste de IA, pero librería de PDF en la web (peso
  para todos, árabe difícil) y diseño partido en dos sitios. Descartado.
- **C. La web llama a la IA directamente (edge function):** se salta playbook y control de gasto. Descartado.

## 5. Cómo funciona (decidido)

### 5.1 Web (ONEMS)
- Botón a la derecha del `<h1>` de `src/pages/AllocationPlans.tsx`, icono `FileText`, texto «Estudio del plan
  (PDF)». Visible si el usuario tiene `view` en `allocation_plans` para la cuenta vista. Deshabilitado si hay
  0 envíos filtrados o si los filtrados son de más de una cuenta (superadmin sin cuenta elegida).
- Al pulsar: llama a `request_plan_study(p_account, p_detail_ids, p_filters, p_lang)` con **los ids de los envíos
  filtrados** (la pantalla filtra en el navegador; así el informe ve lo mismo) + las etiquetas legibles de los
  filtros activos (para la portada) + el idioma de la interfaz.
- El botón pasa a «Generando… (≈1 min)» y consulta `plan_study_status` cada 5 s (mismo patrón que
  `useCaseAnalysis`). Al terminar descarga el PDF con `plan_study_pdf(id)` (base64) y lo guarda como
  `estudio-<cuenta>-<fecha>.pdf`. Errores traducidos: tope de gasto, tiempo agotado, demasiados envíos, error.
- Junto al botón, un desplegable **«Estudios generados»** lista los informes de la cuenta (fecha, quién lo pidió,
  resumen de filtros, idioma, estado) y permite descargar cualquiera. Lo ven todos los que tienen `view` en
  Allocation Plans de esa cuenta (RLS por `account_id` + `require_access`).
- Hook nuevo `src/lib/hooks/usePlanStudy.ts`; claves i18n nuevas `allocation_plans.study_*` en los 5 CSV.

### 5.2 Base de datos (migración nueva)
- Tabla `public.plan_study_request(id, account_id, requested_by, lang, filters jsonb, detail_ids uuid[],
  status queued|running|done|failed, error, pdf bytea, cost_usd numeric, created_at, started_at, finished_at)`.
  RLS activada por `account_id` (lectura de la lista: superadmin o misma cuenta con `view` en `allocation_plans`;
  sin columnas `pdf` ni `detail_ids` en la lista); el PDF solo por RPC.
- `list_plan_studies(p_account)` → los informes de la cuenta (sin el PDF).
- `request_plan_study`: valida idioma, cuenta, derecho, que **todos** los ids sean de esa cuenta, máximo 20 000
  ids; si el mismo usuario tiene una petición viva (<10 min) devuelve esa.
- `plan_study_status(id)` → `{status, error}`; caduca a los 10 min (`agent_timeout`).
- `plan_study_pdf(id)` → PDF en base64, solo si `done`, misma comprobación de cuenta y derecho.
- Agente (anon + token, como `ops_case_*`): `ops_study_claim(token)`, `ops_study_data(token, id)` (todas las
  agregaciones en SQL sobre los ids de la petición: planes, día de la semana, semanas, carga por ciudad, matriz
  de regiones, estadística de pares, ejecución, tiempos frente al estándar, cancelaciones y motivos,
  reasignaciones, festivos de `non_working_days` y si la cuenta no tiene ninguno cargado, maestros: panelistas
  duplicados, nombres con espacios al final, ciudades activas sin nodo, inactivas con nodo, nodos sin
  panelista) y `ops_study_finish(token, id, pdf_base64, cost_usd, error)`.
- Retención: los informes se borran a los **90 días** (los fallidos a los 30).

### 5.3 Agente (panelist_n8n/ops-agent)
- `study_worker.py`: segundo bucle en el mismo proceso que la cola de «Analizar» (intervalo
  `case.queue_interval_s`). Pasos: reclamar → tope de gasto de la cuenta → `ops_study_data` →
  **reglas fijas** (`study_rules.py`) que marcan las incongruencias con sus cifras → IA (con nombres sustituidos por códigos) →
  HTML (con nombres) → PDF → `finish`. Los avisos de maestros van en un anexo final «Para el gestor de la cuenta».
- **Reglas fijas** (umbrales en `playbook/config.yaml` → `study:`): plan activo sin envíos; nombre del plan con
  horas distintas a las del producto; envíos en fin de semana; envíos en festivo; cuenta sin festivos cargados;
  un día de la semana > 1,5× la media de los demás; región que falta en un plan que cubre las demás; par que
  concentra > 2× la media; carga máx./mín. entre panelistas > 1,3; pocos envíos por par (< 6 en el periodo);
  recibidos < X % de lo enviado hace más del estándar; cancelados sin motivo; maestros (lista del §5.2).
- **IA** (`models.plan_study: claude-sonnet-5-5`): recibe el resumen de cifras + las incongruencias detectadas +
  el playbook `playbook/estudio-allocation-plan.md`; devuelve JSON estructurado (resumen; por incongruencia:
  título, explicación, recomendación, gravedad; observaciones extra que vea en las cifras). Instrucción: solo
  usar números del resumen. El agente comprueba que cada número del texto existe en los datos y, si no, lo
  descarta y repite una vez.
- **Caché:** el playbook y las instrucciones fijas van primero con `cache_control` (caché de Anthropic); la
  **guía de lectura** y todos los rótulos son **texto fijo** en `study_i18n.py`, traducido y revisado una vez en
  los 5 idiomas: nunca los escribe la IA ni se pagan.
- **PDF:** HTML con gráficos SVG generados en Python (barras horizontales, como el artifact) → WeasyPrint.
  Árabe en `dir="rtl"`. Pie con fecha, cuenta y «cifras calculadas por ONEMS; textos redactados por IA».
- Gasto anotado con `account` = la cuenta y `actor` = «onems», como «Analizar».

## 6. Decisiones que he tomado yo (Ignacio puede cambiarlas)

1. **Tope compartido** con «Analizar» (5 $/mes por cuenta). Más simple; si se queda corto se separa.
2. **Quién lo usa:** cualquiera con derecho `view` en Allocation Plans de esa cuenta.
3. **El PDF se guarda en la base** (no en Storage), para no abrir permisos de Storage al agente; se borra a 90 días.
4. **Se mandan los ids filtrados**, no los filtros, para que el servidor no pueda filtrar distinto.
5. Límite de **20 000 envíos** por informe.
6. Despliegue: primero `develop` + agente, prueba con DEMO2 y Kenya, luego `main` tras aviso.
7. **Tiempos frente al estándar:** se reutiliza el cálculo oficial de tránsito de `one_db` (business time por
   unidad, festivos), el mismo de Reporting/E2E; el SQL nuevo no inventa su propia regla. Así el PDF y las
   pantallas dan la misma cifra.
8. **Umbrales:** valores globales en `config.yaml → study:` con posibilidad de sobrescribirlos por cuenta
   (`study.accounts.<Cuenta>`), igual que los calendarios por cuenta del informe de operación.
9. **Si la IA no puede escribir** (tope de gasto alcanzado, o falla dos veces): se entrega igualmente el PDF con
   cifras, gráficos e incongruencias de las reglas fijas con su recomendación fija del playbook, y un aviso en la
   portada («lectura automática no disponible: tope de gasto» / «error»). Sin IA no hay coste.
10. **WeasyPrint** se añade a `pyproject.toml`/`uv.lock` y se instala a mano en el `.venv` del servidor como paso
    del despliegue (el servidor ya tiene pango); para el árabe se instala `fonts-noto-core` si DejaVu no basta.
11. **Modelo visual:** el artifact https://claude.ai/artifact/5d4kSfX9N5auKhDf6GZtNT (datos en el scratchpad
    `kenya_ap/`): tarjetas de cifras, tabla de planes, tarjetas de incongruencias con «Qué hacer», barras
    horizontales.

## 7. Lo que queda al constructor

Nombres exactos de funciones y ficheros, diseño visual del PDF (siguiendo el artifact de Kenya), umbrales
iniciales concretos, textos de la guía de lectura (con revisión de Ignacio en español antes de traducir), tests.
