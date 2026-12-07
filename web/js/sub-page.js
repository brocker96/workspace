/* Страница устройства VPN: кнопка «Скопировать ссылку» (страница без входа, отдаётся по ссылке-подписке) */
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
  const text = b.getAttribute('data-copy');
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); } finally { t.remove(); }
  }
  const was = b.textContent; b.textContent = 'Скопировано ✓'; b.classList.add('done');
  setTimeout(() => { b.textContent = was; b.classList.remove('done'); }, 2000);
}));
