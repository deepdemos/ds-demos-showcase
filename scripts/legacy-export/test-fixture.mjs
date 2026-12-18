// 合成旧站测试夹具：仅用于测试与演练，不得接触或复制真实生产数据。
//
// 保持一个写连接打开且 wal_autocheckpoint=0，这样已提交记录停留在 -wal 中，
// 导出器的只读快照必须能读到它们。所有标记 *_SHOULD_NOT_LEAK 的内容都是哨兵字符串。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SENTINELS = Object.freeze({
  userEmail: 'alice@secret.example',
  passwordHash: 'HASH_ALICE_SHOULD_NOT_LEAK',
  sessionToken: 'SESSION_TOKEN_ALICE',
  userIp: '10.0.0.1',
  internalNote: 'INTERNAL_NOTE_WEB_SHOULD_NOT_LEAK',
  demosPrompt: 'DEMO_PROMPT_SECRET_SHOULD_NOT_LEAK',
  privatePrompt: 'PRIVATE_PROMPT_SHOULD_NOT_LEAK',
  sessionLog: 'SESSION_TRACE_SHOULD_NOT_LEAK',
  viewIp: 'VIEW_IP_SHOULD_NOT_LEAK',
  notification: 'NOTIFICATION_SHOULD_NOT_LEAK',
  settingsSecret: 'SETTINGS_SECRET_SHOULD_NOT_LEAK',
  suspiciousLog: 'SUSPICIOUS_LOG_SHOULD_BE_QUARANTINED',
  executable: 'EXECUTABLE_PAYLOAD_SHOULD_BE_QUARANTINED',
  suspiciousEnv: 'SENSITIVE_ENV_SHOULD_BE_QUARANTINED',
  pending: 'PENDING_SHOULD_NOT_EXPORT',
  astra: 'ASTRA_SHOULD_NOT_EXPORT',
  rejected: 'REJECTED_SHOULD_NOT_EXPORT',
  withdrawn: 'WITHDRAWN_SHOULD_NOT_EXPORT',
  missingEntry: 'MISSING_ENTRY_SHOULD_NOT_EXPORT',
  escapeEntry: 'ESCAPE_ENTRY_SHOULD_NOT_EXPORT',
  excludedSession: 'SESSION_FILE_SHOULD_BE_EXCLUDED',
  excludedDownload: 'TEMP_DOWNLOAD_SHOULD_BE_EXCLUDED',
  excludedBackup: 'BACKUP_SHOULD_BE_EXCLUDED',
  excludedTmp: 'TEMP_FILE_SHOULD_BE_EXCLUDED',
  unreferencedMedia: 'UNREFERENCED_MEDIA_SHOULD_NOT_EXPORT',
  outside: 'OUTSIDE_SHOULD_NOT_BE_COPIED',
  publicPrompt: 'PUBLIC_PROMPT_ALLOWED',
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
    CREATE TABLE demos (
      id INTEGER PRIMARY KEY,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      demo_type TEXT NOT NULL,
      entry_file TEXT,
      cover_path TEXT,
      thumbnail_path TEXT,
      status TEXT NOT NULL,
      channel TEXT NOT NULL,
      deleted_at TEXT,
      author_id INTEGER,
      published_at TEXT,
      created_at TEXT,
      updated_at TEXT,
      internal_note TEXT,
      prompt TEXT
    );
    CREATE TABLE demo_stats (demo_id INTEGER PRIMARY KEY, views INTEGER, downloads INTEGER);
    CREATE TABLE prompts (id INTEGER PRIMARY KEY, demo_id INTEGER, content TEXT, is_public INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      nickname TEXT,
      email TEXT,
      password_hash TEXT,
      role TEXT,
      status TEXT,
      session_token TEXT,
      ip TEXT
    );
    CREATE TABLE models (
      id INTEGER PRIMARY KEY,
      name TEXT,
      slug TEXT,
      vendor TEXT,
      verified INTEGER,
      internal_cost TEXT
    );
    CREATE TABLE model_aliases (id INTEGER PRIMARY KEY, model_id INTEGER, alias TEXT);
    CREATE TABLE demo_models (demo_id INTEGER, model_id INTEGER, checkpoint TEXT, unverified INTEGER);
    CREATE TABLE tags (id INTEGER PRIMARY KEY, tag_key TEXT, value TEXT);
    CREATE TABLE demo_tags (demo_id INTEGER, tag_id INTEGER);
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT);
    CREATE TABLE demo_tasks (demo_id INTEGER, task_id INTEGER);
    CREATE TABLE session_logs (id INTEGER PRIMARY KEY, demo_id INTEGER, trace TEXT);
    CREATE TABLE demo_views (id INTEGER PRIMARY KEY, demo_id INTEGER, user_id INTEGER, ip TEXT, viewed_at TEXT);
    CREATE TABLE notifications (id INTEGER PRIMARY KEY, user_id INTEGER, body TEXT);
    CREATE TABLE site_settings (key TEXT PRIMARY KEY, value TEXT);

    INSERT INTO users VALUES
      (1,'alice','${SENTINELS.userEmail}','${SENTINELS.passwordHash}','user','active','${SENTINELS.sessionToken}','${SENTINELS.userIp}'),
      (2,'bob','bob@secret.example','HASH_BOB_SHOULD_NOT_LEAK','admin','active','SESSION_TOKEN_BOB','10.0.0.2');
    INSERT INTO demos VALUES
      (1,'public-web','公开网页作品','可公开的网页作品','web','index.html','media/covers/public-web.webp','media/thumbs/public-web.webp','approved','main',NULL,1,'2026-01-02T03:04:05Z','2026-01-01T00:00:00Z','2026-01-02T03:04:05Z','${SENTINELS.internalNote}','${SENTINELS.demosPrompt}'),
      (2,'public-zip','公开压缩包作品','可公开的压缩包作品','zip','game/index.html','media/covers/public-zip.png',NULL,'approved','main',NULL,2,'2026-02-03T04:05:06Z','2026-02-01T00:00:00Z','2026-02-03T04:05:06Z','INTERNAL_NOTE_ZIP','DEMO_PROMPT_SECRET_ZIP'),
      (3,'pending-work','待审作品','','web','index.html',NULL,NULL,'pending','main',NULL,1,NULL,'2026-03-01T00:00:00Z','2026-03-01T00:00:00Z',NULL,NULL),
      (4,'astra-work','Astra 独占作品','','web','index.html',NULL,NULL,'approved','astra',NULL,2,'2026-03-02T00:00:00Z','2026-03-02T00:00:00Z','2026-03-02T00:00:00Z',NULL,NULL),
      (5,'rejected-work','已驳回作品','','web','index.html',NULL,NULL,'rejected','main',NULL,1,NULL,'2026-03-03T00:00:00Z','2026-03-03T00:00:00Z',NULL,NULL),
      (6,'withdrawn-work','已撤回作品','','web','index.html',NULL,NULL,'withdrawn','main',NULL,1,NULL,'2026-03-04T00:00:00Z','2026-03-04T00:00:00Z',NULL,NULL),
      (10,'missing-entry','入口缺失作品','','web','missing.html',NULL,NULL,'approved','main',NULL,1,'2026-03-05T00:00:00Z','2026-03-05T00:00:00Z','2026-03-05T00:00:00Z',NULL,NULL),
      (11,'escape-entry','入口越界作品','','web','../other/files/index.html',NULL,NULL,'approved','main',NULL,1,'2026-03-06T00:00:00Z','2026-03-06T00:00:00Z','2026-03-06T00:00:00Z',NULL,NULL);
    INSERT INTO demo_stats VALUES (1,120,8),(2,50,3),(3,999,99),(10,5,1);
    INSERT INTO prompts VALUES
      (1,1,'${SENTINELS.publicPrompt}',1),
      (2,2,'${SENTINELS.privatePrompt}',0),
      (3,1,'PRIVATE_PROMPT_ON_PUBLIC_DEMO',0);
    INSERT INTO models VALUES (1,'DeepSeek V4','deepseek-v4','DeepSeek',1,'MODEL_COST_SECRET'),(2,'Other Model','other','Acme',0,NULL),(3,'Unused Model','unused','Acme',1,NULL);
    INSERT INTO model_aliases VALUES (1,1,'dsv4'),(2,2,'other-alias'),(3,3,'unused-alias');
    INSERT INTO demo_models VALUES (1,1,'1017',0),(2,2,'2026',1),(3,3,'x',0);
    INSERT INTO tags VALUES (1,'genre','game'),(2,'subject','art'),(3,'unused','x');
    INSERT INTO demo_tags VALUES (1,1),(2,2),(3,3);
    INSERT INTO tasks VALUES (1,'Task A'),(2,'Task B'),(3,'Unused Task');
    INSERT INTO demo_tasks VALUES (1,1),(2,2),(3,3);
    INSERT INTO session_logs VALUES (1,1,'${SENTINELS.sessionLog}');
    INSERT INTO demo_views VALUES (1,1,1,'${SENTINELS.viewIp}','2026-01-02T00:00:00Z');
    INSERT INTO notifications VALUES (1,1,'${SENTINELS.notification}');
    INSERT INTO site_settings VALUES ('smtp_password','${SENTINELS.settingsSecret}');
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
  writeStorage(
    'demos/public-web/files/escape.html',
    '<img src="../../../outside.txt" alt="escape">',
  );
  writeStorage('demos/public-web/files/omit.tmp', SENTINELS.excludedTmp);
  writeStorage('demos/public-web/files/old.bak', SENTINELS.excludedBackup);
  writeStorage('demos/public-web/sessions/session-1.jsonl', SENTINELS.excludedSession);
  writeStorage('demos/public-web/downloads/public-web.zip', SENTINELS.excludedDownload);
  writeStorage('demos/public-web/backups/copy.bak', SENTINELS.excludedBackup);

  writeStorage('demos/public-zip/files/game/index.html', '<h1>zip game</h1><script src="level.js"></script>');
  writeStorage('demos/public-zip/files/game/level.js', 'console.log(1);');
  writeStorage('demos/pending-work/files/index.html', SENTINELS.pending);
  writeStorage('demos/astra-work/files/index.html', SENTINELS.astra);
  writeStorage('demos/rejected-work/files/index.html', SENTINELS.rejected);
  writeStorage('demos/withdrawn-work/files/index.html', SENTINELS.withdrawn);
  writeStorage('demos/missing-entry/files/index.html', SENTINELS.missingEntry);
  writeStorage('demos/escape-entry/files/index.html', SENTINELS.escapeEntry);

  writeStorage('media/covers/public-web.webp', 'COVER_WEB_OK');
  writeStorage('media/covers/public-zip.png', 'COVER_ZIP_OK');
  writeStorage('media/thumbs/public-web.webp', 'THUMB_WEB_OK');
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
