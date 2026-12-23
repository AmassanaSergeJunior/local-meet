# LocalMeet

**Visioconférence locale, privée et hors ligne** — votre PC portable Windows diffuse un hotspot Wi-Fi, les participants scannent un QR code et se retrouvent en audio/vidéo dans leur navigateur. Aucun compte, aucun cloud, aucun CDN, aucun serveur STUN/TURN externe.

> Stack : Node.js · Express · Socket.io · WebRTC mesh · qrcode · HTML/CSS/JS vanilla (sans build).

---

## Présentation

Dans une salle sans Internet (formation, réunion de terrain, atelier, coupure réseau, zone isolée), les outils de visioconférence classiques sont inutilisables. **LocalMeet transforme le PC portable en serveur de salle autonome** :

1. Le PC active son **point d'accès Wi-Fi mobile** (hotspot Windows).
2. Téléphones, tablettes et autres PC se connectent à ce Wi-Fi.
3. Un **QR code** ouvre la salle directement dans le navigateur.
4. L'audio et la vidéo circulent **de pair à pair** sur le réseau local (DTLS-SRTP, chiffrés), sans jamais passer par Internet.

```text
Téléphone / tablette / autre PC  ── HTTPS + Socket.io ──►  PC hôte (Node.js)
        │                                                   (signalisation uniquement)
        └──────────── WebRTC mesh (DTLS-SRTP) ───────────────────►  autres pairs
              candidats hôtes locaux uniquement · aucun STUN/TURN
```

**Démarrage en 30 secondes** (hotspot Windows activé, Node.js ≥ 18 et mkcert installés) :

```powershell
cd local-meet
mkcert -install
mkcert -cert-file certs/cert.pem -key-file certs/key.pem 192.168.137.1 localhost 127.0.0.1 ::1
npm install
npm start
```

Ouvrez `https://localhost:3443/` sur le PC, créez une salle, puis faites scanner le QR code affiché aux participants connectés au hotspot. Si votre réseau local utilise une autre IP que `192.168.137.1`, remplacez-la dans la commande `mkcert` (voir [section 1](#1-certificats-https-avec-mkcert)) et installez la racine `mkcert` sur les téléphones (voir [section 3](#3-faire-confiance-au-certificat-sur-les-téléphones)).

> 📘 **[GUIDE_DEMARRAGE.md](GUIDE_DEMARRAGE.md)** — retour d'expérience concret : difficultés réseau rencontrées (changement d'IP Wi-Fi, certificat, pare-feu), démarches de correction et commandes de diagnostic.

---

## Sommaire

1. [Fonctionnalités](#fonctionnalités)
2. [Prérequis](#prérequis)
3. [Démarrage rapide](#démarrage-rapide)
4. [Certificats HTTPS avec mkcert](#1-certificats-https-avec-mkcert)
5. [Pare-feu Windows](#2-pare-feu-windows)
6. [Faire confiance au certificat sur les téléphones](#3-faire-confiance-au-certificat-sur-les-téléphones)
7. [Lancement](#4-lancement)
8. [Test mobile pas à pas](#5-test-mobile-pas-à-pas)
9. [Variables d’environnement](#variables-denvironnement)
10. [Architecture & protocole](#architecture--protocole)
11. [Dépannage](#dépannage)
12. [Limites du MVP & sécurité](#limites-du-mvp--sécurité)
13. [Structure du projet](#structure-du-projet)
14. [Guide de démarrage & retour d'expérience](GUIDE_DEMARRAGE.md)

---

## Fonctionnalités

- **Salles éphémères** avec code lisible `ABCD-EFGH` (sans `I`, `O`, `0`, `1`) et URL directe `/r/ABCD-EFGH`.
- **Pré-join** : aperçu caméra/micro, choix du nom, activation/désactivation des périphériques avant d’entrer.
- **WebRTC mesh** : chaque pair se connecte directement aux autres (`iceServers: []`, aucun STUN/TURN).
- **Signalisation locale** en temps réel : Socket.io sur le même serveur HTTPS (offres/réponses SDP, candidats ICE, états micro/caméra/partage).
- **QR code** :
  - dans le terminal au démarrage (page d’accueil) et à l’ouverture de chaque salle ;
  - dans la salle (panneau « Invitez vos participants ») et dans la modale « Inviter » ;
  - image SVG générée localement par le serveur (`/api/rooms/:id/qr.svg`), sans service externe.
- **Contrôles** : micro, caméra, partage d’écran (navigateurs desktop compatibles), quitter ; états visibles (micro coupé, caméra coupée, partage, connexion).
- **Reconnexion automatique** : si le Wi-Fi coupe, Socket.io se reconnecte et la salle est réintégrée automatiquement.
- **Robustesse mobile** : `playsinline`, bouton « Activer le son » si l’autoplay est bloqué, contrôles tactiles, safe-areas iPhone, tuiles empilées en portrait.
- **Repli clair sans certificats** : démarrage en HTTP de secours (port 3080) avec instructions, au lieu d’un crash.
- **100 % hors ligne au runtime** : aucune requête ne sort du réseau local.

---

## Prérequis

- Windows 10/11 avec un adaptateur Wi-Fi compatible **Partage de connexion mobile** (Mobile hotspot).
- **Node.js 18 ou supérieur** (testé avec Node 24) et npm.
- **mkcert** pour générer des certificats locaux reconnus par les appareils.
- Navigateurs récents : Chrome / Edge / Firefox / Safari (iOS 15+ recommandé).
- Appareils mobiles connectés au même hotspot Wi-Fi que le PC.

> **Remarque importante sur le hotspot Windows** : sur certaines versions de Windows 11, le partage de connexion mobile refuse de s’activer s’il n’existe **aucune source de connexion amont** (Wi-Fi, Ethernet ou cellulaire), même si Internet n’est pas utilisé. Dans ce cas :
> - activez le hotspot avec une source amont factice (par ex. le PC connecté à un autre Wi-Fi sans Internet), ou
> - utilisez un routeur Wi-Fi de voyage / un second PC, ou
> - à défaut, l’application fonctionne sur **n’importe quel réseau Wi-Fi local sans Internet** : elle détecte automatiquement l’IP privée utile.
>
> L’IP historique du partage de connexion Windows est `192.168.137.1` ; LocalMeet la priorise pour le QR code.

---

## Démarrage rapide

Depuis le dossier `local-meet` dans **PowerShell** :

```powershell
# 1. Hotspot Windows activé, puis vérifier l'IP (souvent 192.168.137.1)
ipconfig

# 2. Certificats locaux (une seule fois)
mkcert -install
mkcert -cert-file certs/cert.pem -key-file certs/key.pem 192.168.137.1 localhost 127.0.0.1 ::1

# 3. Dépendances + lancement
npm install
npm start
```

Ouvrez ensuite `https://192.168.137.1:3443/` sur le PC, créez une salle, puis faites scanner le QR code affiché dans la salle.
Les commandes détaillées (pare-feu, confiance du certificat sur Android/iOS, test mobile) sont ci-dessous.

---

## 1. Certificats HTTPS avec mkcert

Les navigateurs n’autorisent `getUserMedia` (caméra/micro) qu’en **contexte sécurisé** : HTTPS avec un certificat de confiance, ou `localhost`.

### Installer mkcert

```powershell
winget install --id FiloSottile.mkcert --exact --accept-source-agreements --accept-package-agreements
```

Alternative avec Chocolatey (terminal administrateur) :

```powershell
choco install mkcert -y
```

Fermez puis rouvrez le terminal pour que `mkcert` soit dans le `PATH`.

### Installer l’autorité locale sur le PC

```powershell
mkcert -install
```

### Générer le certificat de LocalMeet

Placez-vous dans le dossier `local-meet` :

```powershell
mkcert -cert-file certs/cert.pem -key-file certs/key.pem 192.168.137.1 localhost 127.0.0.1 ::1
```

- Remplacez `192.168.137.1` par l’IP réelle du PC sur le hotspot si elle diffère (vérifiez avec `ipconfig`).
- Vous pouvez ajouter plusieurs IP locales dans la même commande (ex. `192.168.137.1 192.168.1.50 localhost 127.0.0.1 ::1`) pour utiliser LocalMeet sur le hotspot **et** sur un Wi-Fi local classique.
- Fichiers attendus : `certs/cert.pem` et `certs/key.pem`.
- Le serveur détecte aussi automatiquement une paire mkcert nommée `*-key.pem` + `*.pem` dans `certs/` (ex. `192.168.137.1+3-key.pem` / `192.168.137.1+3.pem`).
- En cas de changement d’IP, **régénérez** le certificat et relancez le serveur.
- Les certificats sont ignorés par Git (`.gitignore`). Ne partagez jamais `rootCA-key.pem`.

### Sans certificats : mode secours HTTP

Si `certs/cert.pem` et `certs/key.pem` sont absents (ou invalides), LocalMeet **ne plante pas** :

- il démarre en HTTP sur `http://<IP>:3080/` (port modifiable via `HTTP_FALLBACK_PORT`) ;
- il affiche un avertissement et les commandes mkcert exactes ;
- la caméra/micro fonctionnent sur le PC via `http://localhost:3080/` (localhost est un contexte sécurisé), mais **sont bloqués sur les autres appareils** en HTTP ;
- le QR code pointe vers l’URL HTTP de secours, à n’utiliser que pour tester l’interface.

---

## 2. Pare-feu Windows

Ouvrez **PowerShell en administrateur** dans le dossier du projet et autorisez :

1. le serveur HTTPS (TCP `3443`) ;
2. les médias WebRTC entrants vers le PC hôte (UDP `49152-65535`, plage de ports dynamiques Windows par défaut).

```powershell
New-NetFirewallRule -DisplayName "LocalMeet HTTPS" -Direction Inbound -Protocol TCP -LocalPort 3443 -Action Allow -Profile Any
New-NetFirewallRule -DisplayName "LocalMeet WebRTC UDP" -Direction Inbound -Protocol UDP -LocalPort 49152-65535 -Action Allow -Profile Any
```

- `-Profile Any` couvre le cas fréquent où Windows classe le réseau du hotspot en « Public ».
- Vérifiez la plage dynamique UDP avec `netsh int ipv4 show dynamicport udp` ; si elle diffère, adaptez le port de la règle.
- Si vous changez `PORT`, adaptez aussi la règle TCP.
- Pour autoriser uniquement le navigateur de l’hôte (Chrome) à recevoir les médias à la place de la plage UDP :

  ```powershell
  New-NetFirewallRule -DisplayName "LocalMeet Chrome WebRTC" -Direction Inbound -Program "C:\Program Files\Google\Chrome\Application\chrome.exe" -Action Allow -Profile Any
  ```

- Pour supprimer les règles après usage :

  ```powershell
  Remove-NetFirewallRule -DisplayName "LocalMeet HTTPS"
  Remove-NetFirewallRule -DisplayName "LocalMeet WebRTC UDP"
  ```

> Sans la règle UDP, les téléphones peuvent parfois se voir entre eux mais le PC hôte reste « Connexion… » ou reçoit mal les flux : c’est le premier point à vérifier.

---

## 3. Faire confiance au certificat sur les téléphones

Un certificat mkcert n’est reconnu par un téléphone que si **l’autorité racine mkcert** y est installée. Sans cela, le téléphone affiche un avertissement de sécurité et Chrome/Safari peut bloquer caméra et micro.

Sur le PC, localisez le dossier de l’autorité racine :

```powershell
mkcert -CAROOT
```

Copiez uniquement le fichier **`rootCA.pem`** de ce dossier vers le téléphone (câble USB, partage de fichiers local, Bluetooth…). **Ne copiez jamais `rootCA-key.pem`.** Astuce Android : renommez la copie en `rootCA.crt` si le sélecteur de fichiers refuse l’extension `.pem`.

### Android (Chrome)

1. Copiez `rootCA.crt` sur le téléphone (dossier Téléchargements).
2. `Paramètres` → `Sécurité et confidentialité` → `Plus de paramètres de sécurité` → `Chiffrement et identifiants` (libellés variables selon la marque) → `Installer un certificat` → `Certificat d’autorité` (CA).
3. Sélectionnez `rootCA.crt` et confirmez.
4. Redémarrez Chrome, puis ouvrez l’URL LocalMeet : le cadenas doit être valide, sans page d’avertissement.

### iPhone / iPad (Safari)

1. Envoyez `rootCA.pem` sur l’appareil (AirDrop, Fichiers, e-mail local…), touchez-le et autorisez le téléchargement du profil.
2. `Réglages` → `Profil téléchargé` (en haut) → `Installer` → saisissez le code → `Installer`.
3. **Étape indispensable** : `Réglages` → `Général` → `Informations` → `Réglages de confiance des certificats` → activez le commutateur pour la racine **mkcert**.
4. Fermez puis rouvrez Safari.

> Ne passez pas outre l’avertissement de sécurité à la place de cette installation : la caméra serait très probablement bloquée. Après installation, l’URL doit s’ouvrir directement en HTTPS valide.

---

## 4. Lancement

```powershell
cd local-meet
npm install
npm start
```

Le terminal affiche :

- l’URL d’accueil (`https://192.168.137.1:3443/`) et l’URL locale PC (`https://localhost:3443/`) ;
- les autres IP détectées et leur interface réseau ;
- un **QR code** vers la page d’accueil ;
- un rappel des règles de pare-feu ;
- à l’ouverture de chaque salle, un **second QR code** vers l’URL exacte de la salle (`/r/ABCD-EFGH`).

```text
  LocalMeet — visioconférence locale hors ligne
  ─────────────────────────────────────────────
  Mode          : HTTPS (certs\cert.pem)
  Accueil       : https://192.168.137.1:3443/
  Local (PC)    : https://localhost:3443/
  IP prioritaire: 192.168.137.1  [Local Area Connection* 10]
  ...
```

### Créer / rejoindre une salle

1. Sur le PC, ouvrez `https://localhost:3443/` (ou l’URL LAN), saisissez votre nom, cliquez sur **Créer une salle**.
2. Sur l’écran de pré-join, vérifiez l’aperçu, autorisez caméra/micro, puis **Créer et entrer**.
3. Seul dans la salle, le panneau **Invitez vos participants** affiche le QR code, le code et le lien.
4. Un appareil scanne le QR code → page de pré-join → il choisit son nom, autorise ses périphériques → **Rejoindre la salle**.
5. Dès qu’un pair est connecté, les tuiles vidéo apparaissent en grille. Le bouton **Inviter** (en haut) rouvre le QR code à tout moment.

### Contrôles

| Contrôle | Action |
|---|---|
| Micro | Coupe / réactive la piste audio (ou redemande l’accès si aucun micro au départ). |
| Caméra | Coupe / réactive la piste vidéo (ou redemande l’accès). |
| Écran | Partage d’écran sur navigateurs desktop compatibles (`getDisplayMedia`), masqué sur mobile. Remplace la piste vidéo envoyée aux pairs. |
| Quitter | Quitte la salle, arrête caméra/micro/partage et revient à l’accueil. |
| Code de salle / Inviter | Copie le code, le lien, ou ouvre la modale QR. |

Un seul participant peut être en mode « réception seule » (caméra/micro refusés ou absents) : il voit et entend les autres, sans envoyer de média.

---

## 5. Test mobile pas à pas

1. **Activer le hotspot Windows** : `Paramètres` → `Réseau et Internet` → `Partage de connexion mobile` → partage Wi-Fi activé.
2. **Vérifier l’IP** sur le PC :
   ```powershell
   ipconfig
   ```
   Repérez la carte du hotspot (souvent `Local Area Connection* 10` ou `Microsoft Wi-Fi Direct Virtual Adapter`) avec `192.168.137.1`.
3. **Générer le certificat avec cette IP** :
   ```powershell
   mkcert -install
   mkcert -cert-file certs/cert.pem -key-file certs/key.pem 192.168.137.1 localhost 127.0.0.1 ::1
   ```
4. **Appliquer les règles de pare-feu** (section 2).
5. **Installer `rootCA.pem` sur le téléphone** (section 3), puis redémarrer le navigateur mobile.
6. **Lancer LocalMeet** :
   ```powershell
   npm install
   npm start
   ```
7. **Connecter le téléphone au Wi-Fi du hotspot PC.** S’il n’y a pas Internet, Android peut demander « Rester connecté ? » : choisissez de rester connecté. Sur iPhone, désactivez éventuellement « Données cellulaires » pour forcer l’usage du Wi-Fi local, puis acceptez de rester sur le réseau.
8. **Tester l’accès HTTPS** : sur le téléphone, scannez le QR code du terminal ou ouvrez `https://192.168.137.1:3443/`. Le cadenas doit être valide, sans avertissement.
9. **Créer la salle sur le PC**, puis **scanner le QR code de la salle** avec le téléphone : l’URL doit être `https://192.168.137.1:3443/r/ABCD-EFGH`.
10. **Autoriser caméra et micro** sur le téléphone, entrer le nom, rejoindre. Vérifiez :
    - la tuile du téléphone apparaît sur le PC et inversement ;
    - l’audio circule dans les deux sens (bouton « Activer le son » si l’autoplay mobile est bloqué) ;
    - couper/réactiver micro et caméra depuis le téléphone met à jour les badges sur le PC.
11. **Tester la reconnexion** : coupez brièvement le Wi-Fi du téléphone puis réactivez-le ; la tuile doit passer « Reconnexion… » puis revenir.
12. **Tester un 3ᵉ appareil** (tablette ou second téléphone) : les trois tuiles doivent être visibles et l’audio fonctionner entre toutes les paires.

> **Sans Internet, certains téléphones refusent parfois de rester sur un Wi-Fi sans Internet.** Android : `Paramètres` → `Wi-Fi` → réseau du hotspot → `Options avancées` → désactiver « Éviter les connexions médiocres » / « Basculer automatiquement vers les données mobiles ». iOS : désactiver « Données cellulaires » ou choisir « Rester sur le Wi-Fi ».

---

## Variables d’environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `3443` | Port HTTPS (quand les certificats sont valides). |
| `HTTP_FALLBACK_PORT` | `3080` | Port HTTP de secours si les certificats sont absents/invalides. |
| `BIND_HOST` | `0.0.0.0` | Interface d’écoute. |
| `PUBLIC_HOST` | détection auto | Force l’hôte utilisé dans les QR codes et liens d’invitation (IP du hotspot). |
| `MAX_PARTICIPANTS` | `8` | Limite de participants par salle (2 à 12). |
| `ROOM_TTL_MINUTES` | `5` | Durée de conservation d’une salle vide (pour tolérer un rechargement de l’hôte). |
| `TLS_CERT` / `TLS_KEY` | — | Chemins personnalisés vers le certificat et la clé (définis ensemble). |
| `NO_QR` | — | `1` pour désactiver les QR codes dans le terminal. |

Exemple PowerShell :

```powershell
$env:PUBLIC_HOST = "192.168.137.1"
$env:PORT = "3443"
$env:NO_QR = "1"
npm start
```

Exemple cmd.exe :

```bat
set PUBLIC_HOST=192.168.137.1 && set PORT=3443 && npm start
```

---

## Architecture & protocole

```text
Téléphone / tablette / autre PC
        │  HTTPS (page + Socket.io + QR)
        ▼
 PC hôte : Node.js (Express + Socket.io)  ──  signalisation uniquement
        │
        └── WebRTC mesh : chaque navigateur ouvre une RTCPeerConnection
            vers chaque autre navigateur (audio/vidéo chiffrés DTLS-SRTP,
            candidats hôtes uniquement, aucun STUN/TURN)
```

### Topologie mesh

- Pour `n` participants, chaque navigateur maintient `n − 1` connexions `RTCPeerConnection`.
- Chaque paire négocie **une transceiver audio et une transceiver vidéo** en `sendrecv`.
- Les pistes locales sont branchées via `RTCRtpSender.replaceTrack()` : couper le micro/caméra ou lancer un partage d’écran ne nécessite **aucune renégociation**.
- Négociation **sans collision d’offres** : pour chaque paire, le pair dont l’identifiant Socket.io est le plus petit initie l’offre et crée les transceivers ; l’autre pair répond et branche ses propres pistes sur les transceivers créés par l’offre distante (`direction = 'sendrecv'` + `replaceTrack()` avant l’answer). Si une renégociation simultanée survient malgré tout (redémarrage ICE), le répondeur est *poli* (modèle « perfect negotiation » de MDN : `setRemoteDescription` annule implicitement son offre locale) et l’initiateur l’emporte.
- Côté ICE, chaque connexion tente un `restartIce()` si son état passe à `failed`.
- `iceServers: []` : aucun appel à un serveur STUN/TURN public ou externe.

### API REST

| Méthode | Route | Rôle |
|---|---|---|
| `GET` | `/api/health` | État du serveur. |
| `GET` | `/api/config` | URL de base des salles, hôte LAN, mode sécurisé, limite de participants. |
| `POST` | `/api/rooms` | Crée une salle éphémère → `201 { roomId, joinUrl }`. |
| `GET` | `/api/rooms/:roomId` | Vérifie l’existence et le remplissage de la salle. |
| `GET` | `/api/rooms/:roomId/qr.svg?size=480` | QR code SVG local vers l’URL HTTPS de la salle. |

### Événements Socket.io

| Direction | Événement | Charge utile |
|---|---|---|
| Client → serveur | `room:join` | `{ roomId, name, media }` + ack `{ ok, selfId, peers, ... }`. |
| Serveur → clients | `peer:joined` | `{ peer: { id, name, media, joinedAt } }`. |
| Serveur → clients | `peer:left` | `{ id }`. |
| Client → serveur | `signal:send` | `{ to, data: { description } \| { candidate } }`. |
| Serveur → client | `signal:receive` | `{ from, data }`. Relais uniquement entre membres d’une même salle. |
| Client → serveur | `media:state` | `{ audio, video, screen }`. |
| Serveur → clients | `peer:media` | `{ id, media }`. |
| Client → serveur | `room:leave` | Quitte la salle (ack `{ ok: true }`). |

Le serveur valide les identifiants de salle, tronque et nettoie les noms (28 caractères max, caractères de contrôle retirés), limite la taille des messages et ne relaie la signalisation qu’entre participants d’une même salle.

---

## Dépannage

### La caméra/micro est bloquée sur le téléphone
- L’URL doit commencer par **`https://`** et afficher un cadenas valide **sans page d’avertissement**.
- Le certificat doit contenir l’IP utilisée dans l’URL (`192.168.137.1`) et avoir été généré **après** l’installation de mkcert (`mkcert -install`).
- L’autorité racine `rootCA.pem` doit être installée **et approuvée** sur le téléphone (section 3). Sur iOS, ne pas oublier l’interrupteur dans `Réglages de sécurité des certificats`.
- Si vous avez ouvert la page malgré un avertissement de certificat, fermez l’onglet et rouvrez-le après avoir installé/validé la CA.
- Vérifiez que le navigateur n’a pas bloqué caméra/micro pour ce site (icône cadenas → autorisations du site).

### Le QR code ouvre une mauvaise adresse / ne s’ouvre pas
- Vérifiez l’IP prioritaire affichée au démarrage. Si le hotspot n’est pas `192.168.137.1`, régénérez le certificat avec la bonne IP.
- En cas de doute, forcez l’hôte : `$env:PUBLIC_HOST="192.168.137.1"; npm start`.
- Le serveur liste les autres IP détectées : ouvrez l’une d’elles si le hotspot utilise un autre sous-réseau.
- Vérifiez que le téléphone est bien connecté au Wi-Fi du PC (pas au Wi-Fi de la maison).

### La salle reste en « Connexion… » ou aucune vidéo n’arrive
- **Pare-feu Windows** : appliquez les deux règles (TCP 3443 + UDP 49152-65535). C’est la cause la plus fréquente lorsque le PC hôte ne voit pas les autres.
- Vérifiez que le hotspot n’isole pas les clients (pas de « isolation des clients » / AP isolation).
- Utilisez Chrome, Edge, Firefox ou Safari récents. Les candidats mDNS (`.local`) doivent pouvoir se résoudre sur le réseau local ; certains hotspots très verrouillés les bloquent.
- Sur le PC hôte, testez aussi avec le hotspot désactivé puis réactivé (le profil réseau ou l’IP peut changer).
- Réduisez le nombre de participants : au-delà de 6, le maillage devient gourmand en CPU et en bande passante Wi-Fi.

### Le hotspot Windows ne s’active pas sans Internet
Voir la remarque en [Prérequis](#prérequis) : certaines versions de Windows exigent une source amont. Utilisez un routeur de voyage, un second PC, une source factice, ou n’importe quel Wi-Fi local sans Internet (LocalMeet détecte l’IP privée).

### « Salle introuvable » après un rechargement
Une salle vide n’est conservée que `ROOM_TTL_MINUTES` (5 min par défaut) pour tolérer un rechargement. Au-delà, elle est supprimée : créez une nouvelle salle. Si des participants sont encore dedans, la salle reste active.

### Le port 3443 est déjà utilisé
```powershell
$env:PORT = "3444"
npm start
```
Pensez à adapter la règle de pare-feu TCP et l’URL.

### Le serveur démarre en HTTP de secours
Les certificats sont absents ou illisibles. Exécutez les commandes mkcert de la section 1, vérifiez que `certs/cert.pem` et `certs/key.pem` existent, puis relancez `npm start`. En HTTP, la caméra ne fonctionne que sur `http://localhost:3080/` (pas sur les téléphones).

### Le partage d’écran n’apparaît pas
Le bouton est masqué si `navigator.mediaDevices.getDisplayMedia` n’est pas disponible (cas de la plupart des navigateurs mobiles). Il fonctionne sur Chrome/Edge/Firefox desktop en HTTPS.

### L’audio ne démarre pas tout seul sur mobile
Les politiques d’autoplay exigent parfois un geste utilisateur : la tuile distante affiche alors **« Activer le son »**. Un appui dessus lance la lecture.

---

## Limites du MVP & sécurité

- **Réseau local uniquement** : conçu pour un hotspot / LAN privé. N’exposez pas le port 3443 sur Internet.
- **Pas d’authentification** : toute personne connectée au hotspot et possédant le code ou le QR code peut rejoindre la salle. Pas de salle d’attente ni de modération.
- **Maillage** : convient jusqu’à 4–6 participants confortablement (8 max par défaut). Pas de SFU, pas de TURN : si deux appareils ne peuvent pas se joindre directement sur le LAN (isolation clients), la connexion échoue.
- **Chiffrement** : les flux WebRTC sont chiffrés de pair à pair (DTLS-SRTP) ; la signalisation passe par le serveur local. Pas de chiffrement de bout en bout supplémentaire au niveau applicatif, pas de stockage.
- **Pas d’enregistrement, de chat, de lever de main, ni de compte** : hors périmètre du MVP.
- **Certificats** : `rootCA.key` et `rootCA.pem` sont sensibles ; ne les partagez pas. Un certificat mkcert installé sur un téléphone doit être retiré si l’appareil n’est plus de confiance.

---

## Structure du projet

```text
local-meet/
├── certs/
│   └── README.md           # Instructions mkcert (les .pem sont ignorés par Git)
├── public/
│   ├── favicon.svg         # Icône locale
│   ├── index.html          # Accueil + pré-join + salle + modale d'invitation
│   ├── app.js              # getUserMedia, RTCPeerConnection (mesh), Socket.io, UI
│   └── styles.css          # Layout responsive, badges, contrôles mobiles
├── test/
│   └── server.test.js      # Tests d'intégration (API, Socket.io, relais de signaux)
├── server.js               # HTTPS, détection IP hotspot, Express, Socket.io, QR CLI
├── GUIDE_DEMARRAGE.md      # Retour d'expérience : difficultés, corrections, commandes
├── package.json
├── .gitignore
└── README.md
```

### Tests automatisés

```powershell
npm test
```

Les tests démarrent le serveur en mode HTTP de secours sur des ports dédiés et vérifient : création/consultation de salle, QR SVG, validation des entrées, jointure Socket.io, présence des pairs, relais de signalisation limité à la salle, mise à jour des états média et nettoyage au départ.

---

## Licence

Projet MVP fourni tel quel pour un usage local et éducatif.
