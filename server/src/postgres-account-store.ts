import pg from "pg";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PublicUser, UserPreferences } from "./account-store.js";
import { AccountStoreError } from "./account-store.js";

const { Pool } = pg;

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

export class PostgresAccountStore {
  readonly pool: InstanceType<typeof Pool>;

  constructor(databaseUrl: string) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: true } : undefined,
      max: 10,
      idleTimeoutMillis: 30_000
    });
  }

  async healthCheck() {
    await this.pool.query("SELECT 1");
  }

  async register(name: string, email: string, password: string): Promise<{ user: PublicUser; sessionId: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const passwordHash = await bcrypt.hash(password, 12);
    const id = randomUUID();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO users (id, name, email, password_hash) VALUES ($1, $2, $3, $4)",
        [id, name.trim(), normalizedEmail, passwordHash]
      );
      await client.query(
        `INSERT INTO user_preferences (
          user_id, theme, accent_color, font_settings, layout_configuration,
          assistant_name, assistant_personality, wake_word_enabled, model_preference,
          language_preference
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id, DEFAULT_PREFERENCES.theme, DEFAULT_PREFERENCES.accentColor,
          JSON.stringify({ fontSize: DEFAULT_PREFERENCES.fontSize, interfaceDensity: DEFAULT_PREFERENCES.interfaceDensity }),
          JSON.stringify(DEFAULT_PREFERENCES.layoutConfiguration),
          DEFAULT_PREFERENCES.assistantName, DEFAULT_PREFERENCES.assistantPersonality,
          DEFAULT_PREFERENCES.wakeWordEnabled, DEFAULT_PREFERENCES.modelPreference, DEFAULT_PREFERENCES.language]
      );
      const sessionId = await this.createSession(client, id);
      await client.query("COMMIT");
      return { user: { id, name: name.trim(), email: normalizedEmail }, sessionId };
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505") {
        throw new AccountStoreError("EMAIL_IN_USE", "An account with this email already exists.", 409);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async login(email: string, password: string): Promise<{ user: PublicUser; sessionId: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const result = await this.pool.query(
      "SELECT id, name, email, password_hash FROM users WHERE email=$1",
      [normalizedEmail]
    );
    const row = result.rows[0] as { id: string; name: string; email: string; password_hash: string } | undefined;
    if (!row || !(await bcrypt.compare(password, row.password_hash))) {
      throw new AccountStoreError("INVALID_CREDENTIALS", "Email or password is incorrect.", 401);
    }
    const client = await this.pool.connect();
    try {
      const sessionId = await this.createSession(client, row.id);
      return { user: { id: row.id, name: row.name, email: row.email }, sessionId };
    } finally {
      client.release();
    }
  }

  async getUser(sessionId: string): Promise<PublicUser | undefined> {
    const result = await this.pool.query(
      `SELECT u.id, u.name, u.email
       FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.id=$1 AND s.expires_at > NOW()`,
      [sessionId]
    );
    return result.rows[0] as PublicUser | undefined;
  }

  async logout(sessionId: string) {
    await this.pool.query("DELETE FROM sessions WHERE id=$1", [sessionId]);
  }

  async getPreferences(userId: string): Promise<UserPreferences> {
    const result = await this.pool.query(
      `SELECT theme, accent_color, font_settings, layout_configuration,
              assistant_name, assistant_personality, voice_preference,
              model_preference, language_preference, wake_word_enabled
       FROM user_preferences WHERE user_id=$1`,
      [userId]
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) return DEFAULT_PREFERENCES;
    const font = (row.font_settings as Record<string, unknown> | null) || {};
    return {
      theme: String(row.theme),
      accentColor: String(row.accent_color),
      fontSize: (font.fontSize === "small" || font.fontSize === "large") ? font.fontSize : "medium",
      interfaceDensity: (font.interfaceDensity === "compact" || font.interfaceDensity === "expanded")
        ? font.interfaceDensity : "comfortable",
      assistantName: String(row.assistant_name),
      assistantPersonality: String(row.assistant_personality),
      responseTone: "professional",
      modelPreference: String(row.model_preference) as UserPreferences["modelPreference"],
      language: String(row.language_preference),
      voiceURI: typeof row.voice_preference === "string" ? row.voice_preference : "",
      wakeWordEnabled: Boolean(row.wake_word_enabled),
      layoutConfiguration: (row.layout_configuration as Record<string, unknown>) || {}
    };
  }

  async savePreferences(userId: string, preferences: UserPreferences) {
    await this.pool.query(
      `UPDATE user_preferences SET
        theme=$2, accent_color=$3,
        font_settings=$4, layout_configuration=$5,
        assistant_name=$6, assistant_personality=$7,
        selected_voice=$8, voice_preference=$9,
        wake_word_enabled=$10, model_preference=$11,
        language_preference=$12, updated_at=NOW()
       WHERE user_id=$1`,
      [userId, preferences.theme, preferences.accentColor,
        JSON.stringify({ fontSize: preferences.fontSize, interfaceDensity: preferences.interfaceDensity }),
        JSON.stringify(preferences.layoutConfiguration),
        preferences.assistantName, preferences.assistantPersonality,
        preferences.voiceURI, preferences.voiceURI,
        preferences.wakeWordEnabled, preferences.modelPreference, preferences.language]
    );
  }

  async createConversation(userId: string, title: string) {
    const id = randomUUID();
    const result = await this.pool.query(
      "INSERT INTO conversations (id,user_id,title) VALUES ($1,$2,$3) RETURNING id,title,created_at,updated_at",
      [id, userId, title.slice(0, 200)]
    );
    return result.rows[0];
  }

  async saveMessage(conversationId: string, userId: string, role: "user" | "assistant", content: string, provider?: string, model?: string, tokenUsage?: unknown) {
    await this.pool.query(
      `INSERT INTO messages (id,conversation_id,user_id,role,content,provider,model,token_usage)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), conversationId, userId, role, content.slice(0, 12000),
        provider ?? null, model ?? null, tokenUsage ? JSON.stringify(tokenUsage) : null]
    );
  }

  async listConversations(userId: string) {
    const result = await this.pool.query(
      "SELECT id,title,created_at AS created_at,updated_at AS updated_at FROM conversations WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 100",
      [userId]
    );
    return result.rows;
  }

  async createDevicePairing(userId: string, deviceName: string) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO connected_devices (
        id,user_id,device_name,device_type,pairing_code,pairing_expires_at,connection_status
      ) VALUES ($1,$2,$3,'windows',$4,NOW()+INTERVAL '10 minutes','pairing')`,
      [id, userId, deviceName.slice(0, 80), code]
    );
    return { deviceId: id, code, expiresAt: Date.now() + 10 * 60 * 1000 };
  }

  async pairDevice(code: string, deviceName: string) {
    const result = await this.pool.query(
      `SELECT id,user_id AS "userId",pairing_expires_at AS "expiresAt"
       FROM connected_devices
       WHERE pairing_code=$1 AND pairing_expires_at>NOW() AND revoked_at IS NULL`,
      [code]
    );
    const row = result.rows[0] as { id: string; userId: string } | undefined;
    if (!row) throw new AccountStoreError("PAIRING_CODE_INVALID", "The pairing code is invalid or expired.", 400);
    const credential = randomBytes(32).toString("base64url");
    const credentialHash = createHash("sha256").update(credential).digest();
    await this.pool.query(
      `UPDATE connected_devices SET
        device_name=$2, credential_hash=$3, pairing_code=NULL,
        pairing_expires_at=NULL, paired_at=NOW(), last_seen=NOW(),
        connection_status='offline'
       WHERE id=$1`,
      [row.id, deviceName.slice(0, 80), credentialHash.toString("hex")]
    );
    return { deviceId: row.id, userId: row.userId, credential };
  }

  async validateDeviceCredential(deviceId: string, credential: string) {
    const hash = createHash("sha256").update(credential).digest();
    const result = await this.pool.query(
      `SELECT id,user_id AS "userId",device_name AS "deviceName",credential_hash
       FROM connected_devices
       WHERE id=$1 AND revoked_at IS NULL`,
      [deviceId]
    );
    const row = result.rows[0] as { id: string; userId: string; deviceName: string; credential_hash: string } | undefined;
    if (!row) return undefined;
    const stored = Buffer.from(row.credential_hash, "hex");
    if (stored.length !== hash.length || !timingSafeEqual(stored, hash)) return undefined;
    await this.pool.query(
      "UPDATE connected_devices SET last_seen=NOW(),connection_status='online' WHERE id=$1",
      [row.id]
    );
    return { id: row.id, userId: row.userId, deviceName: row.deviceName };
  }

  async listDevices(userId: string) {
    const result = await this.pool.query(
      `SELECT id,device_name AS "deviceName",device_type AS "deviceType",
              paired_at AS "pairedAt",last_seen AS "lastSeen",
              connection_status AS "connectionStatus",revoked_at AS "revokedAt"
       FROM connected_devices WHERE user_id=$1 AND revoked_at IS NULL
       ORDER BY paired_at DESC`,
      [userId]
    );
    return result.rows;
  }

  async revokeDevice(userId: string, deviceId: string) {
    const result = await this.pool.query(
      `UPDATE connected_devices
       SET revoked_at=NOW(),connection_status='revoked',credential_hash=NULL
       WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL`,
      [deviceId, userId]
    );
    return (result.rowCount ?? 0) === 1;
  }

  async close() { await this.pool.end(); }

  private async createSession(client: pg.PoolClient, userId: string) {
    const id = randomUUID();
    await client.query(
      "INSERT INTO sessions (id,user_id,expires_at) VALUES ($1,$2,NOW() + INTERVAL '7 days')",
      [id, userId]
    );
    return id;
  }
}
