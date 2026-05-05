// Dashboard renderer — orchestrates the live call:
//   1. holds API keys + product context + uploaded script in electron-store
//   2. starts the streaming transcriber when the user hits "Start"
//   3. on each finalized utterance, asks Claude for the next-best-line
//   4. broadcasts transcript + suggestion events to the overlay window
//
// Runs with nodeIntegration enabled — see electron/main.js. The overlay
// window is locked down (contextIsolation on) and only receives forwarded
// events; it never touches API keys.

const { ipcRenderer } = require('electron');
const auth = require('../services/auth');
const { CoachClient } = require('../services/claude');
const { StreamingTranscriber } = require('../services/transcription');

const $ = (id) => document.getElementById(id);
const get = (k) => ipcRenderer.invoke('store.get', k);
const set = (k, v) => ipcRenderer.invoke('store.set', k, v);

let transcriber = null;
let coach = null;

// Rolling transcript window that we feed to Claude on each turn. We keep
// roughly the last ~120 seconds — enough context, small enough to stay fast.
const transcriptLog = []; // [{ speaker, text, ts }]
const TRANSCRIPT_WINDOW_MS = 120 * 1000;

// Debounce coach calls so we don't fire on every word. We trigger on:
//   - any FINAL transcript that looks like the prospect (or unknown speaker)
//   - or 1.2s of silence after a final
let coachInFlight = false;
let lastCoachAt = 0;
const MIN_COACH_INTERVAL_MS = 1200;

async function init() {
  const user = await auth.currentUser();
  if (!user) { location.href = 'login.html'; return; }
  $('hello').textContent = `Welcome back${user.name ? ', ' + user.name : ''} — load your offer and start a call.`;

  $('anthropic-key').value = (await get('keys.anthropic')) || '';
  $('deepgram-key').value = (await get('keys.deepgram')) || '';
  $('product-context').value = (await get('context.product')) || '';
  const script = await get('context.script');
  if (script) $('script-name').value = script.name;

  $('btn-logout').onclick = async () => { await auth.logout(); location.href = 'login.html'; };

  $('btn-save-keys').onclick = async () => {
    await set('keys.anthropic', $('anthropic-key').value.trim());
    await set('keys.deepgram', $('deepgram-key').value.trim());
    flash('keys-saved', 'Saved.');
  };

  $('btn-save-context').onclick = async () => {
    await set('context.product', $('product-context').value);
    flash('ctx-saved', 'Saved.');
  };

  $('btn-pick-script').onclick = async () => {
    const file = await ipcRenderer.invoke('pick-file');
    if (!file) return;
    await set('context.script', file);
    $('script-name').value = file.name;
    flash('ctx-saved', `Loaded ${file.name}.`);
  };

  $('btn-clear-script').onclick = async () => {
    await ipcRenderer.invoke('store.delete', 'context.script');
    $('script-name').value = '';
    flash('ctx-saved', 'Script cleared.');
  };

  $('btn-show-overlay').onclick = () => ipcRenderer.invoke('open-overlay');

  $('btn-start').onclick = startCall;
  $('btn-stop').onclick = stopCall;
}

function flash(id, msg) {
  const el = $(id); el.textContent = msg;
  setTimeout(() => { el.textContent = ''; }, 2200);
}

function setStatus(state, label) {
  const pill = $('status-pill');
  pill.classList.remove('live', 'err');
  if (state === 'live') pill.classList.add('live');
  if (state === 'err') pill.classList.add('err');
  $('status-text').textContent = label;
}

async function startCall() {
  const anthropicKey = ($('anthropic-key').value || '').trim();
  const deepgramKey = ($('deepgram-key').value || '').trim();
  if (!anthropicKey || !deepgramKey) {
    setStatus('err', 'add API keys first');
    return;
  }

  $('btn-start').disabled = true;
  $('btn-stop').disabled = false;
  $('transcript').innerHTML = '';
  transcriptLog.length = 0;

  const user = await auth.currentUser();
  const productContext = await get('context.product');
  const script = await get('context.script');

  coach = new CoachClient({
    apiKey: anthropicKey,
    closerName: user?.name || '',
    productContext: productContext || '',
    customScript: script?.text || ''
  });

  transcriber = new StreamingTranscriber({
    apiKey: deepgramKey,
    onStatus: (s) => setStatus(s === 'listening' ? 'live' : s === 'closed' || s === 'stopped' ? 'idle' : 'live', s),
    onError: (e) => { console.error(e); setStatus('err', 'transcription error'); },
    onPartial: (p) => renderPartial(p),
    onFinal: (f) => onFinal(f)
  });

  // Tell the overlay we're starting so it can clear stale suggestions.
  ipcRenderer.invoke('coach.broadcast', { type: 'reset' });
  ipcRenderer.invoke('open-overlay');

  try {
    await transcriber.start({ captureSystemAudio: true });
  } catch (e) {
    console.error(e);
    setStatus('err', 'mic / share blocked');
    $('btn-start').disabled = false;
    $('btn-stop').disabled = true;
  }
}

function stopCall() {
  transcriber?.stop();
  transcriber = null;
  coach = null;
  $('btn-start').disabled = false;
  $('btn-stop').disabled = true;
  setStatus('idle', 'idle');
}

function renderPartial(p) {
  let row = document.querySelector('.transcript .turn.partial');
  if (!row) {
    row = document.createElement('div');
    row.className = `turn partial speaker-${p.speaker || 'S0'}`;
    $('transcript').appendChild(row);
  }
  row.textContent = `${p.speaker ? p.speaker + ': ' : ''}${p.text}`;
  $('transcript').scrollTop = $('transcript').scrollHeight;
}

async function onFinal(f) {
  // Lock in the partial as final.
  const partial = document.querySelector('.transcript .turn.partial');
  if (partial) partial.remove();
  const row = document.createElement('div');
  row.className = `turn speaker-${f.speaker || 'S0'}`;
  row.textContent = `${f.speaker ? f.speaker + ': ' : ''}${f.text}`;
  $('transcript').appendChild(row);
  $('transcript').scrollTop = $('transcript').scrollHeight;

  transcriptLog.push({ speaker: f.speaker || 'S?', text: f.text, ts: Date.now() });
  pruneLog();

  // Push live transcript into overlay so the closer sees what was heard.
  ipcRenderer.invoke('coach.broadcast', {
    type: 'transcript',
    speaker: f.speaker,
    text: f.text
  });

  // Heuristic: speaker S0 = closer, S1 = prospect. Deepgram diarization
  // doesn't know who's who — we assume the FIRST distinct speaker is the
  // closer (since they typically open the call). The hint is just for
  // the model; it's not load-bearing.
  const speakerHint = guessSpeakerRole(f.speaker);

  // Only coach when the prospect just spoke, OR when there's been a
  // meaningful exchange. Don't coach on the closer's own line.
  if (speakerHint === 'closer') return;

  await maybeCoach({
    lastUtterance: f.text,
    speakerHint
  });
}

function pruneLog() {
  const cutoff = Date.now() - TRANSCRIPT_WINDOW_MS;
  while (transcriptLog.length && transcriptLog[0].ts < cutoff) transcriptLog.shift();
}

function buildTranscriptWindow() {
  return transcriptLog.map(t => `[${guessSpeakerRole(t.speaker)}] ${t.text}`).join('\n');
}

// First speaker we hear becomes the "closer" — everyone else is prospect.
const speakerRoles = new Map();
function guessSpeakerRole(speakerTag) {
  if (!speakerTag) return 'unknown';
  if (!speakerRoles.has(speakerTag)) {
    speakerRoles.set(speakerTag, speakerRoles.size === 0 ? 'closer' : 'prospect');
  }
  return speakerRoles.get(speakerTag);
}

async function maybeCoach({ lastUtterance, speakerHint }) {
  const now = Date.now();
  if (coachInFlight) return;
  if (now - lastCoachAt < MIN_COACH_INTERVAL_MS) return;
  coachInFlight = true;
  lastCoachAt = now;

  ipcRenderer.invoke('coach.broadcast', { type: 'thinking' });

  try {
    const suggestion = await coach.coach({
      transcriptWindow: buildTranscriptWindow(),
      lastUtterance,
      speakerHint
    });
    ipcRenderer.invoke('coach.broadcast', { type: 'suggestion', suggestion });
  } catch (e) {
    console.error(e);
    ipcRenderer.invoke('coach.broadcast', { type: 'error', message: e.message });
  } finally {
    coachInFlight = false;
  }
}

init();
