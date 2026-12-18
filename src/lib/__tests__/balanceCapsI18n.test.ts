import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const CITY_FILTER = [
  'title', 'selected_count', 'search_placeholder', 'select_all', 'select_none', 'invert',
  'select_results', 'unselect_results', 'by_region', 'by_class', 'remove_city', 'no_results',
  'mode_label', 'mode_only_between', 'mode_only_between_help', 'mode_except_between',
  'mode_except_between_help', 'mode_exclude', 'mode_exclude_help', 'none_selected_hint',
]

const KEYS = [
  'title', 'help', 'add_rule', 'edit_rule', 'delete_rule', 'col_cities', 'col_mode', 'col_max', 'max_label',
  'empty', 'save', 'cancel', 'delete_confirm', 'saved',
  'error.no_cities', 'error.invalid_max', 'error.invalid_mode', 'error.city_not_in_account', 'error.invalid_rules',
  ...CITY_FILTER.map(k => `city_filter.${k}`),
].map(k => `lb2.caps.${k}`)

const FILTER_KEYS = [
  'lb2.filter.product_label', 'lb2.filter.all_products', 'lb2.filter.active_summary',
  ...CITY_FILTER.map(k => `lb2.filter.city_filter.${k}`),
  'lb2.caps.preview_title',
  ...['pobox_cancelled', 'plan_moved', 'plan_deferred', 'over_cap_unfixable', 'over_cap_outside_filter',
    'over_cap_weekly_policy', 'over_cap_total'].map(k => `lb2.caps.preview.${k}`),
  'lb2.warning.over_cap_unfixable', 'lb2.warning.over_cap_outside_filter', 'lb2.warning.over_cap_weekly_policy',
  'lb2.caps.over_cap_cell',
  'lb2.deferred.reason.daily_cap',
]

describe('lb2.caps i18n', () => {
  it('every key exists in the 5 CSV files', () => {
    for (const lang of ['en', 'es', 'fr', 'ar', 'pt']) {
      const csv = readFileSync(resolve(__dirname, `../../../public/locales/${lang}.csv`), 'utf8')
      const keys = new Set(csv.split('\r\n').map(l => l.split(',')[0]))
      const missing = [...KEYS, ...FILTER_KEYS].filter(k => !keys.has(k))
      expect({ lang, missing }).toEqual({ lang, missing: [] })
    }
  })
})
