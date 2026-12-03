import React from "react";

type PrimitiveProps = {
  accessibilityLabel?: string;
  accessibilityLiveRegion?: string;
  accessibilityRole?: string;
  children?: React.ReactNode;
  contentContainerStyle?: unknown;
  disabled?: boolean;
  keyboardShouldPersistTaps?: unknown;
  multiline?: boolean;
  onChangeText?: (value: string) => void;
  onPress?: () => void;
  placeholderTextColor?: string;
  selectable?: boolean;
  style?: unknown;
  testID?: string;
};

function primitive(tag: "button" | "div" | "span") {
  return function Primitive({
    accessibilityLabel,
    accessibilityLiveRegion: _accessibilityLiveRegion,
    accessibilityRole,
    children,
    contentContainerStyle: _contentContainerStyle,
    disabled,
    keyboardShouldPersistTaps: _keyboardShouldPersistTaps,
    onPress,
    selectable: _selectable,
    style: _style,
    testID,
    ...props
  }: PrimitiveProps) {
    return React.createElement(
      tag,
      {
        ...props,
        "aria-label": accessibilityLabel,
        "data-testid": testID,
        disabled,
        onClick: disabled ? undefined : onPress,
        role: accessibilityRole,
      },
      children,
    );
  };
}

export const Pressable = primitive("button");
export const ScrollView = primitive("div");
export const Text = primitive("span");
export const View = primitive("div");

/** The plugin's overlay primitive. It renders its children in a portal. */
export function Modal({ children, visible }: { children?: React.ReactNode; visible?: boolean }) {
  if (visible === false) return null;
  return React.createElement("div", { "data-testid": "modal", role: "dialog" }, children);
}

export function TextInput({
  accessibilityLabel,
  accessibilityLiveRegion: _accessibilityLiveRegion,
  accessibilityRole: _accessibilityRole,
  contentContainerStyle: _contentContainerStyle,
  disabled,
  keyboardShouldPersistTaps: _keyboardShouldPersistTaps,
  multiline,
  onChangeText,
  placeholderTextColor: _placeholderTextColor,
  selectable: _selectable,
  style: _style,
  testID,
  ...props
}: PrimitiveProps) {
  return React.createElement(multiline ? "textarea" : "input", {
    ...props,
    "aria-label": accessibilityLabel,
    "data-testid": testID,
    disabled,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChangeText?.(event.target.value),
  });
}
