# Generador de Allocation Plans: filtro de ciudades y rutas

Fecha: 2026-12-04 · Estado: aprobado por Ignacio

## Por qué
En Kenya hay dos productos con redes distintas:
- **Producto metropolitano:** solo rutas metro → metro.
- **Otro producto:** todas las demás rutas (resto↔resto, metro→resto, resto→metro).

Hoy el generador usa todas las ciudades activas con panelista; no hay forma de generar ninguno de los dos planes.
Excluir ciudades no basta: el segundo plan necesita las ciudades metropolitanas, solo sin las rutas entre ellas.

## Qué se construye
En `AllocationPlanGeneratorForm`, un selector de ciudades (multiselección) + un modo:

| Modo | Efecto en las rutas generadas |
|---|---|
| Sin filtro (por defecto, sin ciudades marcadas) | igual que hoy |
| **Solo entre ellas** | origen Y destino ∈ selección |
| **Todas menos entre ellas** | se descartan pares con origen Y destino ∈ selección |
| **Excluirlas del todo** | ninguna ciudad seleccionada como origen ni destino |

Selector "inteligente":
- Búsqueda por nombre o código (sin distinguir mayúsculas ni acentos).
- Acciones masivas: Todas / Ninguna / Invertir / "Marcar resultados de la búsqueda" / Por región / Por clase A/B/C (marcar y desmarcar).
- Contador "N de M seleccionadas"; chips de las seleccionadas con quitar individual.
- Solo lista ciudades activas que tienen nodo con panelista (las únicas que el generador puede usar).

## Reglas de cálculo
- El filtro se aplica al formar los pares ciudad-ciudad en `generateCityRoutes` (`src/lib/allocationPlanCalculator.ts`).
- **Sin envíos perdidos en silencio:** si una ruta de la matriz A/B/C (p. ej. AC) se queda sin pares válidos, su
  porcentaje se reparte proporcionalmente entre las rutas que sí tienen pares, y la pantalla lo avisa
  ("La ruta A→C no tiene ciudades con el filtro; su X % se ha repartido"). Si no queda ningún par válido, el plan
  no se genera y se muestra un error.
- POBOX: las ciudades con POBOX solo pueden enviar a destinos permitidos por el filtro.
- El filtro elegido se guarda en el texto del aviso posterior a la generación; no se persiste en BD.

## Fuera de alcance
- Guardar grupos de ciudades con nombre (posible ampliación: tabla nueva por `account_id` con RLS).
- Cambios en BD, edge functions o n8n.

## Restricciones
- Todo texto nuevo en los 5 idiomas (`public/locales/{en,es,fr,ar,pt}.csv`).
- `npm run lint` y `npm run build` deben pasar.
- Rama nueva desde `develop`; nada a `main` sin avisar antes de qué verán Kenya/Senegal.

## Enfoques considerados
1. **Incluir/excluir ciudades** (lo pedido al principio): no resuelve el plan del segundo producto.
2. **Selector + modo de rutas** (elegido): resuelve ambos planes con la misma selección, sin BD.
3. **Grupos guardados en BD**: más cómodo si el grupo es fijo; aplazado hasta ver el uso real.
