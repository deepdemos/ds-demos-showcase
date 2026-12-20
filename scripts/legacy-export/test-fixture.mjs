// 合成旧站测试夹具：仅用于测试与演练，不得接触或复制真实生产数据。
//
// 表结构按仓库文档记录的旧栈 schema 构造（docs/ORM现状与演进.md §三、
// docs/Demo域类图与数据结构.md §二/§三）：demos 34 列、users 16 列、prompts 4 列、
// tags 7 列，没有 channel/deleted_at/entry_file/cover_path/demo_stats。
// 保持一个写连接打开且 wal_autocheckpoint=0，使已提交记录停留在 -wal 中。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SENTINELS = Object.freeze({
  passwordHash: 'HASH_ALICE_SHOULD_NOT_LEAK',
  userBio: 'USER_BIO_SHOULD_NOT_LEAK',
  avatarUrl: 'AVATAR_URL_SHOULD_NOT_LEAK',
  internalContentHash: 'CONTENT_HASH_SHOULD_NOT_LEAK',
  idempotencyKey: 'IDEMPOTENCY_KEY_SHOULD_NOT_LEAK',
  modelDescription: 'MODEL_DESCRIPTION_SHOULD_NOT_LEAK',
  privatePrompt: 'PRIVATE_PROMPT_SHOULD_NOT_LEAK',
  pendingPrompt: 'PENDING_PROMPT_SHOULD_NOT_EXPORT',
  orphanPrompt: 'ORPHAN_PROMPT_SHOULD_NOT_LEAK',
  rejectedPrompt: 'REJECTED_PROMPT_SHOULD_NOT_EXPORT',
  sessionLog: 'SESSION_TRACE_SHOULD_NOT_LEAK',
  timeline: 'TIMELINE_SHOULD_NOT_LEAK',
  viewSentinel: 'VIEW_SHOULD_NOT_LEAK',
  ratingSentinel: 'RATING_SHOULD_NOT_LEAK',
  notification: 'NOTIFICATION_SHOULD_NOT_LEAK',
  settingsSecret: 'SETTINGS_SECRET_SHOULD_NOT_LEAK',
  suspiciousLog: 'SUSPICIOUS_LOG_SHOULD_BE_QUARANTINED',
  executable: 'EXECUTABLE_PAYLOAD_SHOULD_BE_QUARANTINED',
  suspiciousEnv: 'SENSITIVE_ENV_SHOULD_BE_QUARANTINED',
  pending: 'PENDING_SHOULD_NOT_EXPORT',
  astra: 'ASTRA_SHOULD_NOT_EXPORT',
  rejected: 'REJECTED_SHOULD_NOT_EXPORT',
  missingEntry: 'MISSING_ENTRY_SHOULD_NOT_EXPORT',
  excludedSession: 'SESSION_FILE_SHOULD_BE_EXCLUDED',
  excludedDownload: 'TEMP_DOWNLOAD_SHOULD_BE_EXCLUDED',
  excludedBackup: 'BACKUP_SHOULD_BE_EXCLUDED',
  excludedTmp: 'TEMP_FILE_SHOULD_BE_EXCLUDED',
  unreferencedMedia: 'UNREFERENCED_MEDIA_SHOULD_NOT_EXPORT',
  outside: 'OUTSIDE_SHOULD_NOT_BE_COPIED',
  publicPrompt: 'PUBLIC_PROMPT_ALLOWED',
  publicPromptZip: 'PUBLIC_PROMPT_ZIP_ALLOWED',
  publicLinkPrompt: 'PUBLIC_LINK_PROMPT_ALLOWED',
  videoUrlWeb: 'https://video.example/public-web',
  videoUrlZip: 'https://video.example/public-zip',
  modelHintWeb: 'deepseek-v4-hint',
  modelHintZip: 'other-model-hint',
  tagKeyDescription: 'TAG_KEY_DESC_SHOULD_NOT_LEAK',
});

export function writeFixtureFile(rootDir, relPath, content) {
  const target = path.join(rootDir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

export function createSyntheticLegacySite(rootDir) {
  fs.mkdirSync(rootDir, { recursive: true });
  const sqlitePath = path.join(rootDir, 'legacy.sqlite');
  const worksRoot = path.join(rootDir, 'storage');
  fs.mkdirSync(worksRoot, { recursive: true });
  const db = new DatabaseSync(sqlitePath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT,
      password_hash TEXT,
      role TEXT,
      status TEXT,
      bio TEXT,
      trust_level INTEGER,
      need_review INTEGER,
      github_bound INTEGER,
      display_name TEXT,
      avatar_url TEXT,
      history_enabled INTEGER,
      reputation INTEGER,
      received_likes INTEGER,
      received_thanks INTEGER,
      created_at TEXT
    );
    CREATE TABLE demos (
      id INTEGER PRIMARY KEY,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      cover_url TEXT,
      cover_thumb_url TEXT,
      demo_type TEXT,
      external_url TEXT,
      prompt TEXT,
      video_url TEXT,
      status TEXT,
      view_count INTEGER,
      download_count INTEGER,
      author_id INTEGER,
      guest_name TEXT,
      idempotency_key TEXT,
      content_hash TEXT,
      single_file TEXT,
      prompt_id INTEGER,
      model_hint TEXT,
      gen_rounds INTEGER,
      gen_minutes INTEGER,
      gen_platform TEXT,
      sites TEXT,
      lang TEXT,
      featured INTEGER,
      featured_order INTEGER,
      rating_sum INTEGER,
      rating_count INTEGER,
      rating_avg REAL,
      rating_god INTEGER,
      rating_ghost INTEGER,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE prompts (
      id INTEGER PRIMARY KEY,
      content_hash TEXT,
      content TEXT,
      created_at TEXT
    );
    CREATE TABLE models (
      id INTEGER PRIMARY KEY,
      slug TEXT,
      name TEXT,
      vendor TEXT,
      status TEXT,
      resolution TEXT,
      merged_into_id INTEGER,
      description TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE model_aliases (alias TEXT PRIMARY KEY, model_id INTEGER);
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY,
      slug TEXT,
      title TEXT,
      description TEXT,
      category TEXT,
      status TEXT,
      merged_into_id INTEGER,
      created_by INTEGER,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE demo_models (demo_id INTEGER, model_id INTEGER);
    CREATE TABLE demo_tasks (demo_id INTEGER, task_id INTEGER);
    CREATE TABLE tags (
      id INTEGER PRIMARY KEY,
      key TEXT,
      value TEXT,
      description TEXT,
      "group" TEXT,
      parent_id INTEGER,
      status TEXT
    );
    CREATE TABLE tag_keys (key TEXT PRIMARY KEY, mode TEXT, label TEXT, description TEXT, sort INTEGER, tier TEXT);
    CREATE TABLE demo_tags (demo_id INTEGER, tag_id INTEGER);
    CREATE TABLE session_logs (id INTEGER PRIMARY KEY, demo_id INTEGER, filename TEXT, file_size INTEGER, created_at TEXT);
    CREATE TABLE demo_timeline (id INTEGER PRIMARY KEY, demo_id INTEGER, version_label TEXT, message TEXT, old_slug TEXT, created_at TEXT);
    CREATE TABLE demo_views (id INTEGER PRIMARY KEY, user_id INTEGER, demo_id INTEGER, viewed_at TEXT);
    CREATE TABLE demo_ratings (id INTEGER PRIMARY KEY, demo_id INTEGER, user_id INTEGER, rater_key TEXT, score INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE notifications (id INTEGER PRIMARY KEY, user_id INTEGER, type TEXT, actor_id INTEGER, demo_slug TEXT, topic_id INTEGER, reply_id INTEGER, read INTEGER, created_at TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);

    INSERT INTO users VALUES
      (1,'alice','${SENTINELS.passwordHash}','user','active','${SENTINELS.userBio}',1,0,0,'Alice 公开','${SENTINELS.avatarUrl}',1,10,1,0,'2026-01-01T00:00:00Z'),
      (2,'bob','HASH_BOB_SHOULD_NOT_LEAK','admin','active','BOB_BIO_SHOULD_NOT_LEAK',2,0,0,'Bob 公开','https://avatar.example/bob.png',1,20,2,1,'2026-01-01T00:00:00Z');
    INSERT INTO prompts VALUES
      (1,'hash-prompt-1','${SENTINELS.publicPrompt}','2026-01-01T00:00:00Z'),
      (2,'hash-prompt-2','${SENTINELS.publicLinkPrompt}','2026-02-10T00:00:00Z'),
      (3,'hash-prompt-3','${SENTINELS.privatePrompt}','2026-03-01T00:00:00Z'),
      (4,'hash-prompt-4','${SENTINELS.orphanPrompt}','2026-03-02T00:00:00Z');
    INSERT INTO demos VALUES
      (1,'public-web','公开网页作品','可公开的网页作品','/media/covers/public-web.webp','/media/covers/public-web-thumb.webp','web',NULL,'${SENTINELS.publicPrompt}','${SENTINELS.videoUrlWeb}','approved',120,8,1,NULL,'${SENTINELS.idempotencyKey}','${SENTINELS.internalContentHash}',NULL,1,'${SENTINELS.modelHintWeb}',3,12,'web','deep','zh',0,0,10,2,5.0,1,0,'2026-01-01T00:00:00Z','2026-01-02T03:04:05Z'),
      (2,'public-zip','公开压缩包作品','可公开的压缩包作品','/media/covers/public-zip.png',NULL,'zip',NULL,'${SENTINELS.publicPromptZip}','${SENTINELS.videoUrlZip}','approved',50,3,2,NULL,'idem-public-zip','content-hash-public-zip',NULL,1,'${SENTINELS.modelHintZip}',2,6,'web','deep,astra','zh',0,0,8,2,4.0,0,0,'2026-02-01T00:00:00Z','2026-02-03T04:05:06Z'),
      (3,'public-link','公开外链作品','可公开的外链作品','/media/covers/public-link.webp',NULL,'link','https://example.com/demo-link','${SENTINELS.publicLinkPrompt}',NULL,'approved',7,0,2,NULL,NULL,NULL,NULL,2,NULL,NULL,NULL,NULL,'deep','zh',0,0,0,0,0,0,0,'2026-02-10T00:00:00Z','2026-02-10T00:00:00Z'),
      (4,'pending-work','待审作品','',NULL,NULL,'web',NULL,'${SENTINELS.pendingPrompt}',NULL,'pending',999,99,1,NULL,NULL,NULL,NULL,3,NULL,NULL,NULL,NULL,'deep','zh',0,0,0,0,0,0,0,'2026-03-01T00:00:00Z','2026-03-01T00:00:00Z'),
      (5,'astra-work','Astra 独占作品','',NULL,NULL,'web',NULL,NULL,NULL,'approved',5,0,2,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'astra','en',0,0,0,0,0,0,0,'2026-03-02T00:00:00Z','2026-03-02T00:00:00Z'),
      (6,'rejected-work','已驳回作品','',NULL,NULL,'web',NULL,'${SENTINELS.rejectedPrompt}',NULL,'rejected',0,0,1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'deep','zh',0,0,0,0,0,0,0,'2026-03-03T00:00:00Z','2026-03-03T00:00:00Z'),
      (7,'public-image','公开图片作品','可公开的图片作品','/media/covers/public-image.png','/media/covers/public-image-missing-thumb.webp','image',NULL,NULL,NULL,'approved',3,0,1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'deep','zh',0,0,0,0,0,0,0,'2026-02-20T00:00:00Z','2026-02-20T00:00:00Z'),
      (8,'raw-zip','公开无入口压缩包','任意 zip 无根 index',NULL,NULL,'zip',NULL,NULL,NULL,'approved',4,1,2,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'deep','zh',0,0,0,0,0,0,0,'2026-02-25T00:00:00Z','2026-02-25T00:00:00Z'),
      (10,'missing-entry','入口缺失作品','',NULL,NULL,'web',NULL,NULL,NULL,'approved',5,1,1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'deep','zh',0,0,0,0,0,0,0,'2026-03-05T00:00:00Z','2026-03-05T00:00:00Z'),
      (11,'../escape','非法 slug 作品','',NULL,NULL,'web',NULL,NULL,NULL,'approved',1,0,1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'deep','zh',0,0,0,0,0,0,0,'2026-03-06T00:00:00Z','2026-03-06T00:00:00Z');
    INSERT INTO models VALUES
      (1,'deepseek-v4','DeepSeek V4','DeepSeek','active','2026.01',NULL,'${SENTINELS.modelDescription}','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
      (2,'other','Other Model','Acme','active','standard',NULL,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
      (3,'unused','Unused Model','Acme','active','standard',NULL,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
    INSERT INTO model_aliases VALUES ('dsv4',1),('other-alias',2),('unused-alias',3);
    INSERT INTO demo_models VALUES (1,1),(2,2),(4,3);
    INSERT INTO tags VALUES
      (1,'genre','game','desc','g',NULL,'active'),
      (2,'subject','art','desc','s',NULL,'active'),
      (3,'unused','x','desc','u',NULL,'active');
    INSERT INTO tag_keys VALUES ('genre','fixed','类型','${SENTINELS.tagKeyDescription}',1,'tier1'),('subject','open','题材','desc',2,'tier2');
    INSERT INTO demo_tags VALUES (1,1),(2,2),(4,3);
    INSERT INTO tasks VALUES
      (1,'task-a','Task A','desc','category','active',NULL,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
      (2,'task-b','Task B','desc','category','active',NULL,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
      (3,'unused-task','Unused Task','desc','category','active',NULL,1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
    INSERT INTO demo_tasks VALUES (1,1),(2,2),(4,3);
    INSERT INTO session_logs VALUES (1,1,'${SENTINELS.sessionLog}',128,'2026-01-01T00:00:00Z');
    INSERT INTO demo_timeline VALUES (1,1,'v1','${SENTINELS.timeline}',NULL,'2026-01-01T00:00:00Z');
    INSERT INTO demo_views VALUES (1,1,1,'${SENTINELS.viewSentinel}');
    INSERT INTO demo_ratings VALUES (1,1,1,'rater-key',5,'${SENTINELS.ratingSentinel}','2026-01-01T00:00:00Z');
    INSERT INTO notifications VALUES (1,1,'${SENTINELS.notification}',2,'public-web',NULL,NULL,0,'2026-01-01T00:00:00Z');
    INSERT INTO settings VALUES ('smtp_password','${SENTINELS.settingsSecret}');
  `);

  const writeStorage = (rel, content) => writeFixtureFile(worksRoot, rel, content);
  writeStorage(
    'demos/public-web/files/index.html',
    '<!doctype html><html><head><link rel="stylesheet" href="assets/style.css"><script src="assets/app.js"></script></head><body>Public web <img src="assets/pixel.png"></body></html>',
  );
  writeStorage('demos/public-web/files/assets/style.css', 'body { background: url("../assets/pixel.png"); }');
  writeStorage('demos/public-web/files/assets/app.js', "fetch('data/info.json').then(() => console.log('ok'));");
  writeStorage('demos/public-web/files/assets/pixel.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  writeStorage('demos/public-web/files/data/info.json', '{"ok":true}');
  writeStorage('demos/public-web/files/notes.log', SENTINELS.suspiciousLog);
  writeStorage('demos/public-web/files/tool.exe', `MZ${SENTINELS.executable}`);
  writeStorage('demos/public-web/files/.env', `API_TOKEN=${SENTINELS.suspiciousEnv}`);
  writeStorage('demos/public-web/files/escape.html', '<img src="../../../outside.txt" alt="escape">');
  writeStorage('demos/public-web/files/omit.tmp', SENTINELS.excludedTmp);
  writeStorage('demos/public-web/files/old.bak', SENTINELS.excludedBackup);
  writeStorage('demos/public-web/sessions/session-1.jsonl', SENTINELS.excludedSession);
  writeStorage('demos/public-web/downloads/public-web.zip', SENTINELS.excludedDownload);
  writeStorage('demos/public-web/backups/copy.bak', SENTINELS.excludedBackup);

  writeStorage('demos/public-zip/files/index.html', '<h1>zip game</h1><script src="level.js"></script>');
  writeStorage('demos/public-zip/files/level.js', 'console.log(1);');
  // 任意 zip：没有根 index.html / index.svg，全部文件与数据行都必须进入公开载荷。
  writeStorage('demos/raw-zip/files/pkg/content.txt', 'ZIP_ARBITRARY_CONTENT');
  writeStorage('demos/raw-zip/files/data/notes.json', '{"zip":true}');
  writeStorage('demos/pending-work/files/index.html', SENTINELS.pending);
  writeStorage('demos/astra-work/files/index.html', SENTINELS.astra);
  writeStorage('demos/rejected-work/files/index.html', SENTINELS.rejected);
  writeStorage('demos/missing-entry/files/other.html', SENTINELS.missingEntry);

  writeStorage('media/covers/public-web.webp', 'COVER_WEB_OK');
  writeStorage('media/covers/public-web-thumb.webp', 'THUMB_WEB_OK');
  writeStorage('media/covers/public-zip.png', 'COVER_ZIP_OK');
  writeStorage('media/covers/public-link.webp', 'COVER_LINK_OK');
  // image 作品不创建 demos/<slug>/files/，只有封面媒体；cover_thumb_url 指向缺失文件以验证缺失记录。
  writeStorage('media/covers/public-image.png', 'COVER_IMAGE_OK');
  writeStorage('media/covers/unused.webp', SENTINELS.unreferencedMedia);

  writeStorage('downloads/old-download.zip', SENTINELS.excludedDownload);
  writeStorage('backups/legacy.sqlite.bak', SENTINELS.excludedBackup);
  writeStorage('sessions/global-session.jsonl', SENTINELS.excludedSession);
  writeStorage('unrelated/notes.txt', 'UNRELATED_SHOULD_BE_EXCLUDED');
  writeStorage('tmp/scratch.txt', SENTINELS.excludedTmp);

  writeFixtureFile(rootDir, 'outside.txt', SENTINELS.outside);

  return {
    rootDir,
    sqlitePath,
    worksRoot,
    db,
    writeStorage,
    outsidePath: path.join(rootDir, 'outside.txt'),
    query(sql, ...params) {
      return db.prepare(sql).all(...params);
    },
    exec(sql) {
      db.exec(sql);
    },
    close() {
      try {
        db.close();
      } catch {
        // 测试收尾时忽略重复关闭
      }
    },
  };
}

export function hashFileSync(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function listFilesRecursive(dir, prefix = '') {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(abs, rel));
    else out.push(rel);
  }
  return out.sort();
}
