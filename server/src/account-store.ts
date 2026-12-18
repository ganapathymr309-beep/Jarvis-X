import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import bcrypt from "bcryptjs";

export type PublicUser = { id: string; name: string; email: string };

export type UserPreferences = {
  theme: string;
  accentColor: string;
  fontSize: string;
  interfaceDensity: string;
  assistantName: string;
  assistantPersonality: string;
  responseTone: string;
  modelPreference: "auto" | "ollama" | "openrouter";
  language: string;
  voiceURI: string;
  wakeWordEnabled: boolean;
  layoutConfiguration: Record<string, unknown>;
};

const DEFAULT_PREFERENCES: UserPreferences = {
  theme: "jarvis-classic",
  accentColor: "#5ce1e6",
  fontSize: "medium",
  interfaceDensity: "comfortable",
  assistantName: "JARVIS",
  assistantPersonality: "calm",
  responseTone: "professional",
  modelPreference: "auto",
  language: "en-US",
  voiceURI: "",
  wakeWordEnabled: false,
  layoutConfiguration: {}
};

export class AccountStore {
  private readonly database: DatabaseSync;
  private readonly sessions = new Map<string, { userId: string; expiresAt: number }>();

  constructor(databasePath = resolve(process.cwd(), "data", "jarvis-accounts.sqlite")) {
    if (databasePath !== ":memory:") mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_preferences (
        user_id TEXT PRIMARY KEY,
        theme TEXT NOT NULL,
        accent_color TEXT NOT NULL,
        font_size TEXT NOT NULL,
        interface_density TEXT NOT NULL,
        assistant_name TEXT NOT NULL,
        assistant_personality TEXT NOT NULL,
        response_tone TEXT NOT NULL,
        model_preference TEXT NOT NULL,
        language TEXT NOT NULL,
        voice_uri TEXT NOT NULL,
        wake_word_enabled INTEGER NOT NULL,
        layout_configuration TEXT NOT NULL,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        content TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        token_usage TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS connected_devices (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        device_type TEXT NOT NULL,
        pairing_code TEXT,
        pairing_expires_at INTEGER,
        credential TEXT,
        paired_at TEXT,
        last_seen TEXT,
        connection_status TEXT NOT NULL DEFAULT 'offline',
        revoked_at TEXT,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      `);
    try {
      this.database.prepare("SELECT credential_hash FROM connected_devices").get();
    } catch {
      this.database.exec("ALTER TABLE connected_devices ADD COLUMN credential_hash TEXT");
    }
    this.database.exec(`
      CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations(user_id);
    `);
  }

  async register(name: string, email: string, password: string): Promise<{ user: PublicUser; sessionId: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const existing = this.database.prepare("SELECT id FROM users WHERE email = ?").get(normalizedEmail);
    if (existing) throw new AccountStoreError("EMAIL_IN_USE", "An account with this email already exists.", 409);
    const passwordHash = await bcrypt.hash(password, 12);
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database.prepare(
      "INSERT INTO users (id, name, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(id, name.trim(), normalizedEmail, passwordHash, now, now);
    this.savePreferences(id, DEFAULT_PREFERENCES);
    const sessionId = this.createSession(id);
    return { user: { id, name: name.trim(), email: normalizedEmail }, sessionId };
  }

  async login(email: string, password: string): Promise<{ user: PublicUser; sessionId: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const row = this.database.prepare(
      "SELECT id, name, email, password_hash FROM users WHERE email = ?"
    ).get(normalizedEmail) as { id: string; name: string; email: string; password_hash: string } | undefined;
    if (!row || !(await bcrypt.compare(password, row.password_hash))) {
      throw new AccountStoreError("INVALID_CREDENTIALS", "Email or password is incorrect.", 401);
    }
    return {
      user: { id: row.id, name: row.name, email: row.email },
      sessionId: this.createSession(row.id)
    };
  }

  getUser(sessionId: string): PublicUser | undefined {
    const session = this.getSession(sessionId);
    if (!session) return undefined;
    const row = this.database.prepare("SELECT id, name, email FROM users WHERE id = ?").get(session.userId) as
      | { id: string; name: string; email: string }
      | undefined;
    return row;
  }

  logout(sessionId: string) {
    this.sessions.delete(sessionId);
    this.database.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
  }

  revokeAllForUser(userId: string) {
    this.database.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    for (const [id, session] of this.sessions) if (session.userId === userId) this.sessions.delete(id);
  }

  getPreferences(userId: string): UserPreferences {
    const row = this.database.prepare(`
      SELECT theme, accent_color, font_size, interface_density, assistant_name,
             assistant_personality, response_tone, model_preference, language,
             voice_uri, wake_word_enabled, layout_configuration
      FROM user_preferences WHERE user_id = ?
    `).get(userId) as Record<string, string | number> | undefined;
    if (!row) return { ...DEFAULT_PREFERENCES, layoutConfiguration: {} };
    let layout: Record<string, unknown> = {};
    try { layout = JSON.parse(String(row.layout_configuration || "{}")) as Record<string, unknown>; } catch {}
    return {
      theme: String(row.theme),
      accentColor: String(row.accent_color),
      fontSize: String(row.font_size),
      interfaceDensity: String(row.interface_density),
      assistantName: String(row.assistant_name),
      assistantPersonality: String(row.assistant_personality),
      responseTone: String(row.response_tone),
      modelPreference: String(row.model_preference) as UserPreferences["modelPreference"],
      language: String(row.language),
      voiceURI: String(row.voice_uri),
      wakeWordEnabled: Number(row.wake_word_enabled) === 1,
      layoutConfiguration: layout
    };
  }

  savePreferences(userId: string, preferences: UserPreferences) {
    this.database.prepare(`
      INSERT INTO user_preferences (
        user_id, theme, accent_color, font_size, interface_density,
        assistant_name, assistant_personality, response_tone, model_preference,
        language, voice_uri, wake_word_enabled, layout_configuration
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        theme=excluded.theme, accent_color=excluded.accent_color,
        font_size=excluded.font_size, interface_density=excluded.interface_density,
        assistant_name=excluded.assistant_name,
        assistant_personality=excluded.assistant_personality,
        response_tone=excluded.response_tone,
        model_preference=excluded.model_preference, language=excluded.language,
        voice_uri=excluded.voice_uri, wake_word_enabled=excluded.wake_word_enabled,
        layout_configuration=excluded.layout_configuration
    `).run(
      userId, preferences.theme, preferences.accentColor, preferences.fontSize,
      preferences.interfaceDensity, preferences.assistantName,
      preferences.assistantPersonality, preferences.responseTone,
      preferences.modelPreference, preferences.language, preferences.voiceURI,
      preferences.wakeWordEnabled ? 1 : 0,
      JSON.stringify(preferences.layoutConfiguration)
    );
  }

  createConversation(userId: string, title: string) {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database.prepare(
      "INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    ).run(id, userId, title.slice(0, 200), now, now);
    return { id, title, createdAt: now, updatedAt: now };
  }

  saveMessage(conversationId: string, userId: string, role: "user" | "assistant", content: string, provider?: string, model?: string, tokenUsage?: unknown) {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database.prepare(`
      INSERT INTO messages (id, conversation_id, user_id, role, content, provider, model, token_usage, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, conversationId, userId, role, content.slice(0, 12000), provider ?? null, model ?? null, tokenUsage ? JSON.stringify(tokenUsage) : null, now);
    this.database.prepare("UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?").run(now, conversationId, userId);
  }

  createDevicePairing(userId: string, deviceName: string) {
    const code = String(randomInt(100000, 1000000));
    const id = randomUUID();
    const expiresAt = Date.now() + 10 * 60 * 1000;
    this.database.prepare(`
      INSERT INTO connected_devices (id, user_id, device_name, device_type, pairing_code, pairing_expires_at, connection_status)
      VALUES (?, ?, ?, 'windows', ?, ?, 'pairing')
    `).run(id, userId, deviceName.slice(0, 80), code, expiresAt);
    return { deviceId: id, code, expiresAt };
  }

  pairDevice(code: string, deviceName: string) {
    const row = this.database.prepare(`
      SELECT id, user_id AS userId, pairing_expires_at AS expiresAt
      FROM connected_devices
      WHERE pairing_code = ? AND revoked_at IS NULL
    `).get(code) as { id: string; userId: string; expiresAt: number } | undefined;
    if (!row || row.expiresAt <= Date.now()) {
      throw new AccountStoreError("PAIRING_CODE_INVALID", "The pairing code is invalid or expired.", 400);
    }
    const credential = randomBytes(32).toString("base64url");
    const credentialHash = createHash("sha256").update(credential).digest("hex");
    this.database.prepare(`
      UPDATE connected_devices
      SET device_name=?, credential=NULL, credential_hash=?, pairing_code=NULL, pairing_expires_at=NULL,
          paired_at=?, last_seen=?, connection_status='offline'
      WHERE id=?
    `).run(deviceName.slice(0, 80), credentialHash, new Date().toISOString(), new Date().toISOString(), row.id);
    return { deviceId: row.id, userId: row.userId, credential };
  }

  validateDeviceCredential(deviceId: string, credential: string) {
    const row = this.database.prepare(`
      SELECT id, user_id AS userId, device_name AS deviceName, credential_hash AS credentialHash
      FROM connected_devices
      WHERE id=? AND revoked_at IS NULL
    `).get(deviceId) as { id: string; userId: string; deviceName: string; credentialHash: string } | undefined;
    if (!row) return undefined;
    const supplied = createHash("sha256").update(credential).digest();
    const stored = Buffer.from(row.credentialHash || "", "hex");
    if (stored.length !== supplied.length || !timingSafeEqual(stored, supplied)) return undefined;
    this.database.prepare(
      "UPDATE connected_devices SET last_seen=?, connection_status='online' WHERE id=?"
    ).run(new Date().toISOString(), row.id);
    return row;
  }

  listDevices(userId: string) {
    return this.database.prepare(`
      SELECT id, device_name AS deviceName, device_type AS deviceType,
             paired_at AS pairedAt, last_seen AS lastSeen,
             connection_status AS connectionStatus, revoked_at AS revokedAt
      FROM connected_devices WHERE user_id=? AND revoked_at IS NULL
      ORDER BY paired_at DESC
    `).all(userId);
  }

  revokeDevice(userId: string, deviceId: string) {
    const result = this.database.prepare(`
      UPDATE connected_devices SET revoked_at=?, connection_status='revoked', credential=NULL, credential_hash=NULL
      WHERE id=? AND user_id=? AND revoked_at IS NULL
    `).run(new Date().toISOString(), deviceId, userId);
    return result.changes === 1;
  }

  listConversations(userId: string) {
    return (this.database.prepare(
      "SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100"
    ).all(userId) as Array<{ id: string; title: string; createdAt: string; updatedAt: string }>);
  }

  close() { this.database.close(); }

  private createSession(userId: string) {
    const id = randomUUID();
    const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
    this.database.prepare(
      "INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
    ).run(id, userId, expiresAt, new Date().toISOString());
    this.sessions.set(id, { userId, expiresAt });
    return id;
  }

  private getSession(sessionId: string) {
    const memory = this.sessions.get(sessionId);
    if (memory) {
      if (memory.expiresAt > Date.now()) return memory;
      this.sessions.delete(sessionId);
    }
    const row = this.database.prepare(
      "SELECT user_id AS userId, expires_at AS expiresAt FROM sessions WHERE id = ?"
    ).get(sessionId) as { userId: string; expiresAt: number } | undefined;
    if (!row || row.expiresAt <= Date.now()) {
      if (row) this.database.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
      return undefined;
    }
    this.sessions.set(sessionId, row);
    return row;
  }
}

export class AccountStoreError extends Error {
  constructor(readonly code: string, message: string, readonly httpStatus: number) {
    super(message);
    this.name = "AccountStoreError";
  }
}

export function sessionCookieName() { return "jarvis_session"; }
