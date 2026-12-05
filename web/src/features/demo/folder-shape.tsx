import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';

export type TabPresetName = 'card' | 'stage' | 'sheet';

interface TabPreset {
  h?: number;
  ratio?: number;
  hMin?: number;
  hMax?: number;
  pad: number;
  min: number;
  maxRatio: number;
  r: number;
  rt: number;
  rf: number;
  base: number;
}

export const TAB_PRESETS: Record<TabPresetName, TabPreset> = {
  card: {
    ratio: 30 / 256,
    hMin: 22,
    hMax: 30,
    pad: 14,
    min: 64,
    maxRatio: 0.72,
    r: 17,
    rt: 11,
    rf: 8,
    base: 372,
  },
  stage: {
    ratio: 38 / 520,
    hMin: 28,
    hMax: 38,
    pad: 18,
    min: 96,
    maxRatio: 0.56,
    r: 20,
    rt: 13,
    rf: 9,
    base: 832,
  },
  sheet: {
    h: 30,
    pad: 11,
    min: 76,
    maxRatio: 112 / 336,
    r: 16,
    rt: 11,
    rf: 7,
    base: 336,
  },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export interface FolderPathOptions {
  tab?: 'left' | 'right' | 'none';
  tabW?: number;
  tabH?: number;
  r?: number;
  rt?: number;
  rf?: number;
}

/**
 * 一体式磨砂 PP 文件夹 SVG 轮廓：一份 path 同时用于 clip-path 裁切与三笔描边。
 */
export function folderPath(w: number, h: number, opts: FolderPathOptions = {}): string {
  const tab = opts.tab ?? 'left';
  const tw = opts.tabW ?? w * 0.42;
  const th = opts.tabH ?? h * 0.116;
  const r = opts.r ?? 18;
  const rt = opts.rt ?? 12;
  const rf = opts.rf ?? 9;

  const P = (x: number, y: number) => `${x.toFixed(3)} ${y.toFixed(3)}`;
  const HX = (x: number) => `H${x.toFixed(3)}`;
  const VY = (y: number) => `V${y.toFixed(3)}`;
  const A = (rad: number, x: number, y: number, sweep: 0 | 1) =>
    `A${rad.toFixed(3)} ${rad.toFixed(3)} 0 0 ${sweep} ${P(x, y)}`;

  if (tab === 'none') {
    return (
      `M${P(r, 0)}${HX(w - r)}${A(r, w, r, 1)}${VY(h - r)}${A(r, w - r, h, 1)}` +
      `${HX(r)}${A(r, 0, h - r, 1)}${VY(r)}${A(r, r, 0, 1)}Z`
    );
  }
  if (tab === 'right') {
    return (
      `M${P(r, h)}${HX(w - r)}${A(r, w, h - r, 0)}${VY(rt)}${A(rt, w - rt, 0, 0)}` +
      `${HX(w - tw + rt)}${A(rt, w - tw, rt, 0)}${VY(th - rf)}${A(rf, w - tw - rf, th, 1)}` +
      `${HX(r)}${A(r, 0, th + r, 0)}${VY(h - r)}${A(r, r, h, 0)}Z`
    );
  }
  return (
    `M${P(r, h)}${HX(w - r)}${A(r, w, h - r, 0)}${VY(th + r)}${A(r, w - r, th, 0)}` +
    `${HX(tw + rf)}${A(rf, tw, th - rf, 1)}${VY(rt)}${A(rt, tw - rt, 0, 0)}` +
    `${HX(rt)}${A(rt, 0, rt, 0)}${VY(h - r)}${A(r, r, h, 0)}Z`
  );
}

interface MeasuredShape {
  w: number;
  h: number;
  d: string;
  tw: number;
  th: number;
  pad: number;
  r: number;
}

export interface FolderShellProps {
  preset: TabPresetName;
  tabLabel?: string;
  tabAside?: string;
  tabTitle?: string;
  tabClassName?: string;
  fixedTabWidth?: number;
  tabMax?: number;
  className?: string;
  style?: CSSProperties;
  /** 可选宿主 ref：同步写入 --tab-w / --tab-h / --tab-pad-x，供徽章与回形针定位。 */
  hostRef?: RefObject<HTMLElement | null>;
  /** 默认渲染 .fmat 材质层，需要自定义时可设为 false。 */
  showMat?: boolean;
  /** 置于 .fmat 之上、三笔轮廓之下的内容（如封面纸、前袋、夹口）。 */
  children?: ReactNode;
}

/**
 * 磨砂 PP 一体式文件夹壳：按实际像素和耳签文字宽度同步计算 SVG path，
 * 同时驱动 clip-path 裁切与三层描边（切边 / 左上受光亮线 / 外圈低对比边线）。
 */
export function FolderShell({
  preset,
  tabLabel,
  tabAside,
  tabTitle,
  tabClassName = '',
  fixedTabWidth,
  tabMax,
  className = '',
  style,
  hostRef,
  showMat = true,
  children,
}: FolderShellProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const tabRef = useRef<HTMLSpanElement>(null);
  const [shape, setShape] = useState<MeasuredShape | null>(null);

  useLayoutEffect(() => {
    const el = shellRef.current;
    if (!el) return;

    const p = TAB_PRESETS[preset];

    const measure = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (!w || !h) return;

      const tabEl = tabRef.current;
      let textW = 0;
      if (tabEl) {
        const prevMax = tabEl.style.maxWidth;
        tabEl.style.maxWidth = 'none';
        textW = Math.ceil(tabEl.scrollWidth) + 4;
        tabEl.style.maxWidth = prevMax;
      }

      const th = p.h ?? clamp(h * (p.ratio ?? 0.12), p.hMin ?? 22, p.hMax ?? 36);
      const pad = clamp((p.pad * w) / p.base, 9, p.pad);
      const maxW = Math.max(p.min, tabMax ?? w * p.maxRatio);
      const tw = clamp(fixedTabWidth ?? (textW ? pad * 2 + textW : p.min + 32), p.min, maxW);
      const k = Math.min(1, w / p.base);
      const r = p.r * k;
      const d = folderPath(w, h, {
        tab: 'left',
        tabW: tw,
        tabH: th,
        r,
        rt: Math.min(p.rt * k, tw / 2),
        rf: p.rf * k,
      });

      const host = hostRef?.current;
      if (host) {
        host.style.setProperty('--tab-w', `${tw.toFixed(1)}px`);
        host.style.setProperty('--tab-h', `${th.toFixed(1)}px`);
        host.style.setProperty('--tab-pad-x', `${pad.toFixed(1)}px`);
        host.style.setProperty('--shape-r', `${r.toFixed(1)}px`);
      }

      setShape((prev) =>
        prev && prev.w === w && prev.h === h && prev.d === d ? prev : { w, h, d, tw, th, pad, r },
      );
    };

    measure();

    if (typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    });
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [preset, tabLabel, tabAside, fixedTabWidth, tabMax, hostRef]);

  const vars: CSSProperties = {
    ...style,
    ...(shape
      ? ({
          '--tab-w': `${shape.tw.toFixed(1)}px`,
          '--tab-h': `${shape.th.toFixed(1)}px`,
          '--tab-pad-x': `${shape.pad.toFixed(1)}px`,
          '--shape-r': `${shape.r.toFixed(1)}px`,
          clipPath: `path("${shape.d}")`,
        } as CSSProperties)
      : {}),
  };

  return (
    <div ref={shellRef} className={`pp-folder-shell ${className}`} data-tab={preset} style={vars}>
      {showMat ? <span className="fmat" aria-hidden="true" /> : null}
      {children}
      {shape ? (
        <>
          <svg
            className="folder-outline folder-outline--edge"
            viewBox={`0 0 ${shape.w} ${shape.h}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d={shape.d} fill="none" strokeWidth="5" vectorEffect="non-scaling-stroke" />
          </svg>
          <svg
            className="folder-outline folder-outline--lit"
            viewBox={`0 0 ${shape.w} ${shape.h}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d={shape.d} fill="none" strokeWidth="3" vectorEffect="non-scaling-stroke" />
          </svg>
          <svg
            className="folder-outline folder-outline--line"
            viewBox={`0 0 ${shape.w} ${shape.h}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d={shape.d} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
          </svg>
        </>
      ) : null}
      {tabLabel !== undefined ? (
        <span ref={tabRef} className={`pp-tab ${tabClassName}`} title={tabTitle ?? tabLabel}>
          <span>{tabLabel}</span>
          {tabAside ? <span className="pp-tab__aside">{tabAside}</span> : null}
        </span>
      ) : null}
    </div>
  );
}

/** 回形针：两层描边叠出金属丝质感，别在首页与特展文件夹口上。 */
export function PaperClip({ className = 'folder-clip' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 17 40" aria-hidden="true">
      <path
        d="M12 13V31.5a3.5 3.5 0 0 1-7 0V7.5a3.5 3.5 0 0 1 7 0V31a5.5 5.5 0 0 1-11 0V13"
        fill="none"
        stroke="#8f8a80"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 13V31.5a3.5 3.5 0 0 1-7 0V7.5a3.5 3.5 0 0 1 7 0V31a5.5 5.5 0 0 1-11 0V13"
        fill="none"
        stroke="#f6f4ee"
        strokeWidth="1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
