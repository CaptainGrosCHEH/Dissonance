// Translations. Texts are written in French in the code and used as keys: t("Envoyer") looks up
// the current language file (/lang/<code>.json, e.g. {"Envoyer": "Send"}) and falls back to the
// French text. Placeholders: t("{n} membres", { n }) ; plural forms: {"{n} membres": {"one":
// "{n} member", "other": "{n} members"}}. Language files are built in (client/public/lang) or added
// by the administrator (data/lang on the server, or Administration → Langues).

export type Entry = string | { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string };
export interface LanguageInfo {
  code: string;
  name: string; // in the language itself ("English")
  dir?: 'ltr' | 'rtl';
  /** share of the texts translated (0–1), for the language menu */
  coverage?: number;
  custom?: boolean;
}

import { Fragment, type ReactNode, createElement } from 'react';

const SOURCE = 'fr';
const STORE_KEY = 'dissonance.lang';
let dict: Record<string, Entry> = {};
let current = SOURCE;
let plural = new Intl.PluralRules(SOURCE);
const listeners = new Set<() => void>();

/** Marks a text for translation without translating it (module-level constants, translated where shown). */
export const N_ = <T extends string>(s: T): T => s;

export function t(key: string, vars?: Record<string, unknown>): string {
  let v: Entry | undefined = dict[key];
  let s: string;
  if (v === undefined || v === '') s = key;
  else if (typeof v === 'string') s = v;
  else {
    const n = Number(vars?.n ?? vars?.count ?? Object.values(vars ?? {}).find((x) => typeof x === 'number') ?? 0);
    s = (v as Record<string, string>)[plural.select(n)] ?? v.other ?? key;
  }
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m));
}

/** Translates a text that may come from elsewhere (server error, stored label); unknown texts stay as they are. */
export const tr = (s: string | undefined | null) => {
  if (!s) return '';
  if (dict[s] === undefined) {
    // server sentences with a number ("… 10 caractères …") are stored with {n}
    const m = /\d+/.exec(s);
    const k = m ? s.replace(/\d+/, '{n}') : '';
    if (k && dict[k] !== undefined) return t(k, { n: Number(m![0]) });
  }
  return t(s);
};

export const language = () => current;
/** BCP 47 locale for dates and numbers. */
export const locale = () => (current === 'fr' ? 'fr-FR' : current);
export const onLanguage = (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn));

export function savedLanguage(): string | null {
  try {
    return localStorage.getItem(STORE_KEY);
  } catch {
    return null;
  }
}

/** Language to use: the user's choice, else the server default ("auto" = the browser's). */
export function preferredLanguage(serverDefault: string, available: LanguageInfo[]): string {
  const has = (c: string) => available.some((l) => l.code === c);
  const saved = savedLanguage();
  if (saved && has(saved)) return saved;
  if (serverDefault && serverDefault !== 'auto' && has(serverDefault)) return serverDefault;
  if (serverDefault === 'auto') {
    for (const l of navigator.languages ?? [navigator.language]) {
      const c = l.toLowerCase();
      if (has(c)) return c;
      if (has(c.split('-')[0])) return c.split('-')[0];
    }
  }
  return SOURCE;
}

export async function listLanguages(): Promise<LanguageInfo[]> {
  try {
    const r = await fetch('/lang/index.json', { cache: 'no-cache' });
    if (r.ok) {
      const list = (await r.json()) as LanguageInfo[];
      if (Array.isArray(list) && list.length) return list;
    }
  } catch {
    /* offline: French only */
  }
  return [{ code: SOURCE, name: 'Français', coverage: 1 }];
}

/** Loads a language; `remember` stores it as the user's choice on this device. */
export async function setLanguage(code: string, remember = false): Promise<void> {
  code = code.toLowerCase();
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(code)) code = SOURCE;
  let next: Record<string, Entry> = {};
  let dir: 'ltr' | 'rtl' = 'ltr';
  if (code !== SOURCE) {
    try {
      const r = await fetch(`/lang/${code}.json`, { cache: 'no-cache' });
      if (!r.ok) throw new Error(String(r.status));
      const data = (await r.json()) as Record<string, Entry>;
      for (const [k, v] of Object.entries(data)) {
        if (k.startsWith('_')) continue;
        if (typeof v === 'string' || (v && typeof v === 'object' && typeof (v as { other?: unknown }).other === 'string')) next[k] = v;
      }
      if (data._dir === 'rtl') dir = 'rtl';
    } catch (e) {
      console.warn('langue', code, e);
      code = SOURCE;
      next = {};
    }
  }
  dict = next;
  current = code;
  plural = new Intl.PluralRules(code);
  document.documentElement.lang = code;
  document.documentElement.dir = dir;
  if (remember) {
    try {
      localStorage.setItem(STORE_KEY, code);
    } catch {
      /* private browsing */
    }
  }
  listeners.forEach((fn) => fn());
}

/**
 * Like t(), for sentences containing elements: tj("Tape {code} pour…", { code: <code>:nom:</code> })
 * returns text and elements in the order of the translated sentence.
 */
export function tj(key: string, parts: Record<string, ReactNode>): ReactNode[] {
  const s = t(key);
  const out: ReactNode[] = [];
  let last = 0, i = 0;
  for (const m of s.matchAll(/\{(\w+)\}/g)) {
    if (!(m[1] in parts)) continue;
    if (m.index! > last) out.push(s.slice(last, m.index));
    out.push(createElement(Fragment, { key: i++ }, parts[m[1]]));
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

/**
 * Plural: tn("{n} réponse", "{n} réponses", { n }). French picks the key (0 and 1 are singular);
 * a translation can give one text per key, or plural forms on the plural key for languages with
 * more forms: {"{n} réponses": {"one": "…", "few": "…", "many": "…", "other": "…"}}.
 */
export function tn(one: string, other: string, vars: Record<string, unknown> & { n: number }): string {
  const plural = dict[other];
  if (plural && typeof plural === 'object') return t(other, vars);
  return t(Math.abs(vars.n) < 2 ? one : other, vars);
}
