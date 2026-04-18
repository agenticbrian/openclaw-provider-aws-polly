#!/usr/bin/env bash
# Apply AWS Transcribe STT patches to openclaw's voice-call plugin.
# Run this after every `npm update openclaw` or `openclaw update`.
set -euo pipefail

DIST=~/node_modules/openclaw/dist
RUNTIME="$DIST/runtime-entry-DcXKy9A4.js"
PLUGIN_JSON="$DIST/extensions/voice-call/openclaw.plugin.json"

echo "=== AWS Transcribe STT Patch for OpenClaw voice-call ==="
echo "Patching: $RUNTIME"
echo "Patching: $PLUGIN_JSON"

# Backup originals
cp "$RUNTIME" "$RUNTIME.bak.pre-aws-transcribe"
cp "$PLUGIN_JSON" "$PLUGIN_JSON.bak.pre-aws-transcribe"

# Patch 1: Expand sttProvider enum in zod schema
sed -i 's/sttProvider: zod_exports.z.enum(\["openai-realtime"\])/sttProvider: zod_exports.z.enum(["openai-realtime", "aws-transcribe"])/' "$RUNTIME"
echo "  [1/4] sttProvider enum expanded"

# Patch 2: Add provider→sttProvider mapping in normalizeVoiceCallConfig
python3 <<'PYEOF'
path = '$RUNTIME'
code = open(path).read()
old = 'function normalizeVoiceCallConfig(config) {\n\tconst defaults = cloneDefaultVoiceCallConfig();\n\treturn {\n\t\t...defaults,\n\t\t...config,'
new = '''function normalizeVoiceCallConfig(config) {
\tconst defaults = cloneDefaultVoiceCallConfig();
\tif (config.streaming) {
\t\tconst s = config.streaming;
\t\tif (s.provider && !s.sttProvider) s.sttProvider = s.provider;
\t\tif (s.providers) {
\t\t\tconst p = s.providers[s.sttProvider] || s.providers[Object.keys(s.providers)[0]] || {};
\t\t\tif (p.silenceDurationMs && !s.silenceDurationMs) s.silenceDurationMs = p.silenceDurationMs;
\t\t\tif (p.vadThreshold !== undefined && s.vadThreshold === undefined) s.vadThreshold = p.vadThreshold;
\t\t}
\t}
\treturn {
\t\t...defaults,
\t\t...config,'''
if old in code:
    code = code.replace(old, new)
    open(path, 'w').write(code)
    print("  [2/4] normalizeVoiceCallConfig patched")
else:
    print("  [2/4] WARN: normalize patch target not found (may already be applied or source changed)")
PYEOF

# Patch 3: Replace initializeMediaStreaming to support aws-transcribe
python3 <<'PYEOF'
path = '$RUNTIME'
code = open(path).read()
old = '''initializeMediaStreaming() {
\t\tconst streaming = this.config.streaming;
\t\tconst apiKey = streaming.openaiApiKey ?? process.env.OPENAI_API_KEY;
\t\tif (!apiKey) {
\t\t\tconsole.warn("[voice-call] Streaming enabled but no OpenAI API key found");
\t\t\treturn;
\t\t}
\t\tthis.mediaStreamHandler = new MediaStreamHandler({
\t\t\tsttProvider: new OpenAIRealtimeSTTProvider({
\t\t\t\tapiKey,
\t\t\t\tmodel: streaming.sttModel,
\t\t\t\tsilenceDurationMs: streaming.silenceDurationMs,
\t\t\t\tvadThreshold: streaming.vadThreshold
\t\t\t}),'''
new = '''async initializeMediaStreaming() {
\t\tconst streaming = this.config.streaming;
\t\tlet sttProvider;
\t\tif (streaming.sttProvider === "aws-transcribe") {
\t\t\ttry {
\t\t\t\tconst mod = await import("/home/spark01/openclaw-provider-aws-polly/transcribe-stt.js");
\t\t\t\tsttProvider = new mod.AWSTranscribeSTTProvider({
\t\t\t\t\tregion: process.env.AWS_DEFAULT_REGION || "us-east-1",
\t\t\t\t\tlanguageCode: "en-US",
\t\t\t\t\tsilenceDurationMs: streaming.silenceDurationMs,
\t\t\t\t});
\t\t\t\tconsole.log("[voice-call] Using AWS Transcribe STT provider");
\t\t\t} catch (err) {
\t\t\t\tconsole.error("[voice-call] Failed to load AWS Transcribe:", err);
\t\t\t\treturn;
\t\t\t}
\t\t} else {
\t\t\tconst apiKey = streaming.openaiApiKey ?? process.env.OPENAI_API_KEY;
\t\t\tif (!apiKey) {
\t\t\t\tconsole.warn("[voice-call] Streaming enabled but no OpenAI API key found");
\t\t\t\treturn;
\t\t\t}
\t\t\tsttProvider = new OpenAIRealtimeSTTProvider({
\t\t\t\tapiKey,
\t\t\t\tmodel: streaming.sttModel,
\t\t\t\tsilenceDurationMs: streaming.silenceDurationMs,
\t\t\t\tvadThreshold: streaming.vadThreshold,
\t\t\t});
\t\t}
\t\tthis.mediaStreamHandler = new MediaStreamHandler({
\t\t\tsttProvider,'''
if old in code:
    code = code.replace(old, new)
    open(path, 'w').write(code)
    print("  [3/4] initializeMediaStreaming patched")
else:
    if 'aws-transcribe' in code and 'AWSTranscribeSTTProvider' in code:
        print("  [3/4] SKIP: patch already applied")
    else:
        print("  [3/4] WARN: initializeMediaStreaming patch target not found (source may have changed)")
PYEOF

# Patch 4: Update plugin.json schema
python3 <<'PYEOF'
import json
p = '$PLUGIN_JSON'
d = json.load(open(p))
d['configSchema']['properties']['streaming'] = {
    'type': 'object',
    'additionalProperties': False,
    'properties': {
        'enabled': {'type': 'boolean'},
        'provider': {'type': 'string'},
        'streamPath': {'type': 'string'},
        'preStartTimeoutMs': {'type': 'integer', 'minimum': 1},
        'maxPendingConnections': {'type': 'integer', 'minimum': 1},
        'maxPendingConnectionsPerIp': {'type': 'integer', 'minimum': 1},
        'maxConnections': {'type': 'integer', 'minimum': 1},
        'providers': {'type': 'object'}
    }
}
json.dump(d, open(p, 'w'), indent=2)
print("  [4/4] openclaw.plugin.json schema updated")
PYEOF

# Verify
node -e "import('file://$RUNTIME').then(() => console.log('Module loads OK')).catch(e => console.error('ERROR:', e.message))"
echo ""
echo "=== Patch complete. Restart gateway: openclaw gateway restart ==="
