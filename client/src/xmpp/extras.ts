// Polls (urn:xmppchat:poll:0), pinned messages (urn:xmppchat:pins:0) and threads (XEP-0201).
import { type XNode, child, childText, childrenOf, x } from './xml';

export const POLL_NS = 'urn:xmppchat:poll:0';
export const PINS_NS = 'urn:xmppchat:pins:0';

export interface PollDef {
  question: string;
  options: { id: string; text: string }[];
  multiple: boolean;
  anonymous: boolean;
}

export interface PollResults {
  poll: string;
  closed: boolean;
  voters: number;
  options: { id: string; count: number; voters: { jid: string; nick: string }[] }[];
}

export function parsePoll(el: Element): PollDef | undefined {
  const p = child(el, 'poll', POLL_NS);
  if (!p) return undefined;
  return {
    question: childText(p, 'question') ?? '',
    options: childrenOf(p, 'option').map((o) => ({ id: o.getAttribute('id') ?? '', text: o.textContent ?? '' })),
    multiple: p.getAttribute('multiple') === '1',
    anonymous: p.getAttribute('anonymous') === '1',
  };
}

export function pollNodes(def: PollDef): { body: string; node: XNode } {
  const body = `📊 Sondage : ${def.question}\n` + def.options.map((o, i) => `${i + 1}. ${o.text}`).join('\n');
  return {
    body,
    node: x('poll', { xmlns: POLL_NS, multiple: def.multiple ? '1' : '0', anonymous: def.anonymous ? '1' : '0' },
      x('question', {}, def.question), ...def.options.map((o) => x('option', { id: o.id }, o.text))),
  };
}

export function parseResults(el: Element | null | undefined): PollResults | undefined {
  if (!el) return undefined;
  return {
    poll: el.getAttribute('poll') ?? '',
    closed: el.getAttribute('closed') === '1',
    voters: parseInt(el.getAttribute('voters') ?? '0', 10),
    options: childrenOf(el, 'option').map((o) => ({
      id: o.getAttribute('id') ?? '', count: parseInt(o.getAttribute('count') ?? '0', 10),
      voters: childrenOf(o, 'voter').map((v) => ({ jid: v.getAttribute('jid') ?? '', nick: v.getAttribute('nick') ?? '' })),
    })),
  };
}

/** XEP-0201: the thread a message belongs to (here: the id of its first message). */
export const threadOf = (el: Element) => childText(el, 'thread') ?? undefined;
