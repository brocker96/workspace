// Счётчики на разделах в меню: непрочитанные письма, задачи на сегодня и просроченные, тревоги сервера,
// карточки к повторению. Ключ — id раздела во фронте. Гость видит счётчик раздела, только если у него есть право.
import { badgeSource, refreshAllBadges } from './notify.js';
import { permsOf } from './access.js';
import * as todo from './todo.js';
import * as mon from './monitor.js';
import * as learn from './learn.js';
import * as WM from './webmail.js';

const can = (uid, mod, act) => uid == null || !!(permsOf(uid)[mod] && permsOf(uid)[mod].has(act));

let timer = null;
export function startBadges() {
  badgeSource('mail', (uid) => WM.unseenFor(uid));
  badgeSource('tasks', (uid) => (can(uid, 'tasks', 'view') ? todo.dueToday().length : 0));
  badgeSource('monitor', (uid) => { if (!can(uid, 'monitor', 'view')) return 0; const s = mon.statusSummary(); return s.checks.down + s.alerts.crit; });
  badgeSource('learn', (uid) => (can(uid, 'learn', 'view') ? learn.srsStats().due : 0));
  clearInterval(timer);
  timer = setInterval(refreshAllBadges, 60000);
  timer.unref();
}
