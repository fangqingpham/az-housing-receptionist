'use strict';

const WebSocket = require('ws');
const { config } = require('./config');
const { buildConnection } = require('./realtimeProvider');
const { SYSTEM_INSTRUCTIONS, TOOLS } = require('./receptionistPrompt');

/**
 * Provider-agnostic wrapper around a single Realtime (GA protocol) WebSocket
 * session, configured for a Twilio phone call:
 *   - audio in/out is G.711 mu-law (audio/pcmu) @ 8 kHz — identical to Twilio,
 *     so no transcoding is required.
 *   - server-side VAD drives turn-taking.
 *   - no long conversation memory: each call is its own ephemeral session and
 *     nothing is persisted between calls.
 *
 * Works with OpenAI (PROVIDER=openai) and Azure (PROVIDER=azure) — the only
 * difference is the connection details from realtimeProvider.buildConnection().
 *
 * Events are delivered to the caller via the `handlers` object:
 *   onReady()                       session configured and ready
 *   onAudioDelta(base64Mulaw)       a chunk of model audio to play to the caller
 *   onSpeechStarted()               caller started speaking (barge-in)
 *   onFunctionCall({name, call_id, args})  model wants to run a tool
 *   onResponseDone(usage)           a model response finished (with usage delta)
 *   onTranscript(role, text)        a finished transcript line (debug/logging)
 *   onError(err)                    something went wrong
 *   onClose()                       the upstream socket closed
 */
class RealtimeSession {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.ws = null;
    this.ready = false;
    this.closed = false;

    this.connection = null; // { provider, model, url, headers }

    this._responseActive = false;
    this._pendingResponseInstructions = undefined;
    this._pendingResponseQueued = false;
    this._callIdToName = new Map();

    // Accumulated token usage across the whole call.
    this.usage = {
      responses: 0,
      total_tokens: 0,
      input_tokens: 0,
      output_tokens: 0,
      input_text_tokens: 0,
      input_audio_tokens: 0,
      input_cached_tokens: 0,
      output_text_tokens: 0,
      output_audio_tokens: 0,
    };
  }

  connect() {
    this.connection = buildConnection();
    this.ws = new WebSocket(this.connection.url, { headers: this.connection.headers });

    this.ws.on('open', () => this._configureSession());
    this.ws.on('message', (raw) => this._onMessage(raw));
    this.ws.on('error', (err) => this._emit('onError', err));
    this.ws.on('close', () => {
      this.closed = true;
      this._emit('onClose');
    });
  }

  _configureSession() {
    // GA session.update: note "type": "realtime" and the nested
    // audio.{input,output}.format objects. "audio/pcmu" == G.711 mu-law 8 kHz.
    this._send({
      type: 'session.update',
      session: {
        type: 'realtime',
        model: this.connection.model,
        instructions: SYSTEM_INSTRUCTIONS,
        output_modalities: ['audio'],
        max_output_tokens: config.realtime.maxResponseTokens,
        audio: {
          input: {
            format: { type: 'audio/pcmu' },
            transcription: {
              model: 'gpt-4o-mini-transcribe',
            },
            turn_detection: {
              type: 'server_vad',
              threshold: 0.5,
              prefix_padding_ms: 300,
              silence_duration_ms: 500,
              create_response: true,
            },
          },
          output: {
            format: { type: 'audio/pcmu' },
            voice: config.realtime.voice,
          },
        },
        tools: TOOLS,
        tool_choice: 'auto',
      },
    });
  }

  _onMessage(raw) {
    let evt;
    try {
      evt = JSON.parse(raw.toString());
    } catch (_e) {
      return;
    }

    switch (evt.type) {
      case 'session.updated':
        if (!this.ready) {
          this.ready = true;
          this._emit('onReady');
        }
        break;

      // Caller started talking — used for barge-in handling.
      case 'input_audio_buffer.speech_started':
        this._emit('onSpeechStarted');
        break;

      // Model audio out (GA event name).
      case 'response.output_audio.delta':
        if (evt.delta) this._emit('onAudioDelta', evt.delta);
        break;

      case 'response.created':
        this._responseActive = true;
        break;

      case 'response.done': {
        this._responseActive = false;
        const usageDelta = this._accumulateUsage(evt.response && evt.response.usage);
        this._emit('onResponseDone', usageDelta);
        this._flushPendingResponse();
        break;
      }

      // Track function-call item names so we can resolve them when args finish.
      case 'response.output_item.added':
        if (evt.item && evt.item.type === 'function_call') {
          if (evt.item.call_id) this._callIdToName.set(evt.item.call_id, evt.item.name);
          if (evt.item.id) this._callIdToName.set(evt.item.id, evt.item.name);
        }
        break;

      case 'response.function_call_arguments.done': {
        const callId = evt.call_id || evt.item_id;
        const name = this._callIdToName.get(callId) || this._callIdToName.get(evt.item_id);
        let args = {};
        try {
          args = evt.arguments ? JSON.parse(evt.arguments) : {};
        } catch (_e) {
          args = {};
        }
        if (name) this._emit('onFunctionCall', { name, call_id: callId, args });
        break;
      }

      // Transcripts (handy for debugging; not stored).
      case 'response.output_audio_transcript.done':
        if (evt.transcript) this._emit('onTranscript', 'assistant', evt.transcript);
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (evt.transcript) this._emit('onTranscript', 'caller', evt.transcript);
        break;

      case 'error':
        this._emit('onError', evt.error || evt);
        break;

      default:
        if (config.debug) {
          // Avoid logging audio deltas; everything else is small.
          // eslint-disable-next-line no-console
          console.log('[realtime event]', evt.type);
        }
    }
  }

  /** Fold a per-response usage object into the running totals; return the delta. */
  _accumulateUsage(u) {
    if (!u) return null;
    const inDet = u.input_token_details || {};
    const outDet = u.output_token_details || {};
    const delta = {
      total_tokens: u.total_tokens || 0,
      input_tokens: u.input_tokens || 0,
      output_tokens: u.output_tokens || 0,
      input_text_tokens: inDet.text_tokens || 0,
      input_audio_tokens: inDet.audio_tokens || 0,
      input_cached_tokens: inDet.cached_tokens || 0,
      output_text_tokens: outDet.text_tokens || 0,
      output_audio_tokens: outDet.audio_tokens || 0,
    };
    this.usage.responses += 1;
    for (const k of Object.keys(delta)) this.usage[k] += delta[k];
    return delta;
  }

  /** Snapshot of accumulated token usage for this call. */
  getUsage() {
    return { provider: this.connection ? this.connection.provider : config.provider,
             model: this.connection ? this.connection.model : null,
             ...this.usage };
  }

  /** Append a chunk of caller audio (base64 mu-law) to the input buffer. */
  sendAudio(base64Mulaw) {
    this._send({ type: 'input_audio_buffer.append', audio: base64Mulaw });
  }

  /**
   * Ask the model to produce a response. If a response is already active, the
   * request is queued and fired once the current response finishes. `instructions`
   * optionally overrides behavior for just this response (used for wrap-up nudges).
   */
  createResponse(instructions) {
    if (this._responseActive) {
      this._pendingResponseQueued = true;
      this._pendingResponseInstructions = instructions;
      return;
    }
    this._sendResponseCreate(instructions);
  }

  _sendResponseCreate(instructions) {
    const payload = { type: 'response.create' };
    if (instructions) payload.response = { instructions };
    this._send(payload);
  }

  _flushPendingResponse() {
    if (this._pendingResponseQueued) {
      const instr = this._pendingResponseInstructions;
      this._pendingResponseQueued = false;
      this._pendingResponseInstructions = undefined;
      this._sendResponseCreate(instr);
    }
  }

  /** Inject a system-role message (e.g. the wrap-up note). */
  sendSystemMessage(text) {
    this._send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text }],
      },
    });
  }

  /** Return a tool result to the model, then prompt it to continue speaking. */
  sendFunctionResult(callId, resultObj) {
    this._send({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(resultObj || {}),
      },
    });
    // Continue the conversation (queued if a response is still active).
    this.createResponse();
  }

  close() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      try { this.ws.close(); } catch (_e) { /* noop */ }
    }
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  _emit(name, ...args) {
    const fn = this.handlers[name];
    if (typeof fn === 'function') {
      try { fn(...args); } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`[handler ${name}] error:`, err && err.message ? err.message : err);
      }
    }
  }
}

module.exports = { RealtimeSession };
