// 旧站 SQLite 允许导出清单：按 #834 §2 的试迁范围，只读取明确列出的字段。
//
// 不使用 SELECT *：敏感列即使和允许列同表（例如 users.email / demos.prompt），
// 也不会被查出来，避免“先读出再过滤”把秘密带进内存或日志。
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const ALLOWLIST_VERSION = '834-v1';

/** 每张表：只列允许导出的列；filterColumns 只用于筛选，不写进结果。 */
export const TABLE_SPECS = [
  {
    name: 'demos',
    required: true,
    keyColumns: ['id'],
    columns: [
      'id',
      'slug',
      'title',
      'description',
      'demo_type',
      'entry_file',
      'cover_path',
      'thumbnail_path',
      'status',
      'channel',
      'deleted_at',
      'author_id',
      'published_at',
      'created_at',
      'updated_at',
    ],
  },
  { name: 'demo_stats', keyColumns: ['demo_id'], columns: ['demo_id', 'views', 'downloads'] },
  {
    name: 'prompts',
    keyColumns: ['id'],
    columns: ['id', 'demo_id', 'content'],
    filterColumns: ['is_public'],
    filter: (row) => Number(row.is_public) === 1,
  },
  { name: 'users', keyColumns: ['id'], columns: ['id', 'nickname'] },
  { name: 'models', keyColumns: ['id'], columns: ['id', 'name', 'slug', 'vendor', 'verified'] },
  { name: 'model_aliases', keyColumns: ['id'], columns: ['id', 'model_id', 'alias'] },
  {
    name: 'demo_models',
    keyColumns: ['demo_id', 'model_id'],
    columns: ['demo_id', 'model_id', 'checkpoint', 'unverified'],
  },
  { name: 'tags', keyColumns: ['id'], columns: ['id', 'tag_key', 'value'] },
  { name: 'demo_tags', keyColumns: ['demo_id', 'tag_id'], columns: ['demo_id', 'tag_id'] },
  { name: 'tasks', keyColumns: ['id'], columns: ['id', 'title'] },
  { name: 'demo_tasks', keyColumns: ['demo_id', 'task_id'], columns: ['demo_id', 'task_id'] },
];

/** 已知但不允许导出的表：只记录表名与原因，不读取里面任何一行。 */
export const EXCLUDED_TABLE_REASONS = new Map([
  ['session_logs', 'session-trail'],
  ['demo_timeline', 'session-trail'],
  ['demo_views', 'private-activity'],
  ['notifications', 'private-data'],
  ['audit_log', 'private-data'],
  ['collections', 'private-data'],
  ['collection_items', 'private-data'],
  ['site_settings', 'sensitive-config'],
  ['settings', 'sensitive-config'],
  ['forum_topics', 'unrelated'],
  ['forum_replies', 'unrelated'],
  ['forum_reactions', 'unrelated'],
  ['user_follows', 'private-data'],
  ['demo_ratings', 'private-rating-identity'],
]);

export function isPublicDemo(row) {
  if (!row) return false;
  if (row.status !== 'approved') return false;
  if (row.channel !== 'main') return false;
  if (row.deleted_at !== null && row.deleted_at !== undefined && row.deleted_at !== '') return false;
  return true;
}

export function isValidSlug(slug) {
  if (typeof slug !== 'string') return false;
  if (!slug || slug === '.' || slug === '..') return false;
  if (slug !== slug.trim()) return false;
  return !/[/\\\0]/.test(slug);
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function sortValue(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function compareRowsByKeys(keys) {
  return (a, b) => {
    for (const key of keys) {
      const av = a[key];
      const bv = b[key];
      if (typeof av === 'number' && typeof bv === 'number') {
        if (av !== bv) return av - bv;
        continue;
      }
      const as = sortValue(av);
      const bs = sortValue(bv);
      if (as !== bs) return as < bs ? -1 : 1;
    }
    return 0;
  };
}

function tableNames(db) {
  return new Set(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => row.name),
  );
}

function tableColumns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((row) => row.name));
}

function readTable(db, spec, existingTables, columnsCache) {
  if (!existingTables.has(spec.name)) return { present: false, rows: [], columns: [], missingColumns: [] };
  const present = columnsCache.get(spec.name) ?? tableColumns(db, spec.name);
  columnsCache.set(spec.name, present);
  const selected = spec.columns.filter((column) => present.has(column));
  const missingColumns = spec.columns.filter((column) => !present.has(column));
  const filterColumns = (spec.filterColumns ?? []).filter((column) => present.has(column));
  const queryColumns = [...new Set([...selected, ...filterColumns])];
  if (queryColumns.length === 0) {
    return { present: true, rows: [], columns: selected, missingColumns };
  }
  const orderBy = (spec.keyColumns ?? []).filter((column) => present.has(column));
  const sql =
    `SELECT ${queryColumns.map(quoteIdent).join(', ')} FROM ${quoteIdent(spec.name)}` +
    (orderBy.length ? ` ORDER BY ${orderBy.map(quoteIdent).join(', ')}` : '');
  const rawRows = db.prepare(sql).all();
  const rows = rawRows
    .filter((row) => (spec.filter ? spec.filter(row) : true))
    .map((row) => {
      const out = {};
      for (const column of selected) out[column] = row[column] ?? null;
      return out;
    })
    .sort(compareRowsByKeys(spec.keyColumns ?? selected));
  return { present: true, rows, columns: selected, missingColumns };
}

function idKey(value) {
  return value === null || value === undefined ? null : String(value);
}

function countByReason(items, reasonOf) {
  const counts = {};
  for (const item of items) {
    const reason = reasonOf(item);
    counts[reason] = (counts[reason] ?? 0) + 1;
  }
  return counts;
}

/**
 * 从允许表原始行里挑出给定公开作品集合及其引用到的作者/模型/标签/题目/提示词/汇总统计。
 * 抽取快照与变更重核后的二次筛选共用这一处，避免两处口径漂移。
 */
export function buildPublicTablesFromRaw(publicDemos, raw) {
  const publicIds = new Set(publicDemos.map((row) => idKey(row.id)));
  const danglingRelations = [];
  const rawModels = raw.models ?? [];
  const modelIdsInTable = new Set(rawModels.map((row) => idKey(row.id)));

  const demoModels = (raw.demo_models ?? []).filter((row) => {
    if (!publicIds.has(idKey(row.demo_id))) return false;
    if (modelIdsInTable.has(idKey(row.model_id))) return true;
    danglingRelations.push({ table: 'demo_models', demo_id: row.demo_id, ref: row.model_id });
    return false;
  });
  const modelIds = new Set(demoModels.map((row) => idKey(row.model_id)));
  const models = rawModels.filter((row) => modelIds.has(idKey(row.id)));
  const existingModelIds = new Set(models.map((row) => idKey(row.id)));
  const modelAliases = (raw.model_aliases ?? []).filter((row) =>
    existingModelIds.has(idKey(row.model_id)),
  );

  const tagIdsInTable = new Set((raw.tags ?? []).map((row) => idKey(row.id)));
  const demoTags = (raw.demo_tags ?? []).filter((row) => {
    if (!publicIds.has(idKey(row.demo_id))) return false;
    if (tagIdsInTable.has(idKey(row.tag_id))) return true;
    danglingRelations.push({ table: 'demo_tags', demo_id: row.demo_id, ref: row.tag_id });
    return false;
  });
  const tagIds = new Set(demoTags.map((row) => idKey(row.tag_id)));
  const tags = (raw.tags ?? []).filter((row) => tagIds.has(idKey(row.id)));

  const taskIdsInTable = new Set((raw.tasks ?? []).map((row) => idKey(row.id)));
  const demoTasks = (raw.demo_tasks ?? []).filter((row) => {
    if (!publicIds.has(idKey(row.demo_id))) return false;
    if (taskIdsInTable.has(idKey(row.task_id))) return true;
    danglingRelations.push({ table: 'demo_tasks', demo_id: row.demo_id, ref: row.task_id });
    return false;
  });
  const taskIds = new Set(demoTasks.map((row) => idKey(row.task_id)));
  const tasks = (raw.tasks ?? []).filter((row) => taskIds.has(idKey(row.id)));

  const authorIds = new Set(
    publicDemos.map((row) => idKey(row.author_id)).filter((key) => key !== null),
  );
  const users = (raw.users ?? []).filter((row) => authorIds.has(idKey(row.id)));
  const demoStats = (raw.demo_stats ?? []).filter((row) => publicIds.has(idKey(row.demo_id)));
  // readTable 已按 is_public=1 过滤；这里只保留公开作品的提示词。
  const prompts = (raw.prompts ?? []).filter((row) => publicIds.has(idKey(row.demo_id)));

  return {
    tables: {
      demos: publicDemos,
      demo_stats: demoStats,
      prompts,
      users,
      models,
      model_aliases: modelAliases,
      demo_models: demoModels,
      tags,
      demo_tags: demoTags,
      tasks,
      demo_tasks: demoTasks,
    },
    danglingRelations,
  };
}

/**
 * 从一份快照读取允许字段并做公开范围筛选。
 * 快照本身仍是只读打开；所有过滤都在内存里按 #834 §2 规则完成。
 */
export function extractAllowedDataset(snapshotPath) {
  const db = new DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const existingTables = tableNames(db);
    const columnsCache = new Map();
    const read = {};
    const meta = {
      presentTables: [...existingTables].sort(),
      columnsUsed: {},
      missingColumns: {},
      missingTables: [],
    };
    for (const spec of TABLE_SPECS) {
      const result = readTable(db, spec, existingTables, columnsCache);
      read[spec.name] = result.rows;
      meta.columnsUsed[spec.name] = result.columns;
      if (result.missingColumns.length > 0) meta.missingColumns[spec.name] = result.missingColumns;
      if (!result.present) {
        if (spec.required) throw new Error(`旧站数据库缺少必需表：${spec.name}`);
        meta.missingTables.push(spec.name);
      }
    }

    const specNames = new Set(TABLE_SPECS.map((spec) => spec.name));
    const excludedTables = [];
    const unknownTables = [];
    for (const table of [...existingTables].sort()) {
      if (specNames.has(table)) continue;
      if (EXCLUDED_TABLE_REASONS.has(table)) {
        excludedTables.push({ table, reason: EXCLUDED_TABLE_REASONS.get(table) });
      } else {
        unknownTables.push({ table, reason: 'not-in-allowlist' });
      }
    }

    const rawDemos = read.demos;
    const candidateRows = rawDemos.filter(isPublicDemo);
    const publicDemos = [];
    const quarantinedCandidates = [];
    for (const row of candidateRows) {
      if (row.id === null || row.id === undefined || !isValidSlug(row.slug)) {
        quarantinedCandidates.push({
          workId: row.id ?? null,
          slug: row.slug ?? null,
          reason: !isValidSlug(row.slug) ? 'invalid-slug' : 'invalid-id',
        });
        continue;
      }
      publicDemos.push(row);
    }
    const excludedDemos = rawDemos
      .filter((row) => !isPublicDemo(row))
      .map((row) => ({
        id: row.id ?? null,
        slug: row.slug ?? null,
        reason:
          row.deleted_at !== null && row.deleted_at !== undefined && row.deleted_at !== ''
            ? 'deleted'
            : row.channel !== 'main'
              ? 'non-main-channel'
              : row.status !== 'approved'
                ? `status-${row.status ?? 'unknown'}`
                : 'non-public',
      }))
      .sort(compareRowsByKeys(['id']));

    const { tables, danglingRelations } = buildPublicTablesFromRaw(publicDemos, read);

    return {
      allowlistVersion: ALLOWLIST_VERSION,
      candidateDemos: candidateRows,
      publicDemos,
      quarantinedCandidates,
      excludedDemos,
      excludedDemoReasons: countByReason(excludedDemos, (item) => item.reason),
      tables,
      meta,
      excludedTables,
      unknownTables,
      danglingRelations,
    };
  } finally {
    db.close();
  }
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * 每件公开作品 + 它引用的作者/模型/标签/题目/提示词/汇总统计的指纹。
 * 变更重核用它判断一个对象在两次快照之间是否被编辑，以及共享实体被改时哪些作品受影响。
 */
export function workFingerprints(dataset) {
  const byKey = (rows, field, key) => rows.filter((row) => idKey(row[field]) === key);
  const map = new Map();
  for (const work of dataset.tables.demos) {
    const key = idKey(work.id);
    const demoModels = byKey(dataset.tables.demo_models, 'demo_id', key).sort(
      compareRowsByKeys(['model_id']),
    );
    const modelIds = new Set(demoModels.map((row) => idKey(row.model_id)));
    const models = dataset.tables.models
      .filter((row) => modelIds.has(idKey(row.id)))
      .sort(compareRowsByKeys(['id']));
    const modelAliases = dataset.tables.model_aliases
      .filter((row) => modelIds.has(idKey(row.model_id)))
      .sort(compareRowsByKeys(['id']));
    const demoTags = byKey(dataset.tables.demo_tags, 'demo_id', key).sort(
      compareRowsByKeys(['tag_id']),
    );
    const tagIds = new Set(demoTags.map((row) => idKey(row.tag_id)));
    const tags = dataset.tables.tags
      .filter((row) => tagIds.has(idKey(row.id)))
      .sort(compareRowsByKeys(['id']));
    const demoTasks = byKey(dataset.tables.demo_tasks, 'demo_id', key).sort(
      compareRowsByKeys(['task_id']),
    );
    const taskIds = new Set(demoTasks.map((row) => idKey(row.task_id)));
    const tasks = dataset.tables.tasks
      .filter((row) => taskIds.has(idKey(row.id)))
      .sort(compareRowsByKeys(['id']));
    const prompts = byKey(dataset.tables.prompts, 'demo_id', key).sort(compareRowsByKeys(['id']));
    const stats = byKey(dataset.tables.demo_stats, 'demo_id', key).sort(
      compareRowsByKeys(['demo_id']),
    );
    const author = dataset.tables.users.find((row) => idKey(row.id) === idKey(work.author_id)) ?? null;
    const payload = {
      work,
      author,
      stats,
      prompts,
      demoModels,
      models,
      modelAliases,
      demoTags,
      tags,
      demoTasks,
      tasks,
    };
    map.set(key, {
      workId: work.id,
      slug: work.slug,
      fingerprint: createHash('sha256').update(canonicalJson(payload)).digest('hex'),
      title: work.title,
    });
  }
  return map;
}

/** 把行序列化成确定性 JSONL；表/列顺序固定，便于摘要可复现。 */
export function serializeTable(spec, rows) {
  const lines = rows.map((row) => {
    const ordered = {};
    for (const column of spec.columns) {
      if (Object.prototype.hasOwnProperty.call(row, column)) ordered[column] = row[column];
    }
    return JSON.stringify(ordered);
  });
  const text = lines.length ? `${lines.join('\n')}\n` : '';
  return {
    text,
    bytes: Buffer.byteLength(text),
    sha256: createHash('sha256').update(text).digest('hex'),
    rowCount: rows.length,
  };
}
