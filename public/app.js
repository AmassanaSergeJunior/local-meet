/* global io */
(() => {
  'use strict';

  /* ======================================================================== */
  /* Constantes & état                                                        */
  /* ======================================================================== */

  const NAME_KEY = 'localmeet.name';
  const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const NAME_MAX = 28;
  const ROOM_ID_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;

  // Aucun serveur STUN/TURN : uniquement des candidats hôtes sur le réseau local.
  const RTC_CONFIG = {
    iceServers: [],
    iceCandidatePoolSize: 0,
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
  };

  const AUDIO_CONSTRAINTS = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };

  const VIDEO_CONSTRAINTS = {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 24, max: 30 },
    facingMode: 'user',
  };

  const state = {
    screen: 'home',
    roomId: null,
    isNewRoom: false,
    name: '',
    roomFull: false,
    roomLost: false,
    // Média local
    localStream: null,
    screenStream: null,
    prejoinReady: false,
    mediaBusy: false,
    shareBusy: false,
    lastMediaError: null,
    // Session temps réel
    socket: null,
    selfId: null,
    joined: false,
    joining: false,
    rejoinPending: false,
    rejoining: false,
    intentionalLeave: false,
    leaving: false,
    peers: new Map(),
    localTile: null,
    previewToken: 0,
    config: {
      secure: window.location.protocol === 'https:',
      roomBaseUrl: `${window.location.origin}/r/`,
      lanHost: window.location.hostname,
      port: Number(window.location.port) || 0,
      maxParticipants: 8,
    },
  };

  /* ======================================================================== */
  /* Raccourcis DOM & utilitaires                                             */
  /* ======================================================================== */

  const $ = (id) => document.getElementById(id);

  const els = {
    screens: { home: $('screen-home'), prejoin: $('screen-prejoin'), room: $('screen-room') },
    // Accueil
    homeName: $('homeName'),
    createForm: $('createForm'),
    createBtn: $('createBtn'),
    joinForm: $('joinForm'),
    joinCode: $('joinCode'),
    joinBtn: $('joinBtn'),
    homeError: $('homeError'),
    // Pré-join
    prejoinBackBtn: $('prejoinBackBtn'),
    previewCard: document.querySelector('.prejoin-preview'),
    previewVideo: $('previewVideo'),
    previewPlaceholder: $('previewPlaceholder'),
    previewPlaceholderText: $('previewPlaceholderText'),
    previewMicChip: $('previewMicChip'),
    previewMicChipText: $('previewMicChipText'),
    previewCamChip: $('previewCamChip'),
    previewCamChipText: $('previewCamChipText'),
    prejoinContent: $('prejoinContent'),
    prejoinNewBadge: $('prejoinNewBadge'),
    prejoinTitle: $('prejoinTitle'),
    prejoinSubtitle: $('prejoinSubtitle'),
    prejoinRoomCode: $('prejoinRoomCode'),
    prejoinForm: $('prejoinForm'),
    prejoinName: $('prejoinName'),
    prejoinMicBtn: $('prejoinMicBtn'),
    prejoinMicLabel: $('prejoinMicLabel'),
    prejoinCamBtn: $('prejoinCamBtn'),
    prejoinCamLabel: $('prejoinCamLabel'),
    prejoinMediaNote: $('prejoinMediaNote'),
    prejoinError: $('prejoinError'),
    joinRoomBtn: $('joinRoomBtn'),
    joinRoomBtnLabel: $('joinRoomBtnLabel'),
    prejoinNotFound: $('prejoinNotFound'),
    // Salle
    roomCodeChip: $('roomCodeChip'),
    roomCodeTop: $('roomCodeTop'),
    connStatus: $('connStatus'),
    connStatusText: $('connStatusText'),
    participantCount: $('participantCount'),
    btnInviteTop: $('btnInviteTop'),
    videoGrid: $('videoGrid'),
    invitePanel: $('invitePanel'),
    inviteQr: $('inviteQr'),
    inviteRoomCode: $('inviteRoomCode'),
    inviteLinkInput: $('inviteLinkInput'),
    btnCopyLinkInline: $('btnCopyLinkInline'),
    btnMic: $('btnMic'),
    btnCam: $('btnCam'),
    btnScreen: $('btnScreen'),
    btnLeave: $('btnLeave'),
    // Modale d'invitation
    inviteModal: $('inviteModal'),
    inviteModalClose: $('inviteModalClose'),
    modalQr: $('modalQr'),
    modalRoomCode: $('modalRoomCode'),
    modalLinkInput: $('modalLinkInput'),
    btnCopyCodeModal: $('btnCopyCodeModal'),
    btnCopyLinkModal: $('btnCopyLinkModal'),
    // Salle perdue
    fatalOverlay: $('fatalOverlay'),
    fatalTitle: $('fatalTitle'),
    fatalText: $('fatalText'),
    fatalHomeBtn: $('fatalHomeBtn'),
    toastRegion: $('toastRegion'),
  };

  function storageGet(key) {
    try {
      return localStorage.getItem(key) || '';
    } catch {
      return '';
    }
  }

  function storageSet(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* stockage indisponible (navigation privée) : sans conséquence */
    }
  }

  function normalizeRoomId(raw) {
    let value = String(raw ?? '').trim();
    const fromUrl = value.match(/\/r\/([^/?#\s]+)/i);
    if (fromUrl) {
      try {
        value = decodeURIComponent(fromUrl[1]);
      } catch {
        value = fromUrl[1];
      }
    }
    const compact = value.toUpperCase().replace(/[\s-]+/g, '');
    if (!ROOM_ID_RE.test(compact)) return null;
    return `${compact.slice(0, 4)}-${compact.slice(4)}`;
  }

  function cleanName(raw) {
    return Array.from(
      String(raw ?? '')
        .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
      .slice(0, NAME_MAX)
      .join('');
  }

  function getSavedName() {
    return cleanName(storageGet(NAME_KEY));
  }

  function setIcon(container, name) {
    const use = container && container.querySelector('use');
    if (use) use.setAttribute('href', `#icon-${name}`);
  }

  function hashString(value) {
    let hash = 0;
    for (let i = 0; i < value.length; i += 1) {
      hash = (hash * 31 + value.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
  }

  function getInitials(name) {
    const parts = String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length === 0) return '?';
    const first = Array.from(parts[0])[0] || '';
    const second = parts.length > 1 ? Array.from(parts[parts.length - 1])[0] || '' : '';
    return `${first}${second}`.toUpperCase() || '?';
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function showScreen(name) {
    state.screen = name;
    document.body.dataset.screen = name;
    for (const key of Object.keys(els.screens)) {
      els.screens[key].hidden = key !== name;
    }
    window.scrollTo(0, 0);
  }

  function showToast(message, type = 'info', duration = 3200) {
    if (!els.toastRegion || !message) return;
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    const iconName = type === 'error' ? 'alert' : type === 'success' ? 'check' : 'shield';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('class', 'icon');
    icon.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#icon-${iconName}`);
    icon.appendChild(use);
    const text = document.createElement('span');
    text.textContent = message;
    toast.append(icon, text);
    els.toastRegion.appendChild(toast);
    while (els.toastRegion.children.length > 3) els.toastRegion.firstElementChild.remove();
    setTimeout(() => {
      toast.classList.add('is-leaving');
      setTimeout(() => toast.remove(), 260);
    }, duration);
  }

  async function copyText(text, successMessage) {
    if (!text) return false;
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      area.remove();
    }
    showToast(copied ? successMessage : 'Copie impossible. Sélectionnez le texte manuellement.', copied ? 'success' : 'error');
    return copied;
  }

  async function api(path, options = {}) {
    const { headers: extraHeaders, ...rest } = options;
    let response;
    try {
      response = await fetch(path, {
        ...rest,
        headers: {
          Accept: 'application/json',
          ...(rest.body ? { 'Content-Type': 'application/json' } : {}),
          ...(extraHeaders || {}),
        },
      });
    } catch {
      const error = new Error('Serveur local injoignable.');
      error.code = 'NETWORK';
      throw error;
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error((data && data.message) || `Erreur HTTP ${response.status}`);
      error.code = (data && data.error) || 'HTTP_ERROR';
      error.status = response.status;
      throw error;
    }
    return data;
  }

  /* ======================================================================== */
  /* Média local (caméra, micro, partage d'écran)                             */
  /* ======================================================================== */

  function canUseMedia() {
    return !!(window.isSecureContext && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
  }

  function stopStream(stream) {
    if (!stream) return;
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        /* déjà arrêtée */
      }
    });
  }

  function getLocalTrack(kind) {
    if (!state.localStream) return null;
    return state.localStream.getTracks().find((track) => track.kind === kind && track.readyState === 'live') || null;
  }

  function isLocalMediaOn(kind) {
    const track = getLocalTrack(kind);
    return !!(track && track.enabled);
  }

  function getMediaState() {
    return {
      audio: isLocalMediaOn('audio'),
      video: isLocalMediaOn('video'),
      screen: !!state.screenStream,
    };
  }

  function attachTrackEnded(track) {
    if (!track || track.__localMeetBound) return;
    track.__localMeetBound = true;
    track.addEventListener('ended', () => {
      if (state.screen === 'prejoin') {
        updatePreviewUI();
      } else if (state.screen === 'room') {
        afterLocalMediaChanged();
      }
    });
  }

  function attachStreamListeners(stream) {
    if (!stream) return;
    stream.getTracks().forEach(attachTrackEnded);
  }

  async function getUserMediaSafe(constraints) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      state.lastMediaError = (error && error.name) || 'Error';
      return null;
    }
  }

  /**
   * Demande caméra + micro. En cas d'échec matériel (pas de caméra, device occupé),
   * tente chaque périphérique séparément pour permettre un rejoindre en audio seul,
   * vidéo seule, ou réception seule.
   */
  async function acquireInitialStream() {
    const stream = new MediaStream();
    if (!canUseMedia()) {
      state.lastMediaError = 'INSECURE_CONTEXT';
      return stream;
    }

    try {
      const full = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS, video: VIDEO_CONSTRAINTS });
      full.getTracks().forEach((track) => stream.addTrack(track));
      state.lastMediaError = null;
      return stream;
    } catch (error) {
      state.lastMediaError = (error && error.name) || 'Error';
      if (error && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
        return stream;
      }
    }

    const [audioResult, videoResult] = await Promise.all([
      getUserMediaSafe({ audio: AUDIO_CONSTRAINTS }),
      getUserMediaSafe({ video: VIDEO_CONSTRAINTS }),
    ]);

    for (const result of [audioResult, videoResult]) {
      if (!result) continue;
      for (const track of result.getTracks()) {
        if (track.kind === 'audio' || track.kind === 'video') stream.addTrack(track);
        else track.stop();
      }
    }
    return stream;
  }

  async function ensureLocalTrack(kind) {
    if (!canUseMedia()) {
      state.lastAcquireError = 'INSECURE_CONTEXT';
      state.lastMediaError = 'INSECURE_CONTEXT';
      return null;
    }
    try {
      const constraints = kind === 'audio' ? { audio: AUDIO_CONSTRAINTS } : { video: VIDEO_CONSTRAINTS };
      const grabbed = await navigator.mediaDevices.getUserMedia(constraints);
      const track = grabbed.getTracks().find((candidate) => candidate.kind === kind) || null;
      grabbed.getTracks().forEach((candidate) => {
        if (candidate !== track) candidate.stop();
      });
      if (!track) return null;
      if (!state.localStream) state.localStream = new MediaStream();
      state.localStream.addTrack(track);
      attachTrackEnded(track);
      state.lastAcquireError = null;
      return track;
    } catch (error) {
      state.lastAcquireError = (error && error.name) || 'Error';
      state.lastMediaError = state.lastAcquireError;
      return null;
    }
  }

  function stopScreenTracks() {
    if (!state.screenStream) return;
    const stream = state.screenStream;
    state.screenStream = null;
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        /* déjà arrêtée */
      }
    });
  }

  function stopLocalMedia() {
    stopScreenTracks();
    stopStream(state.localStream);
    state.localStream = null;
    state.shareBusy = false;
    state.mediaBusy = false;
    if (els.previewVideo) els.previewVideo.srcObject = null;
  }

  function stopPreviewMedia() {
    stopStream(state.localStream);
    state.localStream = null;
    if (els.previewVideo) els.previewVideo.srcObject = null;
  }

  /* ======================================================================== */
  /* Accueil                                                                  */
  /* ======================================================================== */

  function showHomeError(message) {
    els.homeError.textContent = message;
    els.homeError.hidden = false;
  }

  function hideHomeError() {
    els.homeError.hidden = true;
    els.homeError.textContent = '';
  }

  function setButtonLoading(button, loading) {
    if (!button) return;
    button.classList.toggle('is-loading', loading);
    button.disabled = loading;
  }

  async function handleCreateRoom(event) {
    event.preventDefault();
    hideHomeError();
    const name = cleanName(els.homeName.value) || getSavedName();
    if (!name) {
      showHomeError('Entrez votre nom pour créer une salle.');
      els.homeName.focus();
      return;
    }
    storageSet(NAME_KEY, name);
    setButtonLoading(els.createBtn, true);
    try {
      const data = await api('/api/rooms', { method: 'POST', body: JSON.stringify({ name }) });
      const roomId = normalizeRoomId(data && data.roomId);
      if (!roomId) throw new Error('Réponse du serveur invalide.');
      window.location.href = `/r/${encodeURIComponent(roomId)}?new=1`;
    } catch (error) {
      setButtonLoading(els.createBtn, false);
      showHomeError(
        error && error.code === 'SERVER_BUSY'
          ? error.message
          : 'Impossible de créer la salle. Vérifiez que le serveur LocalMeet est lancé, puis réessayez.'
      );
    }
  }

  async function handleJoinRoom(event) {
    event.preventDefault();
    hideHomeError();
    const name = cleanName(els.homeName.value) || getSavedName();
    if (!name) {
      showHomeError('Entrez votre nom pour rejoindre la salle.');
      els.homeName.focus();
      return;
    }
    const roomId = normalizeRoomId(els.joinCode.value);
    if (!roomId) {
      showHomeError('Code invalide. Format attendu : ABCD-EFGH (8 caractères, sans I, O, 0 ni 1).');
      els.joinCode.focus();
      return;
    }
    storageSet(NAME_KEY, name);
    setButtonLoading(els.joinBtn, true);
    try {
      const info = await api(`/api/rooms/${encodeURIComponent(roomId)}`);
      if (!info || !info.exists) {
        const error = new Error('Salle introuvable.');
        error.code = 'ROOM_NOT_FOUND';
        throw error;
      }
      if (info.full) {
        const error = new Error('Salle complète.');
        error.code = 'ROOM_FULL';
        throw error;
      }
      window.location.href = `/r/${encodeURIComponent(roomId)}`;
    } catch (error) {
      setButtonLoading(els.joinBtn, false);
      if (error && error.code === 'ROOM_NOT_FOUND') {
        showHomeError('Salle introuvable. Vérifiez le code ou scannez à nouveau le QR code de l’hôte.');
      } else if (error && error.code === 'ROOM_FULL') {
        showHomeError('Cette salle est complète. Réessayez lorsqu’un participant aura quitté la réunion.');
      } else if (error && error.code === 'INVALID_ROOM') {
        showHomeError('Code invalide. Format attendu : ABCD-EFGH.');
      } else {
        showHomeError('Serveur LocalMeet injoignable. Vérifiez qu’il est lancé et que vous êtes sur le bon Wi-Fi.');
      }
    }
  }

  /* ======================================================================== */
  /* Pré-join : aperçu caméra + nom                                           */
  /* ======================================================================== */

  function showPrejoinError(message) {
    els.prejoinError.textContent = message;
    els.prejoinError.hidden = false;
  }

  function hidePrejoinError() {
    els.prejoinError.hidden = true;
    els.prejoinError.textContent = '';
  }

  function showPrejoinNotFound() {
    state.previewToken += 1;
    state.prejoinReady = false;
    state.joining = false;
    state.mediaBusy = false;
    stopPreviewMedia();
    els.previewPlaceholder.dataset.state = 'off';
    els.prejoinContent.hidden = true;
    els.prejoinNotFound.hidden = false;
    if (els.previewCard) els.previewCard.hidden = true;
    updatePreviewUI();
  }

  function setChip(chip, textEl, on, label) {
    chip.classList.toggle('is-off', !on);
    setIcon(chip, chip.id === 'previewMicChip' ? (on ? 'mic' : 'mic-off') : on ? 'video' : 'video-off');
    textEl.textContent = label;
  }

  function updatePrejoinToggle(button, labelEl, kind, on, label) {
    button.setAttribute('aria-pressed', String(on));
    button.classList.toggle('is-off', !on);
    const iconName = kind === 'audio' ? (on ? 'mic' : 'mic-off') : on ? 'video' : 'video-off';
    setIcon(button, iconName);
    labelEl.textContent = label;
  }

  function prejoinNoteText(hasAudio, hasVideo) {
    if (!state.prejoinReady) return { text: 'Demande d’accès à la caméra et au micro…', tone: '' };
    if (state.mediaBusy) return { text: 'Activation du périphérique…', tone: '' };
    if (state.lastMediaError === 'INSECURE_CONTEXT' && !hasAudio && !hasVideo) {
      return {
        text: 'Caméra et micro indisponibles : ouvrez cette page en HTTPS (ou sur localhost). Vous pouvez rejoindre en mode réception seule.',
        tone: 'warning',
      };
    }
    if (hasAudio && hasVideo) {
      return { text: 'Caméra et micro prêts. Tout reste sur votre réseau local.', tone: 'ok' };
    }
    if (hasAudio && !hasVideo) {
      return { text: 'Micro prêt, caméra indisponible. Continuez en audio seul(e) ou cliquez sur « Caméra » pour réessayer.', tone: 'warning' };
    }
    if (!hasAudio && hasVideo) {
      return { text: 'Caméra prête, micro indisponible. Continuez sans micro ou cliquez sur « Micro » pour réessayer.', tone: 'warning' };
    }
    if (state.lastMediaError === 'NotAllowedError' || state.lastMediaError === 'SecurityError') {
      return {
        text: 'Accès caméra/micro refusé. Autorisez-les dans le navigateur puis cliquez sur un bouton pour réessayer. Vous pouvez aussi rejoindre en mode réception seule.',
        tone: 'warning',
      };
    }
    if (state.lastMediaError === 'NotFoundError' || state.lastMediaError === 'DevicesNotFoundError') {
      return { text: 'Aucune caméra ni micro détecté. Vous pouvez rejoindre en mode réception seule.', tone: 'warning' };
    }
    return {
      text: 'Caméra et micro indisponibles. Cliquez sur un bouton pour réessayer, ou rejoignez en mode réception seule.',
      tone: 'warning',
    };
  }

  function updatePreviewUI() {
    const audioTrack = getLocalTrack('audio');
    const videoTrack = getLocalTrack('video');
    const micOn = !!(audioTrack && audioTrack.enabled);
    const camOn = !!(videoTrack && videoTrack.enabled);

    if (els.previewVideo.srcObject !== (state.localStream || null)) {
      els.previewVideo.srcObject = state.localStream || null;
    }
    els.previewVideo.classList.toggle('is-mirrored', camOn);
    if (camOn) {
      const playPromise = els.previewVideo.play();
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
    }

    if (camOn) {
      els.previewPlaceholder.dataset.state = 'hidden';
    } else if (!state.prejoinReady) {
      els.previewPlaceholder.dataset.state = 'loading';
      els.previewPlaceholderText.textContent = 'Initialisation de la caméra…';
    } else {
      els.previewPlaceholder.dataset.state = 'off';
      if (!videoTrack) {
        if (state.lastMediaError === 'NotAllowedError') els.previewPlaceholderText.textContent = 'Accès caméra refusé';
        else if (state.lastMediaError === 'INSECURE_CONTEXT') els.previewPlaceholderText.textContent = 'HTTPS requis pour la caméra';
        else els.previewPlaceholderText.textContent = 'Caméra indisponible';
      } else {
        els.previewPlaceholderText.textContent = 'Caméra coupée';
      }
    }

    setChip(els.previewMicChip, els.previewMicChipText, micOn, micOn ? 'Micro actif' : audioTrack ? 'Micro coupé' : 'Micro indisponible');
    setChip(els.previewCamChip, els.previewCamChipText, camOn, camOn ? 'Caméra active' : videoTrack ? 'Caméra coupée' : 'Caméra indisponible');

    updatePrejoinToggle(els.prejoinMicBtn, els.prejoinMicLabel, 'audio', micOn, micOn ? 'Micro actif' : 'Micro coupé');
    updatePrejoinToggle(els.prejoinCamBtn, els.prejoinCamLabel, 'video', camOn, camOn ? 'Caméra active' : 'Caméra coupée');

    const controlsLocked = !state.prejoinReady || state.mediaBusy || state.joining;
    els.prejoinMicBtn.disabled = controlsLocked;
    els.prejoinCamBtn.disabled = controlsLocked;
    els.prejoinName.disabled = state.joining;
    els.joinRoomBtn.disabled = !state.prejoinReady || state.joining;
    els.joinRoomBtn.classList.toggle('is-loading', state.joining);
    els.joinRoomBtnLabel.textContent = state.joining
      ? 'Connexion…'
      : state.isNewRoom
        ? 'Créer et entrer'
        : 'Rejoindre la salle';

    const note = prejoinNoteText(!!audioTrack, !!videoTrack);
    els.prejoinMediaNote.textContent = note.text;
    els.prejoinMediaNote.dataset.tone = note.tone;
  }

  async function loadPreviewMedia(token) {
    const stream = await acquireInitialStream();
    if (token !== state.previewToken) {
      stopStream(stream);
      return;
    }
    state.localStream = stream;
    attachStreamListeners(stream);
  }

  async function checkPrejoinRoom(roomId, token) {
    try {
      const info = await api(`/api/rooms/${encodeURIComponent(roomId)}`);
      if (token !== state.previewToken) return;
      if (info && Number.isFinite(info.maxParticipants)) state.config.maxParticipants = info.maxParticipants;
      state.roomFull = !!(info && info.full);
      if (state.roomFull) {
        showPrejoinError(`La salle est complète (${state.config.maxParticipants} participants maximum). Réessayez si quelqu’un quitte la réunion.`);
      }
    } catch (error) {
      if (token !== state.previewToken) return;
      if (error && (error.code === 'ROOM_NOT_FOUND' || error.code === 'INVALID_ROOM' || error.status === 404 || error.status === 400)) {
        showPrejoinNotFound();
      } else {
        showPrejoinError('Serveur LocalMeet injoignable. Vérifiez qu’il est lancé, puis rechargez la page.');
      }
    }
  }

  async function enterPrejoin(roomId, isNewRoom) {
    state.roomId = roomId;
    state.isNewRoom = isNewRoom;
    state.joined = false;
    state.joining = false;
    state.rejoinPending = false;
    state.rejoining = false;
    state.intentionalLeave = false;
    state.leaving = false;
    state.roomLost = false;
    state.roomFull = false;
    state.prejoinReady = false;
    state.mediaBusy = false;
    state.lastMediaError = null;
    state.peers.clear();
    state.localTile = null;
    state.selfId = null;
    closeInviteModal();

    showScreen('prejoin');
    document.title = `Rejoindre la salle ${roomId} · LocalMeet`;
    els.fatalOverlay.hidden = true;
    els.prejoinContent.hidden = false;
    els.prejoinNotFound.hidden = true;
    if (els.previewCard) els.previewCard.hidden = false;
    els.prejoinRoomCode.textContent = roomId;
    els.prejoinNewBadge.hidden = !isNewRoom;
    els.prejoinTitle.textContent = isNewRoom ? 'Vous créez une nouvelle salle' : 'Prêt à rejoindre la salle ?';
    els.prejoinSubtitle.textContent = isNewRoom
      ? 'Vérifiez votre caméra et votre micro, puis entrez pour afficher le QR code d’invitation.'
      : 'Vérifiez votre caméra et votre micro avant d’entrer.';
    els.prejoinName.value = getSavedName();
    hidePrejoinError();

    stopPreviewMedia();
    const token = ++state.previewToken;
    updatePreviewUI();

    await Promise.all([checkPrejoinRoom(roomId, token), loadPreviewMedia(token)]);
    if (token !== state.previewToken) return;
    state.prejoinReady = true;
    updatePreviewUI();
  }

  async function handlePrejoinToggle(kind) {
    if (state.mediaBusy || state.joining || !state.prejoinReady) return;
    const track = getLocalTrack(kind);
    if (track) {
      track.enabled = !track.enabled;
      updatePreviewUI();
      return;
    }
    state.mediaBusy = true;
    updatePreviewUI();
    await ensureLocalTrack(kind);
    state.mediaBusy = false;
    updatePreviewUI();
  }

  async function handlePrejoinSubmit(event) {
    event.preventDefault();
    if (state.joining || !state.prejoinReady) return;
    hidePrejoinError();
    const name = cleanName(els.prejoinName.value);
    if (!name) {
      showPrejoinError('Entrez votre nom pour continuer.');
      els.prejoinName.focus();
      return;
    }
    storageSet(NAME_KEY, name);
    state.name = name;
    state.joining = true;
    updatePreviewUI();
    try {
      await joinRoom({ roomId: state.roomId, name, isRejoin: false });
      state.joining = false;
    } catch (error) {
      state.joining = false;
      if (state.screen !== 'prejoin') return;
      if (error && (error.code === 'ROOM_NOT_FOUND' || error.code === 'INVALID_ROOM')) {
        showPrejoinNotFound();
        return;
      }
      if (error && error.code === 'ROOM_FULL') {
        state.roomFull = true;
        updatePreviewUI();
        showPrejoinError(`La salle est complète (${state.config.maxParticipants} participants maximum).`);
        return;
      }
      updatePreviewUI();
      showPrejoinError('Connexion au serveur LocalMeet impossible. Vérifiez qu’il est lancé, puis réessayez.');
    }
  }

  function leavePrejoin() {
    state.previewToken += 1;
    state.prejoinReady = false;
    stopPreviewMedia();
    window.location.href = '/';
  }

  /* ======================================================================== */
  /* Session temps réel : Socket.io                                           */
  /* ======================================================================== */

  function normalizeMediaClient(input) {
    const value = input && typeof input === 'object' ? input : {};
    return { audio: value.audio === true, video: value.video === true, screen: value.screen === true };
  }

  function getJoinUrl() {
    return `${state.config.roomBaseUrl}${encodeURIComponent(state.roomId)}`;
  }

  function setupRoomChrome() {
    const code = state.roomId || '';
    const link = getJoinUrl();
    els.roomCodeTop.textContent = code;
    els.inviteRoomCode.textContent = code;
    els.modalRoomCode.textContent = code;
    els.inviteLinkInput.value = link;
    els.modalLinkInput.value = link;
    const qrSrc = `/api/rooms/${encodeURIComponent(code)}/qr.svg?size=480`;
    if (els.inviteQr.getAttribute('src') !== qrSrc) els.inviteQr.src = qrSrc;
    if (els.modalQr.getAttribute('src') !== qrSrc) els.modalQr.src = qrSrc;
    document.title = `${state.name || 'LocalMeet'} · Salle ${code} · LocalMeet`;
  }

  function updateConnectionUI(mode) {
    const labels = { connected: 'Connecté', reconnecting: 'Reconnexion…', lost: 'Salle indisponible' };
    els.connStatus.dataset.state = mode;
    els.connStatusText.textContent = labels[mode] || labels.connected;
  }

  function initSocket() {
    const socket = io({
      autoConnect: false,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 700,
      reconnectionDelayMax: 5000,
      timeout: 10000,
    });
    state.socket = socket;

    socket.on('connect', onSocketConnect);
    socket.on('disconnect', onSocketDisconnect);
    socket.on('connect_error', (error) => {
      console.warn('[socket] connexion impossible :', error && error.message);
    });

    socket.on('peer:joined', (payload) => {
      if (!state.joined || state.roomLost) return;
      const info = payload && payload.peer;
      if (!info || typeof info.id !== 'string' || info.id === state.selfId) return;
      const existing = state.peers.get(info.id);
      if (existing) {
        updatePeerInfo(existing, info);
        return;
      }
      createPeer(info.id, info);
    });

    socket.on('peer:left', (payload) => {
      const id = payload && payload.id;
      if (typeof id !== 'string') return;
      closePeer(id);
    });

    socket.on('peer:media', (payload) => {
      if (!payload || typeof payload.id !== 'string') return;
      const peer = state.peers.get(payload.id);
      if (!peer) return;
      peer.media = normalizeMediaClient(payload.media);
      updateRemoteTile(peer);
      if (peer.media.audio || peer.media.video || peer.media.screen) tryPlayRemote(peer);
    });

    socket.on('signal:receive', (payload) => {
      if (!payload || typeof payload.from !== 'string') return;
      handleIncomingSignal(payload.from, payload.data);
    });
  }

  function ensureSocketConnected() {
    return new Promise((resolve, reject) => {
      const socket = state.socket;
      if (!socket) {
        reject(Object.assign(new Error('Socket.io indisponible.'), { code: 'NO_SOCKET' }));
        return;
      }
      if (socket.connected) {
        resolve();
        return;
      }
      let settled = false;
      const timer = setTimeout(() => finish(Object.assign(new Error('Délai de connexion dépassé.'), { code: 'TIMEOUT' })), 10000);
      function cleanup() {
        clearTimeout(timer);
        socket.off('connect', onConnect);
        socket.off('connect_error', onError);
      }
      function finish(error) {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve();
      }
      function onConnect() {
        finish();
      }
      function onError() {
        finish(Object.assign(new Error('Connexion au serveur LocalMeet impossible.'), { code: 'NETWORK' }));
      }
      socket.once('connect', onConnect);
      socket.once('connect_error', onError);
      socket.connect();
    });
  }

  function emitWithTimeout(event, payload, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const socket = state.socket;
      if (!socket || !socket.connected) {
        reject(Object.assign(new Error('Connexion au serveur perdue.'), { code: 'NETWORK' }));
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(Object.assign(new Error('Le serveur local ne répond pas.'), { code: 'TIMEOUT' }));
      }, timeoutMs);
      socket.emit(event, payload, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(response);
      });
    });
  }

  function onSocketConnect() {
    if (state.screen === 'room' && state.rejoinPending && !state.intentionalLeave && !state.roomLost) {
      attemptRejoin();
    }
  }

  function onSocketDisconnect(reason) {
    if (state.screen !== 'room' || state.intentionalLeave || state.leaving || state.roomLost) return;
    const wasJoined = state.joined;
    state.joined = false;
    state.rejoinPending = true;
    state.selfId = null;
    closeAllPeers();
    mountLocalTile();
    updateConnectionUI('reconnecting');
    updateControls();
    if (wasJoined) {
      console.warn('[socket] déconnexion :', reason);
      showToast('Connexion interrompue. Reconnexion à la salle…', 'info');
    }
  }

  async function attemptRejoin() {
    if (state.rejoining || state.roomLost || state.intentionalLeave || state.screen !== 'room') return;
    state.rejoining = true;
    state.rejoinPending = false;
    try {
      await joinRoom({ roomId: state.roomId, name: state.name, isRejoin: true });
      updateConnectionUI('connected');
      showToast('Reconnecté à la salle.', 'success');
    } catch (error) {
      const code = error && error.code;
      if (code === 'ROOM_NOT_FOUND' || code === 'INVALID_ROOM' || code === 'ROOM_FULL') {
        showRoomLost(code);
      } else if (state.socket && state.socket.connected && !state.intentionalLeave) {
        setTimeout(() => {
          if (state.screen === 'room' && !state.joined && !state.roomLost && !state.intentionalLeave) {
            state.rejoinPending = true;
            attemptRejoin();
          }
        }, 2000);
      } else if (!state.intentionalLeave) {
        state.rejoinPending = true;
      }
    } finally {
      state.rejoining = false;
      if (state.rejoinPending && state.socket && state.socket.connected && !state.roomLost && !state.intentionalLeave) {
        attemptRejoin();
      }
    }
  }

  function showRoomLost(code) {
    state.roomLost = true;
    state.joined = false;
    state.rejoinPending = false;
    closeInviteModal();
    if (code === 'ROOM_FULL') {
      els.fatalTitle.textContent = 'La salle est complète';
      els.fatalText.textContent = `La salle a atteint la limite de ${state.config.maxParticipants} participants pendant votre déconnexion.`;
    } else {
      els.fatalTitle.textContent = 'Connexion à la salle perdue';
      els.fatalText.textContent = 'Cette salle a expiré ou n’est plus disponible. Retournez à l’accueil pour créer une nouvelle salle.';
    }
    els.fatalOverlay.hidden = false;
    updateConnectionUI('lost');
    updateControls();
  }

  async function joinRoom({ roomId, name, isRejoin }) {
    await ensureSocketConnected();
    const response = await emitWithTimeout('room:join', { roomId, name, media: getMediaState() }, 12000);
    if (!response || !response.ok) {
      const error = new Error((response && response.message) || 'Impossible de rejoindre la salle.');
      error.code = (response && response.error) || 'JOIN_FAILED';
      throw error;
    }

    state.selfId = response.selfId;
    state.roomId = response.roomId || roomId;
    state.name = name;
    state.joined = true;
    state.rejoinPending = false;
    state.roomLost = false;
    if (Number.isFinite(response.maxParticipants)) state.config.maxParticipants = response.maxParticipants;

    closeAllPeers();
    if (!isRejoin) {
      showScreen('room');
      hidePrejoinError();
      try {
        history.replaceState(null, '', `/r/${encodeURIComponent(state.roomId)}`);
      } catch {
        /* historique indisponible */
      }
    }

    els.fatalOverlay.hidden = true;
    updateConnectionUI('connected');
    setupRoomChrome();
    mountLocalTile();

    const existing = Array.isArray(response.peers) ? response.peers : [];
    for (const info of existing) {
      if (info && typeof info.id === 'string' && info.id !== state.selfId) createPeer(info.id, info);
    }
    updateGrid();
    updateLocalTile();
    updateControls();
    return response;
  }

  async function leaveRoom() {
    if (state.leaving) return;
    state.leaving = true;
    state.intentionalLeave = true;
    state.joined = false;
    state.rejoinPending = false;
    closeInviteModal();
    try {
      if (state.socket && state.socket.connected) {
        await Promise.race([emitWithTimeout('room:leave', {}, 500).catch(() => {}), delay(450)]);
      }
    } catch {
      /* on quitte quand même */
    }
    closeAllPeers();
    stopLocalMedia();
    els.videoGrid.replaceChildren();
    state.localTile = null;
    if (state.socket) state.socket.disconnect();
    window.location.href = '/';
  }

  /* ======================================================================== */
  /* WebRTC : maillage (mesh) sans STUN/TURN                                  */
  /* ======================================================================== */

  function createIcon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#icon-${name}`);
    svg.appendChild(use);
    return svg;
  }

  function buildTile(id, name, isLocal) {
    const el = document.createElement('article');
    el.className = `tile ${isLocal ? 'tile--local' : 'tile--remote'}`;
    el.dataset.peerId = id;

    const videoEl = document.createElement('video');
    videoEl.className = 'tile-video';
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('autoplay', '');
    if (isLocal) {
      videoEl.muted = true;
      videoEl.defaultMuted = true;
      videoEl.setAttribute('muted', '');
    }

    const placeholder = document.createElement('div');
    placeholder.className = 'tile-placeholder';
    const avatarEl = document.createElement('div');
    avatarEl.className = `avatar avatar--${hashString(id) % 6}`;
    avatarEl.textContent = getInitials(name);
    const placeholderTextEl = document.createElement('p');
    placeholderTextEl.className = 'tile-placeholder-text';
    placeholder.append(avatarEl, placeholderTextEl);

    const top = document.createElement('div');
    top.className = 'tile-top';
    const screenBadge = document.createElement('span');
    screenBadge.className = 'tile-screen-badge';
    screenBadge.hidden = true;
    const screenLabel = document.createElement('span');
    screenBadge.append(createIcon('screen'), screenLabel);
    top.appendChild(screenBadge);

    const bottom = document.createElement('div');
    bottom.className = 'tile-bottom';
    const identity = document.createElement('div');
    identity.className = 'tile-identity';
    const nameEl = document.createElement('span');
    nameEl.className = 'tile-name';
    identity.appendChild(nameEl);
    const micBadge = document.createElement('span');
    micBadge.className = 'tile-mic-badge';
    micBadge.appendChild(createIcon('mic'));
    bottom.append(identity, micBadge);

    const connEl = document.createElement('div');
    connEl.className = 'tile-conn';
    connEl.hidden = true;
    const connPill = document.createElement('span');
    connPill.className = 'tile-conn-pill';
    const connSpinner = document.createElement('span');
    connSpinner.className = 'spinner';
    connSpinner.setAttribute('aria-hidden', 'true');
    const connText = document.createElement('span');
    connPill.append(connSpinner, connText);
    connEl.appendChild(connPill);

    el.append(videoEl, placeholder, top, bottom, connEl);

    let unmuteBtn = null;
    if (!isLocal) {
      unmuteBtn = document.createElement('button');
      unmuteBtn.type = 'button';
      unmuteBtn.className = 'tile-unmute';
      unmuteBtn.hidden = true;
      const unmuteLabel = document.createElement('span');
      unmuteLabel.textContent = 'Activer le son';
      unmuteBtn.append(createIcon('volume'), unmuteLabel);
      el.appendChild(unmuteBtn);
    }

    return {
      el,
      videoEl,
      avatarEl,
      placeholderTextEl,
      nameEl,
      micBadge,
      screenBadge,
      screenLabel,
      connEl,
      connSpinner,
      connText,
      unmuteBtn,
    };
  }

  function applyTileState(tile, { isLocal, name, media, connectionState, cameraAvailable }) {
    const screenOn = !!media.screen;
    const camOn = !!media.video;
    const micOn = !!media.audio;

    tile.avatarEl.textContent = getInitials(name);
    tile.nameEl.textContent = isLocal ? `${name} (vous)` : name;
    tile.nameEl.title = name;

    tile.screenBadge.hidden = !screenOn;
    tile.screenLabel.textContent = isLocal ? 'Vous partagez votre écran' : 'Partage d’écran';

    tile.el.classList.toggle('is-screen', screenOn);
    tile.el.classList.toggle('is-placeholder', !screenOn && !camOn);
    tile.el.classList.toggle('is-mirrored', isLocal && !screenOn && camOn);

    if (!screenOn && !camOn) {
      tile.placeholderTextEl.textContent = isLocal
        ? cameraAvailable
          ? 'Caméra coupée'
          : 'Caméra indisponible'
        : 'Caméra désactivée';
    }

    tile.micBadge.classList.toggle('is-muted', !micOn);
    setIcon(tile.micBadge, micOn ? 'mic' : 'mic-off');
    tile.micBadge.title = micOn ? 'Micro actif' : 'Micro coupé';
    tile.micBadge.setAttribute('aria-label', micOn ? 'Micro actif' : 'Micro coupé');

    if (!isLocal) {
      const failed = connectionState === 'failed';
      const connecting = connectionState === 'new' || connectionState === 'connecting';
      const reconnecting = connectionState === 'disconnected';
      const show = failed || connecting || reconnecting;
      tile.connEl.hidden = !show;
      tile.connSpinner.hidden = failed;
      tile.connText.textContent = failed ? 'Connexion échouée' : reconnecting ? 'Reconnexion…' : 'Connexion…';
      tile.el.classList.toggle('is-failed', failed);
    }
  }

  function updateLocalTile() {
    const tile = state.localTile;
    if (!tile) return;
    const src = state.screenStream || state.localStream || null;
    if (tile.videoEl.srcObject !== src) tile.videoEl.srcObject = src;
    tile.videoEl.muted = true;
    applyTileState(tile, {
      isLocal: true,
      name: state.name || 'Vous',
      media: getMediaState(),
      connectionState: 'connected',
      cameraAvailable: !!getLocalTrack('video'),
    });
    if (src) {
      const playPromise = tile.videoEl.play();
      if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
    }
  }

  function updateRemoteTile(peer) {
    if (!peer || peer.closed) return;
    applyTileState(peer.tile, {
      isLocal: false,
      name: peer.name,
      media: peer.media,
      connectionState: peer.connectionState,
      cameraAvailable: false,
    });
  }

  function tryPlayRemote(peer) {
    if (!peer || peer.closed) return;
    const videoEl = peer.tile.videoEl;
    if (!videoEl.srcObject) return;
    const playPromise = videoEl.play();
    if (!playPromise || typeof playPromise.then !== 'function') return;
    playPromise
      .then(() => {
        if (!peer.closed && peer.tile.unmuteBtn) peer.tile.unmuteBtn.hidden = true;
      })
      .catch(() => {
        // Politique d'autoplay : proposer un bouton explicite pour activer le son.
        if (!peer.closed && peer.tile.unmuteBtn) peer.tile.unmuteBtn.hidden = false;
      });
  }

  function mountLocalTile() {
    els.videoGrid.replaceChildren();
    state.localTile = buildTile(state.selfId || 'local', state.name || 'Vous', true);
    els.videoGrid.appendChild(state.localTile.el);
    updateLocalTile();
    updateGrid();
  }

  function updateGrid() {
    const count = 1 + state.peers.size;
    els.videoGrid.dataset.count = String(Math.max(1, Math.min(count, 12)));
    els.participantCount.textContent = `${count} / ${state.config.maxParticipants || 8}`;
    els.invitePanel.hidden = !(state.peers.size === 0 && !state.roomLost);
  }

  function outgoingTrackFor(kind) {
    if (kind === 'audio') {
      const track = getLocalTrack('audio');
      return track && track.enabled ? track : null;
    }
    if (state.screenStream) {
      const screenTrack = state.screenStream.getVideoTracks().find((track) => track.readyState === 'live');
      if (screenTrack) return screenTrack;
    }
    const track = getLocalTrack('video');
    return track && track.enabled ? track : null;
  }

  /**
   * Côté répondeur : après setRemoteDescription(offre), active l'envoi sur les
   * transceivers créés par l'offre (recvonly → sendrecv) pour pouvoir y brancher
   * le micro et la caméra locaux avant de générer la réponse.
   */
  function prepareResponderTransceivers(peer) {
    if (!peer || peer.closed) return;
    for (const transceiver of peer.pc.getTransceivers()) {
      if (transceiver.stopped) continue;
      const receiverKind = transceiver.receiver && transceiver.receiver.track && transceiver.receiver.track.kind;
      if (receiverKind !== 'audio' && receiverKind !== 'video') continue;
      if (transceiver.direction === 'recvonly' || transceiver.direction === 'inactive') {
        try {
          transceiver.direction = 'sendrecv';
        } catch (error) {
          console.warn('[rtc] direction du transceiver non modifiée :', error);
        }
      }
    }
  }

  function senderForKind(pc, kind) {
    const transceiver = pc.getTransceivers().find((candidate) => {
      const senderKind = candidate.sender && candidate.sender.track && candidate.sender.track.kind;
      const receiverKind = candidate.receiver && candidate.receiver.track && candidate.receiver.track.kind;
      return senderKind === kind || (!senderKind && receiverKind === kind);
    });
    return transceiver ? transceiver.sender : null;
  }

  /**
   * Met à jour les pistes sortantes via RTCRtpSender.replaceTrack() :
   * pas de renégociation à chaque bascule micro / caméra / partage d'écran.
   */
  function syncPeerSenders(peer) {
    if (!peer || peer.closed) return Promise.resolve();
    peer.syncChain = peer.syncChain
      .then(async () => {
        if (peer.closed) return;
        for (const kind of ['audio', 'video']) {
          const sender = senderForKind(peer.pc, kind);
          if (!sender) continue;
          const desired = outgoingTrackFor(kind);
          if (sender.track === desired) continue;
          try {
            await sender.replaceTrack(desired);
          } catch (error) {
            if (!peer.closed) console.warn('[rtc] replaceTrack impossible :', error);
          }
        }
      })
      .catch((error) => console.warn('[rtc] synchronisation des pistes :', error));
    return peer.syncChain;
  }

  function sendSignal(to, data) {
    if (!state.socket || !state.socket.connected || !state.joined) return;
    state.socket.emit('signal:send', { to, data });
  }

  function emitMediaState() {
    if (!state.socket || !state.socket.connected || !state.joined) return;
    state.socket.emit('media:state', getMediaState());
  }

  function describeMedia(description) {
    return { type: description.type, sdp: description.sdp };
  }

  async function handleSignal(peer, data) {
    if (!peer || peer.closed || !data) return;
    const pc = peer.pc;

    if (data.description) {
      const description = data.description;
      // Perfect negotiation (MDN) : recevoir une offre pendant que l'on négocie soi-même
      // est une collision (« glare »). Le pair impoli ignore l'offre ; le pair poli
      // l'accepte, setRemoteDescription annulant implicitement sa propre offre locale.
      const readyForOffer = !peer.makingOffer && (pc.signalingState === 'stable' || peer.isSettingRemoteAnswerPending);
      const offerCollision = description.type === 'offer' && !readyForOffer;
      peer.ignoreOffer = !peer.polite && offerCollision;
      if (peer.ignoreOffer) return;

      peer.isSettingRemoteAnswerPending = description.type === 'answer';
      try {
        // Rollback implicite atomique côté pair poli : aucune tâche (negotiationneeded,
        // candidats ICE) ne peut s'intercaler entre l'annulation et l'application de l'offre.
        await pc.setRemoteDescription(description);
      } finally {
        peer.isSettingRemoteAnswerPending = false;
      }
      if (peer.closed) return;
      if (description.type === 'offer') {
        // Le répondeur n'a pas créé de transceivers : l'offre distante vient de les créer.
        // On les passe en sendrecv et on y branche nos pistes avant de générer la réponse.
        prepareResponderTransceivers(peer);
        await syncPeerSenders(peer);
        if (peer.closed) return;
        await pc.setLocalDescription();
        if (peer.closed || !pc.localDescription) return;
        sendSignal(peer.id, { description: describeMedia(pc.localDescription) });
      }
      return;
    }

    if (data.candidate) {
      try {
        await pc.addIceCandidate(data.candidate);
      } catch (error) {
        if (!peer.ignoreOffer && !peer.closed) console.warn('[rtc] addIceCandidate ignoré :', error);
      }
    }
  }

  function handleIncomingSignal(from, data) {
    if (!state.joined || typeof from !== 'string' || from === state.selfId) return;
    let peer = state.peers.get(from);
    if (!peer) peer = createPeer(from, null);
    if (!peer) return;
    peer.signalQueue = peer.signalQueue
      .then(() => handleSignal(peer, data))
      .catch((error) => console.warn('[rtc] traitement du signal :', error));
  }

  function updatePeerInfo(peer, info) {
    if (!peer || peer.closed || !info) return;
    if (info.name) peer.name = cleanName(info.name) || peer.name;
    if (info.media) peer.media = normalizeMediaClient(info.media);
    updateRemoteTile(peer);
  }

  function createPeer(peerId, info) {
    if (typeof peerId !== 'string' || !peerId || peerId === state.selfId) return null;
    const existing = state.peers.get(peerId);
    if (existing) {
      updatePeerInfo(existing, info);
      return existing;
    }

    let pc;
    try {
      pc = new RTCPeerConnection(RTC_CONFIG);
    } catch (error) {
      console.error('[rtc] RTCPeerConnection indisponible :', error);
      showToast('WebRTC n’est pas disponible dans ce navigateur.', 'error');
      return null;
    }

    const initialName = cleanName(info && info.name) || 'Participant';
    const tile = buildTile(peerId, initialName, false);
    els.videoGrid.appendChild(tile.el);

    // Rôle déterministe pour chaque paire : le plus petit identifiant Socket.io initie
    // l'offre et crée les transceivers ; l'autre pair répond. Aucune collision d'offres
    // (« glare ») n'est possible au premier établissement, ce qui évite les rollbacks
    // superflus. En cas de renégociation simultanée ultérieure, le répondeur est poli.
    const isInitiator = typeof state.selfId === 'string' && state.selfId < peerId;

    const peer = {
      id: peerId,
      name: initialName,
      media: normalizeMediaClient(info && info.media),
      pc,
      tile,
      remoteStream: new MediaStream(),
      isInitiator,
      polite: !isInitiator,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      signalQueue: Promise.resolve(),
      syncChain: Promise.resolve(),
      connectionState: pc.connectionState || 'new',
      iceRestarted: false,
      closed: false,
    };
    state.peers.set(peerId, peer);

    tile.unmuteBtn.addEventListener('click', () => {
      if (peer.closed) return;
      const playPromise = tile.videoEl.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            tile.unmuteBtn.hidden = true;
          })
          .catch(() => showToast('Lecture audio impossible. Touchez à nouveau l’écran.', 'error'));
      }
    });

    pc.ontrack = (event) => {
      if (peer.closed) return;
      const track = event.track;
      if (!peer.remoteStream.getTracks().includes(track)) peer.remoteStream.addTrack(track);
      if (tile.videoEl.srcObject !== peer.remoteStream) tile.videoEl.srcObject = peer.remoteStream;
      track.addEventListener('unmute', () => tryPlayRemote(peer));
      track.addEventListener('ended', () => {
        if (peer.closed) return;
        try {
          peer.remoteStream.removeTrack(track);
        } catch {
          /* déjà retirée */
        }
      });
      tryPlayRemote(peer);
      updateRemoteTile(peer);
    };

    pc.onicecandidate = (event) => {
      if (peer.closed || !event.candidate) return;
      const candidate = typeof event.candidate.toJSON === 'function' ? event.candidate.toJSON() : event.candidate;
      sendSignal(peer.id, { candidate });
    };

    pc.onnegotiationneeded = async () => {
      if (peer.closed || peer.makingOffer) return;
      try {
        peer.makingOffer = true;
        // Les pistes locales sont branchées avant l'offre pour que la SDP contienne
        // leurs identifiants de flux (msid) dès la première négociation.
        await syncPeerSenders(peer);
        if (peer.closed || pc.signalingState !== 'stable') return;
        await pc.setLocalDescription();
        if (peer.closed || !pc.localDescription) return;
        if (pc.localDescription.type !== 'offer') return;
        sendSignal(peer.id, { description: describeMedia(pc.localDescription) });
      } catch (error) {
        if (!peer.closed) console.warn('[rtc] création de l’offre :', error);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.onconnectionstatechange = () => {
      if (peer.closed) return;
      peer.connectionState = pc.connectionState;
      updateRemoteTile(peer);
      if (peer.connectionState === 'connected') {
        peer.iceRestarted = false;
        tryPlayRemote(peer);
      } else if (peer.connectionState === 'failed') {
        if (!peer.iceRestarted) {
          peer.iceRestarted = true;
          setTimeout(() => {
            if (!peer.closed && pc.connectionState === 'failed') {
              try {
                pc.restartIce();
              } catch {
                /* navigateur sans restartIce */
              }
            }
          }, 1000);
        }
      }
    };

    // Seul l'initiateur ajoute les transceivers (audio + vidéo, sendrecv) ; les pistes
    // locales y sont branchées par replaceTrack(). Le répondeur réutilise ceux de l'offre.
    if (peer.isInitiator) {
      try {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
        pc.addTransceiver('video', { direction: 'sendrecv' });
      } catch (error) {
        console.error('[rtc] ajout des transceivers :', error);
      }
      syncPeerSenders(peer);
    }

    updateRemoteTile(peer);
    updateGrid();
    return peer;
  }

  function closePeer(peerId) {
    const peer = state.peers.get(peerId);
    if (!peer) return;
    peer.closed = true;
    state.peers.delete(peerId);
    peer.pc.onnegotiationneeded = null;
    peer.pc.onicecandidate = null;
    peer.pc.ontrack = null;
    peer.pc.onconnectionstatechange = null;
    try {
      peer.pc.close();
    } catch {
      /* déjà fermée */
    }
    if (peer.tile.videoEl) peer.tile.videoEl.srcObject = null;
    peer.tile.el.remove();
    updateGrid();
  }

  function closeAllPeers() {
    for (const id of Array.from(state.peers.keys())) closePeer(id);
    state.peers.clear();
  }

  function afterLocalMediaChanged() {
    if (state.screen === 'prejoin') {
      updatePreviewUI();
      return;
    }
    if (state.screen !== 'room') return;
    updateLocalTile();
    updateControls();
    for (const peer of state.peers.values()) syncPeerSenders(peer);
    emitMediaState();
  }

  /* ======================================================================== */
  /* Contrôles de la salle                                                    */
  /* ======================================================================== */

  function screenShareSupported() {
    return !!(window.isSecureContext && navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');
  }

  function updateDockButton(button, on, iconOn, iconOff, labelOn, labelOff) {
    button.classList.toggle('is-off', !on);
    button.setAttribute('aria-pressed', String(on));
    setIcon(button, on ? iconOn : iconOff);
    button.title = on ? labelOn : labelOff;
    button.setAttribute('aria-label', on ? labelOn : labelOff);
  }

  function updateControls() {
    const micOn = isLocalMediaOn('audio');
    const camOn = isLocalMediaOn('video');
    const sharing = !!state.screenStream;
    const unavailable = !state.joined || state.roomLost;

    updateDockButton(els.btnMic, micOn, 'mic', 'mic-off', 'Couper le micro', 'Activer le micro');
    updateDockButton(els.btnCam, camOn, 'video', 'video-off', 'Couper la caméra', 'Activer la caméra');
    els.btnMic.disabled = unavailable || state.mediaBusy;
    els.btnCam.disabled = unavailable || state.mediaBusy;
    els.btnMic.classList.toggle('is-busy', state.mediaBusy && !getLocalTrack('audio'));
    els.btnCam.classList.toggle('is-busy', state.mediaBusy && !getLocalTrack('video'));

    if (!screenShareSupported()) {
      els.btnScreen.hidden = true;
      return;
    }
    els.btnScreen.hidden = false;
    els.btnScreen.classList.toggle('is-off', false);
    els.btnScreen.classList.toggle('is-active', sharing);
    els.btnScreen.classList.toggle('is-busy', state.shareBusy);
    els.btnScreen.setAttribute('aria-pressed', String(sharing));
    setIcon(els.btnScreen, 'screen');
    const screenTitle = sharing ? 'Arrêter le partage d’écran' : 'Partager mon écran';
    els.btnScreen.title = screenTitle;
    els.btnScreen.setAttribute('aria-label', screenTitle);
    els.btnScreen.disabled = unavailable || state.shareBusy;
  }

  async function toggleMedia(kind) {
    if (!state.joined || state.roomLost || state.mediaBusy) return;
    const track = getLocalTrack(kind);
    if (track) {
      track.enabled = !track.enabled;
      afterLocalMediaChanged();
      return;
    }

    state.mediaBusy = true;
    updateControls();
    const acquired = await ensureLocalTrack(kind);
    state.mediaBusy = false;
    if (!acquired) {
      const label = kind === 'audio' ? 'micro' : 'caméra';
      if (state.lastAcquireError === 'NotAllowedError' || state.lastAcquireError === 'SecurityError') {
        showToast(`Accès au ${label} refusé. Autorisez-le dans les réglages du navigateur.`, 'error');
      } else if (state.lastAcquireError === 'NotFoundError' || state.lastAcquireError === 'DevicesNotFoundError') {
        showToast(`Aucun ${label} détecté sur cet appareil.`, 'error');
      } else if (state.lastAcquireError === 'INSECURE_CONTEXT') {
        showToast('Caméra et micro nécessitent une page HTTPS.', 'error');
      } else {
        showToast(`Impossible d’activer le ${label}.`, 'error');
      }
    }
    afterLocalMediaChanged();
  }

  async function startScreenShare() {
    if (state.shareBusy || state.screenStream) return;
    if (!screenShareSupported()) {
      showToast('Le partage d’écran n’est pas disponible sur cet appareil.', 'error');
      return;
    }
    state.shareBusy = true;
    updateControls();
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
      } catch (error) {
        if (error && (error.name === 'NotAllowedError' || error.name === 'AbortError')) return;
        throw error;
      }
      const screenTrack = stream.getVideoTracks()[0];
      if (!screenTrack) {
        stopStream(stream);
        throw new Error('Aucune piste vidéo partagée.');
      }
      if (state.screen !== 'room' || state.leaving) {
        stopStream(stream);
        return;
      }
      state.screenStream = stream;
      screenTrack.addEventListener('ended', () => {
        if (state.screenStream === stream) stopScreenShare();
      });
      afterLocalMediaChanged();
    } catch (error) {
      console.warn('[média] partage d’écran :', error);
      showToast('Impossible de partager l’écran sur cet appareil.', 'error');
    } finally {
      state.shareBusy = false;
      if (state.screen === 'room') updateControls();
    }
  }

  function stopScreenShare() {
    if (!state.screenStream) return;
    stopScreenTracks();
    afterLocalMediaChanged();
  }

  function toggleScreenShare() {
    if (state.screenStream) stopScreenShare();
    else startScreenShare();
  }

  /* ======================================================================== */
  /* Modale d'invitation                                                      */
  /* ======================================================================== */

  let modalPreviouslyFocused = null;

  function openInviteModal() {
    if (state.screen !== 'room') return;
    setupRoomChrome();
    modalPreviouslyFocused = document.activeElement;
    els.inviteModal.hidden = false;
    try {
      els.inviteModalClose.focus({ preventScroll: true });
    } catch {
      els.inviteModalClose.focus();
    }
  }

  function closeInviteModal() {
    if (!els.inviteModal || els.inviteModal.hidden) return;
    els.inviteModal.hidden = true;
    if (modalPreviouslyFocused && typeof modalPreviouslyFocused.focus === 'function' && document.body.contains(modalPreviouslyFocused)) {
      try {
        modalPreviouslyFocused.focus({ preventScroll: true });
      } catch {
        /* élément d'origine disparu */
      }
    }
    modalPreviouslyFocused = null;
  }

  function trapModalFocus(event) {
    if (event.key !== 'Tab' || els.inviteModal.hidden) return;
    const focusables = Array.from(
      els.inviteModal.querySelectorAll('button, input, a[href], [tabindex]:not([tabindex="-1"])')
    ).filter((element) => !element.disabled && element.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ======================================================================== */
  /* Routage & initialisation                                                 */
  /* ======================================================================== */

  function formatJoinCodeInput() {
    const compact = els.joinCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    els.joinCode.value = compact.length > 4 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact;
  }

  async function loadConfig() {
    try {
      const config = await api('/api/config');
      if (config && typeof config === 'object') {
        state.config = { ...state.config, ...config };
        if (typeof state.config.roomBaseUrl === 'string' && !state.config.roomBaseUrl.endsWith('/')) {
          state.config.roomBaseUrl += '/';
        }
      }
    } catch (error) {
      console.warn('[config] valeurs par défaut utilisées :', error && error.message);
    }
  }

  function routeFromLocation() {
    const match = window.location.pathname.match(/^\/r\/([^/]+)\/?$/);
    if (match) {
      let raw = match[1];
      try {
        raw = decodeURIComponent(raw);
      } catch {
        /* segment déjà brut */
      }
      const roomId = normalizeRoomId(raw);
      const isNewRoom = new URLSearchParams(window.location.search).get('new') === '1';
      if (!roomId) {
        try {
          history.replaceState(null, '', '/');
        } catch {
          /* ignore */
        }
        showScreen('home');
        showHomeError('Le lien de salle est invalide. Scannez à nouveau le QR code ou demandez un nouveau lien.');
        return;
      }
      enterPrejoin(roomId, isNewRoom);
      return;
    }

    showScreen('home');
    document.title = 'LocalMeet — Visioconférence locale hors ligne';
    const roomParam = new URLSearchParams(window.location.search).get('room');
    if (roomParam) {
      const roomId = normalizeRoomId(roomParam);
      if (roomId) els.joinCode.value = roomId;
    }
  }

  function bindEvents() {
    // Accueil
    els.createForm.addEventListener('submit', handleCreateRoom);
    els.joinForm.addEventListener('submit', handleJoinRoom);
    els.joinCode.addEventListener('input', formatJoinCodeInput);
    els.joinCode.addEventListener('paste', (event) => {
      const clipboard = event.clipboardData || window.clipboardData;
      const text = clipboard ? clipboard.getData('text') : '';
      const roomId = normalizeRoomId(text);
      if (roomId) {
        event.preventDefault();
        els.joinCode.value = roomId;
      }
    });
    for (const input of [els.homeName, els.joinCode]) {
      input.addEventListener('input', () => {
        if (!els.homeError.hidden) hideHomeError();
      });
    }

    // Pré-join
    els.prejoinBackBtn.addEventListener('click', leavePrejoin);
    els.prejoinForm.addEventListener('submit', handlePrejoinSubmit);
    els.prejoinMicBtn.addEventListener('click', () => handlePrejoinToggle('audio'));
    els.prejoinCamBtn.addEventListener('click', () => handlePrejoinToggle('video'));
    els.prejoinName.addEventListener('input', () => {
      if (!els.prejoinError.hidden) hidePrejoinError();
    });

    // Salle
    els.btnMic.addEventListener('click', () => toggleMedia('audio'));
    els.btnCam.addEventListener('click', () => toggleMedia('video'));
    els.btnScreen.addEventListener('click', toggleScreenShare);
    els.btnLeave.addEventListener('click', leaveRoom);
    els.btnInviteTop.addEventListener('click', openInviteModal);
    els.roomCodeChip.addEventListener('click', () => copyText(state.roomId, 'Code de la salle copié.'));
    els.btnCopyLinkInline.addEventListener('click', () => copyText(getJoinUrl(), 'Lien de la salle copié.'));
    els.inviteLinkInput.addEventListener('focus', () => els.inviteLinkInput.select());

    // Modale
    els.inviteModalClose.addEventListener('click', closeInviteModal);
    els.inviteModal.addEventListener('click', (event) => {
      if (event.target && event.target.hasAttribute && event.target.hasAttribute('data-close-modal')) closeInviteModal();
    });
    els.btnCopyLinkModal.addEventListener('click', () => copyText(getJoinUrl(), 'Lien de la salle copié.'));
    els.btnCopyCodeModal.addEventListener('click', () => copyText(state.roomId, 'Code de la salle copié.'));
    els.modalLinkInput.addEventListener('focus', () => els.modalLinkInput.select());
    document.addEventListener('keydown', (event) => {
      if (els.inviteModal.hidden) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeInviteModal();
      } else {
        trapModalFocus(event);
      }
    });

    // Salle perdue
    els.fatalHomeBtn.addEventListener('click', leaveRoom);

    if (!screenShareSupported()) els.btnScreen.hidden = true;
  }

  async function init() {
    bindEvents();
    initSocket();
    await loadConfig();
    const savedName = getSavedName();
    if (savedName) {
      els.homeName.value = savedName;
      els.prejoinName.value = savedName;
    }
    routeFromLocation();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
