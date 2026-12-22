self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json(); } catch { return; }
  if (!data || typeof data.title !== 'string' || typeof data.body !== 'string' || typeof data.url !== 'string') return;
  const url = new URL(data.url, self.location.origin);
  if (url.origin !== self.location.origin || url.searchParams.get('tab') !== 'workshop') return;
  event.waitUntil(self.registration.showNotification(data.title.slice(0, 180), {
    body: data.body.slice(0, 900), data: { url: url.toString() }, tag: url.searchParams.get('incident') ?? undefined,
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  let url;
  try { url = new URL(event.notification.data?.url, self.location.origin); } catch { return; }
  if (url.origin !== self.location.origin || url.searchParams.get('tab') !== 'workshop') return;
  event.waitUntil(clients.openWindow(url.toString()));
});
