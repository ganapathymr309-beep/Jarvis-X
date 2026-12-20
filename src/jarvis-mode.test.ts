import assert from "node:assert/strict";
import test from "node:test";
import { classifyRequestMode, detectJarvisMode, jarvisModeLabel } from "./jarvis-mode";

const idleActivity = {
  listening: false,
  speaking: false,
  busy: false,
  requestMode: "conversation" as const,
  executing: false,
  activePage: "Home"
};

test("JARVIS mode prioritizes live voice and agent activity over the resting screen", () => {
  assert.equal(detectJarvisMode({ ...idleActivity, listening: true, executing: true }), "conversation");
  assert.equal(detectJarvisMode({ ...idleActivity, executing: true }), "execution");
  assert.equal(detectJarvisMode({ ...idleActivity, activePage: "AI Assistant" }), "conversation");
  assert.equal(detectJarvisMode(idleActivity), "idle");
});

test("request classification only takes effect while a real request is active", () => {
  const creativeRequest = classifyRequestMode("Brainstorm three names for my project");
  assert.equal(creativeRequest, "creative");
  assert.equal(detectJarvisMode({ ...idleActivity, busy: true, requestMode: creativeRequest }), "creative");
  assert.equal(detectJarvisMode({ ...idleActivity, busy: false, requestMode: creativeRequest }), "idle");
  assert.equal(classifyRequestMode("Compare these two approaches step by step"), "analysis");
  assert.equal(classifyRequestMode("Write a Python function to sort a list"), "analysis");
  assert.equal(classifyRequestMode("What time is it?"), "conversation");
});

test("mode labels remain explicit and stable", () => {
  assert.equal(jarvisModeLabel("execution"), "EXECUTING");
  assert.equal(jarvisModeLabel("idle"), "RESTING / IDLE");
});
