'use strict';
let sources = [];
let kind = 'screen';
let chosen = '';
const list = document.getElementById('list');
const share = document.getElementById('share');
function render() {
  list.textContent = '';
  for (const s of sources.filter((x) => x.screen === (kind === 'screen'))) {
    const b = document.createElement('button');
    b.className = 'src' + (s.id === chosen ? ' on' : '');
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(s.id === chosen));
    const img = document.createElement('img');
    img.src = s.thumb;
    img.alt = '';
    const name = document.createElement('span');
    name.textContent = s.name;
    b.append(img, name);
    b.onclick = () => ((chosen = s.id), (share.disabled = false), render());
    b.ondblclick = () => window.picker.choose(s.id);
    list.append(b);
  }
}
for (const t of document.querySelectorAll('.tab')) {
  t.onclick = () => {
    kind = t.dataset.kind;
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x === t));
    render();
  };
}
share.onclick = () => chosen && window.picker.choose(chosen);
document.getElementById('cancel').onclick = () => window.picker.choose('');
document.addEventListener('keydown', (e) => e.key === 'Escape' && window.picker.choose(''));
window.picker.sources().then((s) => {
  sources = s;
  if (sources.length === 1) chosen = sources[0].id;
  share.disabled = !chosen;
  render();
});
