# Generador: filtro de ciudades y rutas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the Allocation Plan Generator restrict routes with a searchable multi-city selector and a mode (only between / all except between / exclude).

**Architecture:** Pure route filter lives in the calculator (`allocationPlanCalculator.ts`), applied when city pairs are built and inside POBOX; matrix percentage of routes left without pairs is redistributed and reported through `onWarning`. A new self-contained `CitySelector` component feeds the form. No DB, edge function or n8n changes.

**Tech Stack:** React 18 + TypeScript, Tailwind, vitest (`npm test`), lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-04-generador-filtro-ciudades-design.md`

## Global Constraints

- Branch `feat/generador-filtro-ciudades` from `origin/develop` (578ecf1 or later), in a worktree (current checkout has unrelated uncommitted work on `fix/bot-textos-registro`: do not touch it).
- Every visible string via `t()`; new keys added to the **5** files `public/locales/{en,es,fr,ar,pt}.csv` (format `key,"text"`, `{var}` placeholders). Not the `.backup` files.
- No filter selected ⇒ generation identical to today (existing tests must keep passing unchanged).
- `npm test`, `npm run lint` (0 warnings) and `npm run build` pass before claiming done.
- No commit to `main`; no push without the user asking.

## Review Focus

- Mode set but zero cities selected → behaves as "no filter" (and the UI says so), never generates an empty plan silently.
- `only_between` with 1 selected city → no valid pair → clear error, no plan saved.
- All matrix routes with pairs removed except one → that route gets 100 % of `totalSamples` (total still matches).
- POBOX city outside the "only between" set must not be forced to ship daily nor create `pobox` rows.
- Search with accents/case ("Muranga" vs "Murang'a", "nairobi") still matches.

---

### Task 1: Route filter + redistribution in the calculator

**Files:**
- Modify: `src/lib/allocationPlanCalculator.ts` (params ~L31-62, `generateAllocationPlan` ~L172-247, `generateCityRoutes` ~L305-430, `applyPobox` ~L620+)
- Test: `src/lib/__tests__/allocationPlanCalculator.test.ts`

**Interfaces:**
- Produces:
  - `export type CityFilterMode = 'only_between' | 'except_between' | 'exclude'`
  - `export interface CityFilter { mode: CityFilterMode; cityIds: string[] }`
  - `export function isRouteAllowed(originCityId: string, destCityId: string, filter?: CityFilter | null): boolean`
    - no filter or empty `cityIds` → `true`
    - `only_between` → both in set; `except_between` → not (both in set); `exclude` → neither in set
  - `AllocationPlanParams.cityFilter?: CityFilter | null`
  - `onWarning` type widened to `(w: { code: string; count: number; detail?: string[] }) => void`
  - New warning `code: 'matrix_redistributed'`, `count` = number of matrix keys redistributed, `detail` = those keys (e.g. `['AC','BC']`).
  - When no pair survives the filter for any route with percentage > 0: `throw new Error('NO_VALID_ROUTES')`.

- [ ] **Step 1: Write failing tests** (add a `describe('cityFilter', …)` using the existing `city`/`node`/`base` helpers; add cities `C` (class B) with nodes `C1`, `D` (class A) with node `D1`)
  - `isRouteAllowed` table: `('A','B',{mode:'only_between',cityIds:['A','B']})→true`, `('A','C',same)→false`, `('A','B',{mode:'except_between',cityIds:['A','B']})→false`, `('A','C',same)→true`, `('A','C',{mode:'exclude',cityIds:['A']})→false`, `('B','C',same)→true`, any mode with `cityIds:[]`→true, `undefined`→true.
  - `only_between` [A,B], matrix AB=100: every entry's origin node ∈ A nodes and destination ∈ B nodes; `entries.length === 20`.
  - `except_between` [A,D] (both class A), matrix AA=50 AB=50: no entry with origin city and dest city both in {A,D}; AA has no pairs → `onWarning` called with `{code:'matrix_redistributed', count:1, detail:['AA']}`; total entries `=== 20` (allow existing `dropped_sample` = 0 in this fixture).
  - `exclude` [B]: no entry touches B1/B2.
  - `only_between` [A] → `expect(() => generateAllocationPlan(...)).toThrow('NO_VALID_ROUTES')`.
  - POBOX (`pobox: true`) with `only_between` [A,B] plus city `C` having nodes: no entry (plan or pobox) involves `C1`.
  - No `cityFilter`: existing tests untouched and passing.

- [ ] **Step 2: Run** `npx vitest run src/lib/__tests__/allocationPlanCalculator.test.ts` — expected: new tests FAIL (`isRouteAllowed` not exported).

- [ ] **Step 3: Implement**
  - `generateCityRoutes(totalSamples, cities, nodes, matrix, filter?)`: in `exclude` mode drop selected cities before grouping by class. When building `cityPairs`, skip pairs where `!isRouteAllowed(o.id, d.id, filter)`.
  - Redistribution algorithm (two passes): first compute, per matrix key with percentage > 0, its valid pairs. Keys with 0 pairs are "lost"; if all are lost → throw `NO_VALID_ROUTES`. Scale the surviving percentages by `100 / sumSurviving` and compute per-key samples with largest-remainder rounding so the per-key totals sum exactly to `totalSamples`. Return `{ routes, redistributed: string[] }`; `generateAllocationPlan` emits the warning when `redistributed.length > 0`. Only apply rescaling when a filter is active — without filter keep today's `Math.round` behaviour byte-for-byte.
  - `applyPobox(..., filter?)`: covered cities = POBOX cities that have at least one allowed destination city among `poboxCities`; destination picking (`pickDest`) only considers cities with `isRouteAllowed(originCity, destCity, filter)`; moving existing entries is unaffected (they are already allowed).
  - Remove nothing else; leave the existing debug logs alone.

- [ ] **Step 4: Run** the same vitest command — expected: all tests PASS (old and new).

- [ ] **Step 5: Commit** `feat(generador): filtro de rutas por ciudades en el calculador`

### Task 2: `CitySelector` component

**Files:**
- Create: `src/components/allocation-plans/CitySelector.tsx`
- Create: `src/lib/citySelection.ts` (pure helpers) + `src/lib/__tests__/citySelection.test.ts`
- Modify: `public/locales/{en,es,fr,ar,pt}.csv` (keys below)

**Interfaces:**
- Consumes: `CityFilterMode` from Task 1.
- Produces:
  - `export function normalizeSearch(s: string): string` — lowercase, strip diacritics (`NFD` + remove `\p{M}`), remove non-alphanumerics (so "Murang'a" ≡ "muranga").
  - `export function matchCities<T extends { name: string; code: string }>(cities: T[], query: string): T[]` — empty query → all; else `normalizeSearch(name|code)` includes `normalizeSearch(query)`.
  - `<CitySelector cities={City[]} regions={{id:string;name:string}[]} classOf={(c: City) => 'A'|'B'|'C'} selected={Set<string>} onChange={(next: Set<string>) => void} mode={CityFilterMode} onModeChange={(m) => void} />`

- [ ] **Step 1: Failing tests** in `citySelection.test.ts`: `normalizeSearch("Murang'a") === 'muranga'`; `normalizeSearch('Éèê') === 'eee'`; `matchCities([{name:'Nairobi',code:'NBO'},{name:'Mombasa',code:'MBA'}],'nbo')` → only Nairobi; `matchCities(list,'')` → both.
- [ ] **Step 2: Run** `npx vitest run src/lib/__tests__/citySelection.test.ts` — FAIL.
- [ ] **Step 3: Implement helpers**, then the component:
  - Search input; toolbar buttons: All, None, Invert, "Select results" / "Unselect results" (act on `matchCities` output only), dropdown "By region" (select/unselect all of a region), buttons A/B/C (toggle all of that class).
  - Counter `{selected} of {total} selected`; chips of selected cities with × to remove; scrollable checkbox list (max-h ~64) of filtered cities showing `name (code) · class`.
  - Mode radio group (3 options) with one-line help each; when `selected.size === 0` show hint "No cities selected: all routes are used".
  - Keys (prefix `allocation_generator.city_filter.`): `title, search_placeholder, select_all, select_none, invert, select_results, unselect_results, by_region, by_class, selected_count` (`{selected} of {total} selected`), `mode_only_between`, `mode_only_between_help`, `mode_except_between`, `mode_except_between_help`, `mode_exclude`, `mode_exclude_help`, `none_selected_hint`, `redistributed` (`Routes {routes} have no cities with this filter; their share was spread over the other routes.`), `no_valid_routes` (`No route is possible with this city filter. Change the selection or the mode.`), `filter_summary` (`City filter: {mode}, {count} cities.`). Translate into es/fr/ar/pt.
- [ ] **Step 4: Run** tests (PASS) and `npm run lint` (0 warnings).
- [ ] **Step 5: Commit** `feat(generador): selector de ciudades con busqueda y acciones masivas`

### Task 3: Wire into the generator form and page

**Files:**
- Modify: `src/hooks/useAllocationPlans.ts` (~L190: also fetch regions `id,name` the same way cities are fetched; expose `regions`)
- Modify: `src/pages/AllocationPlanGenerator.tsx` (~L256: pass `regions`)
- Modify: `src/components/allocation-plans/AllocationPlanGeneratorForm.tsx`

**Interfaces:**
- Consumes: `CitySelector`, `CityFilter`, `isRouteAllowed`, warning `matrix_redistributed`, error `NO_VALID_ROUTES`.

- [ ] **Step 1: Implement**
  - Form state: `cityFilterIds: Set<string>`, `cityFilterMode: CityFilterMode` (default `'only_between'`).
  - Selector lists only cities that are `active` and have ≥1 node in `panelistNodeIds` (same eligibility as the generator). Class via `city.classification ?? 'B'` (same fallback as the calculator).
  - Place the selector block between "Quick Period Selection" and the matrix.
  - Pass `cityFilter: cityFilterIds.size ? { mode, cityIds: [...ids] } : null` to `generateAllocationPlan`.
  - Capture `matrix_redistributed` detail into `notice` and render `city_filter.redistributed` with `routes = detail.map(k => k[0]+'→'+k[1]).join(', ')`; render `filter_summary` when a filter was used.
  - Catch `NO_VALID_ROUTES` → `alert(t('allocation_generator.city_filter.no_valid_routes'))` without calling `onGenerate`.
  - Reset clears the filter too.
- [ ] **Step 2: Run** `npm test`, `npm run lint`, `npm run build` — all pass.
- [ ] **Step 3: Manual check** with `npm run dev` (account DEMO2 or Kenya, generate but review on screen; do not apply to production plans): mode "only between" with 3 cities → generated plan detail only those cities; "except between" → no pair inside the set; search "nair" + "Select results" works.
- [ ] **Step 4: Commit** `feat(generador): filtro de ciudades en el formulario del generador`; then `graphify update .`.
