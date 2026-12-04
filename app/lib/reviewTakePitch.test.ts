import { expect, it } from "vitest";
import { midiToFrequency } from "./pitchDetection";
import { analyzeReviewTakePitch } from "./reviewTakePitch";

const sampleRate = 48_000;
const timing = { takeStartMs: 2400, sectionStartMs: 3000, sectionDurationMs: 1200 };
const tone = (midi: number, timeMs: number) => Math.sin(2 * Math.PI * midiToFrequency(midi) * timeMs / 1000);

function take(sampleAt: (timeMs: number) => number) {
  const samples = Float32Array.from({ length: sampleRate * 2 }, (_, index) => sampleAt(index * 1000 / sampleRate));
  return { sampleRate, getChannelData: () => samples };
}

it("puts sustained notes on the section clock and leaves a gap between them", async () => {
  const audio = take((ms) => {
    if (ms >= 700 && ms < 1025) return 0.1 * tone(60, ms);
    if (ms >= 1175 && ms < 1580) return 0.1 * tone(63, ms);
    return 0;
  });
  const runs = await analyzeReviewTakePitch(audio, timing);

  expect(runs).toHaveLength(2);
  expect(runs[0].every(({ midiPitch }) => Math.abs(midiPitch - 60) < 0.1)).toBe(true);
  expect(runs[1].every(({ midiPitch }) => Math.abs(midiPitch - 63) < 0.1)).toBe(true);
  expect(runs[0][0].timeMs).toBeGreaterThan(65);
  expect(runs[0][0].timeMs).toBeLessThan(150);
  expect(runs[1][0].timeMs - runs[0].at(-1)!.timeMs).toBeGreaterThan(110);
});

it("suppresses consistent accompaniment bleed when the singer stays silent", async () => {
  const accompaniment = take((ms) => 0.02 * tone(ms < 1120 ? 60 : 63, ms));
  expect(await analyzeReviewTakePitch(accompaniment, timing)).toEqual([]);
  expect(await analyzeReviewTakePitch(take(() => 0), { ...timing, takeStartMs: timing.sectionStartMs })).toEqual([]);
});

it("retains pitches just outside the section for the timing adjustment", async () => {
  const audio = take((ms) => {
    const before = ms >= 465 && ms < 585;
    const after = ms >= 1815 && ms < 1980;
    return before || after ? 0.1 * tone(60, ms) : 0;
  });
  const runs = await analyzeReviewTakePitch(audio, timing);
  expect(runs).toHaveLength(2);
  expect(runs[0].at(-1)!.timeMs).toBeLessThan(0);
  expect(runs[1][0].timeMs).toBeGreaterThanOrEqual(timing.sectionDurationMs);
});

it("keeps a louder sung pitch even when it is in a different octave from the accompaniment", async () => {
  const audio = take((ms) => 0.008 * tone(69, ms) + (ms > 660 ? 0.095 * tone(57, ms) : 0));
  const runs = await analyzeReviewTakePitch(audio, timing);
  const stable = runs.flat().filter(({ timeMs }) => timeMs > 200);
  expect(stable.length).toBeGreaterThan(20);
  expect(stable.every(({ midiPitch }) => Math.abs(midiPitch - 57) < 0.1)).toBe(true);
});
