import assert from "node:assert/strict";
import { test } from "node:test";
import { PersonalAccessStore } from "../src/personal-access-store.js";

test("PIN access stores hashes and enforces temporary blocking", () => {
  const store = new PersonalAccessStore(":memory:");
  assert.equal(store.isConfigured(), false);
  store.setup("1234");
  assert.equal(store.isConfigured(), true);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.equal(store.verify("0000").status, "invalid");
  }
  assert.equal(store.verify("0000").status, "blocked");
  assert.equal(store.verify("1234").status, "blocked");
});

test("valid PIN creates and touches an access session", () => {
  const store = new PersonalAccessStore(":memory:");
  store.setup("2468");
  assert.equal(store.verify("2468").status, "valid");
  const token = store.createSession();
  assert.equal(store.hasSession(token), true);
  assert.equal(store.touch(token), true);
  store.revoke(token);
  assert.equal(store.hasSession(token), false);
});

test("PIN change requires the current PIN", () => {
  const store = new PersonalAccessStore(":memory:");
  store.setup("1234");
  assert.notEqual(store.change("0000", "5678").status, "changed");
  assert.equal(store.change("1234", "5678").status, "changed");
  assert.equal(store.verify("5678").status, "valid");
});
