/* Workspace — service worker: только уведомления (пуш и клик по ним). Ничего не кеширует — обновления приходят сразу. */
'use strict';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const ICON = '/icons/icon-192.png';
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Workspace', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // вкладка открыта и перед глазами — там уже всплыло своё уведомление, системное не нужно
    if (wins.some((w) => w.visibilityState === 'visible' && w.focused)) return;
    if (self.navigator.setAppBadge && d.unread != null) self.navigator.setAppBadge(d.unread).catch(() => {});
    await self.registration.showNotification(d.title || 'Workspace', {
      body: d.body || '', icon: ICON, badge: ICON, tag: d.tag || undefined, renotify: !!d.tag,
      silent: !!d.silent, requireInteraction: d.level === 'crit', timestamp: Date.now(),
      data: { url: d.url || '#/', id: d.id || 0 },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const hash = (e.notification.data && e.notification.data.url) || '#/';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((x) => new URL(x.url).origin === self.location.origin);
    if (w) { await w.focus(); w.postMessage({ type: 'ws:open', url: hash, id: e.notification.data.id }); return; }
    await self.clients.openWindow('/' + hash);
  })());
});
