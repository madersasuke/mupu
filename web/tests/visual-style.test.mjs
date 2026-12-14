import assert from 'node:assert/strict';
import test from 'node:test';
import { inferVisualStyle } from '../lib/visual-style.ts';

function clip({ brightness = 0.5, saturation = 0.3, warmth = 0, motion = 0.01, cuts = [], frames = 24 } = {}) {
  return {
    duration: 24,
    width: 960,
    height: 540,
    cutPoints: cuts,
    frames: Array.from({ length: frames }, (_, index) => ({
      time: index,
      dataUrl: '',
      brightness,
      saturation,
      warmth,
      motion: typeof motion === 'function' ? motion(index) : motion,
    })),
  };
}

test('steady bright footage suggests a sparse texture without claiming narrative meaning', () => {
  const result = inferVisualStyle(clip({ brightness: 0.73, saturation: 0.15, warmth: 0.08, motion: 0.008 }));
  assert.equal(result.suggestedMusicStyle, 'ambient');
  assert.match(result.label, /高亮度.*低饱和.*低画面变化/);
  assert.equal(result.semanticStatus, 'not_inferred');
  assert.ok(result.evidence.some(line => line.includes('不代表剧情或真实情绪')));
});

test('vivid fast-changing footage suggests a pulsed texture', () => {
  const result = inferVisualStyle(clip({ brightness: 0.65, saturation: 0.8, motion: 0.17, cuts: [2, 5, 8, 11, 14, 17, 20] }));
  assert.equal(result.suggestedMusicStyle, 'electronic');
  assert.match(result.label, /高饱和.*快切/);
  assert.ok(result.confidence > 0.45);
});

test('dark active footage suggests low-frequency tension texture', () => {
  const result = inferVisualStyle(clip({ brightness: 0.16, saturation: 0.18, motion: 0.13, cuts: [3, 6, 9, 12, 15, 18] }));
  assert.equal(result.suggestedMusicStyle, 'tension');
  assert.match(result.label, /低照度/);
});

test('middle-third visual activity raises development energy without forcing an ending emotion', () => {
  const result = inferVisualStyle(clip({ motion: index => index >= 8 && index < 16 ? 0.16 : 0.005, cuts: [10, 12] }));
  assert.ok(result.energyByThirds[1] > result.energyByThirds[0]);
  assert.ok(result.energyByThirds[1] > result.energyByThirds[2]);
  assert.equal(result.semanticStatus, 'not_inferred');
});

test('old frame records without color metrics remain usable with lower confidence', () => {
  const withColor = inferVisualStyle(clip({ brightness: 0.7, saturation: 0.1, motion: 0.005 }));
  const noColor = clip({ brightness: 0.7, saturation: 0.1, motion: 0.005 });
  for (const frame of noColor.frames) { delete frame.saturation; delete frame.warmth; }
  const withoutColor = inferVisualStyle(noColor);
  assert.equal(withoutColor.features.meanSaturation, null);
  assert.ok(withoutColor.confidence < withColor.confidence);
});

test('empty or invalid inputs are explicit', () => {
  const empty = inferVisualStyle({ ...clip(), frames: [] });
  assert.equal(empty.confidence, 0.1);
  assert.equal(empty.semanticStatus, 'not_inferred');
  assert.throws(() => inferVisualStyle({ ...clip(), duration: 0 }), /视频时长无效/);
});
