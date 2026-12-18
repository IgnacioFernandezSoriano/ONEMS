import React, { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import type { City } from '@/lib/types';
import type { CityFilterMode } from '@/lib/allocationPlanCalculator';
import { validateCapRule, type CapRule } from '@/lib/balanceCaps';
import { CitySelector } from '../allocation-plans/CitySelector';

interface CapRulesSectionProps {
  rules: CapRule[];
  cities: City[];
  regions: Array<{ id: string; name: string }>;
  onSave: (rules: CapRule[]) => Promise<{ success: boolean; error?: string }>;
  locked?: boolean;
  readOnly?: boolean;
}

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1';
const KNOWN_ERRORS = ['no_cities', 'invalid_max', 'invalid_mode', 'city_not_in_account', 'invalid_rules'];
const KNOWN_MODES: CityFilterMode[] = ['only_between', 'except_between', 'exclude'];

// Una regla corrupta en la BD (city_ids no array, modo desconocido) no debe romper la pantalla.
const idsOf = (r: CapRule): string[] =>
  Array.isArray(r.city_ids) ? r.city_ids.filter((id): id is string => typeof id === 'string') : [];
const isKnownMode = (m: unknown): m is CityFilterMode => KNOWN_MODES.includes(m as CityFilterMode);

interface Draft {
  index: number | null; // null = new rule
  cityIds: Set<string>;
  mode: CityFilterMode;
  max: string;
}

/** Reglas de tope diario por nodo (panelista): máximo de muestras por nodo y día para un conjunto de ciudades. */
export function CapRulesSection({ rules, cities, regions, onSave, locked = false, readOnly = false }: CapRulesSectionProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const disabled = locked || readOnly || saving;
  const cityName = new Map(cities.map((c) => [c.id, c.name]));

  const errorText = (code?: string) =>
    t(`lb2.caps.error.${code && KNOWN_ERRORS.includes(code) ? code : 'invalid_rules'}`);

  const persist = async (next: CapRule[]) => {
    setSaving(true);
    setMessage(null);
    const res = await onSave(next);
    setSaving(false);
    if (res.success) {
      setMessage({ type: 'ok', text: t('lb2.caps.saved') });
      return true;
    }
    setMessage({ type: 'error', text: errorText(res.error) });
    return false;
  };

  const startEdit = (index: number | null) => {
    setMessage(null);
    const r = index === null ? null : rules[index];
    setDraft({
      index,
      cityIds: new Set(r ? idsOf(r) : []),
      mode: r && isKnownMode(r.mode) ? r.mode : 'only_between',
      max: r && r.max_per_node_day != null ? String(r.max_per_node_day) : '',
    });
  };

  const saveDraft = async () => {
    if (!draft) return;
    const rule: CapRule = {
      ...(draft.index !== null && rules[draft.index]?.id ? { id: rules[draft.index].id } : {}),
      city_ids: [...draft.cityIds],
      mode: draft.mode,
      max_per_node_day: draft.max.trim() === '' ? NaN : Number(draft.max),
    };
    const err = validateCapRule(rule);
    if (err) {
      setMessage({ type: 'error', text: errorText(err) });
      return;
    }
    const next = draft.index === null ? [...rules, rule] : rules.map((r, i) => (i === draft.index ? rule : r));
    if (await persist(next)) setDraft(null);
  };

  const remove = async (index: number) => {
    if (!window.confirm(t('lb2.caps.delete_confirm'))) return;
    await persist(rules.filter((_, i) => i !== index));
  };

  const citiesLabel = (r: CapRule) => {
    const names = idsOf(r).map((id) => cityName.get(id) ?? id);
    const shown = names.slice(0, 2).join(', ');
    return names.length > 2 ? `${shown} (+${names.length - 2})` : shown;
  };

  const btn = `px-3 py-1.5 text-sm font-medium rounded-lg border disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS}`;

  return (
    <div className="mt-6 border-t border-gray-200 pt-4" data-testid="cap-rules-section">
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-base font-semibold text-gray-900">{t('lb2.caps.title')}</h3>
        {!readOnly && !draft && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => startEdit(null)}
            className={`${btn} text-white bg-blue-600 border-blue-600 hover:bg-blue-700`}
          >
            {t('lb2.caps.add_rule')}
          </button>
        )}
      </div>
      <p className="text-xs text-gray-500 mb-3">{t('lb2.caps.help')}</p>

      {rules.length === 0 ? (
        <p className="text-xs text-gray-500">{t('lb2.caps.empty')}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-gray-600 border-b border-gray-200">
              <th className="py-1 pr-2 font-medium">{t('lb2.caps.col_cities')}</th>
              <th className="py-1 pr-2 font-medium">{t('lb2.caps.col_mode')}</th>
              <th className="py-1 pr-2 font-medium">{t('lb2.caps.col_max')}</th>
              {!readOnly && <th className="py-1" />}
            </tr>
          </thead>
          <tbody>
            {rules.map((r, i) => (
              <tr key={r.id ?? i} className="border-b border-gray-100">
                <td className="py-1 pr-2">{citiesLabel(r)}</td>
                <td className="py-1 pr-2">{isKnownMode(r.mode) ? t(`lb2.caps.city_filter.mode_${r.mode}`) : '—'}</td>
                <td className="py-1 pr-2">{typeof r.max_per_node_day === 'number' || typeof r.max_per_node_day === 'string' ? String(r.max_per_node_day) : '—'}</td>
                {!readOnly && (
                  <td className="py-1 text-right whitespace-nowrap">
                    <button type="button" disabled={disabled || !!draft} onClick={() => startEdit(i)}
                      className={`${btn} mr-2 border-gray-300 text-gray-700 hover:bg-gray-50`}>
                      {t('lb2.caps.edit_rule')}
                    </button>
                    <button type="button" disabled={disabled || !!draft} onClick={() => remove(i)}
                      className={`${btn} border-red-300 text-red-700 hover:bg-red-50`}>
                      {t('lb2.caps.delete_rule')}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {draft && !readOnly && (
        <div className="mt-4 rounded-lg border border-gray-200 p-3 space-y-3">
          <CitySelector
            cities={cities}
            regions={regions}
            classOf={(c) => c.classification ?? 'B'}
            selected={draft.cityIds}
            onChange={(cityIds) => setDraft({ ...draft, cityIds })}
            mode={draft.mode}
            onModeChange={(mode) => setDraft({ ...draft, mode })}
            keyPrefix="lb2.caps.city_filter."
            radioName="lb2-cap-rule-mode"
          />
          <div>
            <label htmlFor="lb2-cap-max" className="block text-sm font-medium text-gray-700 mb-1">
              {t('lb2.caps.max_label')}
            </label>
            <input
              id="lb2-cap-max"
              type="number"
              min={1}
              step={1}
              value={draft.max}
              disabled={disabled}
              onChange={(e) => setDraft({ ...draft, max: e.target.value })}
              className={`block w-32 border border-gray-300 rounded-md shadow-sm py-1.5 px-3 text-sm disabled:opacity-50 ${FOCUS}`}
            />
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={disabled} onClick={saveDraft}
              className={`${btn} text-white bg-blue-600 border-blue-600 hover:bg-blue-700`}>
              {t('lb2.caps.save')}
            </button>
            <button type="button" disabled={saving} onClick={() => { setDraft(null); setMessage(null); }}
              className={`${btn} border-gray-300 text-gray-700 hover:bg-gray-50`}>
              {t('lb2.caps.cancel')}
            </button>
          </div>
        </div>
      )}

      {message && (
        <p role={message.type === 'error' ? 'alert' : 'status'}
          className={`text-xs mt-2 ${message.type === 'error' ? 'text-red-700' : 'text-green-700'}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
