// Espace salon en application : installation sur l'écran d'accueil et notifications.
// Chargé avant admin.js, dont il utilise les outils ($, el, button, api) une fois la page prête.

const salonApp = (() => {
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPad récent
  const isAndroid = /Android/.test(navigator.userAgent);
  const canNotify = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  let installPrompt = null; // fenêtre d'installation proposée par Chrome sur Android
  let registration = null;
  let publicKey = '';

  function isInstalled() {
    return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  }

  // Dans l'application, le logo reste dans l'espace salon au lieu d'ouvrir le site des clients.
  if (isInstalled()) {
    document.documentElement.classList.add('installed');
    document.getElementById('logo').href = '/admin';
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/admin-sw.js', { scope: '/admin' })
      .catch((err) => console.error('Application non préparée :', err));
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    if (user) render();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    if (user) render();
  });

  // ---------- Notifications ----------

  async function currentSubscription() {
    return registration ? registration.pushManager.getSubscription() : null;
  }

  function keyOf(subscription) {
    const bytes = new Uint8Array(subscription.options.applicationServerKey || []);
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function keyBytes(key) {
    return Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  }

  async function subscribe() {
    let subscription = await currentSubscription();
    // Le site a changé de clés (nouvelle base de données) : l'ancienne inscription ne marche plus.
    if (subscription && keyOf(subscription) !== publicKey) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ||= await registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: keyBytes(publicKey),
    });
    await api('/api/admin/push', { method: 'POST', body: subscription.toJSON() });
  }

  async function turnOn() {
    render('Activation…');
    try {
      // Doit suivre directement l'appui sur le bouton, sinon l'iPhone refuse la demande.
      if (await Notification.requestPermission() === 'granted') await subscribe();
      render();
    } catch (err) {
      console.error(err);
      render('Les notifications n\'ont pas pu être activées. Vérifiez la connexion, puis réessayez.');
    }
  }

  async function stopNotifications() {
    try {
      const subscription = await currentSubscription();
      if (!subscription) return;
      await subscription.unsubscribe();
      await api('/api/admin/push', { method: 'DELETE', body: { endpoint: subscription.endpoint } });
    } catch (err) {
      console.error('Arrêt des notifications :', err);
    }
  }

  async function sendTest() {
    try {
      const subscription = await currentSubscription();
      await api('/api/admin/push/test', { method: 'POST', body: { endpoint: subscription.endpoint } });
      render('Essai envoyé : la notification arrive dans quelques secondes.');
    } catch (err) {
      render(err.message);
    }
  }

  // ---------- Encadré en haut des rendez-vous ----------

  function steps(...lines) {
    const list = el('ol');
    list.append(...lines.map((line) => el('li', '', line)));
    return list;
  }

  function installHelp() {
    if (installPrompt) {
      return [
        el('strong', '', 'Installez l\'espace salon sur ce téléphone'),
        el('p', '', 'Il aura son icône, comme une application, et pourra vous prévenir dès qu\'un client réserve.'),
        button('Installer l\'application', 'btn btn-small', async () => {
          installPrompt.prompt();
          await installPrompt.userChoice;
          installPrompt = null;
          render();
        }),
      ];
    }
    const lines = isIos
      ? steps(
        'Ouvrez cette page dans Safari.',
        'Touchez le bouton Partager (un carré avec une flèche vers le haut). S\'il n\'est pas visible, touchez d\'abord les trois points.',
        'Choisissez « Sur l\'écran d\'accueil », puis « Ajouter ».',
        'Ouvrez la nouvelle icône « A.B Salon », connectez-vous et activez les notifications.',
      )
      : steps(
        'Ouvrez cette page dans Chrome.',
        'Touchez les trois points en haut à droite.',
        'Choisissez « Ajouter à l\'écran d\'accueil » ou « Installer l\'application ».',
      );
    const details = el('details');
    details.append(el('summary', '', 'Installer l\'application et recevoir les notifications'), lines);
    return [details];
  }

  async function render(message = '') {
    const card = $('appCard');
    const content = [];
    const subscription = canNotify ? await currentSubscription() : null;

    if (!isInstalled() && (installPrompt || isIos || isAndroid)) content.push(...installHelp());
    if (canNotify && publicKey) {
      const permission = Notification.permission;
      if (permission === 'granted' && subscription) {
        const line = el('p', 'app-on', 'Notifications activées sur cet appareil. ');
        line.append(
          button('Faire un essai', 'link-btn', sendTest),
          ' ',
          button('Désactiver', 'link-btn', async () => { await stopNotifications(); render(); }),
        );
        content.push(line);
      } else if (permission === 'denied') {
        content.push(el('p', '', `Notifications refusées sur cet appareil. Pour les recevoir, autorisez « ${isInstalled() ? 'A.B Salon' : 'ce site'} » dans les réglages de notifications ${isInstalled() ? 'du téléphone' : 'du navigateur'}.`));
      } else {
        content.push(
          el('strong', '', 'Soyez prévenu dès qu\'un client réserve'),
          el('p', '', user.role === 'super' ? 'Vous recevrez une notification pour chaque rendez-vous pris sur le site.' : 'Vous recevrez une notification pour chaque rendez-vous pris avec vous sur le site.'),
          button('Activer les notifications', 'btn btn-small', turnOn),
        );
      }
    } else if (isInstalled() && isIos && !canNotify) {
      content.push(el('p', '', 'Pour recevoir les notifications, mettez l\'iPhone à jour (iOS 16.4 ou plus récent).'));
    }
    if (message) content.push(el('p', 'app-message', message));
    card.replaceChildren(...content);
    card.hidden = content.length === 0;
  }

  // Appelé après chaque connexion.
  async function start() {
    render();
    if (!canNotify) return;
    try {
      ({ publicKey } = await api('/api/admin/push'));
      registration = await navigator.serviceWorker.ready;
      // Relie ce téléphone au compte connecté : l'inscription a pu changer depuis la dernière fois.
      if (Notification.permission === 'granted' && await currentSubscription()) await subscribe();
    } catch (err) {
      console.error('Notifications :', err);
    }
    if (user) render();
  }

  return { isInstalled, start, stopNotifications };
})();
