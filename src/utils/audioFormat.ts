/**
 * Binary audio format detection & safe PCM-to-WAV encapsulation.
 * Never blindly wraps arbitrary bytes as WAV — inspects actual magic headers first.
 */

export type DetectedAudioFormat = 'wav' | 'mp3' | 'ogg' | 'flac' | 'm4a' | 'pcm' | 'unknown';

export interface WavHeaderInfo {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
  audioFormat: number;
}

export interface AudioInspectionResult {
  format: DetectedAudioFormat;
  mimeType: string;
  wavInfo?: WavHeaderInfo;
}

export interface PcmParams {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  if (bytes.byteLength < start + length) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

export function isWavHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    readAscii(bytes, 8, 4) === 'WAVE'
  );
}

export function parseWavHeader(bytes: Uint8Array): WavHeaderInfo | null {
  if (!isWavHeader(bytes) || bytes.byteLength < 36) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 'fmt ' && chunkSize >= 16 && offset + 8 + 16 <= bytes.byteLength) {
      return {
        audioFormat: view.getUint16(offset + 8, true),
        numChannels: view.getUint16(offset + 10, true),
        sampleRate: view.getUint32(offset + 12, true),
        bitsPerSample: view.getUint16(offset + 22, true),
      };
    }
    const nextOffset = offset + 8 + chunkSize + (chunkSize & 1);
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  return null;
}

export function isMp3Header(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 3) return false;
  // ID3v2 tag
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  // MPEG frame sync (11 set bits) with valid layer (not 00) and version (not 01)
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    const versionBits = (bytes[1] >> 3) & 0x03;
    const layerBits = (bytes[1] >> 1) & 0x03;
    return versionBits !== 0x01 && layerBits !== 0x00;
  }
  return false;
}

export function isOggHeader(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && readAscii(bytes, 0, 4) === 'OggS';
}

export function isFlacHeader(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && readAscii(bytes, 0, 4) === 'fLaC';
}

export function isMp4AudioHeader(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 12 && readAscii(bytes, 4, 4) === 'ftyp';
}

export function parsePcmParamsFromMimeType(mimeType?: string): PcmParams {
  const raw = mimeType ?? '';
  const rateMatch = raw.match(/rate=(\d+)/i);
  const rawRate = rateMatch ? Number(rateMatch[1]) : 24000;
  const sampleRate =
    Number.isFinite(rawRate) && rawRate >= 8000 && rawRate <= 96000 ? rawRate : 24000;

  const chanMatch = raw.match(/channels=(\d+)/i);
  const rawChannels = chanMatch ? Number(chanMatch[1]) : 1;
  const numChannels =
    Number.isFinite(rawChannels) && rawChannels >= 1 && rawChannels <= 2 ? rawChannels : 1;

  let bitsPerSample = 16;
  const bitsMatch = raw.match(/bits(?:_per_sample)?=(\d+)/i);
  if (bitsMatch) {
    const parsedBits = Number(bitsMatch[1]);
    if ([8, 16, 24, 32].includes(parsedBits)) bitsPerSample = parsedBits;
  } else if (/l8\b/i.test(raw)) {
    bitsPerSample = 8;
  } else if (/l24\b/i.test(raw)) {
    bitsPerSample = 24;
  } else if (/l32\b|f32\b/i.test(raw)) {
    bitsPerSample = 32;
  }

  return {sampleRate, numChannels, bitsPerSample};
}

export function inspectAudioMagicBytes(
  bytes: Uint8Array,
  declaredMimeType?: string,
): AudioInspectionResult {
  if (isWavHeader(bytes)) {
    return {
      format: 'wav',
      mimeType: 'audio/wav',
      wavInfo: parseWavHeader(bytes) ?? undefined,
    };
  }
  if (isMp3Header(bytes)) {
    return {format: 'mp3', mimeType: 'audio/mpeg'};
  }
  if (isOggHeader(bytes)) {
    return {format: 'ogg', mimeType: 'audio/ogg'};
  }
  if (isFlacHeader(bytes)) {
    return {format: 'flac', mimeType: 'audio/flac'};
  }
  if (isMp4AudioHeader(bytes)) {
    return {format: 'm4a', mimeType: 'audio/mp4'};
  }

  const lowerMime = (declaredMimeType ?? '').toLowerCase();
  if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) {
    return {format: 'mp3', mimeType: 'audio/mpeg'};
  }
  if (lowerMime.includes('ogg')) {
    return {format: 'ogg', mimeType: 'audio/ogg'};
  }
  if (lowerMime.includes('flac')) {
    return {format: 'flac', mimeType: 'audio/flac'};
  }
  if (lowerMime.includes('mp4') || lowerMime.includes('aac') || lowerMime.includes('m4a')) {
    return {format: 'm4a', mimeType: 'audio/mp4'};
  }
  if (lowerMime.includes('pcm') || lowerMime.includes('audio/l')) {
    return {format: 'pcm', mimeType: lowerMime || 'audio/L16'};
  }

  return {format: 'unknown', mimeType: lowerMime || 'application/octet-stream'};
}

export function pcmToWavBlob(
  pcmBytes: Uint8Array,
  params: Partial<PcmParams> = {},
): Blob {
  const sampleRate = params.sampleRate ?? 24000;
  const numChannels = params.numChannels ?? 1;
  const bitsPerSample = params.bitsPerSample ?? 16;

  const dataSize = pcmBytes.byteLength;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  new Uint8Array(buffer, 44).set(pcmBytes);
  return new Blob([buffer], {type: 'audio/wav'});
}

/**
 * Converts decoded raw bytes + optional MIME type into a playback-safe Blob.
 * Preserves real container headers (WAV/MP3/OGG/FLAC/M4A); wraps only PCM bytes into WAV.
 */
export function buildValidatedAudioBlob(bytes: Uint8Array, declaredMimeType?: string): Blob {
  if (bytes.byteLength === 0) {
    throw new Error('音频数据为空，无法播放');
  }

  const inspection = inspectAudioMagicBytes(bytes, declaredMimeType);
  const blobPart = bytes as unknown as BlobPart;

  if (
    inspection.format === 'wav' ||
    inspection.format === 'mp3' ||
    inspection.format === 'ogg' ||
    inspection.format === 'flac' ||
    inspection.format === 'm4a'
  ) {
    return new Blob([blobPart], {type: inspection.mimeType});
  }

  if (inspection.format === 'unknown' && !declaredMimeType) {
    console.warn(
      `[清韵音频] 响应缺少 MIME 类型且无法识别容器文件头（${bytes.byteLength} B），按默认 24kHz 16-bit 单声道 PCM 封装为 WAV。`,
    );
  }

  const pcmParams = parsePcmParamsFromMimeType(declaredMimeType);
  return pcmToWavBlob(bytes, pcmParams);
}
