/** Pure, deliberately non-semantic motion measurements for the sound-source engine. */
export interface MotionFrameMetrics {
  upper: number;
  lower: number;
  speed: number;
  /** Positive means upward screen movement. Zero also means insufficient evidence. */
  vertical: number;
  verticalConfidence: number;
}

const clamp = (n: number, low = 0, high = 1) => Math.min(high, Math.max(low, n));

/** Convert a small canvas readback to linear-weighted, normalized luma. */
export function motionLuminance(rgba: Uint8ClampedArray): Float32Array {
  const result = new Float32Array(Math.floor(rgba.length / 4));
  for (let p = 0; p < result.length; p++) {
    const i = p * 4;
    result[p] = (rgba[i] * 0.2126 + rgba[i + 1] * 0.7152 + rgba[i + 2] * 0.0722) / 255;
  }
  return result;
}

/**
 * Compare actual adjacent samples. Region energy uses absolute frame differences
 * after a small compression-noise gate. It is NOT normalized to the clip maximum:
 * a still image stays silent. `speed` is a visual activity proxy, not physical speed.
 *
 * Sparse 7×7 block matching searches ±4 rows and ±3 columns. Textured blocks must
 * improve on the no-displacement match and beat non-neighbouring alternatives.
 * This conservatively rejects flat fields, ambiguous stripes, and most shot cuts.
 */
export function measureMotionFrame(
  previous: Float32Array,
  current: Float32Array,
  width: number,
  height: number,
  fps = 12,
): MotionFrameMetrics {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      previous.length !== width * height || current.length !== previous.length) {
    throw new Error('运动分析帧的尺寸不一致。');
  }
  const split = Math.max(1, Math.floor(height / 2));
  let upperDiff = 0;
  let lowerDiff = 0;
  let globalDelta = 0;
  for (let i = 0; i < current.length; i++) {
    const delta = current[i] - previous[i];
    globalDelta += delta;
    // Do not amplify sub-pixel codec shimmer into a full-scale motion signal.
    const movement = Math.max(0, Math.abs(delta) - 2 / 255);
    if (i < split * width) upperDiff += movement;
    else lowerDiff += movement;
  }
  globalDelta /= current.length;
  const rate = clamp(Number.isFinite(fps) ? fps / 12 : 1, 0.5, 2);
  const energy = (difference: number, pixels: number) => {
    const mean = Math.max(0, difference / Math.max(1, pixels) - 0.00045);
    return clamp(1 - Math.exp(-14 * rate * mean));
  };
  const upper = energy(upperDiff, split * width);
  const lower = energy(lowerDiff, (height - split) * width);
  const frameActivity = (upper + lower) * 0.5;
  if (frameActivity < 0.0001 || width < 19 || height < 20) {
    return { upper, lower, speed: frameActivity, vertical: 0, verticalConfidence: 0 };
  }

  const radius = 3;
  const maxY = 4;
  const maxX = 3;
  const marginX = radius + maxX + 1;
  const marginY = radius + maxY + 1;
  const columns = Math.min(5, Math.max(1, Math.floor((width - marginX * 2) / 12)));
  const rows = Math.min(4, Math.max(1, Math.floor((height - marginY * 2) / 10)));
  const matches: { dy: number; distance: number; weight: number }[] = [];
  let textured = 0;

  for (let row = 0; row < rows; row++) {
    const cy = Math.round(marginY + (height - 1 - marginY * 2) * (row + 0.5) / rows);
    for (let column = 0; column < columns; column++) {
      const cx = Math.round(marginX + (width - 1 - marginX * 2) * (column + 0.5) / columns);
      const positions: number[] = [];
      let mean = 0;
      let squares = 0;
      // A 2-pixel stride keeps the work bounded at roughly 20k comparisons/frame.
      for (let py = -radius; py <= radius; py += 2) {
        for (let px = -radius; px <= radius; px += 2) {
          const index = (cy + py) * width + cx + px;
          positions.push(index);
          mean += previous[index];
          squares += previous[index] * previous[index];
        }
      }
      mean /= positions.length;
      const texture = Math.sqrt(Math.max(0, squares / positions.length - mean * mean));
      if (texture < 0.028) continue;
      textured++;
      const costs: { dx: number; dy: number; cost: number }[] = [];
      let zeroCost = 0;
      let bestCost = Infinity;
      let bestX = 0;
      let bestY = 0;
      for (let dy = -maxY; dy <= maxY; dy++) {
        for (let dx = -maxX; dx <= maxX; dx++) {
          const offset = dy * width + dx;
          let cost = 0;
          for (const index of positions) {
            cost += Math.abs(current[index + offset] - previous[index] - globalDelta);
          }
          cost /= positions.length;
          if (dx === 0 && dy === 0) zeroCost = cost;
          // Prefer the smallest move when two shifts are indistinguishable.
          if (cost < bestCost - 0.00001 ||
              (Math.abs(cost - bestCost) <= 0.00001 && Math.abs(dx) + Math.abs(dy) < Math.abs(bestX) + Math.abs(bestY))) {
            bestCost = cost;
            bestX = dx;
            bestY = dy;
          }
          costs.push({ dx, dy, cost });
        }
      }
      if (bestX === 0 && bestY === 0) continue;
      const improvement = (zeroCost - bestCost) / Math.max(0.008, zeroCost);
      if (zeroCost < 0.012 || improvement < 0.23 || bestCost > Math.min(0.075, texture * 0.68)) continue;
      let alternative = Infinity;
      for (const candidate of costs) {
        // Adjacent locations are naturally similar; check a distinct displacement.
        if (Math.abs(candidate.dx - bestX) + Math.abs(candidate.dy - bestY) >= 2) {
          alternative = Math.min(alternative, candidate.cost);
        }
      }
      const uniqueness = clamp((alternative - bestCost) / Math.max(0.012, alternative));
      if (uniqueness < 0.12) continue;
      const weight = clamp(improvement) * uniqueness * clamp(texture / 0.11);
      matches.push({ dy: -bestY, distance: Math.hypot(bestX, bestY), weight });
    }
  }

  if (!matches.length) return { upper, lower, speed: frameActivity, vertical: 0, verticalConfidence: 0 };
  let weightedY = 0;
  let weightedDistance = 0;
  let weights = 0;
  let absoluteY = 0;
  for (const match of matches) {
    weightedY += match.dy * match.weight;
    absoluteY += Math.abs(match.dy) * match.weight;
    weightedDistance += match.distance * match.weight;
    weights += match.weight;
  }
  const coverage = Math.min(1, matches.length / Math.max(3, textured * 0.55));
  const confidence = clamp(weights / matches.length * coverage);
  // Opposing directions cancel; no claim about a dominant direction is invented.
  const coherence = absoluteY > 0 ? Math.abs(weightedY) / absoluteY : 0;
  const vertical = confidence >= 0.12 && coherence >= 0.4
    ? clamp(weightedY / weights / maxY * confidence * rate, -1, 1)
    : 0;
  const displacement = clamp(weightedDistance / weights / 5 * rate) * confidence;
  // Differences remain the primary signal, including cuts; displacement adds speed
  // only when block matches provide actual evidence.
  const speed = clamp(frameActivity * 0.75 + Math.max(frameActivity, displacement) * 0.25);
  return { upper, lower, speed, vertical, verticalConfidence: confidence * coherence };
}

/** Salient measured activity peaks, separated in time; no events are invented. */
export function detectMotionHits(samples: ReadonlyArray<{ time: number; speed: number }>, duration: number): number[] {
  if (samples.length < 3) return [];
  const values = samples.map(s => s.speed).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length || values[values.length - 1] < 0.1) return [];
  const percentile = (p: number) => values[Math.floor((values.length - 1) * p)];
  const threshold = Math.max(0.1, percentile(0.55) + (percentile(0.94) - percentile(0.55)) * 0.4);
  const candidates = samples.filter((sample, index) => {
    if (index === 0 || index === samples.length - 1 || sample.time < 0.04 || sample.time >= duration || sample.speed < threshold) return false;
    // Require a local rise and fall so a long constant plateau is not a list of hits.
    return sample.speed > samples[index - 1].speed + 0.002 && sample.speed >= samples[index + 1].speed;
  }).sort((a, b) => b.speed - a.speed);
  const selected: number[] = [];
  for (const candidate of candidates) {
    if (selected.every(time => Math.abs(time - candidate.time) >= 0.4)) selected.push(candidate.time);
    if (selected.length === 32) break;
  }
  return selected.sort((a, b) => a - b).map(time => Number(time.toFixed(3)));
}
