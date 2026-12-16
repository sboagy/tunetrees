/** Numeric playback control with a shared validation and reset path for tempo and zoom. */
import { PlayerNumberField } from "@/components/player/PlayerNumberField";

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
