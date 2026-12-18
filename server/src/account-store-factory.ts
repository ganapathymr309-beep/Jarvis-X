import { config } from "./config.js";
import { AccountStore } from "./account-store.js";
import { PostgresAccountStore } from "./postgres-account-store.js";

export type AccountStoreImplementation = AccountStore | PostgresAccountStore;

export function createAccountStore(): AccountStoreImplementation {
  if (config.nodeEnv === "test") return new AccountStore();
  if (config.databaseUrl) return new PostgresAccountStore(config.databaseUrl);
  if (config.nodeEnv === "production") {
    throw new Error("DATABASE_URL is required in production. SQLite fallback is disabled.");
  }
  return new AccountStore();
}
