import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import bcrypt from "bcryptjs";

const BLOCK_MS = 15 * 60 * 1000;
const SESSION_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export class PersonalAccessStore {
  private readonly database: DatabaseSync;

  constructor(databasePath = resolve(process.cwd(), "data", "jarvis-personal-access.sqlite")) {
    if (databasePath !== ":memory:") mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS personal_access (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        pin_hash TEXT,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        blocked_until INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS personal_access_tokens (
        token_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO personal_access(id, failed_attempts, blocked_until) VALUES (1, 0, 0);
    `);
  }

  isConfigured() {
    const row = this.database.prepare("SELECT pin_hash AS pinHash FROM personal_access WHERE id = 1").get() as { pinHash: string | null } | undefined;
    return Boolean(row?.pinHash);
  }

  setup(pin: string) {
    if (!isValidPin(pin)) throw new Error("PIN must contain 4 to 8 digits.");
    if (this.isConfigured()) throw new Error("A PIN already exists.");
    this.database.prepare("UPDATE personal_access SET pin_hash=?, failed_attempts=0, blocked_until=0, updated_at=? WHERE id=1")
      .run(bcrypt.hashSync(pin, 12), new Date().toISOString());
  }

  verify(pin: string) {
    const row = this.database.prepare("SELECT pin_hash AS pinHash, failed_attempts AS failedAttempts, blocked_until AS blockedUntil FROM personal_access WHERE id=1").get() as
      | { pinHash: string | null; failedAttempts: number; blockedUntil: number }
      | undefined;
    if (!row?.pinHash) return { status: "not_configured" as const };
    const now = Date.now();
    if (row.blockedUntil > now) return { status: "blocked" as const, retryAt: row.blockedUntil };
    if (row.blockedUntil > 0 && row.blockedUntil <= now) {
      this.database.prepare("UPDATE personal_access SET failed_attempts=0, blocked_until=0 WHERE id=1").run();
    }
    if (!bcrypt.compareSync(pin, row.pinHash)) {
      const attempts = row.failedAttempts + 1;
      const blockedUntil = attempts >= MAX_ATTEMPTS ? now + BLOCK_MS : 0;
      this.database.prepare("UPDATE personal_access SET failed_attempts=?, blocked_until=? WHERE id=1").run(attempts >= MAX_ATTEMPTS ? MAX_ATTEMPTS : attempts, blockedUntil);
      if (blockedUntil) return { status: "blocked" as const, retryAt: blockedUntil };
      return { status: "invalid" as const, attemptsRemaining: MAX_ATTEMPTS - attempts };
    }
    this.database.prepare("UPDATE personal_access SET failed_attempts=0, blocked_until=0 WHERE id=1").run();
    return { status: "valid" as const };
  }

  change(currentPin: string, newPin: string) {
    if (!isValidPin(newPin)) throw new Error("New PIN must contain 4 to 8 digits.");
    const verification = this.verify(currentPin);
    if (verification.status !== "valid") return verification;
    this.database.prepare("UPDATE personal_access SET pin_hash=?, failed_attempts=0, blocked_until=0, updated_at=? WHERE id=1")
      .run(bcrypt.hashSync(newPin, 12), new Date().toISOString());
    return { status: "changed" as const };
  }

  createSession() {
    this.database.prepare("DELETE FROM personal_access_tokens WHERE expires_at <= ?").run(Date.now());
    const token = randomBytes(32).toString("base64url");
    this.database.prepare("INSERT INTO personal_access_tokens(token_hash, expires_at) VALUES (?, ?)").run(hashToken(token), Date.now() + SESSION_MS);
    return token;
  }

  hasSession(token: string | undefined) {
    if (!token) return false;
    const row = this.database.prepare("SELECT expires_at AS expiresAt FROM personal_access_tokens WHERE token_hash=?").get(hashToken(token)) as { expiresAt: number } | undefined;
    return Boolean(row && row.expiresAt > Date.now());
  }

  touch(token: string) {
    const tokenHash = hashToken(token);
    const result = this.database.prepare("UPDATE personal_access_tokens SET expires_at=? WHERE token_hash=? AND expires_at>?")
      .run(Date.now() + SESSION_MS, tokenHash, Date.now());
    return result.changes === 1;
  }

  revoke(token: string) {
    this.database.prepare("DELETE FROM personal_access_tokens WHERE token_hash=?").run(hashToken(token));
  }

  status(token: string | undefined) {
    return { configured: this.isConfigured(), unlocked: this.isConfigured() ? this.hasSession(token) : true };
  }

  close() {
    this.database.close();
  }
}

export function isValidPin(pin: string) {
  return /^\d{4,8}$/.test(pin);
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
