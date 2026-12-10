import type { CSSProperties } from 'react';
import { useLocation } from 'react-router';
import { DeskLeftMotif, DeskRightSeal, type DeskTheme } from './desk-motifs';

interface DeskMeta {
  theme: DeskTheme;
  code: string;
  section: string;
  band: string;
  rightEar: string;
  /** 窄版心或表单/认证页时，两侧留白宽阔，装饰件略微向内收拢以平衡画面。 */
  focused?: boolean;
}

/** 按路由给出当前所在的档案室主题、区号与分类色带，让不同页面有各自专属的桌面语言。 */
function resolveDeskMeta(pathname: string, variant?: 'default' | 'auth'): DeskMeta {
  if (variant === 'auth') {
    return {
      theme: 'auth',
      code: 'PASS · 00',
      section: '档案室通行证',
      band: 'var(--signal)',
      rightEar: 'GATE PASS',
      focused: true,
    };
  }
  if (pathname === '/demos') {
    return {
      theme: 'catalog',
      code: 'ARCH · 01',
      section: '作品陈列架',
      band: 'var(--band-genre)',
      rightEar: 'FOLIO 01',
    };
  }
  if (pathname.startsWith('/demos/') && pathname.endsWith('/edit')) {
    return {
      theme: 'studio',
      code: 'ARCH · 01E',
      section: '作品修订台',
      band: 'var(--band-technique)',
      rightEar: 'REVISION',
      focused: true,
    };
  }
  if (pathname.startsWith('/demos/')) {
    return {
      theme: 'catalog',
      code: 'ARCH · 01D',
      section: '标本详情卷',
      band: 'var(--signal)',
      rightEar: 'SPECIMEN',
    };
  }
  if (pathname === '/explore' || pathname.startsWith('/classifications/')) {
    return {
      theme: 'catalog',
      code: 'ARCH · 02',
      section: '分类档案柜',
      band: 'var(--band-genre)',
      rightEar: 'DRAWER',
    };
  }
  if (pathname === '/rankings') {
    return {
      theme: 'rankings',
      code: 'RANK · 03',
      section: '馆藏作品榜',
      band: 'var(--rating)',
      rightEar: 'TOP 03',
    };
  }
  if (pathname.startsWith('/models')) {
    return {
      theme: 'models',
      code: 'SPEC · 04',
      section: '模型标本录',
      band: 'var(--band-technique)',
      rightEar: 'ATLAS',
    };
  }
  if (pathname.startsWith('/benchmarks')) {
    return {
      theme: 'benchmarks',
      code: 'EVAL · 05',
      section: '基准评测台',
      band: 'var(--signal)',
      rightEar: 'SCORE',
    };
  }
  if (pathname === '/submit') {
    return {
      theme: 'studio',
      code: 'DESK · 06',
      section: '新件投递台',
      band: 'var(--accent)',
      rightEar: 'INTAKE',
      focused: true,
    };
  }
  if (pathname === '/search') {
    return {
      theme: 'catalog',
      code: 'FIND · 07',
      section: '馆藏检索台',
      band: 'var(--signal)',
      rightEar: 'INDEX',
    };
  }
  if (pathname.startsWith('/me/') || pathname.startsWith('/authors/')) {
    return {
      theme: 'workspace',
      code: 'MINE · 08',
      section: pathname.startsWith('/authors/') ? '作者名录页' : '个人档案夹',
      band: 'var(--signal)',
      rightEar: 'MY FOLIO',
      focused: pathname.startsWith('/me/'),
    };
  }
  return {
    theme: 'editorial',
    code: pathname.startsWith('/admin/') ? 'GOV · 09' : 'READ · 10',
    section: pathname.startsWith('/admin/') ? '馆务审校台' : '档案室阅览台',
    band: 'var(--band-subject)',
    rightEar: 'DOSSIER',
    focused: !pathname.startsWith('/admin/'),
  };
}

export interface DeskBackdropProps {
  /** 外壳已经渲染 `.pp-grid-bg`（含 M-12 视差网格与四角十字）时不再重复绘制底格。 */
  hasGridBg?: boolean;
  /** `auth` 变体用于登录/注册/验证/重置页，让宽屏边栏装饰更贴近居中卡片。 */
  variant?: 'default' | 'auth';
}

/**
 * 全站「磨砂 PP 档案台面」氛围层：
 * 按路由切换 8 套专属桌面氛围、左侧几何档案标尺件、右上骑缝印章与右下磨砂角页，
 * 填补居中单列页面两侧空白，同时严格保持 `pointer-events: none` 与 `aria-hidden="true"`。
 */
export function DeskBackdrop({ hasGridBg = false, variant = 'default' }: DeskBackdropProps) {
  const { pathname } = useLocation();
  const meta = resolveDeskMeta(pathname, variant);

  return (
    <>
      <div className="pp-read-progress" aria-hidden="true" />

      <div
        className="pp-desk-backdrop"
        data-theme={meta.theme}
        data-focused={meta.focused ? 'true' : undefined}
        data-variant={variant}
        style={{ '--desk-band': meta.band } as CSSProperties}
        aria-hidden="true"
      >
        <div className="pp-desk__lamp" />

        {!hasGridBg ? (
          <>
            <div className="pp-desk__grid" />
            <i className="pp-grid-cross pp-grid-cross--tl" />
            <i className="pp-grid-cross pp-grid-cross--tr" />
            <i className="pp-grid-cross pp-grid-cross--bl" />
            <i className="pp-grid-cross pp-grid-cross--br" />
          </>
        ) : null}

        {meta.focused ? (
          <div className="pp-desk__rails">
            <i className="pp-desk__rail pp-desk__rail--left" />
            <i className="pp-desk__rail pp-desk__rail--right" />
          </div>
        ) : null}

        {/* 左侧宽屏边栏：标尺 + 路由区号 + 主题专属档案线条件 + 左下角片 */}
        <div className="pp-desk__left">
          <div className="pp-desk__ruler">
            <span className="pp-desk__ruler-ticks" />
            <span className="pp-desk__vertical-tag">
              <span className="pp-desk__band-dot" />
              <span>{meta.code}</span>
              <span className="pp-desk__tag-sep">/</span>
              <span>{meta.section}</span>
            </span>
          </div>

          <div className="pp-desk__left-motif">
            <DeskLeftMotif theme={meta.theme} />
          </div>

          <div className="pp-desk__slip pp-desk__slip--left">
            <span className="pp-desk__slip-ear">{meta.code}</span>
            <span className="pp-desk__slip-sheet">
              <span className="pp-desk__slip-band" />
              <span className="pp-desk__slip-lines">
                <i />
                <i />
                <i />
              </span>
            </span>
          </div>
        </div>

        {/* 右侧宽屏边栏：主题专属印章/罗盘（滚动缓转） + 垂直游标轨 + 右下双层磨砂角页 */}
        <div className="pp-desk__right">
          <DeskRightSeal theme={meta.theme} />

          <div className="pp-desk__track">
            <span className="pp-desk__track-rail" />
            <span className="pp-desk__track-pip" />
          </div>

          <div className="pp-desk__slip pp-desk__slip--right">
            <span className="pp-desk__slip-back" />
            <span className="pp-desk__slip-ear">{meta.rightEar}</span>
            <span className="pp-desk__slip-sheet">
              <span className="pp-desk__slip-band" />
              {meta.theme === 'benchmarks' || meta.theme === 'rankings' ? (
                <span className="pp-desk__slip-bars">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
              ) : (
                <span className="pp-desk__slip-lines">
                  <i />
                  <i />
                </span>
              )}
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
