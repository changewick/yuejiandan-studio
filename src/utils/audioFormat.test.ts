import {describe, expect, it} from 'bun:test';
import {
  buildAudioCacheKey,
  CACHE_SCHEMA_VERSION,
  clearAudioCache,
  getCachedAudio,
  isCurrentSchemaKey,
  onAudioCacheCleared,
} from './audioCache';
import {
  buildValidatedAudioBlob,
  inspectAudioMagicBytes,
  isFlacHeader,
  isMp3Header,
  isOggHeader,
  isWavHeader,
  parsePcmParamsFromMimeType,
  parseWavHeader,
  pcmToWavBlob,
} from './audioFormat';

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    out[i] = str.charCodeAt(i);
  }
  return out;
}

describe('audioFormat magic byte detection & WAV encapsulation', () => {
  it('detects and parses RIFF/WAVE header accurately without double-wrapping', async () => {
    const rawPcm = new Uint8Array(64).fill(0x11);
    const wavBlob = pcmToWavBlob(rawPcm, {
      sampleRate: 22050,
      numChannels: 2,
      bitsPerSample: 16,
    });
    const wavBytes = new Uint8Array(await wavBlob.arrayBuffer());

    expect(isWavHeader(wavBytes)).toBe(true);
    const info = parseWavHeader(wavBytes);
    expect(info).toEqual({
      audioFormat: 1,
      numChannels: 2,
      sampleRate: 22050,
      bitsPerSample: 16,
    });

    const passthrough = buildValidatedAudioBlob(wavBytes, 'audio/L16;rate=16000');
    expect(passthrough.type).toBe('audio/wav');
    expect(passthrough.size).toBe(wavBytes.byteLength);
  });

  it('detects MP3 (ID3 & sync frame), OGG, and FLAC magic headers', () => {
    const id3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00]);
    const mpegSync = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
    const ogg = asciiBytes('OggS\x00\x02');
    const flac = asciiBytes('fLaC\x00\x00\x00\x22');

    expect(isMp3Header(id3)).toBe(true);
    expect(isMp3Header(mpegSync)).toBe(true);
    expect(isOggHeader(ogg)).toBe(true);
    expect(isFlacHeader(flac)).toBe(true);

    expect(inspectAudioMagicBytes(id3).mimeType).toBe('audio/mpeg');
    expect(inspectAudioMagicBytes(ogg).mimeType).toBe('audio/ogg');
    expect(inspectAudioMagicBytes(flac).mimeType).toBe('audio/flac');

    const mp3Blob = buildValidatedAudioBlob(id3, undefined);
    expect(mp3Blob.type).toBe('audio/mpeg');
    expect(mp3Blob.size).toBe(id3.byteLength);
  });

  it('parses PCM sample rate, channels, and bit depth from MIME type', async () => {
    expect(parsePcmParamsFromMimeType('audio/L24;rate=48000;channels=2')).toEqual({
      sampleRate: 48000,
      numChannels: 2,
      bitsPerSample: 24,
    });
    expect(parsePcmParamsFromMimeType(undefined)).toEqual({
      sampleRate: 24000,
      numChannels: 1,
      bitsPerSample: 16,
    });

    const pcm = new Uint8Array(128).fill(0x22);
    const wrapped = buildValidatedAudioBlob(pcm, 'audio/L16;rate=16000;channels=1');
    expect(wrapped.type).toBe('audio/wav');
    expect(wrapped.size).toBe(44 + pcm.byteLength);

    const parsed = parseWavHeader(new Uint8Array(await wrapped.arrayBuffer()));
    expect(parsed?.sampleRate).toBe(16000);
    expect(parsed?.numChannels).toBe(1);
    expect(parsed?.bitsPerSample).toBe(16);
  });
});

describe('audioCache v2 key isolation, schema invalidation & clear notification', () => {
  it('separates keys by version, scriptMode, provider, model, language, and emotion', () => {
    const base = {
      engine: 'gemini:gemini-3.8-flash-lite-tts',
      provider: 'gemini',
      model: 'gemini-3.8-flash-lite-tts',
      voiceId: 'Leda',
      language: 'zh-CN',
      emotion: '温柔自然',
      scriptMode: true,
      outputFormat: 'wav',
      rate: 1.0,
      pitch: 0,
      text: '（轻笑）你好世界。',
    };

    const k1 = buildAudioCacheKey(base);
    expect(k1.startsWith(`${CACHE_SCHEMA_VERSION}|`)).toBe(true);
    expect(isCurrentSchemaKey(k1)).toBe(true);
    expect(isCurrentSchemaKey('v1|legacy-key')).toBe(false);
    expect(buildAudioCacheKey({...base, scriptMode: false})).not.toBe(k1);
    expect(buildAudioCacheKey({...base, provider: 'pc-backend'})).not.toBe(k1);
    expect(buildAudioCacheKey({...base, model: 'gemini-2.5-flash-preview-tts'})).not.toBe(k1);
    expect(buildAudioCacheKey({...base, language: 'yue'})).not.toBe(k1);
    expect(buildAudioCacheKey({...base, emotion: '低沉冷静'})).not.toBe(k1);
    expect(buildAudioCacheKey({...base, voiceId: 'Zephyr'})).not.toBe(k1);
  });

  it('invalidates non-v2 cache keys immediately and notifies L1 listeners on clearAudioCache()', async () => {
    const staleHit = await getCachedAudio('v1|gemini|Leda|1.00|0|deadbeef');
    expect(staleHit).toBeNull();

    let notifiedCount = 0;
    const unsubscribe = onAudioCacheCleared(() => {
      notifiedCount += 1;
    });
    await clearAudioCache();
    expect(notifiedCount).toBe(1);
    unsubscribe();
    await clearAudioCache();
    expect(notifiedCount).toBe(1);
  });
});
