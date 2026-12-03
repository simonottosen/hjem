import type { Address, Sale, Aggregation, CompsEstimate } from "./types";

// --- Sqm Statistics (port of Go SalesStatistics, simplified) ---

export function computeSqmStats(
  addresses: Address[],
  sales: Sale[],
  primaryIdx: number
): Record<string, Aggregation> {
  // Group by year
  const groups: Record<number, number[]> = {};
  for (const s of sales) {
    const addr = addresses[s.addr_idx];
    const size = s.sq_meters > 0 ? s.sq_meters : addr?.building_size ?? 0;
    if (size === 0) continue;
    if (soldBeforeBuilt(s, addr)) continue;

    const year = new Date(s.when).getFullYear();
    const sqmPrice = s.amount / size;
    if (!groups[year]) groups[year] = [];
    groups[year].push(sqmPrice);
  }

  const result: Record<string, Aggregation> = {};
  for (const [yearStr, prices] of Object.entries(groups)) {
    if (prices.length === 0) continue;
    const agg = aggregation(prices);
    // Use ISO date key matching server format
    const key = `${yearStr}-01-01T00:00:00Z`;
    result[key] = agg;
  }

  return result;
}

// A sale of a building that no longer stands: Boliga lists every sale with the
// size and build year of the building on the plot today, so when a house is
// torn down and rebuilt after a sale, the row puts the old house's price over
// the new one's area. Such a sale is no comp, no part of a year's mean, and no
// purchase to measure the home by. Mirrors soldBeforeBuilt in comps.go, which
// has the example.
//
// Given the yearly means, a sale in the build year that was of the plot
// (soldAsPlot) counts too. The comps apply that rule themselves, against the
// mean they market-adjust by; the means are left out of computeSqmStats,
// which is what computes them, as on the server.
export function soldBeforeBuilt(
  s: Sale,
  addr: Address | undefined,
  globalStats?: Record<string, Aggregation>
): boolean {
  const year = new Date(s.when).getUTCFullYear();
  if (saleBuildYear(s, addr) > year) return true;
  if (!globalStats) return false;
  const size = s.sq_meters > 0 ? s.sq_meters : addr?.building_size ?? 0;
  const mean = globalStats[`${year}-01-01T00:00:00Z`]?.mean ?? 0;
  return size > 0 && mean > 0 && soldAsPlot(s, addr, s.amount / size, mean);
}

function saleBuildYear(s: Sale, addr: Address | undefined): number {
  return s.build_year > 0 ? s.build_year : addr?.built_year ?? 0;
}

// A sale in its house's build year at under exp(−PLOT_GAP) of the year's mean
// kr/m² was of the plot or a shell, not the house. Mirrors soldAsPlot in
// comps.go, which has the measurement.
const PLOT_GAP = 0.5;

function soldAsPlot(s: Sale, addr: Address | undefined, sqmPrice: number, yearMean: number): boolean {
  return saleBuildYear(s, addr) === new Date(s.when).getUTCFullYear() && sqmPrice < yearMean * Math.exp(-PLOT_GAP);
}

function aggregation(prices: number[]): Aggregation {
  const n = prices.length;
  if (n === 0) return { mean: 0, std: 0, n: 0 };

  const sum = prices.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const variance =
    prices.reduce((a, p) => a + (p - mean) * (p - mean), 0) / n;
  const std = Math.sqrt(variance);

  return {
    mean: Math.round(mean),
    std: Math.round(std),
    n,
  };
}

// --- Projections (port of Go projection logic) ---

export function computeProjections(
  primarySales: Sale[],
  globalStats: Record<string, Aggregation>,
  buildingSize: number
): Array<Record<string, number>> {
  if (buildingSize === 0) return [];

  const projections: Array<Record<string, number>> = [];

  for (const s of primarySales) {
    const sqmPrice = s.amount / buildingSize;
    const saleYear = new Date(s.when).getFullYear();
    const saleYearKey = `${saleYear}-01-01T00:00:00Z`;
    const saleYearMean = globalStats[saleYearKey]?.mean;
    if (!saleYearMean || saleYearMean === 0) continue;

    const factor = sqmPrice / saleYearMean;
    const proj: Record<string, number> = {};

    for (const [dateStr, agg] of Object.entries(globalStats)) {
      if (agg.mean === 0) continue;
      const year = new Date(dateStr).getFullYear();
      if (year === saleYear) {
        proj[dateStr] = Math.round(sqmPrice);
      } else if (year > saleYear) {
        proj[dateStr] = Math.round(agg.mean * factor);
      }
    }

    projections.push(proj);
  }

  return projections;
}

// --- Comps Estimate (port of Go ComputeCompsEstimate) ---

const TIME_LAMBDA = 0.3;
const SIZE_SIGMA = 0.25;
const ROOM_SIGMA = 1.5;
const AGE_SIGMA = 20.0;
const DIST_HALF = 0.2; // km
const MAX_COMPS = 30;
const MIN_COMPS = 3;

function gaussian(x: number, sigma: number): number {
  return Math.exp(-(x * x) / (2 * sigma * sigma));
}

// addrLatLon mirrors the Go helper of the same name. The `lat` and `long` the
// server serializes are the Address columns of those names, and those hold DAR's
// x and y the other way round — x, the longitude, is in `lat`. Taking them at
// face value leaves both points consistent with each other, so the distance that
// comes out is plausible rather than obviously wrong: what breaks is the cos(lat)
// term shrinking a degree of longitude, evaluated at Copenhagen's 12.5°E instead
// of its 55.7°N, which stretches east-west separation by 1.77x and leaves
// north-south about right.
function addrLatLon(a: Address | undefined): [number, number] {
  return [a?.long ?? 0, a?.lat ?? 0];
}

export function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371.0;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const lat1r = (lat1 * Math.PI) / 180;
  const lat2r = (lat2 * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1r) * Math.cos(lat2r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function closestYearMean(
  globalStats: Record<string, Aggregation>,
  targetYear: number
): number {
  let bestDist = Infinity;
  let bestMean = 0;
  for (const [dateStr, agg] of Object.entries(globalStats)) {
    const y = new Date(dateStr).getFullYear();
    const d = Math.abs(y - targetYear);
    if (d < bestDist && agg.mean > 0) {
      bestDist = d;
      bestMean = agg.mean;
    }
  }
  return bestMean;
}

export function computeCompsEstimate(
  primary: Address,
  addresses: Address[],
  sales: Sale[],
  globalStats: Record<string, Aggregation>
): CompsEstimate | null {
  const b = computeCompsBenchmark(primary, addresses, sales, globalStats, Date.now());
  if (!b) return null;

  const primarySize = primary.building_size;
  const value = Math.round(b.sqmPrice * primarySize);
  const low = Math.max(0, Math.round((b.sqmPrice - b.std) * primarySize));
  const high = Math.round((b.sqmPrice + b.std) * primarySize);

  const nComps = b.comps.length;
  const rangePct = (high - low) / value;

  let confidence: "high" | "medium" | "low" = "low";
  if (nComps >= 15 && b.totalWeight > 3.0 && rangePct < 0.3) {
    confidence = "high";
  } else if (nComps >= 8 && b.totalWeight > 1.5 && rangePct < 0.5) {
    confidence = "medium";
  }

  return {
    value,
    sqm_price: Math.round(b.sqmPrice),
    low,
    high,
    confidence,
    num_comps: nComps,
  };
}

interface Candidate {
  adjustedSqmPrice: number;
  weight: number;
}

// What the comparable neighbours sold for per m² as of a date: the comps
// estimate before it is multiplied by the home's size. Mirrors CompsBenchmark
// in comps.go.
export interface CompsBenchmark {
  sqmPrice: number;
  // The weighted standard deviation of the comps' log prices: how far, in
  // relative terms, one comparable home typically sells from the next.
  logSpread: number;
  std: number;
  totalWeight: number;
  comps: Candidate[];
}

// One comparable neighbour as the page draws it: its gap to the benchmark in
// log price, and its weight relative to the heaviest comp (0–1].
export interface Neighbour {
  gap: number;
  weight: number;
}

export function neighbourGaps(b: CompsBenchmark): Neighbour[] {
  const top = Math.max(...b.comps.map((c) => c.weight));
  return b.comps.map((c) => ({ gap: Math.log(c.adjustedSqmPrice / b.sqmPrice), weight: c.weight / top }));
}

// The weighted share of the comps that sold for less per m² than sqmPrice.
export function shareBelow(b: CompsBenchmark, sqmPrice: number): number {
  let below = 0;
  for (const c of b.comps) {
    if (c.adjustedSqmPrice < sqmPrice) below += c.weight;
  }
  return below / b.totalWeight;
}

// The comparable sales analysis as of asOf (milliseconds). Today's estimate is
// the case asOf = now. For an earlier date it answers what the neighbours were
// selling for when the home itself was sold: prices are adjusted to that
// year's level instead of the latest, and a sale counts for less the further
// it lies from the date on either side. Mirrors ComputeCompsBenchmark.
export function computeCompsBenchmark(
  primary: Address,
  addresses: Address[],
  sales: Sale[],
  globalStats: Record<string, Aggregation>,
  asOf: number
): CompsBenchmark | null {
  if (!primary || primary.building_size === 0) return null;

  // The price level to adjust to: the mean of asOf's year, or of the closest
  // priced year. For asOf = now that is the latest one.
  const targetMean = closestYearMean(globalStats, new Date(asOf).getFullYear());
  if (targetMean === 0) return null;

  const primarySize = primary.building_size;
  const primaryRooms = primary.rooms;
  const primaryBuildYear = primary.built_year;
  const [primaryLat, primaryLon] = addrLatLon(primary);

  const candidates: Candidate[] = [];

  for (const s of sales) {
    if (s.addr_idx === 0) continue; // skip primary

    const addr = addresses[s.addr_idx];
    if (soldBeforeBuilt(s, addr)) continue;
    const size = s.sq_meters > 0 ? s.sq_meters : addr?.building_size ?? 0;
    if (size === 0) continue;

    const sqmPrice = s.amount / size;
    if (sqmPrice <= 0) continue;

    // Market-adjust
    const saleYear = new Date(s.when).getFullYear();
    const saleYearKey = `${saleYear}-01-01T00:00:00Z`;
    let saleYearMean = globalStats[saleYearKey]?.mean ?? 0;
    if (saleYearMean <= 0) {
      saleYearMean = closestYearMean(globalStats, saleYear);
      if (saleYearMean <= 0) continue;
    }
    if (soldAsPlot(s, addr, sqmPrice, saleYearMean)) continue;
    const adjusted = sqmPrice * (targetMean / saleYearMean);

    // Weights
    const yearsAway =
      Math.abs(asOf - new Date(s.when).getTime()) / (1000 * 60 * 60 * 24 * 365.25);
    const wTime = Math.exp(-TIME_LAMBDA * yearsAway);

    const sizeDiffPct = (size - primarySize) / primarySize;
    const wSize = gaussian(sizeDiffPct, SIZE_SIGMA);

    const saleRooms = s.rooms > 0 ? s.rooms : addr?.rooms ?? 0;
    let wRooms = 1.0;
    if (primaryRooms > 0 && saleRooms > 0) {
      wRooms = gaussian(saleRooms - primaryRooms, ROOM_SIGMA);
    }

    const saleBuildYear = s.build_year > 0 ? s.build_year : addr?.built_year ?? 0;
    let wAge = 1.0;
    if (primaryBuildYear > 0 && saleBuildYear > 0) {
      wAge = gaussian(saleBuildYear - primaryBuildYear, AGE_SIGMA);
    }

    const [lat, lon] = addrLatLon(addr);
    const dist = haversineKm(primaryLat, primaryLon, lat, lon);
    const wDist = 1.0 / (1.0 + dist / DIST_HALF);

    const weight = wTime * wSize * wRooms * wAge * wDist;
    if (weight < 1e-6) continue;

    candidates.push({ adjustedSqmPrice: adjusted, weight });
  }

  if (candidates.length < MIN_COMPS) return null;

  // Top N by weight
  candidates.sort((a, b) => b.weight - a.weight);
  const top = candidates.slice(0, MAX_COMPS);

  let sumW = 0;
  let sumWP = 0;
  for (const c of top) {
    sumW += c.weight;
    sumWP += c.weight * c.adjustedSqmPrice;
  }
  if (sumW === 0) return null;

  const estSqm = sumWP / sumW;

  let sumWVar = 0;
  for (const c of top) {
    const diff = c.adjustedSqmPrice - estSqm;
    sumWVar += c.weight * diff * diff;
  }
  const wStd = Math.sqrt(sumWVar / sumW);

  // The same spread in log terms, around the log of the mean.
  let sumWLogVar = 0;
  for (const c of top) {
    const diff = Math.log(c.adjustedSqmPrice / estSqm);
    sumWLogVar += c.weight * diff * diff;
  }

  return {
    sqmPrice: estSqm,
    logSpread: Math.sqrt(sumWLogVar / sumW),
    std: wStd,
    totalWeight: sumW,
    comps: top,
  };
}

// --- The estimate adjusted for the home itself (port of AdjustedPremium in comps.go) ---
//
// The comps estimate says what the neighbours sell for and nothing about this
// home; indexing the home's own purchase price assumes the gap it had to its
// neighbours that day is permanent. Part of a gap is what the home is (where
// it lies, its plot, its layout) and stays. Part is the condition it was in,
// which the owner can change. Part is the luck of one deal, which does not
// come back. So the gap at purchase is first relieved of what the condition
// then explains, what is left is kept at OWN_GAP_WEIGHT, and the condition
// today is added on top. The constants and their sources are in comps.go.

export const OWN_GAP_WEIGHT = 0.3;
const CONDITION_WEIGHT = 0.5;
const MIN_SPREAD = 0.08;
const MAX_SPREAD = 0.25;
const MAX_OWN_GAP = 0.5;
// The five answers as places among the homes sold in the area: the worst
// tenth, the next fifth, the middle two fifths, the next fifth, the best
// tenth. Index 0 is no answer.
const CONDITION_Z = [0, -1.755, -0.861, 0, 0.861, 1.755];

// The condition of the home when it was bought and today, each 1 (worst) to 5
// (best) among the homes in the area, or absent when not answered.
export interface ConditionAnswers {
  then?: number;
  today?: number;
}

export function conditionStep(answer: number | undefined, spread: number): number {
  if (!answer || answer < 1 || answer > 5) return 0;
  return CONDITION_Z[answer] * CONDITION_WEIGHT * Math.max(MIN_SPREAD, Math.min(MAX_SPREAD, spread));
}

// What a house's age is worth over its comps, in log price, where its
// condition is not given: the measured premium of a young house, by age up to
// 5, 10, 15 and 25 years. Mirrors AgePremium in comps.go, which has the
// measurement.
const AGE_STEPS: [number, number][] = [[5, 0.058], [10, 0.036], [15, 0.026], [25, 0.012]];

export function agePremium(age: number | undefined): number {
  if (age === undefined || age < 0) return 0;
  for (const [maxAge, premium] of AGE_STEPS) if (age <= maxAge) return premium;
  return 0;
}

// A condition answer's step, or with no answer what the age is worth.
function conditionOrAge(answer: number | undefined, spread: number, age: number | undefined): number {
  return answer && answer >= 1 && answer <= 5 ? conditionStep(answer, spread) : agePremium(age);
}

// The home's premium over today's benchmark, in log price. ownGap is its gap
// to the benchmark on the day it was bought, or null when it has no sale;
// ageThen and ageToday the building's age at the purchase and now, which count
// in place of a condition question left unanswered.
export function adjustedPremium(
  spread: number,
  ownGap: number | null,
  then?: number,
  today?: number,
  ageThen?: number,
  ageToday?: number
): number {
  let premium = conditionOrAge(today, spread, ageToday);
  if (ownGap !== null) {
    const gap = Math.max(-MAX_OWN_GAP, Math.min(MAX_OWN_GAP, ownGap));
    premium += OWN_GAP_WEIGHT * (gap - conditionOrAge(then, spread, ageThen));
  }
  return premium;
}

export interface AdjustedEstimate {
  value: number;
  low: number;
  high: number;
  // What the comparable neighbours alone say the home is worth today.
  typical: number;
  // The home's premium over that, and the three parts it is the sum of, all
  // in log price: what is kept of the gap at purchase, less what the
  // condition then explained of it, plus the condition today.
  premium: number;
  kept: number;
  conditionThen: number;
  conditionToday: number;
  // The building's year when its age stood in for an unanswered condition
  // question, then or today; null when no age counted.
  ageFrom: number | null;
  // The weighted share of the comparable neighbours priced below the home.
  shareBelow: number;
  // The home's own sale against the neighbours of that day, when it has one.
  purchase: {
    when: string;
    amount: number;
    typical: number;
    gap: number;
    // The gap was larger than is believed and counted as the bound.
    capped: boolean;
    shareBelow: number;
    // The neighbours of that day, against their benchmark then.
    neighbours: Neighbour[];
  } | null;
}

// The home's latest sale. The street list carries one per home, so this is
// the purchase of whoever owns it now.
export function latestOwnSale(sales: Sale[]): Sale | null {
  let own: Sale | null = null;
  for (const s of sales) {
    if (s.addr_idx !== 0 || s.amount <= 0) continue;
    if (!own || new Date(s.when).getTime() > new Date(own.when).getTime()) own = s;
  }
  return own;
}

// Null when there is nothing to adjust by: no sale of the home to hold
// against its neighbours, no answer about its condition today, and no age
// young enough to count.
export function computeAdjustedEstimate(
  primary: Address,
  addresses: Address[],
  sales: Sale[],
  globalStats: Record<string, Aggregation>,
  answers: ConditionAnswers,
  now: number = Date.now()
): AdjustedEstimate | null {
  const today = computeCompsBenchmark(primary, addresses, sales, globalStats, now);
  if (!today) return null;
  const size = primary.building_size;

  // A sale of the house that stood before the one there now says nothing
  // about this one, and the home is adjusted as one never sold.
  const own = latestOwnSale(sales);
  let purchase: AdjustedEstimate["purchase"] = null;
  if (own && !soldBeforeBuilt(own, primary, globalStats)) {
    const then = computeCompsBenchmark(primary, addresses, sales, globalStats, new Date(own.when).getTime());
    if (then) {
      const ownSize = own.sq_meters > 0 ? own.sq_meters : size;
      const sqmPrice = own.amount / ownSize;
      const gap = Math.log(sqmPrice / then.sqmPrice);
      purchase = {
        when: own.when,
        amount: own.amount,
        typical: Math.round(then.sqmPrice * ownSize),
        gap: Math.max(-MAX_OWN_GAP, Math.min(MAX_OWN_GAP, gap)),
        capped: Math.abs(gap) > MAX_OWN_GAP,
        shareBelow: shareBelow(then, sqmPrice),
        neighbours: neighbourGaps(then),
      };
    }
  }
  // The age of the building on the record today, at the purchase and now.
  const built = primary.built_year > 0 ? primary.built_year : null;
  const ageToday = built ? new Date(now).getUTCFullYear() - built : undefined;
  const ageThen = built && purchase ? new Date(purchase.when).getUTCFullYear() - built : undefined;
  if (!purchase && !answers.today && agePremium(ageToday) === 0) return null;

  const spread = today.logSpread;
  const conditionThen = purchase ? conditionOrAge(answers.then, spread, ageThen) : 0;
  const conditionToday = conditionOrAge(answers.today, spread, ageToday);
  const premium = adjustedPremium(
    spread, purchase ? purchase.gap : null, answers.then, answers.today, ageThen, ageToday
  );
  const ageCounted = (!answers.today && conditionToday !== 0) || (!!purchase && !answers.then && conditionThen !== 0);
  const sqmPrice = today.sqmPrice * Math.exp(premium);

  // Knowing what the home sold for narrows the band, but only by what that
  // sale predicts: a weight of one half leaves 87 % of it.
  const band = spread * (purchase ? Math.sqrt(1 - OWN_GAP_WEIGHT * OWN_GAP_WEIGHT) : 1);

  return {
    value: Math.round(sqmPrice * size),
    low: Math.round(sqmPrice * Math.exp(-band) * size),
    high: Math.round(sqmPrice * Math.exp(band) * size),
    typical: Math.round(today.sqmPrice * size),
    premium,
    kept: premium - conditionToday,
    conditionThen,
    conditionToday,
    ageFrom: ageCounted ? built : null,
    shareBelow: shareBelow(today, sqmPrice),
    purchase,
  };
}
