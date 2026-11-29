import { store } from '../store';
import { t, tn } from '../i18n';

export interface PasswordPolicy {
  min: number;
  classes: number;
  common: boolean;
  breached: boolean;
}

/** What is wrong with a new password according to the server's rules ('' = fine). The server checks again. */
export function passwordProblem(pw: string, user = ''): string {
  const p = store.passwordPolicy;
  if ([...pw].length < p.min) return tn("Au moins {n} caractère.", "Au moins {n} caractères.", { n: p.min });
  if (p.classes > 0) {
    const kinds = [/\p{Ll}/u, /\p{Lu}/u, /\p{Nd}/u, /[^\p{Ll}\p{Lu}\p{Nd}]/u].filter((r) => r.test(pw)).length;
    if (kinds < p.classes) return t("Mélangez au moins {n} sortes de caractères (minuscules, majuscules, chiffres, symboles).", { n: p.classes });
  }
  if (p.common && user && pw.toLowerCase().replace(/[0-9!.?]+$/, '') === user.toLowerCase()) return t("Le mot de passe ne doit pas être l’identifiant.");
  return '';
}

/** The rules, under a password field; in red when the typed password does not follow them. */
export function PasswordHint({ value, user }: { value: string; user?: string }) {
  const p = store.passwordPolicy;
  const problem = value ? passwordProblem(value, user) : '';
  const rules = [tn("{n} caractère minimum", "{n} caractères minimum", { n: p.min })];
  if (p.classes > 0) rules.push(t("{n} sortes de caractères (minuscules, majuscules, chiffres, symboles)", { n: p.classes }));
  if (p.common) rules.push(t("pas un mot de passe courant"));
  if (p.breached) rules.push(t("absent des fuites de données connues"));
  return <span className={'pw-hint small ' + (problem ? 'error-text' : 'muted')} role={problem ? 'alert' : undefined}>{problem || rules.join(' · ')}</span>;
}
