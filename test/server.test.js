'use strict';

const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { io } = require('socket.io-client');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

let port;
let baseUrl;
let child;
let serverOutput = '';
const clients = [];

async function waitForServer(url, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return;
    } catch {
      /* pas encore prêt */
    }
    await sleep(120);
  }
  throw new Error(`Le serveur de test n'a pas démarré. Sortie :\n${serverOutput}`);
}

async function api(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  let body = null;
  const text = await response.text();
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, headers: response.headers, body };
}

async function createRoom() {
  const response = await api('/api/rooms', { method: 'POST', body: JSON.stringify({}) });
  assert.equal(response.status, 201);
  return response.body;
}

function connectClient() {
  return new Promise((resolve, reject) => {
    const socket = io(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      timeout: 4000,
    });
    clients.push(socket);
    const timer = setTimeout(() => reject(new Error('Connexion Socket.io trop lente')), 5000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack manquant pour ${event}`)), 3000);
    socket.emit(event, payload, (response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

function waitForEvent(socket, event, predicate = () => true, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Événement ${event} non reçu à temps. Journal serveur :\n${serverOutput.slice(-900)}`));
    }, timeoutMs);
    function handler(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });
}

async function expectNoMatchingEvent(socket, event, predicate, durationMs = 300) {
  let fired = false;
  const handler = (payload) => {
    if (predicate(payload)) fired = true;
  };
  socket.on(event, handler);
  await sleep(durationMs);
  socket.off(event, handler);
  return !fired;
}

before(async () => {
  port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      // Force le repli HTTP pour des tests indépendants des certificats présents sur la machine.
      TLS_CERT: '__tests__/absent-cert.pem',
      TLS_KEY: '__tests__/absent-key.pem',
      HTTP_FALLBACK_PORT: String(port),
      NO_QR: '1',
      MAX_PARTICIPANTS: '3',
      PUBLIC_HOST: '127.0.0.1',
      ROOM_TTL_MINUTES: '5',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    serverOutput += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    serverOutput += chunk.toString();
  });
  await waitForServer(baseUrl);
});

after(async () => {
  for (const client of clients) {
    try {
      client.disconnect();
    } catch {
      /* déjà fermé */
    }
  }
  if (child && !child.killed) {
    child.kill();
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      sleep(2500),
    ]);
  }
});

test('santé, configuration et en-têtes de sécurité', async () => {
  const health = await api('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.secure, false); // mode HTTP de secours forcé

  const configResponse = await api('/api/config');
  assert.equal(configResponse.status, 200);
  assert.equal(configResponse.body.maxParticipants, 3);
  assert.equal(configResponse.body.roomBaseUrl, `${baseUrl}/r/`);
  assert.equal(configResponse.body.secure, false);
  assert.match(configResponse.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(configResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(configResponse.headers.get('x-frame-options'), 'DENY');
});

test('pages statiques : accueil, salle SPA, client Socket.io local et favicon', async () => {
  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /LocalMeet/);
  assert.match(html, /\/socket\.io\/socket\.io\.js/);
  assert.match(html, /\/app\.js/);
  assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)[^"'\s]+\/\/?/i, 'aucune ressource externe ne doit être chargée');
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);

  const spa = await fetch(`${baseUrl}/r/ABCD-EFGH`);
  assert.equal(spa.status, 200);
  assert.match(await spa.text(), /id="screen-room"/);

  const socketClient = await fetch(`${baseUrl}/socket.io/socket.io.js`);
  assert.equal(socketClient.status, 200);
  assert.match(await socketClient.text(), /socket\.io/);

  const favicon = await fetch(`${baseUrl}/favicon.svg`);
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get('content-type'), /image\/svg\+xml/);
});

test('création, consultation et QR code SVG d’une salle', async () => {
  const room = await createRoom();
  assert.match(room.roomId, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
  assert.equal(room.joinUrl, `${baseUrl}/r/${room.roomId}`);

  const info = await api(`/api/rooms/${room.roomId}`);
  assert.equal(info.status, 200);
  assert.equal(info.body.exists, true);
  assert.equal(info.body.participantCount, 0);
  assert.equal(info.body.full, false);

  const lowerNoDash = await api(`/api/rooms/${room.roomId.replace('-', '').toLowerCase()}`);
  assert.equal(lowerNoDash.status, 200);
  assert.equal(lowerNoDash.body.roomId, room.roomId);

  const qr = await fetch(`${baseUrl}/api/rooms/${room.roomId}/qr.svg?size=320`);
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get('content-type'), /image\/svg\+xml/);
  assert.equal(qr.headers.get('cache-control'), 'no-store');
  const svg = await qr.text();
  assert.match(svg, /<svg/);
  assert.match(svg, /<path/);
  assert.doesNotMatch(svg, /(?:href|src)\s*=\s*["']https?:/i, 'le QR est une image SVG locale sans ressource externe');
  assert.doesNotMatch(svg, /<image|<script|<foreignObject/i, 'le SVG ne contient que des formes vectorielles');
});

test('validations HTTP et erreurs propres', async () => {
  const invalid = await api('/api/rooms/INVALID');
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, 'INVALID_ROOM');

  const missing = await api('/api/rooms/AAAA-AAAA');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'ROOM_NOT_FOUND');

  const missingQr = await fetch(`${baseUrl}/api/rooms/AAAA-AAAA/qr.svg`);
  assert.equal(missingQr.status, 404);

  const badJson = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error, 'INVALID_JSON');

  const unknownApi = await api('/api/inconnu');
  assert.equal(unknownApi.status, 404);
  assert.equal(unknownApi.body.error, 'NOT_FOUND');
});

test('Socket.io : jointure, presence, signalisation, médias, limite et départ', async () => {
  const room = await createRoom();
  const otherRoom = await createRoom();

  const alice = await connectClient();
  const bob = await connectClient();
  const chloe = await connectClient();
  const dave = await connectClient();
  const erin = await connectClient();

  // Salles invalides / inexistantes
  const invalidJoin = await emitAck(alice, 'room:join', { roomId: 'NOPE', name: 'Alice' });
  assert.equal(invalidJoin.ok, false);
  assert.equal(invalidJoin.error, 'INVALID_ROOM');

  const missingJoin = await emitAck(alice, 'room:join', { roomId: 'AAAA-AAAA', name: 'Alice' });
  assert.equal(missingJoin.ok, false);
  assert.equal(missingJoin.error, 'ROOM_NOT_FOUND');

  // Alice crée la salle côté socket (premier membre)
  const aliceAck = await emitAck(alice, 'room:join', {
    roomId: room.roomId,
    name: '  Alice   Martin  ',
    media: { audio: true, video: true },
  });
  assert.equal(aliceAck.ok, true);
  assert.equal(aliceAck.selfId, alice.id);
  assert.equal(aliceAck.peers.length, 0);

  // Bob rejoint : Alice est prévenue, Bob reçoit Alice dans ses pairs
  const aliceSeesBob = waitForEvent(alice, 'peer:joined', (payload) => payload.peer.id === bob.id);
  const bobAck = await emitAck(bob, 'room:join', {
    roomId: room.roomId,
    name: '  Bob\u0000   Builder  ',
    media: { audio: true, video: false, screen: 'oui' },
  });
  assert.equal(bobAck.ok, true);
  assert.equal(bobAck.peers.length, 1);
  assert.equal(bobAck.peers[0].id, alice.id);
  assert.equal(bobAck.peers[0].name, 'Alice Martin');
  assert.deepEqual(bobAck.peers[0].media, { audio: true, video: true, screen: false });

  const bobEvent = await aliceSeesBob;
  assert.equal(bobEvent.peer.name, 'Bob Builder');
  assert.deepEqual(bobEvent.peer.media, { audio: true, video: false, screen: false });

  // Relais de signalisation (offre SDP) de Bob vers Alice
  const aliceGetsOffer = waitForEvent(
    alice,
    'signal:receive',
    (payload) => payload.from === bob.id && payload.data && payload.data.description
  );
  bob.emit('signal:send', {
    to: alice.id,
    data: { description: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' } },
  });
  const offer = await aliceGetsOffer;
  assert.equal(offer.data.description.type, 'offer');
  assert.match(offer.data.description.sdp, /^v=0/);

  // Relais d'un candidat ICE valide + rejet des charges invalides
  const aliceGetsCandidate = waitForEvent(
    alice,
    'signal:receive',
    (payload) => payload.from === bob.id && payload.data && payload.data.candidate
  );
  bob.emit('signal:send', { to: alice.id, data: { candidate: { candidate: '' } } });
  bob.emit('signal:send', { to: alice.id, data: { description: { type: 'rollback', sdp: '' } } });
  bob.emit('signal:send', {
    to: alice.id,
    data: { candidate: { candidate: 'candidate:1 1 udp 2122260223 192.168.137.2 54321 typ host', sdpMid: '0', sdpMLineIndex: 0 } },
  });
  const candidate = await aliceGetsCandidate;
  assert.equal(candidate.data.candidate.sdpMid, '0');
  assert.equal(candidate.data.candidate.sdpMLineIndex, 0);

  // Mise à jour média de Bob, stockée côté serveur et rediffusée
  const aliceSeesMedia = waitForEvent(alice, 'peer:media', (payload) => payload.id === bob.id);
  bob.emit('media:state', { audio: false, video: true, screen: true });
  const mediaUpdate = await aliceSeesMedia;
  assert.deepEqual(mediaUpdate.media, { audio: false, video: true, screen: true });

  // Un membre d'une autre salle ne peut pas recevoir de signal
  const daveAck = await emitAck(dave, 'room:join', { roomId: otherRoom.roomId, name: 'Dave', media: {} });
  assert.equal(daveAck.ok, true);
  const daveReceivesNothing = expectNoMatchingEvent(dave, 'signal:receive', () => true, 300);
  bob.emit('signal:send', { to: dave.id, data: { description: { type: 'offer', sdp: 'v=0' } } });
  assert.equal(await daveReceivesNothing, true, 'aucun signal ne doit traverser deux salles');

  // Chloe rejoint : elle voit l'état média à jour de Bob
  const aliceSeesChloe = waitForEvent(alice, 'peer:joined', (payload) => payload.peer.id === chloe.id);
  const bobSeesChloe = waitForEvent(bob, 'peer:joined', (payload) => payload.peer.id === chloe.id);
  const chloeAck = await emitAck(chloe, 'room:join', { roomId: room.roomId, name: 'Chloe', media: { audio: true, video: true } });
  assert.equal(chloeAck.ok, true);
  assert.equal(chloeAck.peers.length, 2);
  const bobInChloePeers = chloeAck.peers.find((peer) => peer.id === bob.id);
  assert.deepEqual(bobInChloePeers.media, { audio: false, video: true, screen: true });
  await Promise.all([aliceSeesChloe, bobSeesChloe]);

  // Limite de 3 participants (MAX_PARTICIPANTS=3)
  const erinRejected = await emitAck(erin, 'room:join', { roomId: room.roomId, name: 'Erin', media: {} });
  assert.equal(erinRejected.ok, false);
  assert.equal(erinRejected.error, 'ROOM_FULL');

  // Chloe quitte : les autres sont prévenus, Erin peut entrer
  const bobSeesChloeLeave = waitForEvent(bob, 'peer:left', (payload) => payload.id === chloe.id);
  const chloeLeaveAck = await emitAck(chloe, 'room:leave', {});
  assert.equal(chloeLeaveAck.ok, true);
  await bobSeesChloeLeave;

  const erinAck = await emitAck(erin, 'room:join', { roomId: room.roomId, name: 'Erin', media: { audio: true, video: false } });
  assert.equal(erinAck.ok, true);
  assert.deepEqual(erinAck.peers.map((peer) => peer.name).sort(), ['Alice Martin', 'Bob Builder']);

  // Déconnexions : peer:left puis salle vide mais toujours existante (TTL).
  // On mémorise les identifiants avant disconnect() : socket.io-client efface socket.id à la fermeture.
  const erinId = erin.id;
  const aliceId = alice.id;
  const bobSeesErinLeave = waitForEvent(bob, 'peer:left', (payload) => payload.id === erinId);
  erin.disconnect();
  await bobSeesErinLeave;

  let info = await api(`/api/rooms/${room.roomId}`);
  assert.equal(info.body.participantCount, 2);
  assert.equal(info.body.full, false);

  const bobSeesAliceLeave = waitForEvent(bob, 'peer:left', (payload) => payload.id === aliceId);
  alice.disconnect();
  await bobSeesAliceLeave;
  bob.disconnect();
  await sleep(200);

  info = await api(`/api/rooms/${room.roomId}`);
  assert.equal(info.status, 200);
  assert.equal(info.body.participantCount, 0);

  // Dave est toujours dans l'autre salle
  const otherInfo = await api(`/api/rooms/${otherRoom.roomId}`);
  assert.equal(otherInfo.body.participantCount, 1);
  dave.disconnect();
});

test('noms très longs tronqués et caractères de contrôle nettoyés', async () => {
  const room = await createRoom();
  const client = await connectClient();
  const observer = await connectClient();
  const longName = `  ${'A'.repeat(40)}\u001b[31m  texte  `;
  const ack = await emitAck(client, 'room:join', { roomId: room.roomId, name: longName, media: {} });
  assert.equal(ack.ok, true);

  const observerAck = await emitAck(observer, 'room:join', { roomId: room.roomId, name: 'Observateur', media: {} });
  assert.equal(observerAck.ok, true);
  assert.equal(observerAck.peers.length, 1);
  assert.equal(observerAck.peers[0].name, 'A'.repeat(28));
  assert.doesNotMatch(observerAck.peers[0].name, /[\u0000-\u001F]/);

  const info = await api(`/api/rooms/${room.roomId}`);
  assert.equal(info.body.participantCount, 2);
  client.disconnect();
  observer.disconnect();
});
