import { N_ } from './i18n';
// Emoji data for the picker and reactions, plus emoticon conversion (":)" → 🙂).

export const EMOJI_CATEGORIES: { id: string; label: string; icon: string; list: string }[] = [
  { id: 'smileys', label: N_("Émotions"), icon: '😀', list: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 🫠 😉 😊 😇 🥰 😍 🤩 😘 😗 ☺️ 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🫢 🫣 🤫 🤔 🫡 🤐 🤨 😐 😑 😶 🫥 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 🫤 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 🥹 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👹 👺 👻 👽 👾 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾 🙈 🙉 🙊' },
  { id: 'people', label: N_("Gestes et personnes"), icon: '👋', list: '👋 🤚 🖐️ ✋ 🖖 🫱 🫲 👌 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 🖕 👇 ☝️ 🫵 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 🫶 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦾 🦵 🦶 👂 🦻 👃 🧠 🫀 🫁 🦷 🦴 👀 👁️ 👅 👄 🫦 👶 🧒 👦 👧 🧑 👱 👨 🧔 👩 🧓 👴 👵 🙍 🙎 🙅 🙆 💁 🙋 🧏 🙇 🤦 🤷 👮 🕵️ 💂 🥷 👷 🤴 👸 👳 👲 🧕 🤵 👰 🤰 🤱 👼 🎅 🤶 🦸 🦹 🧙 🧚 🧛 🧜 🧝 🧞 🧟 💆 💇 🚶 🧍 🧎 🏃 💃 🕺 👯 🧖 🧗 🤺 🏇 ⛷️ 🏂 🏌️ 🏄 🚣 🏊 ⛹️ 🏋️ 🚴 🚵 🤸 🤼 🤽 🤾 🤹 🧘 🛀 🛌 👭 👫 👬 💏 💑 👪' },
  { id: 'hearts', label: N_("Cœurs et symboles"), icon: '❤️', list: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 🩷 🩵 🩶 💔 ❤️‍🔥 ❤️‍🩹 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💌 💋 💯 💢 💥 💫 💦 💨 🕳️ 💬 👁️‍🗨️ 🗨️ 🗯️ 💭 💤 ✨ ⭐ 🌟 🔥 🎉 🎊 ✅ ☑️ ✔️ ❌ ❎ ➕ ➖ ➗ ✖️ ❓ ❔ ❕ ❗ ‼️ ⁉️ ⚠️ 🚫 ⛔ 📛 🔞 ♻️ 🆗 🆕 🆒 🆓 🆙 🔴 🟠 🟡 🟢 🔵 🟣 🟤 ⚫ ⚪ 🟥 🟧 🟨 🟩 🟦 🟪 🟫 ⬛ ⬜ 🔶 🔷 🔸 🔹 🔺 🔻 💠 🔘 🔳 🔲 🎵 🎶 ➡️ ⬅️ ⬆️ ⬇️ ↗️ ↘️ ↙️ ↖️ ↕️ ↔️ 🔄 🔁 🔂 ▶️ ⏸️ ⏹️ ⏺️ ⏭️ ⏮️ ⏩ ⏪ 🔀 ℹ️ 🔤 #️⃣ *️⃣ 0️⃣ 1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣ 6️⃣ 7️⃣ 8️⃣ 9️⃣ 🔟 ©️ ®️ ™️' },
  { id: 'nature', label: N_("Animaux et nature"), icon: '🐶', list: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐻‍❄️ 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🪱 🐛 🦋 🐌 🐞 🐜 🪰 🪲 🦟 🦗 🕷️ 🦂 🐢 🐍 🦎 🦖 🦕 🐙 🦑 🦐 🦞 🦀 🐡 🐠 🐟 🐬 🐳 🐋 🦈 🦭 🐊 🐅 🐆 🦓 🦍 🦧 🦣 🐘 🦛 🦏 🐪 🐫 🦒 🦘 🦬 🐃 🐂 🐄 🐎 🐖 🐏 🐑 🦙 🐐 🦌 🐕 🐩 🦮 🐈 🐈‍⬛ 🪶 🐓 🦃 🦤 🦚 🦜 🦢 🦩 🕊️ 🐇 🦝 🦨 🦡 🦫 🦦 🦥 🐁 🐀 🐿️ 🦔 🐾 🐉 🐲 🌵 🎄 🌲 🌳 🌴 🪵 🌱 🌿 ☘️ 🍀 🎍 🪴 🎋 🍃 🍂 🍁 🍄 🐚 🪨 🌾 💐 🌷 🌹 🥀 🌺 🌸 🌼 🌻 🌞 🌝 🌛 🌜 🌚 🌕 🌖 🌗 🌘 🌑 🌒 🌓 🌔 🌙 🌎 🌍 🌏 🪐 💫 ⭐ 🌟 ✨ ⚡ ☄️ 💥 🔥 🌪️ 🌈 ☀️ 🌤️ ⛅ 🌥️ ☁️ 🌦️ 🌧️ ⛈️ 🌩️ 🌨️ ❄️ ☃️ ⛄ 🌬️ 💨 💧 💦 ☔ ☂️ 🌊 🌫️' },
  { id: 'food', label: N_("Nourriture"), icon: '🍕', list: '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🥬 🥒 🌶️ 🫑 🌽 🥕 🫒 🧄 🧅 🥔 🍠 🥐 🥯 🍞 🥖 🥨 🧀 🥚 🍳 🧈 🥞 🧇 🥓 🥩 🍗 🍖 🦴 🌭 🍔 🍟 🍕 🫓 🥪 🥙 🧆 🌮 🌯 🫔 🥗 🥘 🫕 🥫 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🦪 🍤 🍙 🍚 🍘 🍥 🥠 🥮 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🌰 🥜 🍯 🥛 🍼 🫖 ☕ 🍵 🧃 🥤 🧋 🍶 🍺 🍻 🥂 🍷 🥃 🍸 🍹 🧉 🍾 🧊 🥄 🍴 🍽️ 🥣 🥡 🥢 🧂' },
  { id: 'activities', label: N_("Activités"), icon: '⚽', list: '⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🪀 🏓 🏸 🏒 🏑 🥍 🏏 🪃 🥅 ⛳ 🪁 🏹 🎣 🤿 🥊 🥋 🎽 🛹 🛼 🛷 ⛸️ 🥌 🎿 ⛷️ 🏂 🪂 🏋️ 🤼 🤸 ⛹️ 🤺 🤾 🏌️ 🏇 🧘 🏄 🏊 🤽 🚣 🧗 🚵 🚴 🏆 🥇 🥈 🥉 🏅 🎖️ 🏵️ 🎗️ 🎫 🎟️ 🎪 🤹 🎭 🩰 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🪘 🎷 🎺 🪗 🎸 🪕 🎻 🎲 ♟️ 🎯 🎳 🎮 🕹️ 🎰 🧩' },
  { id: 'travel', label: N_("Voyages et lieux"), icon: '✈️', list: '🚗 🚕 🚙 🚌 🚎 🏎️ 🚓 🚑 🚒 🚐 🛻 🚚 🚛 🚜 🦯 🦽 🦼 🛴 🚲 🛵 🏍️ 🛺 🚨 🚔 🚍 🚘 🚖 🚡 🚠 🚟 🚃 🚋 🚞 🚝 🚄 🚅 🚈 🚂 🚆 🚇 🚊 🚉 ✈️ 🛫 🛬 🛩️ 💺 🛰️ 🚀 🛸 🚁 🛶 ⛵ 🚤 🛥️ 🛳️ ⛴️ 🚢 ⚓ 🪝 ⛽ 🚧 🚦 🚥 🚏 🗺️ 🗿 🗽 🗼 🏰 🏯 🏟️ 🎡 🎢 🎠 ⛲ ⛱️ 🏖️ 🏝️ 🏜️ 🌋 ⛰️ 🏔️ 🗻 🏕️ ⛺ 🛖 🏠 🏡 🏘️ 🏚️ 🏗️ 🏭 🏢 🏬 🏣 🏤 🏥 🏦 🏨 🏪 🏫 🏩 💒 🏛️ ⛪ 🕌 🕍 🛕 🕋 ⛩️ 🛤️ 🛣️ 🗾 🎑 🏞️ 🌅 🌄 🌠 🎇 🎆 🌇 🌆 🏙️ 🌃 🌌 🌉 🌁' },
  { id: 'objects', label: N_("Objets"), icon: '💡', list: '⌚ 📱 📲 💻 ⌨️ 🖥️ 🖨️ 🖱️ 🖲️ 🕹️ 🗜️ 💽 💾 💿 📀 📼 📷 📸 📹 🎥 📽️ 🎞️ 📞 ☎️ 📟 📠 📺 📻 🎙️ 🎚️ 🎛️ 🧭 ⏱️ ⏲️ ⏰ 🕰️ ⌛ ⏳ 📡 🔋 🪫 🔌 💡 🔦 🕯️ 🪔 🧯 🛢️ 💸 💵 💴 💶 💷 🪙 💰 💳 💎 ⚖️ 🪜 🧰 🪛 🔧 🔨 ⚒️ 🛠️ ⛏️ 🪚 🔩 ⚙️ 🪤 🧱 ⛓️ 🧲 🔫 💣 🧨 🪓 🔪 🗡️ ⚔️ 🛡️ 🚬 ⚰️ 🪦 ⚱️ 🏺 🔮 📿 🧿 💈 ⚗️ 🔭 🔬 🕳️ 🩹 🩺 💊 💉 🩸 🧬 🦠 🧫 🧪 🌡️ 🧹 🪠 🧺 🧻 🚽 🚰 🚿 🛁 🛀 🧼 🪥 🪒 🧽 🪣 🧴 🛎️ 🔑 🗝️ 🚪 🪑 🛋️ 🛏️ 🛌 🧸 🪆 🖼️ 🪞 🪟 🛍️ 🛒 🎁 🎈 🎏 🎀 🪄 🪅 🎊 🎉 🎎 🏮 🎐 🧧 ✉️ 📩 📨 📧 💌 📥 📤 📦 🏷️ 🪧 📪 📫 📬 📭 📮 📯 📜 📃 📄 📑 🧾 📊 📈 📉 🗒️ 🗓️ 📆 📅 🗑️ 📇 🗃️ 🗳️ 🗄️ 📋 📁 📂 🗂️ 🗞️ 📰 📓 📔 📒 📕 📗 📘 📙 📚 📖 🔖 🧷 🔗 📎 🖇️ 📐 📏 🧮 📌 📍 ✂️ 🖊️ 🖋️ ✒️ 🖌️ 🖍️ 📝 ✏️ 🔍 🔎 🔏 🔐 🔒 🔓' },
  { id: 'flags', label: N_("Drapeaux"), icon: '🏁', list: '🏁 🚩 🎌 🏴 🏳️ 🏳️‍🌈 🏳️‍⚧️ 🏴‍☠️ 🇫🇷 🇧🇪 🇨🇭 🇨🇦 🇱🇺 🇲🇨 🇩🇪 🇮🇹 🇪🇸 🇵🇹 🇬🇧 🇮🇪 🇳🇱 🇦🇹 🇵🇱 🇸🇪 🇳🇴 🇩🇰 🇫🇮 🇬🇷 🇺🇦 🇷🇴 🇨🇿 🇭🇺 🇺🇸 🇲🇽 🇧🇷 🇦🇷 🇨🇱 🇨🇴 🇵🇪 🇲🇦 🇩🇿 🇹🇳 🇸🇳 🇨🇮 🇨🇲 🇨🇩 🇲🇬 🇭🇹 🇷🇪 🇬🇵 🇲🇶 🇳🇨 🇵🇫 🇯🇵 🇨🇳 🇰🇷 🇮🇳 🇻🇳 🇹🇷 🇮🇱 🇱🇧 🇪🇺 🇺🇳' },
];

/** French and English keywords for search (most used emojis). */
const KEYWORDS: Record<string, string> = {
  '😀': 'sourire content smile', '😂': 'rire larmes mdr lol joy', '🤣': 'mort de rire rofl', '😊': 'sourire timide blush', '😍': 'amour yeux coeur love',
  '🥰': 'amour coeurs', '😘': 'bisou kiss', '😉': 'clin oeil wink', '😎': 'lunettes cool', '🤔': 'réfléchir pensif think', '😐': 'neutre', '🙄': 'yeux au ciel',
  '😴': 'dormir sommeil sleep', '😢': 'triste pleurer sad cry', '😭': 'pleurer sanglot cry', '😡': 'colère énervé angry', '😱': 'peur cri scream', '😳': 'gêne rougir',
  '🥺': 'supplier please', '🤯': 'explosion tête mind blown', '🥳': 'fête anniversaire party', '😇': 'ange innocent', '🤗': 'câlin hug', '🤫': 'chut silence',
  '🙃': 'à l’envers', '😏': 'narquois', '😬': 'grimace oups', '🤢': 'malade nausée', '🤮': 'vomir', '😷': 'masque malade', '💀': 'mort crâne skull', '💩': 'caca',
  '👍': 'pouce oui ok like', '👎': 'pouce non dislike', '👏': 'applaudir bravo clap', '🙏': 'merci prier svp please', '🙌': 'hourra', '👋': 'salut coucou bonjour wave',
  '👌': 'ok parfait', '✌️': 'paix victoire', '🤞': 'doigts croisés chance', '💪': 'muscle force', '🤝': 'poignée de main accord deal', '👀': 'yeux regarder',
  '🤷': 'hausser épaules sais pas', '🤦': 'facepalm', '❤️': 'coeur amour love heart', '💔': 'coeur brisé', '💯': 'cent parfait', '🔥': 'feu fire génial',
  '✨': 'étincelles', '⭐': 'étoile star', '🎉': 'fête bravo tada party', '✅': 'valider oui check', '❌': 'non croix erreur', '⚠️': 'attention warning',
  '❓': 'question', '🐶': 'chien dog', '🐱': 'chat cat', '🦊': 'renard fox', '🐼': 'panda', '🦄': 'licorne unicorn', '🌈': 'arc-en-ciel rainbow',
  '☀️': 'soleil sun', '🌧️': 'pluie rain', '❄️': 'neige snow', '🍕': 'pizza', '🍔': 'burger', '🍟': 'frites', '🍺': 'bière beer', '🍷': 'vin wine', '☕': 'café coffee',
  '🎂': 'gâteau anniversaire cake', '🍰': 'gâteau', '🥐': 'croissant', '🧀': 'fromage', '🥖': 'baguette pain', '⚽': 'foot football ballon', '🎮': 'jeu vidéo manette game',
  '🏆': 'coupe trophée victoire', '🎵': 'musique note', '🎧': 'casque musique', '🚀': 'fusée rocket', '✈️': 'avion', '🚗': 'voiture', '🏠': 'maison home',
  '💻': 'ordinateur pc laptop', '📱': 'téléphone mobile', '💡': 'idée ampoule', '🎁': 'cadeau gift', '📎': 'trombone pièce jointe', '🔒': 'cadenas verrou',
  '🇫🇷': 'france drapeau', '🏁': 'drapeau arrivée',
};

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🎉'];

export const emojisOf = (list: string) => list.split(' ').filter(Boolean);

export function searchEmoji(q: string): string[] {
  q = q.trim().toLowerCase();
  if (!q) return [];
  return Object.entries(KEYWORDS).filter(([, k]) => k.toLowerCase().includes(q)).map(([e]) => e);
}

const RECENT_KEY = 'xmppchat.recentEmoji';
export function recentEmoji(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
  } catch {
    return [];
  }
}
export function rememberEmoji(e: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, 24)));
  } catch {}
}

/** Emoticons and short codes typed in a message, converted when it is sent. */
const EMOTICONS: Record<string, string> = {
  ':)': '🙂', ':-)': '🙂', ':D': '😄', ':-D': '😄', 'xD': '😆', 'XD': '😆', ';)': '😉', ';-)': '😉', ':(': '🙁', ':-(': '🙁',
  ":'(": '😢', ':P': '😛', ':-P': '😛', ':p': '😛', ':o': '😮', ':O': '😮', ':-O': '😮', ':|': '😐', ':/': '😕', '<3': '❤️', '</3': '💔',
  'B)': '😎', '8)': '😎', ':*': '😘', '^^': '😊', 'o/': '👋', ':@': '😡',
};
const SHORTCODES: Record<string, string> = {
  '+1': '👍', thumbsup: '👍', '-1': '👎', thumbsdown: '👎', heart: '❤️', coeur: '❤️', joy: '😂', mdr: '😂', smile: '😄', sourire: '😄', wink: '😉',
  fire: '🔥', feu: '🔥', tada: '🎉', fete: '🎉', fête: '🎉', clap: '👏', bravo: '👏', pray: '🙏', merci: '🙏', thinking: '🤔', cry: '😢', sob: '😭',
  ok: '👌', wave: '👋', salut: '👋', eyes: '👀', '100': '💯', rocket: '🚀', star: '⭐', check: '✅', x: '❌', skull: '💀', poop: '💩', party: '🥳',
  sunglasses: '😎', cool: '😎', rage: '😡', scream: '😱', shrug: '🤷', facepalm: '🤦', love: '😍', kiss: '😘', sleep: '😴', beer: '🍺', biere: '🍺',
  coffee: '☕', cafe: '☕', pizza: '🍕', gift: '🎁', cadeau: '🎁', cake: '🎂', gateau: '🎂', sun: '☀️', soleil: '☀️', france: '🇫🇷',
};

export function convertEmoticons(text: string): string {
  // never inside links or code
  if (/```|`/.test(text)) return text;
  return text
    .split(/(\s+)/)
    .map((w) => {
      if (/^https?:\/\//.test(w)) return w;
      if (EMOTICONS[w]) return EMOTICONS[w];
      return w.replace(/:([a-z0-9_+\-éè]+):/gi, (m, code) => SHORTCODES[code.toLowerCase()] ?? m);
    })
    .join('');
}

/** A message made only of a few emojis is shown bigger. */
export function isEmojiOnly(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 32) return false;
  return /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️|⃣|[#*0-9]️?⃣|\s)+$/u.test(t) && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(t);
}
