// The Aftershow's numbers, computed from the room's final votes and guesses and the official results:
// a function-by-function port of the app's ui/screens/AfterShowStats.kt. No DOM access, so
// tests/web/aftershowstats.test.mjs can check it with node --test.
//
// Inputs, as session.js keeps them: results {year, entries: [{order, rank, juryScore, publicScore}]}
// (entries in Firestore's document order, like the app), participants [{order, country, …}], votes
// {order: {memberId: points}}, guesses {memberId: {rank: order}}, members {memberId: username}.
//
// Order matters where the app's sorts are stable (ties keep the order they came in), so everything
// that is iterated in order is a Map or an array here: a plain object with number keys would always
// iterate in numeric order.
import { countryFlag, mapCentre } from "../i18n.js";

export const COMPATIBILITY_MIN_COMMON = 3;

// Kotlin's sortedWith/sortedBy are stable, and so is Array.prototype.sort.
const sorted = (array, cmp) => [...array].sort(cmp);
// compareBy on strings: plain UTF-16 order, as Kotlin's String.compareTo (not locale order).
const cmpStr = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sum = values => values.reduce((a, b) => a + b, 0);

// Rank 1 = most points; tied values share the average of their ranks.
export function averageRanks(values) {
  const order = sorted(values.map((_, i) => i), (a, b) => values[b] - values[a]);
  const ranks = new Array(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && values[order[j + 1]] === values[order[i]]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k]] = avg;
    i = j + 1;
  }
  return ranks;
}

// Taste match between two sets of points (Maps order → points): Spearman rank correlation over the
// songs in both, mapped from -1..1 to 0..100 %. Null when too few songs overlap or either side gave
// them all the same points.
export function matchPercent(mine, theirs) {
  const common = [...mine.keys()].filter(k => theirs.has(k));
  if (common.length < COMPATIBILITY_MIN_COMMON) return null;
  const a = averageRanks(common.map(k => mine.get(k)));
  const b = averageRanks(common.map(k => theirs.get(k)));
  const meanA = sum(a) / a.length;
  const meanB = sum(b) / b.length;
  let cov = 0, varA = 0, varB = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    cov += da * db; varA += da * da; varB += db * db;
  }
  if (varA === 0 || varB === 0) return null;
  const rho = cov / Math.sqrt(varA * varB);
  return Math.min(100, Math.max(0, Math.round((rho + 1) / 2 * 100)));
}

const byOrder = participants => new Map(participants.map(p => [p.order, p]));

// The heat maps' points per country (Map country → points): the room's total for each finalist,
// and the official jury + televote total.
export function roomPointsByCountry(results, participants, votes) {
  const p = byOrder(participants);
  return new Map(results.entries.filter(e => p.has(e.order))
    .map(e => [p.get(e.order).country, sum(Object.values(votes[e.order] ?? {}))]));
}

export function officialPointsByCountry(results, participants) {
  const p = byOrder(participants);
  return new Map(results.entries.filter(e => p.has(e.order))
    .map(e => [p.get(e.order).country, e.juryScore + e.publicScore]));
}

// Everything the Aftershow cards show (the app's AfterShowData).
export function afterShowData(results, participants, votes, guesses, members, myId) {
  const resolve = id => members[id] ?? id.slice(0, 6);
  const orderToParticipant = byOrder(participants);
  const entries = results.entries;
  // The votes in the app's order: its map follows Firestore's document order, the running orders
  // compared as strings ("1", "10", "11", …, "2"), then as each entry lists its members. A JS object
  // would list them by number. The order decides which songs tied at a top-5/top-10 cut count.
  const voteList = Object.entries(votes).sort(([a], [b]) => cmpStr(a, b))
    .map(([order, byMember]) => [Number(order), Object.entries(byMember)]);

  const voteSums = new Map(entries.map(e => [e.order, sum(Object.values(votes[e.order] ?? {}))]));
  const hasVotes = [...voteSums.values()].some(v => v > 0);
  const userVoteSums = new Map();
  for (const [, byMember] of voteList) {
    for (const [id, pts] of byMember) {
      const name = resolve(id);
      userVoteSums.set(name, (userVoteSums.get(name) ?? 0) + pts);
    }
  }
  const scored = [...voteSums].filter(([, v]) => v > 0);   // [order, total] in entry order
  const countryOf = order => orderToParticipant.get(order)?.country ?? "";
  const userRanks = new Map(hasVotes
    ? sorted(scored, (a, b) => (b[1] - a[1]) || cmpStr(countryOf(a[0]), countryOf(b[0]))).map(([order], i) => [order, i + 1])
    : []);
  const officialRanks = new Map(entries.map(e => [e.order, e.rank]));
  const userVoteMap = new Map();
  for (const [order, byMember] of voteList) {
    for (const [id, pts] of byMember) {
      const name = resolve(id);
      if (!userVoteMap.has(name)) userVoteMap.set(name, new Map());
      userVoteMap.get(name).set(order, pts);
    }
  }

  const officialTop3ByRank = new Map(entries.filter(e => e.rank >= 1 && e.rank <= 3).map(e => [e.rank, e.order]));
  const officialTop3Orders = new Set(officialTop3ByRank.values());
  const guessScore = picks => {
    let score = 0;
    for (const [rank, order] of picks) {
      if (officialTop3Orders.has(order)) score += officialTop3ByRank.get(rank) === order ? 2 : 1;
    }
    return score;
  };
  const guessScores = sorted(
    Object.entries(guesses)
      .map(([id, picks]) => {
        const m = new Map(Object.entries(picks).map(([rank, order]) => [Number(rank), order]));
        return { username: resolve(id), score: guessScore(m), picks: m };
      })
      .filter(g => g.picks.size > 0),
    (a, b) => ((a.score > 0 ? 0 : 1) - (b.score > 0 ? 0 : 1)) || (b.score - a.score) || cmpStr(a.username, b.username));

  const byRank = sorted(entries, (a, b) => a.rank - b.rank);
  const officialTop5 = new Set(byRank.slice(0, 5).map(e => e.order));
  const officialTop10 = new Set(byRank.slice(0, 10).map(e => e.order));
  // Highest points first, ties in the order given; the first n orders.
  const topOrders = (pairs, n) => new Set(sorted(pairs.filter(([, v]) => v > 0), (a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k));
  const overlap = (a, b) => [...a].filter(x => b.has(x)).length;
  const groupTop5 = hasVotes ? topOrders(scored, 5) : new Set();
  const groupTop10 = hasVotes ? topOrders(scored, 10) : new Set();
  const groupOverlap5 = overlap(groupTop5, officialTop5);
  const groupOverlap10 = overlap(groupTop10, officialTop10);
  const userOverlaps = hasVotes
    ? sorted([...userVoteMap].map(([username, orderPoints]) => ({
      username,
      top5: overlap(topOrders([...orderPoints], 5), officialTop5),
      top10: overlap(topOrders([...orderPoints], 10), officialTop10),
    })), (a, b) => b.top10 - a.top10)
    : [];

  const generousUsers = sorted([...userVoteSums], (a, b) => b[1] - a[1]);   // [name, points]

  // Keyed by member ID (not name), so two members can't be merged by a shared username.
  const votesById = new Map();
  for (const [order, byMember] of voteList) {
    for (const [id, pts] of byMember) {
      if (!votesById.has(id)) votesById.set(id, new Map());
      votesById.get(id).set(order, pts);
    }
  }
  const myVotes = (myId != null && votesById.get(myId)) || new Map();
  const compatibilities = myVotes.size === 0 ? [] : sorted(
    [...votesById].filter(([id]) => id !== myId)
      .map(([id, theirs]) => ({ username: resolve(id), percent: matchPercent(myVotes, theirs) }))
      .filter(c => c.percent != null),
    (a, b) => (b.percent - a.percent) || cmpStr(a.username, b.username));

  // Consensus / divisive: only the members who scored a song count towards it. A song needs at least
  // half of the final's voters (and at least 2) so one lone 12 can't be the consensus pick.
  const voterIds = [...votesById].filter(([, pts]) => [...pts.values()].some(p => p > 0)).map(([id]) => id);
  const minScorers = Math.max(2, Math.floor((voterIds.length + 1) / 2));
  const songSpreads = voterIds.length < 2 ? [] : entries.flatMap(e => {
    const pts = voterIds.map(id => votesById.get(id).get(e.order)).filter(p => p != null && p > 0);
    if (pts.length < minScorers) return [];
    const mean = sum(pts) / pts.length;
    return [{ order: e.order, points: sorted(pts, (a, b) => a - b), mean,
      spread: Math.sqrt(sum(pts.map(p => (p - mean) * (p - mean))) / pts.length) }];
  });
  // Most agreed on: smallest spread, whatever the points; ties go to the song more members agreed on.
  const consensusPicks = sorted(songSpreads, (a, b) => (a.spread - b.spread) || (b.points.length - a.points.length)
    || (b.mean - a.mean) || cmpStr(countryOf(a.order), countryOf(b.order))).slice(0, 3);
  // A song never appears in both lists, which could otherwise happen when only a few songs qualify.
  const mostDivisive = sorted(songSpreads.filter(s => s.spread > 0 && !consensusPicks.includes(s)),
    (a, b) => (b.spread - a.spread) || (b.mean - a.mean) || cmpStr(countryOf(a.order), countryOf(b.order))).slice(0, 3);

  const robScores = hasVotes
    ? entries.filter(e => (voteSums.get(e.order) ?? 0) > 0 && userRanks.has(e.order))
      .map(e => ({ order: e.order, diff: userRanks.get(e.order) - e.rank }))
    : [];
  const mostRobbed = sorted(robScores, (a, b) => a.diff - b.diff).slice(0, 3);
  const biggestSurprise = sorted(robScores, (a, b) => b.diff - a.diff).slice(0, 3);

  const offMapFlags = participants.filter(p => mapCentre(p.country) == null).map(p => countryFlag(p.country)).join(" ");

  return {
    year: results.year,
    guessScores,
    hasVotes,
    groupOverlap5,
    groupOverlap10,
    userOverlaps,
    myUsername: myId != null ? members[myId] ?? null : null,
    myId,
    hasOwnVotes: myVotes.size > 0,
    compatibilities,
    consensusVoterCount: voterIds.length,
    consensusPicks,
    mostDivisive,
    generousUsers,
    officialTop3Orders,
    officialTop3ByRank,
    orderToParticipant,
    mostRobbed,
    biggestSurprise,
    userRanks,
    officialRanks,
    officialEntries: entries,
    offMapFlags,
  };
}

// ── Share images (AfterShowScreen.kt) ────────────────────────────────────────

// The summary image's tiles (summaryTiles): the most telling one-liners from the cards, in order of
// interest; tiles that don't apply are left out. Each is { kind, … } with what its text needs.
export function summaryTiles(data) {
  if (!data.hasVotes) return [];
  const scored = data.guessScores.filter(g => g.score > 0);
  const bestGuessers = scored.filter(g => g.score === scored[0]?.score);
  // maxByOrNull: the first of the highest.
  let closest = null;
  for (const uo of data.userOverlaps) if (!closest || uo.top10 * 10 + uo.top5 > closest.top10 * 10 + closest.top5) closest = uo;
  const generous = data.generousUsers[0];
  const surprise = data.biggestSurprise[0];
  const robbed = data.mostRobbed[0];
  const divisive = data.mostDivisive[0];
  return [
    bestGuessers.length ? { kind: "bestGuesser", names: bestGuessers.map(g => g.username), score: bestGuessers[0].score } : null,
    closest && closest.top10 > 0 ? { kind: "closest", username: closest.username, top10: closest.top10 } : null,
    surprise && surprise.diff > 0 ? { kind: "surprise", order: surprise.order } : null,
    robbed && robbed.diff < 0 ? { kind: "robbed", order: robbed.order } : null,
    divisive ? { kind: "divisive", spread: divisive } : null,
    generous ? { kind: "generous", username: generous[0], pts: generous[1] } : null,
  ].filter(Boolean);
}

// Ties are all named, up to three; beyond that, "AB, CD, EF +2".
export const namesLine = names =>
  names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} +${names.length - 3}`;

// BalancedTwoColumns: splits items (by height) into two columns, keeping their order within each,
// choosing the split whose column heights are closest; the first such split counting up from "all on
// the left" wins. Returns, per item, whether it goes in the right column.
export function balancedColumns(heights) {
  let bestMask = 0, bestDiff = Infinity;
  for (let mask = 0; mask < 1 << heights.length; mask++) {
    let left = 0, right = 0;
    heights.forEach((h, i) => { if ((mask >> i) & 1) right += h; else left += h; });
    if (Math.abs(left - right) < bestDiff) { bestDiff = Math.abs(left - right); bestMask = mask; }
  }
  return heights.map((_, i) => ((bestMask >> i) & 1) === 1);
}
