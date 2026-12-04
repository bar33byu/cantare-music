import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prepareReviewTake } from "./reviewTakeAudio";

beforeEach(() => vi.stubGlobal("Blob", NodeBlob));
afterEach(() => vi.unstubAllGlobals());

function mockDecode(...channels: number[][]) {
  vi.stubGlobal("OfflineAudioContext", class {
    async decodeAudioData() {
      return {
        numberOfChannels: channels.length,
        length: channels[0].length,
        sampleRate: 48000,
        getChannelData: (index: number) => new Float32Array(channels[index]),
      };
    }
  });
}

it("boosts the whole take with one gain while preserving channels, length and headroom", async () => {
  mockDecode([0.02, -0.01], [0.005, 0]);
  const original = new Blob(["recorded audio"], { type: "audio/webm" });
  const { blob, quiet, audio } = await prepareReviewTake(original);
  const view = new DataView(await blob.arrayBuffer());

  expect(quiet).toBe(false);
  expect(audio?.getChannelData(0)[0]).toBeCloseTo(0.02);
  expect(blob.type).toBe("audio/wav");
  expect(view.getUint16(22, true)).toBe(2);
  expect(view.getUint32(24, true)).toBe(48000);
  expect(view.getUint32(40, true)).toBe(8);
  expect(view.getInt16(44, true) / 32767).toBeCloseTo(0.85);
  expect(view.getInt16(46, true) / 32767).toBeCloseTo(0.2125);
  expect(view.getInt16(48, true) / 32767).toBeCloseTo(-0.425);
});

it("limits amplification for very quiet takes and identifies near silence", async () => {
  const original = new Blob(["recorded audio"]);
  mockDecode([0.002]);
  const boosted = await prepareReviewTake(original);
  const view = new DataView(await boosted.blob.arrayBuffer());
  expect(view.getInt16(44, true) / 32767).toBeCloseTo(0.128);

  mockDecode([0, -0.0001]);
  expect(await prepareReviewTake(original)).toEqual({ blob: original, quiet: true });
});

it("preserves a loud take and falls back to the original when decoding fails", async () => {
  const original = new Blob(["recorded audio"]);
  mockDecode([0.95]);
  expect(await prepareReviewTake(original)).toMatchObject({ blob: original, quiet: false });

  vi.stubGlobal("OfflineAudioContext", class {
    async decodeAudioData() { throw new Error("Unsupported audio format"); }
  });
  expect(await prepareReviewTake(original)).toEqual({ blob: original, quiet: false });
});
