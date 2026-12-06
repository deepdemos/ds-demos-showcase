/** Dispose 期间等待在途异步 GPU 工作结束，避免 Three 轮询访问已释放材质。 */
export class DeferredDispose {
  private pendingCompiles = 0;
  private finalizer?: () => void;
  private finalized = false;

  beginCompile() {
    if (this.finalized) throw new Error('cannot start compile after dispose finalization');
    this.pendingCompiles++;
  }

  endCompile() {
    if (this.pendingCompiles === 0) throw new Error('unbalanced compile lifecycle');
    this.pendingCompiles--;
    this.finishIfReady();
  }

  defer(finalizer: () => void) {
    if (this.finalized || this.finalizer) return;
    this.finalizer = finalizer;
    this.finishIfReady();
  }

  private finishIfReady() {
    if (this.finalized || this.pendingCompiles > 0 || !this.finalizer) return;
    const finalizer = this.finalizer;
    this.finalizer = undefined;
    this.finalized = true;
    finalizer();
  }
}

/** 每轮编译完成后重新检查 dispose，禁止继续启动后续质量档预热。 */
export async function runSequentialWhileActive(
  operations: readonly (() => Promise<unknown>)[],
  isDisposed: () => boolean,
) {
  for (const operation of operations) {
    if (isDisposed()) return false;
    await operation();
  }
  return !isDisposed();
}
