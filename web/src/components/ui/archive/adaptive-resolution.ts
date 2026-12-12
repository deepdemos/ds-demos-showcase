/** 仅采集持续绘制的帧。后台、待机、编译长停顿不能代表显卡的稳定吞吐。 */
export class AdaptiveResolution {
  private level = 0;
  private last = -1;
  private duration = 0;
  private frames = 0;
  private slow = 0;
  private fast = 0;
  private resumeAt = 0;

  get scale() {
    return 1 - this.level * 0.1;
  }

  private clear() {
    this.frames = this.duration = this.slow = this.fast = 0;
  }

  sample(now: number, active: boolean, enabled: boolean) {
    if (!enabled) {
      this.clear();
      this.resumeAt = 0;
      this.last = -1;
      this.level = 0;
      return this.scale;
    }
    const dt = now - this.last;
    const valid = this.last >= 0 && dt > 0 && dt <= 250;
    this.last = active ? now : -1;
    if (!active || !valid || now < this.resumeAt) {
      this.clear();
      return this.scale;
    }
    this.duration += dt;
    this.frames++;
    if (this.duration < 1000) return this.scale;

    const fps = (this.frames * 1000) / this.duration;
    this.frames = this.duration = 0;
    this.slow = fps < 42 ? this.slow + 1 : 0;
    this.fast = fps > 55 ? this.fast + 1 : 0;
    // 恢复比降档更保守，避免在临界帧率反复重建渲染目标。
    if ((this.slow >= 2 && this.level < 2) || (this.fast >= 4 && this.level > 0)) {
      this.level += this.slow >= 2 ? 1 : -1;
      this.resumeAt = now + 3000;
      this.clear();
    }
    return this.scale;
  }
}
