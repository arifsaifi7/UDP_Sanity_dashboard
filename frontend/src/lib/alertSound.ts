import type { AlertSoundPreset } from './types';

type ToneSegment = { freq: number; startSec: number; durSec: number; gain?: number };

function presetSegments(preset: AlertSoundPreset): ToneSegment[] {
  switch (preset) {
    case 'beep':
      return [
        { freq: 880, startSec: 0, durSec: 0.25 },
        { freq: 880, startSec: 0.35, durSec: 0.25 },
        { freq: 1100, startSec: 0.7, durSec: 0.2 },
      ];
    case 'chime':
      return [
        { freq: 523, startSec: 0, durSec: 0.35 },
        { freq: 659, startSec: 0.2, durSec: 0.35 },
        { freq: 784, startSec: 0.45, durSec: 0.45 },
        { freq: 988, startSec: 0.75, durSec: 0.35 },
      ];
    case 'siren':
      return Array.from({ length: 10 }, (_, i) => ({
        freq: i % 2 === 0 ? 520 : 780,
        startSec: i * 0.14,
        durSec: 0.13,
        gain: 1,
      }));
    case 'alarm':
    default:
      return [
        { freq: 740, startSec: 0, durSec: 0.2 },
        { freq: 520, startSec: 0.22, durSec: 0.2 },
        { freq: 740, startSec: 0.44, durSec: 0.2 },
        { freq: 520, startSec: 0.66, durSec: 0.2 },
        { freq: 880, startSec: 0.9, durSec: 0.35 },
        { freq: 660, startSec: 1.3, durSec: 0.35 },
      ];
  }
}

/** Build a loud 16-bit mono WAV (works on RDP / corporate browsers better than Web Audio alone). */
function buildWavForPreset(preset: AlertSoundPreset, masterVolume: number): ArrayBuffer {
  const sampleRate = 44100;
  const segments = presetSegments(preset);
  const endSec =
    segments.reduce((m, s) => Math.max(m, s.startSec + s.durSec), 0) + 0.05;
  const sampleCount = Math.ceil(endSec * sampleRate);
  const pcm = new Float32Array(sampleCount);

  const vol = Math.min(1, Math.max(0.1, masterVolume));

  for (const seg of segments) {
    const g = (seg.gain ?? 1) * vol * 0.95;
    const start = Math.floor(seg.startSec * sampleRate);
    const len = Math.floor(seg.durSec * sampleRate);
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx >= sampleCount) break;
      const t = i / sampleRate;
      const env =
        i < 120 ? i / 120 : i > len - 120 ? (len - i) / 120 : 1;
      pcm[idx] += Math.sin(2 * Math.PI * seg.freq * t) * g * env;
    }
  }

  // Soft clip
  for (let i = 0; i < sampleCount; i++) {
    const x = pcm[i];
    pcm[i] = Math.tanh(x);
  }

  const dataBytes = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < sampleCount; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(off, Math.floor(s * 32767), true);
    off += 2;
  }
  return buffer;
}

/** Play via HTML5 Audio — must be called from a user click for first unlock. */
async function playWavBuffer(
  wav: ArrayBuffer,
  elementVolume: number
): Promise<boolean> {
  const blob = new Blob([wav], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  audio.volume = Math.min(1, Math.max(0.1, elementVolume));

  try {
    await audio.play();
    audio.onended = () => {
      URL.revokeObjectURL(url);
      audio.src = '';
    };
    audio.onerror = () => {
      URL.revokeObjectURL(url);
    };
    setTimeout(() => URL.revokeObjectURL(url), 8000);
    return true;
  } catch {
    URL.revokeObjectURL(url);
    return false;
  }
}

let sharedCtx: AudioContext | null = null;

async function playWebAudioBoost(
  preset: AlertSoundPreset,
  volume: number
): Promise<void> {
  const AC =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext
      : null;
  if (!AC) return;
  try {
    if (!sharedCtx || sharedCtx.state === 'closed') sharedCtx = new AC();
    if (sharedCtx.state === 'suspended') await sharedCtx.resume();
    const ctx = sharedCtx;
    const t0 = ctx.currentTime + 0.05;
    const segments = presetSegments(preset);
    for (const seg of segments) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = preset === 'alarm' || preset === 'siren' ? 'square' : 'sine';
      osc.frequency.value = seg.freq;
      const peak = volume * (seg.gain ?? 1) * 0.4;
      gain.gain.setValueAtTime(0, t0 + seg.startSec);
      gain.gain.linearRampToValueAtTime(peak, t0 + seg.startSec + 0.02);
      gain.gain.linearRampToValueAtTime(0, t0 + seg.startSec + seg.durSec);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0 + seg.startSec);
      osc.stop(t0 + seg.startSec + seg.durSec + 0.05);
    }
  } catch {
    /* optional boost */
  }
}

/**
 * Play alert sound. Returns true only if the browser actually started playback
 * (HTML5 Audio `play()` succeeded).
 */
export async function playAlertSound(
  preset: AlertSoundPreset = 'alarm',
  volume = 0.45
): Promise<boolean> {
  const v = Math.min(1, Math.max(0.1, Number(volume) || 0.5));
  const wav = buildWavForPreset(preset, v);
  const ok = await playWavBuffer(wav, v);
  if (ok) {
    void playWebAudioBoost(preset, v);
  }
  return ok;
}

const lastPlayed = new Map<string, number>();

export async function playScenarioAlert(
  scenarioId: string,
  preset: AlertSoundPreset,
  volume: number,
  cooldownSec: number
): Promise<boolean> {
  const now = Date.now();
  const last = lastPlayed.get(scenarioId) || 0;
  if (now - last < cooldownSec * 1000) return false;
  const ok = await playAlertSound(preset, volume);
  if (ok) lastPlayed.set(scenarioId, now);
  return ok;
}

export function resetAlertCooldown(scenarioId?: string) {
  if (scenarioId) lastPlayed.delete(scenarioId);
  else lastPlayed.clear();
}
