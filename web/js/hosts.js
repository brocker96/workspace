/* Workspace — серверы (SSH/SFTP): общий список, настройки, вход по паролю/ключу из хранилища, проверка ключа хоста.
 * Используют «Файлы» (SFTP) и «Терминал». */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  const H = { list: [] };
  async function refresh() { try { H.list = (await api.get('files/hosts')).hosts; } catch { /* */ } return H.list; }
  async function forgetKey(ho) {
    if (!(await W.confirm('Сбросить ключ «' + ho.name + '»?', 'При следующем подключении снова покажу отпечаток — сверь его с сервером. Делай это, только если сервер переустанавливали.', 'Сбросить', true))) return;
    await api.post('files/hosts/' + ho.id + '/forget-key'); await refresh(); W.toast('Ключ сброшен', 'ok');
  }
  const VAULT_KIND = { ssh: 'SSH-ключ', login: 'логин и пароль' };
  function sheet(ho, onSaved) {
    const f = (ph, v, extra) => h('input.input', { placeholder: ph, value: v == null ? '' : v, autocapitalize: 'off', spellcheck: 'false', ...extra });
    const name = f('Мой VPS', ho && ho.name, { maxlength: '60' });
    const host = f('1.2.3.4 или example.com', ho && ho.host);
    const port = f('22', ho ? ho.port : 22, { inputmode: 'numeric' });
    const user = f('root', ho && ho.user);
    const root = f('домашняя папка', ho && ho.root);
    const vaultSel = h('select.input');
    const vaultBox = h('div.field', h('span', 'Пароль или ключ'), vaultSel);
    const fillVault = () => {
      const list = W.vaultEntries ? W.vaultEntries(['ssh', 'login']) : [];
      const open = W.vault && W.vault.key;
      vaultSel.replaceChildren(h('option', { value: '' }, 'Спрашивать при подключении (не сохраняется)'),
        ...list.sort((a, b) => (a.d.type === 'ssh' ? 0 : 1) - (b.d.type === 'ssh' ? 0 : 1) || String(a.d.name).localeCompare(String(b.d.name), 'ru'))
          .map((it) => h('option', { value: it.id }, (it.d.name || 'Без названия') + ' — ' + VAULT_KIND[it.d.type])),
        ho && ho.vault && !list.some((x) => x.id === ho.vault) ? h('option', { value: ho.vault }, open ? 'Запись не найдена в хранилище' : 'Запись из хранилища (оно закрыто)') : null);
      vaultSel.value = (ho && ho.vault) || '';
      vaultBox.querySelector('.f-vault-open')?.remove();
      if (!open) vaultBox.append(h('button.btn.ghost.sm.f-vault-open', { type: 'button', style: { justifySelf: 'start' }, onclick: async () => { if (await W.vaultEnsure()) fillVault(); } }, icon('unlock'), 'Выбрать из хранилища паролей'));
    };
    fillVault();
    // запись SSH вида root@1.2.3.4:22 — подставим адрес, пользователя и порт
    vaultSel.addEventListener('change', () => {
      const it = W.vaultEntries().find((x) => x.id === vaultSel.value);
      if (!it) return;
      const m = /^(?:([^@\s]+)@)?([^:\s]+)(?::(\d+))?$/.exec(String(it.d.host || '').trim());
      if (m) { if (!host.value) host.value = m[2]; if (!user.value && m[1]) user.value = m[1]; if (m[3] && (!port.value || port.value === '22')) port.value = m[3]; }
      if (!user.value && it.d.user) user.value = it.d.user;
      if (!name.value) name.value = it.d.name || '';
    });
    W.sheet({ title: ho ? 'Сервер «' + ho.name + '»' : 'Новый сервер', body: [
      h('p.muted', 'Подойдёт любой сервер с SSH — он появится и в «Файлах» (SFTP), и в «Терминале». Свой VPS тоже добавь сюда: адрес 127.0.0.1. Пароли и ключи сюда не сохраняются: их берём из хранилища паролей (оно шифруется в браузере) и держим в памяти только пока открыто подключение.'),
      h('label.field', h('span', 'Название'), name),
      h('div.form-2', h('label.field', h('span', 'Адрес'), host), h('label.field', h('span', 'Порт'), port)),
      h('div.form-2', h('label.field', h('span', 'Пользователь'), user), h('label.field', h('span', 'Папка'), root)),
      vaultBox,
      ho && ho.hostkey ? h('p.hint', icon('fingerprint'), ' Ключ сервера запомнен: ', h('code', ho.hostkey)) : null],
    actions: [{ label: 'Отмена', kind: 'ghost' }, { label: ho ? 'Сохранить' : 'Добавить', kind: 'primary', icon: 'check', onClick: async (close) => {
      const b = { name: name.value.trim(), host: host.value.trim(), port: +port.value || 22, user: user.value.trim(), root: root.value.trim(), vault: vaultSel.value || null };
      try {
        const r = ho ? await api.put('files/hosts/' + ho.id, b) : await api.post('files/hosts', b);
        close(); await refresh();
        if (onSaved) onSaved(r.host);
      } catch (e) { W.toast(e.message, 'bad'); }
    } }] });
  }
  /** спросить пароль или ключ один раз — нигде не сохраняется */
  function ask(ho) {
    return new Promise((resolve) => {
      let mode = 'pass', res = null;
      const pw = W.passwordInput({ placeholder: 'пароль ' + ho.user + '@' + ho.host, autocomplete: 'off' });
      const key = h('textarea.input.f-key', { placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----', spellcheck: 'false', autocapitalize: 'off', rows: '5' });
      const phrase = W.passwordInput({ placeholder: 'пароль ключа, если есть', autocomplete: 'off' });
      const passBox = h('label.field', h('span', 'Пароль'), pw);
      const keyBox = h('div', h('label.field', h('span', 'Закрытый ключ'), key), h('label.field', h('span', 'Пароль ключа'), phrase));
      keyBox.hidden = true;
      const seg = h('div.seg', [['pass', 'Пароль'], ['key', 'SSH-ключ']].map(([k, t]) => h('button' + (k === mode ? '.on' : ''), { type: 'button', onclick: () => {
        mode = k; seg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', (i === 0) === (k === 'pass'))); passBox.hidden = k !== 'pass'; keyBox.hidden = k === 'pass';
      } }, t)));
      const s = W.sheet({ title: 'Вход на «' + ho.name + '»', body: [seg, passBox, keyBox, h('p.hint', 'Не сохраняется. Чтобы не вводить каждый раз — положи пароль или ключ в «Пароли» и выбери запись в настройках сервера.')],
        onClose: () => resolve(res),
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Подключиться', kind: 'primary', icon: 'unlock', onClick: (close) => {
          res = mode === 'pass' ? (pw.input.value ? { password: pw.input.value } : null) : (key.value.trim() ? { privateKey: key.value.trim() + '\n', passphrase: phrase.input.value || undefined } : null);
          if (!res) return W.toast(mode === 'pass' ? 'Введи пароль' : 'Вставь ключ', 'bad');
          close();
        } }] });
      pw.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.el.querySelector('.btn.primary').click(); });
    });
  }
  function trust(ho, k) {
    return new Promise((resolve) => {
      let yes = false;
      W.sheet({ title: 'Первое подключение к «' + ho.name + '»', body: [
        h('p', 'Сервер представился ключом. Убедись, что это действительно твой сервер, а не подмена по дороге:'),
        h('div.code-box.f-fp', h('small', k.type || 'ключ'), h('b', k.fingerprint)),
        h('p.hint', 'На самом сервере выполни ', h('code', 'ssh-keygen -lf /etc/ssh/ssh_host_' + (/rsa/.test(k.type) ? 'rsa' : /ecdsa/.test(k.type) ? 'ecdsa' : 'ed25519') + '_key.pub'), ' — отпечатки должны совпасть. Дальше ключ запомнится, и о подмене я предупрежу.')],
      onClose: () => resolve(yes),
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Совпадает, подключиться', kind: 'primary', icon: 'check', onClick: (close) => { yes = true; close(); } }] });
    });
  }
  function changed(ho, k) {
    W.sheet({ title: '⚠️ Ключ сервера изменился', body: [
      h('p', 'Подключение к «' + ho.name + '» отклонено: сервер показал не тот ключ, что раньше. Так бывает после переустановки системы — или если кто-то подменяет соединение.'),
      h('div.code-box.f-fp', h('small', 'было'), h('b', k.known)), h('div.code-box.f-fp.bad', h('small', 'сейчас · ' + (k.type || '')), h('b', k.fingerprint)),
      h('p.hint', 'Если сервер не переустанавливали — не подключайся и проверь его. Бот уже написал об этом в Telegram.')],
    actions: [{ label: 'Закрыть', kind: 'ghost' }, { label: 'Сбросить запомненный ключ', kind: 'danger', onClick: async (close) => { close(); await forgetKey(ho); } }] });
  }
  /** креды: из записи хранилища (если привязана) или спросить один раз */
  async function creds(ho) {
    let c = null;
    if (ho.vault) {
      if (!(await W.vaultEnsure())) return null;
      const it = W.vaultEntries().find((x) => x.id === ho.vault);
      if (it) c = it.d.type === 'ssh' ? (it.d.privkey ? { privateKey: it.d.privkey, passphrase: it.d.passphrase || undefined } : null) : (it.d.pass ? { password: it.d.pass } : null);
      if (!c) W.toast(it ? 'В записи «' + (it.d.name || '') + '» нет пароля или ключа' : 'Запись в хранилище не найдена', 'bad');
    }
    return c || ask(ho);
  }
  /** подключение с повтором после подтверждения отпечатка: attempt(creds, trust) бросает ApiError-подобные ошибки */
  async function withTrust(ho, attempt) {
    const c = await creds(ho);
    if (!c) return false;
    let tr;
    for (let i = 0; i < 2; i++) {
      try { await attempt(c, tr); return true; } catch (e) {
        if (e.code === 'hostkey-new' && !tr) { if (!(await trust(ho, e.data))) return false; tr = e.data.fingerprint; continue; }
        if (e.code === 'hostkey-changed') { changed(ho, e.data); return false; }
        W.toast(e.message, 'bad');
        return false;
      }
    }
    return false;
  }
  Object.assign(H, { refresh, sheet, creds, ask, trust, changed, forgetKey, withTrust });
  W.hosts = H;
})();
