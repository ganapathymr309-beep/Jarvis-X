import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const dataDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../../../data");
const defaultDatabasePath = resolve(dataDirectory, "agent-memories.sqlite");
const legacyJsonPath = resolve(dataDirectory, "agent-memories.json");

export const memoryKindSchema = z.enum([
  "preference",
  "project",
  "conversation_summary",
  "task_summary",
  "context"
]);
export type MemoryKind = z.infer<typeof memoryKindSchema>;

export type ApprovedMemory = {
  id: string;
  sessionId: string;
  content: string;
  tags: string[];
  kind: MemoryKind;
  sourceTaskId?: string;
  approved: true;
  createdAt: string;
  updatedAt: string;
};

export interface MemoryStore {
  count(sessionId: string): Promise<number>;
  list(sessionId: string, limit?: number): Promise<ApprovedMemory[]>;
  search(sessionId: string, query: string, limit?: number): Promise<ApprovedMemory[]>;
  get(sessionId: string, id: string): Promise<ApprovedMemory | undefined>;
  save(
    sessionId: string,
    content: string,
    tags: string[],
    sourceTaskId: string,
    createdAt: string,
    kind?: MemoryKind
  ): Promise<ApprovedMemory>;
  update(
    sessionId: string,
    id: string,
    content: string,
    tags: string[],
    kind: MemoryKind,
    updatedAt: string
  ): Promise<ApprovedMemory | undefined>;
  delete(sessionId: string, id: string): Promise<boolean>;
  close(): void;
}

const storedMemorySchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().min(1).max(128),
  content: z.string().min(1).max(2000),
  tags: z.array(z.string().min(1).max(40)).max(8),
  kind: memoryKindSchema.default("context"),
  sourceTaskId: z.string().min(1).max(100).optional(),
  approved: z.literal(true),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime().optional()
}).strict();

const legacyStateSchema = z.array(storedMemorySchema).max(5000);
const memoryContentSchema = z.string().trim().min(1).max(2000);
const memoryTagsSchema = z.array(z.string().trim().min(1).max(40)).max(8);

type MemoryRow = {
  id: string;
  session_id: string;
  content: string;
  tags_json: string;
  kind: string;
  source_task_id: string | null;
  approved: number;
  created_at: string;
  updated_at: string;
};

export function assertSafeMemoryContent(content: string) {
  if (/(?:api[_ -]?key|password|passphrase|access[_ -]?token|private[_ -]?key|secret)\s*[:=]\s*\S+/i.test(content)) {
    throw new Error("Credential-like secrets cannot be saved to JARVIS memory.");
  }
}

export class SQLiteMemoryStore implements MemoryStore {
  private readonly database: DatabaseSync;

  constructor(databasePath = defaultDatabasePath, migrateFromJson = legacyJsonPath) {
    if (databasePath !== ":memory:") mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL,
        content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 2000),
        tags_json TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'context' CHECK(kind IN ('preference', 'project', 'conversation_summary', 'task_summary', 'context')),
        source_task_id TEXT,
        approved INTEGER NOT NULL DEFAULT 1 CHECK(approved = 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS memories_session_created_idx ON memories(session_id, created_at DESC);
    `);
    if (databasePath !== ":memory:") this.importLegacyJson(migrateFromJson);
  }

  async list(sessionId: string, limit = 100) {
    const rows = this.database.prepare(`
      SELECT id, session_id, content, tags_json, kind, source_task_id, approved, created_at, updated_at
      FROM memories WHERE session_id = ? ORDER BY created_at DESC LIMIT ?
    `).all(sessionId, checkedLimit(limit)) as unknown as MemoryRow[];
    return rows.map(toMemory);
  }

  async count(sessionId: string) {
    const row = this.database.prepare("SELECT COUNT(*) AS count FROM memories WHERE session_id = ?").get(sessionId) as { count: number };
    return row.count;
  }

  async search(sessionId: string, query: string, limit = 10) {
    const terms = searchTerms(query);
    if (terms.length === 0) return [];
    const conditions = terms.map(() =>
      "(instr(lower(content), ?) > 0 OR lower(tags_json) LIKE ? ESCAPE '!' OR instr(lower(kind), ?) > 0)"
    ).join(" OR ");
    const score = terms.map(() =>
      "(CASE WHEN instr(lower(content), ?) > 0 THEN 2 ELSE 0 END + CASE WHEN lower(tags_json) LIKE ? ESCAPE '!' THEN 1 ELSE 0 END + CASE WHEN instr(lower(kind), ?) > 0 THEN 1 ELSE 0 END)"
    ).join(" + ");
    const whereParameters = terms.flatMap((term) => [term, `%${escapeLike(term)}%`, term]);
    const scoreParameters = terms.flatMap((term) => [term, `%${escapeLike(term)}%`, term]);
    const rows = this.database.prepare(`
      SELECT id, session_id, content, tags_json, kind, source_task_id, approved, created_at, updated_at
      FROM memories
      WHERE session_id = ? AND (${conditions})
      ORDER BY (${score}) DESC, created_at DESC
      LIMIT ?
    `).all(
      sessionId,
      ...whereParameters,
      ...scoreParameters,
      checkedLimit(limit)
    ) as unknown as MemoryRow[];
    return rows.map(toMemory);
  }

  async get(sessionId: string, id: string) {
    const row = this.database.prepare(`
      SELECT id, session_id, content, tags_json, kind, source_task_id, approved, created_at, updated_at
      FROM memories WHERE session_id = ? AND id = ?
    `).get(sessionId, id) as unknown as MemoryRow | undefined;
    return row ? toMemory(row) : undefined;
  }

  async save(
    sessionId: string,
    content: string,
    tags: string[],
    sourceTaskId: string,
    createdAt: string,
    kind: MemoryKind = "context"
  ) {
    const normalizedContent = memoryContentSchema.parse(content);
    const normalizedTags = memoryTagsSchema.parse(tags);
    assertSafeMemoryContent(normalizedContent);
    const parsedKind = memoryKindSchema.parse(kind);
    const id = randomUUID();
    this.database.prepare(`
      INSERT INTO memories (id, session_id, content, tags_json, kind, source_task_id, approved, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(id, sessionId, normalizedContent, JSON.stringify(normalizedTags), parsedKind, sourceTaskId, createdAt, createdAt);
    const saved = await this.get(sessionId, id);
    if (!saved) throw new Error("The saved memory could not be read back from SQLite.");
    return saved;
  }

  async update(sessionId: string, id: string, content: string, tags: string[], kind: MemoryKind, updatedAt: string) {
    const normalizedContent = memoryContentSchema.parse(content);
    const normalizedTags = memoryTagsSchema.parse(tags);
    assertSafeMemoryContent(normalizedContent);
    const parsedKind = memoryKindSchema.parse(kind);
    const result = this.database.prepare(`
      UPDATE memories SET content = ?, tags_json = ?, kind = ?, updated_at = ?
      WHERE session_id = ? AND id = ?
    `).run(normalizedContent, JSON.stringify(normalizedTags), parsedKind, updatedAt, sessionId, id);
    if (result.changes === 0) return undefined;
    return this.get(sessionId, id);
  }

  async delete(sessionId: string, id: string) {
    const result = this.database.prepare("DELETE FROM memories WHERE session_id = ? AND id = ?").run(sessionId, id);
    return result.changes > 0;
  }

  close() {
    this.database.close();
  }

  private importLegacyJson(path: string) {
    const version = this.database.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version.user_version >= 1) return;
    if (!existsSync(path)) {
      this.database.exec("PRAGMA user_version = 1");
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(readFileSync(path, "utf8")) as unknown;
    } catch {
      throw new Error("Legacy JARVIS memory data is not valid JSON and could not be migrated.");
    }
    const parsed = legacyStateSchema.safeParse(parsedJson);
    if (!parsed.success) throw new Error("Legacy JARVIS memory data is invalid and could not be migrated.");
    const insert = this.database.prepare(`
      INSERT OR IGNORE INTO memories (id, session_id, content, tags_json, kind, source_task_id, approved, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    this.database.exec("BEGIN");
    try {
      for (const memory of parsed.data) {
        assertSafeMemoryContent(memory.content);
        insert.run(
          memory.id,
          memory.sessionId,
          memory.content,
          JSON.stringify(memory.tags),
          memory.kind,
          memory.sourceTaskId ?? null,
          memory.createdAt,
          memory.updatedAt ?? memory.createdAt
        );
      }
      this.database.exec("COMMIT");
      this.database.exec("PRAGMA user_version = 1");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

export class FileMemoryStore extends SQLiteMemoryStore {
  constructor(databasePath = defaultDatabasePath, migrateFromJson = legacyJsonPath) {
    super(databasePath, migrateFromJson);
  }
}

export class InMemoryMemoryStore extends SQLiteMemoryStore {
  constructor() {
    super(":memory:", "");
  }
}

function toMemory(row: MemoryRow): ApprovedMemory {
  const parsedTags = memoryTagsSchema.safeParse(JSON.parse(row.tags_json) as unknown);
  if (!parsedTags.success || !memoryKindSchema.safeParse(row.kind).success || row.approved !== 1) {
    throw new Error("A persisted JARVIS memory record is invalid.");
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    content: row.content,
    tags: parsedTags.data,
    kind: row.kind as MemoryKind,
    ...(row.source_task_id ? { sourceTaskId: row.source_task_id } : {}),
    approved: true,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function checkedLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) {
    throw new Error("Memory query limit must be between 1 and 5000.");
  }
  return limit;
}

function searchTerms(query: string) {
  return Array.from(new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? [])).slice(0, 12);
}

function escapeLike(value: string) {
  return value.replace(/[!%_]/g, (character) => `!${character}`);
}
