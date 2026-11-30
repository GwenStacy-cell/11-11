import type { VoiceFilter } from '../types';

const TARGET_SAMPLE_RATE = 12000;
const CHUNK_SAMPLES = 4800; // 400ms at 12kHz (~9.6 KB raw)

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToInt16(b64: string): Int16Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

/**
 * AudioEngine — handles PTT beeps, WebRTC live streams, real-time PCM cloud fallback,
 * recorded voice playback, and mobile Web Audio unlocking.
 */
class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private currentVolume = 0.9;
  private unlocked = false;

  // Live WebRTC stream playback
  private liveAudio: HTMLAudioElement | null = null;
  private liveSourceNode: MediaStreamAudioSourceNode | null = null;

  // Live PCM capture state (sender)
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private captureProcessor: ScriptProcessorNode | null = null;
  private captureMuteGain: GainNode | null = null;
  private pcmAccum: number[] = [];
  private onPcmChunkCb: ((b64: string) => void) | null = null;

  // Live PCM playback state (receiver jitter buffer)
  private nextPlayTime = 0;
  private activeChunkNodes: Set<AudioBufferSourceNode> = new Set();

  // ── AudioContext Bootstrap & Unlock ───────────────────────────────────────

  private getCtx(): AudioContext {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.currentVolume;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlockAudio() {
    try {
      const ctx = this.getCtx();
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      if (!this.unlocked) {
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
        this.unlocked = true;
      }
    } catch {}
  }

  private getDest(): AudioNode {
    this.getCtx();
    return this.masterGain ?? this.ctx!.destination;
  }

  // ── Volume ────────────────────────────────────────────────────────────────

  setIncomingVolume(v: number) {
    this.currentVolume = Math.max(0, Math.min(1, v));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.currentVolume, this.ctx.currentTime);
    }
    if (this.liveAudio) {
      this.liveAudio.volume = this.currentVolume;
    }
  }

  getIncomingVolume() { return this.currentVolume; }

  // ── Beeps ─────────────────────────────────────────────────────────────────

  playPttStart() {
    try {
      const ctx = this.getCtx();
      const dest = this.getDest();
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1600, t);
      osc.frequency.exponentialRampToValueAtTime(2400, t + 0.05);
      g.gain.setValueAtTime(0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
      osc.connect(g);
      g.connect(dest);
      osc.start(t);
      osc.stop(t + 0.09);
      this._staticBurst(0.05, 0.08);
    } catch {}
  }

  playRogerBeep() {
    try {
      const ctx = this.getCtx();
      const dest = this.getDest();
      const t = ctx.currentTime;
      [[1200, 0], [800, 0.1]].forEach(([freq, offset]) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t + offset);
        g.gain.setValueAtTime(0.15, t + offset);
        g.gain.exponentialRampToValueAtTime(0.001, t + offset + 0.09);
        osc.connect(g);
        g.connect(dest);
        osc.start(t + offset);
        osc.stop(t + offset + 0.1);
      });
      setTimeout(() => this._staticBurst(0.12, 0.12), 190);
    } catch {}
  }

  playPokeSound() {
    try {
      const ctx = this.getCtx();
      const dest = this.getDest();
      const t = ctx.currentTime;
      [0, 0.08].forEach((off, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(i === 0 ? 880 : 1100, t + off);
        g.gain.setValueAtTime(0.15, t + off);
        g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.08);
        osc.connect(g);
        g.connect(dest);
        osc.start(t + off);
        osc.stop(t + off + 0.1);
      });
    } catch {}
  }

  private _staticBurst(duration = 0.15, volume = 0.15) {
    try {
      const ctx = this.getCtx();
      const dest = this.getDest();
      const sr = ctx.sampleRate;
      const len = Math.round(sr * duration);
      const buf = ctx.createBuffer(1, len, sr);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1800;
      bp.Q.value = 1.2;
      const g = ctx.createGain();
      const t = ctx.currentTime;
      g.gain.setValueAtTime(volume, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + duration);
      src.connect(bp);
      bp.connect(g);
      g.connect(dest);
      src.start(t);
    } catch {}
  }

  // ── Live Stream (Real-Time WebRTC Audio from Friend) ─────────────────────

  playLiveStream(stream: MediaStream, onStart?: () => void) {
    this.stopLiveStream(false); // Stop previous without extra roger beep

    try {
      const ctx = this.getCtx();
      const dest = this.getDest();

      const srcNode = ctx.createMediaStreamSource(stream);
      this.liveSourceNode = srcNode;
      srcNode.connect(dest);

      // HTMLAudioElement ensures audio hardware output routes on iOS Safari
      const audio = new Audio();
      audio.srcObject = stream;
      audio.volume = 0.001;
      audio.muted = false;
      audio.setAttribute('playsinline', 'true');
      this.liveAudio = audio;

      audio.play().catch(() => {
        if (this.liveAudio) {
          this.liveAudio.volume = this.currentVolume;
        }
      });

      this.playPttStart();
      setTimeout(() => this._staticBurst(0.1, 0.1), 70);
      onStart?.();
    } catch {
      try {
        const audio = new Audio();
        audio.srcObject = stream;
        audio.volume = this.currentVolume;
        audio.setAttribute('playsinline', 'true');
        this.liveAudio = audio;
        audio.play().catch(() => {});
      } catch {}
      onStart?.();
    }
  }

  stopLiveStream(playBeep = true, onEnd?: () => void) {
    if (this.liveSourceNode) {
      try { this.liveSourceNode.disconnect(); } catch {}
      this.liveSourceNode = null;
    }
    if (this.liveAudio) {
      try {
        this.liveAudio.pause();
        this.liveAudio.srcObject = null;
      } catch {}
      this.liveAudio = null;
    }
    this.stopPcmPlayback();
    if (playBeep) {
      this.playRogerBeep();
    }
    onEnd?.();
  }

  // ── Real-Time PCM Capture & Playback (Universal WSS Walkie Stream) ───────

  startPcmCapture(stream: MediaStream, onChunk: (base64Int16: string) => void) {
    this.stopPcmCapture();
    try {
      const ctx = this.getCtx();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0; // Keep local speakers silent so mic never feeds back

      this.captureSource = source;
      this.captureProcessor = processor;
      this.captureMuteGain = muteGain;
      this.pcmAccum = [];
      this.onPcmChunkCb = onChunk;

      const inputRate = ctx.sampleRate || 48000;
      const step = inputRate / TARGET_SAMPLE_RATE;

      processor.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        // Linear downsample to 12kHz Int16
        for (let pos = 0; pos < input.length; pos += step) {
          const idx = Math.floor(pos);
          const s = Math.max(-1, Math.min(1, input[idx]));
          this.pcmAccum.push(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767));
        }

        while (this.pcmAccum.length >= CHUNK_SAMPLES) {
          const slice = this.pcmAccum.splice(0, CHUNK_SAMPLES);
          const int16 = new Int16Array(slice);
          const b64 = uint8ToBase64(new Uint8Array(int16.buffer));
          this.onPcmChunkCb?.(b64);
        }
      };

      source.connect(processor);
      processor.connect(muteGain);
      muteGain.connect(ctx.destination);
    } catch (e) {
      console.warn('[11:11] PCM capture init warning:', e);
    }
  }

  stopPcmCapture() {
    // Flush trailing samples (>= 400 samples ~ 33ms)
    if (this.pcmAccum.length >= 400 && this.onPcmChunkCb) {
      const int16 = new Int16Array(this.pcmAccum);
      const b64 = uint8ToBase64(new Uint8Array(int16.buffer));
      this.onPcmChunkCb(b64);
    }
    this.pcmAccum = [];
    this.onPcmChunkCb = null;

    if (this.captureProcessor) {
      try {
        this.captureProcessor.onaudioprocess = null;
        this.captureProcessor.disconnect();
      } catch {}
      this.captureProcessor = null;
    }
    if (this.captureSource) {
      try { this.captureSource.disconnect(); } catch {}
      this.captureSource = null;
    }
    if (this.captureMuteGain) {
      try { this.captureMuteGain.disconnect(); } catch {}
      this.captureMuteGain = null;
    }
  }

  playPcmChunk(base64Int16: string) {
    try {
      const ctx = this.getCtx();
      const dest = this.getDest();
      const int16 = base64ToInt16(base64Int16);
      if (int16.length === 0) return;

      const audioBuf = ctx.createBuffer(1, int16.length, TARGET_SAMPLE_RATE);
      const ch = audioBuf.getChannelData(0);
      for (let i = 0; i < int16.length; i++) {
        ch[i] = int16[i] / 32768;
      }

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(dest);

      const now = ctx.currentTime;
      if (this.nextPlayTime < now) {
        this.nextPlayTime = now + 0.06; // Tiny jitter buffer lead
      }

      const startAt = this.nextPlayTime;
      this.nextPlayTime = startAt + audioBuf.duration;
      this.activeChunkNodes.add(src);
      src.onended = () => {
        this.activeChunkNodes.delete(src);
      };
      src.start(startAt);
    } catch {}
  }

  stopPcmPlayback() {
    this.activeChunkNodes.forEach((node) => {
      try { node.stop(); } catch {}
    });
    this.activeChunkNodes.clear();
    this.nextPlayTime = 0;
  }

  // ── Recorded Voice Playback ───────────────────────────────────────────────

  async playRecordedVoice(
    audioDataUrl: string,
    filter: VoiceFilter = 'crisp',
    onStart?: () => void,
    onEnd?: () => void
  ) {
    this.playPttStart();
    setTimeout(() => this._staticBurst(0.1, 0.12), 70);

    try {
      const ctx = this.getCtx();
      const dest = this.getDest();

      const res = await fetch(audioDataUrl);
      const arrayBuf = await res.arrayBuffer();
      const audioBuf = await ctx.decodeAudioData(arrayBuf);

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;

      let chain: AudioNode = src;

      if (filter === 'classic-walkie') {
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1800;
        bp.Q.value = 1.2;
        src.connect(bp);
        chain = bp;
      } else if (filter === 'megaphone') {
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 2400;
        bp.Q.value = 3.0;
        src.connect(bp);
        chain = bp;
      } else if (filter === 'deep-radio') {
        const ls = ctx.createBiquadFilter();
        ls.type = 'lowshelf';
        ls.frequency.value = 350;
        ls.gain.value = 8;
        src.connect(ls);
        chain = ls;
      }

      chain.connect(dest);

      src.onended = () => {
        this.playRogerBeep();
        onEnd?.();
      };

      setTimeout(() => {
        onStart?.();
        sourceStart(src);
      }, 160);
    } catch {
      try {
        const audio = new Audio(audioDataUrl);
        audio.volume = this.currentVolume;
        setTimeout(() => {
          onStart?.();
          audio.play().catch(() => {});
        }, 160);
        audio.onended = () => { this.playRogerBeep(); onEnd?.(); };
        audio.onerror = () => { this.playRogerBeep(); onEnd?.(); };
      } catch {
        this.playRogerBeep();
        onEnd?.();
      }
    }
  }

  playSoundboard(type: 'siren' | 'roger' | 'alert' | 'wakeup') {
    if (type === 'roger') {
      this.playRogerBeep();
      return;
    }
    try {
      const ctx = this.getCtx();
      const dest = this.getDest();
      const t = ctx.currentTime;

      if (type === 'siren') {
        for (let i = 0; i < 6; i++) {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          const phase = i * 0.18;
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(600 + (i % 2 === 0 ? 0 : 400), t + phase);
          g.gain.setValueAtTime(0.15, t + phase);
          g.gain.exponentialRampToValueAtTime(0.001, t + phase + 0.16);
          osc.connect(g);
          g.connect(dest);
          osc.start(t + phase);
          osc.stop(t + phase + 0.18);
        }
      } else if (type === 'alert') {
        [0, 0.15, 0.3].forEach((off) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.value = 1046.5;
          g.gain.setValueAtTime(0.2, t + off);
          g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.1);
          osc.connect(g);
          g.connect(dest);
          osc.start(t + off);
          osc.stop(t + off + 0.12);
        });
      } else if (type === 'wakeup') {
        [400, 500, 650, 800, 1000].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'square';
          osc.frequency.value = freq;
          g.gain.setValueAtTime(0.12, t + i * 0.08);
          g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.08 + 0.1);
          osc.connect(g);
          g.connect(dest);
          osc.start(t + i * 0.08);
          osc.stop(t + i * 0.08 + 0.12);
        });
      }
    } catch {}
  }
}

function sourceStart(src: AudioBufferSourceNode) {
  src.start(0);
}

export const audioEngine = new AudioEngine();
