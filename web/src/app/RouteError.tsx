import { isRouteErrorResponse, Link, useRouteError } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Button } from '@/components/ui';
import styles from './system-pages.module.css';

/**
 * 路由级兜底页。
 *
 * # 为什么要有
 *
 * 没有 errorElement 时，路由里任何一处抛错（渲染期异常、被拒的请求在渲染里重抛）
 * 都会让整棵树直接卸载：屏幕上只剩浏览器给的白底黑字，既没有导航也没有出路。
 * 用户唯一能做的是清地址栏——而我们本来就知道该给他哪三条路。
 *
 * # 为什么把原始错误也印出来
 *
 * 「页面出错了」这句话对用户没有信息量，对来报问题的人也没有。真正有用的是
 * `HTTP 500`、`boom` 这类原文：用户截图发过来，看一眼就知道是接口挂了还是前端崩了。
 * 这正是异常页该做的事，不是普通页面该做的事。
 */
function describeError(error: unknown): { text: string; code: string | null } {
  if (isRouteErrorResponse(error)) {
    return { text: `${error.status} ${error.statusText}`.trim(), code: String(error.status) };
  }
  if (error instanceof Error) return { text: error.message, code: null };
  if (typeof error === 'string') return { text: error, code: null };
  return { text: '', code: null };
}

export function RouteError() {
  const error = useRouteError();
  const detail = describeError(error);

  return (
    <section className="mx-auto w-full max-w-[var(--w-form)] px-4 py-8 sm:px-6 lg:px-8">
      <ArchiveSheet
        ear="页面出错了"
        aside={detail.code ?? undefined}
        bodyClassName={styles.markHost}
      >
        {/* 状态码印在纸上当水印；前端自己抛的错没有状态码，就不冒充一个 */}
        {detail.code ? (
          <span className={styles.mark} aria-hidden="true">
            {detail.code}
          </span>
        ) : null}
        <p className={styles.body}>
          这一步没有走通。可以先重新加载试一次；一直不行的话，回首页再进来。
        </p>

        {detail.text ? (
          <p role="alert" className={styles.detail}>
            {detail.text}
          </p>
        ) : null}

        <div className={styles.actions}>
          <Button type="button" primary onClick={() => window.location.reload()}>
            重新加载
          </Button>
          <Link to="/" className={styles.textLink}>
            回首页
          </Link>
        </div>
      </ArchiveSheet>
    </section>
  );
}
