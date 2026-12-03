import { useState } from "react";
import { Pressable, View, type PressableProps } from "react-native";

export function WikiControl({
  platform,
  color,
  style,
  onFocus,
  onBlur,
  keyboardFocusOnly = false,
  ...props
}: PressableProps & {
  platform: "ios" | "android" | "web";
  color: string;
  keyboardFocusOnly?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      {...props}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      style={(state) => [
        typeof style === "function" ? style(state) : style,
        focused && (platform !== "web" || !keyboardFocusOnly)
          ? platform === "web"
            ? { outlineStyle: "solid", outlineWidth: 2, outlineOffset: 2, outlineColor: color }
            : { borderWidth: 2, borderColor: color }
          : null,
      ]}
    />
  );
}

/** Shared native line geometry keeps document icons independent from web-only assets. */
export function WikiDocumentIcon({
  recipe,
  color,
  size = 16,
}: {
  recipe: boolean;
  color: string;
  size?: number;
}) {
  const scale = size / 16;
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: 18 * scale }}
    >
      <View
        style={{
          position: "absolute",
          left: 3 * scale,
          top: 2 * scale,
          width: 11 * scale,
          height: 14 * scale,
          borderRadius: 2,
          borderWidth: 1,
          borderColor: color,
        }}
      />
      {recipe ? (
        <View
          style={{
            position: "absolute",
            left: 6 * scale,
            top: 6 * scale,
            width: 4 * scale,
            height: 7 * scale,
            borderWidth: 1,
            borderColor: color,
            transform: [{ rotate: "-35deg" }],
          }}
        />
      ) : (
        <>
          <View
            style={{
              position: "absolute",
              left: 6 * scale,
              top: 0,
              width: 5 * scale,
              height: 4 * scale,
              borderRadius: 1,
              borderWidth: 1,
              borderColor: color,
            }}
          />
          {[7, 10, 13].map((top) => (
            <View
              key={top}
              style={{
                position: "absolute",
                left: 6 * scale,
                top: top * scale,
                width: 5 * scale,
                height: 1,
                backgroundColor: color,
              }}
            />
          ))}
        </>
      )}
    </View>
  );
}
