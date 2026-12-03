import React from "react";
import { Image, View, type ColorValue, type ImageStyle, type ViewStyle } from "react-native";
import { approvedProviderAsset } from "./factory-provider-assets.shared";

export function ProviderMark({
  provider,
  color,
  size = 14,
}: {
  provider: string | undefined;
  color: ColorValue;
  size?: number;
}) {
  const asset = approvedProviderAsset(provider);
  if (asset) {
    const style: ImageStyle = { width: size, height: size };
    return (
      <Image
        accessible={false}
        accessibilityElementsHidden
        accessibilityIgnoresInvertColors
        importantForAccessibility="no-hide-descendants"
        source={{ uri: asset.assetUri }}
        style={style}
        testID={`factory-provider-mark-${asset.vendor}`}
      />
    );
  }

  const frame: ViewStyle = {
    width: size,
    height: size,
    alignItems: "center",
    justifyContent: "center",
  };
  const outline: ViewStyle = {
    width: Math.max(8, size - 4),
    height: Math.max(8, size - 4),
    borderWidth: 1,
    borderColor: color,
  };
  const core: ViewStyle = {
    position: "absolute",
    width: 2,
    height: 2,
    backgroundColor: color,
  };
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={frame}
      testID="factory-provider-mark-generic"
    >
      <View style={outline} />
      <View style={core} />
    </View>
  );
}
