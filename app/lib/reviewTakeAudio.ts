const TARGET_PEAK = 0.85;
const NEAR_SILENCE_PEAK = 0.001;
const MAX_GAIN = 64;

interface ReviewTakeAudio {
  blob: Blob;
  quiet: boolean;
  audio?: AudioBuffer;
}

export async function prepareReviewTake(blob: Blob): Promise<ReviewTakeAudio> {
  if (typeof OfflineAudioContext === "undefined") return { blob, quiet: false };

  try {
    const decoder = new OfflineAudioContext(1, 1, 48000);
    const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
    const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
    let peak = 0;
    for (const samples of channels) {
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    }

    if (peak < NEAR_SILENCE_PEAK) return { blob, quiet: true };
    if (peak >= TARGET_PEAK) return { blob, quiet: false, audio };
    const gain = Math.min(MAX_GAIN, TARGET_PEAK / peak);
    return { blob: encodeWav(audio, channels, gain), quiet: false, audio };
  } catch {
    // An unsupported decoder or recording format can still play as recorded.
    return { blob, quiet: false };
  }
}

function encodeWav(audio: AudioBuffer, channels: Float32Array[], gain: number): Blob {
  const bytesPerFrame = channels.length * 2;
  const dataSize = audio.length * bytesPerFrame;
  const buffer = new ArrayBuffer(44 + dataSize);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const ascii = new TextEncoder();
  bytes.set(ascii.encode("RIFF"), 0);
  view.setUint32(4, buffer.byteLength - 8, true);
  bytes.set(ascii.encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // Linear PCM.
  view.setUint16(22, channels.length, true);
  view.setUint32(24, audio.sampleRate, true);
  view.setUint32(28, audio.sampleRate * bytesPerFrame, true);
  view.setUint16(32, bytesPerFrame, true);
  view.setUint16(34, 16, true);
  bytes.set(ascii.encode("data"), 36);
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let frame = 0; frame < audio.length; frame++) {
    for (const samples of channels) {
      view.setInt16(offset, Math.round(samples[frame] * gain * 32767), true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}
