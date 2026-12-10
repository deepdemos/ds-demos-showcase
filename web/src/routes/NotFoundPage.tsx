import { Link } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Page } from '@/components/layout/page';
import shared from './detail-pages.module.css';

export function NotFoundPage() {
  return (
    <Page title="404" description="页面不存在。可能是地址写错了，也可能这个页面已经搬走。">
      {/* NO.404 印在真正的耳签旁注上（等宽小字），不再另画一只假夹子 */}
      <ArchiveSheet ear="查无此件" aside="NO.404" className="mt-6" bodyClassName={shared.markHost}>
        <span className={shared.archiveMark} aria-hidden="true">
          404
        </span>
        <p className="m-0 text-[var(--fs-read)] text-[var(--ink-2)]">
          要找的那一页不在这间档案室里。
        </p>
        <p className="m-0 mt-4 flex flex-wrap items-center gap-3">
          <Link to="/demos" className={shared.pillLink}>
            回作品库
          </Link>
          <Link to="/" className={shared.pillLink}>
            回首页
          </Link>
        </p>
      </ArchiveSheet>
    </Page>
  );
}
