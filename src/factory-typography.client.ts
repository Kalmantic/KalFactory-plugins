import type { PluginTheme } from "@openkals/plugin";
import type { TextStyle } from "react-native";

export interface FactoryTypography {
  readonly ui: TextStyle;
  readonly data: TextStyle;
  readonly display: TextStyle;
  readonly scale: number;
  size(authoredSize: number): number;
}

/** Keeps old hosts on their readable platform defaults while current hosts expose semantic roles. */
export function factoryTypography(theme: PluginTheme): FactoryTypography {
  const contract = theme.typography;
  if (!contract) {
    return {
      ui: {},
      data: {},
      display: {},
      scale: 1,
      size: (authoredSize) => authoredSize,
    };
  }

  const scale = contract.baseSize / 14;
  return {
    ui: { fontFamily: contract.uiFamily, fontSize: contract.baseSize },
    data: { fontFamily: contract.dataFamily, fontSize: contract.baseSize },
    display: { fontFamily: contract.displayFamily, fontSize: contract.baseSize },
    scale,
    size: (authoredSize) => authoredSize * scale,
  };
}
