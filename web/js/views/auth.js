/* Workspace — первая установка и вход */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;

  function shell(card, wide) {
    return h('div.auth', h('div.auth-card.glass' + (wide ? '.wide' : ''), card));
  }
  function errBox() { return h('div.error-box', { role: 'alert' }); }
  function busy(btn, on, label) {
    btn.disabled = on;
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Секунду…'; } else if (btn.dataset.label) btn.textContent = btn.dataset.label;
  }
  function qrNode(text) {
    const box = h('div.qr');
    if (window.qrcode) {
      const q = window.qrcode(0, 'M');
      q.addData(text);
      q.make();
      box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    }
    return box;
  }
  function codeInput() {
    return h('input.input.code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', pattern: '[0-9]*',
      oninput: (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); } });
  }
  function recoveryView(codes, onDone, doneLabel) {
    const text = 'Workspace — коды восстановления\nКаждый код работает один раз вместо кода 2FA.\n\n' + codes.join('\n') + '\n';
    let saved = false;
    const go = h('button.btn.primary.lg.block', { type: 'button', disabled: true, onclick: onDone }, doneLabel || 'Я сохранил коды — войти');
    const mark = () => { saved = true; go.disabled = false; };
    return [
      h('div.auth-head', W.logo(true, ''), h('h1', 'Коды восстановления'), h('p', 'Если потеряешь телефон с аутентификатором — войдёшь по одному из этих кодов. Сохрани их вне этого сервера.')),
      h('div.auth-form',
        h('div.codes.num', codes.map((c) => h('span', c))),
        h('div.row', h('button.btn.grow', { type: 'button', onclick: () => { W.copy(codes.join('\n'), 'Коды скопированы'); mark(); } }, icon('copy'), 'Скопировать'),
          h('button.btn.grow', { type: 'button', onclick: () => { W.download('workspace-recovery-codes.txt', text); mark(); } }, icon('download'), 'Скачать')),
        go),
    ];
  }

  /* ---------- установка ---------- */
  W.views.setup = function () {
    const root = h('div');
    const S = { step: 1, token: W.query().get('token') || '' };
    const steps = () => h('div.steps', [1, 2, 3].map((i) => h('i' + (i <= S.step ? '.on' : ''))));
    function render(...nodes) { W.clear(root).appendChild(shell([steps(), ...nodes])); }

    function step1() {
      S.step = 1;
      const err = errBox();
      const token = h('input.input.mono', { value: S.token, placeholder: 'ключ из вывода install.sh', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
      const user = h('input.input', { placeholder: 'например, brocker', autocomplete: 'username', spellcheck: 'false', autocapitalize: 'off' });
      const pw = W.passwordInput({ autocomplete: 'new-password', placeholder: 'минимум 12 символов' });
      const pw2 = W.passwordInput({ autocomplete: 'new-password', placeholder: 'ещё раз' });
      const btn = h('button.btn.primary.lg.block', { type: 'submit' }, 'Дальше');
      const form = h('form.auth-form', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        if (pw.input.value !== pw2.input.value) { err.textContent = 'Пароли не совпадают'; return; }
        busy(btn, true);
        try {
          const r = await api.post('setup/start', { token: token.value.trim(), username: user.value.trim(), password: pw.input.value });
          S.token = token.value.trim(); S.ticket = r.ticket; S.secret = r.secret; S.uri = r.uri; S.username = user.value.trim();
          step2();
        } catch (e2) { err.textContent = e2.message; busy(btn, false); }
      } },
        h('label.field', h('span', 'Ключ установки'), token),
        h('label.field', h('span', 'Логин'), user),
        h('label.field', h('span', 'Пароль'), pw),
        h('label.field', h('span', 'Повтори пароль'), pw2),
        err, btn);
      render(h('div.auth-head', W.logo(true, ''), h('h1', 'Добро пожаловать'), h('p', 'Создадим владельца Workspace. Аккаунт будет один — твой.')), form);
      (S.token ? user : token).focus();
    }
    function step2() {
      S.step = 2;
      const err = errBox();
      const code = codeInput();
      const btn = h('button.btn.primary.lg.block', { type: 'submit' }, 'Подтвердить');
      const form = h('form.auth-form', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = ''; busy(btn, true);
        try { const r = await api.post('setup/finish', { ticket: S.ticket, code: code.value }); step3(r.recovery); }
        catch (e2) { err.textContent = e2.message; busy(btn, false); code.select(); }
      } },
        qrNode(S.uri),
        h('div.secret', h('span', S.secret.replace(/(.{4})/g, '$1 ').trim()), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать ключ', onclick: () => W.copy(S.secret, 'Ключ скопирован') }, icon('copy'))),
        W.isPhone() ? h('a.btn.block', { href: S.uri }, icon('phone'), 'Открыть в приложении') : null,
        h('label.field', h('span', 'Код из приложения'), code),
        err, btn);
      render(h('div.auth-head', h('h1', 'Двухфакторная защита'), h('p', 'Отсканируй QR в Google Authenticator, Aegis, 2FAS или Bitwarden и введи 6 цифр.')), form);
      code.focus();
    }
    function step3(codes) {
      S.step = 3;
      localStorage.setItem('ws:lastUser', S.username);
      render(...recoveryView(codes, () => { location.hash = '#/'; W.boot(); }));
    }
    step1();
    return { el: root, chrome: false };
  };

  /* ---------- вход ---------- */
  W.views.login = function () {
    const root = h('div');
    let ticket = null;
    function stepPassword() {
      const err = errBox();
      const user = h('input.input', { placeholder: 'логин', autocomplete: 'username', spellcheck: 'false', autocapitalize: 'off', value: localStorage.getItem('ws:lastUser') || '' });
      const pw = W.passwordInput({ placeholder: 'пароль' });
      const btn = h('button.btn.primary.lg.block', { type: 'submit' }, 'Войти');
      const form = h('form.auth-form', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = ''; busy(btn, true);
        try { const r = await api.post('login', { username: user.value.trim(), password: pw.input.value }); ticket = r.ticket; localStorage.setItem('ws:lastUser', user.value.trim()); stepCode(); }
        catch (e2) { err.textContent = e2.message; busy(btn, false); pw.input.select(); }
      } },
        h('label.field', h('span', 'Логин'), user),
        h('label.field', h('span', 'Пароль'), pw),
        err, btn);
      W.clear(root).appendChild(shell([
        h('div.auth-head', W.logo(true, ''), h('h1', 'Workspace'), h('p', 'Личное рабочее пространство')),
        form,
        h('div.auth-foot', icon('shieldCheck'), 'Защищено 2FA · о каждом входе узнаёт Telegram'),
      ]));
      (user.value ? pw.input : user).focus();
    }
    function stepCode() {
      const err = errBox();
      let recovery = false;
      const code = codeInput();
      const rec = h('input.input.mono', { placeholder: 'xxxxx-xxxxx', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', hidden: true });
      const toggle = h('button.btn.ghost.sm', { type: 'button', onclick: () => { recovery = !recovery; code.hidden = recovery; rec.hidden = !recovery; toggle.textContent = recovery ? 'Ввести код из приложения' : 'Нет телефона? Код восстановления'; (recovery ? rec : code).focus(); } }, 'Нет телефона? Код восстановления');
      const btn = h('button.btn.primary.lg.block', { type: 'submit' }, 'Подтвердить');
      const submit = async () => {
        err.textContent = ''; busy(btn, true);
        try {
          const r = await api.post('login/code', { ticket, code: recovery ? rec.value : code.value });
          if (r.recoveryUsed) W.toast('Вход по коду восстановления. Осталось кодов: ' + r.recoveryLeft, r.recoveryLeft < 3 ? 'bad' : 'ok');
          W.boot();
        } catch (e2) {
          err.textContent = e2.message; busy(btn, false);
          if (/войди заново|Время вышло/.test(e2.message)) setTimeout(stepPassword, 1200); else (recovery ? rec : code).select();
        }
      };
      code.addEventListener('input', () => { if (code.value.length === 6) submit(); });
      const form = h('form.auth-form', { onsubmit: (e) => { e.preventDefault(); submit(); } }, code, rec, err, btn, h('div.row', { style: { justifyContent: 'center' } }, toggle));
      W.clear(root).appendChild(shell([
        h('div.auth-head', W.logo(true, ''), h('h1', 'Код подтверждения'), h('p', '6 цифр из приложения-аутентификатора')),
        form,
        h('div.auth-foot', h('button.btn.ghost.sm', { type: 'button', onclick: stepPassword }, icon('left'), 'Другой аккаунт')),
      ]));
      code.focus();
    }
    stepPassword();
    return { el: root, chrome: false };
  };
  /* ---------- приглашение гостя: свой пароль → 2FA → коды восстановления ---------- */
  W.views.invite = function () {
    const root = h('div');
    const S = { step: 1, token: W.query().get('token') || '' };
    const steps = () => h('div.steps', [1, 2, 3].map((i) => h('i' + (i <= S.step ? '.on' : ''))));
    const render = (...nodes) => W.clear(root).appendChild(shell([steps(), ...nodes]));
    const dead = (msg) => W.clear(root).appendChild(shell([h('div.auth-head', W.logo(true, ''), h('h1', 'Приглашение не работает'), h('p', msg)),
      h('a.btn.primary.lg.block', { href: '#/' }, 'Ко входу')]));
    async function step1() {
      let info;
      try { info = await api.get('invite?token=' + encodeURIComponent(S.token)); } catch (e) { return dead(e.message); }
      S.username = info.username;
      const err = errBox();
      const pw = W.passwordInput({ autocomplete: 'new-password', placeholder: 'минимум 12 символов' });
      const pw2 = W.passwordInput({ autocomplete: 'new-password', placeholder: 'ещё раз' });
      const btn = h('button.btn.primary.lg.block', { type: 'submit' }, 'Дальше');
      const form = h('form.auth-form', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        if (pw.input.value !== pw2.input.value) { err.textContent = 'Пароли не совпадают'; return; }
        busy(btn, true);
        try { const r = await api.post('invite/start', { token: S.token, password: pw.input.value }); S.ticket = r.ticket; S.secret = r.secret; S.uri = r.uri; step2(); }
        catch (e2) { err.textContent = e2.message; busy(btn, false); }
      } },
        h('label.field', h('span', 'Логин'), h('input.input', { value: info.username, readonly: true, autocomplete: 'username' })),
        h('label.field', h('span', 'Придумай пароль'), pw),
        h('label.field', h('span', 'Повтори пароль'), pw2),
        err, btn);
      render(h('div.auth-head', W.logo(true, ''), h('h1', 'Тебя пригласили'), h('p', (info.owner ? info.owner + ' даёт' : 'Тебе дают') + ' доступ к серверам в Workspace. Задай пароль и включи 2FA — это займёт минуту.')), form);
      pw.input.focus();
    }
    function step2() {
      S.step = 2;
      const err = errBox();
      const code = codeInput();
      const btn = h('button.btn.primary.lg.block', { type: 'submit' }, 'Подтвердить');
      const form = h('form.auth-form', { onsubmit: async (e) => {
        e.preventDefault(); err.textContent = ''; busy(btn, true);
        try { const r = await api.post('invite/finish', { ticket: S.ticket, code: code.value }); step3(r); }
        catch (e2) { err.textContent = e2.message; busy(btn, false); code.select(); }
      } },
        qrNode(S.uri),
        h('div.secret', h('span', S.secret.replace(/(.{4})/g, '$1 ').trim()), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать ключ', onclick: () => W.copy(S.secret, 'Ключ скопирован') }, icon('copy'))),
        W.isPhone() ? h('a.btn.block', { href: S.uri }, icon('phone'), 'Открыть в приложении') : null,
        h('label.field', h('span', 'Код из приложения'), code),
        err, btn);
      render(h('div.auth-head', h('h1', 'Двухфакторная защита'), h('p', 'Отсканируй QR в Google Authenticator, Aegis, 2FAS или Bitwarden и введи 6 цифр.')), form);
      code.focus();
    }
    function step3(r) {
      S.step = 3;
      localStorage.setItem('ws:lastUser', S.username);
      // шлюз включён: в панель дальше — только через пропуск WireGuard
      const finish = () => {
        if (!r.gate) { location.hash = '#/m/servers'; W.boot(); return; }
        render(h('div.auth-head', W.logo(true, ''), h('h1', 'Почти готово'), h('p', r.pass ? 'Включи пропуск в приложении WireGuard и открой ' + location.host + ' ещё раз — войдёшь своим логином, паролем и кодом.' : 'Панель открывается только через пропуск. Попроси его у владельца — без него дальше не пустит.')),
          h('a.btn.primary.lg.block', { href: '/' }, 'Открыть панель'));
      };
      const codes = () => render(...recoveryView(r.recovery, finish, r.gate ? 'Я сохранил коды' : 'Я сохранил коды — к серверам'));
      if (!r.pass) return codes();
      render(h('div.auth-head', W.logo(true, ''), h('h1', 'Твой пропуск'), h('p', 'Панель видна только через пропуск. Поставь WireGuard (App Store, Google Play, wireguard.com) и добавь его: на телефоне — «Сканировать QR», на компьютере — файлом.')),
        h('div.auth-form',
          h('div.gate-invite', qrNode(r.pass.config),
            h('div.row', h('button.btn.grow', { type: 'button', onclick: () => W.download(r.pass.file || 'workspace-pass.conf', r.pass.config) }, icon('download'), 'Скачать .conf'),
              h('button.btn.grow', { type: 'button', onclick: () => W.copy(r.pass.config, 'Пропуск скопирован') }, icon('copy'), 'Скопировать'))),
          h('p.muted.small', 'Показываем один раз. Через пропуск идут только запросы к этому серверу — остальной интернет как обычно.'),
          h('button.btn.primary.lg.block', { type: 'button', onclick: codes }, 'Добавил — дальше')));
    }
    if (!S.token) dead('В ссылке нет ключа приглашения.'); else step1();
    return { el: root, chrome: false };
  };
  W.recoveryView = recoveryView;
  W.codeInput = codeInput;
})();
