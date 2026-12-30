import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  dieAccessibleLabel, dieGeometry, dieSideCount, renderDiceBoard,
} from '../public/js/dice-board.js';

test('dice board: common die sizes have stable, distinct geometry', () => {
  const expected = new Map([
    [4, 'triangle'],
    [6, 'square'],
    [8, 'diamond'],
    [10, 'pentagon'],
    [12, 'hexagon'],
    [20, 'decagon'],
  ]);

  for (const [sides, shape] of expected) {
    assert.equal(dieGeometry({ sides }).shape, shape);
  }
  assert.equal(new Set([...expected.keys()].map((sides) => dieGeometry({ sides }).scale)).size, expected.size);
});

test('dice board: equal current sizes use equal geometry regardless of other die data', () => {
  assert.deepEqual(
    dieGeometry({ sides: 8, value: 1, skillArray: ['Poison'] }),
    dieGeometry({ recipe: 'z(8)', value: 7, statuses: ['Dizzy'] }),
  );
});

test('dice board: generated geometry exists for all supported sizes and falls back outside them', () => {
  const sprite = readFileSync(new URL('../public/assets/mkdie.svg', import.meta.url), 'utf8');
  const ids = [...sprite.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (let sides = 0; sides <= 99; sides++) {
    const geometry = dieGeometry({ sides });
    assert.equal(geometry.asset, sides);
    assert.ok(ids.includes(`mkdie-d${sides}`));
    assert.ok(ids.includes(`mkdie-outline-d${sides}`));
  }
  assert.equal(dieGeometry({ sides: 7 }).shape, 'faceted');
  assert.deepEqual(dieGeometry({ recipe: 'X' }), {
    sides: null, asset: 0, shape: 'fallback', scale: 0.92,
  });
  assert.equal(dieGeometry({ sides: 100 }).asset, 0);
  assert.equal(dieGeometry({ recipe: 0 }).asset, 0);
  assert.equal(dieGeometry({ recipe: '1' }).asset, 1);
  assert.equal(dieSideCount({ sides: [6, 8] }), 14);
});

test('dice board: accessible labels include identity, state, value, recipe, skills, statuses, and replay role', () => {
  const label = dieAccessibleLabel({
    sides: 8,
    value: 5,
    recipe: 'z(8)',
    skillArray: ['Speed'],
    statusArray: ['Dizzy'],
    replayRole: 'attacker',
  }, 'alice', 'active');

  assert.equal(
    label,
    'alice, active die, rolled 5, recipe z8, 8 sides, skills Speed, statuses Dizzy, replay role Attacker',
  );
  assert.match(dieAccessibleLabel({ recipe: 'X' }, 'bob', 'captured'), /unknown sides, skills none, statuses none/);
});

function svgDocument() {
  const createElementNS = (_namespace, tagName) => ({
    tagName,
    children: [],
    attributes: {},
    append(...children) { this.children.push(...children); },
    setAttribute(name, attributeValue) { this.attributes[name] = String(attributeValue); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    set textContent(text) { this.text = String(text); },
    get textContent() { return (this.text || '') + this.children.map((child) => child.textContent).join(''); },
  });
  return { createElementNS };
}

function descendants(element) {
  return [element, ...element.children.flatMap(descendants)];
}

function translateX(element) {
  return Number(element.getAttribute('transform').match(/translate\(([\d.]+)/)[1]);
}

test('dice board: active dice are spaced evenly with equal gaps at the edges', () => {
  const svg = renderDiceBoard(svgDocument(), [
    { playerName: 'alice', activeDieArray: [{ sides: 6, value: 1 }, { sides: 8, value: 2 }] },
    { playerName: 'bob', activeDieArray: [{ sides: 6, value: 3 }] },
  ]);
  const regions = descendants(svg).filter((element) => element.getAttribute('class')?.startsWith('game-spatial-region '));
  const bottom = regions.find((region) => region.getAttribute('data-player-name') === 'alice');
  const background = bottom.children[0];
  const left = Number(background.getAttribute('x'));
  const xs = descendants(bottom)
    .filter((element) => element.getAttribute('class')?.includes('game-spatial-die-active'))
    .map(translateX);
  const top = regions.find((region) => region.getAttribute('data-player-name') === 'bob');
  const [single] = descendants(top)
    .filter((element) => element.getAttribute('class')?.includes('game-spatial-die-active'))
    .map(translateX);
  const activeWidth = (single - left) * 2;
  assert.equal(xs.length, 2);
  assert.ok(Math.abs((xs[0] - left) - (activeWidth / 3)) < 0.01);
  assert.ok(Math.abs((xs[1] - left) - (activeWidth * 2 / 3)) < 0.01);
});

test('dice board: captured dice sit in a column to the right of the active dice', () => {
  const svg = renderDiceBoard(svgDocument(), [
    {
      playerName: 'alice',
      activeDieArray: [{ sides: 6, value: 1 }, { sides: 8, value: 2 }, { sides: 20, value: 9 }],
      replayCapturedDieArray: [{ sides: 6, value: 4, originalPlayerIndex: 1 }, { sides: 4, value: 2, originalPlayerIndex: 1 }],
    },
    { playerName: 'bob', activeDieArray: [{ sides: 6, value: 3 }] },
  ], { attackType: 'Power' });
  const all = descendants(svg);
  const rightmostActive = Math.max(...all
    .filter((element) => element.getAttribute('class')?.includes('game-spatial-die-active'))
    .map(translateX));
  const pile = all.find((element) => element.getAttribute('class') === 'game-spatial-captured-pile');
  const pileBackground = pile.children.find((element) => element.getAttribute('class') === 'game-spatial-captured-background');
  assert.ok(Number(pileBackground.getAttribute('x')) > rightmostActive + 43);
  assert.match(pile.textContent, /Captured by alice/);
  const captured = all.filter((element) => element.getAttribute('class')?.includes('game-spatial-die-captured'));
  assert.equal(captured.length, 2);
  assert.ok(captured.every((die) => translateX(die) > Number(pileBackground.getAttribute('x'))));
});


test('dice board: fixed round slots keep surviving dice and captured piles in place', () => {
  const alice = { playerName: 'alice', activeDieArray: [{ sides: 6, value: 2 }, { sides: 8, value: 3 }] };
  const bob = { playerName: 'bob', activeDieArray: [{ sides: 4, value: 1 }, { sides: 10, value: 7 }] };
  const options = { activeSlotCounts: [2, 2], maxCaptured: 2 };
  const render = (players, activeSlots, capturedSlots) => renderDiceBoard(svgDocument(), players, {
    ...options, activeSlots, capturedSlots,
  });
  const before = render([alice, bob], [[0, 1], [0, 1]], [[], []]);
  const after = render([
    { ...alice, replayCapturedDieArray: [{ sides: 4, value: 1, originalPlayerIndex: 1 }] },
    { ...bob, activeDieArray: [bob.activeDieArray[1]] },
  ], [[0, 1], [1]], [[0], []]);
  const survivor = (svg) => descendants(svg).find((element) =>
    element.getAttribute('data-owner') === 'bob' && element.getAttribute('data-sides') === '10');
  assert.equal(before.getAttribute('viewBox'), after.getAttribute('viewBox'));
  assert.equal(survivor(before).getAttribute('transform'), survivor(after).getAttribute('transform'));
  const moreCaptures = render([
    { ...alice, replayCapturedDieArray: [{ sides: 4, value: 1 }, { sides: 10, value: 7 }] },
    { ...bob, activeDieArray: [] },
  ], [[0, 1], []], [[0, 1], []]);
  const captured = (svg) => descendants(svg).find((element) =>
    element.getAttribute('class')?.includes('game-spatial-die-captured') && element.getAttribute('data-sides') === '4');
  assert.equal(captured(after).getAttribute('transform'), captured(moreCaptures).getAttribute('transform'));
});

test('dice board: same size dice use the same sprite, independently colored and closer at bottom', () => {
  const players = [
    { playerName: 'alice', playerColor: '#aabbcc', activeDieArray: [{ sides: 19, value: 13 }] },
    { playerName: 'bob', playerColor: '#123456', activeDieArray: [{ sides: 19, value: 4 }] },
  ];
  const assertBoard = (bottomPlayerIndex) => {
    const svg = renderDiceBoard(svgDocument(), players, { bottomPlayerIndex });
    const all = descendants(svg);
    const [far, near] = all.filter((die) => die.getAttribute('class')?.includes('game-spatial-die-active'));
    const art = (die) => die.children.find((child) => child.getAttribute('class') === 'game-spatial-die-art');
    assert.equal(art(near).getAttribute('href'), '/assets/mkdie.svg#mkdie-d19');
    assert.equal(art(far).getAttribute('href'), art(near).getAttribute('href'));
    assert.ok(Number(art(near).getAttribute('width')) > Number(art(far).getAttribute('width')));
    assert.match(near.getAttribute('style'), new RegExp(`--die-color: ${players[bottomPlayerIndex].playerColor}`));
    assert.match(far.getAttribute('style'), new RegExp(`--die-color: ${players[1-bottomPlayerIndex].playerColor}`));
    assert.equal(near.children.find((child) => child.getAttribute('class') === 'game-spatial-die-value').textContent,
      String(players[bottomPlayerIndex].activeDieArray[0].value));
    assert.equal(near.children.find((child) => child.getAttribute('class') === 'game-spatial-die-shape').getAttribute('href'),
      '/assets/mkdie.svg#mkdie-outline-d19');
  };
  assertBoard(0);
  assertBoard(1);
});
