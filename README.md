# openclaw-provider-aws-voice

AWS Polly TTS + Transcribe STT providers for [OpenClaw](https://openclaw.ai) — complete AWS voice stack.

## Features

### TTS (Amazon Polly)
- **Neural voices** — natural-sounding speech (20+ English voices)
- **Generative voices** — context-aware, most natural (11 English voices, newest engine)
- **Telephony support** — PCM output for voice-call plugin (Twilio/Telnyx/Plivo)
- **SSML support** — automatic detection of `<speak>` tags
- **Voice listing** — enumerate available voices by engine and language

### STT (Amazon Transcribe Streaming)
- **Real-time streaming** — HTTP/2 bidirectional streaming transcription
- **mu-law decoding** — automatic conversion from Twilio's mu-law to PCM for Transcribe
- **Speech detection** — infers speech start/stop from transcription activity
- **Partial results** — streams interim transcripts for low-latency feedback
- **Silence handling** — configurable silence duration threshold with auto-finalization
- **Auto-reconnect** — exponential backoff reconnection on stream failures

### Shared
- **AWS credential chain** — uses environment variables, profiles, or explicit keys
- **Free tier friendly** — Polly 5M chars/month, Transcribe has free tier too

## Installation

```bash
openclaw plugins install -l /path/to/openclaw-provider-aws-polly
```

## Configuration

In `openclaw.json`:

```json5
{
  plugins: {
    entries: {
      "aws-polly": {
        enabled: true
      }
    }
  },
  messages: {
    tts: {
      provider: "polly",
      providers: {
        polly: {
          region: "us-east-1",        // AWS region (default: us-east-1)
          voiceId: "Matthew",          // Polly voice ID (default: Matthew)
          engine: "neural",            // standard | neural | generative (default: neural)
          // Optional — omit to use default AWS credential chain (env vars, profiles, IAM roles)
          // accessKeyId: "AKIA...",
          // secretAccessKey: "...",
        }
      }
    }
  }
}
```

For voice calls specifically (overrides core TTS for telephony):

```json5
{
  plugins: {
    entries: {
      "voice-call": {
        config: {
          tts: {
            provider: "polly",
            providers: {
              polly: {
                region: "us-east-1",
                voiceId: "Matthew",
                engine: "neural"
              }
            }
          }
        }
      }
    }
  }
}
```

## AWS Credentials

The provider uses the standard AWS SDK credential chain. Any of these work:

1. **Environment variables**: `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY`
2. **AWS profile**: `AWS_PROFILE` or default profile in `~/.aws/credentials`
3. **IAM role**: Automatic on EC2/Lambda
4. **Explicit config**: `accessKeyId` + `secretAccessKey` in provider config

## Voices

### Neural (recommended)
Matthew, Joanna, Amy, Brian, Ivy, Kendra, Kimberly, Salli, Stephen, Ruth, Gregory, Danielle, Aria, Olivia, Liam, Laura, Arthur, Ayanda, Takumi, Vicki

### Generative (newest, most natural)
Matthew, Joanna, Amy, Gregory, Ivy, Kendra, Kimberly, Salli, Stephen, Ruth, Danielle

### List available voices
```bash
aws polly describe-voices --engine neural --language-code en-US --query 'Voices[].{Id:Id,Gender:Gender}' --output table
```

## Audio Formats

| Context | Format | Sample Rate |
|---------|--------|-------------|
| Voice notes | OGG Vorbis | 24 kHz |
| Audio files | MP3 | 24 kHz |
| Telephony (Twilio) | PCM (16-bit signed LE) | 16 kHz |

## Cost

- **Neural**: $4.00 per 1M characters
- **Standard**: $1.00 per 1M characters
- **Free tier**: 5M characters/month for 12 months (neural), 1M/month (standard)

At typical voice-agent usage (~500 chars per response, 50 responses/day):
~750K chars/month → **within free tier** for the first year, ~$3/month after.

## License

MIT
