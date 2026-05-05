// Coaching brain client. Talks to the Anthropic API with prompt caching so
// that the (large) frameworks system prompt + the loaded script are billed
// once and re-used on every turn during the call.

const Anthropic = require('@anthropic-ai/sdk');
const { buildSystemPrompt } = require('./frameworks');

const MODEL = 'claude-sonnet-4-6';

class CoachClient {
  constructor({ apiKey, closerName, productContext, customScript }) {
    if (!apiKey) throw new Error('Missing Anthropic API key');
    this.client = new Anthropic({ apiKey });
    this.system = buildSystemPrompt({ closerName, productContext, customScript });
    this.history = []; // running transcript turns we've already coached on
  }

  // Ask Claude for the next-best-thing-to-say given the latest transcript window.
  // `transcriptWindow` is the recent rolling transcript (e.g. last ~90 seconds).
  // `lastUtterance` is the most recent thing the PROSPECT just said — the
  // model treats it as the trigger.
  async coach({ transcriptWindow, lastUtterance, speakerHint }) {
    const userText = [
      `=== Rolling transcript (most recent last) ===`,
      transcriptWindow || '(no transcript yet)',
      ``,
      `=== Latest utterance ===`,
      `[${speakerHint || 'prospect'}] ${lastUtterance || '(silence)'}`,
      ``,
      `Return the JSON object per the contract. No prose outside the JSON.`
    ].join('\n');

    const response = await this.client.messages.create({
      model: MODEL,
      max_tokens: 400,
      system: this.system,
      messages: [{ role: 'user', content: userText }]
    });

    const text = response.content.map(c => c.text || '').join('').trim();
    return parseSuggestion(text);
  }
}

function parseSuggestion(text) {
  // Strip code fences if the model added them despite instructions.
  let s = text.trim();
  if (s.startsWith('```')) {
    s = s.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
  }
  try {
    return JSON.parse(s);
  } catch (_) {
    // Last resort — return raw so the UI can still render something.
    return { stage: 'unknown', read: '', say: s, why: '', watch_for: '', alt: '' };
  }
}

module.exports = { CoachClient };
