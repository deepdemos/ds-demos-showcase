import { useRef, type CSSProperties } from 'react';
import { FolderShell, PaperClip } from './folder-shape';

export interface StackFolderItem {
  id: string;
  code: string;
  kicker: string;
  title: string;
  subtitle?: string;
  tags?: readonly string[];
  coverUrl?: string | null;
  pinChar?: string;
  pinColors?: readonly [string, string];
}

export interface FrostedStackFolderProps {
  item: StackFolderItem;
  slot: number;
  rel: 'active' | 'behind';
  open?: boolean;
  leaving?: boolean;
  returning?: boolean;
  arriving?: boolean;
}

const PIN_PALETTES: readonly (readonly [string, string])[] = [
  ['#4e9e96', '#215f5b'],
  ['#d98768', '#99472d'],
  ['#86a3c3', '#426080'],
  ['#c9a67a', '#7c5c39'],
  ['#9b8ec4', '#564785'],
  ['#7ea882', '#3f6845'],
];

export function pinPaletteFor(seed: string): readonly [string, string] {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return PIN_PALETTES[hash % PIN_PALETTES.length];
}

/**
 * 3D 磨砂 PP 立体文件夹：首页四层档案叠堆与探索页「本周一件」共用同一组件。
 * 结构：SVG 一体式背板连耳签 → 升起的内页纸（底模糊透色 + 顶清晰遮罩）+ 釉面徽章 → 半透明微倾前盖 → 回形针。
 */
export function FrostedStackFolder({
  item,
  slot,
  rel,
  open = false,
  leaving = false,
  returning = false,
  arriving = false,
}: FrostedStackFolderProps) {
  const folderRef = useRef<HTMLDivElement>(null);
  const [pin1, pin2] = item.pinColors ?? pinPaletteFor(item.id || item.title);
  const pinChar = (item.pinChar || item.title || item.kicker).trim().slice(0, 1);

  const classes = [
    'stack-folder',
    open ? 'is-open' : '',
    leaving ? 'is-leaving' : '',
    returning ? 'is-returning' : '',
    arriving ? 'is-arriving' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={folderRef}
      className={classes}
      data-cat={item.id}
      data-rel={rel}
      style={{ '--slot': slot } as CSSProperties}
      aria-hidden="true"
    >
      <FolderShell
        preset="sheet"
        tabLabel={item.code}
        tabClassName="folder-tab"
        tabMax={112}
        hostRef={folderRef}
        className="folder-back"
      />

      <span className="folder-papers">
        <span className="paper-sheet sheet-main paper-float">
          {item.coverUrl ? (
            <>
              <img
                className="paper-art paper-art--blur"
                src={item.coverUrl}
                alt=""
                decoding="async"
              />
              <span className="paper-crisp">
                <img className="paper-art" src={item.coverUrl} alt="" decoding="async" />
              </span>
            </>
          ) : (
            <span className="paper-blank" aria-hidden="true">
              <span className="paper-blank__mark">{item.code}</span>
            </span>
          )}
        </span>
        {pinChar ? (
          <span
            className="folder-pin paper-float"
            style={{ '--pin1': pin1, '--pin2': pin2 } as CSSProperties}
            aria-hidden="true"
          >
            {pinChar}
          </span>
        ) : null}
      </span>

      <span className="folder-flap">
        <span className="flap-grain" aria-hidden="true" />
        <span className="flap-content">
          <span className="flap-kicker">{item.kicker}</span>
          <span className="flap-title">{item.title}</span>
          {item.subtitle ? <span className="flap-sub">{item.subtitle}</span> : null}
          {item.tags && item.tags.length > 0 ? (
            <span className="flap-tags">
              {item.tags.slice(0, 3).map((tag) => (
                <span key={tag} className="flap-pill">
                  {tag}
                </span>
              ))}
            </span>
          ) : null}
        </span>
      </span>

      <PaperClip />
    </div>
  );
}
