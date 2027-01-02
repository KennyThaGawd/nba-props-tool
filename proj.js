/* Props Lab projections — ONE engine shared by index.html (NBA), nfl.html (NFL) and tools/backtest.js.
   Base:  NBA  Last 5 35% · Last 10 30% · Season 25% · vs opponent (2 seasons, needs 2+ games) 10%
          NFL  Last 3 35% · Last 5 30% · Season 25% · vs opponent 10%     (weights tuned by the backtest)
   Then multiplicative adjustments, each shrunk toward neutral when its sample is small.
   Never uses game script, point spread, projected total or blowout risk. */
(function (G) {
"use strict";
const DAY = 864e5;
const dnum = (d) => Math.round(Date.parse(String(d).slice(0, 10) + "T12:00:00Z") / DAY);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const sum = (a) => a.reduce((s, x) => s + x, 0);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const fin = (x) => typeof x === "number" && isFinite(x);

/* ---------------- sport settings ---------------- */
const SPORT = {
  nba: {
    windows: [["Last 5", 5], ["Last 10", 10], ["Season", 0], ["vs opponent", 0]],
    weights: [0.35, 0.30, 0.25, 0.10],
    trend: [[3, 0.5], [5, 0.3], [10, 0.2]],          // playing-time trend weights
    labels: { pts: "Points", reb: "Rebounds", ast: "Assists", fg3m: "3PM", pra: "Pts+Reb+Ast", pr: "Pts+Reb",
              pa: "Pts+Ast", ra: "Reb+Ast", stl: "Steals", blk: "Blocks", sb: "Stl+Blk", tov: "Turnovers", min: "Minutes" },
    parts: { pra: ["pts", "reb", "ast"], pr: ["pts", "reb"], pa: ["pts", "ast"], ra: ["reb", "ast"], sb: ["stl", "blk"] },
    count: new Set(["fg3m", "stl", "blk", "sb", "tov"]),
    made: ["pts", "reb", "ast", "fg3m", "stl", "blk", "tov", "min"],
    time: "min", absent: 3, regularTime: 20,
  },
  nfl: {
    windows: [["Last 3", 3], ["Last 5", 5], ["Season", 0], ["vs opponent", 0]],
    weights: [0.35, 0.30, 0.25, 0.10],
    trend: [[2, 0.5], [3, 0.3], [5, 0.2]],
    labels: { pyd: "Pass yds", ptd: "Pass TDs", cmp: "Completions", att: "Pass attempts", int: "Interceptions",
              ryd: "Rush yds", car: "Carries", rtd: "Rush TDs", rec: "Receptions", tgt: "Targets", recyd: "Rec yds",
              rectd: "Rec TDs", rry: "Rush+Rec yds", pry: "Pass+Rush yds", atd: "Rush+Rec TDs", lrec: "Longest reception",
              lrush: "Longest rush", fgm: "FG made", xpm: "XP made", kpts: "Kicking pts", tkl: "Tackles+Ast",
              solo: "Solo tackles", sck: "Sacks", dint: "Interceptions (def)", pd: "Passes defended", fp: "Fantasy pts (PPR)" },
    parts: { rry: ["ryd", "recyd"], pry: ["pyd", "ryd"], atd: ["rtd", "rectd"] },
    dvpKey: { lrec: "recyd", lrush: "ryd" },
    count: new Set(["ptd", "int", "rtd", "rectd", "atd", "fgm", "xpm", "sck", "dint", "pd"]),
    made: ["pyd", "ptd", "cmp", "att", "int", "ryd", "car", "rtd", "rec", "tgt", "recyd", "rectd", "fgm", "fga",
           "xpm", "xpa", "kpts", "tkl", "solo", "sck", "dint", "pd", "fp"],
    byGrp: { QB: ["pyd", "ptd", "cmp", "att", "int", "ryd", "car", "pry", "fp"],
             RB: ["ryd", "car", "rtd", "rec", "tgt", "recyd", "rry", "atd", "lrush", "lrec", "fp"],
             WR: ["recyd", "rec", "tgt", "rectd", "atd", "lrec", "rry", "fp"],
             TE: ["recyd", "rec", "tgt", "rectd", "atd", "lrec", "fp"],
             K: ["kpts", "fgm", "xpm"], DL: ["tkl", "solo", "sck"], LB: ["tkl", "solo", "sck", "pd"], DB: ["tkl", "solo", "pd", "dint"] },
    time: "snap", absent: 2, regularTime: 50,
  },
};
SPORT.nba.statsFor = () => Object.keys(SPORT.nba.labels);
SPORT.nfl.statsFor = (grp) => SPORT.nfl.byGrp[grp] || [];
const PASS = new Set(["pyd", "ptd", "cmp", "att", "int", "rec", "tgt", "recyd", "rectd", "lrec"]);
const RUSH = new Set(["ryd", "car", "rtd", "lrush"]);
const KICK = new Set(["fgm", "xpm", "kpts"]);
const DEF = new Set(["DL", "LB", "DB"]);
const OL_POS = new Set(["T", "G", "C", "OT", "OG", "OL"]);

/* Default tunables. The backtest writes tuned values into proj_<sport>.json; pages load that file. */
function defaults(sport) {
  return {
    weights: SPORT[sport].weights.slice(),
    alpha: { time: 1, ret: 1, home: 1, outs: 1, def: 0.6, pace: 0.8, rest: 1, shoot: 1, usage: 0.5, kick: 0.5,
             weather: 1, qb: 0.8, ol: 1, quest: 1 },
    sdMult: 1, disp: 1.15, temper: 1,          // temper < 1 pulls hit chances toward 50% (calibration)
    // options tested by tools/backtest.js --experiments (kept only if they beat the old formula on past games):
    winStat: "mean",        // "mean" | "median" | "trim" (drop each window's best and worst game)
    perMin: false,          // NBA: per-minute production x expected minutes
    defWindow: 0,           // opponent defense over its last N games (0 = this season)
    decay: 0,               // >0: the "Season" window becomes a recency-weighted average of his last 2 seasons, half-life = this many games
    decayPrev: 0.5,         // with decay: extra weight multiplier for last season's games
    weightsByStat: null,    // {stat: [w1, w2, w3, w4]} overrides weights for that stat
    temperByStat: null,     // {stat: t} per-stat calibration
    linePull: 1,            // extra pull toward 50% for volume stats, measured on real Sleeper lines (see calibration())
    skew: 0,                // 0..1: share of a right-skewed (lognormal) curve mixed into the bell curve for volume stats
    effects: sport === "nba" ? { own3in4: 0.985, oppB2B: 1.015, opp3in4: 1.01 }
                             : { ownShort: 0.985, ownBye: 1.01, oppShort: 1.01, oppBye: 0.99 },
    consts: {},
    cv: {},
  };
}
const NFL_CONSTS = { ypt: { RB: 6.0, WR: 8.3, TE: 7.2 }, adot: { RB: 0.5, WR: 10.5, TE: 6.8 },
  catch: { RB: 0.78, WR: 0.63, TE: 0.70 }, ypc: { QB: 5.0, RB: 4.3, WR: 6.5, TE: 4.0 },
  tdRzt: 0.20, tdOtherTgt: 0.025, tdC10: 0.28, tdRzc: 0.06, tdCar: 0.004, ypa: 6.7, fgPct: 0.85, xpPct: 0.95 };
const CV_DEFAULT = 0.55;

/* ---------------- model: players, team games, prefix sums ---------------- */
function value(S, v, stat) {
  const parts = S.parts[stat];
  if (parts) { let t = 0; for (const p of parts) t += v[p] || 0; return t; }
  return v[stat] || 0;
}
function build(sport, D, cfg) {
  const S = SPORT[sport];
  const M = { sport, S, D, cfg: cfg || defaults(sport), players: {}, tg: new Map(), team: {}, league: null };
  // 1) every player's games, oldest first, as {d, dn, s (1 = this season), gid, tm, opp, h, t (minutes / snap %), v}
  const C = D.cols;
  const nflInfo = D.ginfo || {};
  const pbpSeasons = new Set(D.pbp_seasons || []);
  for (const [pid, p] of Object.entries(D.players)) {
    const games = [];
    const add = (arr, cur) => {
      for (const a of arr || []) {
        const v = {}; C.forEach((k, i) => (v[k] = a[i]));
        if (sport === "nba") {
          games.push({ d: v.d, dn: dnum(v.d), s: cur ? 1 : 0, gid: v.gid, tm: v.t, opp: v.opp, h: v.h ? 1 : 0, t: v.min, v });
        } else {
          const d = D.gdates?.[v.gid]; if (!d) continue;
          const gi = nflInfo[v.gid] || [];
          v._wind = gi[7]; v._gust = gi[8]; v._precip = gi[9]; v._snow = gi[10]; v._pbp = pbpSeasons.has(v.season);
          games.push({ d, dn: dnum(d), s: v.season === D.season ? 1 : 0, gid: v.gid, tm: v.tm, opp: v.opp, h: v.h ? 1 : 0,
                       t: p.grp === "K" ? null : v.snap, v });
        }
      }
    };
    if (sport === "nba") { add(p.prev, false); add(p.logs, true); } else add(p.logs, null);
    games.sort((a, b) => a.dn - b.dn);
    M.players[pid] = { pid, p, grp: p.grp, games, dns: games.map((g) => g.dn), byGid: new Map(games.map((g) => [g.gid, g])) };
  }
  // 2) team games: who played, what each position group made, pace
  for (const pl of Object.values(M.players)) {
    for (const g of pl.games) {
      const key = g.tm + "|" + g.gid;
      let e = M.tg.get(key);
      if (!e) {
        e = { tm: g.tm, gid: g.gid, d: g.d, dn: g.dn, s: g.s, opp: g.opp, h: g.h, pids: new Map(), made: {}, pace: 0, qb: null, qbAtt: -1 };
        M.tg.set(key, e);
      }
      e.pids.set(pl.pid, g.t);
      const m = e.made[pl.grp] || (e.made[pl.grp] = {});
      for (const k of S.made) m[k] = (m[k] || 0) + (g.v[k] || 0);
      if (sport === "nba") e.pace += (g.v.fga || 0) + 0.44 * (g.v.fta || 0) + (g.v.tov || 0);
      else {
        e.pace += (g.v.att || 0) + (g.v.car || 0);
        if (pl.grp === "QB" && (g.v.att || 0) > e.qbAtt) { e.qbAtt = g.v.att || 0; e.qb = pl.pid; }
      }
    }
  }
  // 3) per-team lists with "allowed" (= the opponent's made in that game) and prefix sums for fast as-of averages
  const keys = new Set(["pace", "pa"]);
  for (const e of M.tg.values()) for (const [grp, m] of Object.entries(e.made)) for (const k of Object.keys(m)) { keys.add("M:" + grp + ":" + k); keys.add("A:" + grp + ":" + k); }
  M.keys = [...keys];
  const rows = [];
  for (const e of M.tg.values()) {
    const o = M.tg.get(e.opp + "|" + e.gid);
    const r = { e, vals: {} };
    const own = sport === "nba" && o ? (e.pace + o.pace) / 2 : e.pace;
    r.vals.pace = own;
    r.vals.pa = sport === "nba" ? own : (o ? o.pace : NaN);
    for (const [grp, m] of Object.entries(e.made)) for (const [k, x] of Object.entries(m)) r.vals["M:" + grp + ":" + k] = x;
    if (o) for (const [grp, m] of Object.entries(o.made)) for (const [k, x] of Object.entries(m)) r.vals["A:" + grp + ":" + k] = x;
    e.paceVal = own;
    rows.push(r);
  }
  const mk = (list) => {
    list.sort((a, b) => a.e.dn - b.e.dn);
    const L = { dn: list.map((r) => r.e.dn), s: list.map((r) => r.e.s), rows: list, cum: {}, cnt: {} };
    for (const k of M.keys) {
      const c = new Float64Array(list.length + 1), n = new Float64Array(list.length + 1);
      list.forEach((r, i) => { const x = r.vals[k]; const ok = fin(x); c[i + 1] = c[i] + (ok ? x : 0); n[i + 1] = n[i] + (ok ? 1 : 0); });
      L.cum[k] = c; L.cnt[k] = n;
    }
    return L;
  };
  const byTeam = {};
  for (const r of rows) (byTeam[r.e.tm] || (byTeam[r.e.tm] = [])).push(r);
  for (const [t, list] of Object.entries(byTeam)) M.team[t] = mk(list);
  M.league = mk(rows.slice());
  M.qbypa = new Map();
  return M;
}
const weightsFor = (cfg, stat) => (cfg.weightsByStat && cfg.weightsByStat[stat]) || cfg.weights;
function wagg(xs, ws, how) {                     // weighted version of agg (ws = per-game weights)
  const pr = []; xs.forEach((x, i) => { if (fin(x)) pr.push([x, ws[i]]); });
  if (!pr.length) return NaN;
  let q = pr;
  if (how === "trim" && pr.length >= 5) { q = pr.slice().sort((a, b) => a[0] - b[0]).slice(1, -1); }
  let b = 0, w = 0; for (const [x, wt] of q) { b += x * wt; w += wt; } return w ? b / w : NaN;
}
function agg(xs, how) {
  if (!xs.length) return NaN;
  if (how === "median") { const a = xs.slice().sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }
  if (how === "trim" && xs.length >= 5) { const a = xs.slice().sort((x, y) => x - y); return mean(a.slice(1, -1)); }
  return mean(xs);
}
function lowerBound(arr, x) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < x) lo = m + 1; else hi = m; } return lo; }
// Average of key over a team's (or the league's) games before day dn; this season if enough games, else the last `fallback`.
function asOf(L, key, dn, s, minSame, fallback) {
  if (!L || !L.cum[key]) return { m: NaN, n: 0 };
  const i1 = lowerBound(L.dn, dn);
  let i0 = i1; while (i0 > 0 && L.s[i0 - 1] === s) i0--;
  if (i1 - i0 < minSame) i0 = Math.max(0, i1 - fallback);
  const n = L.cnt[key][i1] - L.cnt[key][i0];
  return { m: n ? (L.cum[key][i1] - L.cum[key][i0]) / n : NaN, n };
}
function teamAvg(M, team, key, dn, s) { return asOf(M.team[team], key, dn, s, 4, 17); }
function leagueAvg(M, key, dn, s) { return asOf(M.league, key, dn, s, 60, 400); }

/* ---------------- one projection: components (expensive, cached) then combine (cheap, uses the config) ---------------- */
// ctx: {dn, s, tm, opp, h, gid?, live?: {...}}   history = the player's games strictly before ctx.dn
function components(M, pid, stat, ctx) {
  const S = M.S, P = M.players[pid];
  if (!P) return null;
  const all = P.games;
  const i1 = lowerBound(P.dns, ctx.dn);                      // games before the target day
  if (i1 < 3) return null;
  const H = all.slice(Math.max(0, i1 - 120), i1);
  const Hs = H.filter((g) => g.s === ctx.s);
  const val = (g) => value(S, g.v, stat);
  const last = (k) => H.slice(-k);
  const c = { pid, stat, win: [], factors: [], flags: [], sd: null, n: H.length, nSeason: Hs.length };
  // ---- base windows
  const sea = Hs.length >= 3 ? Hs : H.slice(-10);
  const vsOpp = H.filter((g) => g.opp === ctx.opp);
  const cfg = M.cfg, W = weightsFor(cfg, stat), how = cfg.winStat || "mean";
  const decay = cfg.decay > 0;
  const winGames = S.windows.map(([label, k]) => (label === "Season" ? (decay ? H : sea) : label === "vs opponent" ? (vsOpp.length >= 2 ? vsOpp : []) : last(k)));
  const SI = S.windows.findIndex(([l]) => l === "Season");
  const dW = decay ? H.map((g, j) => Math.pow(0.5, (H.length - 1 - j) / cfg.decay) * (g.s === ctx.s ? 1 : (cfg.decayPrev ?? 0.5))) : null;
  const wAgg = (i, xs, h) => (decay && i === SI ? wagg(xs, dW, h) : agg(xs.filter(fin), h));
  let perMinT = NaN;                               // NBA per-minute option: expected minutes from the same weights
  if (cfg.perMin && M.sport === "nba" && stat !== "min") {
    let b = 0, w = 0; winGames.forEach((gs, i) => { const m = wAgg(i, gs.map((g) => (fin(g.t) ? g.t : NaN)), "mean"); if (fin(m)) { b += W[i] * m; w += W[i]; } });
    perMinT = w ? b / w : NaN;
  }
  S.windows.forEach(([label], i) => {
    const gs = winGames[i];
    let m;
    if (fin(perMinT)) {
      if (decay && i === SI) { const pm = wAgg(i, gs.map((g) => g.t || 0), "mean"), pv = wAgg(i, gs.map(val), "mean"); m = pm > 0 ? (pv / pm) * perMinT : NaN; }
      else { const mins = gs.reduce((s2, g) => s2 + (g.t || 0), 0); m = gs.length && mins > 0 ? (gs.reduce((s2, g) => s2 + val(g), 0) / mins) * perMinT : NaN; }
    }
    else m = wAgg(i, gs.map(val), how);
    const lab = decay && i === SI ? `Recent-weighted (half-life ${cfg.decay} g)` : label === "Season" && Hs.length < 3 ? "Recent (season just started)" : label;
    c.win.push({ label: lab, m: gs.length ? m : NaN, n: gs.length });
  });
  c.seasonAvg = Hs.length ? mean(Hs.map(val)) : NaN;
  const baseOf = (fn) => {                       // same window weights applied to another per-game number
    const ws = W; let b = 0, w = 0;
    S.windows.forEach(([label, k], i) => {
      const gs = winGames[i];
      const m = wAgg(i, gs.map(fn), "mean");
      if (fin(m)) { b += ws[i] * m; w += ws[i]; }
    });
    return w ? b / w : NaN;
  };
  const statBase = baseOf(val);
  if (!fin(statBase)) return null;
  const add = (key, label, raw, w, lo, hi) => { if (fin(raw) && fin(w) && w > 0 && Math.abs(raw - 1) > 1e-4) c.factors.push({ key, label, raw, w, lo: lo ?? 0.6, hi: hi ?? 1.6 }); };
  const isK = P.grp === "K";
  const timeGames = (gs) => gs.map((g) => g.t).filter(fin);
  const live = ctx.live || null;

  // ---- playing time (NBA minutes / NFL snap share), injury return, questionable
  if (!isK) {
    const bT = baseOf((g) => (fin(g.t) ? g.t : NaN));
    let trend = 0, tw = 0;
    for (const [k, w] of S.trend) { const xs = timeGames(last(k)); if (xs.length) { trend += w * mean(xs); tw += w; } }
    let projT = tw ? trend / tw : NaN, label = "Playing time trend";
    // coming back from injury: first 1-3 games back
    const ret = returning(M, P, ctx);
    if (ret) {
      const prior = [0.86, 0.93, 0.97][ret.k];
      const rawRet = ret.k ? (2 * prior + ret.k * ret.ratio) / (2 + ret.k) : prior;
      projT = ret.pre * rawRet;
      label = `Back from injury (game ${ret.k + 1} back, missed ${ret.missed})`;
      c.flags.push("return");
    }
    if (live) {
      if (S === SPORT.nba) {
        const l10 = mean(timeGames(last(10)));
        if (live.starting && l10 < 26) { projT *= 1.12; label += " · starting tonight"; }
        else if (live.lineupPosted && !live.starting && l10 >= 28) { projT *= 0.88; label += " · not in starting five"; }
      } else {
        const l3 = mean(timeGames(last(3)));
        if (live.depth === 1 && l3 < 55) { projT *= 1.1; label += " · listed starter"; }
        else if (live.depth > 1 && l3 >= 70) { projT *= 0.92; label += " · listed as backup"; }
      }
    }
    if (fin(bT) && bT > 0 && fin(projT)) add(ret ? "ret" : "time", label, projT / bT, 1, 0.65, 1.35);
    if (live && live.questionable) { add("quest", "Questionable tag (playing-time risk)", 0.95, 1); c.flags.push("questionable"); }
  }

  // ---- home / away (his own split, last 2 seasons)
  {
    const venue = H.filter((g) => g.h === ctx.h), allM = mean(H.map(val));
    if (venue.length && allM > 0) add("home", ctx.h ? "Home split" : "Away split", mean(venue.map(val)) / allM, venue.length / (venue.length + 15), 0.8, 1.25);
  }

  // ---- next man up (NFL QB/RB/TE): the starter ahead of him is out, so he inherits much of that workload.
  // The plain "teammates out" factor below is capped at +40%, far too small for a backup who becomes the starter.
  const promoted = new Set();
  if (M.sport === "nfl" && cfg.promo !== false && (ctx.outs || []).length && PROMO[P.grp]) {
    const baseAgg = (fn) => {                    // same windows and averaging as the projection itself
      let b = 0, w = 0;
      winGames.forEach((gs, i) => { const m = wAgg(i, gs.map(fn), how); if (fin(m)) { b += W[i] * m; w += W[i]; } });
      return w ? b / w : NaN;
    };
    const pr = promotion(M, P, pid, stat, ctx, H, baseAgg);
    if (pr) {
      c.promo = pr; pr.tids.forEach((t) => promoted.add(t)); c.flags.push("promo");
      c.factors = c.factors.filter((f) => f.key !== "time");     // his old snap trend no longer applies; the new workload replaces it
    }
  }
  // ---- teammates out (Out/Doubtful tonight; in the backtest: regulars who didn't play)
  {
    const outs = (ctx.outs || []).filter((t) => !promoted.has(t));
    let f = 1; const names = [];
    const same = H.filter((g) => g.tm === ctx.tm);
    for (const tid of outs) {
      const T = M.players[tid]; if (!T || tid === pid) continue;
      if (M.sport === "nfl" && (isK || T.grp === "K" || DEF.has(T.grp) !== DEF.has(P.grp))) continue;   // offense <-> offense, defense <-> defense
      const without = same.filter((g) => !T.byGid.has(g.gid)), withG = same.filter((g) => T.byGid.has(g.gid));
      if (without.length < 3 || withG.length < 3) continue;
      const mW = mean(withG.map(val)); if (!(mW > 0)) continue;
      const ratio = mean(without.map(val)) / mW;
      const recent = same.slice(-10), frac = recent.length ? recent.filter((g) => T.byGid.has(g.gid)).length / recent.length : 0;
      const w = without.length / (without.length + 10);
      f *= 1 + frac * w * (ratio - 1);
      if (frac > 0.2) names.push(lastName(T.p.n));
    }
    if (names.length) add("outs", `Without ${names.join(", ")}`, clamp(f, 0.7, 1.4), 1, 0.7, 1.4);
  }

  // ---- opponent defense vs his position, this stat
  {
    const key = (S.dvpKey && S.dvpKey[stat]) || stat;
    const comps = S.parts[key] || [key];
    const grp = P.grp;
    let o = 0, l = 0, n = 99;
    for (const k of comps) {
      const a = cfg.defWindow ? asOf(M.team[ctx.opp], "A:" + grp + ":" + k, ctx.dn, ctx.s, Infinity, cfg.defWindow) : teamAvg(M, ctx.opp, "A:" + grp + ":" + k, ctx.dn, ctx.s);
      const lg = leagueAvg(M, "A:" + grp + ":" + k, ctx.dn, ctx.s);
      if (!fin(a.m) || !fin(lg.m)) { o = NaN; break; }
      o += a.m; l += lg.m; n = Math.min(n, a.n);
    }
    if (fin(o) && l > 0 && stat !== "min") add("def", `${ctx.opp} defense vs ${grp}s`, o / l, n / (n + 10), 0.75, 1.3);
  }

  // ---- pace: matchup vs the pace of his usual games
  if (stat !== "min" && !isK) {
    const d = DEF.has(P.grp);
    const own = teamAvg(M, ctx.tm, d ? "pa" : "pace", ctx.dn, ctx.s), opp = teamAvg(M, ctx.opp, d ? "pace" : "pa", ctx.dn, ctx.s);
    const lg = leagueAvg(M, "pace", ctx.dn, ctx.s);
    const usualXs = H.slice(-20).map((g) => { const e = M.tg.get(g.tm + "|" + g.gid); if (!e) return NaN;
      if (M.sport === "nba") return e.paceVal; const o2 = M.tg.get(g.opp + "|" + g.gid); return d ? (o2 ? o2.pace : NaN) : e.pace; }).filter(fin);
    if (fin(own.m) && fin(opp.m) && fin(lg.m) && usualXs.length >= 3) {
      const expct = own.m + opp.m - lg.m, usual = mean(usualXs);
      if (usual > 0) add("pace", "Matchup pace vs his usual games", expct / usual, Math.min(own.n, opp.n) / (Math.min(own.n, opp.n) + 8), 0.85, 1.18);
    }
  }

  // ---- rest
  if (M.sport === "nba") {
    const r = restNBA(M, ctx.tm, ctx.dn), ro = restNBA(M, ctx.opp, ctx.dn);
    if (r.b2b) {
      const b2b = H.filter((g) => g.b2b === undefined ? (g.b2b = restNBA(M, g.tm, g.dn).b2b) : g.b2b);
      const rest = H.filter((g) => !g.b2b);
      if (b2b.length && rest.length && mean(rest.map(val)) > 0)
        add("rest", "His back-to-back split", mean(b2b.map(val)) / mean(rest.map(val)), b2b.length / (b2b.length + 12), 0.8, 1.15);
      c.flags.push("b2b");
    }
    c.cond = { own3in4: !!r.three, oppB2B: !!ro.b2b, opp3in4: !!ro.three };
    c.condLabel = { own3in4: "3rd game in 4 nights", oppB2B: `${ctx.opp} on a back-to-back (tired defense)`, opp3in4: `${ctx.opp} playing 3 in 4 nights` };
  } else {
    const gi = (ctx.gid && M.D.ginfo?.[ctx.gid]) || null;
    if (gi) {
      const homeT = gi[3], own = ctx.tm === homeT ? gi[4] : gi[5], opp = ctx.tm === homeT ? gi[5] : gi[4];
      const cond = { ownShort: own != null && own <= 5, ownBye: own != null && own >= 13, oppShort: opp != null && opp <= 5, oppBye: opp != null && opp >= 13 };
      c.cond = cond;
      c.condLabel = { ownShort: `${ctx.tm} on a short week`, ownBye: `${ctx.tm} coming off a bye`, oppShort: `${ctx.opp} on a short week`, oppBye: `${ctx.opp} coming off a bye` };
    }
  }

  // ---- NBA: hot/cold 3-point shooting pulled back toward his longer-run rate
  if (M.sport === "nba" && ["fg3m", "pts", "pra", "pr", "pa"].includes(stat)) {
    const M3 = sum(H.map((g) => g.v.fg3m || 0)), A3 = sum(H.map((g) => g.v.fg3a || 0));
    const b3a = baseOf((g) => g.v.fg3a || 0), b3m = baseOf((g) => g.v.fg3m || 0);
    if (A3 >= 10 && b3m > 0) {
      const rate = (M3 + 0.355 * 120) / (A3 + 120), reg = b3a * rate;
      if (stat === "fg3m") add("shoot", `3PT shooting pulled to his ${Math.round(rate * 1000) / 10}% rate`, reg / b3m, 1, 0.7, 1.35);
      else add("shoot", "3PT shooting regression (points)", 1 + (3 * (reg - b3m) * 0.8) / statBase, 1, 0.9, 1.1);
    }
  }

  // ---- NFL: usage x efficiency for receivers and backs (targets, air yards, red zone, goal line)
  if (M.sport === "nfl" && ["RB", "WR", "TE", "QB"].includes(P.grp)) {
    const K = Object.assign({}, NFL_CONSTS, M.cfg.consts || {});
    const g = P.grp, H2 = H;
    const tgtB = baseOf((x) => x.v.tgt || 0), carB = baseOf((x) => x.v.car || 0);
    const T = sum(H2.map((x) => x.v.tgt || 0)), Y = sum(H2.map((x) => x.v.recyd || 0)), R = sum(H2.map((x) => x.v.rec || 0));
    const AY = sum(H2.map((x) => x.v.ay || 0)), CR = sum(H2.map((x) => x.v.car || 0)), RY = sum(H2.map((x) => x.v.ryd || 0));
    const pb = H2.filter((x) => x.v._pbp);
    const pbBase = (fn) => { const xs = pb.slice(-8).map(fn); return xs.length >= 3 ? mean(xs) : NaN; };
    const models = {};
    if (g !== "QB" && T >= 3) {
      const adot = T ? AY / T : K.adot[g];
      const pYpt = K.ypt[g] * clamp(0.7 + 0.3 * adot / K.adot[g], 0.75, 1.35);
      const ypt = (Y + pYpt * 40) / (T + 40), catchR = (R + K.catch[g] * 30) / (T + 30);
      models.rec = tgtB * catchR; models.recyd = tgtB * ypt;
      const rzt = pbBase((x) => x.v.rzt || 0);
      if (fin(rzt)) models.rectd = rzt * K.tdRzt + Math.max(0, tgtB - rzt) * K.tdOtherTgt;
    }
    if (CR >= 5) {
      const ypc = (RY + (K.ypc[g] || 4.3) * 60) / (CR + 60);
      models.ryd = carB * ypc;
      const rzc = pbBase((x) => x.v.rzc || 0), c10 = pbBase((x) => x.v.rz10c || 0);
      if (fin(rzc) && fin(c10)) models.rtd = c10 * K.tdC10 + Math.max(0, rzc - c10) * K.tdRzc + Math.max(0, carB - rzc) * K.tdCar;
    }
    if (models.ryd !== undefined || models.recyd !== undefined) models.rry = (models.ryd ?? baseOf((x) => x.v.ryd || 0)) + (models.recyd ?? baseOf((x) => x.v.recyd || 0));
    if (models.rtd !== undefined || models.rectd !== undefined) models.atd = (models.rtd ?? baseOf((x) => x.v.rtd || 0)) + (models.rectd ?? baseOf((x) => x.v.rectd || 0));
    if (fin(models[stat]) && statBase > 0) add("usage", "Usage × efficiency (targets, air yards, red zone)", models[stat] / statBase, 1, 0.6, 1.6);
  }

  // ---- NFL kickers: team field-goal chances, opponent red-zone stalls, dome, Denver altitude
  if (M.sport === "nfl" && isK && KICK.has(stat)) {
    const K = Object.assign({}, NFL_CONSTS, M.cfg.consts || {});
    const tf = teamAvg(M, ctx.tm, "M:K:fga", ctx.dn, ctx.s), of = teamAvg(M, ctx.opp, "A:K:fga", ctx.dn, ctx.s), lf = leagueAvg(M, "M:K:fga", ctx.dn, ctx.s);
    const tx = teamAvg(M, ctx.tm, "M:K:xpa", ctx.dn, ctx.s), ox = teamAvg(M, ctx.opp, "A:K:xpa", ctx.dn, ctx.s), lx = leagueAvg(M, "M:K:xpa", ctx.dn, ctx.s);
    if (fin(tf.m) && fin(of.m) && fin(lf.m) && fin(tx.m) && fin(ox.m)) {
      const shr = (a, lg) => (a.n * a.m + 4 * lg) / (a.n + 4);
      const fga = (shr(tf, lf.m) + shr(of, lf.m)) / 2, xpa = (shr(tx, lx.m) + shr(ox, lx.m)) / 2;
      const FM = sum(H.map((g) => g.v.fgm || 0)), FA = sum(H.map((g) => g.v.fga || 0));
      const XM = sum(H.map((g) => g.v.xpm || 0)), XA = sum(H.map((g) => g.v.xpa || 0));
      let fgp = (FM + K.fgPct * 20) / (FA + 20); const xpp = (XM + K.xpPct * 20) / (XA + 20);
      const gi = (ctx.gid && M.D.ginfo?.[ctx.gid]) || null;
      const indoor = live ? live.roof === "dome" : gi ? !!gi[11] : false;
      if (indoor) fgp *= 1.02;
      if ((gi && gi[3] === "DEN") || (live && live.home === "DEN")) fgp *= 1.03;
      const model = { fgm: fga * fgp, xpm: xpa * xpp, kpts: 3 * fga * fgp + xpa * xpp }[stat];
      if (statBase > 0) add("kick", `FG chances (${ctx.tm} ${fga.toFixed(1)} att/g)${indoor ? " · dome" : ""}${(gi && gi[3] === "DEN") || (live && live.home === "DEN") ? " · Denver altitude" : ""}`, model / statBase, 1, 0.65, 1.5);
    }
  }

  // ---- NFL weather (wind, gusts, rain/snow); domes neutral; retractable = uncertain until announced
  if (M.sport === "nfl") {
    let wx = null, roof = "", indoor = false;
    if (live) { wx = live.wx; roof = live.roof; indoor = roof === "dome"; }
    else { const gi = ctx.gid && M.D.ginfo?.[ctx.gid]; if (gi) { indoor = !!gi[11]; roof = gi[12]; wx = { wind: gi[7], gust: gi[8], precip: gi[9], snow_in: gi[10] }; } }
    if (!indoor && wx) {
      const w = Math.max(wx.wind || 0, (wx.gust || 0) * 0.75);
      let passF = w >= 15 ? 1 - 0.008 * (w - 12) : 1, rushF = 1, kickF = w >= 12 ? 1 - 0.007 * (w - 10) : 1;
      if ((wx.precip || 0) >= 60) { passF *= 0.97; rushF *= 1.03; kickF *= 0.98; }
      if ((wx.snow_in || 0) >= 0.5) { passF *= 0.94; rushF *= 1.04; }
      passF = Math.max(passF, 0.8); kickF = Math.max(kickF, 0.85);
      let f = 1;
      if (KICK.has(stat)) f = kickF;
      else if (PASS.has(stat)) f = passF;
      else if (RUSH.has(stat)) f = rushF;
      else if (stat === "rry" || stat === "pry" || stat === "atd" || stat === "fp") {
        const a = stat === "pry" ? baseOf((g) => g.v.pyd || 0) : stat === "atd" ? baseOf((g) => g.v.rectd || 0) : baseOf((g) => g.v.recyd || 0) + (stat === "fp" ? baseOf((g) => g.v.pyd || 0) / 25 : 0);
        const b = stat === "atd" ? baseOf((g) => g.v.rtd || 0) : baseOf((g) => g.v.ryd || 0);
        f = a + b > 0 ? (a * passF + b * rushF) / (a + b) : 1;
      }
      const unsure = roof === "retractable";
      if (unsure) { f = 1 + 0.5 * (f - 1); c.flags.push("roof"); }
      const bits = [];
      if (w >= 12) bits.push(`wind ${Math.round(wx.wind || 0)} / gusts ${Math.round(wx.gust || 0)} mph`);
      if ((wx.precip || 0) >= 60) bits.push(`${wx.precip}% rain/snow`);
      if ((wx.snow_in || 0) >= 0.5) bits.push(`${wx.snow_in}" snow`);
      if (bits.length) add("weather", `Weather: ${bits.join(", ")}${unsure ? " (retractable roof, may be closed: half effect)" : ""}`, f, 1, 0.75, 1.1);
    }
  }

  // ---- NFL QB change (pass catchers) and offensive-line injuries (live only)
  if (M.sport === "nfl" && ["RB", "WR", "TE"].includes(P.grp) && (PASS.has(stat) || ["rry", "atd", "fp"].includes(stat))) {
    const qb = ctx.qb;
    const recent = H.filter((g) => g.tm === ctx.tm).slice(-5);
    if (qb && recent.length >= 3) {
      const qbs = recent.map((g) => M.tg.get(g.tm + "|" + g.gid)?.qb).filter(Boolean);
      if (qbs.filter((q) => q === qb).length / qbs.length < 0.6) {
        const ypa = (q) => qbYpa(M, q, ctx.dn);
        const old = mean(qbs.map(ypa)), now = ypa(qb);
        if (old > 0 && fin(now)) {
          const share = ["rry", "atd", "fp"].includes(stat) ? 0.6 : 1;
          add("qb", `QB change: ${M.players[qb]?.p.n || "new QB"} (${now.toFixed(1)} vs ${old.toFixed(1)} yds/att)`, 1 + share * (now / old - 1), 1, 0.8, 1.2);
        }
      }
    }
  }
  if (M.sport === "nfl" && live && live.olOut && (["QB"].includes(P.grp) && PASS.has(stat) || P.grp === "RB" && RUSH.has(stat))) {
    add("ol", `${live.olOut} offensive lineman out`, 1 - Math.min(0.06, 0.015 * live.olOut), 1);
  }

  // ---- spread of outcomes (for the hit chance)
  const recentVals = H.slice(-20).map(val);
  c.sdEmp = recentVals.length >= 4 ? Math.sqrt(mean(recentVals.map((x) => (x - mean(recentVals)) ** 2))) : NaN;
  if (c.promo) {                                   // scale his own history up to the new workload (keeps his per-touch efficiency)
    const R = c.promo.R;
    c.win.forEach((x) => { if (fin(x.m)) x.m *= R; });
    if (fin(c.sdEmp)) c.sdEmp *= Math.sqrt(R);
  }
  c.nSd = recentVals.length;
  c.statBase = statBase;
  return c;
}
function qbYpa(M, q, dn) {
  const key = q + "|" + dn;
  if (M.qbypa.has(key)) return M.qbypa.get(key);
  const Q = M.players[q]; let y = 0, a = 0;
  if (Q) for (const g of Q.games) { if (g.dn >= dn) break; y += g.v.pyd || 0; a += g.v.att || 0; }
  const r = (y + NFL_CONSTS.ypa * 150) / (a + 150);
  M.qbypa.set(key, r); return r;
}
function restNBA(M, team, dn) {
  const L = M.team[team]; if (!L) return {};
  const i = lowerBound(L.dn, dn);
  const prev = i > 0 ? L.dn[i - 1] : -99;
  let k = 1; for (let j = i - 1; j >= 0 && L.dn[j] >= dn - 3; j--) k++;
  return { b2b: dn - prev === 1, three: k >= 3 };
}
// Is he in his first 1-3 games back from an absence? -> {k games back so far, missed, pre (time before), ratio (since back vs before)}
// Next man up. QB/RB/TE: the backup adds a share of the starter's volume to his own (backtested).
// WR and defense: one-for-one replacements, so he moves a share of the way up to the starter's level.
// Volume: pass attempts, carries, targets; tackles for defenders. k = how many starters the group has.
const PROMO = {
  QB: { k: 1, add: true, att: 0.95 }, RB: { k: 1, add: true, car: 0.65, tgt: 0.45, opp: 0.6 }, TE: { k: 1, add: true, tgt: 0.55 },
  // WR and defense were tested too (one-for-one, 15–75% handoff): no gain over the plain teammate-out factor, so they stay off.
};
const PROMO_MIN = { att: 15, car: 8, tgt: 3.5, opp: 10, tkl: 2.5 };
const PROMO_REC = new Set(["rec", "tgt", "recyd", "rectd", "lrec"]);
const volOf = (v, key) => (key === "opp" ? (v.car || 0) + (v.tgt || 0) : v[key] || 0);
// Who carries the load at a position for a team right now: each player's volume over his last 4 games for that team
function teamRoom(M, tm, grp, dn) {
  const key = "room|" + tm + "|" + grp + "|" + dn;
  if (M.tg.has(key)) return M.tg.get(key);
  const out = [];
  for (const [pid, P] of Object.entries(M.players)) {
    if (P.grp !== grp) continue;
    const gs = [];
    for (let i = lowerBound(P.dns, dn) - 1; i >= 0 && gs.length < 4; i--) { const g = P.games[i]; if (dn - g.dn > 70) break; if (g.tm === tm) gs.push(g); }
    if (!gs.length) continue;
    const vol = {}; for (const k of ["att", "car", "tgt", "opp", "tkl"]) vol[k] = mean(gs.map((g) => volOf(g.v, k)));
    out.push({ pid, vol, n: gs.length });
  }
  M.tg.set(key, out);
  return out;
}
function promotion(M, P, pid, stat, ctx, H, baseAgg) {
  const grp = P.grp, cfgP = PROMO[grp];
  const key = DEF.has(grp) ? "tkl" : grp === "QB" ? "att" : grp === "TE" || grp === "WR" ? "tgt" : RUSH.has(stat) ? "car" : PROMO_REC.has(stat) ? "tgt" : "opp";
  const share = cfgP[key]; if (!share) return null;
  const room = teamRoom(M, ctx.tm, grp, ctx.dn), out = new Set(ctx.outs || []);
  const me = room.find((r) => r.pid === pid); if (!me) return null;
  let ahead = [];
  // 1) Today's depth chart: he's next at a spot whose starter is out (each WR / DL / LB / DB spot has its own starter)
  const dcOf = (id) => M.players[id] && M.players[id].p && M.players[id].p.dc;
  const mine = ctx.live ? dcOf(pid) : null;
  if (mine && mine[2] && mine[1] > 1) {
    const spot = Object.entries(M.players).filter(([id, Q]) => Q.p && Q.p.t === ctx.tm && Q.p.dc && Q.p.dc[2] === mine[2]);
    const healthyAhead = spot.some(([id, Q]) => id !== pid && !out.has(id) && Q.p.dc[1] < mine[1]);
    if (!healthyAhead) ahead = spot.filter(([id, Q]) => out.has(id) && Q.p.dc[1] === 1).map(([id]) => room.find((r) => r.pid === id)).filter(Boolean);
  }
  // 2) Otherwise from who's been carrying the load lately (works for past games too, and when the chart already lists him first)
  if (!ahead.length) {
    const ranked = room.slice().sort((a, b) => b.vol[key] - a.vol[key]);
    const starters = ranked.slice(0, cfgP.k);
    if (!starters.includes(me) || cfgP.k === 1) {
      const outStarters = starters.filter((r) => out.has(r.pid) && r.pid !== pid);
      const bench = ranked.filter((r) => !out.has(r.pid) && (cfgP.k === 1 ? r.vol[key] <= me.vol[key] || r === me : !starters.includes(r)));
      if (cfgP.k === 1) { if (!room.some((r) => r.pid !== pid && !out.has(r.pid) && r.vol[key] > me.vol[key])) ahead = outStarters; }
      else { const i = bench.indexOf(me); if (i >= 0 && i < outStarters.length) ahead = [outStarters[i]]; }
    }
  }
  ahead = ahead.filter((r) => r.vol[key] >= PROMO_MIN[key] && r.vol[key] > 1.3 * me.vol[key]);
  if (!ahead.length) return null;
  const myBase = Math.max(baseAgg((g) => volOf(g.v, key)), key === "tkl" ? 0.5 : 0.5);
  const top = ahead.reduce((s, r) => s + r.vol[key], 0);
  let est = cfgP.add ? myBase + share * top : myBase + share * Math.max(0, top - myBase);
  // his own games on this team this season without those starters count heavily
  const without = H.filter((g) => g.tm === ctx.tm && g.s === ctx.s && ahead.every((r) => !M.players[r.pid].byGid.has(g.gid)) && volOf(g.v, key) > 0).slice(-6);
  if (without.length) est = (without.reduce((s, g) => s + volOf(g.v, key), 0) + 2 * est) / (without.length + 2);
  const R = clamp(est / myBase, 1, 8);
  if (R < 1.15) return null;
  const names = ahead.map((r) => lastName(M.players[r.pid].p.n)).join(", ");
  const unit = { att: "pass attempts", car: "carries", tgt: "targets", opp: "touches", tkl: "tackles" }[key];
  return { R, tids: ahead.map((r) => r.pid), label: `Next man up: ${names} out → about ${Math.round(est * 10) / 10} ${unit}/game (his usual ${(Math.round(myBase * 10) / 10).toFixed(1)})` };
}
const lastName = (n) => String(n).replace(/ (Jr\.?|Sr\.?|II|III|IV|V)$/, "").split(" ").slice(-1)[0];
function returning(M, P, ctx) {
  const L = M.team[ctx.tm]; if (!L) return null;
  const i1 = lowerBound(L.dn, ctx.dn);
  let j = i1 - 1, k = 0, missed = 0;
  const played = (r) => r.e.pids.has(P.pid);
  while (j >= 0 && played(L.rows[j]) && k < 3) { k++; j--; }
  if (k > 2) return null;
  while (j >= 0 && !played(L.rows[j])) { missed++; j--; }
  if (missed < M.S.absent || j < 0) return null;                 // never played for this team before the gap = not an injury return
  const pre = [], since = [];
  for (let x = j; x >= 0 && pre.length < 10; x--) { const t = L.rows[x].e.pids.get(P.pid); if (fin(t)) pre.push(t); }
  for (let x = i1 - k; x < i1; x++) { const t = L.rows[x].e.pids.get(P.pid); if (fin(t)) since.push(t); }
  if (pre.length < 3) return null;
  const preM = mean(pre);
  return { k, missed, pre: preM, ratio: since.length && preM > 0 ? mean(since) / preM : 1 };
}
// Backtest: regular teammates (6+ of the team's previous 10 games, enough minutes/snaps) who didn't play this game
function histOuts(M, tm, gid) {
  const key = "outs|" + tm + "|" + gid;
  if (M.tg.has(key)) return M.tg.get(key);
  const L = M.team[tm], e = M.tg.get(tm + "|" + gid);
  let res = [];
  if (L && e) {
    const i = L.rows.indexOf(L.rows.find((r) => r.e === e));
    const cnt = new Map(), tsum = new Map();
    for (let x = Math.max(0, i - 10); x < i; x++) for (const [pid, t] of L.rows[x].e.pids) { cnt.set(pid, (cnt.get(pid) || 0) + 1); if (fin(t)) tsum.set(pid, (tsum.get(pid) || 0) + t); }
    for (const [pid, n] of cnt) if (n >= 6 && (tsum.get(pid) || 0) / n >= M.S.regularTime && !e.pids.has(pid)) res.push(pid);
  }
  M.tg.set(key, res);
  return res;
}
// Context for a game that was played (backtest / grading past picks): history = games before the cutoff day
function histCtx(M, pid, g, cutoffDn) {
  const e = M.tg.get(g.tm + "|" + g.gid);
  return { dn: cutoffDn ?? g.dn, s: g.s, tm: g.tm, opp: g.opp, h: g.h, gid: g.gid, outs: histOuts(M, g.tm, g.gid), qb: e ? e.qb : null };
}

function combine(c, cfg, stat, sport) {
  let b = 0, w = 0;
  const W = weightsFor(cfg, stat);
  c.win.forEach((x, i) => { if (x.n > 0 && fin(x.m)) { b += W[i] * x.m; w += W[i]; } });
  const base = w ? b / w : NaN;
  let proj = base; const why = [];
  if (c.promo) why.push({ key: "promo", label: c.promo.label, pct: (c.promo.R - 1) * 100, delta: base - base / c.promo.R });
  const factors = c.factors.slice();
  if (c.cond) {                                    // league-wide rest effects (learned by the backtest)
    let e = 1; const labels = [];
    for (const [k, on] of Object.entries(c.cond)) if (on && cfg.effects[k] && cfg.effects[k] !== 1) { e *= cfg.effects[k]; labels.push(c.condLabel[k]); }
    if (labels.length) factors.push({ key: "rest", label: "Rest: " + labels.join(" · "), raw: e, w: 1, lo: 0.85, hi: 1.15 });
  }
  for (const f of factors) {
    const a = cfg.alpha[f.key] ?? 1;
    const ff = clamp(1 + a * f.w * (f.raw - 1), f.lo, f.hi);
    if (Math.abs(ff - 1) < 0.002) continue;
    const before = proj; proj *= ff;
    why.push({ key: f.key, label: f.label, pct: (ff - 1) * 100, delta: proj - before });
  }
  if (fin(base)) proj = clamp(proj, base * 0.5, base * 1.7 + 0.5);
  const cv = (cfg.cv && cfg.cv[stat]) || CV_DEFAULT;
  const prior = cv * Math.max(proj, 0.3);
  const sdE = fin(c.sdEmp) ? c.sdEmp : prior;
  const sd = cfg.sdMult * Math.sqrt((c.nSd * sdE * sdE + 8 * prior * prior) / (c.nSd + 8));
  return { base, proj, why, sd, count: SPORT[sport].count.has(stat), stat };
}
/* ---------------- probabilities ---------------- */
function normCdf(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)); const d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; }
function lgamma(x) { const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, t = x + 5.5; t -= (x + 0.5) * Math.log(t); let s = 1.000000000190015; for (const k of c) s += k / ++y; return -t + Math.log(2.5066282746310005 * s / x); }
// P(X > line) and P(X = line) for a stat with mean mu
// lognormal with the same mean and sd: most volume stats are right-skewed (a few big games pull the average up)
function lnOver(mu, sd, x) { if (x <= 0) return 1; const s2 = Math.log(1 + (sd / mu) ** 2), m = Math.log(mu) - s2 / 2; return 1 - normCdf((Math.log(x) - m) / Math.sqrt(s2)); }
function probs(r, line, disp, skew) {
  const mu = Math.max(r.proj, 0.01);
  if (r.count) {                                   // negative binomial (Poisson when disp = 1)
    const v = Math.max(mu * disp, mu + 1e-6), p = mu / v, n = mu * mu / (v - mu);
    const pmf = (k) => Math.exp(lgamma(k + n) - lgamma(n) - lgamma(k + 1) + n * Math.log(p) + k * Math.log(1 - p));
    const L = Math.floor(line); let cdf = 0; for (let k = 0; k <= L; k++) cdf += pmf(k);
    const eq = Number.isInteger(line) ? pmf(line) : 0;
    return { over: Math.max(0, 1 - cdf), push: eq };
  }
  const sd = Math.max(r.sd, 0.5), k = skew > 0 && mu > 0.5 ? Math.min(1, skew) : 0;
  const ov = (x) => k ? (1 - k) * (1 - normCdf((x - mu) / sd)) + k * lnOver(mu, sd, x) : 1 - normCdf((x - mu) / sd);
  if (Number.isInteger(line)) { const up = ov(line + 0.5), lo = 1 - ov(line - 0.5); return { over: up, push: Math.max(0, 1 - up - lo) }; }
  return { over: ov(line), push: 0 };
}
// The part of a projection that comes from tonight's circumstances (who's out, a new starting spot, the defense, weather,
// rest), not from his own recent form. gain = multiplier, from = the projection without them. Used by "Who could benefit".
const TONIGHT = new Set(["outs", "promo", "def", "rest", "qb", "weather", "ol", "quest", "ret"]);
const NEW_SPOT = / · (starting tonight|listed starter)$/;
function tonight(r) {
  const why = r.why.filter((x) => (TONIGHT.has(x.key) && !(x.key === "ret" && x.pct > 0)) || (x.key === "time" && NEW_SPOT.test(x.label) && x.pct > 0));
  const gain = why.reduce((m, x) => m * (1 + x.pct / 100), 1);
  return { gain, from: r.proj / gain, why };
}
// His typical game: the value he goes over half the time (the median). With the skewed curve it sits below the projection
// (his average), because a few big games pull the average up. The over/under side flips exactly here.
function typical(r, cfg) {
  if (r.count || !(cfg && cfg.skew > 0) || !(r.proj > 0.5)) return r.proj;
  let lo = 0, hi = r.proj * 1.5 + 1;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (probs(r, m, cfg.disp, cfg.skew).over > 0.5) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
// How much of a raw chance's distance from 50% to keep. Real lines already hold most of what the formula knows about
// yards, points and other volume stats, so those keep only part of it (linePull). Counts (threes, steals, TDs…) held up.
function calibration(cfg, stat, count) {
  const t = (cfg.temperByStat && cfg.temperByStat[stat]) ?? (count ? (cfg.temperCount ?? cfg.temper ?? 1) : (cfg.temper ?? 1));
  return t * (count ? 1 : cfg.linePull ?? 1);
}
function hitChance(r, line, cfg) {
  const p = probs(r, line, cfg.disp, cfg.skew), under = Math.max(0, 1 - p.over - p.push), dec = p.over + under || 1;
  const t = calibration(cfg, r.stat, r.count);
  const pOver = 0.5 + t * (p.over / dec - 0.5);
  return { pOver, side: pOver >= 0.5 ? "O" : "U", chance: Math.max(pOver, 1 - pOver) };
}
function confidence(c, r) {
  let score = 100; const why = [];
  if (c.n < 10) { score -= (10 - c.n) * 5; why.push(`only ${c.n} games`); }
  if (c.nSeason < 5) { score -= 10; why.push("few games this season"); }
  const cv = r.proj > 0 ? r.sd / r.proj : 1;
  if (cv > 0.9) { score -= 25; why.push("very up-and-down"); } else if (cv > 0.6) { score -= 12; why.push("up-and-down"); }
  if (c.flags.includes("promo")) { score -= 25; why.push("new, bigger role"); }
  if (c.flags.includes("questionable")) { score -= 20; why.push("questionable"); }
  if (c.flags.includes("return")) { score -= 15; why.push("just back from injury"); }
  if (c.flags.includes("roof")) { score -= 5; why.push("roof may be closed"); }
  score = clamp(score, 0, 100);
  return { score, label: score >= 70 ? "High" : score >= 45 ? "Medium" : "Low", why };
}
/* Public: project one player/stat for a context. */
function project(M, pid, stat, ctx) {
  const c = components(M, pid, stat, ctx);
  if (!c) return null;
  const r = combine(c, M.cfg, stat, M.sport);
  r.c = c; r.conf = confidence(c, r); r.seasonAvg = c.seasonAvg; r.win = c.win; r.weights = weightsFor(M.cfg, stat);
  return r;
}
function setConfig(M, cfg) { const d = defaults(M.sport); M.cfg = Object.assign(d, cfg || {}, { alpha: Object.assign(d.alpha, (cfg || {}).alpha || {}), effects: Object.assign(d.effects, (cfg || {}).effects || {}) }); }

const api = { SPORT, defaults, build, project, components, combine, probs, hitChance, calibration, tonight, typical, confidence, histCtx, histOuts,
  value: (sport, v, stat) => value(SPORT[sport], v, stat), dnum, setConfig, lowerBound, restNBA, NFL_CONSTS, weightsFor };
if (typeof module !== "undefined" && module.exports) module.exports = api; else G.Proj = api;
})(typeof window !== "undefined" ? window : globalThis);

/* ======================= Projections UI (Projections tab) — shared by NBA and NFL pages ======================= */
(function (G) {
"use strict";
const Proj = G.Proj;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const f1 = (x) => (x == null || !isFinite(x) ? "—" : (Math.round(x * 10) / 10).toFixed(1));
const pc = (x) => (x == null ? "—" : Math.round(x) + "%");
const colorPct = (p) => (p == null ? "" : p >= 80 ? "over" : p <= 50 ? "under" : "");     // your colors: green 80%+, red 50% or lower
const todayLocal = () => new Date().toLocaleDateString("en-CA");
let OPEN_HOW = false;     // "How lines and hit chances work" stays open across redraws once opened
const st = { M: null, cfgFile: null, sport: null, game: "all", stat: null, view: "players", open: new Set(), cache: new Map(), showAll: false };

function linesKey() { return st.sport === "nfl" ? "npl_nfl_lines_v1" : "npl_lines_v1"; }
function slateKey(D) { return st.sport === "nfl" ? `${D.season}-w${D.week}` : todayLocal(); }
// Saved lines: {slate: {"pid|stat": {line, snap}}}. snap = the projection as it was when you entered the line,
// so later updates (injury reports, confirmed lineups) never change what you saw. Old saves were plain numbers.
function readLines(D) {
  let raw = {}; try { raw = (JSON.parse(localStorage.getItem(linesKey()) || "{}")[slateKey(D)]) || {}; } catch (e) {}
  const out = {};
  const pull = st.M?.cfg?.linePull ?? 1, count = Proj.SPORT[st.sport].count;
  for (const [k, v] of Object.entries(raw)) {
    out[k] = typeof v === "number" ? { line: v, snap: null } : v;
    // Locked before the pull existed: bring its chance onto the same scale, or old locks would outrank new ones. Side and projection stay.
    const sn = out[k].snap;
    if (sn && sn.pull == null && sn.chance != null) { if (!count.has(k.split("|")[1])) sn.chance = 50 + pull * (sn.chance - 50); sn.pull = pull; }
  }
  return out;
}
function snapOf(r, line) {
  const h = Proj.hitChance(r, line, st.M.cfg);
  return { t: Date.now(), proj: r.proj, typ: Proj.typical(r, st.M.cfg), base: r.base, seasonAvg: r.seasonAvg, sd: r.sd, side: h.side, chance: h.chance * 100, pull: st.M.cfg.linePull ?? 1,
           conf: { label: r.conf.label, why: r.conf.why }, why: r.why.map((x) => ({ label: x.label, pct: x.pct, delta: x.delta })),
           win: r.win.map((x, i) => ({ label: x.label, m: x.m, n: x.n, wt: r.weights[i] })), stat: r.stat,
           sig: st.D && r.c ? newsSig(st.D, r.c.pid, false) : null };
}
function writeLine(D, k, v, snap, late) {
  let all = {}; try { all = JSON.parse(localStorage.getItem(linesKey()) || "{}"); } catch (e) {}
  const s = all[slateKey(D)] || (all[slateKey(D)] = {});
  if (v === "" || v == null || isNaN(+v)) delete s[k]; else s[k] = { line: +v, snap: snap ? Object.assign(snap, late ? { late: true } : {}) : null };
  const keys = Object.keys(all).sort(); while (keys.length > 30) delete all[keys.shift()];
  try { localStorage.setItem(linesKey(), JSON.stringify(all)); } catch (e) {}
}

/* ---- the games on this slate and each player's context ---- */
function slateGames(D) {
  if (st.sport === "nba") return (D.games || []).map((g) => ({ key: g.away + "@" + g.home, label: `${g.away} @ ${g.home}`, away: g.away, home: g.home, g }));
  return (D.games || []).filter((g) => !g.score).map((g) => ({ key: g.id, label: `${g.away} @ ${g.home} · ${(g.day || "").slice(0, 3)}`, away: g.away, home: g.home, g }));
}
function liveCtx(D, pid, game) {
  const p = D.players[pid], tm = p.t, opp = tm === game.home ? game.away : game.home;
  const outs = Object.entries(D.players).filter(([id, q]) => id !== pid && q.t === tm &&
    (["Out", "Doubtful"].includes(q.inj?.s) || q.bio?.status === "RES")).map(([id]) => id);
  if (st.sport === "nba") {
    return { dn: Proj.dnum(todayLocal()), s: 1, tm, opp, h: tm === game.home ? 1 : 0, outs,
             live: { starting: !!p.start, lineupPosted: !!D.lineups?.[tm], questionable: p.inj?.s === "Questionable" } };
  }
  const g = game.g;
  const qb = Object.entries(D.players).find(([, q]) => q.t === tm && q.dc && q.dc[0] === "QB" && q.dc[1] === 1)?.[0] || null;
  const olOut = (D.injuries?.by_team?.[tm] || []).filter((x) => ["T", "G", "C", "OT", "OG", "OL"].includes(x.pos) && ["Out", "Doubtful"].includes(x.s)
    && (x.st || !D.injuries.ol_tagged)).length;                                            // only starting linemen count
  return { dn: Proj.dnum(g.d), s: 1, tm, opp, h: tm === g.home && !g.neutral ? 1 : 0, gid: g.id, outs, qb,
           live: { depth: p.dc ? p.dc[1] : null, questionable: p.inj?.s === "Questionable", roof: g.roof, home: g.home,
                   wx: g.wx?.wx ? { wind: g.wx.wx.wind, gust: g.wx.wx.gust, precip: g.wx.wx.precip, snow_in: g.wx.wx.snow_in } : null, olOut } };
}
// Who gets a projection for this stat
function eligible(D, pid, stat) {
  const p = D.players[pid], P = st.M.players[pid];
  if (!P || !P.games.length) return false;
  if (["Out", "Doubtful"].includes(p.inj?.s)) return false;
  const recent = P.games.slice(-5);
  if (st.sport === "nba") {
    const min = recent.reduce((s, g) => s + (g.t || 0), 0) / recent.length;
    return min >= 10 || !!p.start;
  }
  if (p.bio?.status && p.bio.status !== "ACT") return false;
  if (!Proj.SPORT.nfl.byGrp[p.grp]?.includes(stat)) return false;
  if (p.grp === "K") return true;
  const sn = recent.map((g) => g.t).filter((x) => x != null);
  const snap = sn.length ? sn.reduce((a, b) => a + b, 0) / sn.length : 0;
  return snap >= 25 || (p.dc && p.dc[1] === 1);
}
function projFor(D, pid, stat, game) {
  const k = pid + "|" + stat + "|" + game.key;
  if (st.cache.has(k)) return st.cache.get(k);
  let r = null;
  try { r = Proj.project(st.M, pid, stat, liveCtx(D, pid, game)); } catch (e) { console.error(e); }
  st.cache.set(k, r);
  return r;
}
function rowsFor(D, stat, gameKey) {
  const out = [];
  for (const game of slateGames(D)) {
    if (gameKey !== "all" && game.key !== gameKey) continue;
    for (const [pid, p] of Object.entries(D.players)) {
      if (p.t !== game.home && p.t !== game.away) continue;
      if (!eligible(D, pid, stat)) continue;
      const r = projFor(D, pid, stat, game);
      if (r) out.push({ pid, p, r, game });
    }
  }
  return out;
}
function withLine(D, row, stat, lines) {
  const e = lines[row.pid + "|" + stat];
  if (!e) return { line: null };
  const sn = e.snap;
  if (sn) { const typ = typOf(sn);
    return { line: e.line, proj: sn.proj, typ, edge: typ - e.line, side: sn.side, chance: sn.chance, conf: sn.conf.label,
                   snap: sn, now: row.r ? row.r.proj : null }; }
  if (!row.r) return { line: e.line, proj: null, edge: null, side: null, chance: null, conf: "—" };
  const h = Proj.hitChance(row.r, e.line, st.M.cfg);
  const typ = typOf(row.r);
  return { line: e.line, proj: row.r.proj, typ, edge: typ - e.line, side: h.side, chance: h.chance * 100, conf: row.r.conf.label };
}
// typical game for a live projection or a locked snapshot (older snapshots didn't store it)
function typOf(r) { return r.typ ?? Proj.typical({ proj: r.proj, sd: r.sd, count: Proj.SPORT[st.sport].count.has(r.stat), stat: r.stat }, st.M.cfg); }
// Lines saved before snapshots existed get locked in the first time they're shown
function lockOldLines(D, rows, stat, lines) {
  for (const x of rows) {
    const k = x.pid + "|" + stat, e = lines[k];
    if (e && !e.snap && x.r) { const sn = snapOf(x.r, e.line); writeLine(D, k, e.line, sn, true); lines[k] = { line: e.line, snap: Object.assign(sn, { late: true }) }; }
  }
}
// Players you've saved a line for stay listed even if they're ruled out later
function withSavedPlayers(D, rows, stat, gameKey, lines) {
  const have = new Set(rows.map((x) => x.pid));
  for (const k of Object.keys(lines)) {
    const [pid, st2] = k.split("|"); if (st2 !== stat || have.has(pid) || !D.players[pid]) continue;
    const p = D.players[pid];
    const game = slateGames(D).find((g) => (g.home === p.t || g.away === p.t) && (gameKey === "all" || g.key === gameKey));
    if (!game) continue;
    rows.push({ pid, p, r: projFor(D, pid, stat, game), game });
  }
  return rows;
}

/* ---- rendering ---- */
function whyHtml(r, label) {
  const used = (r.win[0] && r.win[0].wt !== undefined ? r.win : r.win.map((x, i) => ({ ...x, wt: r.weights[i] }))).filter((x) => x.n > 0 && isFinite(x.m));
  const tw = used.reduce((s, x) => s + x.wt, 0) || 1;
  return `<div class="why"><table>
      ${used.map((x) => `<tr><td>${esc(x.label)} <span class="muted">(${x.n} g)</span></td><td>${f1(x.m)}</td><td class="muted">× ${Math.round(100 * x.wt / tw)}%</td></tr>`).join("")}
      ${st.M.cfg.perMin && r.stat !== "min" ? `<tr><td class="muted" colspan="3">Each window = his production per minute in those games × his expected minutes.</td></tr>` : ""}
      ${st.M.cfg.winStat === "trim" ? `<tr><td class="muted" colspan="3">Windows of 5+ games drop his best and worst game.</td></tr>` : ""}
      <tr><td><b>Base</b></td><td><b>${f1(r.base)}</b></td><td></td></tr>
      ${r.why.map((x) => `<tr><td>${esc(x.label)}</td><td class="${x.delta > 0 ? "good" : "bad"}">${x.delta > 0 ? "+" : ""}${f1(x.delta)}</td><td class="muted">${x.pct > 0 ? "+" : ""}${x.pct.toFixed(1)}%</td></tr>`).join("")
        || '<tr><td class="muted" colspan="3">No adjustments moved this one.</td></tr>'}
      <tr><td><b>Projection</b> <span class="muted">(his average)</span></td><td><b>${f1(r.proj)}</b></td><td></td></tr>
      ${(() => { const t = typOf(r); return Math.abs(t - r.proj) >= 0.1 ? `<tr><td><b>Typical game</b> <span class="muted">(half above, half below)</span></td><td><b>${f1(t)}</b></td><td></td></tr>
      <tr><td class="muted" colspan="3">A few big games pull his average above his typical game. Over or under is decided against the typical game, and Edge = typical game − line.</td></tr>` : ""; })()}
    </table>
    <div class="muted">Season average ${f1(r.seasonAvg)} · typical swing ±${f1(r.sd)} · confidence ${r.conf.label}${r.conf.why.length ? " (" + esc(r.conf.why.join(", ")) + ")" : ""}</div>
    ${r.t ? `<div class="muted">Locked in ${new Date(r.t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}${r.late ? " (your line was saved before snapshots were kept, so this is from the first time you opened it after that)" : ", when you entered your line"}.</div>` : ""}</div>`;
}
// A line far from his projection on a volume stat usually means his role changed (backup now starting, back from injury)
// and our history can't see it yet. Flag the whole player so none of his hit chances are trusted or ranked.
function roleFlags(lines) {
  const out = new Map();
  for (const [k, e] of Object.entries(lines)) {
    if (!e.snap || e.snap.proj == null) continue;
    const [pid, stat] = k.split("|");
    if (Proj.SPORT[st.sport].count.has(stat) || stat === "lrec" || stat === "lrush" || e.line < 3) continue;
    const r = e.snap.proj / e.line, p = st.D && st.D.players[pid];
    const backup = st.sport === "nfl" && p && p.grp === "QB" && p.dc && p.dc[1] > 1;   // backup QB that Sleeper prices like a starter
    if (r < (backup ? 0.8 : 0.55) || r > 1.8) out.set(pid, (out.get(pid) || []).concat(`${stat}: line ${e.line} vs proj ${f1(e.snap.proj)}`));
  }
  return out;
}
const ROLE_NOTE = "Sleeper's line is far from his projection, which usually means a role change the site can't see yet (backup now starting, back from injury, minutes limit). Don't trust this hit chance.";
function rowHtml(D, row, stat, lines, hooks) {
  const L = withLine(D, row, stat, lines), k = row.pid + "|" + stat;
  const r = L.snap ? Object.assign({}, L.snap, { conf: L.snap.conf }) : row.r;
  if (!r) return "";
  const moved = L.snap && L.now != null && Math.abs(L.now - L.snap.proj) >= 0.1;
  const flag = L.line != null && (st.flags || roleFlags(lines)).has(row.pid);
  const opp = row.p.t === row.game.home ? row.game.away : row.game.home, home = row.p.t === row.game.home;
  const canAdd = hooks.pickStats.includes(stat);
  return `<div class="prow" data-k="${esc(k)}" data-game="${esc(row.game.key)}">
    <div class="prow-top"><button class="pname" data-pid="${esc(row.pid)}">${hooks.playerLine(row.p)}</button>
      <span class="muted psub">${esc(row.p.t)} ${home ? "vs" : "@"} ${esc(opp)} · season ${f1(r.seasonAvg)}</span></div>
    <div class="prow-nums">
      <div><span>Proj${L.snap ? " 🔒" : ""}</span><b>${f1(r.proj)}</b>${moved ? `<span title="Projection now, after later updates">now ${f1(L.now)}</span>` : ""}${(() => { const t = typOf(r); return Math.abs(t - r.proj) >= 0.1 ? `<span title="His typical game: he goes over this half the time">typ ${f1(t)}</span>` : ""; })()}</div>
      <div><span>Line</span><input class="pl-in" type="number" inputmode="decimal" step="0.5" value="${L.line ?? ""}" placeholder="—" aria-label="Your line"></div>
      <div><span>Edge</span><b class="${L.line == null ? "" : L.edge > 0 ? "good" : L.edge < 0 ? "bad" : ""}">${L.line == null ? "—" : (L.edge > 0 ? "+" : "") + f1(L.edge)}</b></div>
      <div><span>Hit</span><b class="${L.line == null || flag ? "" : colorPct(L.chance)}">${L.line == null ? "—" : flag ? "⚠ ?" : (L.side === "O" ? "O " : "U ") + pc(L.chance)}</b></div>
      <div><span>Conf</span><b class="conf-${flag ? "Low" : r.conf.label}">${flag ? "Low" : r.conf.label}</b></div>
    </div>
    ${flag ? `<div class="warnbar" style="margin:6px 0 0;font-size:12px">⚠ ${ROLE_NOTE}</div>` : ""}
    ${L.snap && L.snap.relock ? `<div class="muted" style="margin:6px 0 0;font-size:12px">🔄 Re-locked ${esc(new Date(L.snap.relock.t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}: ${esc(L.snap.relock.why)}</div>` : ""}
    ${row.p.inj && row.p.inj.src === "ESPN" ? `<div class="muted" style="margin:4px 0 0;font-size:12px">📰 ESPN: ${esc(row.p.inj.s)}${row.p.inj.note ? " · " + esc(row.p.inj.note) : ""}</div>` : ""}
    <div class="prow-act"><button class="chip" data-why>${st.open.has(k) ? "Hide why" : "Why"}</button>
      ${canAdd ? `<button class="chip on" data-add ${L.line == null ? 'title="Enter your line first"' : ""}>+ Add to entry</button>` : ""}</div>
    ${st.open.has(k) ? whyHtml(r) : ""}
  </div>`;
}
function bestHtml(D, hooks) {
  const lines = readLines(D);
  const stats = Object.keys(Proj.SPORT[st.sport].labels).filter((s) => s !== "min");
  const withLines = Object.keys(lines).length > 0;
  const flags = roleFlags(lines), hidden = new Set();
  const blocks = [];
  for (const stat of stats) {
    let rows = rowsFor(D, stat, st.game);
    if (withLines) {
      rows = withSavedPlayers(D, rows, stat, st.game, lines);
      lockOldLines(D, rows, stat, lines);
      rows = rows.map((x) => ({ ...x, L: withLine(D, x, stat, lines) })).filter((x) => x.L.line != null)
        .filter((x) => { if (flags.has(x.pid)) { hidden.add(x.p.n); return false; } return true; })
        .sort((a, b) => b.L.chance - a.L.chance).slice(0, 5);
      if (!rows.length) continue;
      blocks.push(`<div class="h2" style="margin-top:12px">${esc(hooks.label(stat))}</div>` + rows.map((x) =>
        `<div class="brow"><button class="pname" data-pid="${esc(x.pid)}">${hooks.playerLine(x.p)}</button>
          <span>${x.L.side === "O" ? "Over" : "Under"} ${x.L.line}</span><span class="muted">proj ${f1(x.L.proj)}${x.L.snap ? " 🔒" : ""}</span>
          <b class="${colorPct(x.L.chance)}">${pc(x.L.chance)}</b></div>`).join(""));
    } else {
      const min = Proj.SPORT[st.sport].count.has(stat) ? 0.5 : 1.5;
      rows = rows.filter((x) => x.r.seasonAvg >= min && x.r.c.nSeason >= 3)
        .map((x) => ({ ...x, up: (x.r.proj - x.r.seasonAvg) / x.r.seasonAvg })).filter((x) => x.up > 0)
        .sort((a, b) => b.up - a.up).slice(0, 5);
      if (!rows.length) continue;
      blocks.push(`<div class="h2" style="margin-top:12px">${esc(hooks.label(stat))}</div>` + rows.map((x) =>
        `<div class="brow"><button class="pname" data-pid="${esc(x.pid)}">${hooks.playerLine(x.p)}</button>
          <span>proj ${f1(x.r.proj)}</span><span class="muted">season ${f1(x.r.seasonAvg)}</span><b class="good">+${Math.round(x.up * 100)}%</b></div>`).join(""));
    }
  }
  return `<div class="muted">${withLines ? "Your best edges: the 5 highest hit chances in each stat, from the lines you've entered. 🔒 = locked to the projection from when you entered the line." :
    "No lines entered yet, so here are the players projected furthest above their season average in each stat. Enter lines in the list view to see your best edges."}</div>` +
    (hidden.size ? `<div class="warnbar" style="margin-top:8px;font-size:12px">Left out ${hidden.size} player${hidden.size > 1 ? "s" : ""} whose Sleeper lines are far from their projection (likely a role change): ${[...hidden].slice(0, 8).map(esc).join(", ")}${hidden.size > 8 ? "…" : ""}.</div>` : "") +
    (blocks.join("") || '<div class="muted" style="margin-top:8px">Nothing to show for these games yet.</div>');
}
function render(hooks) {
  const D = hooks.D, box = document.getElementById("projcard");
  if (!box) return;
  if (!st.M || st.D !== D) {
    st.sport = hooks.sport; st.D = D; st.cache.clear();
    st.M = Proj.build(hooks.sport, D, null);
    Proj.setConfig(st.M, hooks.cfgFile?.config || null);
  }
  const games = slateGames(D);
  const stats = Object.keys(Proj.SPORT[st.sport].labels);
  if (!st.stat || !stats.includes(st.stat)) st.stat = hooks.sport === "nba" ? "pts" : "recyd";
  if (!st.news) {                                  // last ESPN check (kept 6 hours) so a reload never flips locks back and forth
    try { const c = JSON.parse(localStorage.getItem("npl_news_" + st.sport) || "null"); if (c && Date.now() - c.at < 6 * 3600e3) { st.news = c.news; st.newsAt = c.at; st.newsReady = true; } } catch (e) {}
  }
  if (st.news) applyNews(D);
  const relocked = st.newsReady ? autoRelock(D) : 0;            // wait for the news check before touching any lock
  if (relocked) hooks.toast(`${relocked} line${relocked > 1 ? "s" : ""} re-locked after injury news.`);
  const lines = readLines(D);
  st.flags = roleFlags(lines);
  let body;
  if (!games.length) body = `<div class="muted">No upcoming games on this slate.</div>`;
  else if (st.view === "best") body = bestHtml(D, hooks);
  else {
    const base = withSavedPlayers(D, rowsFor(D, st.stat, st.game), st.stat, st.game, lines);
    lockOldLines(D, base, st.stat, lines);
    const rows = base.map((x) => ({ ...x, L: withLine(D, x, st.stat, lines) }));
    rows.sort((a, b) => (b.L.line != null) - (a.L.line != null) || (b.L.chance || 0) - (a.L.chance || 0) || (b.r?.proj ?? 0) - (a.r?.proj ?? 0));
    const shown = st.showAll ? rows : rows.slice(0, 40);
    body = `<div class="pjgrid">${shown.map((x) => rowHtml(D, x, st.stat, lines, hooks)).join("")}</div>` +
      (rows.length > shown.length ? `<button class="chip" id="pjmore" style="margin-top:10px">Show all ${rows.length} players</button>` : "") ||
      '<div class="muted">No players to project for this stat.</div>';
    if (!rows.length) body = '<div class="muted">No players to project for this stat.</div>';
  }
  box.innerHTML = `<div class="h2">Projections and lines · ${st.sport === "nba" ? "tonight" : "week " + D.week}</div>
    <div class="ctrl">
      <select id="pjgame"><option value="all">All games</option>${games.map((g) => `<option value="${esc(g.key)}" ${g.key === st.game ? "selected" : ""}>${esc(g.label)}</option>`).join("")}</select>
      ${st.view === "players" ? `<select id="pjstat">${stats.map((s) => `<option value="${s}" ${s === st.stat ? "selected" : ""}>${esc(hooks.label(s))}</option>`).join("")}</select>` : ""}
      <div class="chips"><button class="chip ${st.view === "players" ? "on" : ""}" data-view="players">Players</button><button class="chip ${st.view === "best" ? "on" : ""}" data-view="best">Best edges</button></div>
    </div>
    <details id="pjhow" class="muted" style="margin:2px 0 8px" ${OPEN_HOW ? "open" : ""}><summary style="cursor:pointer;color:var(--accent)">How lines and hit chances work</summary>
      Type your line next to a player: it's saved on this device, and its projection, edge and hit chance are locked (🔒) to that moment. Later updates show only as "now …". Change the line to re-lock it. Hit chance is for the side the projection favors. Green = 80%+, red = 50% or lower.</details>
    ${importHtml()}
    <div id="pjbody">${body}</div>`;
  const re = () => render(st.lastHooks && st.lastHooks.sport === hooks.sport ? st.lastHooks : hooks);   // newest data, if it was swapped meanwhile
  { const hw = document.getElementById("pjhow"); if (hw) hw.ontoggle = () => { OPEN_HOW = hw.open; }; }
  wireImport(hooks, re);
  st.lastHooks = hooks; st.lastRe = re;
  autoSleeper(hooks, re);   // checks again at most every few minutes (see AUTO_RECHECK)
  if (!st.newsBusy && (!st.newsAt || Date.now() - st.newsAt > NEWS_RECHECK)) {
    const first = !st.newsReady;
    loadNews(hooks).then((ch) => { if (ch || first) re(); });
  }
  const sel = (id, fn) => { const el = document.getElementById(id); if (el) el.onchange = (e) => { fn(e.target.value); re(); }; };
  sel("pjgame", (v) => { st.game = v; st.showAll = false; }); sel("pjstat", (v) => { st.stat = v; st.showAll = false; });
  const more = document.getElementById("pjmore"); if (more) more.onclick = () => { st.showAll = true; re(); };
  box.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => { st.view = b.dataset.view; re(); }));
  box.querySelectorAll(".pname").forEach((b) => (b.onclick = () => hooks.openPlayer(b.dataset.pid)));
  box.querySelectorAll(".prow").forEach((rowEl) => {
    const k = rowEl.dataset.k, [pid, stat] = k.split("|");
    rowEl.querySelector("[data-why]").onclick = () => { st.open.has(k) ? st.open.delete(k) : st.open.add(k); re(); };
    const inp = rowEl.querySelector(".pl-in");
    const gameOf = () => slateGames(D).find((g) => g.key === rowEl.dataset.game);
    // Save on every keystroke (iPhone doesn't fire "change" if you leave the app without tapping elsewhere),
    // then refresh the row's numbers when you finish typing.
    let typingTimer = null;
    const saveNow = () => {
      const v = inp.value.trim();
      if (v !== "" && isNaN(+v)) return;
      const r = v === "" ? null : projFor(D, pid, stat, gameOf());
      writeLine(D, k, v, r ? snapOf(r, +v) : null);
    };
    inp.oninput = () => { clearTimeout(typingTimer); typingTimer = setTimeout(saveNow, 250); };
    inp.onblur = () => { clearTimeout(typingTimer); saveNow(); };
    inp.onchange = () => { clearTimeout(typingTimer); saveNow(); re(); };
    inp.onkeydown = (ev) => { if (ev.key === "Enter") inp.blur(); };
    const add = rowEl.querySelector("[data-add]");
    if (add) add.onclick = () => {
      let e = readLines(D)[k];
      if (!e && inp.value.trim() !== "" && !isNaN(+inp.value)) {
        const r = projFor(D, pid, stat, gameOf()); writeLine(D, k, +inp.value, r ? snapOf(r, +inp.value) : null); e = readLines(D)[k];
      }
      if (!e) { inp.focus(); hooks.toast("Type your line first, then tap Add."); return; }
      const side = e.snap ? e.snap.side : Proj.hitChance(projFor(D, pid, stat, gameOf()), e.line, st.M.cfg).side;
      hooks.addToEntry(pid, stat, e.line, side);
    };
  });
}

/* ---- injury news straight from ESPN, read by the browser: a ruling reaches the projections in minutes instead of at the next data update ---- */
const NEWS_URL = { nfl: "https://site.api.espn.com/apis/site/v2/sports/football/nfl/injuries", nba: "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries" };
const NEWS_FIX = { nba: { SA: "SAS", NY: "NYK", GS: "GSW", NO: "NOP", UTAH: "UTA", WSH: "WAS", PHO: "PHX" }, nfl: { WSH: "WAS", LAR: "LA" } };
const SEV = { "": 0, Probable: 0, Available: 0, Questionable: 1, Doubtful: 2, Out: 3 };
const sev = (s) => SEV[s] ?? 0;
const DEF_GRP = new Set(["DL", "LB", "DB"]);
function newsStatus(sport, s) {
  s = String(s || "");
  if (/out|injured reserve|suspen|physically unable|not active/i.test(s)) return "Out";
  if (/doubt/i.test(s)) return "Doubtful";
  if (sport === "nfl" && /question/i.test(s)) return "Questionable";   // NBA "day-to-day" is too vague; the league's own report covers it
  return "";
}
// On game day ESPN often leaves an NFL player "Active" or "Questionable" and says only in the note that he's inactive.
// Same wording rules as games/injury_news.py. The note must be from the three days before his team's next kickoff, so
// news about last week's game never counts, and "out for the remainder of" means he was hurt during a game.
const NOTE_OUT = /\b(is|are) (officially )?(inactive|out)\b|ruled out|\b(won't|will not|isn't expected to|is not expected to) play\b/i;
const NOTE_IN_GAME = /\b(remainder|rest) of\b/i;
function noteOut(D, team, note, date) {
  note = String(note || "").replace(/’/g, "'");
  if (!NOTE_OUT.test(note) || NOTE_IN_GAME.test(note)) return false;
  const g = (D.games || []).filter((x) => !x.score && (x.home === team || x.away === team)).sort((a, b) => (a.d < b.d ? -1 : 1))[0];
  const kick = g ? Date.parse(`${g.d}T${g.time || "13:00"}:00-05:00`) : NaN, t = Date.parse(date);
  return isFinite(kick) && isFinite(t) && t > kick - 72 * 3600e3 && t < kick + 3600e3;
}
async function loadNews(hooks) {
  if (st.newsBusy || (st.newsAt && Date.now() - st.newsAt < NEWS_RECHECK)) return 0;
  st.newsBusy = true;
  try {
    const r = await fetch(NEWS_URL[st.sport], { cache: "no-store" });
    if (!r.ok) return 0;
    const j = await r.json(), D = hooks.D, idx = {};
    for (const [pid, p] of Object.entries(D.players)) idx[p.t + "|" + nameKey(p.n)] = pid;
    const news = {};
    for (const t of j.injuries || []) for (const i of t.injuries || []) {
      const ab = i.athlete?.team?.abbreviation, team = NEWS_FIX[st.sport][ab] || ab;
      const s = st.sport === "nfl" && noteOut(D, team, i.shortComment, i.date) ? "Out" : newsStatus(st.sport, i.status); if (!s) continue;
      const pid = idx[team + "|" + nameKey(i.athlete?.displayName)]; if (!pid) continue;
      news[pid] = { s, note: i.shortComment || "", date: i.date };
    }
    st.news = news; st.newsAt = Date.now();
    try { localStorage.setItem("npl_news_" + st.sport, JSON.stringify({ at: st.newsAt, news })); } catch (e) {}
    return applyNews(D);
  } catch (e) { console.warn("news:", e); return 0; } finally { st.newsBusy = false; st.newsReady = true; }
}
// ESPN only ever makes a status worse than the data file has it (Questionable -> Out), never better
function applyNews(D) {
  let changed = 0;
  const news = st.news || {};
  for (const [pid, p] of Object.entries(D.players)) {            // ESPN took it back since the last check: the data file's status again
    if ("_injOrig" in p && p.inj?.src === "ESPN" && !(sev(news[pid]?.s) > sev(p._injOrig?.s || ""))) { p.inj = p._injOrig; changed++; }
  }
  for (const [pid, n] of Object.entries(news)) {
    const p = D.players[pid]; if (!p) continue;
    if (!("_injOrig" in p)) p._injOrig = p.inj || null;
    const orig = p._injOrig;
    if (sev(n.s) > sev(orig?.s || "") && (p.inj?.s !== n.s)) { p.inj = Object.assign({}, orig || {}, { s: n.s, src: "ESPN", note: n.note }); changed++; }
  }
  if (changed) { st.sigMemo = null; st.cache.clear(); }
  return changed;
}
// The injury picture that matters for one player: his own status + teammates on his unit ruled Out/Doubtful
function sigTable(D, orig) {
  const key = (orig ? "o" : "c") + (st.newsAt || 0);
  st.sigMemo = st.sigMemo && st.sigMemo.D === D ? st.sigMemo : { D };
  if (st.sigMemo[key]) return st.sigMemo[key];
  const byUnit = {};
  for (const [pid, p] of Object.entries(D.players)) {
    const s = ((orig && "_injOrig" in p) ? p._injOrig : p.inj)?.s || "";
    if (sev(s) < 2) continue;
    const u = p.t + (st.sport === "nfl" ? (DEF_GRP.has(p.grp) ? "|D" : p.grp === "K" ? "|K" : "|O") : "");
    (byUnit[u] = byUnit[u] || []).push(pid + ":" + s);
  }
  return (st.sigMemo[key] = byUnit);
}
function newsSig(D, pid, orig) {
  const p = D.players[pid]; if (!p) return "";
  const own = ((orig && "_injOrig" in p) ? p._injOrig : p.inj)?.s || "";
  const u = p.t + (st.sport === "nfl" ? (DEF_GRP.has(p.grp) ? "|D" : p.grp === "K" ? "|K" : "|O") : "");
  return own + "|" + (sigTable(D, orig)[u] || []).filter((x) => !x.startsWith(pid + ":")).sort().join(",");
}
function sigChange(D, was, now) {
  const parse = (s) => { const [own, rest] = String(s || "|").split("|"); return { own, mates: new Map((rest || "").split(",").filter(Boolean).map((x) => x.split(":"))) }; };
  if (was === "?") { const b = parse(now); const names = [...b.mates].map(([pid, s]) => `${D.players[pid]?.n || "teammate"} ${s === "Out" ? "out" : s.toLowerCase()}`); if (b.own) names.unshift(`he's ${b.own.toLowerCase()}`); return (names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3} more` : "") || "injury news") + " (news since you locked it)"; }
  const a = parse(was), b = parse(now), out = [];
  if (a.own !== b.own) out.push(b.own ? `he's now ${b.own.toLowerCase()}` : "he's off the injury report");
  for (const [pid, s] of b.mates) if (a.mates.get(pid) !== s) out.push(`${D.players[pid]?.n || "teammate"} ${s === "Out" ? "ruled out" : s.toLowerCase()}`);
  for (const [pid] of a.mates) if (!b.mates.has(pid)) out.push(`${D.players[pid]?.n || "teammate"} back`);
  return out.join(", ") || "injury news";
}
function gameStarted(game) {
  const g = game && game.g; if (!g) return false;
  if (g.score) return true;
  let t = NaN;
  if (st.sport === "nfl" && g.d && g.time) t = Date.parse(`${g.d}T${g.time}:00-05:00`);
  if (st.sport === "nba") {
    if (g.time_utc) t = Date.parse(g.time_utc);
    else { const m = String(g.status || "").match(/(\d+):(\d+)\s*(am|pm)/i); if (m) { const h = (+m[1] % 12) + (/pm/i.test(m[3]) ? 12 : 0); t = Date.parse(`${todayLocal()}T${String(h).padStart(2, "0")}:${m[2]}:00-05:00`); } else if (/qtr|half|final|ot/i.test(g.status || "")) return true; }
  }
  return isFinite(t) && Date.now() >= t;
}
// A locked line re-locks itself when the injury picture around that player changes before his game starts
function autoRelock(D) {
  const lines = readLines(D), games = slateGames(D);
  let n = 0;
  for (const [k, e] of Object.entries(lines)) {
    if (!e.snap) continue;
    const [pid, stat] = k.split("|"), p = D.players[pid]; if (!p) continue;
    const game = games.find((g) => g.home === p.t || g.away === p.t);
    if (!game || gameStarted(game)) continue;
    const now = newsSig(D, pid, false);
    if (e.snap.sig == null) {
      // Locked before injury tracking existed: we can't know what the news was then. If someone on his unit (or he) is
      // now out/doubtful and today's projection is 15%+ away from the locked one, re-lock; otherwise start tracking from here.
      const r0 = now !== "|" ? projFor(D, pid, stat, game) : null;
      if (r0 && e.snap.proj > 0 && Math.abs(r0.proj - e.snap.proj) / e.snap.proj >= 0.15) e.snap.sig = "?";
      else { e.snap.sig = now; writeLine(D, k, e.line, e.snap); continue; }
    }
    if (e.snap.sig === now) continue;
    const r = projFor(D, pid, stat, game); if (!r) continue;
    const sn = snapOf(r, e.line); sn.sig = now; sn.relock = { t: Date.now(), why: sigChange(D, e.snap.sig, now) };
    writeLine(D, k, e.line, sn); n++;
  }
  return n;
}

/* ---- import lines from a Sleeper props scrape (Apify shareable link, downloaded .json, or pasted JSON) ---- */
const IMP_NORM = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const nameKey = (s) => IMP_NORM(s).replace(/[.'’]/g, "").replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
const statKey = (s) => IMP_NORM(s).replace(/\+/g, "plus").replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
const STAT_MAP = {
  nba: { points: "pts", pts: "pts", rebounds: "reb", reb: "reb", assists: "ast", ast: "ast",
    threes: "fg3m", threesmade: "fg3m", threepointersmade: "fg3m", "3pointersmade": "fg3m", "3ptmade": "fg3m", "3pm": "fg3m", madethrees: "fg3m", "3pointmade": "fg3m", threepointmade: "fg3m",
    ptsrebast: "pra", ptsplusrebplusast: "pra", pointsreboundsassists: "pra", pointsplusreboundsplusassists: "pra", pra: "pra", ptsrebsasts: "pra",
    ptsreb: "pr", ptsplusreb: "pr", pointsrebounds: "pr", pointsplusrebounds: "pr", ptsrebs: "pr",
    ptsast: "pa", ptsplusast: "pa", pointsassists: "pa", pointsplusassists: "pa", ptsasts: "pa",
    rebast: "ra", rebplusast: "ra", reboundsassists: "ra", reboundsplusassists: "ra", rebsasts: "ra",
    steals: "stl", stl: "stl", blocks: "blk", blk: "blk", blockedshots: "blk",
    stlblk: "sb", stealsblocks: "sb", stealsplusblocks: "sb", blksstls: "sb", blocksteals: "sb", blocksplussteals: "sb", blkstl: "sb", stlplusblk: "sb", blkplusstl: "sb",
    turnovers: "tov", tov: "tov",
    pointsandassists: "pa", pointsandrebounds: "pr", reboundsandassists: "ra", pointsrebast: "pra", pointsrebastpra: "pra", stealsandblocks: "sb", blocksandsteals: "sb" },
  nfl: { passingyards: "pyd", passyards: "pyd", passyds: "pyd", passingtouchdowns: "ptd", passingtds: "ptd", passtds: "ptd", passtouchdowns: "ptd",
    completions: "cmp", passcompletions: "cmp", passingcompletions: "cmp", passattempts: "att", passingattempts: "att",
    interceptions: "int", interceptionsthrown: "int", passinginterceptions: "int", passints: "int",
    rushingyards: "ryd", rushyards: "ryd", rushyds: "ryd", rushingattempts: "car", rushattempts: "car", carries: "car",
    receptions: "rec", receivingyards: "recyd", recyards: "recyd", recyds: "recyd", targets: "tgt", receivingtargets: "tgt",
    rushrecyards: "rry", rushplusrecyards: "rry", rushingreceivingyards: "rry", rushingplusreceivingyards: "rry", rushingandreceivingyards: "rry", rushrecyds: "rry",
    passrushyards: "pry", passplusrushyards: "pry", passingrushingyards: "pry", passingplusrushingyards: "pry", passrushyds: "pry",
    rushingtouchdowns: "rtd", rushtds: "rtd", receivingtouchdowns: "rectd", rectds: "rectd",
    rushrectds: "atd", rushingreceivingtouchdowns: "atd", rushplusrectds: "atd", rushingplusreceivingtouchdowns: "atd",
    longestreception: "lrec", longestrush: "lrush", fieldgoalsmade: "fgm", fgmade: "fgm", extrapointsmade: "xpm", xpmade: "xpm", kickingpoints: "kpts",
    tacklesassists: "tkl", tacklesplusassists: "tkl", tacklesandassists: "tkl", totaltackles: "tkl", tackles: "solo", solotackles: "solo", sacks: "sck", defensiveinterceptions: "dint", passesdefended: "pd",
    passingandrushingyards: "pry", extrapointmade: "xpm", fieldgoalmade: "fgm", anytimetouchdowns: "atd", anytimetouchdown: "atd", receivingtargets: "tgt" },
};
const TEAM_FIX = { nba: { SA: "SAS", NY: "NYK", GS: "GSW", NO: "NOP", UTAH: "UTA", WSH: "WAS", PHO: "PHX", BRK: "BKN", NOR: "NOP" },
                   nfl: { WSH: "WAS", LAR: "LA", JAC: "JAX" } };
function importHtml() {
  return `<details id="pjimp" ${st.impOpen ? "open" : ""} style="margin:0 0 10px"><summary>Import Sleeper lines</summary>
    <div style="font-size:12px;margin:6px 0">${st.autoAt ? `✅ Sleeper lines come in automatically (1:30 pm every day, plus Sunday 7 am, Central). Last pull: <b>${esc(hhmm(st.autoAt))}</b>.` : `Sleeper lines come in automatically once the scheduled pull has run.`}</div>
    <div class="muted" style="font-size:12px;margin:6px 0">To pull by hand: on Apify, run the Sleeper scraper, then Export → Copy shareable link, and paste it here. A downloaded .json file works too.
      Lines fill in and lock like ones you type. Lines you already have stay locked unless Sleeper moved them.</div>
    <div class="row" style="gap:6px;align-items:center">
      <input id="pjurl" type="text" placeholder="Paste Apify link" autocomplete="off" autocapitalize="off" spellcheck="false" style="flex:1;min-width:0">
      <button class="chip" id="pjgo" style="flex:none">Import</button>
      <label class="chip" style="flex:none;cursor:pointer">File<input id="pjfile" type="file" accept=".json,application/json" style="display:none"></label>
    </div>
    <div id="pjmsg" style="margin-top:6px;font-size:13px">${st.impMsg || ""}</div></details>`;
}
function apifyUrl(u) {
  u = u.trim();
  let m = u.match(/console\.apify\.com\/(?:[^ ]*\/)?storage\/datasets\/([A-Za-z0-9~_-]+)/);
  if (m) return `https://api.apify.com/v2/datasets/${m[1]}/items?format=json&clean=true`;
  m = u.match(/api\.apify\.com\/v2\/datasets\/([A-Za-z0-9~_-]+)(\/items)?(\?[^ ]*)?/);
  if (m) {
    const q = new URLSearchParams((m[3] || "").slice(1)); q.set("format", "json"); if (!q.has("clean")) q.set("clean", "true");
    return `https://api.apify.com/v2/datasets/${m[1]}/items?${q}`;
  }
  return u;
}
// Pull out the fields we need, whichever scraper made the file
function impRow(o) {
  const g = (...ks) => { for (const k of ks) if (o[k] != null && o[k] !== "") return o[k]; return null; };
  return { name: g("playerName", "player_name", "name", "player"), team: g("playerTeam", "player_team", "team"),
           stat: g("stat", "stat_type", "statType"), statDisplay: g("statDisplay", "stat_display", "market"),
           line: +g("line", "line_score", "value"), alt: !!g("isAlternate", "is_alternate"), promo: !!g("isPromo", "is_promo"),
           live: !!g("isLive", "is_live") || /progress|live|in_game/i.test(String(g("game_status", "gameStatus") || "")),
           lineType: String(g("lineType", "line_type") || "").toLowerCase(), start: g("gameStart", "game_start"), date: g("game_date", "gameDate"),
           league: String(g("league", "sport") || "").toLowerCase() };
}
function importLines(hooks, items, fillOnly) {   // fillOnly: only add lines for players with none saved
  const D = hooks.D, sport = st.sport, games = slateGames(D), lines = readLines(D);
  const teamGame = {}; for (const g of games) { teamGame[g.home] = g; teamGame[g.away] = g; }
  const byName = {};
  for (const [pid, p] of Object.entries(D.players)) (byName[nameKey(p.n)] = byName[nameKey(p.n)] || []).push(pid);
  const res = { otherSport: 0, filled: 0, moved: 0, same: 0, notToday: 0, unknownStat: {}, noPlayer: [], dup: 0, alt: 0, live: 0 };
  const done = new Set();
  for (const raw of items) {
    const r = impRow(raw);
    if (!r.name || !isFinite(r.line)) continue;
    if (r.league && r.league !== sport) { res.otherSport++; continue; }
    if (r.alt || r.promo || (r.lineType && !/standard|main|normal|regular|^$/.test(r.lineType))) { res.alt++; continue; }
    if (r.live) { res.live++; continue; }
    const map = STAT_MAP[sport];
    let stat = map[statKey(r.stat)] || map[statKey(r.statDisplay)];
    if (!stat || !Proj.SPORT[sport].labels[stat]) { const k = r.statDisplay || r.stat || "?"; res.unknownStat[k] = (res.unknownStat[k] || 0) + 1; continue; }
    const team = TEAM_FIX[sport][String(r.team || "").toUpperCase()] || String(r.team || "").toUpperCase();
    let cands = byName[nameKey(r.name)] || [];
    if (cands.length > 1 && team) cands = cands.filter((pid) => D.players[pid].t === team);
    if (!cands.length) {   // last name + first initial on that team
      const nk = nameKey(r.name), last = nk.split(" ").pop();
      cands = Object.entries(D.players).filter(([, p]) => p.t === team && nameKey(p.n).split(" ").pop() === last && nameKey(p.n)[0] === nk[0]).map(([pid]) => pid);
    }
    if (cands.length !== 1) { res.noPlayer.push(r.name); continue; }
    const pid = cands[0], game = teamGame[D.players[pid].t];
    if (!game) { res.notToday++; continue; }
    // NBA: the slate is today's games only (Sleeper also lists tomorrow's)
    if (sport === "nba" && r.start != null) {
      const d = new Date(typeof r.start === "number" ? r.start : String(r.start)).toLocaleDateString("en-CA");
      if (d !== todayLocal()) { res.notToday++; continue; }
    }
    if (sport === "nfl" && game.g && game.g.d && r.start != null) {
      const d = new Date(typeof r.start === "number" ? r.start : String(r.start)).toLocaleDateString("en-CA");
      if (Math.abs(Proj.dnum(d) - Proj.dnum(game.g.d)) > 1) { res.notToday++; continue; }
    }
    // Interceptions: thrown for a QB, caught for a defender
    const grp = D.players[pid].grp;
    if (sport === "nfl" && stat === "int" && grp && grp !== "QB") stat = "dint";
    if (!Proj.SPORT[sport].labels[stat] || (sport === "nfl" && grp && Proj.SPORT.nfl.byGrp[grp] && !Proj.SPORT.nfl.byGrp[grp].includes(stat) && stat !== "atd")) { res.unknownStat[(r.statDisplay || r.stat) + " for " + grp] = 1; continue; }
    const k = pid + "|" + stat;
    if (done.has(k)) { res.dup++; continue; }
    done.add(k);
    const old = lines[k];
    if (old && (old.line === r.line || fillOnly)) { res.same++; continue; }
    const pr = projFor(D, pid, stat, game);
    writeLine(D, k, r.line, pr ? snapOf(pr, r.line) : null);
    if (old) res.moved++; else res.filled++;
  }
  return res;
}
function importMsg(res, hooks) {
  const unk = Object.entries(res.unknownStat).sort((a, b) => b[1] - a[1]);
  const parts = [`<b class="over">${res.filled} new line${res.filled === 1 ? "" : "s"}</b>`];
  if (res.moved) parts.push(`<b>${res.moved} moved</b> (re-locked at the new line)`);
  if (res.same) parts.push(`${res.same} unchanged (kept locked)`);
  const skip = [];
  if (res.notToday) skip.push(`${res.notToday} for games not on this slate${st.sport === "nba" ? " (other days)" : ""}`);
  if (res.otherSport) skip.push(`${res.otherSport} ${st.sport === "nba" ? "NFL" : "NBA"} lines (import the same link on the ${st.sport === "nba" ? "NFL" : "NBA"} side for those)`);
  if (res.alt) skip.push(`${res.alt} alternate/promo lines`);
  if (res.live) skip.push(`${res.live} live-game lines`);
  if (unk.length) skip.push(`stats we don't project: ${unk.slice(0, 6).map(([k, n]) => esc(k) + " (" + n + ")").join(", ")}${unk.length > 6 ? "…" : ""}`);
  if (res.noPlayer.length) skip.push(`${res.noPlayer.length} players not matched: ${[...new Set(res.noPlayer)].slice(0, 5).map(esc).join(", ")}${res.noPlayer.length > 5 ? "…" : ""}`);
  return parts.join(" · ") + (skip.length ? `<div class="muted" style="font-size:12px;margin-top:3px">Skipped ${skip.join("; ")}.</div>` : "");
}
// Lines the scheduled GitHub job pulls from Sleeper (see .github/workflows/sleeper.yml). Imported once per new pull per slate,
// and again whenever the site's data updates (lines for games the data didn't have yet, e.g. a morning pull that arrives
// before the day's games are in data.json). Re-importing is safe: unchanged lines are left alone.
const IMPORT_REV = 2;   // 2: Sleeper "tackles" = solo tackles (was saved as Tackles+Ast). A new number re-imports the current pull once.
const SLEEPER_URL = "https://raw.githubusercontent.com/KennyThaGawd/nba-props-tool/sleeper-data/sleeper.json";
const hhmm = (t) => new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
// A page left open (or a phone's home-screen app) used to check only once per load, so a pull that landed later
// never showed until a full reload. Now it re-checks when the page comes back into view, at most every few minutes.
const AUTO_RECHECK = 3 * 60e3;
async function autoSleeper(hooks, re) {
  if (st.autoBusy || (st.autoTried && Date.now() - st.autoTried < AUTO_RECHECK)) return;
  st.autoTried = Date.now(); st.autoBusy = true;
  try { await autoSleeperRun(hooks, re); } finally { st.autoBusy = false; }
}
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !st.lastHooks || st.lastHooks.sport !== st.sport) return;
  if (!document.getElementById("projcard")) return;
  autoSleeper(st.lastHooks, st.lastRe);
});
/* ---- keep an open page current: newer site data (official injury report, lineups) and ESPN's injury list, without a reload ---- */
const DATA_RECHECK = 5 * 60e3, NEWS_RECHECK = 10 * 60e3;
const typingLine = () => { const a = document.activeElement; return !!(a && a.closest && a.closest("#projcard") && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)); };
async function newerData(hooks) {
  if (!hooks.dataUrl || !hooks.adopt || (st.dataAt && Date.now() - st.dataAt < DATA_RECHECK)) return null;
  st.dataAt = Date.now();
  // ask only for the file's date first: the file itself is several MB
  const head = await fetch(hooks.dataUrl + "?v=" + Date.now(), { method: "HEAD", cache: "no-store" });
  const mark = head.ok ? head.headers.get("etag") || head.headers.get("last-modified") : "";
  if (!head.ok || (mark && mark === st.dataMark)) return null;
  const r = await fetch(hooks.dataUrl + "?v=" + Date.now(), { cache: "no-store" });
  if (!r.ok) return null;
  const data = await r.json();
  st.dataMark = mark;
  return data && data.players && data.updated !== hooks.D.updated ? data : null;
}
async function keepCurrent() {
  const h = st.lastHooks;
  if (st.curBusy || !h || h.sport !== st.sport || document.visibilityState !== "visible" || !document.getElementById("projcard") || typingLine()) return;
  st.curBusy = true;
  try {
    const data = await newerData(h).catch((e) => { console.warn("data:", e); return null; });
    if (data) st.lastHooks = h.adopt(data);
    const changed = await loadNews(st.lastHooks);
    if (!data && !changed) return;
    if (typingLine()) { st.curPending = true; return; }          // never redraw under someone typing a line
    if (document.getElementById("projcard")) render(st.lastHooks);
  } finally { st.curBusy = false; }
}
if (typeof document !== "undefined") {
  const tick = () => {
    if (st.curPending && !typingLine() && document.getElementById("projcard")) { st.curPending = false; render(st.lastHooks); }
    keepCurrent();
  };
  setInterval(tick, 60e3);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") tick(); });
}
async function autoSleeperRun(hooks, re) {
  try {
    const r = await fetch(SLEEPER_URL + "?t=" + Math.floor(Date.now() / 60000), { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json(), items = Array.isArray(j) ? j : j.items || [];
    st.autoAt = j.fetchedAt || null;
    const key = "npl_sleeper_auto_" + st.sport, mark = IMPORT_REV + ":" + (j.fetchedAt || "") + "|" + slateKey(hooks.D) + "|" + (hooks.D.updated || "");
    let prev = null; try { prev = localStorage.getItem(key); } catch (e) {}
    if (prev === mark) { re(); return; }
    // Same pull as last time, only the data changed: add missing lines, never change ones already saved
    const samePull = !!prev && prev.split("|").slice(0, 2).join("|") === mark.split("|").slice(0, 2).join("|");
    const res = importLines(hooks, items, samePull);
    try { localStorage.setItem(key, mark); } catch (e) {}
    st.cache.clear();
    st.impMsg = `<div class="muted" style="font-size:12px">Auto-imported from Sleeper (pulled ${esc(st.autoAt ? hhmm(st.autoAt) : "recently")}):</div>` + importMsg(res, hooks);
    if (res.filled + res.moved) hooks.toast(`Sleeper lines updated: ${res.filled} new${res.moved ? `, ${res.moved} moved` : ""}.`);
    re();
  } catch (e) { console.warn("sleeper auto:", e); }
}
function wireImport(hooks, re) {
  const det = document.getElementById("pjimp"); if (!det) return;
  det.ontoggle = () => { st.impOpen = det.open; };
  const msg = (h) => { st.impMsg = h; const m = document.getElementById("pjmsg"); if (m) m.innerHTML = h; };
  const run = (items) => {
    if (!Array.isArray(items)) items = items && (items.items || items.data || items.results) || [];
    if (!items.length) { msg('<span class="under">That file has no lines in it.</span>'); return; }
    const res = importLines(hooks, items);
    st.cache.clear();
    msg(importMsg(res, hooks));
    if (res.filled + res.moved) hooks.toast(`Imported ${res.filled + res.moved} Sleeper lines.`);
    re();
  };
  const go = async () => {
    const v = (document.getElementById("pjurl").value || "").trim();
    if (!v) { msg('<span class="under">Paste the shareable link first.</span>'); return; }
    if (/^[\[{]/.test(v)) { try { run(JSON.parse(v)); } catch (e) { msg('<span class="under">That text isn\'t valid JSON.</span>'); } return; }
    if (!/^https?:\/\//i.test(v)) { msg('<span class="under">That doesn\'t look like a link.</span>'); return; }
    msg('<span class="muted">Loading…</span>');
    try {
      const r = await fetch(apifyUrl(v), { cache: "no-store" });
      if (r.status === 401 || r.status === 403) throw new Error("the link is private or expired. On Apify use Export → Copy shareable link.");
      if (r.status === 404) throw new Error("Apify can't find that run. Copy the link again.");
      if (!r.ok) throw new Error("Apify answered " + r.status);
      run(await r.json());
    } catch (e) { msg(`<span class="under">Couldn't load it: ${esc(e.message)}</span>`); }
  };
  document.getElementById("pjgo").onclick = go;
  document.getElementById("pjurl").onkeydown = (e) => { if (e.key === "Enter") go(); };
  document.getElementById("pjfile").onchange = (e) => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { try { run(JSON.parse(rd.result)); } catch (err) { msg('<span class="under">That file isn\'t JSON.</span>'); } };
    rd.readAsText(f);
  };
}

/* ---- report card + your own picks scored by the formula ---- */
function reportHtml(hooks) {
  const f = hooks.cfgFile;
  if (!f || !f.report) return `<div class="h2">Formula report card</div><div class="muted">Not available yet.</div>`;
  const T = f.report.tuned, Y = f.report.yourWeights, cfg = f.config, labels = Proj.SPORT[st.sport].labels;
  const grpRow = (name, g) => `<tr><td>${name}</td><td>${g.n.toLocaleString()}</td><td class="${colorPct(g.hit)}">${pc(g.hit)}</td><td>${pc(g.l5)}</td>
    <td>${g.strongN ? `${pc(g.strongHit)} <span class="muted">(${g.strongN})</span>` : "—"}</td></tr>`;
  const wl = Proj.SPORT[st.sport].windows.map(([l], i) => `${l} ${Math.round(cfg.weights[i] * 100)}%`).join(" · ");
  const names = { time: "Playing time trend", ret: "Back from injury", home: "Home/away split", outs: "Teammates out", def: "Opponent defense", pace: "Pace",
    rest: "Rest", shoot: "3PT shooting regression", usage: "Usage × efficiency", kick: "Kicker chances", weather: "Weather", qb: "QB change", ol: "O-line injuries", quest: "Questionable tag" };
  const rel = st.sport === "nba" ? ["time", "ret", "home", "outs", "def", "pace", "rest", "shoot", "quest"] : ["time", "ret", "home", "outs", "def", "pace", "rest", "usage", "kick", "weather", "qb", "ol", "quest"];
  const def0 = Proj.defaults(st.sport).alpha;
  return `<div class="h2">Formula report card</div>
    <div class="muted" style="margin-bottom:8px">Every past game was projected using only what was known before it. Tuned on ${esc(f.seasons[0])}, then checked on ${esc(f.seasons[1])}.
      There are no historical prop lines, so each game uses a stand-in line: his season average before that game, rounded down to .5. Real sportsbook lines are sharper, so expect lower hit rates on real lines.
      ${(cfg.linePull ?? 1) < 1 ? `That is why the hit chances on the site for yards, points and other volume stats are pulled ${Math.round(100 * (1 - cfg.linePull))}% of the way toward 50%, based on real Sleeper lines from Dec 16–31. The tables below are from before that pull.` : ""}</div>
    <table><tr><th>${esc(f.seasons[1])}</th><th>Picks</th><th>Hit</th><th>Last-5 rule</th><th>Rated 70%+</th></tr>
      ${grpRow("Yards / points / volume", T.test.groups.volume)}${grpRow("Rare events (TDs, sacks, steals…)", T.test.groups.rare)}
      <tr><th>${esc(f.seasons[0])}</th><th></th><th></th><th></th><th></th></tr>
      ${grpRow("Yards / points / volume", T.train.groups.volume)}${grpRow("Rare events", T.train.groups.rare)}</table>
    <div class="muted" style="margin:6px 0 10px">Rare-event stand-in lines sit at 0.5 where most players record zero, so their hit rates look better than they'd be against real lines. "Last-5 rule" = just picking the side of his last-5 average.
      Your original weights scored ${pc(Y.test.groups.volume.hit)} on volume stats this season vs ${pc(T.test.groups.volume.hit)} tuned.
      ${T.bookTest ? `Against a sportsbook-style stand-in line instead (set so half his earlier games went over): ${pc(T.bookTest.groups.volume.hit)} on volume stats this season, and picks rated 70%+ hit ${pc(T.bookTest.groups.volume.strongHit)}.` : ""}</div>
    <div class="h2">Does "70%" mean 70%? (yards / points / volume, ${esc(f.seasons[1])})</div>
    <table><tr><th>Formula said</th><th>Picks</th><th>Avg said</th><th>Actually hit</th></tr>
      ${T.test.calibVolume.filter((c) => c.n).map((c) => `<tr><td>${c.range}</td><td>${c.n.toLocaleString()}</td><td>${pc(c.predicted)}</td><td class="${colorPct(c.actual)}">${pc(c.actual)}</td></tr>`).join("")}</table>
    ${(() => { const B = T.bookTest || T.test; if (!B.sides) return "";
      return `<div class="h2">Overs vs unders (yards / points / volume, ${esc(f.seasons[1])})</div>
      <table><tr><th>Formula picked</th><th>Picks</th><th>Avg said</th><th>Actually hit</th></tr>
        ${[["Over", B.sides.over], ["Under", B.sides.under]].filter(([, x]) => x.n).map(([l, x]) => `<tr><td>${l}</td><td>${x.n.toLocaleString()}</td><td>${pc(x.predicted)}</td><td class="${colorPct(x.actual)}">${pc(x.actual)}</td></tr>`).join("")}</table>
      <div class="muted" style="margin:6px 0 10px">${T.bookTest ? "Against the sportsbook-style stand-in line. " : ""}If "Avg said" is well above "Actually hit", the formula is too keen on that side.${cfg.skew ? " Hit chances use a curve that allows for big games pulling the average up, so overs aren't overrated." : ""}</div>`; })()}
    <details><summary>Hit rate by stat (${esc(f.seasons[1])})</summary><table><tr><th>Stat</th><th>Picks</th><th>Hit</th><th>Last-5 rule</th><th>Rated 70%+</th></tr>
      ${Object.entries(T.test.byStat).sort((a, b) => b[1].n - a[1].n).map(([k, b]) => `<tr><td>${esc(labels[k] || k)}</td><td>${b.n.toLocaleString()}</td><td class="${colorPct(b.hit)}">${pc(b.hit)}</td><td>${pc(b.l5)}</td>
        <td>${b.strongN ? `${pc(b.strongHit)} <span class="muted">(${b.strongN})</span>` : "—"}</td></tr>`).join("")}</table></details>
    <details><summary>Settings the backtest chose</summary>
      <div class="kv"><span>Base</span><b>${esc(wl)}</b></div>
      ${rel.map((k) => `<div class="kv"><span>${names[k]}</span><b>${(cfg.alpha[k] ?? 1) === 0 ? '<span class="muted">off (didn\'t help)</span>' : Math.round(100 * (cfg.alpha[k] ?? 1) / (def0[k] || 1)) + "% strength"}</b></div>`).join("")}
      <div class="muted" style="margin-top:6px">"Off" means that adjustment made last season's projections worse, so the formula leaves it out. Questionable tags, O-line injuries and roof status only exist for upcoming games, so they couldn't be backtested and use fixed small effects.</div></details>
    <div id="mypickscore" style="margin-top:12px"></div>`;
}
// Score the formula against your own graded picks: what it would have said before each game
function scoreMyPicks(hooks) {
  const el = document.getElementById("mypickscore");
  if (!el || !st.M) return;
  const picks = hooks.loadPicks();
  const legs = [];
  for (const e of picks) for (const l of e.legs) {
    const P = st.M.players[l.pid]; if (!P) continue;
    if (!Object.keys(Proj.SPORT[st.sport].labels).includes(l.stat)) continue;
    const dn = Proj.dnum(e.date), end = dn + (st.sport === "nfl" ? 6 : 0);
    const g = P.games.find((x) => x.dn >= dn && x.dn <= end); if (!g) continue;
    const actual = Proj.value(st.sport, g.v, l.stat); if (actual === l.line) continue;
    const r = Proj.project(st.M, l.pid, l.stat, Proj.histCtx(st.M, l.pid, g, dn)); if (!r) continue;
    const h = Proj.hitChance(r, l.line, st.M.cfg);
    const youHit = (l.side === "O") === (actual > l.line);
    legs.push({ agree: h.side === l.side, youHit, formulaHit: (h.side === "O") === (actual > l.line), chance: h.chance });
  }
  if (!legs.length) { el.innerHTML = `<div class="h2">Your picks vs the formula</div><div class="muted">No graded ${st.sport.toUpperCase()} picks yet to compare.</div>`; return; }
  const n = legs.length, rate = (xs, f) => (xs.length ? (100 * xs.filter(f).length) / xs.length : null);
  const ag = legs.filter((x) => x.agree), dis = legs.filter((x) => !x.agree), strong = legs.filter((x) => x.chance >= 0.7);
  el.innerHTML = `<div class="h2">Your picks vs the formula (${n} graded picks)</div>
    <table>
      <tr><td>Your hit rate</td><td class="${colorPct(rate(legs, (x) => x.youHit))}">${pc(rate(legs, (x) => x.youHit))}</td></tr>
      <tr><td>Formula on your same lines</td><td class="${colorPct(rate(legs, (x) => x.formulaHit))}">${pc(rate(legs, (x) => x.formulaHit))}</td></tr>
      <tr><td>Formula agreed with you</td><td>${pc(rate(legs, (x) => x.agree))} <span class="muted">(${ag.length})</span></td></tr>
      <tr><td>Your hit rate when it agreed</td><td class="${colorPct(rate(ag, (x) => x.youHit))}">${pc(rate(ag, (x) => x.youHit))}</td></tr>
      <tr><td>Your hit rate when it disagreed</td><td class="${colorPct(rate(dis, (x) => x.youHit))}">${pc(rate(dis, (x) => x.youHit))}</td></tr>
      <tr><td>Formula at 70%+ on your lines</td><td class="${colorPct(rate(strong, (x) => x.formulaHit))}">${strong.length ? pc(rate(strong, (x) => x.formulaHit)) + ` <span class="muted">(${strong.length})</span>` : "—"}</td></tr>
    </table><div class="muted" style="margin-top:6px">Uses only data from before each pick's date. Pushes are left out.${n < 30 ? " Small sample: read these loosely." : ""}</div>`;
}
function renderReport(hooks) {
  const box = document.getElementById("reportcard");
  if (!box) return;
  box.innerHTML = reportHtml(hooks);
  setTimeout(() => { try { scoreMyPicks(hooks); } catch (e) { console.error(e); } }, 0);
}
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => {
  const a = document.activeElement;
  if (document.visibilityState === "hidden" && a && a.classList && a.classList.contains("pl-in")) a.dispatchEvent(new Event("blur"));
});
// Used by the Live card: the pregame projection for a pick (your locked one if you entered a line)
function ensure(hooks) {
  useSport(hooks);
  return st.M;
}
function pregame(hooks, pid, stat, line) {
  const M = ensure(hooks), D = hooks.D, p = D.players[pid], P = M.players[pid];
  if (!p || !P) return null;
  const game = slateGames(D).find((g) => g.home === p.t || g.away === p.t);
  const L = readLines(D)[pid + "|" + stat];
  const snap = L && L.snap && L.snap.stat === stat && (line == null || L.line === line) ? L.snap : null;
  let r = null;
  if (!snap && game) r = projFor(D, pid, stat, game);
  const proj = snap ? snap.proj : r?.proj, sd = snap ? snap.sd : r?.sd;
  if (proj == null || !isFinite(proj)) return null;
  const ts = P.games.slice(-10).map((g) => g.t).filter((x) => x != null && x > 0);
  return { pid, proj, sd: sd || Math.max(1, proj * 0.4), count: Proj.SPORT[st.sport].count.has(stat), stat,
           expT: ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : null, locked: !!snap, cfg: M.cfg };
}
/* ---- 4-pick entries page (entries.html): candidate legs for one sport. The page calls prepare() then legs() for each sport in turn. ---- */
const stash = {};
function useSport(hooks) {
  if (st.sport === hooks.sport && st.D === hooks.D && st.M) return;
  if (st.sport && st.M) stash[st.sport] = { D: st.D, M: st.M, cache: st.cache, news: st.news, newsAt: st.newsAt, newsReady: st.newsReady,
    autoTried: st.autoTried, autoAt: st.autoAt, impMsg: st.impMsg };
  const s = stash[hooks.sport];
  if (s && s.D === hooks.D) { Object.assign(st, s); st.sport = hooks.sport; return; }
  Object.assign(st, { sport: hooks.sport, D: hooks.D, cache: new Map(), news: null, newsAt: 0, newsReady: false, autoTried: 0, autoBusy: false, autoAt: null, impMsg: "" });
  st.M = Proj.build(hooks.sport, hooks.D, null);
  Proj.setConfig(st.M, hooks.cfgFile?.config || null);
}
// Same start-up as the Projections card: ESPN injury news, auto re-lock, then the automatic Sleeper lines.
async function prepare(hooks) {
  useSport(hooks);
  const D = hooks.D;
  if (!st.news) {
    try { const c = JSON.parse(localStorage.getItem("npl_news_" + st.sport) || "null"); if (c && Date.now() - c.at < 6 * 3600e3) { st.news = c.news; st.newsAt = c.at; st.newsReady = true; } } catch (e) {}
  }
  if (st.news) applyNews(D);
  await loadNews(hooks);
  useSport(hooks);
  if (st.newsReady) autoRelock(D);
  await autoSleeper(hooks, () => {});
  useSport(hooks);
  st.cache.clear();
  return { msg: st.impMsg || "", at: st.autoAt };
}
function isStarter(D, pid) {
  const p = D.players[pid];
  if (st.sport === "nfl") return !!(p.dc && p.dc[1] === 1 && !["N", "FB"].includes(p.dc[3]));
  if (D.lineups && D.lineups[p.t]) return !!p.start;              // lineup posted (expected or confirmed)
  const g = (st.M.players[pid]?.games || []).slice(-5);                  // not posted yet: 28+ minutes a game lately
  return g.length >= 3 && g.reduce((s, x) => s + (x.t || 0), 0) / g.length >= 28;
}
// Star = one of the league's top producers this season (NBA 20+ pts or 32+ pts+reb+ast a game; NFL starting QB or 70+ scrimmage yds a game)
function isStar(D, pid) {
  const p = D.players[pid], g = (st.M.players[pid]?.games || []).filter((x) => x.s === 1 && (x.t == null || x.t > 0));
  if (g.length < 3) return false;
  const avg = (f) => g.reduce((s, x) => s + f(x.v), 0) / g.length;
  if (st.sport === "nba") return avg((v) => v.pts || 0) >= 20 || avg((v) => (v.pts || 0) + (v.reb || 0) + (v.ast || 0)) >= 32;
  if (p.grp === "QB") return !!(p.dc && p.dc[1] === 1) && avg((v) => v.att || 0) >= 25;
  if (["RB", "WR", "TE"].includes(p.grp)) return avg((v) => (v.ryd || 0) + (v.recyd || 0)) >= 70;
  return false;
}
function legs(hooks) {
  useSport(hooks);
  const D = hooks.D, lines = readLines(D), flags = roleFlags(lines), games = slateGames(D), out = [], skipped = { flag: 0, out: 0, started: 0 };
  for (const [k, e] of Object.entries(lines)) {
    const [pid, stat] = k.split("|"), p = D.players[pid];
    if (!p || e.line == null || !hooks.pickStats.includes(stat)) continue;
    const game = games.find((g) => g.home === p.t || g.away === p.t);
    if (!game) continue;
    if (gameStarted(game)) { skipped.started++; continue; }
    if (flags.has(pid)) { skipped.flag++; continue; }
    if (!eligible(D, pid, stat)) { skipped.out++; continue; }
    const r = projFor(D, pid, stat, game); if (!r || !isFinite(r.proj)) continue;
    const h = Proj.hitChance(r, e.line, st.M.cfg);
    out.push({ sport: st.sport, pid, p, n: p.n, team: p.t, opp: p.t === game.home ? game.away : game.home, home: p.t === game.home,
               game: st.sport + ":" + game.key, gameLabel: game.label, stat, label: hooks.label(stat), line: e.line, side: h.side,
               chance: h.chance * 100, proj: r.proj, typ: Proj.typical(r, st.M.cfg), seasonAvg: r.seasonAvg, conf: r.conf.label,
               locked: e.snap ? { proj: e.snap.proj, chance: e.snap.chance, side: e.snap.side } : null,
               starter: isStarter(D, pid), star: isStar(D, pid), pos: p.grp || p.pos || "" });
  }
  return { legs: out, skipped, nLines: Object.keys(lines).length };
}
/* ---- "Who could benefit" on the Game sim page: players whose projection is up because of tonight's circumstances ----
   Same projection as the Projections tab. Replayed on past games (last season + this one), players picked by this rule beat
   their no-boost number by 7-15% on average in both sports, while everyone else came in slightly under theirs. */
const BOOST = { nba: { pts: 8, reb: 4, ast: 3 }, nfl: { pyd: 150, ryd: 25, rec: 2, recyd: 20 } };      // smallest normal game worth listing
const BOOST_MIN = 1.06;
const GROUP = { G: "guards", F: "forwards", C: "centers", QB: "quarterbacks", RB: "running backs", WR: "receivers", TE: "tight ends" };
function boostWhy(x, opp, grp) {
  if (x.key === "outs") return x.label.replace(/^Without (.*)$/, (m, n) => `${n.replace(/, ([^,]*)$/, " and $1")} out`);
  if (x.key === "def") return `${opp} gives up more than usual to ${GROUP[grp] || "his position"}`;
  if (x.key === "time") return NEW_SPOT_TEXT(x.label);
  if (x.key === "promo") return x.label + ". Big role change, so this is a rough guess";
  return x.label;
}
const NEW_SPOT_TEXT = (l) => (/listed starter$/.test(l) ? "listed as the starter" : "moves into the starting five");
function boostCtx(D, pid, game, today) {
  const ctx = liveCtx(D, pid, game);
  if (!today && st.sport === "nba") { ctx.dn = Proj.dnum(game.g.d); ctx.live.starting = ctx.live.lineupPosted = false; }   // tonight's lineups say nothing about tomorrow
  return ctx;
}
function boostOf(D, pid, game, today, extraOut) {
  const p = D.players[pid]; let best = null;
  for (const [stat, min] of Object.entries(BOOST[st.sport])) {
    if (st.sport === "nfl" && !["QB", "RB", "WR", "TE"].includes(p.grp)) return null;
    if (!eligible(D, pid, stat)) continue;
    const ctx = boostCtx(D, pid, game, today); if (extraOut) ctx.outs = ctx.outs.concat(extraOut);
    let r = null; try { r = Proj.project(st.M, pid, stat, ctx); } catch (e) { console.error(e); }
    if (!r || !isFinite(r.proj)) continue;
    const t = Proj.tonight(r);
    if (t.from >= min && (!best || t.gain > best.gain)) best = { pid, n: p.n, team: p.t, stat, proj: r.proj, from: t.from, gain: t.gain, why: t.why };
  }
  return best;
}
// g: {id, home, away, d}. Returns {up: {team: [...]}, ifs: [...]}
async function boosts(hooks, g) {
  useSport(hooks);
  const D = hooks.D;
  if (!st.news) { try { const c = JSON.parse(localStorage.getItem("npl_news_" + st.sport) || "null"); if (c && Date.now() - c.at < 6 * 3600e3) { st.news = c.news; st.newsAt = c.at; } } catch (e) {} }
  await loadNews(hooks);
  useSport(hooks);
  if (st.news) applyNews(D);
  const nfl = st.sport === "nfl", G0 = (D.games || []).find((x) => (nfl ? x.id === g.id : x.home === g.home && x.away === g.away));
  if (nfl && !G0) return null;
  const game = { home: g.home, away: g.away, key: g.id, g: nfl ? G0 : Object.assign({}, G0 || { home: g.home, away: g.away }, { d: g.d }) }, today = nfl || !!G0;
  const up = {}, ifs = [];
  for (const team of [g.away, g.home]) {
    const opp = team === g.home ? g.away : g.home, ids = Object.keys(D.players).filter((id) => D.players[id].t === team);
    const all = ids.map((id) => boostOf(D, id, game, today)).filter(Boolean);
    up[team] = all.filter((x) => x.gain >= BOOST_MIN).sort((a, b) => b.gain - a.gain).slice(0, 3).map((x) => ({
      n: x.n, pid: x.pid, q: D.players[x.pid].inj?.s === "Questionable", stat: x.stat, label: hooks.label(x.stat), from: x.from, proj: x.proj, why: x.why.filter((w) => w.pct >= 1).sort((a, b) => b.pct - a.pct).map((w) => boostWhy(w, opp, D.players[x.pid].grp)) }));
    // Still undecided: who moves up if he sits
    const big = ids.filter((id) => D.players[id].inj?.s === "Questionable" && st.M.players[id]).map((id) => {
      const gs = st.M.players[id].games.slice(-10); return { id, t: gs.reduce((s, x) => s + (x.t || 0), 0) / Math.max(1, gs.length) };
    }).filter((x) => x.t >= (nfl ? 50 : 24) && (!nfl || ["QB", "RB", "WR", "TE"].includes(D.players[x.id].grp))).sort((a, b) => b.t - a.t).slice(0, 2);
    for (const q of big) {
      const who = all.map((x) => {
        if (x.pid === q.id) return null;
        const y = boostOf(D, x.pid, game, today, [q.id]); if (!y) return null;
        const now = y.stat === x.stat ? x.proj : Proj.project(st.M, x.pid, y.stat, boostCtx(D, x.pid, game, today))?.proj;
        return now > 0 && y.proj / now >= BOOST_MIN ? { n: x.n, label: hooks.label(y.stat), from: now, proj: y.proj, up: y.proj / now } : null;
      }).filter(Boolean).sort((a, b) => b.up - a.up).slice(0, 2);
      if (who.length) ifs.push({ n: D.players[q.id].n, team, who });
    }
  }
  return { up, ifs };
}
G.ProjUI = { boosts, render, renderReport, state: st, pregame, ensure, importLines, prepare, legs, _imp: { impRow, apifyUrl, statKey } };
})(typeof window !== "undefined" ? window : globalThis);

/* ======================= Live card (top of My picks) — live box scores re-price your pending picks ======================= */
(function (G) {
"use strict";
const Proj = G.Proj;
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/";
const PATH = { nba: "basketball/nba", nfl: "football/nfl" };
const ABBR = { nba: { SA: "SAS", NY: "NYK", GS: "GSW", NO: "NOP", UTAH: "UTA", WSH: "WAS" }, nfl: { WSH: "WAS", LAR: "LA" } };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const f1 = (x) => (x == null || !isFinite(x) ? "—" : (Math.round(x * 10) / 10).toFixed(1));
const pc = (x) => (x == null || !isFinite(x) ? "—" : Math.round(x) + "%");
const colorPct = (p) => (p == null ? "" : p >= 80 ? "over" : p <= 50 ? "under" : "");
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const ymd = (d) => d.toLocaleDateString("en-CA");
const S = { hooksFn: null, timer: null, view: null, at: 0, err: null, cache: {}, busy: false, started: false };

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[.'’]/g, "").replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
const num = (x) => { const n = parseFloat(x); return isFinite(n) ? n : 0; };
const made = (x) => num(String(x || "0").split(/[-/]/)[0]);
const tries = (x) => num(String(x || "0").split(/[-/]/)[1]);

async function getJSON(url, ttl) {
  const c = S.cache[url];
  if (c && Date.now() - c.t < ttl) return c.j;
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error("ESPN " + r.status);
  const j = await r.json();
  S.cache[url] = { t: Date.now(), j };
  return j;
}

/* ---------- ESPN parsing ---------- */
function parseEvent(sport, ev) {
  const c = ev.competitions?.[0] || {}, s = ev.status || c.status || {}, t = s.type || {};
  const side = (h) => c.competitors?.find((x) => x.homeAway === h) || {};
  const ab = (x) => ABBR[sport][x?.team?.abbreviation] || x?.team?.abbreviation;
  return { id: ev.id, date: ev.date, state: t.state || "pre", final: !!t.completed, detail: t.shortDetail || "",
           period: s.period || 0, clock: s.clock ?? 0, home: ab(side("home")), away: ab(side("away")),
           hs: side("home").score, as: side("away").score };
}
// {TEAM: [{name, key, dnp, out, v:{stat:value}}]}
function parseBox(sport, sm) {
  const out = {};
  for (const tm of sm?.boxscore?.players || []) {
    const T = ABBR[sport][tm.team?.abbreviation] || tm.team?.abbreviation, byId = {};
    for (const cat of tm.statistics || []) {
      const names = cat.names || cat.labels || [];
      for (const a of cat.athletes || []) {
        const id = a.athlete?.id || a.athlete?.displayName;
        const P = byId[id] || (byId[id] = { name: a.athlete?.displayName || "", key: norm(a.athlete?.displayName), dnp: !!a.didNotPlay, out: !!a.ejected, v: {} });
        const g = (lab) => { const i = names.indexOf(lab); return i < 0 ? null : (a.stats || [])[i]; };
        if (!a.stats || !a.stats.length) continue;
        if (sport === "nba") {
          Object.assign(P.v, { min: num(g("MIN")), pts: num(g("PTS")), reb: num(g("REB")), ast: num(g("AST")), fg3m: made(g("3PT")),
                               fg3a: tries(g("3PT")), fgm: made(g("FG")), fga: tries(g("FG")), ftm: made(g("FT")), fta: tries(g("FT")),
                               oreb: num(g("OREB")), stl: num(g("STL")), blk: num(g("BLK")), tov: num(g("TO")), pf: num(g("PF")) });
          P.starter = !!a.starter;
        } else {
          const v = P.v;
          if (cat.name === "passing") { v.cmp = made(g("C/ATT")); v.att = tries(g("C/ATT")); v.pyd = num(g("YDS")); v.ptd = num(g("TD")); v.int = num(g("INT")); }
          if (cat.name === "rushing") { v.car = num(g("CAR")); v.ryd = num(g("YDS")); v.rtd = num(g("TD")); v.lrush = num(g("LONG")); }
          if (cat.name === "receiving") { v.rec = num(g("REC")); v.recyd = num(g("YDS")); v.rectd = num(g("TD")); v.lrec = num(g("LONG")); v.tgt = num(g("TGTS")); }
          if (cat.name === "fumbles") v.fuml = num(g("LOST"));
          if (cat.name === "defensive") { v.tkl = num(g("TOT")); v.solo = num(g("SOLO")); v.sck = num(g("SACKS")); v.pd = num(g("PD")); }
          if (cat.name === "interceptions") v.dint = num(g("INT"));
          if (cat.name === "kicking") { v.fgm = made(g("FG")); v.xpm = made(g("XP")); v.kpts = num(g("PTS")); }
        }
      }
    }
    for (const P of Object.values(byId)) {
      const v = P.v;
      if (sport === "nfl") v.fp = 0.04 * (v.pyd || 0) + 4 * (v.ptd || 0) - 2 * (v.int || 0) + 0.1 * (v.ryd || 0) + 6 * (v.rtd || 0)
        + (v.rec || 0) + 0.1 * (v.recyd || 0) + 6 * (v.rectd || 0) - 2 * (v.fuml || 0);
    }
    out[T] = Object.values(byId);
  }
  return out;
}
function findPlayer(list, name) {
  if (!list) return null;
  const k = norm(name);
  let hit = list.find((x) => x.key === k);
  if (hit) return hit;
  const parts = k.split(" "), last = parts[parts.length - 1], first = parts[0] || "";
  const c = list.filter((x) => { const p = x.key.split(" "); return p[p.length - 1] === last && (p[0] || "")[0] === first[0]; });
  return c.length === 1 ? c[0] : null;
}

/* ---------- the live model ---------- */
/* What the live model looks at, besides the score so far:
   NBA  minutes left (his usual minutes vs what he's played, fouls, blowout, close game, idle stretch), game pace vs expected,
        his shot volume / 3PA / rebound & assist rates tonight vs his norm (shooting luck is NOT carried forward), teammates who left the game
   NFL  clock left, targets / carries / pass attempts tonight vs his norm, game script from the live score (trailing = more passing) */
const NBA_VOL = { pts: "tsa", fg3m: "fg3a", reb: "reb", ast: "ast", stl: "stl", blk: "blk", tov: "tov" };
const NBA_PRIOR = { tsa: 20, fg3a: 30, reb: 30, ast: 30, stl: 80, blk: 80, tov: 50 };
const NFL_VOL = { pyd: "att", cmp: "att", att: "att", ptd: "att", int: "att", rec: "tgt", recyd: "tgt", tgt: "tgt", rectd: "tgt", lrec: "tgt",
                  ryd: "car", car: "car", rtd: "car", lrush: "car" };
const PASSY = new Set(["pyd", "cmp", "att", "ptd", "int", "rec", "recyd", "tgt", "rectd", "lrec"]), RUSHY = new Set(["ryd", "car", "rtd", "lrush"]);
const tsa = (v) => (v.fga || 0) + 0.44 * (v.fta || 0);
const pct = (x) => (x >= 1 ? "+" : "") + Math.round(100 * (x - 1)) + "%";

// A player's normal per-minute (NBA) or per-game (NFL) volume, from his recent games
function norms(sport, pid) {
  S.norms = S.norms || {};
  if (S.norms[pid]) return S.norms[pid];
  const M = G.ProjUI.state.M, P = M && M.players[pid];
  let out = null;
  if (P) {
    if (sport === "nba") {
      const gs = P.games.filter((g) => (g.t || 0) > 0).slice(-20), sum = (f) => gs.reduce((s, g) => s + f(g.v), 0);
      const mins = sum((v) => v.min || 0);
      if (mins > 0) {
        out = { tsa: sum(tsa) / mins, fg3a: sum((v) => v.fg3a || 0) / mins, ppsa: sum((v) => v.pts || 0) / Math.max(1, sum(tsa)) };
        for (const k of ["pts", "reb", "ast", "stl", "blk", "tov"]) out[k] = sum((v) => v[k] || 0) / mins;
      }
    } else {
      const gs = P.games.filter((g) => g.t == null || g.t > 0).slice(-10), n = gs.length || 1, avg = (k) => gs.reduce((s, g) => s + (g.v[k] || 0), 0) / n;
      out = { tgt: avg("tgt"), car: avg("car"), att: avg("att"), ryd: avg("ryd"), recyd: avg("recyd"), rtd: avg("rtd"), rectd: avg("rectd") };
    }
  }
  return (S.norms[pid] = out);
}
// Possessions per 48 for each team, from our logs (shots + 0.44 FT + turnovers)
function teamPace(D) {
  if (S.paceD === D) return S.pace;
  const g = {};
  for (const p of Object.values(D.players)) {
    const C = D.cols, ix = (k) => C.indexOf(k);
    const iT = ix("t"), iG = ix("gid"), iM = ix("min"), iA = ix("fga"), iF = ix("fta"), iO = ix("tov");
    for (const r of p.logs || []) {
      const k = r[iG] + "|" + r[iT], x = g[k] || (g[k] = { t: r[iT], poss: 0, min: 0 });
      x.poss += (r[iA] || 0) + 0.44 * (r[iF] || 0) + (r[iO] || 0); x.min += r[iM] || 0;
    }
  }
  const by = {};
  for (const x of Object.values(g)) if (x.min > 200) { const b = by[x.t] || (by[x.t] = { s: 0, n: 0 }); b.s += x.poss * 240 / x.min; b.n++; }
  S.pace = Object.fromEntries(Object.entries(by).map(([t, b]) => [t, b.s / b.n])); S.paceD = D;
  return S.pace;
}
// Remember each player's minutes between refreshes, to spot someone who stopped checking in (injury, benched)
function trackIdle(sport, events, boxes) {
  if (sport !== "nba") return;
  S.seen = S.seen || {}; S.idle = {};
  for (const ev of events) {
    const bx = boxes[ev.id]; if (!bx || ev.state !== "in") continue;
    const el = gameElapsed(ev);
    for (const [t, list] of Object.entries(bx)) for (const P of list) {
      const k = ev.id + "|" + t + "|" + P.key, m = P.v.min || 0, s = S.seen[k];
      if (!s || s.min !== m) S.seen[k] = { min: m, el };
      else S.idle[k] = el - s.el;
    }
  }
}
function gameElapsed(ev) {
  const per = ev.period || 1, clk = (ev.clock || 0) / 60;
  return per <= 4 ? (per - 1) * 12 + (12 - clk) : 48 + (per - 5) * 5 + (5 - clk);
}

// Everything that moves the rest of the game for this player and stat: returns remaining mean and the reasons
function remaining(sport, stat, pg, ev, v, ctx) {
  const why = [], parts = Proj.SPORT[sport].parts[stat] || [stat];
  const N = ctx && ctx.pid ? norms(sport, ctx.pid) : null, bx = ctx && ctx.bx, team = ctx && ctx.team;
  const opp = team === ev.home ? ev.away : ev.home;
  if (ev.state === "pre") return { rem: pg.proj, frac: 1, why, tl: "" };
  if (sport === "nba") {
    const per = ev.period || 1, clk = (ev.clock || 0) / 60, elapsed = gameElapsed(ev);
    const remGame = per <= 4 ? 48 - elapsed : clk;
    const expT = pg.expT || 28, m = v ? v.min || 0 : 0;
    let share = clamp(expT / 48, 0.05, 1);
    if (elapsed > 0 && v) { const w = elapsed / (elapsed + 16); share = clamp((1 - w) * share + w * (m / elapsed), 0, 1); }
    const margin = Math.abs((+ev.hs || 0) - (+ev.as || 0));
    const blow = (per >= 4 && margin >= 18) || (per === 3 && margin >= 24);
    if (blow) { share *= expT >= 24 ? (per >= 4 ? 0.6 : 0.8) : 1.3; why.push(expT >= 24 ? "blowout: starters may sit" : "blowout: more bench minutes"); }
    else if (per >= 4 && margin <= 5 && expT >= 28) { share = Math.min(1, share * 1.08); why.push("close game: closers play more"); }
    if (v && v.pf >= 6) { share = 0; why.push("fouled out"); }
    else if (v && v.pf >= 5 && per <= 4) { share *= 0.8; why.push("5 fouls"); }
    else if (v && v.pf >= 4 && per <= 2) { share *= 0.9; why.push("early foul trouble"); }
    const idle = S.idle && ctx && v ? S.idle[ev.id + "|" + team + "|" + norm(ctx.name || "")] : 0;
    if (idle >= 12 && !blow && expT >= 20) { share *= 0.4; why.push(`no minutes in last ${Math.round(idle)} game-min (hurt or benched?)`); }
    const R = share * remGame;
    // game pace vs what these two teams usually play
    let paceF = 1;
    const played = (t) => (bx && bx[t] || []).filter((x) => (x.v.min || 0) > 0).length;
    if (bx && elapsed >= 4 && played(ev.home) >= 7 && played(ev.away) >= 7) {
      const P = teamPace(G.ProjUI.state.M.D), sumT = (t) => (bx[t] || []).reduce((s, x) => s + tsa(x.v) + (x.v.tov || 0), 0);
      const exp = ((P[ev.home] || 100) + (P[ev.away] || 100)) / 2, live = (sumT(ev.home) + sumT(ev.away)) / 2 / elapsed * 48;
      const w = elapsed / (elapsed + 20);
      paceF = clamp(1 + w * (live / exp - 1), 0.88, 1.12);
      if (Math.abs(paceF - 1) >= 0.03) why.push(`game pace ${pct(paceF)}`);
    }
    // his volume tonight vs his norm (shooting luck isn't carried forward: points follow shots, not makes)
    let use = 1;
    if (N && v && m > 0) {
      let num_ = 0, den = 0;
      for (const ps of parts) {
        const k = NBA_VOL[ps]; if (!k || !(N[k] > 0)) continue;
        const live = k === "tsa" ? tsa(v) : v[k] || 0, Pm = NBA_PRIOR[k];
        const adj = clamp((N[k] * Pm + live) / (N[k] * (Pm + m)), 0.6, 1.6), wt = N[ps] || 1;
        num_ += adj * wt; den += wt;
        if (Math.abs(adj - 1) >= 0.08) why.push({ tsa: "shot volume", fg3a: "3PA rate", reb: "rebound rate", ast: "assist rate", stl: "steal rate", blk: "block rate", tov: "turnover rate" }[k] + " " + pct(adj));
        if (k === "tsa" && tsa(v) >= 5 && N.ppsa > 0) {
          const eff = (v.pts || 0) / tsa(v) / N.ppsa;
          if (eff >= 1.3) why.push("shooting hot: expects normal shooting from here");
          else if (eff <= 0.7) why.push("shooting cold: expects normal shooting from here");
        }
      }
      if (den) use = num_ / den;
      // a teammate who usually plays big minutes left the game: more shots/touches to go around
      const gone = (bx && bx[team] || []).filter((x) => x.key !== norm(ctx.name || "") && (x.out || (x.v.pf || 0) >= 6) && (x.v.min || 0) >= 8).length;
      if (gone) { use *= 1 + 0.04 * gone; why.push(`${gone} teammate${gone > 1 ? "s" : ""} out of the game`); }
    }
    const rem = (pg.proj / expT) * R * paceF * use;
    return { rem, frac: clamp(R / expT, 0, 1.5), why, tl: `${m} min${v && v.pf >= 4 ? ` · ${v.pf} fouls` : ""}`, rateF: paceF * use };
  }
  // NFL
  const per = ev.period || 1, clk = (ev.clock || 0) / 60;
  const e = per <= 4 ? clamp(((per - 1) * 15 + (15 - clk)) / 60, 0, 1) : 1;
  const f = per <= 4 ? 1 - e : 0.12 * clamp(clk / 10, 0, 1);
  // game script from the live score
  let script = 1;
  const my = +(team === ev.home ? ev.hs : ev.as) || 0, them = +(team === ev.home ? ev.as : ev.hs) || 0, diff = my - them;
  if (e >= 0.35 && f > 0) {
    const passM = diff <= -17 ? 1.25 : diff <= -9 ? 1.13 : diff >= 17 ? 0.78 : diff >= 9 ? 0.88 : 1;
    const rushM = diff <= -17 ? 0.72 : diff <= -9 ? 0.87 : diff >= 17 ? 1.2 : diff >= 9 ? 1.1 : 1;
    const isPass = parts.every((p) => PASSY.has(p)), isRush = parts.every((p) => RUSHY.has(p));
    if (isPass && passM !== 1) { script = passM; why.push(`${diff < 0 ? "trailing" : "leading"} by ${Math.abs(diff)}: ${passM > 1 ? "more" : "less"} passing`); }
    if (isRush && rushM !== 1) { script = rushM; why.push(`${diff < 0 ? "trailing" : "leading"} by ${Math.abs(diff)}: ${rushM > 1 ? "more" : "less"} running`); }
  }
  // his involvement tonight vs normal
  let use = 1;
  if (N && v && e > 0.05) {
    let num_ = 0, den = 0;
    for (const ps of parts) {
      const k = NFL_VOL[ps]; if (!k || !(N[k] > 0.5)) continue;
      const live = v[k] || 0, adj = clamp((N[k] * 0.5 + live) / (N[k] * (0.5 + e)), 0.5, 1.8), wt = N[ps] || 1;
      num_ += adj * wt; den += wt;
      if (Math.abs(adj - 1) >= 0.1) why.push(`${live} ${{ tgt: "targets", car: "carries", att: "pass attempts" }[k]} vs ${f1(N[k] * e)} usual by now ${pct(adj)}`);
    }
    if (den) use = num_ / den;
  }
  return { rem: pg.proj * f * script * use, frac: f, why, tl: "", rateF: script * use };
}
// Chance this leg hits, given what has happened so far
function legChance(sport, leg, pg, ev, v, ctx) {
  const cur = v ? Proj.value(sport, v, leg.stat) : 0;
  if (ev.final || ev.state === "post") {
    const r = cur === leg.line ? "push" : (leg.side === "O" ? cur > leg.line : cur < leg.line) ? "hit" : "miss";
    return { cur, r, chance: r === "hit" ? 100 : r === "miss" ? 0 : null, final: true, mean: cur, why: [] };
  }
  const X = (ctx && ctx.X) || remaining(sport, leg.stat, pg, ev, v, ctx), frac = X.frac, cfg = pg.cfg || {};
  let rem = X.rem, pOver, push = 0;
  const longest = leg.stat === "lrec" || leg.stat === "lrush";
  if (longest) {
    const full = Proj.probs({ proj: pg.proj, sd: pg.sd, count: false, stat: leg.stat }, leg.line, cfg.disp || 1, cfg.skew).over;
    pOver = cur > leg.line ? 1 : 1 - Math.pow(1 - full, clamp(frac * (X.rateF || 1), 0, 1.5));
    rem = 0;
  } else if (cur > leg.line) pOver = 1;
  else if (frac <= 0.001) { pOver = 0; push = cur === leg.line ? 1 : 0; }
  else {
    const p = Proj.probs({ proj: Math.max(rem, 0.01), sd: Math.max(0.5, pg.sd * Math.sqrt(clamp(frac, 0, 1.5))), count: pg.count, stat: leg.stat },
                         leg.line - cur, cfg.disp || 1, cfg.skew);
    pOver = p.over; push = p.push;
  }
  // Same calibration the pregame number uses, fading out as the game plays out
  const t = Proj.calibration(cfg, leg.stat, pg.count);
  const tl = 1 - (1 - t) * clamp(frac, 0, 1);
  const under = Math.max(0, 1 - pOver - push), dec = pOver + under || 1;
  const po = pOver >= 1 ? 1 : pOver <= 0 && under > 0 ? 0 : 0.5 + tl * (pOver / dec - 0.5);
  return { cur, chance: 100 * (leg.side === "O" ? po : 1 - po), mean: cur + rem, tl: X.tl, why: X.why, final: false };
}
// P(all legs hit) and P(at most one miss)
function entryOdds(ps) {
  let d = [1];
  for (const p of ps) { const n = new Array(d.length + 1).fill(0); d.forEach((x, k) => { n[k] += x * p; n[k + 1] += x * (1 - p); }); d = n; }
  return { all: 100 * d[0], oneMiss: 100 * (d[0] + (d[1] || 0)) };
}

function legOdds(legs) {
  const live = legs.filter((L) => !L.dnp && !L.noGame && L.done !== "push");
  const p = (x) => (x.done === "hit" ? 1 : x.done === "miss" ? 0 : (x.chance ?? 50) / 100);
  return { now: entryOdds(live.map(p)), pre: entryOdds(live.map((L) => L.pre != null ? L.pre / 100 : p(L))) };
}
// Both sports on one page (picks.html): one view; an NBA+NFL entry (e._mix) is put back together from its two halves
function mergeViews(views) {
  const V = { multi: true, sport: views[0].sport, sports: views.map((v) => v.sport), entries: [], events: [], boxes: {}, liveEvents: [],
              anyLive: false, soon: false, allDone: true };
  const byId = new Map();
  for (const v of views) {
    v.entries.forEach((x) => x.legs.forEach((L) => (L.sport = v.sport)));
    v.events.forEach((ev) => (ev.sport = v.sport));
    Object.assign(V.boxes, v.boxes); V.events.push(...v.events); V.liveEvents.push(...v.liveEvents);
    V.anyLive = V.anyLive || v.anyLive; V.soon = V.soon || v.soon; V.allDone = V.allDone && v.allDone;
    for (const x of v.entries) {
      const k = x.e._mix ? "mix" + x.e.id : v.sport + x.e.id, y = byId.get(k);
      if (!y) byId.set(k, { ...x, legs: x.legs.slice() });
      else { y.legs.push(...x.legs); y.anyLive = y.anyLive || x.anyLive; Object.assign(y, legOdds(y.legs)); }
    }
  }
  V.entries = [...byId.values()].sort((a, b) => String(b.e.date).localeCompare(String(a.e.date)));
  return V;
}

/* ---------- gather ---------- */
async function gather(hooks) {
  const sport = hooks.sport, D = hooks.D, today = ymd(new Date());
  const minDate = ymd(new Date(Date.now() - (sport === "nfl" ? 7 : 1) * 864e5));
  const maxDate = ymd(new Date(Date.now() + (sport === "nfl" ? 7 : 1) * 864e5));
  const entries = (hooks.liveEntries ? hooks.liveEntries() : []).filter((e) => e.date >= minDate && e.date <= maxDate);
  const urls = sport === "nfl" ? [ESPN + PATH.nfl + "/scoreboard"]
    : [...new Set([today, ...entries.map((e) => e.date)])].map((d) => ESPN + PATH.nba + "/scoreboard?dates=" + d.replace(/-/g, ""));
  const events = [];
  for (const u of urls) { const j = await getJSON(u, 25000); for (const ev of j.events || []) events.push({ ...parseEvent(sport, ev), day: u.split("dates=")[1] || "" }); }
  const evFor = (e, team) => events.filter((x) => (x.home === team || x.away === team) && (sport === "nfl" || x.day === e.date.replace(/-/g, "")))
    .sort((a, b) => Math.abs(new Date(a.date) - new Date(e.date + "T18:00:00")) - Math.abs(new Date(b.date) - new Date(e.date + "T18:00:00")))[0];
  const needBox = new Map();
  for (const e of entries) for (const l of e.legs) if (l.r === "pending") { const ev = evFor(e, l.t); if (ev && ev.state !== "pre") needBox.set(ev.id, ev); }
  for (const ev of events) if (ev.state === "in") needBox.set(ev.id, ev);
  const boxes = {};
  await Promise.all([...needBox.values()].map(async (ev) => {
    try { boxes[ev.id] = parseBox(sport, await getJSON(ESPN + PATH[sport] + "/summary?event=" + ev.id, ev.final ? 600000 : 25000)); } catch (err) { boxes[ev.id] = null; }
  }));
  trackIdle(sport, events, boxes);
  const out = [];
  for (const e of entries) {
    const legs = [];
    for (const l of e.legs) {
      const ev = evFor(e, l.t);
      const L = { leg: l, ev, label: hooks.label(l.stat) };
      if (l.r !== "pending") { L.done = l.r; L.cur = l.v; legs.push(L); continue; }
      const pg = G.ProjUI.pregame(hooks, l.pid, l.stat, l.line)
        || { proj: l.line, sd: Math.max(1, l.line * 0.45), count: Proj.SPORT[sport].count.has(l.stat), expT: null, cfg: {} };
      L.pg = pg;
      if (!ev) { L.noGame = true; legs.push(L); continue; }
      const pre = legChance(sport, l, pg, { state: "pre" }, null, null);
      L.pre = pre.chance;
      let v = null;
      if (ev.state !== "pre") {
        const bx = boxes[ev.id];
        const P = bx ? findPlayer(bx[l.t], l.n) : null;
        if (P && P.dnp) { L.dnp = true; legs.push(L); continue; }
        if (P) v = P.v;
        else if (bx && (ev.final || ev.state === "post")) { L.dnp = true; legs.push(L); continue; }
        else if (!bx) { L.nobox = true; }
      }
      Object.assign(L, legChance(sport, l, pg, ev, v, { pid: l.pid, team: l.t, name: l.n, bx: boxes[ev.id] }));
      if (L.r) L.done = L.r;
      legs.push(L);
    }
    out.push({ e, legs, ...legOdds(legs), anyLive: legs.some((L) => L.ev && L.ev.state === "in") });
  }
  return { sport, entries: out, events, boxes, liveEvents: events.filter((x) => x.state === "in"), anyLive: out.some((x) => x.anyLive),
           soon: events.some((x) => x.state === "pre" && new Date(x.date) - Date.now() < 3600e3), allDone: out.every((x) => x.legs.every((L) => L.done || L.dnp || L.noGame)) };
}

/* ---------- render ---------- */
function css() {
  if (document.getElementById("live-css")) return;
  const s = document.createElement("style"); s.id = "live-css";
  s.textContent = `.tab.has-live::after{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--under,#e5484d);margin-left:6px;vertical-align:middle;animation:lvp 1.6s ease-in-out infinite}
  .lvdot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--under,#e5484d);margin-right:6px;vertical-align:middle;animation:lvp 1.6s ease-in-out infinite}
  @keyframes lvp{0%,100%{opacity:1}50%{opacity:.35}}
  .lv-entry{border-top:1px solid var(--line,#2a2f3a);padding:10px 0 4px}.lv-entry:first-of-type{border-top:0}
  .lv-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:4px}
  .lv-odds{font-size:13px}.lv-odds b{font-size:16px}
  .lv-leg{display:grid;grid-template-columns:1fr auto;gap:2px 10px;padding:6px 0;border-top:1px dashed var(--line,#2a2f3a)}
  .lv-leg:first-of-type{border-top:0}.lv-pct{font-weight:700;font-size:16px;text-align:right}
  .lv-sub{font-size:12px;color:var(--muted,#8b93a7)}.lv-bar{height:4px;border-radius:3px;background:var(--line,#2a2f3a);grid-column:1/-1;overflow:hidden}
  .lv-bar i{display:block;height:100%;background:var(--accent,#f5a524)}
  .lv-in{width:84px;padding:6px 8px;border-radius:8px;font-weight:700;text-align:right}.lv-v{font-size:13px}.lv-why{color:var(--accent,#f5a524)}`;
  document.head.appendChild(s);
}
function gameLabel(sport, ev) {
  if (!ev) return "";
  const sc = ev.state === "pre" ? "" : ` ${ev.as}–${ev.hs}`;
  if (ev.state === "pre") return `${ev.away} @ ${ev.home} · ${new Date(ev.date).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return `${ev.away} @ ${ev.home}${sc} · ${ev.final ? "Final" : ev.detail}`;
}
function legHtml(sport, L) {
  const l = L.leg, side = l.side === "O" ? "O" : "U";
  const head = `${esc(l.n)} <span class="muted">${esc(l.t)}</span> · ${esc(L.label)} ${side} ${l.line}`;
  let right, sub;
  if (L.done === "hit" || L.done === "miss" || L.done === "push") {
    right = `<span class="badge ${L.done === "hit" ? "s-Probable" : L.done === "miss" ? "s-Out" : ""}">${L.cur ?? ""} · ${L.done[0].toUpperCase() + L.done.slice(1)}</span>`;
    sub = gameLabel(sport, L.ev);
  } else if (L.dnp) { right = `<span class="badge">Not playing</span>`; sub = gameLabel(sport, L.ev) + " · usually voided"; }
  else if (L.noGame) { right = `<span class="muted">—</span>`; sub = "No game found for this pick"; }
  else {
    right = `<span class="lv-pct ${colorPct(L.chance)}">${pc(L.chance)}</span>`;
    const lg = l.stat === "lrec" || l.stat === "lrush";
    const st = L.ev.state === "pre" ? (lg ? "pregame" : `pregame · proj ${f1(L.mean)}`)
      : lg ? `longest so far <b>${L.cur || 0}</b>${L.nobox ? " · box score loading" : ""}`
      : `now <b>${f1(L.cur).replace(/\.0$/, "")}</b> · on pace for ${f1(L.mean)}${L.tl ? " · " + L.tl : ""}${L.nobox ? " · box score loading" : ""}`;
    const why = (L.why || []).length ? `<br><span class="lv-why">${L.why.map(esc).join(" · ")}</span>` : "";
    sub = `${st}${why}<br>${gameLabel(sport, L.ev)}${L.pre != null && L.ev.state !== "pre" ? ` · pregame ${pc(L.pre)}` : ""}`;
    if (L.ev.state !== "pre") {
      const prog = clamp((L.cur || 0) / Math.max(l.line, 0.5), 0, 1);
      sub += `</div><div class="lv-bar"><i style="width:${(100 * prog).toFixed(0)}%${l.side === "U" ? ";background:var(--under,#e5484d)" : ""}"></i>`;
    }
  }
  return `<div class="lv-leg"><div>${head}</div><div style="text-align:right">${right}</div><div class="lv-sub" style="grid-column:1/-1">${sub}</div></div>`;
}
function entriesHtml(V) {
  const money = (x) => "$" + (+x || 0).toFixed(2).replace(/\.00$/, "");
  return V.entries.map((x) => {
    const n = x.legs.filter((L) => !L.dnp && !L.noGame && L.done !== "push").length, flex = x.e.type === "Flex" && n >= 3;
    const odds = n ? `All hit <b class="${colorPct(x.now.all)}">${pc(x.now.all)}</b>${flex ? ` · ${n - 1}+ of ${n} <b class="${colorPct(x.now.oneMiss)}">${pc(x.now.oneMiss)}</b>` : ""}
      <span class="muted">(pregame ${pc(x.pre.all)})</span>` : '<span class="muted">Waiting for game info</span>';
    return `<div class="lv-entry"><div class="lv-head"><b>${x.legs.length}-pick ${esc(x.e.type)} · ${money(x.e.stake)}</b>
      <span class="lv-odds">${odds}</span></div>
      ${x.legs.map((L) => legHtml(L.sport || V.sport, L)).join("")}</div>`;
  }).join("");
}

/* ---------- live pick finder: every player in a live game, for one stat ---------- */
const LKEY = "npl_live_lines_v1";
function readLive() { try { return JSON.parse(localStorage.getItem(LKEY) || "{}"); } catch (e) { return {}; } }
function writeLive(evId, k, v) {
  const all = readLive(), m = all[evId] || (all[evId] = {});
  if (v === "" || v == null || isNaN(+v)) delete m[k]; else m[k] = +v;
  const ks = Object.keys(all); while (ks.length > 40) delete all[ks.shift()];
  try { localStorage.setItem(LKEY, JSON.stringify(all)); } catch (e) {}
}
// Our player id for an ESPN box-score name
function pidFor(D, team, name) {
  const k = norm(name);
  if (!S.idx || S.idxD !== D) {
    S.idx = {}; S.idxD = D;
    for (const [pid, p] of Object.entries(D.players)) (S.idx[p.t + "|" + norm(p.n)] = pid);
  }
  if (S.idx[team + "|" + k]) return S.idx[team + "|" + k];
  const parts = k.split(" "), last = parts[parts.length - 1];
  const c = Object.entries(D.players).filter(([, p]) => p.t === team && norm(p.n).split(" ").pop() === last && norm(p.n)[0] === k[0]);
  return c.length === 1 ? c[0][0] : null;
}
function finderRows(hooks, ev, stat) {
  const sport = hooks.sport, D = hooks.D, bx = S.view.boxes[ev.id];
  if (!bx) return [];
  const rows = [], seen = new Set();
  const fields = Proj.SPORT[sport].parts[stat] || [stat];
  for (const team of [ev.away, ev.home]) {
    const list = (bx[team] || []).slice();
    if (sport === "nfl") for (const [pid, p] of Object.entries(D.players))       // starters with nothing yet
      if (p.t === team && p.dc && p.dc[1] === 1 && Proj.SPORT.nfl.byGrp[p.grp]?.includes(stat) && !findPlayer(list, p.n)) list.push({ name: p.n, key: norm(p.n), v: {}, ghost: true });
    for (const P of list) {
      if (P.dnp || seen.has(team + P.key)) continue;
      if (sport === "nba" && !(P.v.min > 0)) continue;
      if (sport === "nfl" && !P.ghost && !fields.some((f) => P.v[f] !== undefined)) continue;
      const pid = pidFor(D, team, P.name); if (!pid) continue;
      const pg = G.ProjUI.pregame(hooks, pid, stat, null); if (!pg) continue;
      seen.add(team + P.key);
      const ctx = { pid, team, name: P.name, bx };
      ctx.X = remaining(sport, stat, pg, ev, P.v, ctx);                                     // work it out once per player
      const base = legChance(sport, { stat, line: 0.5, side: "O" }, pg, ev, P.v, ctx);
      const over = (line) => legChance(sport, { stat, line, side: "O" }, pg, ev, P.v, ctx).chance;
      // 80%+ lines: highest over line and lowest under line that still hit 80%
      const start = Math.floor(base.cur) + 0.5, step = 1;
      let o80 = null, u80 = null;
      for (let L = start, i = 0; i < 400; L += step, i++) {
        const c = over(L);
        if (c >= 80) o80 = L;
        if (100 - c >= 80) { u80 = L; break; }
      }
      rows.push({ k: pid + "|" + stat, pid, n: P.name, t: team, v: P.v, pg, cur: base.cur, mean: base.mean, tl: base.tl, why: base.why, o80, u80, over });
    }
  }
  return rows.sort((a, b) => b.mean - a.mean);
}
function verdict(row, line) {
  if (line === "" || line == null || isNaN(+line)) return "";
  const o = row.over(+line), side = o >= 50 ? "Over" : "Under", c = o >= 50 ? o : 100 - o;
  const edge = row.mean - +line;
  return `<b class="${colorPct(c)}">${side} ${pc(c)}</b> <span class="muted">· on pace ${edge >= 0 ? "+" : ""}${f1(edge)} vs line</span>`;
}
function paintFinder() {
  const F = document.getElementById("lvfind"), V = S.view, hk = S.hooksFn && S.hooksFn();
  if (!F || !hk) return;
  const evs = (V && V.liveEvents) || [];
  if (!evs.length) { F.innerHTML = ""; return; }
  const pickHooks = (ev) => Array.isArray(hk) ? hk.find((h) => h.sport === ev.sport) || hk[0] : hk;
  const a = document.activeElement;
  if (a && F.contains(a) && a.tagName === "INPUT") { S.findDirty = true; return; }   // don't redraw under your thumb
  S.findDirty = false;
  if (!evs.find((x) => x.id === S.fGame)) S.fGame = evs[0].id;
  const hooks = pickHooks(evs.find((x) => x.id === S.fGame));
  const stats = (hooks.pickStats || []).filter((k) => Proj.SPORT[hooks.sport].labels[k]);
  if (!stats.includes(S.fStat)) S.fStat = hooks.sport === "nba" ? "pts" : "recyd";
  const ev = evs.find((x) => x.id === S.fGame);
  let rows = [];
  try { rows = finderRows(hooks, ev, S.fStat); } catch (e) { console.error(e); }
  S.rows = Object.fromEntries(rows.map((r) => [r.k, r]));
  const saved = readLive()[ev.id] || {};
  const shown = S.fAll ? rows : rows.slice(0, 10);
  const lab = hooks.label;
  F.innerHTML = `<div class="lv-entry"><div class="lv-head"><b>Live pick finder</b><span class="muted" style="font-size:12px">${esc(gameLabel(hooks.sport, ev))}</span></div>
    <div class="chips" style="padding:2px 0 6px">${evs.map((x) => `<button class="chip ${x.id === ev.id ? "on" : ""}" data-lvg="${x.id}">${esc(x.away)} @ ${esc(x.home)}</button>`).join("")}</div>
    <select id="lvstat" style="width:100%">${stats.map((k) => `<option value="${k}" ${k === S.fStat ? "selected" : ""}>${esc(lab(k))}</option>`).join("")}</select>
    <div class="muted" style="font-size:12px;margin:6px 0 2px">Type the live line from your app to see the chance. <b>80%</b> shows how far a line can go and still be 80%+ for the over or the under.</div>
    ${shown.map((r) => `<div class="lv-leg" data-k="${r.k}">
      <div>${esc(r.n)} <span class="muted">${esc(r.t)}</span></div>
      <div style="text-align:right"><input class="lv-in" type="number" inputmode="decimal" step="0.5" placeholder="Line" value="${saved[r.k] ?? ""}" aria-label="Live line"></div>
      <div class="lv-sub" style="grid-column:1/-1">now <b>${f1(r.cur).replace(/\.0$/, "")}</b> · on pace for ${f1(r.mean)}${r.tl ? " · " + esc(r.tl) : ""}${r.pg.locked ? "" : ""}
        ${(r.why || []).length ? `<br><span class="lv-why">${r.why.map(esc).join(" · ")}</span>` : ""}
        <br>80%: ${r.o80 != null ? `Over up to <b class="over">${r.o80}</b>` : "no over"} · ${r.u80 != null ? `Under from <b class="under">${r.u80}</b>` : "no under"}</div>
      <div class="lv-v" style="grid-column:1/-1">${verdict(r, saved[r.k])}</div></div>`).join("") || '<div class="muted">Box score not posted yet.</div>'}
    ${rows.length > 10 ? `<button class="chip" id="lvall" style="margin-top:6px">${S.fAll ? "Show top 10" : `Show all ${rows.length}`}</button>` : ""}
  </div>`;
  F.querySelectorAll("[data-lvg]").forEach((b) => b.onclick = () => { S.fGame = b.dataset.lvg; paintFinder(); });
  const sel = document.getElementById("lvstat"); if (sel) sel.onchange = () => { S.fStat = sel.value; paintFinder(); };
  const all = document.getElementById("lvall"); if (all) all.onclick = () => { S.fAll = !S.fAll; paintFinder(); };
  F.querySelectorAll(".lv-in").forEach((inp) => {
    const row = inp.closest("[data-k]"), k = row.dataset.k;
    const upd = () => { writeLive(ev.id, k, inp.value); const r = S.rows[k]; if (r) row.querySelector(".lv-v").innerHTML = verdict(r, inp.value); };
    inp.oninput = upd;
    inp.onkeydown = (e) => { if (e.key === "Enter") inp.blur(); };
    inp.onblur = () => { upd(); setTimeout(() => { if (S.findDirty && !F.contains(document.activeElement)) paintFinder(); }, 50); };
  });
}
function paint() {
  const box = document.getElementById("livecard");
  const tab = document.querySelector('.tab[data-v="picks"]');
  const V = S.view;
  if (tab) tab.classList.toggle("has-live", !!(V && V.anyLive));
  if (!box) return;
  if (!V || (!V.entries.length && !(V.liveEvents || []).length)) { box.style.display = "none"; box.innerHTML = ""; return; }
  css();
  box.style.display = "";
  if (!document.getElementById("lvpicks")) {
    box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <div class="h2" style="margin:0"><span id="lvdotw"></span>Live</div>
        <button class="chip" id="lvref" style="flex:none">Refresh</button></div>
      <div class="muted" id="lvmeta" style="font-size:12px;margin:2px 0 6px"></div>
      <div id="lvpicks"></div><div id="lvfind"></div>
      <details><summary>How the live chance works</summary><div class="muted" style="font-size:12px;margin-top:6px">
        Starts from the pregame projection (your locked one if you entered the line: matchup, injuries, rest, home/away are already in it), then adds what's happened.
        ${(V.sports || [V.sport]).map((sp) => (V.multi ? `<b>${sp.toUpperCase()}:</b> ` : "") + (sp === "nba" ? `<b>Minutes left:</b> his usual minutes vs what he's played, foul trouble, blowouts (starters sit, bench plays more), close 4th quarters (closers play more), and a starter who stops checking in.
        <b>Rate:</b> live game pace vs these teams' normal; his shot attempts, 3PA, rebound and assist rates tonight vs his norm (more shots = more points ahead). Hot or cold shooting is not carried forward; he's expected to shoot his normal percentages the rest of the way. Teammates who foul out or get ejected leave more shots for him.`
        : `<b>Time left</b> from the game clock. <b>Usage:</b> his targets, carries or pass attempts tonight vs his norm. <b>Game script:</b> from the live score after the first quarter or so, trailing teams throw more, leading teams run more.`)).join("<br>")}
        Live numbers count more the longer the game goes. Orange notes under a pick show what moved it. Pregame calibration fades out as the game goes on. Box scores come from ESPN and can lag by a minute.</div></details>`;
    document.getElementById("lvref").onclick = () => { S.cache = {}; tick(true); };
  }
  const when = new Date(S.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const live = V.anyLive || (V.liveEvents || []).length;
  document.getElementById("lvdotw").innerHTML = live ? '<span class="lvdot"></span>' : "";
  document.getElementById("lvmeta").textContent = `Updated ${when}${live ? " · refreshes every 40 sec while games are on" : ""}${S.err ? " · live scores unavailable right now" : ""}`;
  document.getElementById("lvpicks").innerHTML = entriesHtml(V);
  paintFinder();
}
async function tick(force) {
  clearTimeout(S.timer);
  const hk = S.hooksFn && S.hooksFn(), list = (Array.isArray(hk) ? hk : [hk]).filter((h) => h && h.D);
  if (!list.length) { S.timer = setTimeout(tick, 5000); return; }
  if (document.visibilityState === "hidden" && !force) return;          // resumes when you come back
  if (S.busy) return;
  S.busy = true;
  let delay = 600000;
  try {
    const views = [];
    for (const h of list) views.push(await gather(h));          // one sport at a time (projections share one state)
    S.view = Array.isArray(hk) ? mergeViews(views) : views[0]; S.at = Date.now(); S.err = null;
    if (S.view) delay = (S.view.anyLive || S.view.liveEvents.length) ? 40000 : S.view.soon ? 120000 : S.view.allDone ? 1800000 : 600000;
  } catch (err) { console.warn("live:", err); S.err = String(err.message || err); delay = 90000; }
  S.busy = false;
  try { paint(); } catch (err) { console.error(err); }
  S.timer = setTimeout(tick, delay);
}
function start(hooksFn) {
  S.hooksFn = hooksFn;
  if (!S.started) {
    S.started = true;
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && Date.now() - S.at > 30000) tick(); });
  }
  tick();
}
// Called after My picks re-renders: redraw right away, refresh if stale
function render(hooks) {
  if (!S.hooksFn) S.hooksFn = () => hooks;
  paint();
  if (Date.now() - S.at > 30000) tick();
}
G.LiveUI = { start, render, paint, tick, _t: { parseBox, parseEvent, legChance, entryOdds, findPlayer, norm }, state: S };
})(typeof window !== "undefined" ? window : globalThis);

/* =====================================================================
   PlayersUI: the Players tab (both sports). Season stats with each player's
   rank. The page builds the rows; this draws the table, sorting, filters and
   ranks. Browser only.
   spec = {
     sport, groups: [{ id, label, pos: [chip ids], pool(row) -> bool,
       cols: [{ k, label, kind: "sum" | "rate" | "max", dec, pct, q(row) -> bool }], sort }],
     posChips: { id: [label, (row) -> bool] }, rows: [{ pid, n, t, grp, pos, gp, tg, tot: {}, rate: {}, label, today }],
     teams: [abbr], todayLabel, defaultMode: "pg" | "tot", minGP(row) -> bool, note, onOpen(pid) }
   ===================================================================== */
(function (G) {
"use strict";
if (typeof document === "undefined") return;
const ST = {};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function valueOf(row, col, mode) {
  if (col.kind === "rate") return row.rate[col.k] ?? null;
  if (col.kind === "max") return row.tot[col.k] ?? null;
  const t = row.tot[col.k];
  if (t == null) return null;
  return mode === "pg" && !col.total ? (row.gp ? t / row.gp : null) : t;
}
function text(v, col, mode) {
  if (v == null || !isFinite(v)) return "—";
  if (col.pct) return v.toFixed(1) + "%";
  const dec = col.dec ?? (col.kind === "sum" && mode === "pg" && !col.total ? 1 : 0);
  return v.toFixed(dec);
}
// competition ranking (1, 2, 2, 4); rank 1 = highest unless col.low
function rankMap(rows, col, mode) {
  const vals = rows.map((r) => [r.pid, valueOf(r, col, mode)]).filter(([, v]) => v != null && isFinite(v));
  vals.sort((a, b) => (col.low ? a[1] - b[1] : b[1] - a[1]));
  const out = {};
  let last = null, rank = 0;
  vals.forEach(([pid, v], i) => { if (v !== last) { rank = i + 1; last = v; } out[pid] = rank; });
  return out;
}

function render(box, spec) {
  const s = ST[spec.sport] || (ST[spec.sport] = { group: spec.groups[0].id, pos: "all", team: "", mode: spec.defaultMode || "pg",
    sort: null, dir: -1, shown: 50, allGP: false });
  const grp = spec.groups.find((g) => g.id === s.group) || spec.groups[0];
  if (!grp.pos.includes(s.pos)) s.pos = "all";
  const sortCol = grp.cols.find((c) => c.k === s.sort) || grp.cols.find((c) => c.k === grp.sort) || grp.cols[0];
  s.sort = sortCol.k;
  const posTest = s.pos === "all" ? () => true : spec.posChips[s.pos][1];
  // rank pool: everyone in this group at the chosen position, every team
  const pool = spec.rows.filter((r) => grp.pool(r) && posTest(r));
  const ranked = (col) => pool.filter((r) => (col.kind === "rate" ? !col.q || col.q(r) : s.mode === "tot" || col.total || spec.minGP(r)));
  const ranks = Object.fromEntries(grp.cols.map((c) => [c.k, c.norank ? {} : rankMap(ranked(c), c, s.mode)]));
  let rows = pool.filter((r) => !s.team || (s.team === "@today" ? r.today : r.t === s.team));
  if (!s.allGP) rows = rows.filter((r) => spec.minGP(r));
  const hiddenN = pool.filter((r) => !s.team || (s.team === "@today" ? r.today : r.t === s.team)).length - rows.length;
  rows.sort((a, b) => {
    const va = valueOf(a, sortCol, s.mode), vb = valueOf(b, sortCol, s.mode);
    const qa = sortCol.kind !== "rate" || !sortCol.q || sortCol.q(a), qb = sortCol.kind !== "rate" || !sortCol.q || sortCol.q(b);
    if (qa !== qb) return qa ? -1 : 1;                      // players below the minimum for a rate go last
    if (va == null) return vb == null ? 0 : 1; if (vb == null) return -1;
    return s.dir * (va - vb) || a.n.localeCompare(b.n);
  });
  const total = rows.length;
  rows = rows.slice(0, s.shown);

  const chip = (attr, val, label, on) => `<button class="chip ${on ? "on" : ""}" ${attr}="${esc(val)}">${label}</button>`;
  const rkCls = (r) => (r && r <= 10 ? "good" : "");
  box.innerHTML = `
    <div class="card small plcard">
      <div class="chips" style="padding:0 0 8px">${spec.groups.map((g) => chip("data-pg", g.id, g.label, g.id === grp.id)).join("")}</div>
      <div class="row plfilters">
        <select id="plpos" ${grp.pos.length < 2 ? 'style="display:none"' : ""}>${grp.pos.map((p) => `<option value="${p}" ${p === s.pos ? "selected" : ""}>${p === "all" ? "All pos." : spec.posChips[p][0] + "s"}</option>`).join("")}</select>
        <select id="plteam"><option value="">All teams</option><option value="@today" ${s.team === "@today" ? "selected" : ""}>${spec.todayLabel}</option>
          ${spec.teams.map((t) => `<option ${t === s.team ? "selected" : ""}>${t}</option>`).join("")}</select>
        <select id="plmode"><option value="pg" ${s.mode === "pg" ? "selected" : ""}>Per game</option><option value="tot" ${s.mode === "tot" ? "selected" : ""}>Totals</option></select>
      </div>
      <div class="plwrap"><table class="pltable">
        <tr><th class="plname">Player</th>${grp.cols.map((c) =>
          `<th data-sort="${c.k}" class="${c.k === sortCol.k ? "on" : ""}">${c.label}${c.k === sortCol.k ? (s.dir < 0 ? " ▼" : " ▲") : ""}</th>`).join("")}</tr>
        ${rows.map((r) => `<tr class="click" data-plpid="${esc(r.pid)}"><td class="plname">${r.label}</td>${grp.cols.map((c) => {
          const v = valueOf(r, c, s.mode), rk = ranks[c.k][r.pid];
          return `<td class="${c.k === sortCol.k ? "on" : ""}">${text(v, c, s.mode)}<div class="rk ${rkCls(rk)}">${rk ? "#" + rk : "&nbsp;"}</div></td>`;
        }).join("")}</tr>`).join("") || `<tr><td class="muted plname" colspan="${grp.cols.length + 1}">No players match.</td></tr>`}
      </table></div>
      ${total > rows.length ? `<button class="chip" id="plmore" style="margin-top:8px">Show more (${total - rows.length} left)</button>` : ""}
      <div class="muted" style="margin-top:8px">${s.allGP || !hiddenN ? "" : `${hiddenN} player${hiddenN === 1 ? "" : "s"} with few games hidden · `}<span class="link" id="plall">${s.allGP ? "Hide players with few games" : "Show everyone"}</span></div>
      <div class="muted" style="margin-top:6px">#rank among ${s.pos === "all" ? "all players in this list" : spec.posChips[s.pos][0] + "s"}, every team, this season (rank 1 = most${grp.cols.some((c) => c.low) ? ", or fewest where marked" : ""}). Green = top 10. Tap a column to sort, tap a player to open him. ${spec.note || ""}${grp.note ? " " + grp.note : ""}</div>
    </div>`;

  const redraw = () => render(box, spec);
  box.querySelectorAll("[data-pg]").forEach((b) => b.onclick = () => { s.group = b.dataset.pg; s.sort = null; s.dir = -1; s.shown = 50; redraw(); });
  box.querySelector("#plpos").onchange = (e) => { s.pos = e.target.value; s.shown = 50; redraw(); };
  box.querySelector("#plteam").onchange = (e) => { s.team = e.target.value; s.shown = 50; redraw(); };
  box.querySelector("#plmode").onchange = (e) => { s.mode = e.target.value; redraw(); };
  box.querySelectorAll("[data-sort]").forEach((th) => th.onclick = () => {
    const c = grp.cols.find((x) => x.k === th.dataset.sort);
    if (s.sort === c.k) s.dir = -s.dir; else { s.sort = c.k; s.dir = c.low ? 1 : -1; }
    redraw();
  });
  const more = box.querySelector("#plmore"); if (more) more.onclick = () => { s.shown += 50; redraw(); };
  box.querySelector("#plall").onclick = () => { s.allGP = !s.allGP; redraw(); };
  box.querySelectorAll("[data-plpid]").forEach((tr) => tr.onclick = () => spec.onOpen(tr.dataset.plpid));
}
/* EntryDraft: "+ Add to entry" on the sport pages' Projections tab collects legs here; the My picks page
   (takeEntryDraft in picks.html) fills its "Add an entry" form from it. Key has no "pick" in it on purpose,
   so PickStore never merges it. Legs older than 15 minutes are dropped by My picks. */
function draftGet() {
  let d = null; try { d = JSON.parse(localStorage.getItem("npl_entry_draft") || "null"); } catch (e) {}
  return d && Date.now() - d.t < 15 * 60e3 && Array.isArray(d.legs) ? d : { sport: "mix", t: Date.now(), legs: [] };
}
function draftAdd(sport, pid, stat, line, side) {
  const d = draftGet();
  d.legs = d.legs.filter((l) => !(l.sp === sport && l.pid === pid && l.stat === stat));
  if (d.legs.length >= 6) return { ok: false, n: d.legs.length };
  d.legs.push({ sp: sport, pid, stat, line, side }); d.t = Date.now(); d.sport = "mix";
  try { localStorage.setItem("npl_entry_draft", JSON.stringify(d)); } catch (e) {}
  return { ok: true, n: d.legs.length };
}
function draftClear() { try { localStorage.removeItem("npl_entry_draft"); } catch (e) {} }
G.EntryDraft = { get: draftGet, add: draftAdd, clear: draftClear };
G.PlayersUI = { render, _t: { valueOf, rankMap } };
})(typeof window !== "undefined" ? window : globalThis);
