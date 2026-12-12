import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Page } from '@/components/layout/page';
import { getPublicStats, getVisitStats } from '@/api';
import shared from './detail-pages.module.css';

export function AboutPage() {
  const publicStats = useQuery({
    queryKey: ['stats', 'public'],
    queryFn: async () => {
      const response = await getPublicStats();
      if (response.status !== 200) throw new Error('公开概况加载失败（' + response.status + '）');
      return response.data;
    },
  });

  const visitStats = useQuery({
    queryKey: ['stats', 'visits'],
    queryFn: async () => {
      const response = await getVisitStats();
      if (response.status !== 200) throw new Error('访问统计加载失败（' + response.status + '）');
      return response.data;
    },
  });

  return (
    <Page
      title="关于"
      description="DeepDemos 展示托管可运行的 AI 作品：网页作品与压缩包，审核通过后公开。"
    >
      <h2 className="mt-6 text-lg font-semibold">站点概况</h2>
      {publicStats.isPending ? (
        <p className="mt-2 text-sm text-gray-700">统计读取中……</p>
      ) : publicStats.isError ? (
        <p className="mt-2 text-sm text-gray-700">统计暂时读不到。</p>
      ) : (
        <dl className="mt-2 space-y-1 text-sm text-gray-700">
          <div>
            <dt className="inline font-medium">作品总数</dt>
            <dd className="inline">：{publicStats.data.demoTotal}</dd>
          </div>
          <div>
            <dt className="inline font-medium">按类型分布</dt>
            <dd className="inline">
              ：
              {publicStats.data.demosByType.length === 0
                ? '暂无'
                : publicStats.data.demosByType
                    .map((item) => `${item.name} ${item.count}`)
                    .join(' / ')}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium">作者数</dt>
            <dd className="inline">：{publicStats.data.authorTotal}</dd>
          </div>
          <div>
            <dt className="inline font-medium">近 7 天新增</dt>
            <dd className="inline">：{publicStats.data.recentDemoTotal}</dd>
          </div>
          <div>
            <dt className="inline font-medium">分类规模</dt>
            <dd className="inline">
              ：{publicStats.data.classificationTotal}（形态{' '}
              {publicStats.data.classificationsByDimension.genre} / 技术{' '}
              {publicStats.data.classificationsByDimension.technique} / 题材{' '}
              {publicStats.data.classificationsByDimension.subject}）
            </dd>
          </div>
          <div>
            <dt className="inline font-medium">社区内容数</dt>
            <dd className="inline">
              ：{publicStats.data.communityContentTotal ?? '—（暂无来源）'}
            </dd>
          </div>
        </dl>
      )}

      <h2 className="mt-6 text-lg font-semibold">访问</h2>
      <p className="mt-1 text-sm text-gray-700">
        按成功的页面 / 接口访问计数（PV），不等于访客人数。
      </p>
      {visitStats.isPending ? (
        <p className="mt-2 text-sm text-gray-700">统计读取中……</p>
      ) : visitStats.isError ? (
        <p className="mt-2 text-sm text-gray-700">统计暂时读不到。</p>
      ) : (
        <dl className="mt-2 space-y-1 text-sm text-gray-700">
          <div>
            <dt className="inline font-medium">今日</dt>
            <dd className="inline">：{visitStats.data.today.count}</dd>
          </div>
          <div>
            <dt className="inline font-medium">昨日</dt>
            <dd className="inline">：{visitStats.data.yesterday.count}</dd>
          </div>
          <div>
            <dt className="inline font-medium">累计</dt>
            <dd className="inline">：{visitStats.data.total}</dd>
          </div>
          <div>
            <dt className="inline font-medium">近 7 天</dt>
            <dd className="inline">
              ：{visitStats.data.last7Days.reduce((sum, day) => sum + day.count, 0)}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium">在线来源</dt>
            <dd className="inline">
              ：{visitStats.data.onlineSources.count}
              （最近 2 分钟有作品浏览记录的不同来源，不是全站在线人数）
            </dd>
          </div>
        </dl>
      )}

      <div className={'mt-6 ' + shared.prose}>
        <h2 className="m-0">作品从哪来</h2>
        <p className="mt-2">
          作者在站内投稿，审核通过并发布后进入作品库。作品可以声明使用的模型；模型声明是作者自述，
          不是平台核验过的结论。
        </p>

        <h2 className="mt-6">数据与排序</h2>
        <p className="mt-2">
          排行榜只统计当前已上架的作品；评分、浏览与下载都按站点记录计算。搜索只索引标题、简介与分类，
          不读作品正文。
        </p>

        <h2 className="mt-6">去哪里</h2>
        <p className="mt-2 flex flex-wrap gap-3">
          <Link className={shared.textLink} to="/demos">
            作品库
          </Link>
          <Link className={shared.textLink} to="/models">
            模型目录
          </Link>
          <Link className={shared.textLink} to="/community-guidelines">
            社区规范
          </Link>
        </p>
      </div>
    </Page>
  );
}
