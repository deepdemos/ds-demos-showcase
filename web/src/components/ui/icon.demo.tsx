import { Icon, ICON_NAMES, type IconName } from './icon';

const cell = 'flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400';
const LARGE: IconName[] = [
  'search',
  'file',
  'folder',
  'bookmark',
  'upload',
  'play',
  'chevron',
  'close',
];

/** 先在 16px 下认得出，再看放大图：与设计风格 §6 的评审顺序一致。 */
export function IconDefaultDemo() {
  return (
    <div className="w-full">
      <ul className="grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-5" aria-label="图标集（16px）">
        {ICON_NAMES.map((name) => (
          <li key={name} data-icon={name} className={cell}>
            <Icon name={name} />
            <span>{name}</span>
          </li>
        ))}
      </ul>
      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2" aria-label="图标放大图（32px）">
        {LARGE.map((name) => (
          <li key={name} className={cell}>
            <Icon name={name} size={32} />
          </li>
        ))}
      </ul>
    </div>
  );
}
