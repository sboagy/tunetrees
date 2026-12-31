/** Numeric playback control with a shared validation and reset path for tempo and zoom. */
import { PlayerNumberField } from "@/components/player/PlayerNumberField";

const tempoPresets = [25, 50, 75, 100, 125, 150];
const zoomPresets = [
  100, 125, 150, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1500, 2000, 3000,
  4000, 5000, 7500, 10000,
];

interface AudioPercentageControlProps {
  label: "Tempo" | "Zoom";
  min: number;
  max: number;
  value: number;
  onCommit: (percent: number) => void;
}

export function AudioPercentageControl(props: AudioPercentageControlProps) {
  const id = `audio-player-${props.label.toLowerCase()}`;
  return (
    <PlayerNumberField
      id={id}
      label={props.label}
      min={props.min}
      max={props.max}
      unit="%"
      presets={props.label === "Tempo" ? tempoPresets : zoomPresets}
      value={props.value}
      onCommit={props.onCommit}
      resetValue={100}
      fit={props.label === "Zoom"}
      resetLabel={
        props.label === "Tempo"
          ? "Reset Tempo to 100%"
          : "Fit Waveform to Window"
      }
      onReset={() => {
        // Fit is an explicit choice even while a legacy zoom still displays 100 during loading.
        props.onCommit(100);
      }}
    />
  );
}
