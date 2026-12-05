import { Link } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Page } from '@/components/layout/page';
import styles from './system-pages.module.css';

/** 生产访问 DEV-only fixture 时的出口：不假装成功，也不混成普通 404。 */
export function UnavailablePage() {
  return (
    <Page
      title="功能尚未接入"
      description="这个页面只在开发环境提供，正式站还没有对应的服务端接口。"
    >
      <ArchiveSheet ear="尚未接入" className="mt-6">
        <p className={styles.body}>正式站还没有这一页，先从下面两条路回去。</p>
        <p className={styles.actions}>
          <Link className={styles.textLink} to="/demos">
            回作品库
          </Link>
          <Link className={styles.textLink} to="/">
            回首页
          </Link>
        </p>
      </ArchiveSheet>
    </Page>
  );
}
