import { describe, expect, it } from 'vitest';
import { RenderState } from './render-state';

describe('RenderState zero-allocation helpers', () => {
  it('matches add/floats semantics with value, float, floatArray, and vec3', () => {
    const state = new RenderState();
    const matrix = new Float32Array([1, 2, 3, 4.1234567]);
    const vec = { x: 0.1, y: 0.2, z: 0.3 };

    const record = (offset: number) => {
      state.begin();
      state.value('badge-1');
      state.value(42);
      state.float(0.5);
      state.floatArray(matrix);
      state.vec3({ x: vec.x + offset, y: vec.y, z: vec.z });
      return state.end();
    };

    expect(record(0)).toBe(true);
    expect(record(0)).toBe(false);
    // Changes smaller than float32 ULP reuse the exact GPU state
    expect(record(1e-12)).toBe(false);
    expect(record(0.01)).toBe(true);
    expect(record(0.01)).toBe(false);
  });

  it('detects shorter cursor length as changed state', () => {
    const state = new RenderState();
    state.begin();
    state.value(1);
    state.value(2);
    expect(state.end()).toBe(true);

    state.begin();
    state.value(1);
    expect(state.end()).toBe(true);

    state.begin();
    state.value(1);
    expect(state.end()).toBe(false);
  });

  it('detects an appended undefined slot', () => {
    for (const helper of ['value', 'float'] as const) {
      const state = new RenderState();
      const record = (append: boolean) => {
        state.begin();
        state.value(1);
        if (append) state[helper](undefined);
        return state.end();
      };

      expect(record(false)).toBe(true);
      expect(record(false)).toBe(false);
      expect(record(true)).toBe(true);
      expect(record(true)).toBe(false);
    }
  });

  it('preserves exact version counters and invalidates one frame', () => {
    const state = new RenderState();
    const record = (version: number) => {
      state.begin();
      state.add(version);
      return state.end();
    };

    expect(record(16777216)).toBe(true);
    expect(record(16777216)).toBe(false);
    expect(record(16777217)).toBe(true);
    expect(record(16777217)).toBe(false);
    state.invalidate();
    expect(record(16777217)).toBe(true);
    expect(record(16777217)).toBe(false);
  });
});
