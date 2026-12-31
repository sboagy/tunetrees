/** Cancellable Web Audio lead-in for recording playback and metered rhythm practice. */
import {
  createSyntheticClickBuffer,
  msToSeconds,
  waitForMilliseconds,
} from "./audio-helpers";
import {
  createCountInBuffers,
  getCountInPulseIndices,
} from "./playback-helpers";

interface CountInOptions {
  signal: AbortSignal;
  signature: { numerator: number; denominator: number };
  measures: number;
  tempoQpm: number;
  onPulse: (pulse: number) => void;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

export async function playCountIn(
  context: AudioContext,
  options: CountInOptions
) {
  const {
    signal,
    signature,
    measures,
    tempoQpm,
    onPulse,
    wait = waitForMilliseconds,
  } = options;
  if (signal.aborted || measures <= 0) return;
  const buffers = createCountInBuffers((entry) =>
    createSyntheticClickBuffer(context, entry)
  );
  if (!buffers) return;
  const total = signature.numerator * measures;
  const accents = getCountInPulseIndices(signature, total);
  const interval =
    (60_000 / Math.max(1, tempoQpm)) * (4 / signature.denominator);
  const start = context.currentTime;
  // Keep only one indicator timer live. If a frame is delayed, skip any
  // missed beats instead of flashing old numbers or delaying playback.
  async function showPulse(pulse: number): Promise<void> {
    if (signal.aborted || pulse > total) return;
    onPulse(pulse);
    const remaining = pulse * interval - (context.currentTime - start) * 1000;
    await wait(Math.max(0, Math.min(interval, remaining)), signal);
    const elapsed = (context.currentTime - start) * 1000;
    return showPulse(Math.max(pulse + 1, Math.floor(elapsed / interval) + 1));
  }

  // Schedule against the audio clock so rendering a pulse cannot delay a click.
  const sources: AudioBufferSourceNode[] = [];
  const silence = () => {
    for (const source of sources) source.stop();
  };
  signal.addEventListener("abort", silence, { once: true });
  try {
    for (let index = 0; index < total; index++) {
      const accent = accents.has(index % signature.numerator);
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = accent ? buffers.primaryBuffer : buffers.secondaryBuffer;
      gain.gain.value = accent ? 1 : 0.75;
      source.connect(gain);
      gain.connect(context.destination);
      source.start(start + msToSeconds(index * interval));
      sources.push(source);
    }
    await showPulse(1);
  } catch (error) {
    silence();
    throw error;
  } finally {
    signal.removeEventListener("abort", silence);
  }
}
