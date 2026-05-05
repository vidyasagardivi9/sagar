// Streaming speech-to-text via Deepgram's realtime WebSocket API.
// Runs in the renderer (control window) — it grabs mic + tab/system audio
// from getUserMedia / getDisplayMedia, mixes them, and pipes 16kHz linear16
// PCM frames to Deepgram. Partial + final transcripts come back over the
// same socket and are forwarded to the coaching engine.
//
// Why Deepgram (vs Whisper): Whisper isn't truly streaming. Deepgram and
// AssemblyAI are. Deepgram nova-2 averages ~300ms first-word latency.
// To swap providers, replace buildSocketUrl() and the message-parsing in
// onmessage — the audio pipeline stays identical.

const DEEPGRAM_URL = 'wss://api.deepgram.com/v1/listen';

function buildSocketUrl() {
  const params = new URLSearchParams({
    model: 'nova-2',
    language: 'en-US',
    smart_format: 'true',
    interim_results: 'true',
    endpointing: '300',
    punctuate: 'true',
    diarize: 'true',
    encoding: 'linear16',
    sample_rate: '16000',
    channels: '1'
  });
  return `${DEEPGRAM_URL}?${params.toString()}`;
}

class StreamingTranscriber {
  constructor({ apiKey, onPartial, onFinal, onStatus, onError }) {
    if (!apiKey) throw new Error('Missing Deepgram API key');
    this.apiKey = apiKey;
    this.onPartial = onPartial || (() => {});
    this.onFinal = onFinal || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onError = onError || (() => {});

    this.ws = null;
    this.audioCtx = null;
    this.processor = null;
    this.micStream = null;
    this.systemStream = null;
    this.mixedSource = null;
    this.running = false;
  }

  async start({ captureSystemAudio = true } = {}) {
    if (this.running) return;
    this.running = true;
    this.onStatus('starting');

    // 1. Mic
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, sampleRate: 48000 }
    });

    // 2. System / tab audio (so we capture the CLIENT's voice from Zoom/Meet/Teams).
    //    On macOS this requires the user to share a tab/window/screen with
    //    "Share audio" enabled. Electron's getDisplayMedia surfaces an OS
    //    picker. If the user declines, we fall back to mic-only.
    if (captureSystemAudio) {
      try {
        this.systemStream = await navigator.mediaDevices.getDisplayMedia({
          video: true, // required by spec; we discard the video track
          audio: true
        });
        // Drop the video track immediately — we only want audio.
        this.systemStream.getVideoTracks().forEach(t => t.stop());
      } catch (e) {
        this.onStatus('mic-only');
      }
    }

    // 3. Mix mic + system audio into one mono 16kHz PCM stream.
    this.audioCtx = new AudioContext({ sampleRate: 16000 });
    const dest = this.audioCtx.createMediaStreamDestination();

    const micSrc = this.audioCtx.createMediaStreamSource(this.micStream);
    micSrc.connect(dest);

    if (this.systemStream && this.systemStream.getAudioTracks().length > 0) {
      const sysSrc = this.audioCtx.createMediaStreamSource(this.systemStream);
      sysSrc.connect(dest);
    }

    const mixedStream = dest.stream;
    const mixedSource = this.audioCtx.createMediaStreamSource(mixedStream);

    // ScriptProcessorNode is deprecated but still works everywhere and is
    // simpler than AudioWorklet for a scaffold. Swap to AudioWorklet when
    // hardening for prod.
    this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
    mixedSource.connect(this.processor);
    this.processor.connect(this.audioCtx.destination);

    // 4. Open Deepgram socket.
    this.ws = new WebSocket(buildSocketUrl(), ['token', this.apiKey]);
    this.ws.binaryType = 'arraybuffer';

    this.ws.onopen = () => this.onStatus('listening');
    this.ws.onerror = (e) => this.onError(e);
    this.ws.onclose = () => this.onStatus('closed');
    this.ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        const alt = msg.channel?.alternatives?.[0];
        if (!alt || !alt.transcript) return;
        const speakerTag = alt.words?.[0]?.speaker;
        const payload = {
          text: alt.transcript,
          isFinal: !!msg.is_final,
          speaker: typeof speakerTag === 'number' ? `S${speakerTag}` : null,
          start: msg.start,
          duration: msg.duration
        };
        if (payload.isFinal) this.onFinal(payload);
        else this.onPartial(payload);
      } catch (e) {
        // Non-JSON keepalive or metadata frame
      }
    };

    // 5. Pump audio frames.
    this.processor.onaudioprocess = (e) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const input = e.inputBuffer.getChannelData(0);
      const pcm = floatTo16BitPCM(input);
      this.ws.send(pcm);
    };
  }

  stop() {
    this.running = false;
    try { this.processor?.disconnect(); } catch (_) {}
    try { this.audioCtx?.close(); } catch (_) {}
    try { this.micStream?.getTracks().forEach(t => t.stop()); } catch (_) {}
    try { this.systemStream?.getTracks().forEach(t => t.stop()); } catch (_) {}
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'CloseStream' }));
        this.ws.close();
      }
    } catch (_) {}
    this.onStatus('stopped');
  }
}

function floatTo16BitPCM(float32) {
  const out = new ArrayBuffer(float32.length * 2);
  const view = new DataView(out);
  for (let i = 0; i < float32.length; i++) {
    let s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}

module.exports = { StreamingTranscriber };
