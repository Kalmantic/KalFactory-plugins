export interface FloorHeroMetric {
  kicker: string;
  value: string;
  unit: string;
  ratio: number;
  caption: string;
}

export interface FloorStat {
  id: string;
  value: string;
  label: string;
}

export function progressPercent(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return 0;
  }
  if (ratio >= 1) {
    return 100;
  }
  return Math.round(ratio * 100);
}
