import { PollyClient, SynthesizeSpeechCommand, DescribeVoicesCommand } from '@aws-sdk/client-polly';
import { AWSTranscribeSTTProvider } from './transcribe-stt.js';

const DEFAULT_VOICE = 'Matthew';
const DEFAULT_ENGINE = 'neural';
const DEFAULT_REGION = 'us-east-1';

const NEURAL_VOICES = new Set([
  'Amy', 'Aria', 'Arthur', 'Ayanda', 'Brian', 'Danielle', 'Gregory', 'Ivy',
  'Joanna', 'Kendra', 'Kimberly', 'Laura', 'Liam', 'Matthew', 'Olivia',
  'Ruth', 'Salli', 'Stephen', 'Takumi', 'Vicki',
]);

const GENERATIVE_VOICES = new Set([
  'Amy', 'Danielle', 'Gregory', 'Ivy', 'Joanna', 'Kendra', 'Kimberly',
  'Matthew', 'Ruth', 'Salli', 'Stephen',
]);

function getProviderConfig(cfg, providerConfig) {
  const ttsBlock = cfg?.messages?.tts ?? {};
  const providersBlock = ttsBlock?.providers?.polly ?? {};
  return { ...providersBlock, ...providerConfig };
}

function buildClient(pc) {
  const opts = { region: pc.region || DEFAULT_REGION };
  if (pc.accessKeyId && pc.secretAccessKey) {
    opts.credentials = {
      accessKeyId: pc.accessKeyId,
      secretAccessKey: pc.secretAccessKey,
    };
  }
  return new PollyClient(opts);
}

function resolveVoice(pc, overrides) {
  return overrides?.voice || overrides?.voiceId || pc.voiceId || pc.voice || DEFAULT_VOICE;
}

function resolveEngine(pc, voiceId) {
  const requested = pc.engine || DEFAULT_ENGINE;
  if (requested === 'generative' && GENERATIVE_VOICES.has(voiceId)) return 'generative';
  if (requested === 'neural' && NEURAL_VOICES.has(voiceId)) return 'neural';
  if (NEURAL_VOICES.has(voiceId)) return 'neural';
  return 'standard';
}

function buildPollyProvider() {
  return {
    id: 'polly',
    label: 'AWS Polly',
    aliases: ['aws-polly', 'amazon-polly'],
    autoSelectOrder: 50,

    isConfigured(ctx) {
      const pc = getProviderConfig(ctx.cfg, ctx.providerConfig);
      const hasRegion = !!(pc.region || DEFAULT_REGION);
      const hasCredsOrEnv = !!(
        (pc.accessKeyId && pc.secretAccessKey) ||
        process.env.AWS_ACCESS_KEY_ID ||
        process.env.AWS_PROFILE ||
        process.env.AWS_SHARED_CREDENTIALS_FILE
      );
      return hasRegion && hasCredsOrEnv;
    },

    async synthesize(req) {
      const pc = getProviderConfig(req.cfg, req.providerConfig);
      const client = buildClient(pc);
      const voiceId = resolveVoice(pc, req.providerOverrides);
      const engine = resolveEngine(pc, voiceId);

      const outputFormat = req.target === 'voice-note' ? 'ogg_vorbis' : 'mp3';
      const fileExtension = req.target === 'voice-note' ? '.ogg' : '.mp3';

      const cmd = new SynthesizeSpeechCommand({
        Text: req.text,
        TextType: req.text.trim().startsWith('<speak>') ? 'ssml' : 'text',
        VoiceId: voiceId,
        Engine: engine,
        OutputFormat: outputFormat,
        SampleRate: outputFormat === 'mp3' ? '24000' : undefined,
      });

      const resp = await client.send(cmd);
      const chunks = [];
      for await (const chunk of resp.AudioStream) {
        chunks.push(chunk);
      }
      const audioBuffer = Buffer.concat(chunks);

      return {
        audioBuffer,
        outputFormat,
        fileExtension,
        voiceCompatible: true,
      };
    },

    async synthesizeTelephony(req) {
      const pc = getProviderConfig(req.cfg, req.providerConfig);
      const client = buildClient(pc);
      const voiceId = resolveVoice(pc, undefined);
      const engine = resolveEngine(pc, voiceId);

      const cmd = new SynthesizeSpeechCommand({
        Text: req.text,
        TextType: req.text.trim().startsWith('<speak>') ? 'ssml' : 'text',
        VoiceId: voiceId,
        Engine: engine,
        OutputFormat: 'pcm',
        SampleRate: '16000',
      });

      const resp = await client.send(cmd);
      const chunks = [];
      for await (const chunk of resp.AudioStream) {
        chunks.push(chunk);
      }
      const audioBuffer = Buffer.concat(chunks);

      return {
        audioBuffer,
        outputFormat: 'pcm',
        sampleRate: 16000,
      };
    },

    async listVoices(req) {
      const pc = getProviderConfig(req?.cfg, req?.providerConfig);
      const client = buildClient(pc);

      const cmd = new DescribeVoicesCommand({
        Engine: pc.engine || DEFAULT_ENGINE,
        LanguageCode: pc.languageCode || undefined,
      });

      const resp = await client.send(cmd);
      return (resp.Voices || []).map((v) => ({
        id: v.Id,
        name: v.Name,
        gender: v.Gender,
        locale: v.LanguageCode,
        category: `${v.SupportedEngines?.join(', ') || 'standard'}`,
        description: `${v.Name} (${v.LanguageName}, ${v.Gender})`,
      }));
    },
  };
}

export { AWSTranscribeSTTProvider };

export default {
  id: 'aws-polly',
  name: 'AWS Voice (Polly TTS + Transcribe STT)',
  description: 'Amazon Polly TTS and Transcribe STT providers for OpenClaw',
  register(api) {
    api.registerSpeechProvider(buildPollyProvider());

    // Patch voice-call plugin's STT provider if configured for aws-transcribe.
    // The voice-call plugin hardcodes OpenAI Realtime STT. This hook intercepts
    // the media stream handler initialization and swaps in AWS Transcribe.
    api.on('plugin.voice-call.ready', (event) => {
      const config = event?.config?.streaming;
      if (config?.provider === 'aws-transcribe' || config?.sttProvider === 'aws-transcribe') {
        const provider = new AWSTranscribeSTTProvider({
          region: config?.providers?.['aws-transcribe']?.region || 'us-east-1',
          languageCode: config?.providers?.['aws-transcribe']?.languageCode || 'en-US',
          silenceDurationMs: config?.silenceDurationMs ?? 800,
        });
        if (event.mediaStreamHandler) {
          event.mediaStreamHandler.config.sttProvider = provider;
          console.log('[aws-polly] AWS Transcribe STT provider injected');
        }
      }
    });
  },
};
