/**
 * react-native-svg, from the host. Hosts before 2.2.5 do not supply it; the
 * Floor then draws its plain station list instead of failing to load.
 */
import type * as Svg from "react-native-svg";

export type SvgModule = typeof Svg;

function load(): SvgModule | null {
  try {
    return require("react-native-svg") as SvgModule;
  } catch {
    return null;
  }
}

export const floorSvg: SvgModule | null = load();
