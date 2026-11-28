/* MotoDash web: all ride data stays in this browser. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const DB_NAME = 'motodash-ios';
  const STORE_NAME = 'sessions';
  const appState = {
    db: null,
    sessions: [],
    filter: 'all',
    screen: 'dashboard',
    detail: null,
    detailTime: null,
    selectedGpsIndex: 0,
    map: null,
    mapLayer: null,
    selectedMapMarker: null,
    gpsWatch: null,
    recordState: 'idle',
    currentSession: null,
    activeElapsed: 0,
    runningSince: 0,
    timer: null,
    player: null,
    liveLean: 0,
    rawLean: 0,
    leanOffset: 0,
    accel: { x: 0, y: 0, z: 0 },
    maxLeft: 0,
    maxRight: 0,
    lastOrientationSample: 0,
    lastMotionSample: 0,
    liveLeanSeries: [],
    liveAccelSeries: [],
    sensorPermission: false,
    pausedInBackground: false,
    toastTimer: null
  };

  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const numberFrom = (value) => (value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null);
  const makeId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const elapsed = () => appState.activeElapsed + (appState.recordState === 'running' ? performance.now() - appState.runningSince : 0);
  const cleanSession = (session) => {
    const { _webId, ...data } = session;
    const cleanPoints = (items) => (items || []).map((item) => Object.fromEntries(
      Object.entries(item).filter(([, value]) => value !== null && value !== undefined)
    ));
    return { ...data, route: cleanPoints(data.route), telemetry: cleanPoints(data.telemetry) };
  };

  function showToast(message, duration = 2600) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(appState.toastTimer);
    appState.toastTimer = setTimeout(() => toast.classList.remove('visible'), duration);
  }

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('IndexedDB indisponible'));
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: '_webId' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Ouverture du stockage impossible'));
    });
  }

  function readStoredSessions() {
    return new Promise((resolve, reject) => {
      const tx = appState.db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error('Lecture du stockage impossible'));
    });
  }

  function persistSessions() {
    return new Promise((resolve, reject) => {
      if (!appState.db) return reject(new Error('Stockage local indisponible'));
      const tx = appState.db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      appState.sessions.forEach((session) => store.put(session));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Enregistrement impossible'));
      tx.onabort = () => reject(tx.error || new Error('Enregistrement interrompu'));
    });
  }

  function formatNumber(value, digits = 1) {
    return num(value) === null ? '—' : value.toLocaleString('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function formatDuration(milliseconds) {
    if (num(milliseconds) === null) return '—';
    const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return hours > 0
      ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
      : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function formatDate(timestamp) {
    if (num(timestamp) === null) return 'Date inconnue';
    return new Date(timestamp).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function setScreen(name) {
    appState.screen = name;
    $('dashboardScreen').hidden = name !== 'dashboard';
    $('telemetryScreen').hidden = name !== 'telemetry';
    $('historyScreen').hidden = name !== 'history';
    $('detailScreen').hidden = name !== 'detail';
    document.querySelector('.bottom-nav').hidden = name === 'detail';
    document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.screen === name));
    if (name === 'history') renderHistory();
    if (name === 'telemetry') drawLiveCharts();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function normalizeSession(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const route = Array.isArray(raw.route) ? raw.route.flatMap((point) => {
      const latitude = numberFrom(point?.latitude);
      const longitude = numberFrom(point?.longitude);
      if (latitude === null || longitude === null) return [];
      return [{
        latitude,
        longitude,
        timeMillis: numberFrom(point.timeMillis),
        speedKmh: numberFrom(point.speedKmh),
        altitudeMeters: numberFrom(point.altitudeMeters),
        accuracyMeters: numberFrom(point.accuracyMeters)
      }];
    }) : [];
    const telemetry = Array.isArray(raw.telemetry) ? raw.telemetry.flatMap((sample) => {
      const timeMillis = numberFrom(sample?.timeMillis);
      const leanAngleDeg = numberFrom(sample?.leanAngleDeg);
      if (timeMillis === null || leanAngleDeg === null) return [];
      const accelerationXG = numberFrom(sample.accelerationXG);
      const accelerationYG = numberFrom(sample.accelerationYG);
      const accelerationZG = numberFrom(sample.accelerationZG);
      if (accelerationXG === null || accelerationYG === null || accelerationZG === null) return [];
      return [{
        timeMillis,
        leanAngleDeg,
        accelerationXG,
        accelerationYG,
        accelerationZG
      }];
    }) : [];
    return {
      _webId: makeId(),
      startTimestamp: numberFrom(raw.startTimestamp),
      durationMillis: numberFrom(raw.durationMillis),
      distanceKm: numberFrom(raw.distanceKm),
      maxSpeedKmh: numberFrom(raw.maxSpeedKmh),
      maxLeanLeft: numberFrom(raw.maxLeanLeft),
      maxLeanRight: numberFrom(raw.maxLeanRight),
      maxAccelerationG: numberFrom(raw.maxAccelerationG),
      maxBrakingG: numberFrom(raw.maxBrakingG),
      maxLateralG: numberFrom(raw.maxLateralG),
      route,
      telemetry
    };
  }

  function sortedSessions() {
    return [...appState.sessions].sort((a, b) => (b.startTimestamp || 0) - (a.startTimestamp || 0));
  }

  function filteredSessions() {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekStart = today - ((new Date(today).getDay() + 6) % 7) * 86400000;
    return sortedSessions().filter((session) => {
      if (appState.filter === 'all') return true;
      if (session.startTimestamp === null) return false;
      const date = new Date(session.startTimestamp);
      if (appState.filter === 'today') return session.startTimestamp >= today;
      if (appState.filter === 'week') return session.startTimestamp >= weekStart;
      if (appState.filter === 'month') return date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
      return true;
    });
  }

  function routeGlyph() {
    return '<svg class="route-glyph" viewBox="0 0 48 40" fill="none" aria-hidden="true"><path d="M7 24c3-7 9-6 12-11 3-4 10-5 12-1 2 4 11 2 12 7 1 4-6 6-10 7-5 1-7 8-14 8-5 0-14-3-12-10Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function renderHistory() {
    const list = $('sessionList');
    const sessions = filteredSessions();
    if (!sessions.length) {
      list.innerHTML = `<div class="empty-state">${appState.sessions.length ? 'Aucune session dans cette période.' : 'Aucune session enregistrée.<br>Commence une sortie ou importe un fichier JSON MotoDash.'}</div>`;
      return;
    }
    list.innerHTML = sessions.map((session, index) => `
      <button class="session-row" type="button" data-session-id="${session._webId}">
        ${routeGlyph()}
        <span class="session-main"><strong>Session #${sortedSessions().indexOf(session) + 1}</strong><small>${formatDate(session.startTimestamp)}</small></span>
        <span class="session-stats"><span>◷ ${formatDuration(session.durationMillis)}</span><span>↗ ${formatNumber(session.distanceKm)} km</span><span>⌁ ${num(session.maxSpeedKmh) === null ? '—' : `${Math.round(session.maxSpeedKmh)} km/h`}</span></span>
        <span class="session-arrow" aria-hidden="true">›</span>
      </button>`).join('');
    list.querySelectorAll('[data-session-id]').forEach((button) => {
      button.addEventListener('click', () => openDetail(appState.sessions.find((session) => session._webId === button.dataset.sessionId)));
    });
  }

  function activeTimeline(session) {
    return [...new Set([
      ...(session.route || []).map((point) => point.timeMillis).filter((value) => num(value) !== null),
      ...(session.telemetry || []).map((sample) => sample.timeMillis).filter((value) => num(value) !== null)
    ])].sort((a, b) => a - b);
  }

  function nearestByTime(items, time) {
    if (!items?.length || time === null || time === undefined) return null;
    let nearest = null;
    let delta = Infinity;
    for (const item of items) {
      if (num(item.timeMillis) === null) continue;
      const nextDelta = Math.abs(item.timeMillis - time);
      if (nextDelta < delta) { delta = nextDelta; nearest = item; }
    }
    return nearest;
  }

  function nearestGpsIndex(time) {
    const route = appState.detail?.route || [];
    if (!route.length) return -1;
    if (time === null || time === undefined) return Math.min(appState.selectedGpsIndex, route.length - 1);
    let index = 0;
    let delta = Infinity;
    route.forEach((point, i) => {
      if (num(point.timeMillis) === null) return;
      const nextDelta = Math.abs(point.timeMillis - time);
      if (nextDelta < delta) { delta = nextDelta; index = i; }
    });
    return delta === Infinity ? Math.min(appState.selectedGpsIndex, route.length - 1) : index;
  }

  function openDetail(session) {
    if (!session) return;
    stopPlayer();
    appState.detail = session;
    appState.selectedGpsIndex = 0;
    const timeline = activeTimeline(session);
    appState.detailTime = timeline.length ? timeline[0] : null;
    const ordered = sortedSessions();
    const number = ordered.indexOf(session) + 1;
    $('detailTitle').textContent = `Session #${number}`;
    $('detailDate').textContent = formatDate(session.startTimestamp);
    $('detailMaxLeft').textContent = num(session.maxLeanLeft) === null ? '—' : `${formatNumber(session.maxLeanLeft)}°`;
    $('detailMaxRight').textContent = num(session.maxLeanRight) === null ? '—' : `${formatNumber(session.maxLeanRight)}°`;
    $('detailMaxSpeed').textContent = num(session.maxSpeedKmh) === null ? '—' : String(Math.round(session.maxSpeedKmh));
    $('detailMaxAccel').textContent = formatNumber(session.maxAccelerationG, 2);
    $('detailDistance').textContent = formatNumber(session.distanceKm);
    $('detailDuration').textContent = formatDuration(session.durationMillis);
    $('legacyNotice').hidden = session.telemetry?.length > 0;
    $('detailLeanUnavailable').hidden = session.telemetry?.length > 0;
    const scrubber = $('sessionScrubber');
    scrubber.disabled = timeline.length === 0;
    scrubber.min = timeline[0] || 0;
    scrubber.max = timeline[timeline.length - 1] || 0;
    scrubber.value = timeline[0] || 0;
    $('playSession').disabled = timeline.length < 2;
    $('stepBack').disabled = timeline.length < 2;
    $('stepForward').disabled = timeline.length < 2;
    setScreen('detail');
    setupMap();
    drawMapRoute();
    updateDetail();
    requestAnimationFrame(() => { if (appState.map) appState.map.invalidateSize(); drawDetailCharts(); });
  }

  function setupMap() {
    if (!window.L || appState.map) return;
    const element = $('historyMap');
    appState.map = L.map(element, { zoomControl: true, attributionControl: true, preferCanvas: true }).setView([46.6, 2.4], 5);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      maxZoom: 19,
      subdomains: 'abcd',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
    }).addTo(appState.map);
    appState.mapLayer = L.layerGroup().addTo(appState.map);
    appState.map.on('click', (event) => {
      const route = appState.detail?.route || [];
      let bestIndex = -1;
      let bestDistance = Infinity;
      route.forEach((point, index) => {
        const dx = (point.longitude - event.latlng.lng) * Math.cos(event.latlng.lat * Math.PI / 180);
        const dy = point.latitude - event.latlng.lat;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) { bestDistance = distance; bestIndex = index; }
      });
      if (bestIndex < 0) return;
      appState.selectedGpsIndex = bestIndex;
      const pointTime = route[bestIndex].timeMillis;
      if (num(pointTime) !== null) {
        const sample = nearestByTime(appState.detail.telemetry, pointTime);
        appState.detailTime = sample ? sample.timeMillis : pointTime;
      }
      updateDetail();
    });
  }

  function drawMapRoute() {
    const route = appState.detail?.route || [];
    const mapElement = $('historyMap');
    const empty = $('mapEmpty');
    empty.hidden = route.length > 0;
    mapElement.hidden = false;
    $('mapPointInfo').textContent = route.length ? `${route.length} positions GPS` : '—';
    if (!appState.map || !appState.mapLayer) return;
    appState.mapLayer.clearLayers();
    appState.selectedMapMarker = null;
    if (!route.length) { appState.map.setView([46.6, 2.4], 5); return; }
    const latLngs = route.map((point) => [point.latitude, point.longitude]);
    L.polyline(latLngs, { color: '#ff3038', weight: 4, opacity: .95, lineCap: 'round', lineJoin: 'round' }).addTo(appState.mapLayer);
    L.circleMarker(latLngs[0], { radius: 6, color: '#f4f5f7', weight: 2, fillColor: '#45cb91', fillOpacity: 1 }).addTo(appState.mapLayer).bindTooltip('Départ');
    L.circleMarker(latLngs[latLngs.length - 1], { radius: 6, color: '#f4f5f7', weight: 2, fillColor: '#ff3038', fillOpacity: 1 }).addTo(appState.mapLayer).bindTooltip('Arrivée');
    appState.selectedMapMarker = L.circleMarker(latLngs[0], { radius: 8, color: '#fff', weight: 2, fillColor: '#ff3038', fillOpacity: .95 }).addTo(appState.mapLayer);
    if (latLngs.length > 1) appState.map.fitBounds(L.latLngBounds(latLngs), { padding: [20, 20], maxZoom: 16 });
    else appState.map.setView(latLngs[0], 15);
  }

  function updateAngleVisual(image, arc, angle) {
    const value = num(angle);
    if (image) image.style.transform = `translateX(-50%) rotate(${value === null ? 0 : value}deg)`;
    if (arc) {
      if (value === null || Math.abs(value) < .15) { arc.setAttribute('d', ''); return; }
      const clamped = Math.max(-60, Math.min(60, value));
      const radians = (-90 + clamped * 1.5) * Math.PI / 180;
      const endX = 150 + 115 * Math.cos(radians);
      const endY = 220 + 115 * Math.sin(radians);
      const sweep = clamped > 0 ? 1 : 0;
      arc.setAttribute('d', `M150 105 A115 115 0 0 ${sweep} ${endX.toFixed(1)} ${endY.toFixed(1)}`);
    }
  }

  function updateDetail() {
    const session = appState.detail;
    if (!session) return;
    const sample = nearestByTime(session.telemetry, appState.detailTime);
    const angle = sample?.leanAngleDeg ?? null;
    $('detailLean').textContent = angle === null ? '—' : `${formatNumber(angle)}°`;
    $('detailLeanUnavailable').hidden = session.telemetry?.length > 0;
    updateAngleVisual($('detailBike'), $('detailArc'), angle);
    const gpsIndex = nearestGpsIndex(appState.detailTime);
    if (gpsIndex >= 0) appState.selectedGpsIndex = gpsIndex;
    const gps = session.route?.[appState.selectedGpsIndex];
    $('mapPointInfo').textContent = gps
      ? `${appState.selectedGpsIndex + 1}/${session.route.length} · ${num(gps.speedKmh) === null ? '—' : `${Math.round(gps.speedKmh)} km/h`}`
      : session.route?.length ? `${session.route.length} positions GPS` : '—';
    if (gps && appState.selectedMapMarker) appState.selectedMapMarker.setLatLng([gps.latitude, gps.longitude]);
    $('playbackTime').textContent = `${formatDuration(appState.detailTime ?? 0)} / ${formatDuration(session.durationMillis)}`;
    const slider = $('sessionScrubber');
    if (appState.detailTime !== null) slider.value = appState.detailTime;
    drawDetailCharts();
  }

  function drawChart(canvas, points, field, color, selectedTime, options = {}) {
    canvas._timeAt = null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width;
    const h = rect.height;
    const pad = { left: 30, right: 9, top: 9, bottom: 19 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    ctx.clearRect(0, 0, w, h);
    ctx.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = '#89919e';
    ctx.strokeStyle = '#303640';
    ctx.lineWidth = 1;
    for (let row = 0; row <= 3; row += 1) {
      const y = pad.top + (plotH * row) / 3;
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(w - pad.right, y); ctx.stroke();
    }
    if (!points.length) {
      ctx.fillStyle = '#89919e'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('TÉLÉMÉTRIE INDISPONIBLE', w / 2, h / 2);
      return;
    }
    const ordered = points.filter((point) => num(point.timeMillis) !== null && num(point[field]) !== null).sort((a, b) => a.timeMillis - b.timeMillis);
    if (!ordered.length) {
      ctx.fillStyle = '#89919e'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('MESURES INDISPONIBLES', w / 2, h / 2);
      return;
    }
    const minTime = ordered[0].timeMillis;
    const maxTime = Math.max(minTime + 1, ordered[ordered.length - 1].timeMillis);
    let observedMin = Infinity;
    let observedMax = -Infinity;
    ordered.forEach((point) => {
      observedMin = Math.min(observedMin, point[field]);
      observedMax = Math.max(observedMax, point[field]);
    });
    let minValue = options.min ?? observedMin;
    let maxValue = options.max ?? observedMax;
    if (minValue === maxValue) { minValue -= 1; maxValue += 1; }
    const xOf = (time) => pad.left + ((time - minTime) / (maxTime - minTime)) * plotW;
    const yOf = (value) => pad.top + (1 - (value - minValue) / (maxValue - minValue)) * plotH;
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.beginPath();
    ordered.forEach((point, index) => {
      const x = xOf(point.timeMillis); const y = yOf(point[field]);
      if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.fillStyle = '#89919e'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(options.unit || '', 4, pad.top);
    if (selectedTime !== null && selectedTime !== undefined) {
      const cursorX = xOf(Math.max(minTime, Math.min(maxTime, selectedTime)));
      ctx.strokeStyle = '#f4f5f7'; ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(cursorX, pad.top); ctx.lineTo(cursorX, h - pad.bottom); ctx.stroke(); ctx.setLineDash([]);
    }
    canvas._timeAt = (clientX) => minTime + Math.max(0, Math.min(1, (clientX - rect.left - pad.left) / plotW)) * (maxTime - minTime);
  }

  function detailSeries() {
    const session = appState.detail;
    return {
      lean: session?.telemetry || [],
      accel: (session?.telemetry || []).filter((sample) => num(sample.accelerationXG) !== null),
      speed: (session?.route || []).filter((point) => num(point.timeMillis) !== null && num(point.speedKmh) !== null)
    };
  }

  function drawDetailCharts() {
    if (!appState.detail) return;
    const series = detailSeries();
    drawChart($('leanChart'), series.lean, 'leanAngleDeg', '#ff3038', appState.detailTime, { min: -60, max: 60, unit: '°' });
    drawChart($('accelChart'), series.accel, 'accelerationXG', '#45cb91', appState.detailTime, { unit: 'G' });
    drawChart($('speedChart'), series.speed, 'speedKmh', '#41b7f4', appState.detailTime, { min: 0, unit: 'km/h' });
  }

  function chooseTime(time) {
    if (!appState.detail) return;
    const timeline = activeTimeline(appState.detail);
    if (!timeline.length) return;
    appState.detailTime = Math.max(timeline[0], Math.min(timeline[timeline.length - 1], time));
    updateDetail();
  }

  function startPlayer() {
    const timeline = activeTimeline(appState.detail);
    if (timeline.length < 2) return;
    if (appState.detailTime >= timeline[timeline.length - 1]) chooseTime(timeline[0]);
    stopPlayer();
    $('playSession').textContent = 'Ⅱ　PAUSE';
    let lastFrame = performance.now();
    appState.player = setInterval(() => {
      const now = performance.now();
      const factor = Number($('playbackSpeed').value) || 1;
      const next = (appState.detailTime ?? timeline[0]) + (now - lastFrame) * factor;
      lastFrame = now;
      if (next >= timeline[timeline.length - 1]) { chooseTime(timeline[timeline.length - 1]); stopPlayer(); }
      else chooseTime(next);
    }, 50);
  }

  function stopPlayer() {
    if (appState.player) clearInterval(appState.player);
    appState.player = null;
    const button = $('playSession');
    if (button) button.textContent = '▶　LECTURE';
  }

  async function removeSelectedSession() {
    const session = appState.detail;
    if (!session || !window.confirm('Supprimer cette session de cet appareil ?')) return;
    appState.sessions = appState.sessions.filter((item) => item._webId !== session._webId);
    try { await persistSessions(); } catch { showToast('Suppression non enregistrée dans le stockage local.'); }
    if (appState.map) { appState.map.remove(); appState.map = null; appState.mapLayer = null; appState.selectedMapMarker = null; }
    appState.detail = null;
    setScreen('history');
  }

  async function importSessions(file) {
    try {
      const data = JSON.parse(await file.text());
      const records = Array.isArray(data) ? data : Array.isArray(data.sessions) ? data.sessions : Array.isArray(data.motodashSessions) ? data.motodashSessions : [data];
      const imported = records.map(normalizeSession).filter(Boolean);
      if (!imported.length) throw new Error('Aucune session reconnue dans ce fichier.');
      appState.sessions.push(...imported);
      renderHistory();
      try {
        await persistSessions();
        showToast(`${imported.length} session${imported.length > 1 ? 's' : ''} importée${imported.length > 1 ? 's' : ''}.`);
      } catch {
        showToast('Sessions importées dans cette page, mais stockage local indisponible.', 4200);
      }
    } catch (error) {
      showToast(error.message || 'Impossible de lire ce fichier JSON.', 4000);
    } finally {
      $('sessionFile').value = '';
    }
  }

  function exportSessions() {
    if (!appState.sessions.length) { showToast('Aucune session à exporter.'); return; }
    const content = JSON.stringify(appState.sessions.map(cleanSession), null, 2);
    const blob = new Blob([content], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `motodash-sessions-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1500);
  }

  function haversineKm(a, b) {
    const rad = (degrees) => degrees * Math.PI / 180;
    const dLat = rad(b.latitude - a.latitude);
    const dLon = rad(b.longitude - a.longitude);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  function sessionDuration() { return Math.max(0, elapsed()); }

  function updateLive() {
    const session = appState.currentSession;
    const lean = appState.recordState === 'idle' ? appState.liveLean : appState.liveLean;
    $('liveLean').textContent = `${formatNumber(lean)}°`;
    $('liveMaxLeft').textContent = `${formatNumber(appState.maxLeft)}°`;
    $('liveMaxRight').textContent = `${formatNumber(appState.maxRight)}°`;
    $('liveSpeed').textContent = String(Math.round(session?.currentSpeedKmh || 0));
    $('liveDistance').textContent = formatNumber(session?.distanceKm || 0);
    $('liveDuration').textContent = formatDuration(session ? sessionDuration() : 0);
    $('liveLateral').textContent = formatNumber(appState.accel.x, 2);
    $('liveAccelX').textContent = `${formatNumber(appState.accel.x, 2)} G`;
    $('liveAccelY').textContent = `${formatNumber(appState.accel.y, 2)} G`;
    $('liveAccelZ').textContent = `${formatNumber(appState.accel.z, 2)} G`;
    $('gpsStatus').textContent = session?.gpsStatus || 'GPS EN ATTENTE';
    $('telemetryState').textContent = appState.recordState === 'running' ? 'ENREGISTREMENT' : appState.sensorPermission ? 'CAPTEURS PRÊTS' : 'INACTIF';
    $('sensorStatus').classList.toggle('is-active', appState.sensorPermission);
    $('sensorStatusText').textContent = appState.sensorPermission ? 'CAPTEURS PRÊTS' : 'CAPTEURS EN ATTENTE';
    $('startSession').disabled = appState.recordState === 'running';
    $('pauseSession').disabled = appState.recordState === 'idle';
    $('pauseSession').textContent = appState.recordState === 'paused' ? 'REPRENDRE' : 'PAUSE';
    $('stopSession').disabled = appState.recordState === 'idle';
    $('sessionHint').textContent = appState.recordState === 'running' ? 'Session en cours' : appState.recordState === 'paused' ? 'Session en pause' : 'Les mesures restent sur cet appareil.';
    updateAngleVisual(document.querySelector('#dashboardScreen .bike-silhouette'), $('liveArc'), appState.liveLean);
    if (appState.recordState === 'running') $('liveDuration').textContent = formatDuration(sessionDuration());
  }

  function pushTelemetry(time, source) {
    const session = appState.currentSession;
    if (!session || appState.recordState !== 'running') return;
    const field = source === 'motion' ? 'lastMotionSample' : 'lastOrientationSample';
    if (performance.now() - appState[field] < 45) return;
    appState[field] = performance.now();
    const sample = {
      timeMillis: Math.round(time),
      leanAngleDeg: appState.liveLean,
      accelerationXG: appState.accel.x,
      accelerationYG: appState.accel.y,
      accelerationZG: appState.accel.z
    };
    session.telemetry.push(sample);
    appState.liveLeanSeries.push({ timeMillis: sample.timeMillis, leanAngleDeg: sample.leanAngleDeg });
    appState.liveAccelSeries.push({ timeMillis: sample.timeMillis, accelerationXG: sample.accelerationXG });
    if (appState.liveLeanSeries.length > 600) appState.liveLeanSeries.shift();
    if (appState.liveAccelSeries.length > 600) appState.liveAccelSeries.shift();
  }

  function onOrientation(event) {
    const orientation = Number(screen.orientation?.angle ?? window.orientation ?? 0);
    const landscape = Math.abs(orientation) % 180 === 90;
    const raw = landscape ? numberFrom(event.beta) : numberFrom(event.gamma);
    if (raw === null) return;
    appState.rawLean = orientation === 270 ? -raw : raw;
    appState.liveLean = Math.max(-70, Math.min(70, appState.rawLean - appState.leanOffset));
    if (appState.recordState === 'running' && appState.currentSession) {
      if (appState.liveLean < 0) appState.maxLeft = Math.max(appState.maxLeft, -appState.liveLean);
      if (appState.liveLean > 0) appState.maxRight = Math.max(appState.maxRight, appState.liveLean);
      appState.currentSession.maxLeanLeft = appState.maxLeft;
      appState.currentSession.maxLeanRight = appState.maxRight;
    }
    pushTelemetry(sessionDuration(), 'orientation');
    updateLive();
  }

  function onMotion(event) {
    const acceleration = event.acceleration || event.accelerationIncludingGravity;
    if (!acceleration) return;
    appState.accel = {
      x: numberFrom(acceleration.x) === null ? 0 : acceleration.x / 9.81,
      y: numberFrom(acceleration.y) === null ? 0 : acceleration.y / 9.81,
      z: numberFrom(acceleration.z) === null ? 0 : acceleration.z / 9.81
    };
    if (appState.recordState === 'running' && appState.currentSession) {
      if (Math.abs(appState.accel.x) > appState.currentSession.maxLateralG) appState.currentSession.maxLateralG = Math.abs(appState.accel.x);
      if (appState.accel.y > appState.currentSession.maxAccelerationG) appState.currentSession.maxAccelerationG = appState.accel.y;
      if (-appState.accel.y > appState.currentSession.maxBrakingG) appState.currentSession.maxBrakingG = -appState.accel.y;
    }
    pushTelemetry(sessionDuration(), 'motion');
    updateLive();
    if (appState.screen === 'telemetry') drawLiveCharts();
  }

  async function enableMotionSensors() {
    let orientationResult = 'granted';
    let motionResult = 'granted';
    try {
      const orientationRequest = typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function'
        ? DeviceOrientationEvent.requestPermission() : Promise.resolve('granted');
      const motionRequest = typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function'
        ? DeviceMotionEvent.requestPermission() : Promise.resolve('granted');
      [orientationResult, motionResult] = await Promise.all([orientationRequest, motionRequest]);
    } catch {
      orientationResult = 'denied';
      motionResult = 'denied';
    }
    appState.sensorPermission = orientationResult === 'granted' || motionResult === 'granted';
    if (orientationResult === 'granted') window.addEventListener('deviceorientation', onOrientation, true);
    if (motionResult === 'granted') window.addEventListener('devicemotion', onMotion, true);
    return appState.sensorPermission;
  }

  function startGpsWatch() {
    const session = appState.currentSession;
    if (!session || !navigator.geolocation) { if (session) session.gpsStatus = 'GPS INDISPONIBLE'; updateLive(); return; }
    session.gpsStatus = 'GPS EN ATTENTE';
    appState.gpsWatch = navigator.geolocation.watchPosition((position) => {
      if (appState.recordState !== 'running') return;
      const coords = position.coords;
      if (num(coords.accuracy) !== null && coords.accuracy > 25) { session.gpsStatus = 'GPS PRÉCISION FAIBLE'; updateLive(); return; }
      const point = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        timeMillis: Math.round(sessionDuration()),
        speedKmh: num(coords.speed) === null ? null : Math.max(0, coords.speed * 3.6),
        altitudeMeters: num(coords.altitude),
        accuracyMeters: num(coords.accuracy)
      };
      const previous = session.route[session.route.length - 1];
      if (previous && haversineKm(previous, point) < .001) return;
      if (previous) session.distanceKm += haversineKm(previous, point);
      session.route.push(point);
      session.currentSpeedKmh = point.speedKmh || 0;
      session.maxSpeedKmh = Math.max(session.maxSpeedKmh, session.currentSpeedKmh);
      session.gpsStatus = 'GPS CONNECTÉ';
      updateLive();
    }, (error) => {
      session.gpsStatus = error.code === 1 ? 'GPS REFUSÉ' : 'GPS INDISPONIBLE';
      updateLive();
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
  }

  function clearGpsWatch() {
    if (appState.gpsWatch !== null && navigator.geolocation) navigator.geolocation.clearWatch(appState.gpsWatch);
    appState.gpsWatch = null;
  }

  async function startSession() {
    if (appState.recordState === 'paused') {
      appState.recordState = 'running';
      appState.runningSince = performance.now();
      startGpsWatch();
      updateLive();
      showToast('Session reprise.');
      return;
    }
    if (appState.recordState !== 'idle') return;
    const sensors = enableMotionSensors();
    appState.currentSession = {
      startTimestamp: Date.now(), durationMillis: 0, distanceKm: 0,
      maxSpeedKmh: 0, maxLeanLeft: 0, maxLeanRight: 0,
      maxAccelerationG: 0, maxBrakingG: 0, maxLateralG: 0,
      route: [], telemetry: [], currentSpeedKmh: 0, gpsStatus: 'GPS EN ATTENTE'
    };
    appState.activeElapsed = 0;
    appState.runningSince = performance.now();
    appState.maxLeft = 0; appState.maxRight = 0;
    appState.liveLeanSeries = []; appState.liveAccelSeries = [];
    appState.lastOrientationSample = 0; appState.lastMotionSample = 0;
    appState.recordState = 'running';
    startGpsWatch();
    updateLive();
    appState.timer = setInterval(updateLive, 200);
    const allowed = await sensors;
    if (!allowed) showToast('Capteurs refusés ou indisponibles ; le GPS peut tout de même enregistrer le trajet.', 4200);
  }

  function pauseSession() {
    if (appState.recordState === 'running') {
      appState.activeElapsed += performance.now() - appState.runningSince;
      appState.recordState = 'paused';
      clearGpsWatch();
      updateLive();
      showToast('Session en pause.');
    } else if (appState.recordState === 'paused') {
      startSession();
    }
  }

  async function stopSession() {
    if (appState.recordState === 'idle' || !appState.currentSession) return;
    if (appState.recordState === 'running') appState.activeElapsed += performance.now() - appState.runningSince;
    appState.recordState = 'idle';
    clearGpsWatch();
    clearInterval(appState.timer);
    appState.timer = null;
    window.removeEventListener('deviceorientation', onOrientation, true);
    window.removeEventListener('devicemotion', onMotion, true);
    const session = appState.currentSession;
    session.durationMillis = Math.round(appState.activeElapsed);
    delete session.currentSpeedKmh;
    delete session.gpsStatus;
    appState.currentSession = null;
    if (session.durationMillis > 0) {
      session._webId = makeId();
      appState.sessions.push(session);
      renderHistory();
      try { await persistSessions(); showToast('Session enregistrée sur cet appareil.'); }
      catch { showToast('Session gardée en mémoire ; exporte-la avant de fermer Safari.', 4500); }
    }
    updateLive();
  }

  function drawLiveCharts() {
    drawChart($('liveLeanChart'), appState.liveLeanSeries, 'leanAngleDeg', '#ff3038', null, { min: -60, max: 60, unit: '°' });
    drawChart($('liveAccelChart'), appState.liveAccelSeries, 'accelerationXG', '#45cb91', null, { unit: 'G' });
  }

  function bindChartScrubbing(canvas) {
    if (canvas.dataset.scrubBound) return;
    canvas.dataset.scrubBound = 'true';
    const selectAt = (event) => {
      if (!canvas._timeAt) return;
      const time = canvas._timeAt(event.clientX);
      const session = appState.detail;
      if (!session) return;
      const closest = activeTimeline(session).reduce((best, candidate) => Math.abs(candidate - time) < Math.abs(best - time) ? candidate : best, activeTimeline(session)[0]);
      if (num(closest) !== null) chooseTime(closest);
    };
    canvas.addEventListener('pointerdown', selectAt);
  }

  function bindEvents() {
    document.querySelectorAll('.nav-item').forEach((button) => button.addEventListener('click', () => setScreen(button.dataset.screen)));
    document.querySelectorAll('.filter-chip').forEach((button) => button.addEventListener('click', () => {
      appState.filter = button.dataset.filter;
      document.querySelectorAll('.filter-chip').forEach((chip) => chip.classList.toggle('active', chip === button));
      renderHistory();
    }));
    $('startSession').addEventListener('click', startSession);
    $('pauseSession').addEventListener('click', pauseSession);
    $('stopSession').addEventListener('click', stopSession);
    $('calibrateLean').addEventListener('click', () => { appState.leanOffset = appState.rawLean; appState.liveLean = 0; updateLive(); showToast('Angle calibré.'); });
    $('importSessions').addEventListener('click', () => $('sessionFile').click());
    $('sessionFile').addEventListener('change', (event) => { if (event.target.files?.[0]) importSessions(event.target.files[0]); });
    $('exportSessions').addEventListener('click', exportSessions);
    $('detailBack').addEventListener('click', () => { stopPlayer(); setScreen('history'); });
    $('deleteSession').addEventListener('click', removeSelectedSession);
    $('sessionScrubber').addEventListener('input', (event) => { stopPlayer(); chooseTime(Number(event.target.value)); });
    $('playSession').addEventListener('click', () => appState.player ? stopPlayer() : startPlayer());
    $('stepBack').addEventListener('click', () => { stopPlayer(); chooseTime((appState.detailTime || 0) - 5000); });
    $('stepForward').addEventListener('click', () => { stopPlayer(); chooseTime((appState.detailTime || 0) + 5000); });
    ['leanChart', 'accelChart', 'speedChart'].forEach((id) => bindChartScrubbing($(id)));
    window.addEventListener('resize', () => { drawLiveCharts(); drawDetailCharts(); if (appState.map) appState.map.invalidateSize(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && appState.recordState === 'running') {
        appState.pausedInBackground = true;
        pauseSession();
      } else if (!document.hidden && appState.pausedInBackground) {
        appState.pausedInBackground = false;
        showToast('Session mise en pause en arrière-plan. Appuie sur Reprendre pour continuer.');
      }
    });
  }

  async function initialize() {
    bindEvents();
    try {
      appState.db = await openDatabase();
      appState.sessions = await readStoredSessions();
    } catch {
      showToast('Le stockage local n’est pas disponible dans ce navigateur.', 4500);
    }
    updateLive();
    renderHistory();
  }

  initialize();
})();
