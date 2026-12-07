/* Workspace — Minecraft в «Коде»: мастер нового плагина (Paper / Spigot / Velocity на Maven), шаблоны кода Bukkit
 * и проверка plugin.yml — как плагин «Minecraft Development» для IntelliJ, только в браузере. */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;

  /** мастер: onDone({path, main}) */
  W.mcWizard = function (onDone) {
    const f = { platform: 'paper', name: '', group: localStorage.getItem('ws:mcGroup') || 'me.dev', version: '', author: localStorage.getItem('ws:mcAuthor') || '', description: '', path: '/', command: true, listener: true, config: true };
    let vers = null;
    const plats = h('div.mc-plats');
    const verSel = h('select.input', { onchange: (e) => { f.version = e.target.value; javaNote(); } });
    const java = h('span.faint');
    const javaNote = () => { const v = vers && (vers[f.platform] || []).find((x) => x.v === f.version); java.textContent = v ? 'Java ' + v.java + (v.java >= 25 ? ' — на сервере нужна Java 25+' : '') : ''; };
    const paintPlats = () => W.append(W.clear(plats), ...[['paper', 'Paper', 'Плагин для Paper/Purpur/Folia. Adventure, современный API'], ['spigot', 'Spigot', 'Классический Bukkit/Spigot API'], ['velocity', 'Velocity', 'Плагин для прокси Velocity']].map(([k, n, d]) =>
      h('button.mc-plat' + (f.platform === k ? '.on' : ''), { type: 'button', onclick: () => { f.platform = k; paintPlats(); fillVers(); cfg.hidden = k === 'velocity'; } }, h('b', n), h('span.faint', d))));
    const fillVers = () => {
      const list = vers ? vers[f.platform] || [] : [];
      f.version = list[0] ? list[0].v : '';
      W.append(W.clear(verSel), ...list.map((v) => h('option', { value: v.v }, v.label + (v.v !== v.label ? '  (' + v.v + ')' : ''))));
      javaNote();
    };
    const field = (label, inp, hint) => h('label.field', h('span', label), inp, hint ? h('span.faint', hint) : null);
    const inp = (k, ph, extra = {}) => h('input.input', { value: f[k], placeholder: ph, autocapitalize: 'off', spellcheck: 'false', oninput: (e) => { f[k] = e.target.value; if (k === 'name') pkg(); }, ...extra });
    const pkgEl = h('code.faint');
    const pkg = () => { pkgEl.textContent = (f.group || 'me.dev').toLowerCase() + '.' + (f.name || 'myplugin').toLowerCase().replace(/[^a-z0-9_]/g, ''); };
    const check = (k, label) => h('label.check', h('input', { type: 'checkbox', checked: f[k], onchange: (e) => { f[k] = e.target.checked; } }), h('span', label));
    const cfg = check('config', 'config.yml с настройками');
    paintPlats(); pkg();
    api.get('code/scaffold/versions').then((v) => { vers = v; fillVers(); }, () => {});
    W.sheet({ title: 'Новый плагин Minecraft', wide: true,
      body: [plats,
        h('div.mc-grid',
          field('Название', inp('name', 'MyPlugin', { maxlength: 64 }), 'латиница, цифры, - и _'),
          field('Группа (пакет)', inp('group', 'me.brocker', { oninput: (e) => { f.group = e.target.value; pkg(); } }), h('span', 'пакет: ', pkgEl)),
          field('Версия API', verSel, java),
          field('Автор', inp('author', 'ник')),
          field('Описание', inp('description', 'Что делает плагин')),
          field('Папка', inp('path', '/'), 'проект создастся внутри неё')),
        h('div.mc-checks', check('command', 'Пример команды /hello с Tab-подсказками'), check('listener', 'Пример слушателя (вход игрока)'), cfg),
        h('p.faint', 'Сборка — Maven, jar появится в target/. Подсказки по API Paper/Bukkit работают, если на сервере установлен языковой сервер Java.')],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', icon: 'check', onClick: async (close) => {
        try {
          const r = await api.post('code/scaffold', f);
          localStorage.setItem('ws:mcGroup', f.group); if (f.author) localStorage.setItem('ws:mcAuthor', f.author);
          close();
          W.toast('Плагин создан', 'ok');
          onDone(r);
        } catch (e) { W.toast(e.message, 'bad'); }
      } }] });
  };

  /* ---------- шаблоны кода ---------- */
  const BUKKIT = [
    ['Слушатель события', 'listener', `@EventHandler
public void onEvent(PlayerJoinEvent event) {
    Player player = event.getPlayer();
    $
}`],
    ['Команда (CommandExecutor)', 'command', `@Override
public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
    if (!(sender instanceof Player player)) {
        sender.sendMessage("Только для игроков");
        return true;
    }
    $
    return true;
}`],
    ['Tab-подсказки', 'tab', `@Override
public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
    if (args.length == 1) {
        return List.of($);
    }
    return List.of();
}`],
    ['Задача по таймеру', 'timer', `Bukkit.getScheduler().runTaskTimer(plugin, () -> {
    $
}, 0L, 20L); // каждые 20 тиков = 1 секунда`],
    ['Отложенная задача', 'later', `Bukkit.getScheduler().runTaskLater(plugin, () -> {
    $
}, 20L * 5); // через 5 секунд`],
    ['Асинхронно (вне главного потока)', 'async', `Bukkit.getScheduler().runTaskAsynchronously(plugin, () -> {
    // тяжёлая работа: сеть, база данных
    $
    Bukkit.getScheduler().runTask(plugin, () -> {
        // обратно в главный поток — к миру и игрокам
    });
});`],
    ['Значение из config.yml', 'config', `String value = plugin.getConfig().getString("path.to.key", "по умолчанию");$`],
    ['Сообщение с цветом (Adventure)', 'msg', `player.sendMessage(Component.text("$", NamedTextColor.GREEN));`],
    ['Выдать предмет', 'item', `ItemStack item = new ItemStack(Material.DIAMOND, 1);
ItemMeta meta = item.getItemMeta();
meta.displayName(Component.text("$", NamedTextColor.AQUA));
item.setItemMeta(meta);
player.getInventory().addItem(item);`],
    ['Проверка права', 'perm', `if (!sender.hasPermission("plugin.permission")) {
    sender.sendMessage(Component.text("Нет прав", NamedTextColor.RED));
    return true;
}$`],
  ];
  const VELOCITY = [
    ['Подписка на событие', 'subscribe', `@Subscribe
public void onEvent(PostLoginEvent event) {
    $
}`],
    ['Простая команда', 'command', `server.getCommandManager().register(
        server.getCommandManager().metaBuilder("$").plugin(this).build(),
        (SimpleCommand) invocation -> invocation.source().sendMessage(Component.text("Привет!")));`],
    ['Задача по расписанию', 'timer', `server.getScheduler().buildTask(this, () -> {
    $
}).repeat(Duration.ofSeconds(30)).schedule();`],
  ];
  /** меню шаблонов для открытого Java-файла */
  W.mcSnippets = function (anchor, ed, velocity) {
    const list = velocity ? VELOCITY : BUKKIT;
    W.menu(anchor, list.map(([label, , code]) => ({ icon: 'code', label, onClick: () => insertSnippet(ed, code) })));
  };
  function insertSnippet(ed, code) {
    const s = ed.ta.selectionStart;
    const line = ed.lines[ed.lineOf(s)];
    const ind = (/^\s*/.exec(line) || [''])[0];
    const atStart = line.trim() === '';
    const text = code.split('\n').map((l, i) => (i === 0 && !atStart ? l : (i === 0 ? '' : ind) + l)).join('\n');
    const cur = text.indexOf('$');
    const from = atStart ? ed.starts[ed.lineOf(s)] + ind.length : s;
    ed.insert(text.replace('$', ''), from, atStart ? ed.starts[ed.lineOf(s)] + line.length : s);
    ed.select(from + (cur < 0 ? text.length : cur));
    ed.focus();
  }

  /** проверка plugin.yml: обязательные поля и главный класс. files — список путей проекта (rel) */
  W.mcCheckYml = function (text, files) {
    const out = [];
    const lines = text.split('\n');
    const get = (k) => { const i = lines.findIndex((l) => new RegExp('^' + k + '\\s*:').test(l)); return i < 0 ? null : { i, v: lines[i].replace(/^[^:]*:\s*/, '').replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '').trim() }; };
    const diag = (line, message, severity = 1) => out.push({ line, col: 0, endLine: line, endCol: Math.max(1, (lines[line] || '').length), severity, message });
    for (const k of ['name', 'version', 'main']) if (!get(k)) diag(0, 'В plugin.yml нет обязательного поля «' + k + '»');
    const name = get('name');
    if (name && !/^[A-Za-z0-9 _.-]+$/.test(name.v)) diag(name.i, 'Имя плагина: латиница, цифры, пробел, _ . -');
    const main = get('main');
    if (main && files) {
      const p = main.v.replace(/\./g, '/');
      if (!files.some((f) => f.endsWith('/' + p + '.java') || f.endsWith('/' + p + '.kt'))) diag(main.i, 'Класс ' + main.v + ' не найден в проекте — проверь пакет и имя');
    }
    if (!get('api-version')) diag(0, 'Нет api-version — сервер запустит плагин в режиме совместимости (legacy)', 2);
    lines.forEach((l, i) => { if (/^\t/.test(l)) diag(i, 'YAML не допускает табуляцию для отступов'); });
    return out;
  };
})();
