import {
  TranscribeStreamingClient,
  StartStreamTranscriptionCommand,
} from '@aws-sdk/client-transcribe-streaming';
import { PassThrough } from 'node:stream';

const DEFAULT_REGION = 'us-east-1';
const DEFAULT_LANGUAGE = 'en-US';
const DEFAULT_SILENCE_MS = 800;
const DEFAULT_VAD_THRESHOLD = 0.5;
const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_DELAY_MS = 1000;

// mu-law to 16-bit linear PCM decode table
const MULAW_DECODE = new Int16Array(256);
(function buildTable() {
  for (let i = 0; i < 256; i++) {
    let mu = ~i & 0xff;
    const sign = mu & 0x80;
    mu &= 0x7f;
    const exponent = (mu >> 4) & 0x07;
    const mantissa = mu & 0x0f;
    let sample = ((mantissa << 1) + 33) << (exponent + 2);
    sample -= 0x84;
    MULAW_DECODE[i] = sign ? -sample : sample;
  }
})();

function decodeMuLawToPCM(muLawBuffer) {
  const pcm = Buffer.alloc(muLawBuffer.length * 2);
  for (let i = 0; i < muLawBuffer.length; i++) {
    const sample = MULAW_DECODE[muLawBuffer[i]];
    pcm.writeInt16LE(sample, i * 2);
  }
  return pcm;
}

export class AWSTranscribeSTTProvider {
  constructor(config = {}) {
    this.name = 'aws-transcribe';
    this.region = config.region || DEFAULT_REGION;
    this.languageCode = config.languageCode || DEFAULT_LANGUAGE;
    this.silenceDurationMs = config.silenceDurationMs ?? DEFAULT_SILENCE_MS;
    this.vadThreshold = config.vadThreshold ?? DEFAULT_VAD_THRESHOLD;
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
  }

  createSession() {
    return new AWSTranscribeSTTSession({
      region: this.region,
      languageCode: this.languageCode,
      silenceDurationMs: this.silenceDurationMs,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
    });
  }
}

class AWSTranscribeSTTSession {
  constructor(config) {
    this.config = config;
    this.client = null;
    this.audioStream = null;
    this.connected = false;
    this.closed = false;
    this.reconnectAttempts = 0;
    this.pendingTranscript = '';
    this.onTranscriptCallback = null;
    this.onPartialCallback = null;
    this.onSpeechStartCallback = null;
    this.speechActive = false;
    this.lastSpeechTime = 0;
    this.silenceTimer = null;
  }

  async connect() {
    this.closed = false;
    this.reconnectAttempts = 0;
    return this.doConnect();
  }

  async doConnect() {
    const clientOpts = { region: this.config.region };
    if (this.config.accessKeyId && this.config.secretAccessKey) {
      clientOpts.credentials = {
        accessKeyId: this.config.accessKeyId,
        secretAccessKey: this.config.secretAccessKey,
      };
    }
    this.client = new TranscribeStreamingClient(clientOpts);
    this.audioStream = new PassThrough();

    const audioStreamGenerator = async function* (stream) {
      for await (const chunk of stream) {
        yield { AudioEvent: { AudioChunk: chunk } };
      }
    };

    const command = new StartStreamTranscriptionCommand({
      LanguageCode: this.config.languageCode,
      MediaEncoding: 'pcm',
      MediaSampleRateHertz: 8000,
      AudioStream: audioStreamGenerator(this.audioStream),
      EnablePartialResultsStabilization: true,
      PartialResultsStability: 'medium',
    });

    try {
      const response = await this.client.send(command);
      this.connected = true;
      console.log('[TranscribeSTT] Connected');

      // Process results in background
      this._processResults(response.TranscriptResultStream).catch((err) => {
        if (!this.closed) {
          console.error('[TranscribeSTT] Result stream error:', err);
          this.attemptReconnect();
        }
      });
    } catch (err) {
      console.error('[TranscribeSTT] Connection failed:', err);
      throw err;
    }
  }

  async _processResults(resultStream) {
    for await (const event of resultStream) {
      if (this.closed) break;

      if (event.TranscriptEvent) {
        const results = event.TranscriptEvent.Transcript?.Results || [];
        for (const result of results) {
          const transcript = result.Alternatives?.[0]?.Transcript || '';
          if (!transcript) continue;

          // Detect speech start
          if (!this.speechActive && transcript.trim().length > 0) {
            this.speechActive = true;
            console.log('[TranscribeSTT] Speech started');
            this.onSpeechStartCallback?.();
          }

          this.lastSpeechTime = Date.now();
          this._resetSilenceTimer();

          if (result.IsPartial) {
            this.pendingTranscript = transcript;
            this.onPartialCallback?.(transcript);
          } else {
            // Final result
            console.log(`[TranscribeSTT] Transcript: ${transcript}`);
            this.onTranscriptCallback?.(transcript);
            this.pendingTranscript = '';
            this.speechActive = false;
          }
        }
      }
    }
  }

  _resetSilenceTimer() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      if (this.speechActive && this.pendingTranscript) {
        // Silence exceeded threshold — treat pending partial as final
        console.log(`[TranscribeSTT] Silence timeout — finalizing: ${this.pendingTranscript}`);
        this.onTranscriptCallback?.(this.pendingTranscript);
        this.pendingTranscript = '';
        this.speechActive = false;
      }
    }, this.config.silenceDurationMs);
  }

  async attemptReconnect() {
    if (this.closed) return;
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      console.error(`[TranscribeSTT] Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached`);
      return;
    }
    this.reconnectAttempts++;
    const delay = RECONNECT_DELAY_MS * 2 ** (this.reconnectAttempts - 1);
    console.log(`[TranscribeSTT] Reconnecting ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} in ${delay}ms...`);
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (this.closed) return;
    try {
      await this.doConnect();
      console.log('[TranscribeSTT] Reconnected successfully');
    } catch (error) {
      console.error('[TranscribeSTT] Reconnect failed:', error);
    }
  }

  sendAudio(muLawData) {
    if (!this.connected || !this.audioStream) return;
    // Decode mu-law from Twilio to 16-bit PCM for Transcribe
    const pcmData = decodeMuLawToPCM(muLawData);
    this.audioStream.write(pcmData);
  }

  onPartial(callback) {
    this.onPartialCallback = callback;
  }

  onTranscript(callback) {
    this.onTranscriptCallback = callback;
  }

  onSpeechStart(callback) {
    this.onSpeechStartCallback = callback;
  }

  async waitForTranscript(timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.onTranscriptCallback = null;
        reject(new Error('Transcript timeout'));
      }, timeoutMs);
      this.onTranscriptCallback = (transcript) => {
        clearTimeout(timeout);
        this.onTranscriptCallback = null;
        resolve(transcript);
      };
    });
  }

  close() {
    this.closed = true;
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    if (this.audioStream) {
      this.audioStream.end();
      this.audioStream = null;
    }
    this.client = null;
    this.connected = false;
  }

  isConnected() {
    return this.connected;
  }
}
