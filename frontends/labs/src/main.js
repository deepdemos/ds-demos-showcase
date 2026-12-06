import './style.css';

import { demoSlugFromPath } from './path.js';

const app = document.querySelector('#app');
if (!app) throw new Error('labs 缺少 #app 挂载点');

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderHome() {
  document.title = 'DeepDemos Labs';
  app.innerHTML = `
    <header class="labs-header">
      <p class="labs-kicker">DeepDemos · Labs</p>
      <h1>第二套前端的最小入口</h1>
      <p class="labs-lede">这里只验证独立构建、独立资源前缀与站点装配；内容与正式展示页分开迭代。</p>
    </header>
    <main class="labs-main">
      <section aria-labelledby="labs-status">
        <h2 id="labs-status">当前状态</h2>
        <p>如果你能看到这个页面，说明 <code>labs/</code> 产物已经被装进站点。</p>
      </section>
    </main>
  `;
}

function renderLoading(slug) {
  document.title = '加载作品 · DeepDemos Labs';
  app.replaceChildren(
    element('p', 'DeepDemos · Labs', 'labs-kicker'),
    element('h1', '正在加载作品'),
    element('p', `作品 ${slug} 的详情来自同一份 /api/v1。`, 'labs-lede'),
  );
  app.setAttribute('aria-busy', 'true');
}

function renderMessage(title, message) {
  app.removeAttribute('aria-busy');
  app.replaceChildren(
    element('p', 'DeepDemos · Labs', 'labs-kicker'),
    element('h1', title),
    element('p', message, 'labs-lede'),
  );
}

function renderDemo(demo) {
  app.removeAttribute('aria-busy');
  const title = demo.title || '未命名作品';
  document.title = `${title} · DeepDemos Labs`;

  const author = demo.author?.displayName || demo.author?.username || '未知作者';
  const models = Array.isArray(demo.models) && demo.models.length > 0
    ? demo.models.map((model) => model.name).filter(Boolean).join('、')
    : '未声明';

  const header = element('header', undefined, 'labs-header');
  header.append(
    element('p', 'DeepDemos · Labs · 作品', 'labs-kicker'),
    element('h1', title),
    element('p', demo.description || '这件作品还没有简介。', 'labs-lede'),
  );

  const meta = element('dl', undefined, 'labs-meta');
  for (const [label, value] of [
    ['作者', author],
    ['模型', models],
    ['浏览', String(demo.viewCount ?? 0)],
  ]) {
    const row = element('div');
    row.append(element('dt', label), element('dd', value));
    meta.append(row);
  }

  const section = element('section');
  section.append(element('h2', '同一份数据'), meta, element(
    'p',
    '这条详情由 labs 直接请求 /api/v1/demos/:slug，与默认版共用后端契约。',
  ));

  app.replaceChildren(header, element('main', undefined, 'labs-main'));
  app.querySelector('.labs-main')?.append(section);
}

async function loadDemo(slug) {
  renderLoading(slug);
  try {
    const response = await fetch(`/api/v1/demos/${encodeURIComponent(slug)}`, {
      headers: { Accept: 'application/json' },
    });
    if (response.status === 404) {
      renderMessage('作品不存在或未公开', '换一个作品，或切回默认版继续浏览。');
      return;
    }
    if (!response.ok) {
      renderMessage('作品加载失败', `接口返回 ${response.status}，请稍后重试。`);
      return;
    }
    renderDemo(await response.json());
  } catch {
    renderMessage('作品加载失败', '网络或接口不可用，请稍后重试。');
  }
}

const slug = demoSlugFromPath(window.location.pathname);
if (slug) {
  loadDemo(slug);
} else {
  renderHome();
}
