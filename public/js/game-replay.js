const skillNames = {
  '+': 'Auxiliary',
  B: 'Berserk',
  b: 'Boom',
  c: 'Chance',
  D: 'Doppelganger',
  F: 'Fire',
  f: 'Focus',
  I: 'Insult',
  J: 'Jolt',
  k: 'Konstant',
  '&': 'Mad',
  M: 'Maximum',
  H: 'Mighty',
  '?': 'Mood',
  m: 'Morphing',
  n: 'Null',
  o: 'Ornery',
  p: 'Poison',
  q: 'Queer',
  '%': 'Radioactive',
  G: 'Rage',
  r: 'Reserve',
  '#': 'Rush',
  s: 'Shadow',
  w: 'Slow',
  z: 'Speed',
  d: 'Stealth',
  g: 'Stinger',
  '^': 'TimeAndSpace',
  t: 'Trip',
  '!': 'Turbo',
  v: 'Value',
  '`': 'Warrior',
  h: 'Weak',
};

const list = (value) => Array.isArray(value) ? value : [];

const skillCodes = Object.fromEntries(Object.entries(skillNames).map(([code, name]) => [name, code]));

export function formatDieRecipe(die) {
  const rawRecipe = die?.recipe ?? die?.originalRecipe ?? die?.sides ?? die?.size ?? '?';
  const recipe = String(rawRecipe);
  if (/^\d+$/.test(recipe)) {
    const codes = list(die?.skillArray ?? die?.skills).map((skill) => skillCodes[skill]).filter(Boolean).join('');
    return `${codes}${recipe}`;
  }
  return recipe.replace(/\((\d+)\)/g, '$1');
}

function parsedSkills(recipe) {
  const match = recipe.match(/^(.*?)\([^)]*\)(.*)$/);
  const codes = match ? match[1] + match[2] : '';
  return [...codes].map((code) => skillNames[code]).filter(Boolean);
}

function recipeSides(recipe) {
  const body = recipe.match(/\(([^)]+)\)/)?.[1] || recipe;
  const sides = body.split(',').map((part) => {
    const selected = part.match(/=(\d+)$/);
    return selected ? Number(selected[1]) : /^\d+$/.test(part) ? Number(part) : null;
  });
  return sides.every((side) => side !== null) ? sides.reduce((total, side) => total + side, 0) : null;
}

export function parseDieNotation(notation) {
  if (typeof notation !== 'string') return null;
  const match = notation.trim().match(/^(.+):([A-Za-z0-9]+)$/);
  if (!match) return null;

  const recipe = match[1].trim();
  return {
    recipe,
    sides: recipeSides(recipe),
    value: /^\d+$/.test(match[2]) ? Number(match[2]) : match[2],
    skillArray: parsedSkills(recipe),
  };
}

function parseDice(notation) {
  if (!notation.trim()) return [];
  const parts = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < notation.length; index += 1) {
    if (notation[index] === '(') depth += 1;
    if (notation[index] === ')') depth -= 1;
    if (notation[index] === ',' && depth === 0) {
      parts.push(notation.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(notation.slice(start));
  const dice = parts.map(parseDieNotation);
  return dice.every(Boolean) ? dice : null;
}

export function parseAttackMessage(message) {
  if (typeof message !== 'string') return null;
  const match = message.match(/\bperformed\s+(.+?)\s+attack\s+using\s+\[([^\]]*)\]\s+against\s+\[([^\]]*)\]/i);
  if (!match) return null;

  const attackers = parseDice(match[2]);
  const targets = parseDice(match[3]);
  if (!attackers?.length || !targets?.length) return null;
  return { attackType: match[1], attackers, targets };
}

// The API and human-readable logs do not identify individual dice. Track a
// local identity while building snapshots, never by array index or recipe alone.
const replayIdentity = Symbol('replay die');

function cloneDie(die) {
  return { ...die, [replayIdentity]: die[replayIdentity] ?? Symbol() };
}

function clonePlayers(players) {
  return list(players).map((player) => ({
    ...player,
    activeDieArray: list(player.activeDieArray).map(cloneDie),
    capturedDieArray: list(player.capturedDieArray).map(cloneDie),
    outOfPlayDieArray: list(player.outOfPlayDieArray).map(cloneDie),
  }));
}

function clearReplayRoles(players) {
  players.forEach((player) => {
    for (const die of [
      ...player.activeDieArray,
      ...player.capturedDieArray,
      ...player.outOfPlayDieArray,
    ]) {
      delete die.replayRole;
    }
  });
}

function recipeKey(die) {
  return formatDieRecipe(die);
}

function dieValue(die) {
  const value = die.value ?? die.currentValue ?? die.roll;
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
}

function unqualifiedRecipe(recipe) {
  return recipe.replace(/=\d+/g, '').replace(/^\(([^()]*)\)$/, '$1');
}

function dieMatches(die, parsed) {
  const recipe = die.recipe ?? die.originalRecipe;
  if (recipe !== undefined) {
    const first = recipeKey(die);
    const second = recipeKey(parsed);
    if (first === second) return true;
    if (unqualifiedRecipe(first) !== unqualifiedRecipe(second)) return false;
    // The API omits chosen swing/option sizes in recipes, whereas logs include
    // them (BMDie::get_recipe). Only reconcile when the known sides agree.
    const firstSides = die.sides ?? die.size ?? recipeSides(first);
    const secondSides = parsed.sides ?? parsed.size ?? recipeSides(second);
    return firstSides !== null && secondSides !== null && Number(firstSides) === Number(secondSides);
  }
  if (parsed.sides === null || parsed.sides === undefined) return false;
  const sides = Number(die.sides ?? die.size);
  const skills = list(die.skillArray ?? die.skills);
  const expectedSkills = list(parsed.skillArray ?? parsed.skills);
  return sides === parsed.sides &&
    skills.length === expectedSkills.length &&
    expectedSkills.every((skill) => skills.includes(skill));
}

// BMGameAction::messageAttacker and messageDefender describe each participating
// die in order; reroll clauses additionally tell us its exact starting value.
function attackTransitions(attack, message) {
  const makeTransition = (before) => ({ before, after: { ...before }, captured: false });
  const roles = {
    attacker: attack.attackers.map(makeTransition),
    defender: attack.targets.map(makeTransition),
  };
  const described = new Set();
  for (const match of message.matchAll(/(?:^|;)\s*(Attacker|Defender)\s+(\S+)\s+([^;]*)/gi)) {
    const [, role, recipe, detail] = match;
    const reroll = detail.match(/\brerolled\s+(\d+)\s*=>\s*(\d+)/i);
    const changed = detail.match(/\brecipe changed (?:from\s+\S+\s+)?to\s+(\S+)/i);
    const candidates = roles[role.toLowerCase()].filter((item) =>
      dieMatches(item.before, { recipe }) &&
      (!reroll || dieValue(item.before) === Number(reroll[1])));
    let item = candidates.find((candidate) => !described.has(candidate));
    // Older/abbreviated logs can describe different effects in separate clauses.
    if (!item && candidates.length === 1) item = candidates[0];
    if (!item) continue;
    described.add(item);
    if (changed) {
      const newRecipe = changed[1].replace(/,$/, '');
      item.after = parseDieNotation(newRecipe + ':' + item.after.value) || item.after;
    }
    if (reroll) item.after.value = Number(reroll[2]);
    if (/\bwas captured\b/i.test(detail)) item.captured = true;
  }
  return roles;
}

function setDieNotation(die, parsed) {
  if (!dieMatches(die, parsed)) {
    die.recipe = parsed.recipe;
    die.sides = parsed.sides;
    die.skillArray = parsed.skillArray;
  }
  if (die.recipe === undefined) die.recipe = parsed.recipe;
  if (parsed.sides !== null && !die.sides && !die.size) die.sides = parsed.sides;
  if (!list(die.skillArray ?? die.skills).length && parsed.skillArray?.length) {
    die.skillArray = parsed.skillArray;
  }
  die.value = parsed.value;
}

function createDie(parsed) {
  return cloneDie({ ...parsed, properties: [] });
}

// Assign every exact recipe+roll match before considering a fallback, and use
// a die at most once. A unique recipe-only fallback is an approximation, not
// a license to change every die of that recipe.
function matchParticipants(transitions, phase, groupFor) {
  const used = new Set();
  const matches = transitions.map((transition) => ({
    transition,
    group: groupFor(transition),
    parsed: transition[phase],
    die: null,
  }));
  for (const match of matches) {
    const die = match.group.find((candidate) =>
      !used.has(candidate) && dieMatches(candidate, match.parsed) &&
      dieValue(candidate) === dieValue(match.parsed));
    if (die) {
      used.add(die);
      match.die = die;
    }
  }
  for (const match of matches) {
    if (match.die) continue;
    const candidates = match.group.filter((die) => !used.has(die) && dieMatches(die, match.parsed));
    if (candidates.length === 1) {
      match.die = candidates[0];
      match.approximate = true;
      used.add(match.die);
    }
  }
  return matches;
}

function moveDie(die, from, to) {
  if (from === to) return;
  from.splice(from.indexOf(die), 1);
  to.push(die);
}

function clearCaptureFlag(die) {
  die.properties = list(die.properties).filter((property) => property !== 'WasJustCaptured');
}

function locateAttack(players, playerIndex, targetIndex, attack, message, phase) {
  const attacker = players[playerIndex];
  const defender = players[targetIndex];
  const transitions = attackTransitions(attack, message);
  const attackers = matchParticipants(transitions.attacker, phase, () => attacker.activeDieArray);
  const targets = matchParticipants(transitions.defender, phase, (item) =>
    phase === 'after' && item.captured ? attacker.capturedDieArray : defender.activeDieArray);
  let approximate = false;
  for (const match of [...attackers, ...targets]) {
    if (!match.die) {
      match.die = createDie(match.parsed);
      match.group.push(match.die);
      approximate = true;
    }
    if (match.approximate) approximate = true;
    setDieNotation(match.die, match.parsed);
  }
  return { attackers, targets, approximate };
}

function transitionPlayers(players, playerIndex, targetIndex, participants, phase) {
  const copy = clonePlayers(players);
  clearReplayRoles(copy);
  const attacker = copy[playerIndex];
  const defender = copy[targetIndex];
  for (const [matches, role] of [[participants.attackers, 'attacker'], [participants.targets, 'target']]) {
    for (const match of matches) {
      const player = role === 'attacker' ? attacker : defender;
      const from = match.transition.captured && phase === 'before'
        ? attacker.capturedDieArray : player.activeDieArray;
      const die = from.find((candidate) => candidate[replayIdentity] === match.die[replayIdentity]);
      setDieNotation(die, match.transition[phase]);
      clearCaptureFlag(die);
      if (match.transition.captured && phase === 'after') {
        moveDie(die, from, attacker.capturedDieArray);
        die.properties.push('WasJustCaptured');
      } else if (match.transition.captured && phase === 'before') {
        moveDie(die, from, defender.activeDieArray);
      }
      die.replayRole = phase === 'before' ? role : 'changed';
    }
  }
  return copy;
}

function markParticipants(participants, phase) {
  participants.attackers.forEach(({ die }) => { die.replayRole = phase === 'before' ? 'attacker' : 'changed'; });
  participants.targets.forEach(({ die }) => { die.replayRole = phase === 'before' ? 'target' : 'changed'; });
}

function roundBoundaryIndex(entries, roundNumber) {
  if (!Number.isFinite(Number(roundNumber))) return -1;
  let boundary = -1;
  entries.forEach((entry, index) => {
    const message = String(entry.message || '');
    const match = message.match(/\bEnd of round:.*won round (\d+)\b/i) ||
      message.match(/\bRound (\d+) ended in a draw\b/i);
    if (match && Number(match[1]) < Number(roundNumber)) boundary = index;
  });
  return boundary;
}

function completedRoundSegments(entries) {
  const segments = [];
  let start = 0;
  entries.forEach((entry, index) => {
    const message = String(entry.message || '');
    const end = message.match(/\bEnd of round:.*won round (\d+)\b/i) ||
      message.match(/\bRound (\d+) ended in a draw\b/i);
    if (!end) return;
    segments.push({ roundNumber: Number(end[1]), entries: entries.slice(start, index + 1) });
    start = index + 1;
  });
  return segments;
}

function initialRoundPlayers(entry, currentPlayers) {
  const message = String(entry.message || '');
  if (!/\bInitial die values:/i.test(message)) return null;
  const players = clonePlayers(currentPlayers);
  for (const player of players) {
    const escapedName = String(player.playerName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = message.match(new RegExp(`${escapedName} rolled \\[([^\\]]*)\\]`, 'i'));
    const dice = match ? parseDice(match[1]) : null;
    if (!dice) return null;
    player.activeDieArray = dice.map((die) => createDie(die));
    player.capturedDieArray = [];
    player.outOfPlayDieArray = [];
  }
  return players;
}

function resetRoundPlayers(currentPlayers) {
  const players = clonePlayers(currentPlayers);
  players.forEach((player) => {
    player.activeDieArray = [];
    player.capturedDieArray = [];
    player.outOfPlayDieArray = [];
  });
  return players;
}

function addRoundMetadata(steps, roundNumber) {
  return steps.map((step) => ({ ...step, roundNumber }));
}

function replayEntryKey(entry, duplicateNumber) {
  const source = `${entry.timestamp}\u0000${entry.player || ''}\u0000${entry.message || ''}`;
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(36)}-${duplicateNumber}`;
}

function addReplayEntryKeys(entries) {
  const duplicates = new Map();
  entries.forEach((entry) => {
    const fingerprint = `${entry.timestamp}\u0000${entry.player || ''}\u0000${entry.message || ''}`;
    const duplicateNumber = duplicates.get(fingerprint) || 0;
    duplicates.set(fingerprint, duplicateNumber + 1);
    entry.replayEntryKey = replayEntryKey(entry, duplicateNumber);
  });
}

function buildRoundForward(entries, initialPlayers, roundNumber) {
  let state = clonePlayers(initialPlayers);
  const steps = [];
  for (const entry of entries) {
    if (!entry.attack) {
      const players = clonePlayers(state);
      clearReplayRoles(players);
      steps.push({
        type: 'event', player: entry.player, message: entry.message,
        timestamp: entry.timestamp, logIndex: entry.originalIndex,
        replayId: `${entry.replayEntryKey}-event`, players, roundNumber,
      });
      continue;
    }
    const playerIndex = state.findIndex((player) => player.playerName === entry.player);
    const targetIndex = state.findIndex((_, index) => index !== playerIndex);
    if (playerIndex < 0 || targetIndex < 0) continue;

    const beforePlayers = clonePlayers(state);
    clearReplayRoles(beforePlayers);
    const participants = locateAttack(beforePlayers, playerIndex, targetIndex, entry.attack, entry.message, 'before');
    markParticipants(participants, 'before');
    steps.push({
      type: 'attack', player: entry.player, playerIndex, targetIndex,
      attackType: entry.attack.attackType, message: entry.message,
      timestamp: entry.timestamp, logIndex: entry.originalIndex, players: beforePlayers, roundNumber,
      replayId: `${entry.replayEntryKey}-attack`, approximateStep: participants.approximate,
    });

    const afterPlayers = transitionPlayers(beforePlayers, playerIndex, targetIndex, participants, 'after');
    steps.push({
      type: 'result', player: entry.player, message: entry.message,
      timestamp: entry.timestamp, logIndex: entry.originalIndex, players: afterPlayers, roundNumber,
      replayId: `${entry.replayEntryKey}-result`, approximateStep: participants.approximate,
    });
    state = afterPlayers;
  }
  return steps;
}

function assignRoundSlots(steps, currentState, initial) {
  if (!steps.length) return;
  const displayPlayers = (step) => step.type === 'current' ? currentState : step.players;
  const activeSlots = currentState.map(() => new Map());
  const capturedSlots = currentState.map(() => new Map());
  const first = displayPlayers(steps[0]);
  function add(slotMap, die) {
    const identity = die[replayIdentity];
    if (!slotMap.has(identity)) slotMap.set(identity, slotMap.size);
  }
  activeSlots.forEach((slotMap, playerIndex) => {
    const active = first[playerIndex].activeDieArray;
    if (initial) {
      const logged = initial[playerIndex].activeDieArray.map((die) => ({ before: die }));
      const matches = matchParticipants(logged, 'before', () => active);
      for (const { die } of matches) if (die) add(slotMap, die);
    }
    // When the initial rolls are absent, use a canonical presentation order
    // from the earliest reconstructed frame, not the API's shrinking order.
    active.slice().sort((firstDie, secondDie) =>
      recipeKey(firstDie).localeCompare(recipeKey(secondDie)) ||
      String(dieValue(firstDie)).localeCompare(String(dieValue(secondDie)), 'en', { numeric: true }))
      .forEach((die) => add(slotMap, die));
    for (const step of steps) {
      const player = displayPlayers(step)[playerIndex];
      player.activeDieArray.forEach((die) => add(slotMap, die));
      player.capturedDieArray.forEach((die) => add(capturedSlots[playerIndex], die));
    }
  });
  const counts = activeSlots.map((slotMap) => slotMap.size);
  const maxCaptured = Math.max(0, ...counts, ...capturedSlots.map((slotMap) => slotMap.size));
  for (const step of steps) {
    step.activeSlotCounts = counts;
    step.maxCaptured = maxCaptured;
    const players = displayPlayers(step);
    step.activeSlots = players.map((player, index) =>
      player.activeDieArray.map((die) => activeSlots[index].get(die[replayIdentity])));
    step.capturedSlots = players.map((player, index) =>
      player.capturedDieArray.map((die) => capturedSlots[index].get(die[replayIdentity])));
  }
}

export function buildReplaySteps(actionLog, currentPlayers, roundNumber) {
  const entries = list(actionLog)
    .map((entry, index) => ({
      ...entry,
      originalIndex: index,
      attack: parseAttackMessage(entry.message),
    }))
    .sort((first, second) => (Number(first.timestamp) || 0) - (Number(second.timestamp) || 0) ||
      first.originalIndex - second.originalIndex);
  addReplayEntryKeys(entries);
  const roundStart = roundBoundaryIndex(entries, roundNumber);
  const replayEntries = roundStart < 0 ? entries : entries.slice(roundStart + 1);
  const earlierEntries = roundStart < 0 ? [] : entries.slice(0, roundStart + 1);
  const earlierSteps = [];
  for (const segment of completedRoundSegments(earlierEntries)) {
    const loggedInitial = segment.entries
      .map((entry) => initialRoundPlayers(entry, currentPlayers))
      .find(Boolean);
    const initial = loggedInitial || resetRoundPlayers(currentPlayers);
    earlierSteps.push(...buildRoundForward(segment.entries, initial, segment.roundNumber)
      .map((step) => ({ ...step, approximateRound: !loggedInitial })));
  }

  const currentState = clonePlayers(currentPlayers);
  let state = currentState;
  const reversedSteps = [];
  const addEventStep = (entry) => {
    const players = clonePlayers(state);
    clearReplayRoles(players);
    reversedSteps.push({
      type: 'event',
      player: entry.player,
      message: entry.message,
      timestamp: entry.timestamp,
      logIndex: entry.originalIndex,
      replayId: `${entry.replayEntryKey}-event`,
      players,
    });
  };
  for (const entry of replayEntries.slice().reverse()) {
    if (!entry.attack) {
      addEventStep(entry);
      continue;
    }
    const playerIndex = state.findIndex((player) => player.playerName === entry.player);
    if (playerIndex < 0) {
      addEventStep(entry);
      continue;
    }
    const targetIndex = state.findIndex((_, index) => index !== playerIndex);
    if (targetIndex < 0) continue;

    const afterPlayers = clonePlayers(state);
    clearReplayRoles(afterPlayers);
    const participants = locateAttack(afterPlayers, playerIndex, targetIndex, entry.attack, entry.message, 'after');
    markParticipants(participants, 'after');
    reversedSteps.push({
      type: 'result',
      player: entry.player,
      message: entry.message,
      timestamp: entry.timestamp,
      logIndex: entry.originalIndex,
      replayId: `${entry.replayEntryKey}-result`,
      approximateStep: participants.approximate,
      players: afterPlayers,
    });

    const beforePlayers = transitionPlayers(afterPlayers, playerIndex, targetIndex, participants, 'before');
    reversedSteps.push({
      type: 'attack',
      player: entry.player,
      playerIndex,
      targetIndex,
      attackType: entry.attack.attackType,
      message: entry.message,
      timestamp: entry.timestamp,
      logIndex: entry.originalIndex,
      replayId: `${entry.replayEntryKey}-attack`,
      approximateStep: participants.approximate,
      players: beforePlayers,
    });
    state = beforePlayers;
  }

  const latestRound = Number(roundNumber) || null;
  const steps = [
    ...earlierSteps,
    ...addRoundMetadata(reversedSteps.reverse(), latestRound),
    { type: 'current', players: currentPlayers, roundNumber: latestRound },
  ];

  // Slot identities are only for presentation, and stay fixed across a full
  // round. Match the initial roll order from the log when available so slots
  // also remain predictable after the API removes a captured die.
  const roundEntries = [...completedRoundSegments(earlierEntries),
    { roundNumber: latestRound, entries: replayEntries }];
  for (const segment of roundEntries) {
    const roundSteps = steps.filter((step) => step.roundNumber === segment.roundNumber);
    const initial = segment.entries.map((entry) => initialRoundPlayers(entry, currentPlayers)).find(Boolean);
    assignRoundSlots(roundSteps, currentState, initial);
  }
  return steps;
}

export function buildCapturedHistory(actionLog, players, throughLogIndex = Infinity, roundNumber, includeThroughEntry = true) {
  const playerList = list(players);
  const history = playerList.map(() => []);
  const entries = list(actionLog)
    .map((entry, originalIndex) => ({ ...entry, originalIndex }))
    .sort((first, second) => (Number(first.timestamp) || 0) - (Number(second.timestamp) || 0) ||
      first.originalIndex - second.originalIndex);
  const roundStart = roundBoundaryIndex(entries, roundNumber);
  const roundEnd = Number.isFinite(Number(roundNumber))
    ? entries.findIndex((entry, index) => {
      if (index <= roundStart) return false;
      const message = String(entry.message || '');
      const match = message.match(/\bEnd of round:.*won round (\d+)\b/i) ||
        message.match(/\bRound (\d+) ended in a draw\b/i);
      return match && Number(match[1]) === Number(roundNumber);
    })
    : -1;
  const limitEntry = Number.isFinite(throughLogIndex)
    ? entries.find((entry) => entry.originalIndex === throughLogIndex)
    : null;
  const limitTimestamp = Number(limitEntry?.timestamp) || 0;

  for (const entry of entries.slice(roundStart + 1, roundEnd < 0 ? undefined : roundEnd + 1)) {
    const isLimitEntry = limitEntry && entry.originalIndex === limitEntry.originalIndex;
    if (Number.isFinite(throughLogIndex) && (
      !limitEntry ||
      (Number(entry.timestamp) || 0) > limitTimestamp ||
      ((Number(entry.timestamp) || 0) === limitTimestamp && entry.originalIndex > limitEntry.originalIndex) ||
      (!includeThroughEntry && isLimitEntry)
    )) continue;
    const attack = parseAttackMessage(entry.message);
    if (!attack) continue;
    const playerIndex = playerList.findIndex((player) => player.playerName === entry.player);
    const targetIndex = playerList.findIndex((_, index) => index !== playerIndex);
    if (playerIndex < 0 || targetIndex < 0) continue;

    const { defender } = attackTransitions(attack, entry.message);
    for (const transition of defender) {
      if (!transition.captured) continue;
      history[playerIndex].push({
        ...transition.after,
        properties: ['WasJustCaptured'],
        originalPlayerIndex: targetIndex,
        capturedByIndex: playerIndex,
        timestamp: entry.timestamp,
        logIndex: entry.originalIndex,
      });
    }
  }

  return history;
}
