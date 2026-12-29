import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  buildCapturedHistory,
  buildReplaySteps,
  formatDieRecipe,
  parseAttackMessage,
  parseDieNotation,
} from '../public/js/game-replay.js';

test('game replay formats compact ButtonWeavers die recipes without a generic d prefix', () => {
  assert.equal(formatDieRecipe({ recipe: 12 }), '12');
  assert.equal(formatDieRecipe({ recipe: 12, skillArray: ['Poison'] }), 'p12');
  assert.equal(formatDieRecipe({ recipe: 12, skillArray: ['Stealth'] }), 'd12');
  assert.equal(formatDieRecipe({ recipe: 'p(12)' }), 'p12');
  assert.equal(formatDieRecipe({ recipe: 'V=6' }), 'V=6');
});

test('game replay parser reads standard, skill, and swing die notation', () => {
  assert.deepEqual(parseDieNotation('(4):1'), {
    recipe: '(4)',
    sides: 4,
    value: 1,
    skillArray: [],
  });
  assert.deepEqual(parseDieNotation('z(8):3'), {
    recipe: 'z(8)',
    sides: 8,
    value: 3,
    skillArray: ['Speed'],
  });
  assert.deepEqual(parseDieNotation('V=6:3'), {
    recipe: 'V=6',
    sides: 6,
    value: 3,
    skillArray: [],
  });
  assert.equal(parseDieNotation('not a die'), null);
});

test('game replay parser extracts attackers, targets, and attack type', () => {
  assert.deepEqual(parseAttackMessage(
    'alice performed Skill attack using [z(8):2,V=6:3] against [(4):1]',
  ), {
    attackType: 'Skill',
    attackers: [
      { recipe: 'z(8)', sides: 8, value: 2, skillArray: ['Speed'] },
      { recipe: 'V=6', sides: 6, value: 3, skillArray: [] },
    ],
    targets: [{ recipe: '(4)', sides: 4, value: 1, skillArray: [] }],
  });
  assert.equal(parseAttackMessage(
    'alice performed Trip attack using [t(T=2,T=2):3] against [Hog%(4):4]',
  ).attackers[0].recipe, 't(T=2,T=2)');
  assert.equal(parseAttackMessage('alice passed'), null);
});

test('game replay parser reconstructs attack and result steps and preserves current state', () => {
  const currentPlayers = [
    {
      playerName: 'alice',
      activeDieArray: [{ recipe: 'z(8)', sides: 8, value: 3, skillArray: ['Speed'] }],
      capturedDieArray: [],
    },
    {
      playerName: 'bob',
      activeDieArray: [{ recipe: 10, value: 5 }],
      capturedDieArray: [{ recipe: 6, value: 5, properties: ['WasJustCaptured'] }],
    },
  ];
  const steps = buildReplaySteps([
    {
      timestamp: 3,
      player: 'bob',
      message: 'bob performed Power attack using [(10):4] against [z(8):3]; Defender z(8) was not captured; Attacker (10) rerolled 4 => 5',
    },
    { timestamp: 2, player: 'alice', message: 'alice passed' },
    {
      timestamp: 1,
      player: 'alice',
      message: 'alice performed Skill attack using [z(8):2] against [(6):5]; Defender (6) was captured; Attacker z(8) rerolled 2 => 3',
    },
  ], currentPlayers);

  assert.deepEqual(steps.map((step) => step.type), ['attack', 'result', 'event', 'attack', 'result', 'current']);
  assert.equal(steps[0].attackType, 'Skill');
  assert.equal(steps[0].players[0].activeDieArray[0].value, 2);
  assert.equal(steps[0].players[0].activeDieArray[0].replayRole, 'attacker');
  assert.equal(steps[0].players[1].activeDieArray[1].value, 5);
  assert.equal(steps[0].players[1].activeDieArray[1].replayRole, 'target');
  assert.equal(steps[1].players[0].activeDieArray[0].value, 3);
  assert.equal(steps[1].players[0].activeDieArray[0].replayRole, 'changed');
  assert.equal(steps[2].message, 'alice passed');
  assert.equal(steps[3].attackType, 'Power');
  assert.equal(steps[3].players[1].activeDieArray[0].value, 4);
  assert.equal(steps[3].players[0].activeDieArray[0].value, 3);
  assert.equal(steps[4].players[1].activeDieArray[0].value, 5);
  assert.equal(steps[5].players, currentPlayers);
  assert.equal(currentPlayers[0].activeDieArray[0].replayRole, undefined);
});

test('game replay keeps pass and option-selection log entries as steps', () => {
  const players = [
    { playerName: 'alice', activeDieArray: [{ recipe: 6, value: 3 }] },
    { playerName: 'bob', activeDieArray: [{ recipe: 8, value: 4 }] },
  ];
  const steps = buildReplaySteps([
    { timestamp: 1, player: 'alice', message: 'alice performed Skill attack using [(6):3] against [(8):4]' },
    { timestamp: 2, player: 'bob', message: 'bob passed' },
    { timestamp: 3, player: 'alice', message: 'alice set swing values: V=6' },
  ], players);

  assert.deepEqual(steps.map((step) => step.type), ['attack', 'result', 'event', 'event', 'current']);
  assert.equal(steps[2].message, 'bob passed');
  assert.equal(steps[2].logIndex, 1);
  assert.equal(steps[3].message, 'alice set swing values: V=6');
  assert.equal(steps[3].logIndex, 2);
  assert.equal(steps[4].players, players);
});

test('game replay keeps roles local to each attack and restores captures for its result', () => {
  const currentPlayers = [
    {
      playerName: 'alice',
      activeDieArray: [{ recipe: 6, value: 5 }, { recipe: 8, value: 2 }],
      capturedDieArray: [{ recipe: 4, value: 4 }, { recipe: 10, value: 3 }],
    },
    {
      playerName: 'bob',
      activeDieArray: [],
      capturedDieArray: [],
    },
  ];
  const steps = buildReplaySteps([
    {
      timestamp: 10,
      player: 'alice',
      message: 'alice performed Skill attack using [(6):2] against [(4):4]; Defender (4) was captured; Attacker (6) rerolled 2 => 5',
    },
    {
      timestamp: 20,
      player: 'alice',
      message: 'alice performed Power attack using [(8):3] against [(10):3]; Defender (10) was captured; Attacker (8) rerolled 3 => 2',
    },
  ], currentPlayers);

  assert.deepEqual(steps.map((step) => step.type), ['attack', 'result', 'attack', 'result', 'current']);
  assert.equal(steps[0].players[0].activeDieArray[0].replayRole, 'attacker');
  assert.equal(steps[0].players[0].activeDieArray[1].replayRole, undefined);
  assert.equal(steps[0].players[1].activeDieArray.find((die) => die.recipe === 4).replayRole, 'target');
  assert.equal(steps[0].players[1].activeDieArray.find((die) => die.recipe === 10).replayRole, undefined);
  assert.equal(steps[1].players[0].activeDieArray[0].replayRole, 'changed');
  assert.equal(steps[1].players[0].activeDieArray[1].replayRole, undefined);
  assert.deepEqual(steps[1].players[0].capturedDieArray.map((die) => [die.recipe, die.value, die.replayRole]), [
    [4, 4, 'changed'],
  ]);
  assert.equal(steps[2].players[0].activeDieArray[0].replayRole, undefined);
  assert.equal(steps[2].players[0].activeDieArray[1].replayRole, 'attacker');
  assert.equal(steps[2].players[1].activeDieArray[0].replayRole, 'target');
  assert.deepEqual(steps[3].players[0].capturedDieArray.map((die) => [die.recipe, die.value, die.replayRole]), [
    [4, 4, undefined],
    [10, 3, 'changed'],
  ]);
  assert.equal(steps[3].players[0].activeDieArray[1].value, 2);
  assert.equal(steps[4].players, currentPlayers);
  assert.equal(currentPlayers[0].capturedDieArray[0].replayRole, undefined);
});

test('game replay recognizes transformed defenders that reroll before capture', () => {
  const players = [
    { playerName: 'alice', activeDieArray: [{ recipe: 't(T=1,T=1)', value: 2 }], capturedDieArray: [{ recipe: 'Hog%(6)', value: 1 }] },
    { playerName: 'bob', activeDieArray: [], capturedDieArray: [] },
  ];
  const steps = buildReplaySteps([{
    timestamp: 1,
    player: 'alice',
    message: 'alice performed Trip attack using [t(T=2,T=2):3] against [Hog%(4):4]; Attacker t(T=2,T=2) rerolled 3 => 2; Defender Hog%(4) recipe changed to Hog%(6), rerolled 4 => 1, was captured',
  }], players);

  assert.equal(steps[0].players[1].activeDieArray[0].recipe, 'Hog%(4)');
  assert.equal(steps[0].players[1].activeDieArray[0].value, 4);
  assert.equal(steps[1].players[0].capturedDieArray[0].value, 1);
  assert.equal(steps[1].players[0].capturedDieArray[0].replayRole, 'changed');
});

test('game replay crosses the previous round boundary', () => {
  const players = [
    { playerName: 'alice', activeDieArray: [{ recipe: 6, value: 3 }] },
    { playerName: 'bob', activeDieArray: [{ recipe: 8, value: 4 }] },
  ];
  const steps = buildReplaySteps([
    { timestamp: 1, player: 'alice', message: 'alice performed Skill attack using [(6):2] against [(8):4]' },
    { timestamp: 2, player: 'alice', message: 'End of round: alice won round 1 (1 vs. 0)' },
    { timestamp: 3, player: 'alice', message: 'alice performed Skill attack using [(6):3] against [(8):4]' },
  ], players, 2);

  assert.deepEqual(steps.map((step) => step.type), ['attack', 'result', 'event', 'attack', 'result', 'current']);
  assert.equal(steps[0].timestamp, 1);
  assert.equal(steps[3].timestamp, 3);
});

test('game replay reconstructs earlier rounds from their initial rolls', () => {
  const players = [
    { playerName: 'alice', activeDieArray: [{ recipe: 6, value: 5 }], capturedDieArray: [] },
    { playerName: 'bob', activeDieArray: [{ recipe: 8, value: 7 }], capturedDieArray: [] },
  ];
  const steps = buildReplaySteps([
    { timestamp: 0, player: 'alice', message: 'alice set swing values: V=6' },
    {
      timestamp: 1,
      player: '',
      message: 'alice won initiative for round 1. Initial die values: alice rolled [(6):2], bob rolled [(8):4].',
    },
    {
      timestamp: 2,
      player: 'alice',
      message: 'alice performed Power attack using [(6):2] against [(8):4]; Defender (8) was captured; Attacker (6) rerolled 2 => 5. End of round: alice won round 1 (8 vs. 0)',
    },
    {
      timestamp: 3,
      player: '',
      message: 'bob won initiative for round 2. Initial die values: alice rolled [(6):3], bob rolled [(8):6].',
    },
    {
      timestamp: 4,
      player: 'bob',
      message: 'bob performed Power attack using [(8):6] against [(6):3]; Attacker (8) rerolled 6 => 7',
    },
  ], players, 2);

  assert.deepEqual(steps.map((step) => step.roundNumber), [1, 1, 1, 1, 2, 2, 2, 2]);
  assert.deepEqual(steps.map((step) => step.type), [
    'event', 'event', 'attack', 'result', 'event', 'attack', 'result', 'current',
  ]);
  assert.equal(steps[0].message, 'alice set swing values: V=6');
  assert.equal(steps[2].players[0].activeDieArray[0].value, 2);
  assert.equal(steps[2].players[1].activeDieArray[0].value, 4);
  assert.equal(steps[3].players[0].capturedDieArray[0].value, 4);
  assert.equal(steps[4].players[0].capturedDieArray.length, 0);
  assert.equal(steps[4].players[1].capturedDieArray.length, 0);
});

test('game replay exposes every completed round when initial rolls are missing or malformed', () => {
  const players = [
    { playerName: 'alice', activeDieArray: [{ recipe: 6, value: 3 }] },
    { playerName: 'bob', activeDieArray: [{ recipe: 8, value: 4 }] },
  ];
  const steps = buildReplaySteps([
    { timestamp: 1, player: 'alice', message: 'End of round: alice won round 1 (8 vs. 0)' },
    { timestamp: 2, player: '', message: 'bob won initiative for round 2. Initial die values: alice rolled [unparseable], bob rolled [(8):4].' },
    { timestamp: 3, player: '', message: 'Round 2 ended in a draw (4 vs. 4)' },
  ], players, 3);

  assert.deepEqual([...new Set(steps.map((step) => step.roundNumber))], [1, 2, 3]);
  assert.ok(steps.filter((step) => step.roundNumber === 1).every((step) => step.approximateRound));
  assert.ok(steps.filter((step) => step.roundNumber === 2).every((step) => step.approximateRound));
  assert.ok(steps.filter((step) => step.roundNumber === 3).every((step) => !step.approximateRound));
});

test('capture history resets at the start of each round', () => {
  const players = [
    { playerName: 'alice' },
    { playerName: 'bob' },
  ];
  const log = [
    {
      timestamp: 1,
      player: 'alice',
      message: 'alice performed Skill attack using [(8):2] against [(6):4]; Defender (6) rerolled 4 => 3; Defender (6) was captured',
    },
    { timestamp: 2, player: 'alice', message: 'End of round: alice won round 1 (1 vs. 0)' },
    {
      timestamp: 3,
      player: 'bob',
      message: 'bob performed Power attack using [(10):5] against [(8):2]; Defender (8) was captured',
    },
  ];

  const allCaptures = buildCapturedHistory(log, players);
  const currentRoundCaptures = buildCapturedHistory(log, players, Infinity, 2);
  assert.deepEqual(allCaptures.map((captures) => captures.map((die) => [
    die.recipe,
    die.value,
    die.originalPlayerIndex,
    die.capturedByIndex,
  ])), [
    [['(6)', 3, 1, 0]],
    [['(8)', 2, 0, 1]],
  ]);
  assert.deepEqual(currentRoundCaptures.map((captures) => captures.map((die) => die.recipe)), [
    [],
    ['(8)'],
  ]);
  assert.deepEqual(buildCapturedHistory(log, players, Infinity, 1).map((captures) =>
    captures.map((die) => die.recipe)), [
    ['(6)'],
    [],
  ]);
  assert.equal(buildCapturedHistory(log, players, 0)[0].length, 1);
  assert.equal(buildCapturedHistory(log, players, 0)[1].length, 0);
});

test('game 120763 regression: an attack step excludes captures from that attack and later entries', () => {
  const log = JSON.parse(readFileSync(
    new URL('./fixtures/game-120763-action-log.json', import.meta.url),
    'utf8',
  ));
  const players = [{ playerName: 'player' }, { playerName: 'opponent' }];
  const steps = buildReplaySteps(log, players, 1);
  const firstAttack = steps.find((step) => step.type === 'attack');
  const firstResult = steps.find((step) => step.type === 'result');

  assert.deepEqual(
    buildCapturedHistory(log, players, firstAttack.logIndex, 1, false).map((dice) => dice.length),
    [0, 0],
  );
  assert.deepEqual(
    buildCapturedHistory(log, players, firstResult.logIndex, 1).map((dice) => dice.length),
    [1, 0],
  );
});

test('replay links have distinct stable ids when multiple entries share a timestamp', () => {
  const players = [{ playerName: 'alice' }, { playerName: 'bob' }];
  const steps = buildReplaySteps([
    { timestamp: 1, player: 'alice', message: 'alice passed' },
    { timestamp: 1, player: 'bob', message: 'bob passed' },
  ], players, 1).filter((step) => step.type !== 'current');

  assert.equal(new Set(steps.map((step) => step.replayId)).size, 2);
  assert.ok(steps.every((step) => step.replayId.endsWith('-event')));
});


test('replay distinguishes same-recipe dice by the rolled value in both directions', () => {
  const log = [
    { timestamp: 1, player: '', message: 'alice won initiative for round 1. Initial die values: alice rolled [(6):4,(6):5], bob rolled [(4):3,(10):7].' },
    { timestamp: 2, player: 'alice', message: 'alice performed Power attack using [(6):5] against [(4):3]; Defender (4) was captured; Attacker (6) rerolled 5 => 2' },
  ];
  const api = [
    { playerName: 'alice', activeDieArray: [{ recipe: 6, value: 4 }, { recipe: 6, value: 2 }], capturedDieArray: [{ recipe: 4, value: 3 }] },
    { playerName: 'bob', activeDieArray: [{ recipe: 10, value: 7 }] },
  ];
  const original = structuredClone(api);
  const steps = buildReplaySteps(log, api, 1);
  const attack = steps.find((step) => step.type === 'attack');
  const result = steps.find((step) => step.type === 'result');
  assert.deepEqual(attack.players[0].activeDieArray.map((die) => [die.value, die.replayRole]), [[4, undefined], [5, 'attacker']]);
  assert.deepEqual(result.players[0].activeDieArray.map((die) => [die.value, die.replayRole]), [[4, undefined], [2, 'changed']]);
  assert.equal(attack.players[1].activeDieArray.find((die) => die.recipe === 4).replayRole, 'target');
  assert.equal(result.players[0].capturedDieArray[0].replayRole, 'changed');
  assert.deepEqual(api, original);
  assert.equal(steps.at(-1).players, api);
  assert.equal(attack.approximateStep, false);

  // Once the same round is completed we rebuild it from its initial rolls.
  const completed = buildReplaySteps([
    ...log,
    { timestamp: 3, player: 'alice', message: 'End of round: alice won round 1 (8 vs. 0)' },
  ], api, 2).find((step) => step.type === 'result');
  assert.deepEqual(completed.players[0].activeDieArray.map((die) => [die.value, die.replayRole]), [[4, undefined], [2, 'changed']]);
});

test('capture and reroll matching is one-to-one even for multiple identical recipes', () => {
  const log = [{
    timestamp: 1,
    player: 'alice',
    message: 'alice performed Speed attack using [z(10):6] against [(4):2,(4):4]; Defender (4) was captured; Defender (4) was captured; Attacker z(10) rerolled 6 => 8',
  }];
  const players = [
    { playerName: 'alice', activeDieArray: [{ recipe: 'z(10)', value: 8 }], capturedDieArray: [{ recipe: 4, value: 2 }, { recipe: 4, value: 4 }] },
    { playerName: 'bob', activeDieArray: [{ recipe: 4, value: 3 }] },
  ];
  const [attack, result] = buildReplaySteps(log, players, 1);
  assert.deepEqual(attack.players[1].activeDieArray.map((die) => [die.value, die.replayRole]), [
    [3, undefined], [2, 'target'], [4, 'target'],
  ]);
  assert.deepEqual(result.players[1].activeDieArray.map((die) => die.value), [3]);
  assert.deepEqual(result.players[0].capturedDieArray.map((die) => [die.value, die.replayRole]), [[2, 'changed'], [4, 'changed']]);
});

test('replay reconciles qualified swing/option recipes with exact current API sides', () => {
  const log = [{
    timestamp: 1,
    player: 'alice',
    message: 'alice performed Power attack using [(X=8):5] against [(4):3]; Defender (4) was captured; Attacker (X=8) rerolled 5 => 2',
  }];
  const players = [
    { playerName: 'alice', activeDieArray: [{ recipe: '(X)', sides: 6, value: 2 }, { recipe: '(X)', sides: 8, value: 2 }], capturedDieArray: [{ recipe: '(4)', sides: 4, value: 3 }] },
    { playerName: 'bob', activeDieArray: [] },
  ];
  const [attack, result] = buildReplaySteps(log, players, 1);
  assert.deepEqual(attack.players[0].activeDieArray.map((die) => [die.sides, die.value, die.replayRole]), [[6, 2, undefined], [8, 5, 'attacker']]);
  assert.equal(result.approximateStep, false);
  assert.equal(parseDieNotation('t(T=2,T=2):3').sides, 4);
});

test('a replay decision link and original die slots survive later captures and API reordering', () => {
  const log = [
    { timestamp: 1, player: '', message: 'alice won initiative for round 1. Initial die values: alice rolled [(6):4,(6):5], bob rolled [(4):3,(8):2,(10):7].' },
    { timestamp: 2, player: 'alice', message: 'alice performed Power attack using [(6):5] against [(4):3]; Defender (4) was captured; Attacker (6) rerolled 5 => 2' },
  ];
  const api = [
    { playerName: 'alice', activeDieArray: [{ recipe: 6, value: 4 }, { recipe: 6, value: 2 }], capturedDieArray: [{ recipe: 4, value: 3 }] },
    { playerName: 'bob', activeDieArray: [{ recipe: 8, value: 2 }, { recipe: 10, value: 7 }] },
  ];
  const initialSteps = buildReplaySteps(log, api, 1);
  const linked = initialSteps.find((step) => step.type === 'attack');
  const frame = (step) => step.players.map((player, index) =>
    player.activeDieArray.map((die, dieIndex) => [step.activeSlots[index][dieIndex], die.value, die.replayRole])
      .sort((a, b) => a[0] - b[0]));
  const moreLogs = [
    { timestamp: 3, player: 'alice', message: 'alice performed Power attack using [(6):4] against [(8):2]; Defender (8) was captured; Attacker (6) rerolled 4 => 3' },
    ...log.slice().reverse(),
  ];
  const nextApi = [
    { playerName: 'alice', activeDieArray: [{ recipe: 6, value: 2 }, { recipe: 6, value: 3 }], capturedDieArray: [{ recipe: 8, value: 2 }, { recipe: 4, value: 3 }] },
    { playerName: 'bob', activeDieArray: [{ recipe: 10, value: 7 }] },
  ];
  const moreSteps = buildReplaySteps(moreLogs, nextApi, 1);
  const laterLinked = moreSteps.find((step) => step.replayId === linked.replayId);
  assert.ok(laterLinked);
  assert.deepEqual(frame(laterLinked), frame(linked));
  const results = moreSteps.filter((step) => step.type === 'result');
  assert.deepEqual(results.map((step) => step.activeSlotCounts), [[2, 3], [2, 3]]);
  assert.deepEqual(results.map((step) => step.players[1].activeDieArray.map((die, index) =>
    [die.recipe, step.activeSlots[1][index]]).find(([recipe]) => recipe === 10)), [[10, 2], [10, 2]]);
  assert.deepEqual(results.map((step) => step.players[0].capturedDieArray.map((die, index) =>
    [die.recipe, step.capturedSlots[0][index]]).find(([recipe]) => recipe === 4)), [[4, 0], [4, 0]]);
});
