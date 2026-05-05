// Overlay renderer — locked-down (contextIsolation on, nodeIntegration off).
// Talks to the main process only via the preloaded `window.cc` bridge.
// Receives coaching events broadcast from the dashboard window and renders.

const $ = (id) => document.getElementById(id);
const root = $('root');

let opacity = 1.0;
let clickThrough = false;
let lastTranscriptText = '';

window.cc.onCoachEvent((evt) => {
  switch (evt.type) {
    case 'reset':
      $('empty').style.display = '';
      $('suggestion').style.display = 'none';
      $('status-tag').textContent = 'listening';
      lastTranscriptText = '';
      break;
    case 'transcript':
      lastTranscriptText = evt.text;
      $('last-heard').textContent = `heard: ${truncate(evt.text, 60)}`;
      break;
    case 'thinking':
      $('status-tag').textContent = 'thinking…';
      break;
    case 'suggestion': {
      const s = evt.suggestion || {};
      $('empty').style.display = 'none';
      $('suggestion').style.display = '';
      $('status-tag').textContent = 'live';
      $('stage').textContent = (s.stage || 'discovery').toUpperCase();
      $('read').textContent = s.read || '';
      $('say').textContent = s.say || '';
      $('why').innerHTML = s.why ? `<strong>Why:</strong> ${escapeHtml(s.why)}` : '';
      if (s.alt) {
        $('alt-wrap').style.display = '';
        $('alt').textContent = s.alt;
      } else {
        $('alt-wrap').style.display = 'none';
      }
      break;
    }
    case 'error':
      $('status-tag').textContent = 'error';
      break;
  }
});

window.cc.onClickThroughChanged((v) => {
  clickThrough = v;
  $('btn-clickthrough').textContent = `click-thru: ${v ? 'on' : 'off'}`;
});

window.cc.onOpacityDelta((d) => {
  opacity = Math.max(0.35, Math.min(1.0, opacity + d));
  root.style.opacity = String(opacity);
});

$('btn-hide').onclick = () => window.cc.hideOverlay();
$('btn-clickthrough').onclick = () => {
  // The main process owns the actual setIgnoreMouseEvents call (it has to —
  // renderer can't toggle that). The hotkey is the canonical way; this
  // button is just a hint that the hotkey exists.
  $('btn-clickthrough').textContent = 'use ⌘/Ctrl+Shift+L';
  setTimeout(() => {
    $('btn-clickthrough').textContent = `click-thru: ${clickThrough ? 'on' : 'off'}`;
  }, 1500);
};

function truncate(s, n) {
  if (!s) return '';
  return s.length <= n ? s : s.slice(0, n - 1) + '…';
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
