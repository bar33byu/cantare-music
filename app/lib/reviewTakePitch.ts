import { detectPitchYin, frequencyToMidi } from "./pitchDetection";

export interface ReviewPitchPoint {
  timeMs: number;
  midiPitch: number;
}

export const MAX_REVIEW_TAKE_OFFSET_MS = 500;
export const REVIEW_TAKE_OFFSET_STEP_MS = 10;

const ANALYSIS_SAMPLE_RATE = 12_000;
const FRAME_MS = 64;
const STEP_MS = 25;
const MIN_RUN_FRAMES = 3;
const MIN_RMS = 0.0015;

function rms(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

export async function analyzeReviewTakePitch(
  audio: Pick<AudioBuffer, "sampleRate" | "getChannelData">,
  timing: { takeStartMs: number; sectionStartMs: number; sectionDurationMs: number },
  signal?: AbortSignal
): Promise<ReviewPitchPoint[][]> {
  // A lower sample rate keeps YIN practical on mobile. Average neighboring
  // samples before decimation to reduce aliasing.
  const input = audio.getChannelData(0);
  const stride = Math.max(1, Math.round(audio.sampleRate / ANALYSIS_SAMPLE_RATE));
  const sampleRate = audio.sampleRate / stride;
  const samples = new Float32Array(Math.floor(input.length / stride));
  for (let index = 0; index < samples.length; index++) {
    let sum = 0;
    for (let offset = 0; offset < stride; offset++) sum += input[index * stride + offset];
    samples[index] = sum / stride;
  }

  const frameLength = Math.round(sampleRate * FRAME_MS / 1000);
  const step = Math.max(1, Math.round(sampleRate * STEP_MS / 1000));
  const timeInSection = (frameStart: number) =>
    timing.takeStartMs - timing.sectionStartMs + (frameStart + frameLength / 2) * 1000 / sampleRate;

  const leadInLevels: number[] = [];
  for (let start = 0; start + frameLength <= samples.length && timeInSection(start) < -120; start += step) {
    leadInLevels.push(rms(samples.subarray(start, start + frameLength)));
  }
  // When available, the lead-in gives us a sample of what the mic hears before
  // the singer enters. This gate reduces bleed but cannot identify the singer.
  leadInLevels.sort((a, b) => a - b);
  const background = leadInLevels.length >= 6 ? leadInLevels[Math.floor(leadInLevels.length * 0.8)] : 0;
  const minRms = Math.max(MIN_RMS, background * 1.65);
  const runs: ReviewPitchPoint[][] = [];
  let run: ReviewPitchPoint[] = [];
  let frames = 0;

  for (let start = 0; start + frameLength <= samples.length; start += step) {
    const timeMs = timeInSection(start);
    // Keep the samples that can move into the chart when its offset changes.
    if (timeMs < -MAX_REVIEW_TAKE_OFFSET_MS) continue;
    if (timeMs >= timing.sectionDurationMs + MAX_REVIEW_TAKE_OFFSET_MS) break;
    if (++frames % 16 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (signal?.aborted) return [];
    const detection = detectPitchYin(samples.subarray(start, start + frameLength), sampleRate, {
      minFrequencyHz: 52,
      maxFrequencyHz: 1000,
      minRms,
      minConfidence: 0.86,
    });
    if (!detection) {
      if (run.length >= MIN_RUN_FRAMES) runs.push(run);
      run = [];
      continue;
    }

    // Keep the detected pitch in its actual octave. The MIDI is only used
    // later for display, so a wrong note cannot bias the detector.
    const midiPitch = frequencyToMidi(detection.frequencyHz);
    if (run.length && Math.abs(midiPitch - run[run.length - 1].midiPitch) > 1.25) {
      if (run.length >= MIN_RUN_FRAMES) runs.push(run);
      run = [];
    }
    run.push({ timeMs, midiPitch });
  }
  if (run.length >= MIN_RUN_FRAMES) runs.push(run);
  return runs;
}
