'use strict';
const $ = (id) => document.getElementById(id);
const current = new URLSearchParams(location.search).get('current');
if (current) {
  $('url').value = current;
  $('cancel').hidden = false;
  $('cancel').onclick = () => window.setup.retry();
}
$('form').onsubmit = async (e) => {
  e.preventDefault();
  $('error').textContent = '';
  $('go').disabled = true;
  $('go').textContent = 'Vérification…';
  const r = await window.setup.check($('url').value.trim());
  if (!r.ok) {
    $('error').textContent = r.error;
  } else if (r.insecure && !confirm(`${r.name || r.domain} n’utilise pas HTTPS : les échanges ne seront pas chiffrés sur le réseau. Continuer quand même ?`)) {
    // stays on this page
  } else {
    await window.setup.save(r.url, $('autostart').checked);
    return;
  }
  $('go').disabled = false;
  $('go').textContent = 'Se connecter';
};
