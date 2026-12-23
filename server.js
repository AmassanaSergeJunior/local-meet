'use strict';

/**
 * LocalMeet — serveur de visioconférence locale.
 * HTTPS + Express + Socket.io + QR codes, sans aucune dépendance Internet au runtime.
 */

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CERTS_DIR = path.join(ROOT, 'certs');

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans I, O, 0, 1
const ROOM_CODE_LENGTH = 8;
const NAME_MAX_LENGTH = 28;
const ROOM_TTL_MS = clamp((parseFloat(process.env.ROOM_TTL_MINUTES) || 5) * 60 * 1000, 1000, 24 * 60 * 60 * 1000);
const MAX_ROOMS = 200;
const NO_QR = /^(1|true|yes)$/i.test(process.env.NO_QR || '');

const VIRTUAL_INTERFACE_RE =
  /(virtual|vethernet|hyper-v|wsl|docker|vmware|virtualbox|vbox|tailscale|zerotier|wireguard|nordlynx|openvpn|tap-|tun\d|loopback|bluetooth|teredo|isatap|meta|mihomo|clash|sing-box)/i;

/* -------------------------------------------------------------------------- */
/* Utilitaires                                                                */
/* -------------------------------------------------------------------------- */

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function parsePort(value, fallback) {
  const port = Number.parseInt(value, 10);
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : fallback;
}

function normalizeRoomId(value) {
  if (typeof value !== 'string') return null;
  const compact = value.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (compact.length !== ROOM_CODE_LENGTH) return null;
  for (const char of compact) {
    if (!ROOM_ALPHABET.includes(char)) return null;
  }
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

function sanitizeName(value) {
  const cleaned = String(value ?? '')
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const shortened = Array.from(cleaned).slice(0, NAME_MAX_LENGTH).join('');
  return shortened || 'Invité';
}

function normalizeMedia(input) {
  const value = input && typeof input === 'object' ? input : {};
  return {
    audio: value.audio === true,
    video: value.video === true,
    screen: value.screen === true,
  };
}

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

function isValidIPv4(ip) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every((part) => Number(part) <= 255);
}

function scoreAddress(ip, interfaceName) {
  let score = 0;
  const name = interfaceName || '';
  const virtual = VIRTUAL_INTERFACE_RE.test(name);

  if (ip === '192.168.137.1') score += 1000; // passerelle du partage de connexion Windows
  if (virtual) score -= 350;
  if (ip.startsWith('169.254.')) score -= 600;
  if (isPrivateIPv4(ip)) score += 120;
  else score -= 40;
  if (ip.startsWith('192.168.')) score += 25;
  else if (ip.startsWith('10.')) score += 10;
  if (/hotspot|mobile|wi-?fi direct|local area connection\*|partage/i.test(name)) score += 90;
  if (/wi-?fi|wlan|wireless|sans fil/i.test(name)) score += 35;
  if (/ethernet|local area connection/i.test(name)) score += 10;
  return score;
}

/** Classe les adresses IPv4 locales : le hotspot Windows (192.168.137.1) passe en premier. */
function detectNetworkCandidates() {
  const found = new Map();
  const interfaces = os.networkInterfaces();

  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses || []) {
      const family = typeof address.family === 'string' ? address.family : String(address.family);
      if ((family !== 'IPv4' && family !== '4') || address.internal) continue;
      const ip = address.address;
      if (!isValidIPv4(ip) || ip.startsWith('169.254.')) continue;
      const score = scoreAddress(ip, name);
      const previous = found.get(ip);
      if (!previous || score > previous.score) found.set(ip, { address: ip, interfaceName: name, score });
    }
  }

  return [...found.values()].sort((a, b) => b.score - a.score || a.interfaceName.localeCompare(b.interfaceName));
}

function formatHostForUrl(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function formatBaseUrl(protocol, host, port) {
  const defaultPort = (protocol === 'https' && port === 443) || (protocol === 'http' && port === 80);
  return `${protocol}://${formatHostForUrl(host)}${defaultPort ? '' : `:${port}`}`;
}

function resolveCertificates() {
  const explicitCert = (process.env.TLS_CERT || '').trim();
  const explicitKey = (process.env.TLS_KEY || '').trim();
  const expected = 'certs/cert.pem et certs/key.pem';

  if (explicitCert || explicitKey) {
    if (!explicitCert || !explicitKey) {
      return { ok: false, error: 'TLS_CERT et TLS_KEY doivent être définis ensemble.' };
    }
    const certPath = path.resolve(ROOT, explicitCert);
    const keyPath = path.resolve(ROOT, explicitKey);
    if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
      return { ok: false, error: `Certificat ou clé introuvable (TLS_CERT=${explicitCert}, TLS_KEY=${explicitKey}).` };
    }
    return { ok: true, certPath, keyPath, source: 'env' };
  }

  const defaultCert = path.join(CERTS_DIR, 'cert.pem');
  const defaultKey = path.join(CERTS_DIR, 'key.pem');
  if (fs.existsSync(defaultCert) && fs.existsSync(defaultKey)) {
    return { ok: true, certPath: defaultCert, keyPath: defaultKey, source: 'default' };
  }

  let files = [];
  try {
    files = fs.readdirSync(CERTS_DIR);
  } catch {
    files = [];
  }

  // Paires mkcert : "<domaine>+N-key.pem" + "<domaine>+N.pem"
  const keyFiles = files.filter((file) => /-key\.pem$/i.test(file)).sort();
  for (const keyFile of keyFiles) {
    const certFile = keyFile.replace(/-key\.pem$/i, '.pem');
    if (files.includes(certFile)) {
      return {
        ok: true,
        certPath: path.join(CERTS_DIR, certFile),
        keyPath: path.join(CERTS_DIR, keyFile),
        source: 'auto',
      };
    }
  }

  return {
    ok: false,
    error: `Aucun certificat HTTPS valide trouvé (${expected}).`,
  };
}

function generateRoomId(rooms) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let raw = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
      raw += ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)];
    }
    const id = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    if (!rooms.has(id)) return id;
  }
  throw new Error("Impossible de générer un identifiant de salle unique.");
}

/* -------------------------------------------------------------------------- */
/* Démarrage                                                                  */
/* -------------------------------------------------------------------------- */

async function start() {
  const httpsPort = parsePort(process.env.PORT, 3443);
  const httpFallbackPort = parsePort(process.env.HTTP_FALLBACK_PORT, 3080);
  const bindHost = process.env.BIND_HOST || '0.0.0.0';
  const maxParticipants = clamp(parsePort(process.env.MAX_PARTICIPANTS, 8) || 8, 2, 12);
  const publicHostOverride = (process.env.PUBLIC_HOST || '').trim();

  const candidates = detectNetworkCandidates();
  if (publicHostOverride) {
    const exists = candidates.some((candidate) => candidate.address === publicHostOverride);
    if (!exists) candidates.unshift({ address: publicHostOverride, interfaceName: 'PUBLIC_HOST', score: 9999, overridden: true });
  }
  const primary = candidates[0] || { address: '127.0.0.1', interfaceName: 'loopback', score: 0 };
  const lanHost = primary.address;

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  let runtime = {
    protocol: 'http',
    port: 0,
    secure: false,
    lanHost,
    baseUrl: '',
    maxParticipants,
    fallbackReason: null,
    certInfo: null,
  };

  const joinUrlFor = (roomId) => `${runtime.baseUrl}/r/${encodeURIComponent(roomId)}`;

  /* ------------------------------ Sécurité HTTP ----------------------------- */
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()'
    );
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "media-src 'self' blob:",
        "font-src 'self'",
        "connect-src 'self' ws: wss:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; ')
    );
    next();
  });

  /* -------------------------------- État salons ----------------------------- */
  /** @type {Map<string, {id:string, createdAt:number, emptySince:number|null, announced:boolean, members:Map<string, any>}>} */
  const rooms = new Map();

  function pruneEmptyRooms(now = Date.now()) {
    for (const [id, room] of rooms) {
      if (room.members.size === 0 && now - (room.emptySince ?? room.createdAt) > ROOM_TTL_MS) {
        rooms.delete(id);
      }
    }
  }

  function ensureRoomCapacity() {
    pruneEmptyRooms();
    if (rooms.size < MAX_ROOMS) return true;
    let oldest = null;
    for (const room of rooms.values()) {
      if (room.members.size === 0 && (!oldest || (room.emptySince ?? room.createdAt) < (oldest.emptySince ?? oldest.createdAt))) {
        oldest = room;
      }
    }
    if (oldest) {
      rooms.delete(oldest.id);
      return true;
    }
    return false;
  }

  const publicMember = (member) => ({
    id: member.id,
    name: member.name,
    media: { ...member.media },
    joinedAt: member.joinedAt,
  });

  /* --------------------------------- API REST ------------------------------- */
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, app: 'LocalMeet', secure: runtime.secure, uptime: Math.round(process.uptime()) });
  });

  app.get('/api/config', (req, res) => {
    res.json({
      appName: 'LocalMeet',
      secure: runtime.secure,
      roomBaseUrl: `${runtime.baseUrl}/r/`,
      lanHost: runtime.lanHost,
      port: runtime.port,
      maxParticipants: runtime.maxParticipants,
      roomTtlMinutes: Math.round(ROOM_TTL_MS / 60000),
    });
  });

  app.post('/api/rooms', (req, res) => {
    if (!ensureRoomCapacity()) {
      return res.status(503).json({
        error: 'SERVER_BUSY',
        message: 'Trop de salles actives. Réessayez dans quelques minutes.',
      });
    }
    const id = generateRoomId(rooms);
    const now = Date.now();
    rooms.set(id, { id, createdAt: now, emptySince: now, announced: false, members: new Map() });
    console.log(`[salle ${id}] créée (en attente de l’hôte)`);
    return res.status(201).json({ roomId: id, joinUrl: joinUrlFor(id) });
  });

  app.get('/api/rooms/:roomId', (req, res) => {
    const roomId = normalizeRoomId(req.params.roomId);
    if (!roomId) {
      return res.status(400).json({ error: 'INVALID_ROOM', message: 'Code de salle invalide.' });
    }
    pruneEmptyRooms();
    const room = rooms.get(roomId);
    if (!room) {
      return res.status(404).json({ error: 'ROOM_NOT_FOUND', message: "Cette salle n’existe pas ou a expiré." });
    }
    return res.json({
      roomId: room.id,
      exists: true,
      participantCount: room.members.size,
      maxParticipants,
      full: room.members.size >= maxParticipants,
    });
  });

  app.get('/api/rooms/:roomId/qr.svg', async (req, res) => {
    const roomId = normalizeRoomId(req.params.roomId);
    if (!roomId) {
      return res.status(400).json({ error: 'INVALID_ROOM', message: 'Code de salle invalide.' });
    }
    pruneEmptyRooms();
    if (!rooms.has(roomId)) {
      return res.status(404).json({ error: 'ROOM_NOT_FOUND', message: "Cette salle n’existe pas ou a expiré." });
    }
    const size = clamp(parsePort(req.query.size, 480) || 480, 200, 1024);
    try {
      const svg = await QRCode.toString(joinUrlFor(roomId), {
        type: 'svg',
        width: size,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#0B1220', light: '#FFFFFF' },
      });
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(svg);
    } catch (error) {
      console.error('Erreur de génération du QR code :', error);
      return res.status(500).json({ error: 'QR_ERROR', message: 'Impossible de générer le QR code.' });
    }
  });

  /* --------------------------------- Front-end ------------------------------ */
  const staticOptions = {
    index: 'index.html',
    setHeaders(res) {
      res.setHeader('Cache-Control', 'no-cache');
    },
  };
  app.use(express.static(PUBLIC_DIR, staticOptions));

  app.get('/r/:roomId', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Ressource introuvable.' });
  });

  app.use((req, res) => {
    res.status(404).type('text/plain; charset=utf-8').send('404 — Introuvable. Retournez à l’accueil de LocalMeet.');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
      return res.status(400).json({ error: 'INVALID_JSON', message: 'Corps de requête JSON invalide.' });
    }
    console.error('Erreur serveur :', err);
    return res.status(500).json({ error: 'SERVER_ERROR', message: 'Erreur interne du serveur.' });
  });

  /* --------------------------- Serveur HTTPS / secours ---------------------- */
  const certInfo = resolveCertificates();
  let server = null;
  let protocol = 'https';
  let port = httpsPort;
  let fallbackReason = null;

  if (certInfo.ok) {
    try {
      const httpsOptions = {
        cert: fs.readFileSync(certInfo.certPath),
        key: fs.readFileSync(certInfo.keyPath),
        minVersion: 'TLSv1.2',
      };
      server = https.createServer(httpsOptions, app);
    } catch (error) {
      fallbackReason = `Certificats illisibles ou invalides (${error.message}).`;
      server = null;
    }
  } else {
    fallbackReason = certInfo.error;
  }

  if (!server) {
    protocol = 'http';
    port = httpFallbackPort;
    server = http.createServer(app);
  }

  runtime = {
    protocol,
    port,
    secure: protocol === 'https',
    lanHost,
    baseUrl: formatBaseUrl(protocol, lanHost, port),
    maxParticipants,
    fallbackReason,
    certInfo: certInfo.ok && !fallbackReason ? certInfo : null,
  };

  /* --------------------------------- Socket.io ------------------------------- */
  const io = new Server(server, {
    serveClient: true,
    maxHttpBufferSize: 512 * 1024,
    pingInterval: 20000,
    pingTimeout: 20000,
  });

  /* ------------------------------ QR codes terminal -------------------------- */
  let qrQueue = Promise.resolve();

  function queueQr(buildLines) {
    if (NO_QR) return;
    qrQueue = qrQueue
      .then(async () => {
        const text = await buildLines();
        if (text) process.stdout.write(text);
      })
      .catch((error) => console.warn('QR code terminal indisponible :', error.message));
  }

  async function terminalQr(url) {
    return QRCode.toString(url, { type: 'terminal', small: true, errorCorrectionLevel: 'M', margin: 2 });
  }

  function announceRoom(room) {
    if (room.announced) return;
    room.announced = true;
    queueQr(async () => {
      const url = joinUrlFor(room.id);
      const qr = await terminalQr(url);
      return [
        '',
        `┌── Salle ${room.id} — scannez pour rejoindre ──`,
        `│  ${url}`,
        '└──────────────────────────────────────────────',
        '',
        qr.replace(/\s+$/, ''),
        '',
      ].join('\n');
    });
  }

  function logRoom(roomId, message) {
    console.log(`[salle ${roomId}] ${message}`);
  }

  /* ------------------------------ Signalisation ------------------------------ */
  function removeMember(socket, { log = true } = {}) {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    socket.data.roomId = null;
    const room = rooms.get(roomId);
    if (!room) return;
    const member = room.members.get(socket.id);
    if (!member) return;
    room.members.delete(socket.id);
    if (room.members.size === 0) room.emptySince = Date.now();
    io.to(roomId).emit('peer:left', { id: socket.id });
    if (log) logRoom(roomId, `− ${member.name} (${room.members.size} restant(s))`);
  }

  function safeAck(ack, payload) {
    if (typeof ack === 'function') ack(payload);
  }

  function sanitizeSignal(data) {
    if (!data || typeof data !== 'object') return null;

    if (data.description && typeof data.description === 'object') {
      const { type, sdp } = data.description;
      if ((type === 'offer' || type === 'answer') && typeof sdp === 'string' && sdp.length > 0 && sdp.length <= 240000) {
        return { description: { type, sdp } };
      }
      return null;
    }

    if (data.candidate && typeof data.candidate === 'object') {
      const raw = data.candidate;
      if (typeof raw.candidate !== 'string' || raw.candidate.length === 0 || raw.candidate.length > 4096) return null;
      const candidate = { candidate: raw.candidate };
      if (typeof raw.sdpMid === 'string' || raw.sdpMid === null) candidate.sdpMid = raw.sdpMid;
      if (Number.isInteger(raw.sdpMLineIndex) && raw.sdpMLineIndex >= 0) candidate.sdpMLineIndex = raw.sdpMLineIndex;
      if (typeof raw.usernameFragment === 'string' || raw.usernameFragment === null) {
        candidate.usernameFragment = raw.usernameFragment;
      }
      return { candidate };
    }

    return null;
  }

  io.on('connection', (socket) => {
    socket.data.roomId = null;

    socket.on('room:join', (payload, ack) => {
      const request = payload && typeof payload === 'object' ? payload : {};
      const roomId = normalizeRoomId(request.roomId);
      if (!roomId) {
        return safeAck(ack, { ok: false, error: 'INVALID_ROOM', message: 'Code de salle invalide.' });
      }

      // Un socket ne participe qu'à une seule salle à la fois.
      if (socket.data.roomId) {
        const previousRoomId = socket.data.roomId;
        removeMember(socket);
        socket.leave(previousRoomId);
      }

      pruneEmptyRooms();
      const room = rooms.get(roomId);
      if (!room) {
        return safeAck(ack, {
          ok: false,
          error: 'ROOM_NOT_FOUND',
          message: "Cette salle n’existe pas ou a expiré. Demandez un nouveau lien.",
        });
      }
      if (room.members.size >= maxParticipants) {
        return safeAck(ack, {
          ok: false,
          error: 'ROOM_FULL',
          message: `La salle est complète (${maxParticipants} participants maximum).`,
        });
      }

      const name = sanitizeName(request.name);
      const media = normalizeMedia(request.media);
      const member = {
        id: socket.id,
        name,
        media,
        joinedAt: Date.now(),
      };

      const existingPeers = [...room.members.values()].map(publicMember);
      room.members.set(socket.id, member);
      room.emptySince = null;
      socket.data.roomId = roomId;
      socket.join(roomId);

      // L'ack est envoyé avant le broadcast aux autres : le nouvel arrivant connaît déjà la salle.
      safeAck(ack, {
        ok: true,
        roomId,
        selfId: socket.id,
        peers: existingPeers,
        maxParticipants,
      });

      socket.to(roomId).emit('peer:joined', { peer: publicMember(member) });
      logRoom(roomId, `+ ${name} (${room.members.size} participant(s))`);
      announceRoom(room);
    });

    socket.on('signal:send', (payload) => {
      if (!payload || typeof payload !== 'object') return;
      const roomId = socket.data.roomId;
      if (!roomId) return;
      const room = rooms.get(roomId);
      if (!room || !room.members.has(socket.id)) return;

      const to = payload.to;
      if (typeof to !== 'string' || to === socket.id || !room.members.has(to)) return;

      const target = io.sockets.sockets.get(to);
      if (!target || target.data.roomId !== roomId) return;

      const clean = sanitizeSignal(payload.data);
      if (!clean) return;
      target.emit('signal:receive', { from: socket.id, data: clean });
    });

    socket.on('media:state', (payload) => {
      const roomId = socket.data.roomId;
      if (!roomId) return;
      const room = rooms.get(roomId);
      const member = room && room.members.get(socket.id);
      if (!member) return;
      member.media = normalizeMedia(payload);
      socket.to(roomId).emit('peer:media', { id: socket.id, media: { ...member.media } });
    });

    socket.on('room:leave', (payload, ack) => {
      const roomId = socket.data.roomId;
      removeMember(socket);
      if (roomId) socket.leave(roomId);
      safeAck(ack, { ok: true });
    });

    socket.on('disconnect', () => {
      removeMember(socket);
    });
  });

  /* --------------------------- Nettoyage périodique -------------------------- */
  const cleanupTimer = setInterval(() => pruneEmptyRooms(), 30000);
  cleanupTimer.unref();

  /* --------------------------------- Écoute ---------------------------------- */
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, bindHost);
  }).catch((error) => {
    if (error.code === 'EADDRINUSE') {
      throw new Error(`Le port ${port} est déjà utilisé. Arrêtez l’autre programme ou définissez PORT (ex. $env:PORT=3444).`);
    }
    if (error.code === 'EACCES') {
      throw new Error(`Accès refusé pour écouter sur le port ${port}. Essayez un port supérieur à 1024.`);
    }
    throw error;
  });

  /* --------------------------------- Affichage ------------------------------- */
  console.log('');
  console.log('  LocalMeet — visioconférence locale hors ligne');
  console.log('  ─────────────────────────────────────────────');

  if (runtime.secure) {
    console.log(`  Mode          : HTTPS (${runtime.certInfo?.source === 'env' ? 'TLS_CERT / TLS_KEY' : path.relative(ROOT, runtime.certInfo?.certPath || '')})`);
    console.log(`  Accueil       : ${runtime.baseUrl}/`);
    console.log(`  Local (PC)    : https://localhost:${runtime.port}/`);
  } else {
    console.log('  ⚠ MODE SECOURS HTTP — certificats HTTPS absents ou invalides.');
    console.log(`  Raison        : ${fallbackReason}`);
    console.log(`  Accueil       : ${runtime.baseUrl}/`);
    console.log(`  Local (PC)    : http://localhost:${runtime.port}/`);
    console.log('');
    console.log('  La caméra et le micro sont BLOQUÉS par les navigateurs sur un autre appareil');
    console.log('  en HTTP (contexte non sécurisé). Générez les certificats puis relancez :');
    console.log('');
    console.log('    mkcert -install');
    console.log('    mkcert -cert-file certs/cert.pem -key-file certs/key.pem 192.168.137.1 localhost 127.0.0.1 ::1');
    console.log('    npm start');
  }

  const others = candidates.filter((candidate) => candidate.address !== lanHost);
  if (others.length > 0) {
    console.log('  Autres IP détectées (si le QR ne s’ouvre pas, utilisez-en une) :');
    for (const candidate of others) {
      console.log(`    - ${formatBaseUrl(protocol, candidate.address, port)}/  (${candidate.interfaceName})`);
    }
  }
  const primaryInterface = primary.interfaceName ? `  [${primary.interfaceName}]` : '';
  console.log(`  IP prioritaire: ${lanHost}${primaryInterface}`);
  console.log(`  Participants  : ${maxParticipants} max. (mesh WebRTC — 4 à 6 recommandés)`);
  console.log(`  Salles vides  : supprimées après ${Math.round(ROOM_TTL_MS / 60000)} min`);
  if (publicHostOverride) console.log(`  PUBLIC_HOST   : ${publicHostOverride} (forcé)`);
  console.log('');
  console.log('  Pare-feu Windows (PowerShell administrateur) :');
  console.log(`    New-NetFirewallRule -DisplayName "LocalMeet HTTPS" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow -Profile Any`);
  console.log('    New-NetFirewallRule -DisplayName "LocalMeet WebRTC UDP" -Direction Inbound -Protocol UDP -LocalPort 49152-65535 -Action Allow -Profile Any');
  console.log('');
  console.log('  Ctrl+C pour arrêter.');
  console.log('');

  queueQr(async () => {
    const url = `${runtime.baseUrl}/`;
    const qr = await terminalQr(url);
    return [
      '┌── Scannez pour ouvrir LocalMeet sur un appareil ──',
      `│  ${url}`,
      '└────────────────────────────────────────────────────',
      '',
      qr.replace(/\s+$/, ''),
      '',
    ].join('\n');
  });

  /* --------------------------------- Arrêt ----------------------------------- */
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(cleanupTimer);
    console.log(`\nArrêt de LocalMeet (${signal})…`);
    try {
      io.close();
    } catch {
      /* déjà fermé */
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return { server, io, rooms, runtime };
}

if (require.main === module) {
  start().catch((error) => {
    console.error('\nLocalMeet n’a pas pu démarrer :');
    console.error(`  ${error.message}\n`);
    process.exit(1);
  });
}

module.exports = {
  start,
  normalizeRoomId,
  sanitizeName,
  normalizeMedia,
  isPrivateIPv4,
  scoreAddress,
  detectNetworkCandidates,
  resolveCertificates,
  formatBaseUrl,
  clamp,
};
