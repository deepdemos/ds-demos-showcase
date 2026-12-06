import './style.css';

const app = document.querySelector('#app');
if (!app) throw new Error('labs 缺少 #app 挂载点');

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
