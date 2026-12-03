interface RadioKeyEvent {
  key: string;
  repeat: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

/** RN-Web's PressResponder handles Space only for button roles. Capture both
 * radio activation keys before it schedules a second Enter press on keyup. */
export function webRadioKeyboardProps(
  platform: "ios" | "android" | "web",
  disabled: boolean,
  onActivate: () => void,
  checked: boolean,
): {
  onKeyDownCapture?: (event: RadioKeyEvent) => void;
  "aria-checked"?: boolean;
  "aria-disabled"?: boolean;
} {
  if (platform !== "web") return {};
  return {
    "aria-checked": checked,
    "aria-disabled": disabled,
    onKeyDownCapture(event) {
      if (event.key !== " " && event.key !== "Spacebar" && event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      if (!disabled && !event.repeat) onActivate();
    },
  };
}
