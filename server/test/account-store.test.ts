import assert from "node:assert/strict";
import { test } from "node:test";
import { AccountStore } from "../src/account-store.js";

test("SQLite account store isolates preferences and secures device credentials", async () => {
  const store = new AccountStore(":memory:");
  try {
    const first = await store.register("First User", "first@example.com", "strong-password-123");
    const second = await store.register("Second User", "second@example.com", "strong-password-456");

    const firstPreferences = store.getPreferences(first.user.id);
    const updated = { ...firstPreferences, accentColor: "#123456", theme: "midnight" };
    store.savePreferences(first.user.id, updated);
    assert.equal(store.getPreferences(first.user.id).accentColor, "#123456");
    assert.equal(store.getPreferences(second.user.id).accentColor, "#5ce1e6");

    const pairing = store.createDevicePairing(first.user.id, "Test Windows");
    const paired = store.pairDevice(pairing.code, "Test Windows");
    assert.equal(paired.userId, first.user.id);
    assert.ok(store.validateDeviceCredential(paired.deviceId, paired.credential));
    assert.equal(store.validateDeviceCredential(paired.deviceId, "wrong-secret"), undefined);
    assert.equal(store.revokeDevice(second.user.id, paired.deviceId), false);
    assert.equal(store.revokeDevice(first.user.id, paired.deviceId), true);
    assert.equal(store.validateDeviceCredential(paired.deviceId, paired.credential), undefined);

    assert.equal(store.getUser(first.sessionId)?.id, first.user.id);
    store.logout(first.sessionId);
    assert.equal(store.getUser(first.sessionId), undefined);
  } finally {
    store.close();
  }
});
