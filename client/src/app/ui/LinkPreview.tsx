import { useEffect, useState } from 'react';
import { store, type UIMessage } from '../store';
import { x, child } from '../../xmpp';
import { t } from '../i18n';

export interface PreviewCard { url: string; site?: string; title?: string; description?: string; image?: string }

const cache = new Map<string, Promise<PreviewCard | null>>();
const urlRe = /\bhttps?:\/\/[^\s<>"'`]+/i;

/** The first link of a message worth a card ('' when none): not in code, not the attachment itself. */
export function previewableLink(m: UIMessage): string {
  if (!store.linkPreviews || !store.showPreviews || m.encrypted || m.retracted || m.system || m.poll || !m.body) return '';
  const text = m.body.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/<https?:[^>]*>/g, ' '); // <url>: no preview
  const u = urlRe.exec(text)?.[0].replace(/[.,;:!?)\]]+$/, '') ?? '';
  if (!u || (m.attachment && m.attachment.url === u)) return '';
  return u;
}

function load(url: string): Promise<PreviewCard | null> {
  let p = cache.get(url);
  if (!p) {
    p = store.client.conn.iq('get', store.client.conn.domain, x('preview', { xmlns: 'urn:xmppchat:preview:0', url }))
      .then((res: Element) => {
        const e = child(res, 'preview', 'urn:xmppchat:preview:0');
        if (!e || (!e.getAttribute('title') && !e.getAttribute('image'))) return null;
        const a = (k: string) => e.getAttribute(k) ?? undefined;
        return { url: a('url') ?? url, site: a('site'), title: a('title'), description: a('description'), image: a('image') };
      })
      .catch(() => null);
    cache.set(url, p);
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
  }
  return p;
}

/** Card under a message: site, title (link), description, picture. */
export function LinkPreview({ url }: { url: string }) {
  const [card, setCard] = useState<PreviewCard | null>(null);
  useEffect(() => {
    let alive = true;
    void load(url).then((c) => alive && setCard(c));
    return () => { alive = false; };
  }, [url]);
  if (!card) return null;
  const imageOnly = card.image && !card.title;
  return (
    <div className={'link-card' + (imageOnly ? ' image-only' : '')} data-url={card.url}>
      {card.site ? <div className="link-site">{card.site}</div> : null}
      {card.title ? <a className="link-title" href={card.url} target="_blank" rel="noopener noreferrer">{card.title}</a> : null}
      {card.description ? <div className="link-desc">{card.description}</div> : null}
      {card.image ? <a href={card.url} target="_blank" rel="noopener noreferrer" tabIndex={-1}><img className="link-img" src={card.image} alt={card.title ? '' : t("Aperçu du lien")} loading="lazy" referrerPolicy="no-referrer" onError={(e: any) => (e.currentTarget.style.display = 'none')} /></a> : null}
    </div>
  );
}
