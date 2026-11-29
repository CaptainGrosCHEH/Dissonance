'use strict';
const q = new URLSearchParams(location.search);
document.getElementById('server').textContent = q.get('server') || '';
document.getElementById('error').textContent = q.get('error') || '';
document.getElementById('retry').onclick = () => window.setup.retry();
document.getElementById('change').onclick = () => window.setup.change();
let left = 15;
setInterval(() => {
  left -= 1;
  document.getElementById('left').textContent = String(Math.max(0, left));
  if (left === 0) window.setup.retry();
}, 1000);
