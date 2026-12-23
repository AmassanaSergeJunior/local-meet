# Certificats locaux

Ce dossier accueille les certificats **mkcert** utilisés par LocalMeet en HTTPS.

```powershell
mkcert -install
mkcert -cert-file certs/cert.pem -key-file certs/key.pem 192.168.137.1 localhost 127.0.0.1 ::1
```

- `cert.pem` et `key.pem` sont les noms attendus en priorité.
- Le serveur détecte aussi automatiquement une paire mkcert nommée `*-key.pem` + `*.pem`
  (par exemple `192.168.137.1+3-key.pem` et `192.168.137.1+3.pem`).
- Les fichiers `*.pem` et `*.key` sont ignorés par Git : **ne partagez jamais `rootCA-key.pem`**.
- Sans certificat, LocalMeet démarre en HTTP de secours (port 3080) : la caméra et le micro
  ne fonctionneront pas sur les autres appareils.
