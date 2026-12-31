/** Native percentage menus share the editable fields' commit and reset behavior. */
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it } from "vitest";
import { AudioPercentageControl } from "@/components/audio/AudioPercentageControl";

afterEach(cleanup);

it.each([
  ["Tempo", 150, 83, 75],
  ["Zoom", 10000, 675, 700],
] as const)(
  "keeps %s editable and checks custom values in the menu",
  (label, max, typed, preset) => {
    const [value, commit] = createSignal(100);
    render(() => (
      <AudioPercentageControl
        label={label}
        min={label === "Tempo" ? 25 : 100}
        max={max}
        value={value()}
        onCommit={commit}
      />
    ));
    const input = screen.getByRole<HTMLInputElement>("spinbutton");
    const menu = screen.getByRole("combobox", {
      name: `${label} presets`,
    });
    if (!(menu instanceof HTMLSelectElement))
      throw new Error("Expected a native menu");
    fireEvent.change(input, { target: { value: String(typed) } });
    expect(menu.value).toBe(String(typed));
    expect(menu.selectedOptions[0].textContent).toBe(`${typed}%`);
    fireEvent.change(menu, { target: { value: String(preset) } });
    expect(value()).toBe(preset);
    expect(input.valueAsNumber).toBe(preset);
    expect(menu.value).toBe(String(preset));
    fireEvent.click(screen.getByRole("button"));
    expect(input.valueAsNumber).toBe(100);
    expect(menu.value).toBe("100");
  }
);
