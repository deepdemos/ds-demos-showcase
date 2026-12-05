import { Link } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Page } from '@/components/layout/page';
import styles from './system-pages.module.css';

/** 403 不是 404：地址是对的，只是当前账号不能进。 */
export function ForbiddenPage() {
  return (
    <Page width="narrow" title="403" description="当前账号没有进入这个区域的权限。">
      <ArchiveSheet ear="无权查看" aside="NO.403" className="mt-6" bodyClassName={styles.markHost}>
        <span className={styles.mark} aria-hidden="true">
          403
        </span>
        <p className={styles.body}>
          这个区域只对持有相应管理权限的账号开放。如果你认为这是误判，请联系站点维护者。
        </p>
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
