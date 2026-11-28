// Message corrections (XEP-0308), retractions (XEP-0424), moderation (XEP-0425), replies
// (XEP-0461) and fallback indication (XEP-0428).

import { type XNode, child, childrenOf, x } from './xml';

export const EDIT_NS = {
  correct: 'urn:xmpp:message-correct:0',
  retract: 'urn:xmpp:message-retract:1',
  moderate: 'urn:xmpp:message-moderate:1',
  reply: 'urn:xmpp:reply:0',
  fallback: 'urn:xmpp:fallback:0',
  hints: 'urn:xmpp:hints',
};

export interface MessageMeta {
  /** this message corrects the message with this id (same author) */
  replace?: string;
  /** this message retracts the message with this id (1:1: its id; rooms: its stanza-id) */
  retract?: string;
  /** retraction by a moderator (rooms) */
  moderatedBy?: string;
  reason?: string;
  /** archive tombstone: this message was retracted */
  retracted?: boolean;
  /** answer to a message (1:1: its id; rooms: its stanza-id) */
  reply?: { id: string; to: string };
  /** parts of the body quoting the replied message (code points) */
  replyCut?: [number, number][];
}

export function parseMeta(el: Element): MessageMeta {
  const meta: MessageMeta = {};
  const rep = child(el, 'replace', EDIT_NS.correct);
  if (rep?.getAttribute('id')) meta.replace = rep.getAttribute('id')!;
  const ret = child(el, 'retract', EDIT_NS.retract);
  if (ret?.getAttribute('id')) {
    meta.retract = ret.getAttribute('id')!;
    const mod = child(ret, 'moderated', EDIT_NS.moderate);
    if (mod) meta.moderatedBy = mod.getAttribute('by') ?? '';
    const reason = child(ret, 'reason', EDIT_NS.moderate) ?? child(ret, 'reason');
    if (reason?.textContent) meta.reason = reason.textContent;
  }
  const tomb = child(el, 'retracted', EDIT_NS.retract);
  if (tomb) {
    meta.retracted = true;
    const mod = child(tomb, 'moderated', EDIT_NS.moderate);
    if (mod) meta.moderatedBy = mod.getAttribute('by') ?? '';
    const reason = child(tomb, 'reason', EDIT_NS.moderate);
    if (reason?.textContent) meta.reason = reason.textContent;
  }
  const reply = child(el, 'reply', EDIT_NS.reply);
  if (reply?.getAttribute('id')) {
    meta.reply = { id: reply.getAttribute('id')!, to: reply.getAttribute('to') ?? '' };
    const cut = fallbackRanges(el, EDIT_NS.reply);
    if (cut.length) meta.replyCut = cut;
  }
  return meta;
}

/** Parts of the body that are a fallback for this namespace (code points, XEP-0426); [[0, ∞]] for all. */
export function fallbackRanges(el: Element, ns: string): [number, number][] {
  const cuts: [number, number][] = [];
  for (const fb of childrenOf(el, 'fallback', EDIT_NS.fallback)) {
    if (fb.getAttribute('for') !== ns) continue;
    const bodies = childrenOf(fb, 'body');
    if (!bodies.length) return [[0, Number.MAX_SAFE_INTEGER]];
    for (const b of bodies) {
      const s = parseInt(b.getAttribute('start') ?? '', 10);
      const e = parseInt(b.getAttribute('end') ?? '', 10);
      if (s >= 0 && e > s) cuts.push([s, e]);
    }
  }
  return cuts;
}

export function cutRanges(text: string, cuts: [number, number][] | undefined): string {
  if (!cuts?.length) return text;
  return Array.from(text).filter((_, i) => !cuts.some(([a, b]) => i >= a && i < b)).join('');
}

/** Body and elements of a reply: the quote is a fallback for clients without XEP-0461. */
export function replyParts(target: { id: string; to: string; author: string; text: string }, body: string): { body: string; nodes: XNode[] } {
  const lines = target.text.split('\n').slice(0, 3);
  const quote = lines.map((l, i) => '> ' + (i === 0 ? `${target.author} : ` : '') + l).join('\n') + '\n';
  const len = Array.from(quote).length;
  return {
    body: quote + body,
    nodes: [
      x('reply', { xmlns: EDIT_NS.reply, id: target.id, to: target.to }),
      x('fallback', { xmlns: EDIT_NS.fallback, for: EDIT_NS.reply }, x('body', { start: 0, end: len })),
    ],
  };
}

export function correctionNode(id: string): XNode {
  return x('replace', { xmlns: EDIT_NS.correct, id });
}

/** Elements of a retraction message (its body is a fallback for other clients). */
export function retractNodes(id: string): XNode[] {
  return [
    x('retract', { xmlns: EDIT_NS.retract, id }),
    x('fallback', { xmlns: EDIT_NS.fallback, for: EDIT_NS.retract }),
    x('store', { xmlns: EDIT_NS.hints }),
  ];
}

export const RETRACT_FALLBACK = 'Ce message a été supprimé par son auteur (votre application ne prend pas en charge la suppression).';
