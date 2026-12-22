import { targetForLevel } from "../src/katlapatla/engine.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  roundSeed,
  regenerate,
  spendLife,
  settleRoundLives,
  rankingCredit,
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

test("version nine replays completed levels without spending or requiring lives", () => {
  const wallet = { lives: 0, diamonds: 20, level: 2, refillAt: 1800000, eventAt: 0 };
  assert.deepEqual(settleRoundLives(wallet, 1000, 1, false, 9), wallet);
  assert.throws(() => settleRoundLives(wallet, 1000, 2, false, 9));
  assert.throws(() => settleRoundLives(wallet, 1000, 1, false, 8));
});

test("free replays add only improvement over the previous best score", () => {
  assert.equal(rankingCredit(12000, null), 12000);
  assert.equal(rankingCredit(11000, 12000), 0);
  assert.equal(rankingCredit(15000, 12000), 3000);
  assert.equal(rankingCredit(15000, 15000), 0);
});


test("version fifteen star thresholds round down while legacy stars remain unchanged", () => {
  for (const level of [...Array.from({ length: 1000 }, (_, i) => i + 1), 999999999, 1000000000]) {
    const old = targetForLevel(level, 14);
    const target = targetForLevel(level, 15);
    for (const [stars, percent] of [[1, 100], [2, 135], [3, 175]] as const) {
      const oldThreshold = Math.ceil(old * percent / 100);
      const threshold = Math.floor(target * percent / 100000) * 1000;
      assert.ok(threshold <= oldThreshold);
      assert.equal(starsForScore(threshold, target, 15), stars);
      assert.equal(starsForScore(threshold - 1, target, 15), stars - 1);
      assert.equal(starsForScore(oldThreshold, old, 14), stars);
      assert.equal(starsForScore(oldThreshold - 1, old, 14), stars - 1);
    }
  }
});
