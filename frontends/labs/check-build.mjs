import { readdirSync, readFileSync } from 'node:fs';

const dist = new URL('./dist/', import.meta.url);
const html = readFileSync(new URL('index.html', dist), 'utf8');
if (!html.includes('/labs/assets/')) {
  throw new Error('labs/index.html 的脚本没有落在 /labs/assets/ 下');
}

const assets = readdirSync(new URL('assets/', dist));
if (assets.length === 0) throw new Error('labs 构建没有产出 assets/ 文件');
if (!html.includes('/_frontend/classic?next=/')) {
  throw new Error('labs 页面缺少切回默认版入口');
}

console.log(`labs 构建检查通过：${assets.length} 个资源，前缀 /labs/assets/`);
