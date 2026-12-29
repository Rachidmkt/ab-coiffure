# A.B Coiffure

Site vitrine et réservation en ligne du salon A.B Coiffure (Atmane et Bilel).
Node.js + Express, base PostgreSQL gratuite chez Neon, hébergement gratuit sur Render.

## Lancer le site sur votre ordinateur

1. Installez [Node.js](https://nodejs.org) (version 20 ou plus).
2. Dans le dossier du projet :
   ```bash
   npm install
   cp .env.example .env      # puis ouvrez .env et choisissez un ADMIN_PASSWORD
   npm run dev
   ```
3. Ouvrez http://localhost:3000 (site) et http://localhost:3000/admin (espace salon).

Sans `DATABASE_URL`, les réservations sont gardées en mémoire et disparaissent à l'arrêt : c'est normal en local.

## Mettre le site en ligne

### 1. Créer la base de données (Neon, gratuit)
1. Créez un compte sur https://neon.tech et un projet (région Europe, par exemple Frankfurt).
2. Copiez la « connection string » (elle commence par `postgresql://`). C'est votre `DATABASE_URL`.
   La table des réservations est créée automatiquement au premier démarrage.

### 2. Envoyer le code sur GitHub
Créez un dépôt (par exemple `ab-coiffure`) et envoyez-y ce dossier. Le fichier `.env` n'est jamais envoyé (il est dans `.gitignore`).

### 3. Héberger sur Render (gratuit)
1. Créez un compte sur https://render.com avec votre compte GitHub.
2. **New → Web Service**, choisissez le dépôt.
3. Réglages : Runtime `Node`, Build command `npm install`, Start command `npm start`, Instance `Free`.
4. Dans **Environment**, ajoutez :
   - `DATABASE_URL` : la connection string de Neon
   - `ADMIN_PASSWORD` : le mot de passe de l'espace salon
5. Cliquez sur **Deploy**. Le site sera en ligne à une adresse du type `https://ab-coiffure.onrender.com`.

Ensuite, chaque modification envoyée sur GitHub est redéployée automatiquement.

**Bon à savoir :** en offre gratuite, le site se met en veille après 15 minutes sans visite ; la première visite suivante prend environ une minute. Les réservations, elles, restent en sécurité dans Neon.

## Espace salon (/admin)

Il y a deux types de comptes :

- **Super admin** : nom `admin` et le mot de passe `ADMIN_PASSWORD` défini sur Render. Il voit tous les rendez-vous et, en plus, gère les **prestations** (ajouter, modifier, supprimer) et l'**équipe** (ajouter un membre avec son mot de passe, ajouter ou changer sa photo (sans photo, le logo du salon s'affiche), changer un mot de passe, supprimer un membre). Les photos sont recadrées et réduites automatiquement, puis stockées dans la base Neon.
- **Membre de l'équipe** : son prénom et le mot de passe choisi par le super admin. Il voit, déplace et annule **uniquement ses propres** rendez-vous.

Les deux types de comptes peuvent **ajouter un rendez-vous** (bouton « + Nouveau rendez-vous », par exemple pour un client qui appelle), jusqu'à 60 jours à l'avance, avec l'e-mail facultatif. Un membre de l'équipe ajoute seulement pour lui-même ; le super admin choisit le coiffeur.

Quand un client appelle pour changer la date ou l'heure, le bouton **Déplacer** propose les créneaux libres (jusqu'à 60 jours, sans délai minimum). Les prestations et le prix ne changent pas. Le client reçoit un e-mail avec la nouvelle heure s'il a donné son adresse. Un membre de l'équipe déplace seulement ses rendez-vous ; le super admin déplace ceux de tout le monde et peut changer de coiffeur. Les clients ne peuvent pas déplacer eux-mêmes.

Chaque compte peut aussi **bloquer un créneau** quand un coiffeur n'est pas disponible (une plage horaire ou toute la journée, avec un motif facultatif). Les clients ne peuvent plus réserver sur cette période. Un membre de l'équipe bloque seulement ses créneaux, le super admin ceux de tout le monde. Si des rendez-vous existent déjà sur la période, il faut d'abord les annuler (le client est prévenu par e-mail).

Atmane et Bilel sont créés automatiquement sans mot de passe : le super admin doit leur en définir un dans l'onglet Équipe pour activer leurs comptes. Un membre qui a encore des rendez-vous à venir ne peut pas être supprimé. Changer `ADMIN_PASSWORD` déconnecte tout le monde.

## Application sur le téléphone et notifications

L'espace salon s'installe sur le téléphone comme une application : icône avec le logo, plein écran, connexion gardée. C'est gratuit, sans App Store ni Google Play, et il n'y a rien à régler sur Render.

- **iPhone (iOS 16.4 ou plus récent)** : ouvrez `/admin` dans Safari, touchez **Partager**, puis **Sur l'écran d'accueil** et **Ajouter**. Ouvrez la nouvelle icône **A.B Salon** et connectez-vous. Sur iPhone, les notifications ne marchent que depuis cette icône.
- **Android** : ouvrez `/admin` dans Chrome, connectez-vous, puis touchez **Installer l'application**.
- **Notifications** : touchez **Activer les notifications** en haut des rendez-vous, puis **Faire un essai**. Chaque personne le fait une fois sur son téléphone.

Quand un client réserve sur le site, le coiffeur concerné est prévenu, et le super admin est prévenu pour toute l'équipe. Les rendez-vous ajoutés par le salon n'envoient pas de notification.

**Téléphone perdu ou volé :** changez le mot de passe du membre dans l'onglet **Équipe** (ou `ADMIN_PASSWORD` pour le super admin). Le téléphone est déconnecté et ne reçoit plus rien.

**Si l'adresse du site change**, chacun doit réinstaller l'application depuis la nouvelle adresse et réactiver les notifications.

## E-mails aux clients (Brevo)

Le client reçoit un e-mail de confirmation quand il réserve (ou quand le salon lui ajoute un rendez-vous avec son e-mail), un e-mail avec la nouvelle heure quand le salon déplace son rendez-vous, et un e-mail d'annulation quand un coiffeur ou le super admin annule un rendez-vous à venir.

1. Dans Brevo, **Expéditeurs, domaines et IP dédiées** : vérifiez l'adresse d'envoi (idéalement sur votre propre nom de domaine, sinon les e-mails risquent d'arriver en spam).
2. Dans Brevo, **SMTP & API > Clés API** : créez une clé.
3. Sur Render, dans **Environment**, ajoutez `BREVO_API_KEY` (la clé) et `MAIL_SENDER` (l'adresse vérifiée), puis enregistrez.

Sans ces deux variables, le site fonctionne normalement mais n'envoie aucun e-mail. Une erreur d'envoi ne bloque jamais une réservation (elle est seulement notée dans les logs Render).

## Données personnelles et mentions légales

- **Pages** : `public/mentions-legales.html` et `public/confidentialite.html`. Les passages surlignés `[xxxx]` sont à remplir par le salon.
- **Effacement automatique** : les rendez-vous et les créneaux bloqués sont effacés 30 jours après leur date, ainsi que l'historique des e-mails chez Brevo. Le nombre de jours est `KEEP_DAYS` dans `server.js` ; changez aussi les textes de `index.html`, `admin.html` et `confidentialite.html`.
- **Demande d'effacement** : le super admin ouvre l'onglet **Données clients**, cherche par e-mail ou téléphone, puis clique sur **Tout effacer**.
- **Carte Google** : elle ne se charge qu'après un clic sur « Afficher la carte ».
- **Suivi des e-mails** : dans Brevo, **Paramètres > Contacts > Consentement au suivi par pixel** (*Per-contact pixel tracking consent*), activez l'option et répondez « Non » au suivi des contacts dont le consentement est inconnu. Sans ce réglage, Brevo ignore la demande de non-suivi envoyée par le site.

## Modifier les horaires

En haut de `server.js`, l'objet `SALON` : horaires, téléphone, nombre de jours réservables par les clients (14) et par le salon (60), délai minimum avant un rendez-vous pris par un client (2 h ; le salon n'a pas de délai).

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `server.js` | Serveur Express : horaires du salon, calcul des créneaux libres, API de réservation et de l'espace salon |
| `mailer.js` | E-mails de confirmation, de déplacement et d'annulation envoyés aux clients via Brevo |
| `push.js` | Notifications sur les téléphones de l'équipe quand un client réserve |
| `auth.js` | Connexion : mots de passe chiffrés, jetons de session, blocage après 10 essais ratés |
| `db.js` | Réservations, prestations et équipe (Neon, ou mémoire en local), verrou anti double réservation |
| `public/index.html` | Page du site : accueil, tarifs, équipe, formulaire de réservation |
| `public/script.js` | Affiche les tarifs, affiche le planning (une colonne par jour, heures prises grisées) et envoie la réservation |
| `public/admin.html` + `admin.js` | Espace salon : rendez-vous, et pour le super admin prestations et équipe |
| `public/admin-app.js`, `admin-sw.js`, `admin.webmanifest` | Espace salon en application : installation et notifications |
| `public/mentions-legales.html`, `public/confidentialite.html` | Pages légales |
| `public/theme.js` | Bouton clair / sombre (clair par défaut, choix mémorisé) |
| `public/style.css` | Styles des deux thèmes, responsive mobile |
