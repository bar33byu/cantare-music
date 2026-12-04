import { useMemo } from "react";
import type { MidiSegmentAnswerKey } from "../lib/midiGuidedTapPractice";
import type { ReviewPitchPoint } from "../lib/reviewTakePitch";
import { midiNoteName } from "../lib/vocalExercise";

const WIDTH = 600;
const HEIGHT = 120;

export function MelodicPitchComparison({ notes, runs, durationMs, offsetMs, activeTimeMs }: {
  notes: MidiSegmentAnswerKey["notes"];
  runs: ReviewPitchPoint[][];
  durationMs: number;
  offsetMs: number;
  activeTimeMs?: number;
}) {
  const x = (ms: number) => WIDTH * ms / durationMs;
  const { low, high } = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const { midiPitch } of notes) {
      min = Math.min(min, midiPitch);
      max = Math.max(max, midiPitch);
    }
    for (const run of runs) {
      for (const { midiPitch } of run) {
        min = Math.min(min, midiPitch);
        max = Math.max(max, midiPitch);
      }
    }
    const padding = Math.max(1, (4 - (max - min)) / 2);
    return { low: min - padding, high: max + padding };
  }, [notes, runs]);
  const y = (pitch: number) => (high - pitch) / (high - low) * HEIGHT;
  const pitchTicks = [Math.floor(high), Math.round((low + high) / 2), Math.ceil(low)];
  const showCursor = activeTimeMs !== undefined && activeTimeMs >= 0 && activeTimeMs <= durationMs;

  return (
    <figure className="space-y-2" aria-label="MIDI and recorded pitch comparison">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium text-slate-700">
        <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-1.5 w-4 rounded bg-indigo-600" />MIDI</span>
        <span className="flex items-center gap-1.5"><span aria-hidden="true" className="h-0.5 w-4 bg-teal-700" />Detected pitch</span>
      </div>
      <div className="grid grid-cols-[2rem_minmax(0,1fr)] gap-1">
        <div aria-hidden="true" className="relative h-28 text-xs text-slate-600 sm:h-36">
          {pitchTicks.map((pitch) => (
            <span key={pitch} className="absolute right-0 -translate-y-1/2" style={{ top: y(pitch) / HEIGHT * 100 + "%" }}>
              {midiNoteName(pitch)}
            </span>
          ))}
        </div>
        <svg
          role="img"
          aria-label="MIDI notes and detected pitches on the same pitch and time scales"
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          className="h-28 w-full overflow-hidden rounded-lg border border-indigo-200 bg-white sm:h-36"
        >
          {pitchTicks.map((pitch) => (
            <line key={pitch} x2={WIDTH} y1={y(pitch)} y2={y(pitch)} stroke="#e2e8f0" vectorEffect="non-scaling-stroke" />
          ))}
          {[0.25, 0.5, 0.75].map((fraction) => (
            <line key={fraction} x1={WIDTH * fraction} x2={WIDTH * fraction} y2={HEIGHT} stroke="#e2e8f0" vectorEffect="non-scaling-stroke" />
          ))}
          {notes.map((note) => {
            const start = x(note.segmentLocalStartTimeSeconds * 1000);
            const end = x((note.segmentLocalStartTimeSeconds + note.effectiveDurationSeconds) * 1000);
            return (
              <rect key={note.sourceWholeSongNoteIndex} x={start} y={y(note.midiPitch) - 3} width={Math.max(1, end - start)} height={6} rx={2} fill="#4f46e5">
                <title>{note.pitchName}</title>
              </rect>
            );
          })}
          <g transform={`translate(${x(offsetMs)} 0)`}>
            {runs.map((run) => (
              <polyline
                key={run[0].timeMs}
                data-testid="review-take-pitch-trace"
                points={run.map(({ timeMs, midiPitch }) => `${x(timeMs).toFixed(2)},${y(midiPitch).toFixed(2)}`).join(" ")}
                vectorEffect="non-scaling-stroke"
                fill="none"
                stroke="#0f766e"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </g>
          {showCursor && (
            <line data-testid="review-take-pitch-playhead" x1={x(activeTimeMs)} x2={x(activeTimeMs)} y2={HEIGHT} stroke="#475569" vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        <div className="col-start-2 flex justify-between text-xs text-slate-600">
          <span>0 s</span>
          <span>{Number((durationMs / 2000).toFixed(1))} s</span>
          <span>{Number((durationMs / 1000).toFixed(1))} s</span>
        </div>
      </div>
      <figcaption className="text-xs text-slate-600">Gaps mark unclear pitch. Accompaniment picked up by the mic can appear in the trace.</figcaption>
    </figure>
  );
}
