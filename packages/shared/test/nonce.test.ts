import { describe, it, expect, beforeEach } from "vitest";
import { NonceStore } from "../src/index.js";

describe("NonceStore", () => {
  let store: NonceStore;

  beforeEach(() => {
    store = new NonceStore();
  });

  it("marks nonce as used", () => {
    store.markUsed("abc-123");
    expect(store.hasBeenUsed("abc-123")).toBe(true);
  });

  it("unknown nonce is not used", () => {
    expect(store.hasBeenUsed("never-seen")).toBe(false);
  });

  it("clear removes all nonces", () => {
    store.markUsed("a");
    store.markUsed("b");
    expect(store.size).toBe(2);

    store.clear();
    expect(store.size).toBe(0);
    expect(store.hasBeenUsed("a")).toBe(false);
  });

  it("size tracks correctly", () => {
    expect(store.size).toBe(0);
    store.markUsed("x");
    expect(store.size).toBe(1);
    store.markUsed("y");
    expect(store.size).toBe(2);
    // marking same nonce again doesn't increase size (Map overwrites)
    store.markUsed("x");
    expect(store.size).toBe(2);
  });
});
