import { expect, test } from "vitest";
import { webRadioKeyboardProps } from "./factory-radio-keyboard.client";

test.each(["ios", "android"] as const)("%s retains native keyboard ownership", (platform) => {
  expect(
    webRadioKeyboardProps(
      platform,
      false,
      () => {
        throw new Error("Native event must not activate a web choice");
      },
      false,
    ),
  ).toEqual({});
});

test.each([" ", "Spacebar", "Enter"])(
  "%s activates once and prevents the RN-Web keyup path",
  (key) => {
    let selected = 0;
    let prevented = 0;
    let stopped = 0;
    const props = webRadioKeyboardProps(
      "web",
      false,
      () => {
        selected += 1;
      },
      false,
    );
    props.onKeyDownCapture!({
      key,
      repeat: false,
      preventDefault: () => {
        prevented += 1;
      },
      stopPropagation: () => {
        stopped += 1;
      },
    });
    expect({ selected, prevented, stopped }).toEqual({ selected: 1, prevented: 1, stopped: 1 });
  },
);

test.each([
  { disabled: true, repeat: false },
  { disabled: false, repeat: true },
])("blocks activation for $disabled disabled / $repeat repeated input", ({ disabled, repeat }) => {
  let selected = 0;
  let prevented = 0;
  let stopped = 0;
  const props = webRadioKeyboardProps(
    "web",
    disabled,
    () => {
      selected += 1;
    },
    false,
  );
  props.onKeyDownCapture!({
    key: " ",
    repeat,
    preventDefault: () => {
      prevented += 1;
    },
    stopPropagation: () => {
      stopped += 1;
    },
  });
  expect({ selected, prevented, stopped }).toEqual({ selected: 0, prevented: 1, stopped: 1 });
});

test("leaves Tab traversal to the browser", () => {
  const props = webRadioKeyboardProps(
    "web",
    false,
    () => {
      throw new Error("Tab must not select");
    },
    false,
  );
  props.onKeyDownCapture!({
    key: "Tab",
    repeat: false,
    preventDefault: () => {
      throw new Error("Tab must not be prevented");
    },
    stopPropagation: () => {
      throw new Error("Tab must propagate");
    },
  });
});
