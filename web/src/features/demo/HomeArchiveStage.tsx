import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Link } from 'react-router';
import { Button, Icon } from '@/components/ui';
import { FrostedStackFolder } from '@/features/demo/FrostedStackFolder';
import { breakpointFor, frontRect, stackCssVars } from '@/features/demo/stack-geometry';
import type { ArchiveEntry, ArchiveStackState } from '@/features/demo/HomeArchiveHero';
import { prefersReducedMotion } from '@/features/demo/motion';
import styles from '@/routes/home-stage.module.css';

export interface HomeArchiveStageProps {
  entries: readonly ArchiveEntry[];
  stack: ArchiveStackState;
  /** 后层压着的档案封面：虚焦成舞台周围的色块，最多三张。 */
  covers?: readonly string[];
}

/**
 * 首页左侧 3D 磨砂 PP 档案叠堆舞台：几何自适配、桌面端指针视差、状态胶囊、前后翻件与指示器。
 * 换夹由读者触发（索引悬停 / 聚焦、耳签、这里的翻件与指示器），舞台自己不动。
 */
export function HomeArchiveStage({ entries, stack, covers }: HomeArchiveStageProps) {
  const {
    entryMap,
    slots,
    activeId,
    activeEntry,
    captionEntry,
    captionSwitching,
    cycleEntries,
    selectCategory,
    step,
  } = stack;
  const stageRef = useRef<HTMLDivElement>(null);
  const stackStageRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLSpanElement>(null);

  const [stageVars, setStageVars] = useState<Record<string, string>>(() =>
    stackCssVars(breakpointFor(typeof window === 'undefined' ? 1440 : window.innerWidth)),
  );
  const [hitRect, setHitRect] = useState(() => {
    const bp = breakpointFor(typeof window === 'undefined' ? 1440 : window.innerWidth);
    return frontRect(bp, bp.stage.w, bp.stage.h);
  });

  useEffect(() => {
    const el = stackStageRef.current;
    if (!el) return;
    const apply = () => {
      const bp = breakpointFor(window.innerWidth);
      const w = el.clientWidth || bp.stage.w;
      const h = el.clientHeight || bp.stage.h;
      setStageVars(stackCssVars(bp, w, h));
      setHitRect(frontRect(bp, w, h));
    };
    apply();

    let resizeTimer: number | null = null;
    const onResize = () => {
      if (resizeTimer !== null) return;
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        apply();
      }, 80);
    };
    window.addEventListener('resize', onResize);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null;
    ro?.observe(el);
    return () => {
      window.removeEventListener('resize', onResize);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      ro?.disconnect();
    };
  }, []);

  const tiltRafRef = useRef(0);
  const tiltRef = useRef({ x: 0, y: 0, nx: 0, tx: 0, ty: 0, tnx: 0, lastTs: 0 });
  // 舞台相对视口的位置缓存起来给指针视差用：只在滚动 / 尺寸变化后的下一帧重量一次，
  // pointermove 里不读布局（动效词典 D.5 的红线）
  const stageRectRef = useRef<Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> | null>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const refresh = () => {
      stageRectRef.current = el.getBoundingClientRect();
    };
    refresh();
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        refresh();
      });
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    ro?.observe(el);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      ro?.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  const startTiltLoop = useCallback(() => {
    if (tiltRafRef.current) return;
    const tick = (now: number) => {
      tiltRafRef.current = 0;
      const el = stackRef.current;
      if (!el) return;
      const st = tiltRef.current;
      const dt = st.lastTs ? Math.min(0.05, (now - st.lastTs) / 1000) : 1 / 60;
      st.lastTs = now;
      const k = 1 - Math.exp(-10 * dt);
      st.x += (st.tx - st.x) * k;
      st.y += (st.ty - st.y) * k;
      st.nx += (st.tnx - st.nx) * k;
      el.style.setProperty('--tilt-x', `${st.x.toFixed(3)}deg`);
      el.style.setProperty('--tilt-y', `${st.y.toFixed(3)}deg`);
      el.style.setProperty('--tilt-nx', st.nx.toFixed(3));
      if (
        Math.abs(st.tx - st.x) > 0.02 ||
        Math.abs(st.ty - st.y) > 0.02 ||
        Math.abs(st.tnx - st.nx) > 0.01
      ) {
        tiltRafRef.current = window.requestAnimationFrame(tick);
      } else {
        st.x = st.tx;
        st.y = st.ty;
        st.nx = st.tnx;
        st.lastTs = 0;
      }
    };
    tiltRef.current.lastTs = 0;
    tiltRafRef.current = window.requestAnimationFrame(tick);
  }, []);

  useEffect(
    () => () => {
      if (tiltRafRef.current) window.cancelAnimationFrame(tiltRafRef.current);
    },
    [],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (prefersReducedMotion() || (event.pointerType && event.pointerType !== 'mouse')) return;
      const bp = breakpointFor(window.innerWidth);
      if (bp.tilt.x === 0 && bp.tilt.y === 0) return;
      const r = stageRectRef.current;
      if (!r || !r.width || !r.height) return;
      const nx = (event.clientX - r.left) / r.width - 0.5;
      const ny = (event.clientY - r.top) / r.height - 0.5;
      tiltRef.current.tx = -ny * bp.tilt.x * 2;
      tiltRef.current.ty = nx * bp.tilt.y * 2;
      tiltRef.current.tnx = nx * 2;
      startTiltLoop();
    },
    [startTiltLoop],
  );

  const onPointerLeave = useCallback(() => {
    tiltRef.current.tx = 0;
    tiltRef.current.ty = 0;
    tiltRef.current.tnx = 0;
    startTiltLoop();
  }, [startTiltLoop]);

  return (
    <div
      ref={stageRef}
      className="relative flex min-w-0 flex-col items-center justify-center gap-1.5"
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      {/* 压在后层的档案：只是装饰，画在舞台内容之后（z-index 为负，落在 .homeHero 的底层） */}
      <div className={styles.heroPressed} aria-hidden="true">
        {(covers ?? []).map((url, index) => (
          <img
            key={url}
            src={url}
            alt=""
            decoding="async"
            data-pos={index}
            className={styles.heroPressedCover}
          />
        ))}
      </div>
      <div ref={stackStageRef} className={styles.stackStage} style={stageVars as CSSProperties}>
        <span className="stack-floor-shadow" aria-hidden="true" />
        <span ref={stackRef} className="folder-stack">
          {slots.map((slotItem) => {
            const entry = entryMap.get(slotItem.entryId) ?? entries[slotItem.slot % entries.length];
            return (
              <FrostedStackFolder
                key={slotItem.ringKey}
                item={entry.folderItem}
                slot={slotItem.slot}
                rel={slotItem.rel}
                open={slotItem.open}
                leaving={slotItem.leaving}
                returning={slotItem.returning}
                arriving={slotItem.arriving}
              />
            );
          })}
        </span>
        <Link
          to={activeEntry.href}
          className="absolute z-[90] cursor-pointer rounded-[28px] focus-visible:outline-2 focus-visible:outline-offset-8 focus-visible:outline-[var(--signal)]"
          style={{
            left: `${hitRect.left}px`,
            top: `${hitRect.top}px`,
            width: `${hitRect.width}px`,
            height: `${hitRect.height}px`,
          }}
          aria-label={`进入「${activeEntry.label}」分类作品库`}
        />
      </div>

      <p
        className={
          styles.stageCaption + (captionSwitching ? ' ' + styles.stageCaptionSwitching : '')
        }
        aria-live="polite"
      >
        <i
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--signal)] shadow-[0_0_0_3px_var(--signal-soft)]"
          aria-hidden="true"
        />
        <span>
          <strong>{captionEntry.label}</strong>
          {' · '}
          {captionEntry.dimensionLabel}
          {captionEntry.count > 0 ? ` · 共 ${captionEntry.count} 件` : ''}
        </span>
      </p>

      {/* 窄屏的明确入口：索引收成耳签之后，盖在夹子上的透明链接不该是唯一的进去方式 */}
      <Link to={activeEntry.href} className={styles.stageEntry}>
        查看「{activeEntry.label}」
        <Icon name="arrowRight" size={13} />
      </Link>

      {cycleEntries.length > 1 ? (
        <div className={styles.stagePager}>
          <Button
            type="button"
            inline
            className={styles.stagePagerBtn}
            aria-label="上一个分类"
            onClick={() => step(-1)}
          >
            <Icon name="chevronLeft" size={14} />
          </Button>
          <div
            className="inline-flex items-center justify-center gap-0.5"
            role="group"
            aria-label="档案栈快速切换"
          >
            {cycleEntries.map((entry) => {
              const isActive = activeId === entry.id;
              return (
                <Button
                  key={entry.id}
                  inline
                  className={styles.stageDotBtn}
                  aria-label={`切换到 ${entry.label}`}
                  aria-pressed={isActive}
                  onClick={() => selectCategory(entry.id)}
                >
                  <span
                    className={
                      styles.stageDotPill + (isActive ? ' ' + styles.stageDotPillActive : '')
                    }
                    aria-hidden="true"
                  />
                </Button>
              );
            })}
          </div>
          <Button
            type="button"
            inline
            className={styles.stagePagerBtn}
            aria-label="下一个分类"
            onClick={() => step(1)}
          >
            <Icon name="chevronRight" size={14} />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
