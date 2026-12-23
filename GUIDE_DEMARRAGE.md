# LocalMeet — Guide de démarrage & retour d'expérience

Ce fichier résume les difficultés rencontrées lors du premier test sur le Wi-Fi local, les manipulations qui ont corrigé le problème, et les commandes à relancer pour démarrer la plateforme proprement.

---

## 1. Difficultés rencontrées

| Symptôme | Cause réelle | Ce qui n'était **pas** en cause |
|---|---|---|
| `https://localhost:3443/` → « Ce site est inaccessible » sur le téléphone | `localhost` désigne **l'appareil qui ouvre l'URL**, pas le PC hôte | Le serveur |
| `https://192.168.70.149:3443/` → « Votre connexion n'est pas privée » | Le certificat `certs/cert.pem` ne contenait pas cette IP | — |
| `https://192.168.70.149:3443/` → `ERR_CONNECTION_TIMED_OUT` (PC **et** téléphone) | **L'IP Wi-Fi du PC avait changé** : `192.168.70.149` n'existait plus, la nouvelle IP était `192.168.1.104` (`ping` = 100 % de perte) | Pare-feu Windows, McAfee, routeur, certificat |
| « Connexion non privée » sur `192.168.1.104` après correction de l'IP | Certificat non régénéré pour la nouvelle IP, puis serveur non redémarré | — |
| `mkcert -install` → erreur `keytool ... cacerts (Accès refusé)` | Droits insuffisants sur le **keystore Java** (JDK Adoptium dans `Program Files`) | Le magasin de confiance Windows : la CA y était déjà installée ✅ |
| Avertissement « local CA is not installed in the Java trust store » | Même chose : Java uniquement, sans impact sur Chrome/Edge ni LocalMeet | — |

**Leçon principale :** vérifier l'IP actuelle du PC **avant** de soupçonner le pare-feu. Un `ERR_CONNECTION_TIMED_OUT` même depuis le PC sur sa propre IP signe une IP obsolète ou un blocage local — pas un problème de certificat (qui donnerait un avertissement HTTPS, pas un timeout).

---

## 2. Démarches pour corriger

1. **Vérifier l'IP Wi-Fi réelle du PC** : `ipconfig` (ou `node -e` avec `os.networkInterfaces()`).
   - IP Wi-Fi constatée : **`192.168.1.104`** ; hotspot Windows : `192.168.137.1`.
2. **Régénérer le certificat** en incluant toutes les IP utilisées.
3. **Redémarrer `npm start`** : le certificat est chargé **uniquement au démarrage**.
4. **Fermer/rouvrir le navigateur** pour éviter un cache d'erreur HTTPS.
5. **Installer la racine mkcert sur le téléphone** pour que Chrome/Safari fasse confiance au certificat (sinon « connexion non privée » et caméra/micro bloqués) :
   - sur le PC : `mkcert -CAROOT` → `C:\Users\Amassana\AppData\Local\mkcert\rootCA.pem` (**jamais `rootCA-key.pem`**) ;
   - **Android** : renommer la copie en `rootCA.crt`, puis `Paramètres > Sécurité > Chiffrement et identifiants > Installer un certificat > Certificat CA` ;
   - **iPhone** : installer le profil puis activer la confiance dans `Réglages > Général > Informations > Réglages de confiance des certificats`.
6. Règles de pare-feu créées à titre préventif (TCP `3443` + UDP `49152-65535`), mais **elles n'étaient pas la cause du timeout**. Si elles ont été désactivées pour les tests, les réactiver.

---

## 3. Commandes pour exécuter la plateforme

Toutes les commandes sont à lancer dans PowerShell, depuis :

```powershell
cd C:\Users\Amassana\Desktop\dossier\Dev\visioconference\local-meet
```

### Installation / tests (une fois ou si besoin)
```powershell
npm install
npm test
```

### Certificat HTTPS (si l'IP change ou si les fichiers sont absents)
```powershell
mkcert -install
mkcert -cert-file certs/cert.pem -key-file certs/key.pem 192.168.1.104 192.168.137.1 localhost 127.0.0.1 ::1
```
> Remplacer `192.168.1.104` par l'IP Wi-Fi actuelle (`ipconfig`). L'avertissement Java est sans impact.

### Lancement
```powershell
npm start
```
Puis **Ctrl+C** avant tout relancement après modification du certificat.

### Pare-feu Windows (PowerShell administrateur)
```powershell
New-NetFirewallRule -DisplayName "LocalMeet HTTPS" -Direction Inbound -Protocol TCP -LocalPort 3443 -Action Allow -Profile Any
New-NetFirewallRule -DisplayName "LocalMeet WebRTC UDP" -Direction Inbound -Protocol UDP -LocalPort 49152-65535 -Action Allow -Profile Any
```

Désactiver / réactiver (tests uniquement) :
```powershell
Set-NetFirewallProfile -Profile Domain,Private,Public -Enabled False
Set-NetFirewallProfile -Profile Domain,Private,Public -Enabled True
Get-NetFirewallProfile | Select-Object Name,Enabled
```

### Diagnostic rapide
```powershell
ipconfig | findstr "IPv4"
ping 192.168.1.104
curl.exe -k https://192.168.1.104:3443/api/health
mkcert -CAROOT
Get-CimInstance -Namespace root/SecurityCenter2 -ClassName FirewallProduct | Select-Object displayName,productState
```
Une réponse `{"ok":true,"app":"LocalMeet","secure":true,...}` confirme que le serveur HTTPS est joignable sur le réseau local.

---

## 4. Adresses à utiliser

| Appareil | URL |
|---|---|
| PC hôte | `https://localhost:3443/` ou `https://192.168.1.104:3443/` |
| Téléphone / autre appareil sur le même Wi-Fi | **`https://192.168.1.104:3443/`** |

> `localhost` ne fonctionne **que sur le PC qui héberge le serveur**. Sur le téléphone, utiliser toujours l'IP du PC (ou scanner le QR code affiché dans la salle).
> Si l'IP Wi-Fi change à nouveau, régénérer le certificat avec la nouvelle IP, redémarrer `npm start`, puis mettre à jour l'URL sur le téléphone. Une IP réservée/fixe dans le routeur évite ce souci.
