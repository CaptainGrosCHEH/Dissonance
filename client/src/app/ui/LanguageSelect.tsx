import { store } from '../store';
import { language, t } from '../i18n';

/** Language of the interface (on this device). */
export function LanguageSelect({ compact }: { compact?: boolean }) {
  const langs = store.languages;
  if (langs.length < 2) return null;
  return (
    <label className={'lang-select' + (compact ? ' compact' : '')}>
      <span aria-hidden="true">🌐</span>
      {compact ? null : <span>{t("Langue")}</span>}
      <select aria-label={t("Langue de l’interface")} value={language()} onChange={(e: any) => void store.chooseLanguage(e.target.value)}>
        {langs.map((l) => (
          <option key={l.code} value={l.code}>{l.name}{l.coverage !== undefined && l.coverage < 0.95 ? ` (${Math.round(l.coverage * 100)} %)` : ''}</option>
        ))}
      </select>
    </label>
  );
}
