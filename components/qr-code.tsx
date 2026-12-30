import { create } from "qrcode";
import { useMemo } from "react";
import Svg, { Path, Rect } from "react-native-svg";

const MARGIN = 4;

/** Noir sur blanc avec marge, pour rester lisible par tous les appareils photo. */
export function QrCode({ value, size }: { value: string; size: number }) {
  const { path, width } = useMemo(() => {
    const { modules } = create(value, { errorCorrectionLevel: "M" });
    let path = "";
    for (let row = 0; row < modules.size; row++) {
      for (let column = 0; column < modules.size; column++) {
        if (modules.get(row, column)) path += `M${column + MARGIN} ${row + MARGIN}h1v1h-1z`;
      }
    }
    return { path, width: modules.size + 2 * MARGIN };
  }, [value]);

  return (
    <Svg width={size} height={size} viewBox={`0 0 ${width} ${width}`} accessibilityLabel="QR code d’invitation">
      <Rect width={width} height={width} fill="#FFFFFF" />
      <Path d={path} fill="#000000" />
    </Svg>
  );
}
