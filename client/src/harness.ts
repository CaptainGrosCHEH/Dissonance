// Test harness: exposes the XMPP library on window for automated browser tests.
import * as XMPP from './xmpp';

(window as unknown as { XMPP: typeof XMPP }).XMPP = XMPP;
document.body.dataset.ready = '1';
