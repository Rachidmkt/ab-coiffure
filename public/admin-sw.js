// Programme en arrière-plan de l'application du salon (« service worker »).
// Il affiche les notifications, même quand l'application est fermée.
// Il ne garde aucune donnée sur le téléphone : tout est relu sur le serveur.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const OFFLINE_PAGE = `<!DOCTYPE html><html lang="fr"><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Espace salon</title>
<body style="margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;padding:24px;font-family:system-ui,sans-serif;background:#161f21;color:#f3efe8">
<h1 style="font-size:1.4rem">Pas de connexion</h1><p>Vérifiez le Wi-Fi ou la 4G, puis réessayez.</p>
<p><a href="/admin" style="color:#d1aa6a">Réessayer</a></p></body></html>`;

// Sans réseau, on affiche un message clair au lieu de la page d'erreur du navigateur.
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() =>
    new Response(OFFLINE_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});

async function tellPages(message) {
  const pages = await self.clients.matchAll({ type: 'window' });
  pages.forEach((page) => page.postMessage(message));
  return pages;
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data.json();
  } catch { /* contenu illisible : on affiche le texte par défaut */ }
  // Safari retire l'autorisation si un message reçu n'affiche rien : on affiche donc toujours quelque chose.
  event.waitUntil(Promise.all([
    self.registration.showNotification(data.title || 'Nouveau rendez-vous', {
      body: data.body || 'Ouvrez l\'espace salon pour le voir.',
      icon: '/img/app-192.png',
      lang: 'fr',
      tag: data.tag,
    }),
    tellPages('refresh'),
  ]));
});

// Toucher la notification ouvre les rendez-vous.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const [page] = await tellPages('show-bookings');
    if (page) return page.focus();
    return self.clients.openWindow('/admin');
  })());
});
