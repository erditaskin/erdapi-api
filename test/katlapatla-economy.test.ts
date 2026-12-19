import { test } from "node:test";
import assert from "node:assert/strict";
import {
  roundSeed,
  regenerate,
  spendLife,
  refillInterval,
  starsForScore,
} from "../src/katlapatla/economy.js";
test("can refill is capped and anchored to the first lost life", () => {
  const wallet = {
    lives: 5,
    diamonds: 20,
    level: 1,
    refillAt: null,
    eventAt: null,
  };
  const first = spendLife(wallet, 1000);
  const second = spendLife(first, 2000);
  assert.equal(second.lives, 3);
  assert.equal(second.refillAt, 1000 + refillInterval);
  assert.equal(regenerate(second, 1000 + refillInterval).lives, 4);
  assert.equal(regenerate(second, 1000 + refillInterval * 2).lives, 5);
  assert.equal(regenerate(second, 1000 + refillInterval * 2).refillAt, null);
  assert.throws(() => spendLife({ ...wallet, lives: 0 }, 2000));
});
test("round seeds are stable and wrap in the unsigned 32-bit range", () => {
  assert.equal(roundSeed(0, 0), 2654435761);
  assert.equal(roundSeed(0, 1), 1013904226);
  assert.equal(roundSeed(4294967295, 0), 2654435760);
});

test("score thresholds award one, two and three stars", () => {
  const target = 12000;
  assert.equal(starsForScore(11999, target), 0);
  assert.equal(starsForScore(12000, target), 1);
  assert.equal(starsForScore(16199, target), 1);
  assert.equal(starsForScore(16200, target), 2);
  assert.equal(starsForScore(20999, target), 2);
  assert.equal(starsForScore(21000, target), 3);
});
