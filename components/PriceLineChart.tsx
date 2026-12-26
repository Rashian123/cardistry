import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SeriesPoint } from '@/lib/stats';

type Props = {
  points: SeriesPoint[];
  height?: number;
  color: string;
  gridColor: string;
  textColor: string;
  formatValue: (value: number) => string;
};

function formatDate(t: number): string {
  const d = new Date(t);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Lightweight line chart built with plain Views (rotated segments between
 * points) so it works on every build without react-native-svg. Used for the
 * card price history and the collection value series.
 */
export default function PriceLineChart({ points, height = 150, color, gridColor, textColor, formatValue }: Props) {
  const [width, setWidth] = useState(0);

  const sorted = [...points].sort((a, b) => a.t - b.t);
  const t0 = sorted[0]?.t ?? 0;
  const t1 = sorted[sorted.length - 1]?.t ?? 1;
  let vMin = Math.min(...sorted.map((p) => p.v));
  let vMax = Math.max(...sorted.map((p) => p.v));
  if (vMin === vMax) {
    vMin -= 1;
    vMax += 1;
  }

  const x = (t: number) => (t1 === t0 ? width / 2 : ((t - t0) / (t1 - t0)) * width);
  const y = (v: number) => height - ((v - vMin) / (vMax - vMin)) * height;

  const segments: React.ReactNode[] = [];
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    const x1 = x(a.t);
    const y1 = y(a.v);
    const x2 = x(b.t);
    const y2 = y(b.v);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1) continue;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    segments.push(
      <View
        key={`seg-${i}`}
        style={[
          styles.segment,
          {
            left: x1 + dx / 2,
            top: y1 + dy / 2,
            width: len,
            marginLeft: -len / 2,
            marginTop: -1,
            backgroundColor: color,
            transform: [{ rotate: `${angle}deg` }],
          },
        ]}
      />
    );
  }

  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const dot = (p: SeriesPoint, big: boolean) => {
    const size = big ? 10 : 7;
    return (
      <View
        key={`dot-${p.t}`}
        style={[
          styles.dot,
          big && styles.dotBig,
          { left: x(p.t) - size / 2, top: y(p.v) - size / 2, backgroundColor: color },
        ]}
      />
    );
  };

  if (sorted.length === 0) return null;

  return (
    <View style={{ height: height + 30 }}>
      <View style={[styles.plot, { height, width }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {width > 0 ? (
          <>
            <View style={[styles.grid, { top: height * 0.25, backgroundColor: gridColor }]} />
            <View style={[styles.grid, { top: height * 0.5, backgroundColor: gridColor }]} />
            <View style={[styles.grid, { top: height * 0.75, backgroundColor: gridColor }]} />
            {segments}
            {sorted.length === 1 ? dot(sorted[0], true) : (
              <>
                {dot(first, false)}
                {dot(last, true)}
              </>
            )}
            <Text style={[styles.axisLabel, { top: 0, color: textColor }]} numberOfLines={1}>
              {formatValue(vMax)}
            </Text>
            <Text style={[styles.axisLabel, { bottom: 0, color: textColor }]} numberOfLines={1}>
              {formatValue(vMin)}
            </Text>
          </>
        ) : null}
      </View>
      <View style={styles.axisRow}>
        <Text style={[styles.axisText, { color: textColor }]}>{formatDate(t0)}</Text>
        <Text style={[styles.axisText, { color: textColor }]}>{formatDate(t1)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  plot: { position: 'relative', overflow: 'hidden' },
  grid: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth },
  segment: { position: 'absolute', height: 2, borderRadius: 1 },
  dot: { position: 'absolute', borderRadius: 4 },
  dotBig: { borderWidth: 2, borderColor: '#fff' },
  axisLabel: { position: 'absolute', right: 0, fontSize: 10, fontWeight: '600' },
  axisRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 },
  axisText: { fontSize: 10, fontWeight: '600' },
});