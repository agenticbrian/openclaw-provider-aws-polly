# Feature Request: Pluggable STT Providers for voice-call Plugin

**Submit to:** https://github.com/openclaw/openclaw/issues/new
**From:** Brian Becker (agenticbrian@brian.im)

## Summary

The voice-call plugin's streaming STT is hardcoded to `openai-realtime` — both in the zod schema (`z.enum(["openai-realtime"])`) and in `initializeMediaStreaming()` which directly instantiates `OpenAIRealtimeSTTProvider`. There's no way to use an alternative STT provider without patching compiled code.

## Use Case

I'm building a fully AWS-native voice stack for my OpenClaw agents (Polly TTS + Transcribe STT). The TTS side works cleanly via `api.registerSpeechProvider()` — I've published [openclaw-provider-aws-polly](https://github.com/agenticbrian/openclaw-provider-aws-polly). But the STT side requires patching three locations in the compiled dist:

1. The `sttProvider` zod enum in `VoiceCallStreamingConfigSchema`
2. The `initializeMediaStreaming()` method in `VoiceCallWebhookServer`
3. The `openclaw.plugin.json` config schema

## Proposal

Mirror the TTS provider pattern: add `api.registerRealtimeTranscriptionProvider(provider)` to the plugin SDK. The provider interface already exists informally (the `OpenAIRealtimeSTTProvider` class has a clean `createSession()` → session with `sendAudio()`, `onTranscript()`, `onSpeechStart()`, etc.). Just make it pluggable.

The voice-call plugin's streaming config would accept any registered provider ID, not just `"openai-realtime"`.

## What I've Built (Ready to Contribute)

- `AWSTranscribeSTTProvider` implementing the same interface as `OpenAIRealtimeSTTProvider`
- mu-law → PCM decoder (Twilio sends mu-law, Transcribe needs PCM)
- Speech detection from Transcribe's partial results
- Configurable silence thresholds
- Full source at https://github.com/agenticbrian/openclaw-provider-aws-polly/blob/master/transcribe-stt.js

Happy to submit a PR if this direction makes sense.
