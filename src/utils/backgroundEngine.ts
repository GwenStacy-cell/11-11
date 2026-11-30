// Background standby keep-alive + Wake Lock manager for continuous lock-screen radio

class BackgroundEngine {
  private standbyAudio: HTMLAudioElement | null = null;
  private keepAliveCtx: AudioContext | null = null;
  private keepAliveOsc: OscillatorNode | null = null;
  private wakeLockSentinel: any = null;
  private isStandbyEnabled = false;

  get active(): boolean {
    return this.isStandbyEnabled;
  }

  /**
   * Generates a 1-second silent WAV Data URI so the browser registers active media focus
   * and maintains lock-screen MediaSession controls + keeps WebSocket/WebRTC alive longer.
   */
  private createSilentWavDataUrl(): string {
    // 8kHz mono 8-bit PCM silent WAV (8000 samples = 1.0s)
    const numSamples = 8000;
    const buffer = new ArrayBuffer(44 + numSamples);
    const view = new DataView(buffer);
    const writeStr = (off: number, str: string) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, 8000, true); // sampleRate
    view.setUint32(28, 8000, true); // byteRate
    view.setUint16(32, 1, true); // blockAlign
    view.setUint16(34, 8, true); // bitsPerSample
    writeStr(36, 'data');
    view.setUint32(40, numSamples, true);

    const bytes = new Uint8Array(buffer);
    for (let i = 44; i < bytes.length; i++) bytes[i] = 128; // 8-bit unsigned silence = 128

    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return `data:audio/wav;base64,${btoa(binary)}`;
  }

  async enableStandby(onToggleOff?: () => void): Promise<boolean> {
    if (typeof window === 'undefined') return false;
    this.isStandbyEnabled = true;

    try {
      if (!this.standbyAudio) {
        const audio = new Audio(this.createSilentWavDataUrl());
        audio.loop = true;
        audio.volume = 0.01;
        audio.setAttribute('playsinline', 'true');
        this.standbyAudio = audio;
      }
      await this.standbyAudio.play();

      if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: '11:11 Standby Live',
          artist: 'Walkie-Talkie Listening',
          album: 'Screen Lock Mode Active',
          artwork: [
            { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
            { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          ],
        });
        navigator.mediaSession.playbackState = 'playing';
        navigator.mediaSession.setActionHandler('pause', () => {
          this.disableStandby();
          onToggleOff?.();
        });
        navigator.mediaSession.setActionHandler('stop', () => {
          this.disableStandby();
          onToggleOff?.();
        });
      }
    } catch (e) {
      console.warn('[11:11] Standby audio keep-alive blocked until tap:', e);
    }

    // Request wake lock while visible so device doesn't sleep mid-conversation
    await this.requestWakeLock();
    return true;
  }

  disableStandby() {
    this.isStandbyEnabled = false;
    if (this.standbyAudio) {
      try {
        this.standbyAudio.pause();
      } catch {}
    }
    if (this.keepAliveOsc) {
      try { this.keepAliveOsc.stop(); } catch {}
      this.keepAliveOsc = null;
    }
    if (this.keepAliveCtx) {
      try { this.keepAliveCtx.close(); } catch {}
      this.keepAliveCtx = null;
    }
    this.releaseWakeLock();
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = 'none'; } catch {}
    }
  }

  async requestWakeLock() {
    try {
      const nav = navigator as any;
      if (nav.wakeLock && !this.wakeLockSentinel && document.visibilityState === 'visible') {
        this.wakeLockSentinel = await nav.wakeLock.request('screen');
        this.wakeLockSentinel.addEventListener?.('release', () => {
          this.wakeLockSentinel = null;
        });
      }
    } catch {
      // Unsupported or battery saver active
    }
  }

  releaseWakeLock() {
    if (this.wakeLockSentinel) {
      try {
        this.wakeLockSentinel.release();
      } catch {}
      this.wakeLockSentinel = null;
    }
  }
}

export const backgroundEngine = new BackgroundEngine();
