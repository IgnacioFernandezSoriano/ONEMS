# Workload Balancing: topes diarios por nodo y filtros de ciudades y producto

Fecha: 2026-12-18 · Pantalla: `/node-load-balancing` (Node Workload Balancing)

## Por qué

Kenya pide limitar cuántas test letters envía cada panelista al día:

- Nodos de la zona metropolitana (Nairobi y ciudades vecinas): **como máximo 1 al día con destino dentro** de la
  zona y **como máximo 1 al día con destino fuera**.
- Resto de nodos: **como máximo 1 al día** en total.

Además, hoy no se puede balancear solo una parte del plan (unas ciudades o un producto), y eso complica algunas
operaciones. El Allocation Plan Generator ya tiene un filtro de ciudades (commits `39bbd9d`, `87eb9c6`) y la lógica
para tenerlo también en el balanceo es la misma.

## Objetivos

1. **Reglas de tope diario por nodo**, guardadas **por cuenta**, que el balanceo cumple **siempre**: en cada
   balanceo, con filtro o sin él, y al rellenar con POBOX.
2. **Filtro de ciudades** en Workload Balancing con los mismos 3 modos y el mismo selector que el generador.
3. **Filtro de producto** en Workload Balancing.

## Principio de prioridad (decidido por el usuario)

Lo importante son las **test letters del plan**. Las de relleno POBOX son las primeras que se eliminan para ajustar.

- Una test letter del plan **nunca se borra** para cumplir un tope: se mueve a otro día con hueco o, si no hay
  hueco, se aparta a "muestras por compensar" (`deferred_samples`) con un motivo nuevo y aviso en la vista previa.
- Una POBOX que hace que un día supere el tope se **cancela**.
- POBOX **no crea** relleno en un nodo y día que ya está en el tope.

## No objetivos

- No se cambia el Allocation Plan Generator: puede seguir generando planes que superen el tope, y el balanceo los
  corrige después. *(Llamada mía; aplicar las reglas también en el generador puede ser una segunda fase.)*
- No hay un concepto nuevo de "zona". La zona metropolitana se expresa con una lista de ciudades dentro de cada regla.
- No hay topes por ciudad ni por zona en conjunto: el tope es siempre **por nodo (panelista) y día**.
- **Carrier Link queda fuera** (decidido por el usuario): sus envíos se hacen contra una base de datos, no
  contra panelistas, así que no cuentan para los topes, no se mueven y su motor (`cl_plan_rebalance_quotas`) no
  cambia. Los filtros nuevos y las reglas solo afectan a los planes E2E.

## Anti-objetivos (sería un fallo aunque funcione)

- Que se borre o pierda una test letter del plan para cumplir un tope.
- Que un "Balance all cities" sin filtro deshaga los topes.
- Que el filtro de una pasada cambie envíos fuera de lo filtrado.

## Enfoques considerados

| | Enfoque | Por qué no / por qué sí |
|---|---|---|
| A | Filtros + tope como parámetro solo al balancear (no se guarda) | Más rápido, pero la regla depende de que el usuario se acuerde; un balanceo sin filtro vuelve a poner 2+ al día. |
| **B** | **Filtros para acotar + reglas de tope guardadas por cuenta** | **Elegido por el usuario.** Kenya lo define una vez y el sistema lo cumple siempre. |
| C | Concepto nuevo de "zona" con topes dentro/fuera | Duplica lo que ya expresa el filtro de ciudades del generador; más vocabulario para el usuario. |

## Diseño

### 1. Regla de tope (qué significa)

Una regla tiene: **ciudades** (lista), **modo** (`only_between` | `except_between` | `exclude`, con el mismo
significado que `isRouteAllowed` en `src/lib/allocationPlanCalculator.ts`) y **máximo por nodo y día** (entero ≥ 1).

Para cada nodo origen N y cada día D, se cuentan las test letters **no canceladas** que salen de N el día D y cuya
ruta (ciudad de origen → ciudad de destino) pasa el filtro de la regla. Ese número debe ser ≤ al máximo.

- Cuentan **todos los productos y todos los planes**, incluidas las ya enviadas, porque la carga es física. Las
  enviadas o las que están dentro del fence cuentan, pero nunca se mueven.
- *(Llamada mía)* "Test letter" = fila de `allocation_plan_details` con `status <> 'cancelled'` de un plan
  `allocation_plans.status = 'active'`. No cuentan los borradores del generador (`generated_allocation_plan_details`).
- *(Llamada mía)* "Día" = `fecha_programada` y "nodo" = `origin_node_id`. Para el usuario, nodo = panelista.
- Si hay varias reglas, se tienen que cumplir **todas a la vez**.
- Sin reglas, el comportamiento es el de hoy.

Kenya se configura así:

| Ciudades | Modo | Máx./nodo/día |
|---|---|---|
| Ciudades de Nairobi Metro | Only between | 1 |
| Ciudades de Nairobi Metro | Except between | 1 |

La segunda regla limita a los nodos metro hacia fuera y, a la vez, a todos los demás nodos en todas sus rutas, que
es lo que piden.

### 2. Dónde se guardan

En `account_config`, nueva columna `balance_cap_rules jsonb` con la forma
`[{ "id": uuid, "city_ids": [uuid], "mode": "...", "max_per_node_day": int }]`. Es el mismo patrón que
`pobox_product_shares`. *(Llamada mía: así se reutilizan los RPC SECURITY DEFINER de lectura y escritura que ya
evitan el problema de RLS del superadmin.)*

- RPCs nuevas: `rpc_get_balance_cap_rules(p_account_id)` y `rpc_set_balance_cap_rules(p_account_id, p_rules)`.
- `rpc_set_balance_cap_rules` valida el modo, que el máximo sea ≥ 1, que haya al menos una ciudad y que todas las
  ciudades sean de la cuenta.
- Los ids de ciudades que ya no existan o estén inactivas se ignoran al aplicar.

### 3. Pantalla: "Balancing policies"

Nuevo bloque "Daily caps per node", debajo del bloque POBOX por producto:

```
Daily caps per node                                       [+ Add rule]
  Cities               Mode              Max/node/day
  Nairobi, Thika (+3)  Only between           1          ✎ 🗑
  Nairobi, Thika (+3)  Except between         1          ✎ 🗑
```

- Para añadir o editar se reutiliza `CitySelector` (`src/components/allocation-plans/CitySelector.tsx`), con
  selección por región y modo, y se añade un campo numérico.
- Se bloquea mientras se aplica un balanceo (mismo `locked` que el resto del panel).

### 4. Pantalla: filtros

En "Filters", junto a las fechas, se añaden:

- **Ciudades + modo**, con el mismo `CitySelector`. Vacío = sin filtro, que es el comportamiento de hoy.
- **Producto**: un selector de producto de la cuenta. Vacío = todos.

Efectos:

- **Vista de carga** (tarjetas por ciudad, vista día/semana/mes): solo muestra las test letters dentro del filtro.
  Con filtro de ciudades, solo aparecen las ciudades que tienen alguna ruta permitida.
- **Balanceo** (por ciudad y "Balance all cities"): solo mueve, crea o cancela test letters dentro del filtro.
  "Balance all" recorre solo las ciudades con rutas permitidas.
- **POBOX con filtro**:
  - Solo crea en rutas permitidas y, si hay producto elegido, de ese producto.
  - El "día cubierto" sigue contando cualquier test letter de la ciudad, porque el mínimo POBOX es sobre lo que
    sale de la ciudad, no sobre el filtro.
- **Los topes** siempre cuentan todo, filtrado o no (ver 1).
- *(Llamada mía, recomendada al usuario y pendiente de su confirmación)* **Un balanceo con filtro solo toca
  envíos dentro del filtro**, también en la pasada final de cumplimiento. Si un nodo y día supera el tope por
  envíos que quedan fuera del filtro, la vista previa lo avisa ("supera el tope por envíos fuera del filtro; se
  corrige en un balanceo sin filtro") y no los toca.
- Un aviso visible indica que hay un filtro activo, como en el generador (`filter_summary`).

### 5. Motor (`rpc_balance_city_v2` y las RPCs de lectura)

- **Parámetros nuevos**, todos opcionales:
  - `p_city_filter_ids uuid[]`, `p_city_filter_mode text`, `p_product_id uuid` en `rpc_balance_city_v2`,
    `rpc_balance_cities_pending`, `rpc_get_node_load_by_period` y `rpc_get_node_load_by_day`.
  - NULL = comportamiento actual.
  - Hace falta una función SQL equivalente a `isRouteAllowed`.
- **El tope es una restricción en cada paso que coloca una test letter**: reparto parejo, movimientos POBOX,
  creación POBOX y reintroducción de compensaciones. Un hueco (nodo y día) que ya está en el tope no recibe más.
- **Pasada final de cumplimiento.** Para cada nodo y día que siga por encima de alguna regla, se resuelve en este
  orden:
  1. Cancelar POBOX pendientes de ese nodo y día dentro de la regla, fuera del fence (`cancellation_reason` nuevo:
     `daily_cap`).
  2. Mover test letters del plan pendientes al día válido más cercano donde **todas** las reglas tengan hueco.
     Respeta el plan, el fence, las ausencias y el mes, como hoy.
  3. Si no hay hueco, apartarlas a `deferred_samples` con motivo `daily_cap`.
  4. Lo que no se pueda mover (enviadas, dentro del fence) se informa como "por encima del tope, no corregible".
- **Vista previa**: contadores nuevos para POBOX cancelados por tope, test letters del plan movidas por tope,
  apartadas por tope y días por encima del tope no corregibles.
- **Vista día**: un nodo y día por encima de algún tope se marca, igual que hoy se marca en rojo el 0 de POBOX.

### 6. Textos

Todas las cadenas nuevas van en `public/locales/*.csv` (en, es, fr, ar y pt).

`CitySelector` usa claves fijas `allocation_generator.city_filter.*`, con el título "Cities in the plan". Para
reutilizarlo hay que permitir pasarle el título y los textos, o un prefijo de claves, sin cambiar lo que ve el
generador. Se actualiza el manual de balanceo del Centro de
ayuda (`bab5087`, `fc50edc`).

## Restricciones

- Hay una sola base: `onems-dev` (`sehbnpgzqljrsqimwyuz`). Es producción real. Hay que pedir confirmación
  explícita antes de cada escritura.
- **Se trabaja desde `develop`.** El filtro de ciudades del generador (`CitySelector`, `isRouteAllowed`) y las
  migraciones recientes solo están ahí, no en la rama de trabajo actual (`fix/bot-textos-registro`).
- La BD viva puede ir por delante del repo: antes de modificar las funciones, hay que leer su definición viva.
- **La última definición de `rpc_balance_city_v2` está en `20261119100200_account_access_writes.sql`, sección 4d.**
  Esa versión añade `require_edit(v_account_id, 'load_balancing')`, que hay que conservar. Esa migración también
  comprueba la huella md5 del cuerpo (`6546986e…`): la nueva migración debe seguir el mismo patrón de comprobación.
- Añadir parámetros con `CREATE OR REPLACE` crea una segunda versión de la función y deja la vieja. Hay que hacer
  `DROP` + `CREATE` con la nueva firma, rehacer los permisos (grants) y mantener compatibles las llamadas de 5
  argumentos del agente de operaciones (`20261106090000_ops_agent_fixes.sql:366`), que la usa para R3 POBOX.
- *(Llamada mía)* El agente de operaciones usa la misma función, así que **respeta los topes al crear o mover**
  POBOX. No ejecuta la pasada final que mueve o aparta test letters del plan: eso solo pasa en un balanceo con vista
  previa.
- *(Llamada mía)* En las reglas de tope se ofrecen los 3 modos. `exclude` cuenta las rutas que no tocan ninguna de
  las ciudades elegidas.
- Las migraciones son forward-only. Se validan antes en el Postgres local (`supabase/tests/replay_baseline.ps1`).
- `npm run lint` y `npm run build` deben pasar.

## Lo que queda en manos de quien lo construya

- Si el tope se aplica solo como restricción en cada paso o también con la pasada final. Se recomiendan las dos: la
  pasada final cubre lo que ya venía del generador.
- El orden de prioridad al mover test letters del plan (más cercano primero, igual que POBOX hoy).
- La forma exacta de los avisos y contadores.
