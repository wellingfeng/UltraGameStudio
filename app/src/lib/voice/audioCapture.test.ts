import { describe, expect, it } from 'vitest';
import {
  base64Pcm16ToFloat32,
  base64ToUint8Array,
  computeRms,
  concatPcm16,
  encodeWavPcm16,
  float32ToPcm16,
  int16ToBase64,
  mapGetUserMediaError,
  resampleLinear,
  uint8ToBase64,
} from './audioCapture';

describe('audioCapture pure helpers', () => {
  it('resamples linearly from 48kHz to 16kHz', () => {
    const input = new Float32Array(4800).fill(0.5);
    const out = resampleLinear(input, 48000, 16000);
    expect(out.length).toBe(1600);
    expect(out[10]).toBeCloseTo(0.5, 5);
    expect(resampleLinear(input, 16000, 16000)).toHaveLength(4800);
  });

  it('clamps float32 to int16 range', () => {
    const pcm = float32ToPcm16(new Float32Array([-2, -1, -0.5, 0, 0.5, 1, 2]));
    expect(pcm[0]).toBe(-32768);
    expect(pcm[1]).toBe(-32768);
    expect(pcm[3]).toBe(0);
    expect(pcm[5]).toBe(32767);
    expect(pcm[6]).toBe(32767);
  });

  it('writes a valid 44-byte RIFF/WAVE PCM16 mono header', () => {
    const pcm = new Int16Array([0, 1000, -1000, 32767]);
    const wav = encodeWavPcm16(pcm, 16000);
    expect(wav.length).toBe(44 + 8);
    const view = new DataView(wav.buffer);
    const ascii = (start: number, len: number) =>
      String.fromCharCode(...wav.subarray(start, start + len));
    expect(ascii(0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 8);
    expect(ascii(8, 4)).toBe('WAVE');
    expect(ascii(12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(36, 4)).toBe('data');
    expect(view.getInt16(46, true)).toBe(1000);
    expect(view.getInt16(48, true)).toBe(-1000);
  });

  it('round-trips base64 PCM16 without stack overflow on large buffers', () => {
    const pcm = new Int16Array(100_000).map((_, i) => (i % 2000) - 1000);
    const b64 = int16ToBase64(pcm);
    const floats = base64Pcm16ToFloat32(b64);
    expect(floats.length).toBe(pcm.length);
    expect(floats[1234]).toBeCloseTo(pcm[1234] / 32768, 5);
    const bytes = uint8ToBase64(new Uint8Array(200_000).fill(65));
    expect(base64ToUint8Array(`data:audio/wav;base64,${bytes}`).length).toBe(200_000);
  });

  it('concatenates pcm chunks and maps capture errors', () => {
    const merged = concatPcm16([new Int16Array([1, 2]), new Int16Array([3])], 3);
    expect(Array.from(merged)).toEqual([1, 2, 3]);
    expect(computeRms(new Float32Array([1, -1]))).toBeCloseTo(1);
    expect(mapGetUserMediaError({ name: 'NotAllowedError' }).code).toBe('permission-denied');
    expect(mapGetUserMediaError({ name: 'NotFoundError' }).code).toBe('no-device');
    expect(mapGetUserMediaError({ name: 'NotReadableError' }).code).toBe('device-busy');
  });
});
