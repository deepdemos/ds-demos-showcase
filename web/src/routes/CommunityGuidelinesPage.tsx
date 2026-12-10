import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { ArchiveSheet } from '@/components/archive-sheet';
import { Page } from '@/components/layout/page';
import { FeedbackForm } from '@/features/feedback/feedback-form';
import shared from './detail-pages.module.css';

/** 社区规范（#463）：静态页，给 removed 墓碑与页脚一个稳定落点。 */
export function CommunityGuidelinesPage() {
  const { hash, key } = useLocation();

  // 页脚的「反馈」带着 #feedback 进来；客户端路由不会替我们把视口滚到目标上。
  // 依赖里的 key 让「已经在这页、再点一次页脚」也能滚：hash 没变，但这是一次新的导航。
  useEffect(() => {
    if (!hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [hash, key]);

  return (
    <Page
      title="社区规范"
      description="本站展示 AI 生成与 AI 辅助创作的作品。发布或参与之前，请先确认下面几条。"
    >
      <div className={'mt-6 ' + shared.prose}>
        <h2 className="m-0">不允许的内容</h2>
        <ul className="mt-2 space-y-1">
          <li>违反法律法规的内容，以及协助规避监管的用法。</li>
          <li>侵犯他人著作权、商标权、肖像权或隐私的内容。</li>
          <li>未经同意公开他人的个人信息、私密对话或可识别身份的材料。</li>
          <li>色情、暴力、仇恨、骚扰，以及以伤害特定人群为目的的内容。</li>
          <li>恶意代码、钓鱼页面、诱导下载或其他危害访问者设备的作品。</li>
        </ul>

        <h2 className="mt-6">发布者需要做到</h2>
        <ul className="mt-2 space-y-1">
          <li>作品必须能在站内预览；需要外部资源的，说明依赖与运行方式。</li>
          <li>如实填写使用的模型与工具；模型声明是作者自述，不是平台背书。</li>
          <li>转载、二创或使用他人素材时，确认授权并在简介里说明来源。</li>
          <li>收到审核意见后按说明修改；被驳回不等于账号被处罚。</li>
        </ul>

        <h2 className="mt-6">处置与申诉</h2>
        <p className="mt-2">
          违反规范的作品会被下架：作者可以自主下架，平台也可以因违规移除。被移除的作品页
          仍保留标题与处理时间，作者可以在墓碑页提交一次申诉；申诉处理期间作品不会恢复公开，
          也不能修改。申诉结果会显示在同一个位置。
        </p>
        {/* #522：站内反馈通道上线后，这页点名的是真实存在的入口；GitHub 留给开发者深度讨论。 */}
        <p className="mt-2">
          对规范本身有疑问，登录后可以直接在下面的反馈表里提交，也可以到{' '}
          <a
            className={shared.textLink}
            href="https://github.com/deepdemos/ds-demos-showcase/issues"
            target="_blank"
            rel="noreferrer noopener"
          >
            GitHub issues
          </a>{' '}
          讨论；不要用重复提交申诉来代替沟通。
        </p>
      </div>

      {/* 页脚的「反馈」落到这里：客户端路由不触发浏览器的 hash 滚动，得自己滚一次。 */}
      <div id="feedback" className="mt-6 max-w-[66ch] scroll-mt-24">
        <ArchiveSheet ear="站内反馈" aside="10–2000 字">
          <FeedbackForm />
        </ArchiveSheet>
      </div>

      <p className="mt-6">
        <Link className={shared.textLink} to="/demos">
          返回作品库
        </Link>
      </p>
    </Page>
  );
}
