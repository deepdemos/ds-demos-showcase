import { Link } from 'react-router';
import { Page } from '@/components/layout/page';

export function SettingsPage() {
  return (
    <Page title="设置" description="账号偏好与内容管理入口。">
      <h2 className="mt-6 text-lg font-semibold">资料与偏好</h2>
      <p className="mt-2 flex flex-wrap gap-3 text-sm">
        <Link className="underline" to="/me/settings/preferences">
          偏好设置
        </Link>
        {import.meta.env.DEV ? (
          <Link className="underline" to="/me/settings/profile">
            资料设置
          </Link>
        ) : null}
      </p>
      {!import.meta.env.DEV ? (
        <p className="mt-2 text-sm text-gray-700">资料修改尚未接入服务端。</p>
      ) : null}

      <h2 className="mt-6 text-lg font-semibold">内容管理</h2>
      <p className="mt-2 flex flex-wrap gap-3 text-sm">
        <Link className="underline" to="/me/collections">
          收藏夹
        </Link>
        <Link className="underline" to="/me/history">
          浏览历史
        </Link>
        <Link className="underline" to="/me/notifications">
          通知
        </Link>
      </p>
    </Page>
  );
}
