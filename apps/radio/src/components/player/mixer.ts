/**
 * Level control for the player's audio elements.
 *
 * IOS SAFARI TREATS HTMLMediaElement.volume AS READ-ONLY. It always reads 1 and
 * assigning to it does nothing at all: no error, no effect. That is not a bug to
 * work around later, it is Apple's stated position that output level belongs to
 * the hardware buttons (MDN browser-compat-data issue 13554, and Apple's own
 * iOS-Specific Considerations note). Two things in this player depend on being
 * able to move a level: ducking the music under a DJ talkover, and a volume
 * slider. Both are therefore dead on every iPhone if they are built on
 * element.volume, and the failure is silent: the talkover plays at full level over
 * undicked music and the slider does nothing.
 *
 * So the level path is a Web Audio GainNode per element, with element.volume as
 * the fallback only where a probe proves it is settable. A GainNode also gives
 * ramps, which element.volume cannot do without a timer, and a duck that steps
 * rather than ramps is audible as a click.
 *
 * The cost is the cross-origin trap. An element routed through
 * createMediaElementSource must pass a CORS check or the graph outputs SILENCE
 * rather than an error, so the elements carry crossOrigin="anonymous" and the
 * bucket must send Access-Control-Allow-Origin. Locally the media route is
 * same-origin, so development never exercises that; production does, which is why
 * bucket CORS is configured before the s3 driver is switched on rather than after.
 */

export const MIN_GAIN = 0.0001;

/** Assigning to volume on iOS is a no-op that leaves it reading 1. */
export function elementVolumeSettable(): boolean {
  try {
    const probe = document.createElement("audio");
    probe.volume = 0.42;
    return Math.abs(probe.volume - 0.42) < 0.01;
  } catch {
    return false;
  }
}

type AudioContextCtor = typeof AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export class Mixer {
  private ctx: AudioContext | null = null;
  private readonly gains = new Map<HTMLAudioElement, GainNode>();
  private readonly levels = new Map<HTMLAudioElement, number>();
  private readonly elementVolume = elementVolumeSettable();
  private graphFailed = false;

  /**
   * Build the graph inside the tune-in gesture. An AudioContext created outside a
   * user gesture starts suspended on every browser that enforces autoplay policy,
   * and a suspended context on an element that is playing is exactly the silent
   * failure this class exists to avoid.
   */
  async arm(elements: HTMLAudioElement[]): Promise<void> {
    if (!this.ctx && !this.graphFailed) {
      const Ctor = audioContextCtor();
      if (!Ctor) this.graphFailed = true;
      else {
        try {
          this.ctx = new Ctor();
        } catch {
          this.graphFailed = true;
        }
      }
    }
    if (!this.ctx) return;
    if (this.ctx.state === "suspended") {
      await this.ctx.resume().catch(() => undefined);
    }
    // Only route audio through a context that is actually running. A suspended
    // context on a playing element is silence with no error anywhere, so a browser
    // that refused to resume keeps element-only playback and loses ducking instead.
    if (this.ctx.state !== "running") {
      this.graphFailed = true;
      return;
    }
    for (const el of elements) this.attach(el);
  }

  private attach(el: HTMLAudioElement): void {
    if (!this.ctx || this.gains.has(el)) return;
    try {
      // One source node per element for the lifetime of the element: calling this
      // twice on the same element throws, and there is no way to undo it.
      const source = this.ctx.createMediaElementSource(el);
      const gain = this.ctx.createGain();
      gain.gain.value = this.levels.get(el) ?? 1;
      source.connect(gain).connect(this.ctx.destination);
      this.gains.set(el, gain);
    } catch {
      this.graphFailed = true;
    }
  }

  /** True when a level can actually be moved, by either path. */
  get canControlLevel(): boolean {
    return this.gains.size > 0 || this.elementVolume;
  }

  /** True when ducking will ramp rather than step. */
  get hasGraph(): boolean {
    return this.gains.size > 0;
  }

  setLevel(el: HTMLAudioElement, level: number, rampMs = 0): void {
    const value = Math.min(1, Math.max(0, level));
    this.levels.set(el, value);

    const gain = this.gains.get(el);
    if (gain && this.ctx) {
      const now = this.ctx.currentTime;
      // setTargetAtTime rather than a linear ramp: a music bed dropping to the duck
      // level over an exponential approach is what a broadcast compressor does, and
      // it does not click when a second duck arrives mid-ramp.
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(Math.max(MIN_GAIN, gain.gain.value), now);
      if (rampMs > 0) gain.gain.setTargetAtTime(Math.max(MIN_GAIN, value), now, rampMs / 3000);
      else gain.gain.setValueAtTime(Math.max(MIN_GAIN, value), now);
      return;
    }

    if (this.elementVolume) el.volume = value;
  }

  close(): void {
    this.gains.clear();
    this.levels.clear();
    this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
