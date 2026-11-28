import { describe, expect, it } from "vitest";
import { addSample, classifyTiming, emptyUsage, type ResourceTimingSample } from "./dataUsage";

function timing(overrides: Partial<ResourceTimingSample> = {}) {
  return {
    name: "https://cantare.example/api/songs", startTime: 5, initiatorType: "fetch",
    workerStart: 0, transferSize: 0, decodedBodySize: 0, ...overrides,
  } as ResourceTimingSample;
}

describe("data usage accounting", () => {
  it("keeps transfer size distinct from cached and downloaded response bodies", () => {
    const usage = emptyUsage(100);
    const report = (entry: PerformanceResourceTiming) => {
      const sample = classifyTiming(entry, "https://cantare.example", 100);
      if (sample) addSample(usage, sample);
    };
    report(timing({ transferSize: 300, decodedBodySize: 500 }));
    report(timing({ decodedBodySize: 500 }));
    report(timing({ deliveryType: "cache", transferSize: 100, decodedBodySize: 500 }));
    report(timing({ workerStart: 20, decodedBodySize: 500 }));

    expect(usage.totals.api).toMatchObject({
      requests: 3, hits: 2, transferBytes: 400, networkBody: 500, cacheBody: 1000,
    });
  });

  it("does not infer a cache hit from opaque timing and ignores samples from before reset", () => {
    const usage = emptyUsage(200);
    const opaque = classifyTiming(timing({ name: "https://cdn.example/audio.mp3" }), "https://cantare.example", 200)!;
    addSample(usage, opaque);
    addSample(usage, { category: "audio", source: "cache", bodyBytes: 100, at: 199 });
    addSample(usage, { category: "audio", source: "network", bodyBytes: 200, at: 205 });
    addSample(usage, { category: "audio", source: "cache", bodyBytes: null, at: 210 });

    expect(usage.totals.audio).toMatchObject({
      requests: 3, hits: 1, transferBytes: 0, estimatedNetworkBody: 200,
      unknownTransfer: 1, unknownSource: 1, unknownBody: 1,
    });
  });
});
