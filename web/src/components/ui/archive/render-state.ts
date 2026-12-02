/** Exact state comparison. This never changes or snaps the animation state. */
export class RenderState {
  private values: (number | string | undefined)[] = [];
  private cursor = 0;
  private changed = true;
  begin() {
    this.cursor = 0;
  }
  value(v: number | string | undefined) {
    const index = this.cursor++;
    if (index === this.values.length || this.values[index] !== v) this.changed = true;
    this.values[index] = v;
  }
  float(v: number | undefined) {
    this.value(v === undefined ? undefined : Math.fround(v));
  }
  floatArray(values: ArrayLike<number>) {
    for (let i = 0; i < values.length; i++) {
      this.value(Math.fround(values[i]));
    }
  }
  vec3(v: { x: number; y: number; z: number }) {
    this.float(v.x);
    this.float(v.y);
    this.float(v.z);
  }
  add(...values: (number | string | undefined)[]) {
    for (let i = 0; i < values.length; i++) {
      this.value(values[i]);
    }
  }
  floats(...values: (number | undefined)[]) {
    // Match GPU float uniforms. IDs and monotonically increasing versions use
    // add()/value() so long-running sessions never lose counter precision.
    for (let i = 0; i < values.length; i++) {
      this.float(values[i]);
    }
  }
  end() {
    const changed = this.changed || this.values.length !== this.cursor;
    this.values.length = this.cursor;
    this.changed = false;
    return changed;
  }
  invalidate() {
    this.changed = true;
  }
  get isDirty() {
    return this.changed;
  }
}
