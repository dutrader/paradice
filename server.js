// Paradice Dice Lab — servidor 24/7 (sem dependências).
// Roda o motor autônomo no servidor (não depende da aba aberta) e serve o painel.
//   PARADICE_TOKEN  (opcional) retoma sozinho após reinício
//   CONSENT_REAL=1  (opcional) autoriza operar moeda real quando houver vantagem validada
//   DATA_DIR        (opcional) pasta persistente (ex.: disco do Render) — sem ela, a memória some em redeploy
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const E = require("./engine.js");
const { POL, ARMS, CHANCES, tierOf, HOOK, STORE, ST, mkU, buildSwarm, Agent, settle, refreshEdge, evolve, genReady, selfTest, cachedTest,
        dice, fmt, clamp, W, wSE, ctxOf } = E;

const ENDPOINT = process.env.UPSTREAM || "https://api.paradice.in/api.php";
const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, "data");
const FILE = path.join(DATA, "state.json");
if (process.env.BET_INTERVAL_MS) POL.betInterval = +process.env.BET_INTERVAL_MS;   // intervalo entre o início de uma jogada e o da próxima
if (process.env.TRAIN_DELAY_MS) POL.trainDelay = +process.env.TRAIN_DELAY_MS;   // só para testes
if (process.env.RAKEBACK) POL.rakeback = +process.env.RAKEBACK / 100;   // % do seu nível (Platina 1 = 11)
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- persistência ---------- */
try { fs.mkdirSync(DATA, { recursive: true }); } catch (e) {}
let disk = {}; try { disk = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) {}
let dirty = false;
STORE.get = k => disk[k] ?? null;
STORE.set = (k, v) => { disk[k] = v; dirty = true; };
/* ---------- cópia da memória na nuvem (Supabase) — para hosts que apagam o disco, como o Render grátis ----------
   Liga sozinha se SUPABASE_URL e SUPABASE_SECRET_KEY existirem. O Bet Token nunca é enviado. */
const env = k => (process.env[k] || "").trim().replace(/^"|"$/g, "");
const CL = { url: env("SUPABASE_URL").replace(/\/+$/, "").replace(/\/rest\/v1$/, ""), key: env("SUPABASE_SECRET_KEY"),
  every: +process.env.CLOUD_SAVE_MS || 60000, ready: false, at: 0, err: "", busy: null, again: false };
CL.on = !!(CL.url && CL.key);
async function supa(query, opt = {}) {
  const h = { apikey: CL.key, "Content-Type": "application/json", ...opt.headers };
  if (CL.key.startsWith("eyJ")) h.Authorization = "Bearer " + CL.key;   // chave antiga (service_role) é um JWT; a nova vai só no apikey
  const r = await fetch(CL.url + "/rest/v1/paradice_memoria" + query, { ...opt, headers: h, signal: AbortSignal.timeout(15000) });
  const t = await r.text();
  if (!r.ok) {
    let j = {}; try { j = JSON.parse(t); } catch (e) {}
    if (j.code === "42501") throw new Error("sem permissão na tabela: confira se rodou o SQL inteiro e se a chave é a secreta (sb_secret_...)");
    if (j.code === "PGRST205" || j.code === "42P01") throw new Error("a tabela paradice_memoria não existe: rode o SQL no Supabase");
    if (r.status === 401) throw new Error("SUPABASE_SECRET_KEY incorreta");
    throw new Error(j.message || "HTTP " + r.status);
  }
  return t ? JSON.parse(t) : null;
}
const cloudSet = (id, data) => supa("?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ id, data }) });
const cloudGet = async id => (await supa("?select=data&id=eq." + id))?.[0]?.data ?? null;
function cloudSave() {
  if (!CL.on || !CL.ready) return Promise.resolve();   // nunca grava antes de ter lido: não sobrescreve memória boa com memória vazia
  if (CL.busy) { CL.again = true; return CL.busy; }
  return CL.busy = (async () => {
    do {
      CL.again = false;
      try { disk.savedAt = Date.now(); await cloudSet("state", zlib.gzipSync(JSON.stringify(disk)).toString("base64"));
        if (CL.err) log("memória na nuvem: voltou a salvar", "w"); CL.at = Date.now(); CL.err = ""; }
      catch (e) { if (!CL.err) log("memória na nuvem: não consegui salvar (" + e.message + "). Continuo tentando.", "l"); CL.err = e.message; }
    } while (CL.again);
    CL.busy = null;
  })();
}
async function cloudLoad() {
  while (CL.on && !CL.ready) {
    try {
      const v = await cloudGet("state");
      await cloudSet("check", "ok");   // confirma que também consegue gravar, antes de começar
      if (v) {
        const d = JSON.parse(zlib.gunzipSync(Buffer.from(v, "base64")).toString());
        if ((d.savedAt || 0) >= (disk.savedAt || 0)) disk = d;
        log(`memória recuperada da nuvem: ${disk.U ? disk.U.bets : 0} rolls`, "w");
      } else log("memória na nuvem conectada (ainda vazia, começa a salvar agora)", "w");
      CL.ready = true; CL.err = "";
      B.stat = disk.stat || {}; B.tu = disk.tu || {}; B.gap = disk.gap || POL.betInterval;
    } catch (e) {
      CL.err = e.message; B.status = "aguardando a memória na nuvem: " + e.message; log(B.status, "l");
      await sleep(10000);
    }
  }
}
if (CL.on) setInterval(() => { if (B.running) { persist(); cloudSave(); } }, CL.every);
let READY = false;
function persist() {
  if (CL.on && !CL.ready) return;
  if (B.U) disk.U = B.U;
  disk.gap = B.gap; disk.stat = B.stat; disk.tu = B.tu; disk.v = E.VER;
  if (B.phase === "trade") disk.trade = { cur: B.tradeCur, start: B.tradeStart, peak: B.tradePeak };
  try { fs.writeFileSync(FILE + ".tmp", JSON.stringify(disk)); fs.renameSync(FILE + ".tmp", FILE); dirty = false; } catch (e) { console.error("persist:", e.message); }
}
setInterval(() => { if (dirty || B.running) persist(); }, 30000);
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, async () => { persist(); await Promise.race([cloudSave(), sleep(8000)]); process.exit(0); });

/* ---------- nunca morrer ---------- */
process.on("uncaughtException", e => { console.error("uncaughtException:", e && e.stack || e); try { HOOK.log("erro interno: " + (e && e.message), "l"); } catch (_) {} });
process.on("unhandledRejection", e => { console.error("unhandledRejection:", e && e.stack || e); try { HOOK.log("erro interno: " + (e && e.message || e), "l"); } catch (_) {} });

/* ---------- log ---------- */
const LOG = [];
HOOK.log = (m, c) => { LOG.unshift({ t: Date.now(), m, c: c || "" }); if (LOG.length > 200) LOG.pop(); };
const log = (m, c) => HOOK.log(m, c);

/* ---------- estado do robô ---------- */
const B = { token: "", consent: false, running: false, phase: "idle", status: "aguardando o Bet Token", login: "",
  wallets: {}, walletsAt: 0, tradeCur: null, tradeStart: 0, tradePeak: 0, loopId: 0, beat: 0, fails: 0, delay: POL.trainDelay,
  lat: null, gap: disk.gap || POL.betInterval, clean: 0, U: null, stat: disk.stat || {}, rr: 0, startedAt: 0, trainCur: null, cool: {}, win: [], tu: disk.tu || {} };
const stat = c => (B.stat[c] = B.stat[c] || { bets: 0, wagered: 0, pnl: 0 });

function loadU() {
  const o = disk.U;
  if (o && o.agents && o.agents.length) {
    const U = Object.assign(mkU("live"), o); U.agents = o.agents.map(Agent.from); U.live = true;
    if (o.fit !== 2) {   // memória da versão anterior: mantém rolls, z e genomas; zera notas e cadernos (critério antigo) e o EV (conta antiga arredondava)
      for (const a of U.agents) { a.rs = W(); a.book = {}; a.run = null; }
      U.fit = 2; U.lastBest = -1; U.meta = null; U.ev = null; U.ret = W(); U.ctl = W(); U.diff = W(); B.stat = {};
      log(`memória atualizada para o novo aprendizado: ${U.bets} rolls mantidos`, "w");
    }
    if (o.evo !== 2) {   // memória com gerações curtas: mantém tudo o que foi aprendido, recalibra só o ritmo da evolução
      U.evo = 2; U.meta = null; U.hp = { selRate: POL.selRate, mutBase: POL.mutBase, genEvery: POL.genEvery }; U.mutMul = 1; U.lastBest = -1;
      for (const a of U.agents) a.since = 0;
      log(`evolução recalibrada: ${POL.genEvery} lances por geração`, "w");
    }
    if (!o.pct) {   // metade dos agentes começa a testar progressões percentuais já
      U.pct = 1; U.agents.forEach((a, i) => { if (i % 2) a.g.rule = "percentual"; });
    }
    return U;
  }
  const U = mkU("live"); U.live = true; U.pct = 1; buildSwarm(U); return U;
}

/* ---------- API ---------- */
class ApiError extends Error { constructor(kind, msg, status) { super(msg); this.kind = kind; this.status = status; } }
function classify(msg, status) {
  if (status === 401 || status === 403 || /token|unauthor|authenticat|forbidden|permission|expired/i.test(msg)) return "auth";
  if (/insufficient|not enough|balance|funds/i.test(msg)) return "funds";
  if (status === 429 || /rate|too many|throttl|slow.?down/i.test(msg)) return "rate";
  if (/min(imum)?\b|too (low|small)|amount|bet.*(low|small)/i.test(msg)) return "amount";
  return "transient";
}
async function gqlRaw(query, variables) {
  const t0 = Date.now(); let res, txt;
  try {
    res = await fetch(ENDPOINT, { method: "POST", signal: AbortSignal.timeout(20000),
      headers: { "Content-Type": "application/json", "Accept": "application/json", "Accept-Language": "EN", "X-Access-Token": B.token },
      body: JSON.stringify({ query, variables }) });
    txt = await res.text();
  } catch (e) { throw new ApiError("transient", e.name === "TimeoutError" ? "tempo esgotado (20s)" : "rede: " + e.message); }
  B.lat = Date.now() - t0;
  let json; try { json = JSON.parse(txt); } catch { throw new ApiError("transient", "resposta não-JSON (HTTP " + res.status + ")", res.status); }
  return { json, res };
}
function errOf(json, res) {
  if (json.errors?.length) { const m = json.errors[0].message || "erro GraphQL"; const e = new ApiError(classify(m, res.status), m, res.status); e.gql = true; return e; }
  if (!res.ok) return new ApiError(classify("", res.status), "HTTP " + res.status, res.status);
  return null;
}
async function gql(query, variables) {
  const { json, res } = await gqlRaw(query, variables);
  const e = errOf(json, res); if (e) throw e;
  return json.data;
}
const Q_ME = `query{me{id login wallets{currency balance}}}`;
const M_ROLL = `mutation rollDice($number:Float!,$betAmount:Float!,$side:RollSideEnum!,$currency:CurrencyEnum!){
  rollDice(number:$number,betAmount:$betAmount,side:$side,currency:$currency){
    id roll number rollSide win betAmount winAmount multiplier chance game user{id login wallets{currency balance}}}}`;
/* ---------- descobrir os comandos de seed da própria API (somente leitura: introspecção GraphQL) ---------- */
const typeName = t => !t ? "?" : t.kind === "NON_NULL" ? typeName(t.ofType) + "!" : t.kind === "LIST" ? "[" + typeName(t.ofType) + "]" : t.name;
const bare = t => t && (t.name || bare(t.ofType));
async function discoverSeeds() {
  const T = "kind name ofType{kind name ofType{kind name ofType{kind name}}}";
  try {
    const d = await gql(`query{__schema{queryType{name} mutationType{name} types{name fields{name args{name type{${T}}} type{${T}}}}}}`);
    const sc = d.__schema, by = new Map(sc.types.map(t => [t.name, t])), out = [], seen = new Set(), rx = /seed|nonce|fair/i;
    for (const t of sc.types) {
      if (t.name.startsWith("__")) continue;
      const root = t.name === sc.queryType?.name ? "query" : t.name === sc.mutationType?.name ? "mutation" : t.name;
      for (const f of t.fields || []) {
        if (!rx.test(f.name) && !rx.test(bare(f.type) || "")) continue;
        out.push(`${root}.${f.name}(${(f.args || []).map(a => a.name + ": " + typeName(a.type)).join(", ")}): ${typeName(f.type)}`);
        const r = bare(f.type);
        if (rx.test(r || "") && !seen.has(r)) { seen.add(r); out.push(`  ${r} { ${(by.get(r)?.fields || []).map(x => x.name).join(" ")} }`); }
      }
    }
    B.seedApi = out.length ? out.slice(0, 60) : ["a API não lista nenhum comando de seed"];
  } catch (e) { B.seedApi = ["a API não permitiu a consulta: " + e.message]; }
  log("API de seeds: " + B.seedApi.length + " linha(s) encontradas (veja no painel)", "w");
}
async function refreshWallets() {
  const d = await gql(Q_ME);
  if (!d?.me) throw new ApiError("auth", "a API respondeu sem os dados da conta (token inválido/expirado/sem permissão)");
  B.login = d.me.login; B.wallets = {};
  for (const w of d.me.wallets || []) B.wallets[String(w.currency).toUpperCase()] = +w.balance;
  B.walletsAt = Date.now();
}
function parseBet(U, b, cur) {
  const w = b.user?.wallets?.find(w => String(w.currency).toUpperCase() === cur); if (w) B.wallets[cur] = +w.balance;
  const mult = +b.multiplier, bet = +b.betAmount, chance = dice.chance(+b.number, b.rollSide), f = mult * chance;
  if (Number.isFinite(f) && f > 50 && f < 150) { U.obsN++; U.obsFactor = U.obsFactor == null ? f : U.obsFactor * .95 + f * .05; }
  const win = !!b.win;
  return { roll: +b.roll, target: +b.number, side: b.rollSide, win, bet, mult, profit: win ? bet * (mult - 1) : -bet };   // sem arredondar: com aposta de 1e-8, arredondar zerava os ganhos de multiplicador baixo
}
async function liveBet(U, amt, arm, cur) {
  const d = await gql(M_ROLL, { number: +arm.target.toFixed(2), betAmount: +amt.toFixed(8), side: arm.side, currency: cur });
  const b = d?.rollDice; if (!b) throw new ApiError("transient", "resposta sem rollDice");
  return parseBet(U, b, cur);
}
/* ---------- política 24/7: TREINO (PRDC, para sempre) ⇄ OPERAÇÃO (moeda real, só com vantagem validada) ---------- */
const minBetOf = (U, cur) => U.minBets[cur] || 1e-8;
function realWallet() {
  return POL.currencyPrio.filter(c => c !== POL.trainCur).map(c => ({ cur: c, bal: B.wallets[c] || 0 })).find(w => w.bal >= POL.dust);
}
// Moeda de treino: somente PRDC. Sem saldo de PRDC o robô aguarda e reverifica a cada 1 min.
function tuitionLeft(cur) {
  const bal = B.wallets[cur] || 0, now = Date.now(); let t = B.tu[cur];
  if (!t || now - t.at > 864e5) t = B.tu[cur] = { at: now, start: bal };
  return t.start * POL.tuitionFrac - Math.max(0, t.start - bal);
}
function pickTrainCur() {
  const now = Date.now(), U = B.U, ok = (cur, real) => (B.cool[cur] || 0) <= now && (B.wallets[cur] || 0) > 0
    && minBetOf(U, cur) <= (B.wallets[cur] || 0) * .2 && (!real || ((B.wallets[cur] || 0) >= POL.dust && tuitionLeft(cur) > minBetOf(U, cur) * 5));
  if (ok(POL.trainCur, false)) return POL.trainCur;
  return null;   // treino é só em PRDC; outras moedas só na operação, depois da validação
}
function testOk() { const t = ST.result || cachedTest(); return !!(t && t.pass); }
function exitTrade(reason) {
  const U = B.U;
  log(`■ operação em ${B.tradeCur} encerrada: ${reason}. Voltando ao treino em ${POL.trainCur} (nova tentativa só após ${POL.cooldownMs / 36e5} h).`, "i");
  U.cand = null; B.plan = null; U.noTradeUntil = Date.now() + POL.cooldownMs; U.nextCandAt = U.bets + POL.candGapBets;
  B.phase = "train"; B.tradeCur = null; delete disk.trade; persist(); cloudSave();
}
function decidePhase() {
  const U = B.U, now = Date.now();
  if (B.phase === "trade") return;
  // 1) candidato a vantagem: aparece quando a evidência geral cruza o limiar...
  const dgn = E.diagStats(U), thr = dgn.flag ? 3.0 : POL.zEdge;
  if (!U.cand && U.edge.z >= thr && U.bets >= U.nextCandAt) {
    U.cand = { arm: U.edge.arm, ctx: U.edge.ctx, w: W(), at: U.bets };
    log(`candidato a vantagem${dgn.flag ? " (diagnóstico de sequência em alerta)" : ""}: ${E.armLabel(U.edge)} (z=${fmt(U.edge.z, 2)}). Validando em rolls NOVOS (${POL.validateN}).`, "i");
  }
  // 2) ...e só vira operação se se confirmar fora da amostra
  if (U.cand && U.cand.w.n >= POL.validateN) {
    const se = wSE(U.cand.w), z = U.cand.w.mean / se;
    if (z >= POL.validateZ && U.cand.w.mean > 0) {
      log(`vantagem VALIDADA fora da amostra: ${E.armLabel({ arm: U.cand.arm, ctx: U.cand.ctx })} z=${fmt(z, 2)}`, "w");
      const w = realWallet();
      if (B.consent && testOk() && now >= U.noTradeUntil && w) {
        const old = disk.trade && disk.trade.cur === w.cur ? disk.trade : null;   // operação interrompida por reinício: mantém o stop-loss original
        B.phase = "trade"; B.tradeCur = w.cur; B.tradeStart = old ? old.start : w.bal; B.tradePeak = old ? old.peak : 0; persist(); cloudSave();   // o saldo inicial do stop-loss vai para a nuvem na hora
        log(`▶ operando ${w.cur} (saldo ${w.bal}) com stop-loss de ${POL.lossBudget * 100}% sobre o saldo inicial de ${B.tradeStart}`, "w"); return;
      }
      log("validada, mas operar moeda real não está liberado (consentimento, autoteste, cooldown ou saldo). Segue treinando.", "i");
    } else log(`candidato REFUTADO em rolls novos (z=${fmt(z, 2)}): era ruído. Segue treinando.`, "i");
    U.cand = null; U.nextCandAt = U.bets + POL.candGapBets;
  }
  B.trainCur = pickTrainCur();
  B.phase = B.trainCur ? "train" : "wait";
}
async function bump(U, e, cur, lastAmt) {
  B.amountFix = (B.amountFix || 0) + 1;
  if (B.amountFix > 40) throw new ApiError("fatal", "não consegui descobrir a aposta mínima de " + cur + ": " + e.message);
  const bal = B.wallets[cur] || 1;
  const nums = (e.message.match(/\d+(?:\.\d+)?(?:e-?\d+)?/gi) || []).map(Number).filter(n => n > lastAmt && n < bal * .5);
  U.minBets[cur] = nums.length ? Math.max(...nums) : Math.max(minBetOf(U, cur) * 4, lastAmt * 4);
  log(`aposta mínima de ${cur} ajustada para ${U.minBets[cur]} (${e.message})`, "i");
}
function note(n) { const t = Date.now(); B.win.push([t, n]); while (B.win.length && t - B.win[0][0] > 30000) B.win.shift(); }
function rate() { if (!B.win.length) return 0; const span = Math.max(3000, Date.now() - B.win[0][0]); return B.win.reduce((s, x) => s + x[1], 0) / (span / 1000); }
async function trainStep() {
  const U = B.U, cur = B.trainCur, alive = U.agents.filter(a => !a.dead);
  if (!alive.length) { evolve(U); return 0; }
  const amt = minBetOf(U, cur);                   // treino: aposta mínima (o roll ensina igual, a perda esperada é desprezível)
  U.lastAmt = amt; U.coinMin = amt;
  const t0 = Date.now(), owner = alive[U.rr++ % alive.length];
  const results = [await liveBet(U, amt, owner.chooseArm(U), cur)];   // uma jogada por requisição
  B.amountFix = 0;
  for (let i = 0; i < results.length; i++) {      // processa na ordem em que o servidor sorteou (contexto do roll anterior preservado)
    const res = results[i];
    // TODOS os agentes vivos jogam este roll na banca virtual: o roll revela o desfecho de qualquer braço,
    // então cada agente decide ANTES de ver o roll (só com o que veio até o roll anterior) e é liquidado depois.
    // Resultado: cada roll ensina N agentes (8x mais aprendizado por aposta real, sem nenhuma requisição extra).
    E.evalStep(U, res.roll); E.labStep(U, res.roll);                     // nota de evolução (só medição), antes de o roll entrar na memória
    U.scale = 1;
    for (const ag of U.agents) {
      if (ag.dead) continue;
      const arm = ag.chooseArm(U), vamt = ag.stake(U, arm, ag.bank);
      const win = dice.wins(res.roll, arm.target, arm.side), m = E.F(U) / arm.chance;
      const vres = { roll: res.roll, side: arm.side, win, bet: vamt, mult: m, profit: win ? vamt * (m - 1) : -vamt };
      ag.learn(U, vres); if (!ag.sit) { U.vp = (U.vp || 0) + vres.profit; U.vv = (U.vv || 0) + vres.bet; }
    }
    E.observe(U, res); record(cur, res);          // parte compartilhada (contrafactual, detectores, IC) conta UMA vez por roll real
    refreshEdge(U); if (genReady(U)) evolve(U);
  }
  note(results.length);
  B.delay = B.delay < 20 ? POL.trainDelay : B.delay * .9;
  B.status = `treinando em ${cur}${cur === POL.trainCur ? "" : " (aposta mínima, orçamento 24h)"} · ${U.bets} rolls · ${fmt(rate(), 1)} rolls/s · melhor z ${fmt(U.edge.z, 2)} (limiar ${POL.zEdge})` + (U.cand ? ` · validando candidato ${U.cand.w.n}/${POL.validateN}` : "");
  paceOk();
  return Math.max(B.delay, B.gap - (Date.now() - t0));   // desconta o tempo que a requisição já levou
}
// Operação real: olha o saldo da moeda, classifica (cada agente com os próprios cortes) e pega a melhor
// combinação estratégia + nº de jogadas que algum agente aprendeu para essa faixa. Ao fim do período, decide de novo.
function tradePlan(U, cur, bal, arm) {
  if (B.plan && B.plan.cur === cur && B.plan.left > 0) return B.plan;
  const min = minBetOf(U, cur); let best = null;
  for (const ag of U.agents) {
    if (ag.dead) continue;
    const tier = tierOf(ag, min, bal);
    for (const [k, x] of Object.entries(ag.book?.[tier] || {})) {
      const score = x.sum / (x.n + 5);
      if (x.n >= 5 && (!best || score > best.score)) best = { score, k, tier, ag };
    }
  }
  if (!best) return B.plan = null;   // ninguém aprendeu nada para essa faixa ainda: joga só o braço validado
  const [s, d] = best.k.split("|"), p = new Agent(best.ag.id, { ...best.ag.g }, 1), own = p.altLevels();
  p.cur = s;
  const levels = CHANCES.filter(ch => own.includes(ch) || ch === arm.chance);   // o multiplicador validado sempre faz parte
  p.altLevels = () => levels;
  return B.plan = { cur, p, d: +d, left: +d, tier: best.tier, from: best.ag.name };
}
async function tradeStep() {
  const U = B.U, c = U.cand, cur = B.tradeCur, arm = ARMS[c.arm], mb = minBetOf(U, cur);
  const bal = B.wallets[cur] || 0, match = c.ctx < 0 || ctxOf(U) === c.ctx;
  const lower = c.w.mean - 1.96 * wSE(c.w), v = Math.max(1e-6, c.w.m2 / Math.max(1, c.w.n - 1));
  const plan = tradePlan(U, cur, bal, arm), ch = plan ? plan.p.altChance() : null;
  const play = ch == null ? arm : ARMS.find(x => x.side === arm.side && x.chance === ch);
  let amt = mb;   // Kelly só no multiplicador validado; nos demais, aposta mínima
  if (play.i === arm.i && match && lower > 0) amt = Math.max(mb, Math.min(bal * POL.maxBetFrac, .25 * lower / v * bal));   // Kelly/4 sobre o limite inferior
  if (mb > bal * .1) return exitTrade("saldo pequeno demais para a aposta mínima"), 0;
  U.lastAmt = amt;
  const t0 = Date.now();
  const a = U.agents.find(x => !x.dead) || U.agents[0];
  const res = await liveBet(U, amt, play, cur); B.amountFix = 0;
  if (plan) { const q = plan.p; q.bets++; q.winStreak = res.win ? q.winStreak + 1 : 0; q.lossStreak = res.win ? 0 : q.lossStreak + 1; plan.left--; }
  U.scale = 1; settle(U, a, play, res); record(cur, res); refreshEdge(U);
  const pnl = (B.wallets[cur] || 0) - B.tradeStart; B.tradePeak = Math.max(B.tradePeak, pnl);
  const z = c.w.mean / wSE(c.w);
  B.status = `OPERANDO ${cur} · ${plan ? `saldo ${plan.tier.replace("medio", "médio")} · ${plan.p.cur} ${plan.d - plan.left}/${plan.d} (${plan.from}) · ` : ""}validado: ${E.armLabel({ arm: c.arm, ctx: c.ctx })} · resultado ${fmt(pnl, 8)} · z da vantagem ${fmt(z, 2)}`;
  if (pnl <= -B.tradeStart * POL.lossBudget) exitTrade(`stop-loss (${fmt(pnl, 8)})`);
  else if (B.tradePeak >= B.tradeStart * POL.lockStart && pnl < B.tradePeak * POL.lockKeep) exitTrade(`trava de lucro (pico ${fmt(B.tradePeak, 8)})`);
  else if (c.w.n >= POL.fadeN && z < POL.fadeZ) exitTrade(`a vantagem sumiu (z=${fmt(z, 2)})`);
  paceOk();
  return Math.max(B.delay, B.gap - (Date.now() - t0));
}
function record(cur, res) { const s = stat(cur); s.bets++; s.wagered += res.bet; s.pnl += res.profit; }

// Ritmo autoajustável: o site pediu para ir mais devagar → aumenta o intervalo; muito tempo sem reclamação → tenta um pouco mais rápido.
function paceOk() { if (++B.clean >= 400) { B.clean = 0; B.gap = Math.max(POL.betInterval, Math.round(B.gap * .97)); } }
function paceSlow() {
  B.clean = 0; B.gap = Math.min(3000, Math.round(Math.max(B.gap, (B.lat || 0), POL.betInterval) * 1.2));
  B.status = `o site pediu para ir mais devagar: ajustei para 1 jogada a cada ${B.gap} ms`;
  log(B.status, "i"); return Math.max(1000, B.gap);
}
async function step() {
  const U = B.U;
  if (!ST.running && (!ST.result || Date.now() - ST.result.ts > 864e5)) { ST.promise = null; selfTest(); }   // renova o autoteste a cada 24 h
  if (Date.now() - B.walletsAt > (B.phase === "wait" ? 60000 : 300000)) await refreshWallets();
  decidePhase();
  if (B.phase === "wait") { B.status = "sem saldo de PRDC para treinar. Não uso outra moeda no treino. Reverifico a cada 1 min e retomo sozinho quando houver PRDC."; return 60000; }
  return B.phase === "trade" ? tradeStep() : trainStep();
}
async function onErr(e) {
  const k = e.kind || "transient", U = B.U;
  if (k === "auth" || k === "fatal") { B.running = false; B.loopId++; B.phase = "idle"; B.status = "PARADO: " + e.message; log("■ " + B.status, "l"); B.token = ""; persist(); return 0; }
  if (k === "funds") {
    if (B.phase === "trade") { exitTrade("saldo insuficiente: " + e.message); return 1000; }
    const c = B.trainCur; B.cool[c] = Date.now() + 36e5; B.trainCur = pickTrainCur(); B.phase = B.trainCur ? "train" : "wait";
    log(`${c} sem saldo para apostar — pausada por 1 h; ${B.trainCur ? "sigo treinando em " + B.trainCur : "aguardando"}`, "l"); return 500;
  }
  if (k === "amount") { await bump(U, e, B.phase === "trade" ? B.tradeCur : B.trainCur, U.lastAmt || 0); return 100; }
  if (k === "rate") return paceSlow();
  B.fails++; B.delay = Math.min(10000, Math.max(200, B.delay) * 1.3);
  const wait = Math.min(60000, 1000 * 2 ** Math.min(B.fails, 6));
  B.status = `falha: ${e.message} — nova tentativa em ${Math.round(wait / 1000)}s (nº ${B.fails}); o robô não para`;
  log(B.status, "l"); return wait;
}
async function mainLoop(id) {
  while (B.running && B.loopId === id) {
    let wait = B.delay;
    try { wait = await step(); B.fails = 0; } catch (e) { wait = await onErr(e); }
    B.beat = Date.now(); await sleep(wait);
  }
}
// vigia: se o laço travar por qualquer motivo, reinicia sozinho
setInterval(() => { if (B.running && Date.now() - B.beat > 120000) { log("watchdog: laço travado, reiniciando", "i"); B.loopId++; B.beat = Date.now(); mainLoop(B.loopId); } }, 10000);

async function start(token, consent) {
  B.token = token; B.consent = !!consent; B.U = B.U || loadU(); B.fails = 0; B.amountFix = 0; B.delay = POL.trainDelay;
  B.status = "conectando…"; B.phase = "wait";
  try { await refreshWallets(); } catch (e) { B.token = ""; B.status = "Erro: " + e.message; throw e; }
  B.running = true; B.startedAt = Date.now(); B.beat = Date.now();
  log(`conectado como ${B.login} · consentimento p/ moeda real: ${B.consent ? "sim" : "não (só treino)"} · memória: ${B.U.bets} rolls, geração ${B.U.gen}`, "w");
  mainLoop(++B.loopId);
  discoverSeeds();
}
function stop(why) { B.running = false; B.loopId++; B.phase = "idle"; B.status = why || "parado manualmente"; log("■ " + B.status, "i"); persist(); cloudSave(); }

/* ---------- keep-alive: o Render grátis dorme após ~15 min sem tráfego HTTP de entrada ---------- */
// O ping passa pela URL PÚBLICA (conta como tráfego de entrada). Não acorda um serviço já dormindo:
// para isso use também um pingador externo em /health (UptimeRobot / cron-job.org, a cada 5 min).
const PUBLIC_URL = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "";
let pingFails = 0;
async function selfPing() {
  if (!PUBLIC_URL) return;
  try { const r = await fetch(PUBLIC_URL.replace(/\/$/, "") + "/health", { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error("HTTP " + r.status); pingFails = 0; B.lastPing = Date.now(); }
  catch (e) { if (++pingFails === 3) log("keep-alive falhou 3x: " + e.message, "l"); }
}
setInterval(selfPing, 4 * 60 * 1000);

/* ---------- HTTP ---------- */
function snapshot() {
  const U = B.U;
  return { t: Date.now(), running: B.running, phase: B.phase, status: B.status, login: B.login, consent: B.consent, lat: B.lat, delay: B.delay,
    wallets: B.wallets, rakeback: POL.rakeback, seedApi: B.seedApi, tradeCur: B.tradeCur, rate: rate(), gap: B.gap, cloud: { on: CL.on, at: CL.at, err: CL.err }, trainCur: B.trainCur || POL.trainCur, stat: B.stat, startedAt: B.startedAt,
    test: { running: ST.running, result: ST.result || cachedTest(), fair: ST.fair, biased: ST.biased, seq: ST.seq },
    U: U && { agents: U.agents, shared: U.shared, sharedC: U.sharedC, ret: U.ret, ctl: U.ctl, diff: U.diff, rolls: U.rolls.slice(-1000),
      gen: U.gen, mutMul: U.mutMul, bets: U.bets, edge: U.edge, risk: U.risk, obsFactor: U.obsFactor, obsN: U.obsN, factor: U.factor,
      dg: U.dg, minBets: U.minBets, vp: U.vp, vv: U.vv, as: U.as, coinMin: U.coinMin, ev: U.ev, sa: U.sa, cand: U.cand, noTradeUntil: U.noTradeUntil, bestGenome: U.bestGenome, lab: E.labReport(U), labGen: U.lab && U.lab.gen, hp: U.hp, meta: U.meta, pred: U.pred && { n: U.pred.n, hit: U.pred.hit, h: U.pred.h, w: U.pred.w, next: U.pred.next, bits: U.pred.bits.slice(-8) } },
    log: LOG.slice(0, 150) };
}
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const authed = req => B.token && eq(req.headers["x-access-token"] || "", B.token);
const json = (res, code, o) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(o)); };
const body = async req => { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > 1e5) throw new Error("corpo grande"); c.push(x); } return c.length ? JSON.parse(Buffer.concat(c).toString()) : {}; };
const FILES = { "/": ["index.html", "text/html; charset=utf-8"], "/engine.js": ["engine.js", "application/javascript; charset=utf-8"] };

http.createServer(async (req, res) => {
  try {
    const url = req.url.split("?")[0];
    if (req.method === "GET" && FILES[url]) { res.writeHead(200, { "Content-Type": FILES[url][1], "Cache-Control": "no-store" }); return fs.createReadStream(path.join(__dirname, FILES[url][0])).pipe(res); }
    if (req.method === "GET" && url === "/health") return json(res, 200, { ok: true, uptimeS: Math.round(process.uptime()), lastPing: B.lastPing || null, running: B.running, phase: B.phase, beatAgoMs: B.beat ? Date.now() - B.beat : null });
    if (req.method === "GET" && url === "/api/state") {
      if (!B.token) return json(res, 200, { running: false, phase: "idle", status: B.status, test: { running: ST.running, result: ST.result || cachedTest(), fair: ST.fair, biased: ST.biased, seq: ST.seq }, log: LOG.slice(0, 30) });
      if (!authed(req)) return json(res, 401, { error: "token inválido" });
      return json(res, 200, snapshot());
    }
    if (req.method === "POST" && url === "/api/start") {
      const b = await body(req), tk = String(b.token || "").trim();
      if (!tk) return json(res, 400, { error: "token vazio" });
      if (!READY) return json(res, 503, { error: CL.err ? "aguardando a memória na nuvem: " + CL.err : "carregando a memória, tente em alguns segundos" });
      if (B.running && !eq(tk, B.token)) return json(res, 403, { error: "o robô já está rodando com outro token" });
      if (B.running) { B.consent = !!b.consent || B.consent; return json(res, 200, { ok: true, already: true }); }
      try { await start(tk, b.consent); return json(res, 200, { ok: true }); } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (req.method === "POST" && url === "/api/stop") { if (!authed(req)) return json(res, 401, { error: "token inválido" }); stop(); return json(res, 200, { ok: true }); }
    if (req.method === "POST" && url === "/api/wipe") {
      if (!authed(req)) return json(res, 401, { error: "token inválido" });
      B.U = null; delete disk.U; B.stat = {}; B.U = loadU(); persist(); cloudSave(); log("memória apagada", "i"); return json(res, 200, { ok: true });
    }
    res.writeHead(404); res.end("not found");
  } catch (e) { json(res, 500, { error: e.message }); }
}).listen(PORT, async () => {
  console.log("ouvindo na porta " + PORT + (PUBLIC_URL ? " · keep-alive em " + PUBLIC_URL : " · keep-alive DESLIGADO (defina PUBLIC_URL)"));
  setTimeout(selfPing, 30000);
  await cloudLoad();
  B.U = loadU(); READY = true;
  const c0 = cachedTest(); if (c0) { ST.result = c0; ST.fair = c0.fair; ST.biased = c0.biased; ST.seq = c0.seq; log("autoteste em cache aprovado (<24h)", "w"); }
  else selfTest().then(r => log("autoteste: " + (r.pass ? "aprovado" : "REPROVADO"), r.pass ? "w" : "l"));
  if (process.env.PARADICE_TOKEN) start(process.env.PARADICE_TOKEN, process.env.CONSENT_REAL === "1").catch(e => log("autostart falhou: " + e.message, "l"));
});
