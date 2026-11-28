/* 지표 사전 — 화면.
 *
 * 이 파일에는 지표 이름도, «무엇을 셀지»도 없다. metrics/ 폴더의 정의서(JSON)를 읽고 그대로 계산한다.
 * 정의서를 고치면 코드를 고치지 않아도 카드가 바뀐다.
 *
 * 정의서 한 장(JSON)에 들어 있는 것
 *   name · purpose · unit · kind("base" 테이블에서 계산 | "derived" 다른 지표로 계산)
 *   elements  분자 · 분모 · 기간 · 거르기 · 제외 · 최소 표본 — 빈 요소가 있으면 카드에 «정의 미완성»이 뜬다
 *   sql       numerator(와 denominator) 열을 돌려주는 SELECT. {month} · {month_start} · {month_end} 를 기준월로 바꿔 돌린다
 *   sources   어느 테이블의 어느 컬럼에서 오는지 (계보)
 *   rejected  버린 정의 — 이름 · SQL · 버린 이유. 같은 달 숫자를 나란히 보여 준다
 *   inputs · formula   derived 일 때: 다른 지표의 id 와 계산식 (예: a / b)
 *
 * DuckDB-WASM 이 브라우저 안에서 parquet 을 읽는다. 실행하는 SQL은 전부 «읽기 전용» 검사를 거친다.
 *
 * 대시보드 탭: dashboard.json 이 «위에 크게(headline)» · «월별 추이(trends)»에 둘 지표를 id 로만 적는다.
 *   값은 카드와 같은 seriesOf() 결과(S.series)를 그대로 읽는다. 대시보드용 SQL은 없다.
 */
import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm";

const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MONTHS = Array.from({ length: 23 }, (_, i) => { const d = new Date(2025, i, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; });  // 2025-01 ~ 2026-11
const S = { db: null, conn: null, loaded: new Set(), schema: null, metrics: [], byId: {}, series: {}, month: "2026-11" };

// ── 엔진 ─────────────────────────────────────────────
async function startEngine() {
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(workerUrl));
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  S.db = db;
  S.conn = await db.connect();
}

async function ensureTables(sql) {
  const names = Object.keys(S.schema.tables).filter(t => new RegExp(`\\b${t}\\b`, "i").test(sql));
  S.loading ??= {};
  for (const t of names) {
    if (S.loaded.has(t)) continue;
    if (!S.loading[t]) S.loading[t] = (async () => {   // 같은 테이블을 동시에 두 번 만들지 않도록 한 번만 불러온다
      const eng = $("#engine"), prevText = eng.textContent, wasReady = /준비됨/.test(prevText);
      eng.textContent = `테이블 «${t}» 받는 중…`;
      try {
      const buf = new Uint8Array(await (await fetch(`data/${t}.parquet`)).arrayBuffer());
      await S.db.registerFileBuffer(`${t}.parquet`, buf);
      await S.conn.query(`CREATE OR REPLACE VIEW ${t} AS SELECT * FROM '${t}.parquet'`);
      S.loaded.add(t);
      } finally {   // 준비가 끝난 뒤 추가로 받은 테이블이면 상태 문구를 «준비됨»으로 되돌린다
        if (wasReady) eng.textContent = prevText.replace(/불러온 테이블 \d+개/, `불러온 테이블 ${S.loaded.size}개`);
      }
    })();
    await S.loading[t];
  }
}

const FORBIDDEN = /\b(insert|update|delete|drop|create|alter|attach|detach|copy|pragma|install|load|export|import|call|set)\b/i;
function readOnly(sql) {
  const s = String(sql || "").replace(/--[^\n]*/g, "").trim().replace(/;\s*$/, "").trim();
  if (!s || s.includes(";")) return null;
  if (!/^(select|with)\b/i.test(s)) return null;
  if (FORBIDDEN.test(s.replace(/'[^']*'/g, "''"))) return null;
  return s;
}

function monthParts(m) {
  const [y, mo] = m.split("-").map(Number);
  return { start: `${m}-01`, end: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10) };
}
function fill(sql, m) {   // m: "YYYY-MM" 또는 누적 비교용 {start, end}
  const { start, end } = typeof m === "string" ? monthParts(m) : m;
  return String(sql).replaceAll("{month_start}", start).replaceAll("{month_end}", end).replaceAll("{month}", typeof m === "string" ? m : end.slice(0, 7));
}

// 정의의 SQL 한 번 = 한 달의 분자(와 분모)
async function runDef(sql, m) {
  const safe = readOnly(fill(sql, m));
  if (!safe) throw new Error("읽기(SELECT · WITH)만 실행합니다. 한 문장만, 바꾸는 명령 없이.");
  await ensureTables(safe);
  const t = await S.conn.query(safe);
  const names = t.schema.fields.map(f => f.name.toLowerCase());
  if (!names.includes("numerator")) throw new Error("SQL이 numerator 열을 돌려주지 않습니다.");
  const r = t.toArray()[0];
  const get = k => { const f = t.schema.fields.find(x => x.name.toLowerCase() === k); return f ? r[f.name] : null; };
  const num = get("numerator"), den = names.includes("denominator") ? get("denominator") : null;
  return { num: num == null ? null : Number(num), den: den == null ? null : Number(den) };
}

// ── 정의서 읽기 · 점검 ───────────────────────────────────
const ELEMENTS = [["numerator", "분자"], ["denominator", "분모"], ["period", "기간"], ["filter", "거르기"], ["exclusion", "제외"]];
const blank = v => v == null || String(v).trim() === "";

function problems(m) {
  if (m.loadError) return [m.loadError];
  const p = [], e = m.elements || {};
  if (blank(m.name)) p.push("지표 이름이 없다");
  if (blank(m.purpose)) p.push("무엇을 재려는지(purpose)가 없다");
  for (const [k, label] of ELEMENTS) if (blank(e[k])) p.push(`${label}가 비어 있다`);
  if (!e.min_sample || blank(e.min_sample.reason)) p.push("최소 표본과 그 이유가 비어 있다");
  if (m.kind === "derived") {
    if (!m.inputs || blank(m.formula)) p.push("계산식(inputs · formula)이 없다");
    else for (const id of Object.values(m.inputs)) if (!S.byId[id]) p.push(`가져다 쓰는 지표 «${id}»가 사전에 없다`);
  } else {
    if (blank(m.sql)) p.push("계산 SQL이 없다");
    if (!(m.sources || []).length) p.push("출처(sources)가 없다");
  }
  const rej = m.rejected || [];
  if (!rej.length) p.push("버린 정의가 없다");
  rej.forEach((r, i) => {
    if (blank(r.name)) p.push(`버린 정의 ${i + 1}의 이름이 없다`);
    if (blank(r.reason)) p.push(`버린 정의 «${r.name || i + 1}»의 이유가 비어 있다`);
    if (m.kind !== "derived" && blank(r.sql)) p.push(`버린 정의 «${r.name || i + 1}»의 SQL이 없다`);
  });
  return p;
}

async function loadMetrics() {
  const names = await (await fetch("metrics/index.json", { cache: "no-store" })).json();
  const out = [];
  for (const n of names) {
    try {
      const j = await (await fetch(`metrics/${encodeURIComponent(n)}`, { cache: "no-store" })).json();
      out.push({ ...j, file: n });
    } catch (err) {
      out.push({ id: n, name: n, file: n, loadError: `정의서 파일을 읽지 못했다: ${err.message}` });
    }
  }
  S.metrics = out;
  S.byId = Object.fromEntries(out.map(m => [m.id, m]));
}

// ── 계산 ─────────────────────────────────────────────
function valueOf(m, num, den) {
  const scale = m.scale ?? (den != null ? 100 : 1);
  if (den != null) return den === 0 ? null : (num / den) * scale;
  return num == null ? null : num * scale;
}
function hidden(m, num, den) {
  const ms = m.elements?.min_sample;
  if (!ms || ms.value == null) return false;
  const basis = ms.applies_to === "numerator" ? num : (den ?? num);
  return basis != null && basis < ms.value;
}
function evalFormula(f, vars) {
  if (!/^[a-z0-9_+\-*/().\s]+$/i.test(f)) throw new Error("계산식에는 변수 · 숫자 · + − × ÷ ( )만 쓸 수 있습니다.");
  const ids = f.match(/[a-z_][a-z0-9_]*/gi) || [];
  for (const id of ids) if (!(id in vars)) throw new Error(`계산식의 «${id}»가 inputs에 없습니다.`);
  const v = Function(...Object.keys(vars), `"use strict"; return (${f});`)(...Object.values(vars));
  return Number.isFinite(v) ? v : null;
}

async function seriesOf(id, stack = []) {
  if (S.series[id]) return S.series[id];
  const m = S.byId[id];
  if (stack.includes(id)) throw new Error(`지표가 서로를 가져다 씁니다: ${[...stack, id].join(" → ")}`);
  const res = { months: {}, rej: [], error: null };
  S.series[id] = res;
  if (m.loadError || problems(m).some(p => /SQL이 없다|계산식|사전에 없다/.test(p))) {
    res.error = "정의서가 완성되지 않아 계산하지 않았습니다.";
    return res;
  }
  try {
    if (m.kind === "derived") {
      const inp = {};
      for (const [k, sid] of Object.entries(m.inputs)) inp[k] = await seriesOf(sid, [...stack, id]);
      for (const mo of MONTHS) {
        const vars = {};
        let ok = true;
        for (const [k, s] of Object.entries(inp)) { const v = s.months[mo]?.value; if (v == null) ok = false; vars[k] = v; }
        res.months[mo] = { value: ok ? evalFormula(m.formula, vars) : null, parts: vars };
      }
    } else {
      for (const mo of MONTHS) {
        const { num, den } = await runDef(m.sql, mo);
        res.months[mo] = { num, den, value: hidden(m, num, den) ? null : valueOf(m, num, den), hidden: hidden(m, num, den) };
      }
      // 누적(연초~기준월): 같은 정의서 SQL을 기간만 1월 1일~기준월 말일로 넓혀 다시 계산한다.
      // 건수는 기간 합, 비율은 분자 합 ÷ 분모 합, 평균은 기간 전체 평균이 된다. 기간 자리표시자가 없는(현재 상태) 지표는 계산하지 않는다.
      if (String(m.sql).includes("{month_start}")) {
        res.ytd = {};
        for (const mo of MONTHS) {
          const { num, den } = await runDef(m.sql, { start: `${mo.slice(0, 4)}-01-01`, end: monthParts(mo).end });
          res.ytd[mo] = { num, den, value: valueOf(m, num, den) };
        }
      }
      for (const r of m.rejected || []) {
        if (blank(r.sql)) continue;
        const row = { name: r.name, months: {} };
        for (const mo of MONTHS) { const { num, den } = await runDef(r.sql, mo); row.months[mo] = valueOf(m, num, den); }
        res.rej.push(row);
      }
    }
  } catch (err) {
    res.error = err.message;
  }
  return res;
}

// ── 화면 ─────────────────────────────────────────────
const hasDen = m => Object.values(S.series[m.id]?.months || {}).some(x => x.den != null);
const decimalsOf = m => m.decimals ?? (hasDen(m) ? 1 : 0);
const unitOf = m => m.unit ?? (hasDen(m) ? "%" : "");
function fmt(v, m) {
  if (v == null) return "—";
  const d = decimalsOf(m);
  return v.toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function spark(s) {
  const vals = MONTHS.map(mo => s.months[mo]?.value);
  const nums = vals.filter(v => v != null);
  if (nums.length < 2) return "";
  const lo = Math.min(...nums), hi = Math.max(...nums), w = 120, h = 28;
  const x = i => (i / (MONTHS.length - 1)) * (w - 4) + 2, y = v => hi === lo ? h / 2 : h - 3 - ((v - lo) / (hi - lo)) * (h - 6);
  const pts = vals.map((v, i) => v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`).filter(Boolean).join(" ");
  const cur = MONTHS.indexOf(S.month);
  const cv = vals[cur];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}"/>${cv == null ? "" : `<circle cx="${x(cur).toFixed(1)}" cy="${y(cv).toFixed(1)}" r="2.6"/>`}</svg>`;
}

function chart(m, s) {
  const lines = [{ name: "채택한 정의", cls: "l0", vals: MONTHS.map(mo => s.months[mo]?.value) },
    ...s.rej.map((r, i) => ({ name: r.name, cls: `l${i + 1}`, vals: MONTHS.map(mo => r.months[mo]) }))];
  if (lines.length < 2) return "";
  const all = lines.flatMap(l => l.vals).filter(v => v != null);
  const hi = Math.max(...all, 0), lo = Math.min(...all, 0);
  const W = 640, H = 190, L = 56, R = 12, T = 12, B = 26;
  const x = i => L + (i / (MONTHS.length - 1)) * (W - L - R), y = v => T + (1 - (v - lo) / ((hi - lo) || 1)) * (H - T - B);
  const cur = MONTHS.indexOf(S.month);
  const grid = [lo, (lo + hi) / 2, hi].map(v => `<line class="g" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="t" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v, m))}</text>`).join("");
  const xs = MONTHS.map((mo, i) => `<text class="t" x="${x(i)}" y="${H - 8}" text-anchor="middle">${Number(mo.slice(5)) % 3 === 1 ? `${mo.slice(2, 4)}.${Number(mo.slice(5))}` : ""}</text>`).join("");
  const paths = lines.map(l => {
    const pts = l.vals.map((v, i) => v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`).filter(Boolean).join(" ");
    const cv = l.vals[cur];
    return `<polyline class="ln ${l.cls}" points="${pts}"/>${cv == null ? "" : `<circle class="dot ${l.cls}" cx="${x(cur)}" cy="${y(cv)}" r="4"/>`}`;
  }).join("");
  const legend = lines.map(l => `<span class="lg"><i class="sw ${l.cls}"></i>${esc(l.name)}</span>`).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="월별 값 — 채택한 정의와 버린 정의">${grid}${xs}<line class="cur" x1="${x(cur)}" x2="${x(cur)}" y1="${T}" y2="${H - B}"/>${paths}</svg><div class="legend">${legend}</div>`;
}

// 연도 겹쳐보기 — 가로축 1~12월, 연도마다 선 하나. 현재 상태(매달 같은 값) 지표는 그리지 않는다.
function yearChart(m, s) {
  if (!s || s.error) return "";
  const all = MONTHS.map(mo => s.months[mo]?.value).filter(v => v != null);
  if (all.length < 2 || all.every(v => v === all[0])) return "";
  const years = [...new Set(MONTHS.map(mo => mo.slice(0, 4)))];
  const W = 640, H = 190, L = 56, R = 12, T = 12, B = 26;
  const hi = Math.max(...all), lo = Math.min(...all), pad = (hi - lo) * 0.08 || 1;
  const top = hi + pad, bot = Math.max(0, lo - pad);
  const x = i => L + (i / 11) * (W - L - R), y = v => T + (1 - (v - bot) / ((top - bot) || 1)) * (H - T - B);
  const cm = Number(S.month.slice(5)) - 1;
  const grid = [bot, (bot + top) / 2, top].map(v => `<line class="g" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="t" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v, m))}</text>`).join("");
  const xs = Array.from({ length: 12 }, (_, i) => `<text class="t" x="${x(i)}" y="${H - 8}" text-anchor="middle">${i + 1}월</text>`).join("");
  const cls = yr => yr === S.month.slice(0, 4) ? "l0" : "lp";
  const paths = years.map(yr => {
    const vals = Array.from({ length: 12 }, (_, i) => { const c = s.months[`${yr}-${String(i + 1).padStart(2, "0")}`]; return c && !c.hidden ? c.value : null; });
    const segs = []; let cur = [];
    vals.forEach((v, i) => { if (v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`); });
    if (cur.length) segs.push(cur);
    const cv = vals[cm];
    return segs.map(p => `<polyline class="ln ${cls(yr)}" points="${p.join(" ")}"/>`).join("") +
      (cv == null ? "" : `<circle class="dot ${cls(yr)}" cx="${x(cm)}" cy="${y(cv)}" r="4"/><text class="t" x="${x(cm) + 7}" y="${y(cv) - 6}">${yr} ${esc(fmt(cv, m))}${esc(unitOf(m))}</text>`);
  }).join("");
  const legend = years.map(yr => `<span class="lg"><i class="sw ${cls(yr)}"></i>${yr}년</span>`).join("");
  return `<h3>연도 비교 <span class="muted small">같은 달끼리 · 기준월 ${esc(S.month)}</span></h3><svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="연도별 월 값 비교"><line class="cur" x1="${x(cm)}" x2="${x(cm)}" y1="${T}" y2="${H - B}"/>${grid}${xs}${paths}</svg><div class="legend">${legend}</div>`;
}

function cardHtml(m) {
  const s = S.series[m.id];
  const probs = problems(m);
  const cur = s?.months[S.month];
  let value;
  if (s?.error) value = `<span class="v none">계산 못 함</span>`;
  else if (cur?.hidden) value = `<span class="v none">표시 안 함</span><span class="sub">분모 ${cur.den?.toLocaleString("ko-KR")} — 최소 표본 ${m.elements.min_sample.value.toLocaleString("ko-KR")} 미만</span>`;
  else {
    const y = yoyOf(m, s);
    value = `<span class="v">${fmt(cur?.value, m)}<small>${esc(unitOf(m))}</small></span>${cur?.den != null ? `<span class="sub">${cur.num.toLocaleString("ko-KR")} ÷ ${cur.den.toLocaleString("ko-KR")}</span>` : ""}${(() => { const a = ytdOf(m, s); return a ? `<span class="sub">${esc(a.label)} ${fmt(a.cur, m)}${esc(unitOf(m))}${a.prev == null ? " · 전년 동기 없음" : ` · 전년 동기 ${fmt(a.prev, m)}${esc(unitOf(m))}${a.text ? ` <span class="${tone(m, a.up)}">${a.up > 0 ? "▲" : a.up < 0 ? "▼" : "–"} ${esc(a.text)}</span>` : ""}`}</span>` : ""; })()}${y ? `<span class="sub">전년 동월(${y.py}) ${fmt(y.prev, m)}${esc(unitOf(m))} · <span class="${tone(m, y.up)}">${y.up > 0 ? "▲" : y.up < 0 ? "▼" : "–"} ${esc(y.text)}</span></span>` : ""}`;
  }
  const pill = s?.error ? `<span class="pill warn">계산 오류</span>` : probs.length ? `<span class="pill warn">정의 미완성 ${probs.length}</span>` : `<span class="pill ok">정의서 완성</span>`;

  const e = m.elements || {};
  const rows = [
    ...ELEMENTS.map(([k, label]) => `<tr><th>${label}</th><td class="${blank(e[k]) ? "empty" : ""}">${blank(e[k]) ? "비어 있음" : esc(e[k])}</td></tr>`),
    `<tr><th>최소 표본</th><td class="${blank(e.min_sample?.reason) ? "empty" : ""}">${blank(e.min_sample?.reason) ? "비어 있음" : `${e.min_sample.value == null ? "없음" : `${e.min_sample.value.toLocaleString("ko-KR")} 미만이면 값을 표시하지 않는다`} — ${esc(e.min_sample.reason)}`}</td></tr>`,
    ...(m.kind === "derived" && m.formula ? [`<tr><th>계산식</th><td><code>${esc(m.formula)}</code> — ${Object.entries(m.inputs || {}).map(([k, id]) => `${esc(k)} = ${esc(S.byId[id]?.name || id)}`).join(" · ")}</td></tr>`] : [])
  ].join("");

  const mine = cur && !s.error ? (cur.hidden ? null : cur.value) : null;
  const cmpRows = [`<tr class="adopt"><td>★ 채택 — ${esc(m.name)}</td><td class="n">${fmt(mine, m)}</td><td class="n">—</td><td>${esc(m.purpose || "")}</td></tr>`]
    .concat((m.rejected || []).map(r => {
      const rs = s?.rej.find(x => x.name === r.name);
      const v = rs?.months[S.month];
      const diff = v != null && mine != null ? v - mine : null;
      return `<tr><td>${esc(r.name)}</td><td class="n">${v == null ? "—" : fmt(v, m)}</td><td class="n">${diff == null ? "—" : (diff > 0 ? "+" : "") + fmt(diff, m)}</td><td class="${blank(r.reason) ? "empty" : ""}">${blank(r.reason) ? "이유 미기재" : esc(r.reason)}</td></tr>`;
    })).join("");

  const chips = [...(m.sources || []).map(x => `<span class="chip tb">${esc(x)}</span>`),
    ...Object.values(m.inputs || {}).map(id => `<span class="chip mt">${esc(S.byId[id]?.name || id)}</span>`)].join("") || `<span class="muted small">출처가 적혀 있지 않다</span>`;
  const used = S.metrics.filter(o => Object.values(o.inputs || {}).includes(m.id)).map(o => `<span class="chip mt">${esc(o.name)}</span>`).join("");

  const sqls = m.kind === "derived" ? "" : `<details class="sql"><summary>SQL 보기 — 모든 숫자 옆에 SQL이 있습니다</summary>
      <p class="label">채택한 정의</p><pre>${esc(m.sql || "")}</pre>
      ${(m.rejected || []).map(r => `<p class="label">버린 정의 — ${esc(r.name)}</p><pre>${esc(r.sql || "")}</pre>`).join("")}</details>`;

  return `<details class="mcard" data-id="${esc(m.id)}">
    <summary>
      <span class="name"><b>${esc(m.name)}</b><span class="purpose">${esc(m.purpose || "")}</span></span>
      <span class="val">${value}</span>
      ${s && !s.error ? spark(s) : ""}
      ${pill}
    </summary>
    <div class="body">
      ${probs.length ? `<div class="alert"><b>정의서에 빠진 곳</b><ul>${probs.map(p => `<li>${esc(p)}</li>`).join("")}</ul></div>` : ""}
      ${s?.error ? `<div class="alert"><b>계산하지 못했습니다</b><br>${esc(s.error)}</div>` : ""}
      <h3>정의서</h3>
      <table class="def"><tbody>${rows}</tbody></table>
      ${cmpRows && !s?.error ? `<h3>정의에 따라 숫자가 달라진다 <span class="muted small">${S.month}</span></h3>
      <div class="scroll"><table class="cmp"><thead><tr><th>정의</th><th>값</th><th>채택과의 차이</th><th>이유</th></tr></thead><tbody>${cmpRows}</tbody></table></div>
      ${s ? chart(m, s) + yearChart(m, s) : ""}` : ""}
      <h3>계보</h3>
      <div class="chips"><span class="muted small">이 숫자는</span>${chips}<span class="muted small">에서 온다</span></div>
      ${used ? `<div class="chips"><span class="muted small">이 지표를 가져다 쓰는 지표</span>${used}</div>` : ""}
      ${m.unanswerable ? `<h3>이 지표로 답할 수 없는 것</h3><p>${esc(m.unanswerable)}</p>` : ""}
      ${m.decision ? `<p class="small muted">결정 기록 ${esc(m.decision)}</p>` : ""}
      <p class="small muted">정의서 파일: <code>metrics/${esc(m.file)}</code></p>
      ${sqls}
    </div>
  </details>`;
}

function renderCards() {
  const open = new Set([...document.querySelectorAll(".mcard[open]")].map(d => d.dataset.id));
  $("#cards").innerHTML = S.metrics.length ? S.metrics.map(cardHtml).join("")
    : `<p class="muted">metrics/ 폴더에 정의서가 없습니다. 정의서를 넣고 metrics/index.json에 파일 이름을 적으면 카드가 생깁니다.</p>`;
  document.querySelectorAll(".mcard").forEach(d => { if (open.has(d.dataset.id)) d.open = true; });
}

// ── 대시보드 ──────────────────────────────────────────
// 어느 지표를 어디에 둘지는 dashboard.json(지표 id 목록)이 정한다. 값은 지표 카드와 같은 S.series 를 읽을 뿐,
// 여기에는 SQL도 지표 이름도 없다.
const prevMonth = m => MONTHS[MONTHS.indexOf(m) - 1] ?? null;

function dashState(id) {
  const m = S.byId[id];
  if (!m) return { id, missing: true };
  const s = S.series[id];
  const cur = s?.months[S.month];
  const ratio = !!s && hasDen(m);
  const pv = prevMonth(S.month), prev = pv ? s?.months[pv]?.value ?? null : null;
  let delta = null;                               // 전월 대비: 비율은 %p, 그 밖에는 %
  if (cur?.value != null && prev != null) {
    delta = ratio ? { text: `${fmtSigned(cur.value - prev, decimalsOf(m))}%p`, up: cur.value - prev }
      : prev === 0 ? null : { text: `${fmtSigned(((cur.value - prev) / Math.abs(prev)) * 100, 1)}%`, up: cur.value - prev };
  }
  return { id, m, s, cur, delta, hasPrev: pv != null, pending: !s || (!s.error && !cur), warn: problems(m).length };
}
function fmtSigned(v, d) {
  const t = Math.abs(v).toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d });
  return Number(t.replace(/,/g, "")) === 0 ? t : (v > 0 ? "+" : "−") + t;
}

function tileValue(st) {
  const { m, s, cur } = st;
  if (st.pending) return `<span class="v none">계산 중…</span>`;
  if (s.error) return `<span class="v none">계산 못 함</span><span class="sub">${esc(s.error)}</span>`;
  if (cur.hidden) return `<span class="v none">표시 안 함</span><span class="sub">분모 ${cur.den?.toLocaleString("ko-KR")} — 최소 표본 ${m.elements.min_sample.value.toLocaleString("ko-KR")} 미만</span>`;
  return `<span class="v">${fmt(cur.value, m)}<small>${esc(unitOf(m))}</small></span>`;
}
function tileDelta(st) {
  if (st.pending || st.s.error || st.cur.hidden) return "";
  const y = yoyOf(st.m, st.s);
  const a = ytdOf(st.m, st.s);
  const ya = a && a.text ? ` <span class="delta ${tone(st.m, a.up)}">누적 전년 동기 대비 <b>${a.up > 0 ? "▲" : a.up < 0 ? "▼" : "–"} ${esc(a.text)}</b></span>` : "";
  const yy = ya + (y ? ` <span class="delta ${tone(st.m, y.up)}">전년 동월 대비 <b>${y.up > 0 ? "▲" : y.up < 0 ? "▼" : "–"} ${esc(y.text)}</b></span>` : "");
  if (!st.hasPrev) return `<span class="delta none">전월 값 없음 (첫 달)</span>${yy}`;
  if (!st.delta) return `<span class="delta none">전월 값 없음</span>${yy}`;
  return `<span class="delta ${tone(st.m, st.delta.up)}">전월 대비 <b>${st.delta.up > 0 ? "▲" : st.delta.up < 0 ? "▼" : "–"} ${esc(st.delta.text)}</b></span>${yy}`;
}
// 증감 색: 정의서 better("up"/"down") 기준 좋아짐=gd, 나빠짐=bd, 방향 없음=nt
const tone = (m, up) => !m?.better || !up ? "nt" : ((up > 0) === (m.better === "up") ? "gd" : "bd");
// 누적(연초~기준월) 전년 동기 비교
function ytdOf(m, s) {
  if (!s || s.error || !s.ytd) return null;
  const py = `${Number(S.month.slice(0, 4)) - 1}${S.month.slice(4)}`;
  const cur = s.ytd[S.month], prev = s.ytd[py];
  if (cur?.value == null) return null;
  const label = `${S.month.slice(0, 4)}.1~${Number(S.month.slice(5))}월 누적`;
  if (!prev || prev.value == null) return { label, cur: cur.value, prev: null, text: null, up: 0 };
  const diff = cur.value - prev.value;
  const text = hasDen(m) ? `${fmtSigned(diff, decimalsOf(m))}%p` : prev.value === 0 ? null : `${fmtSigned((diff / Math.abs(prev.value)) * 100, 1)}%`;
  return { label, cur: cur.value, prev: prev.value, text, up: diff };
}
// 전년 동월 비교 — 매달 같은 값인 지표(현재 상태 스냅샷)는 비교하지 않는다. 비율은 %p, 그 밖에는 %.
function yoyOf(m, s) {
  if (!s || s.error) return null;
  const vals = MONTHS.map(mo => s.months[mo]?.value).filter(v => v != null);
  if (vals.length < 2 || vals.every(v => v === vals[0])) return null;
  const py = `${Number(S.month.slice(0, 4)) - 1}${S.month.slice(4)}`;
  const cur = s.months[S.month], prev = s.months[py];
  if (!prev || prev.value == null || prev.hidden || cur?.value == null || cur.hidden) return null;
  const ratio = hasDen(m), diff = cur.value - prev.value;
  const text = ratio ? `${fmtSigned(diff, decimalsOf(m))}%p` : prev.value === 0 ? null : `${fmtSigned((diff / Math.abs(prev.value)) * 100, 1)}%`;
  return text ? { py, prev: prev.value, text, up: diff } : null;
}
const idTag = st => `<code class="mid" title="정의서 id">${esc(st.id)}</code>${st.warn ? `<span class="pill warn">정의 미완성 ${st.warn}</span>` : ""}`;

function tileHtml(id) {
  const st = dashState(id);
  if (st.missing) return `<div class="tile miss"><b>${esc(id)}</b><span class="sub">metrics/ 에 이 id의 정의서가 없습니다.</span></div>`;
  return `<div class="tile" data-id="${esc(id)}">
    <div class="tname"><b>${esc(st.m.name)}</b></div>
    <div class="tval">${tileValue(st)}</div>
    <div class="tfoot">${tileDelta(st)}<span class="tid">${idTag(st)}</span></div>
  </div>`;
}

function trendHtml(id) {
  const st = dashState(id);
  if (st.missing) return `<div class="trend miss"><b>${esc(id)}</b><span class="sub">metrics/ 에 이 id의 정의서가 없습니다.</span></div>`;
  const { m, s } = st;
  const hid = s ? MONTHS.filter(mo => s.months[mo]?.hidden) : [];
  const vals = s ? MONTHS.map(mo => s.months[mo]?.value).filter(v => v != null) : [];
  const note = s?.error ? `계산하지 못했습니다 — ${esc(s.error)}`
    : !s ? "계산 중…"
    : [vals.length && Math.min(...vals) > 0 ? "세로축은 0에서 시작하지 않습니다." : "",
       hid.length ? `최소 표본 ${m.elements.min_sample.value.toLocaleString("ko-KR")} 미만이라 값을 표시하지 않은 달(선이 끊김): ${hid.map(x => esc(x)).join(" · ")}` : ""].filter(Boolean).join(" ");
  return `<div class="trend" data-id="${esc(id)}">
    <div class="thead"><b>${esc(m.name)}</b><span class="tid">${idTag(st)}</span><span class="tnow">${s && !s.error && !st.pending ? `${S.month} <b>${st.cur.value == null ? "표시 안 함" : `${fmt(st.cur.value, m)}${esc(unitOf(m))}`}</b>` : ""}</span></div>
    <div class="dchart" role="img" aria-label="${esc(m.name)} 월별 추이"></div>
    ${note ? `<p class="small muted tnote">${note}</p>` : ""}
  </div>`;
}

// 대시보드 «연도 비교» 모드: 가로축 1~12월, 연도마다 선 하나 (기준 연도 = 진한 실선, 다른 연도 = 회색 점선)
function drawTrendYoy(el, st, d, u, c0, dim, line) {
  const { s } = st;
  const years = [...new Set(MONTHS.map(mo => mo.slice(0, 4)))], cyr = S.month.slice(0, 4), cm = Number(S.month.slice(5));
  const lab = Array.from({ length: 12 }, (_, i) => `${i + 1}월`);
  const traces = years.map(yr => {
    const ys = lab.map((_, i) => { const c = s.months[`${yr}-${String(i + 1).padStart(2, "0")}`]; return c && !c.hidden ? c.value ?? null : null; });
    const me = yr === cyr;
    return { x: lab, y: ys, name: `${yr}년`, type: "scatter", mode: "lines+markers", connectgaps: false,
      line: { color: me ? c0 : "#9aa5b1", width: me ? 2.5 : 2, dash: me ? "solid" : "dot" }, marker: { size: me ? 5 : 4, color: me ? c0 : "#9aa5b1" },
      hovertemplate: `${yr}년 %{x}<br><b>%{y:,.${d}f}${u}</b><extra></extra>` };
  });
  Plotly.react(el, traces, {
    margin: { l: 56, r: 12, t: 24, b: 36 }, height: 200, showlegend: true, legend: { orientation: "h", x: 0, y: 1.18, font: { size: 11 } },
    paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)", font: { family: getComputedStyle(document.body).fontFamily, size: 11, color: dim },
    xaxis: { type: "category", fixedrange: true, showgrid: false, linecolor: line, tickvals: ["1월", "3월", "5월", "7월", "9월", "11월"], tickfont: { size: 11.5, color: getComputedStyle(document.documentElement).getPropertyValue("--ink").trim() }, ticks: "outside", ticklen: 4, tickcolor: line },
    yaxis: { tickformat: `,.${d}f`, ticksuffix: u === "%" ? "%" : "", gridcolor: line, zeroline: false, fixedrange: true, automargin: true },
    shapes: [{ type: "line", xref: "x", yref: "paper", x0: `${cm}월`, x1: `${cm}월`, y0: 0, y1: 1, line: { color: dim, width: 1, dash: "dot" } }]
  }, { displayModeBar: false, responsive: true });
}

function drawTrend(el, st) {
  if (!window.Plotly || !st.s || st.s.error) return;
  const { m, s } = st, d = decimalsOf(m), u = unitOf(m);
  const css = getComputedStyle(document.documentElement);
  const c0 = css.getPropertyValue("--c0").trim(), dim = css.getPropertyValue("--dim").trim(), line = css.getPropertyValue("--line").trim();
  const ys = MONTHS.map(mo => s.months[mo]?.value ?? null);           // null → 선이 끊긴다 (0으로 채우지 않는다)
  const cur = S.month, cy = s.months[cur]?.value ?? null;
  const traces = [{ x: MONTHS, y: ys, type: "scatter", mode: "lines+markers", connectgaps: false, line: { color: c0, width: 2.5 },
    marker: { size: 5, color: c0 }, hovertemplate: `%{x}<br><b>%{y:,.${d}f}${u}</b><extra></extra>` }];
  if (cy != null) traces.push({ x: [cur], y: [cy], type: "scatter", mode: "markers", marker: { size: 11, color: c0, line: { color: "#fff", width: 2 } }, hoverinfo: "skip", showlegend: false });
  if (S.trendMode === "yoy") return drawTrendYoy(el, st, d, u, c0, dim, line);
  Plotly.react(el, traces, {
    margin: { l: 56, r: 14, t: 22, b: 46 }, height: 215, showlegend: false, paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
    font: { family: getComputedStyle(document.body).fontFamily, size: 11, color: dim },
    xaxis: { type: "category", tickvals: MONTHS.filter(mo => Number(mo.slice(5)) % 4 === 1), ticktext: MONTHS.filter(mo => Number(mo.slice(5)) % 4 === 1).map(mo => mo.endsWith("-01") ? `<b>${Number(mo.slice(5))}월</b><br>${mo.slice(0, 4)}` : `${Number(mo.slice(5))}월`), tickangle: 0, tickfont: { size: 11.5, color: css.getPropertyValue("--ink").trim() }, ticks: "outside", ticklen: 4, tickcolor: line, fixedrange: true, showgrid: false, linecolor: line },
    yaxis: { tickformat: `,.${d}f`, ticksuffix: u === "%" ? "%" : "", gridcolor: line, zeroline: false, fixedrange: true, automargin: true },
    shapes: [{ type: "line", xref: "x", yref: "paper", x0: cur, x1: cur, y0: 0, y1: 1, line: { color: dim, width: 1, dash: "dot" } }],
    annotations: [{ x: cur, xref: "x", y: 1, yref: "paper", yanchor: "bottom", text: `<b>${cur.slice(2, 4)}년 ${Number(cur.slice(5))}월</b>`, showarrow: false, font: { size: 11, color: c0 } }]
  }, { displayModeBar: false, responsive: true });
}

function renderDashboard() {
  const box = $("#dashboard");
  if (!S.dash) return;
  box.querySelectorAll(".dchart").forEach(el => window.Plotly && Plotly.purge(el));
  if (S.dash.error) { box.innerHTML = `<div class="alert"><b>dashboard.json 을 읽지 못했습니다</b><br>${esc(S.dash.error)}</div>`; return; }
  const head = S.dash.headline || [], trends = S.dash.trends || [];
  box.innerHTML = `
    <p class="small muted dnote">${esc(S.dash.title || "대시보드")} · 기준월 <b>${esc(S.month)}</b> — 모든 숫자는 지표 카드와 같은 정의서 계산입니다. 구성은 <code>dashboard.json</code> 에서 바꿉니다.</p>
    ${head.length ? `<div class="tiles">${head.map(tileHtml).join("")}</div>` : ""}
    ${trends.length ? `<h3 class="dh">월별 추이 <span class="muted small">${MONTHS[0]} ~ ${MONTHS[MONTHS.length - 1]} · 점선과 큰 점이 기준월</span> <span class="tmode"><button type="button" data-mode="cont" class="${S.trendMode === "yoy" ? "" : "on"}">연속</button><button type="button" data-mode="yoy" class="${S.trendMode === "yoy" ? "on" : ""}">연도 비교</button></span></h3><div class="trends">${trends.map(trendHtml).join("")}</div>` : ""}
    ${!window.Plotly && trends.length ? `<p class="small muted">차트 라이브러리(plotly)를 불러오지 못해 추이 그래프는 그리지 못했습니다.</p>` : ""}`;
  box.querySelectorAll(".trend[data-id] .dchart").forEach(el => drawTrend(el, dashState(el.closest(".trend").dataset.id)));
  box.querySelectorAll(".tmode button").forEach(b => b.addEventListener("click", () => { S.trendMode = b.dataset.mode; renderDashboard(); }));
}
async function loadDashboard() {
  try { S.dash = await (await fetch("dashboard.json", { cache: "no-store" })).json(); }
  catch (err) { S.dash = { error: err.message }; }
}

// ── 계보 ─────────────────────────────────────────────
function renderLineage() {
  const base = S.metrics.filter(m => m.kind !== "derived");
  const derived = S.metrics.filter(m => m.kind === "derived");
  const cols = {};
  for (const m of base) for (const src of m.sources || []) { const [t, c] = src.split("."); (cols[t] ??= new Set()).add(c || ""); }
  const tables = Object.keys(cols).sort();
  const W = 230, H = 46, GX = 90, GY = 16;
  const colX = [0, W + GX, 2 * (W + GX)];
  const pos = {};
  tables.forEach((t, i) => pos["t:" + t] = { x: colX[0], y: i * (H + GY) });
  base.forEach((m, i) => pos["m:" + m.id] = { x: colX[1], y: i * (H + GY) });
  derived.forEach((m, i) => pos["m:" + m.id] = { x: colX[2], y: i * (H + GY) });
  const rows = Math.max(tables.length, base.length, derived.length, 1);
  const width = (derived.length ? 3 : 2) * W + (derived.length ? 2 : 1) * GX + 4, height = rows * (H + GY);
  const edge = (a, b) => { const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, c = (x2 - x1) / 2;
    return `<path class="edge" d="M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}"/>`; };
  let edges = "";
  for (const m of base) for (const t of new Set((m.sources || []).map(s => s.split(".")[0]))) if (pos["t:" + t]) edges += edge(pos["t:" + t], pos["m:" + m.id]);
  for (const m of derived) for (const id of Object.values(m.inputs || {})) if (pos["m:" + id]) edges += edge(pos["m:" + id], pos["m:" + m.id]);
  const node = (p, cls, title, sub) => `<g class="nd ${cls}" transform="translate(${p.x},${p.y})"><rect width="${W}" height="${H}" rx="8"/><text x="12" y="20" class="n1">${esc(title)}</text><text x="12" y="37" class="n2">${esc(sub)}</text></g>`;
  const nodes = tables.map(t => node(pos["t:" + t], "tb", t, (j => j.length > 34 ? j.slice(0, 33) + "…" : j)([...cols[t]].filter(Boolean).join(" · "))))
    .concat(base.map(m => node(pos["m:" + m.id], "mt", m.name, `정의서 ${problems(m).length ? "미완성" : "완성"}`)))
    .concat(derived.map(m => node(pos["m:" + m.id], "dv", m.name, m.formula || "")));
  $("#lineage").innerHTML = `<div class="scroll"><svg class="lin" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="테이블에서 지표로 가는 계보">${edges}${nodes.join("")}</svg></div>`;
}

// ── 시작 ─────────────────────────────────────────────
document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach(x => x.setAttribute("aria-selected", String(x === b)));
  document.querySelectorAll(".panel").forEach(p => { p.hidden = p.id !== `tab-${b.dataset.tab}`; });
  if (b.dataset.tab === "dashboard") renderDashboard();   // 숨겨져 있던 동안 크기를 못 잡은 차트를 다시 그린다
}));
$("#month").innerHTML = MONTHS.map(m => `<option value="${m}"${m === S.month ? " selected" : ""}>${m}</option>`).join("");
$("#month").addEventListener("change", e => { S.month = e.target.value; renderCards(); renderDashboard(); renderViews(); renderReport(); });

(async () => {
  try {
    S.schema = await (await fetch("schema.json", { cache: "no-store" })).json();
    await loadMetrics();
    await loadDashboard();
    renderCards();
    renderDashboard();
    $("#engine").textContent = "데이터 엔진 준비 중…";
    await startEngine();
    let done = 0;
    for (const m of S.metrics) {
      $("#engine").textContent = `계산 중 — ${m.name} (${++done}/${S.metrics.length})`;
      await seriesOf(m.id);
      renderCards();
      renderDashboard();
    }
    renderLineage();
    $("#engine").textContent = `준비됨 · 지표 ${S.metrics.length}개 · 불러온 테이블 ${S.loaded.size}개`;
    $("#engine").classList.add("ready");
    document.body.dataset.ready = "1";
  } catch (err) {
    $("#engine").textContent = `시작하지 못했습니다: ${err.message}`;
    document.body.dataset.ready = "error";
  }
})();

// ── 테마(어둡게·밝게) ──
(() => {
  const btn = document.getElementById("theme");
  const apply = t => {
    document.documentElement.dataset.theme = t;
    if (btn) btn.textContent = t === "dark" ? "☀ 밝게" : "☾ 어둡게";
    try { localStorage.setItem("pd-theme", t); } catch (e) {}
    if (S.dash) { try { renderDashboard(); } catch (e) {} }
  };
  let t = "dark"; try { t = localStorage.getItem("pd-theme") || "dark"; } catch (e) {}
  apply(t);
  btn?.addEventListener("click", () => apply(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
})();

// ── 조회 목록(views/): 메뉴별 표. 정의 파일의 SQL을 기준월로 채워 그대로 실행한다 ──
async function runRows(sql, mo) {
  const safe = readOnly(fill(sql, mo));
  if (!safe) throw new Error("읽기(SELECT · WITH)만 실행합니다.");
  await ensureTables(safe);
  const t = await S.conn.query(safe);
  const cols = t.schema.fields.map(f => f.name);
  const rows = t.toArray().map(r => cols.map(c => { const v = r[c]; return typeof v === "bigint" ? Number(v) : v; }));
  return { cols, rows };
}
const fmtCell = v => v == null ? "" : typeof v === "number" ? v.toLocaleString("ko-KR", { maximumFractionDigits: 1 }) : String(v);
const cellCls = v => v === "미완료" || v === "초과" || v === "계획일 경과" || /지연$/.test(String(v)) ? "bad" : v === "준수" || v === "이내" ? "good" : "";
async function renderViews() {
  while (!S.conn || !S.schema) await new Promise(r => setTimeout(r, 300));
  if (!S.views) {
    try {
      const names = await (await fetch("views/index.json", { cache: "no-store" })).json();
      S.views = await Promise.all(names.map(async n => (await fetch(`views/${n}`, { cache: "no-store" })).json()));
    } catch (err) { S.views = []; S.viewsError = err.message; }
  }
  const mo = S.month;
  for (const box of document.querySelectorAll(".views[data-menu]")) {
    const list = S.views.filter(v => v.menu === box.dataset.menu);
    if (S.viewsError) { box.innerHTML = `<div class="alert">views/ 를 읽지 못했습니다: ${esc(S.viewsError)}</div>`; continue; }
    const parts = [];
    for (const v of list) {
      let body;
      try {
        const { cols, rows } = await runRows(v.sql, mo);
        if (S.month !== mo) return;            // 계산 중에 기준월이 바뀌면 중단
        body = rows.length
          ? `<div class="scroll"><table class="vt"><thead><tr>${cols.map(c => `<th>${esc(c.replace(/_/g, " ").replace(/ pct$/, " %"))}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(x => `<td class="${typeof x === "number" ? "n" : ""} ${cellCls(x)}">${esc(fmtCell(x))}</td>`).join("")}</tr>`).join("")}</tbody></table></div><p class="small muted">${rows.length.toLocaleString("ko-KR")}건 · 기준월 ${esc(mo)}</p>`
          : `<p class="muted small">기준월 ${esc(mo)}에 해당하는 행이 없습니다.</p>`;
      } catch (err) { body = `<div class="alert">조회하지 못했습니다 — ${esc(err.message)}</div>`; }
      parts.push(`<div class="view"><h3>${esc(v.name)} <span class="muted small">${esc(v.purpose || "")}</span></h3>${body}${v.note ? `<p class="small muted vnote">※ ${esc(v.note)}</p>` : ""}<details class="vsql"><summary>SQL 보기 · <code>views/${esc(v.id)}.json</code></summary><pre>${esc(v.sql)}</pre></details></div>`);
    }
    box.innerHTML = parts.join("") || `<p class="muted small">이 메뉴에 등록된 조회 목록이 없습니다.</p>`;
  }
}
renderViews();

// ── 보고서: 지표 카드 값 + 가정 목표 대비 + 전월·전년 동월·누적 비교 ──
async function renderReport() {
  const box = document.getElementById("report-kpi");
  if (!box) return;
  document.querySelectorAll(".rmonth").forEach(el => el.textContent = S.month);
  while (!S.conn || !S.schema || !S.metrics?.length) await new Promise(r => setTimeout(r, 300));
  for (let i = 0; i < 200 && S.metrics.some(m => !S.series[m.id] || (!S.series[m.id].error && !S.series[m.id].months[MONTHS[MONTHS.length - 1]])); i++) await new Promise(r => setTimeout(r, 300));
  if (!S.targets) {
    try { const { rows } = await runRows("SELECT metric_id, target_value, direction FROM metric_targets", S.month); S.targets = Object.fromEntries(rows.map(r => [r[0], { v: r[1], dir: r[2] }])); }
    catch (e) { S.targets = {}; }
  }
  const arrow = (m, d) => d == null ? "—" : `<span class="${tone(m, d.up)}">${d.up > 0 ? "▲" : d.up < 0 ? "▼" : "–"} ${esc(d.text)}</span>`;
  const rows = S.metrics.map(m => {
    const s = S.series[m.id]; if (!s || s.error) return null;
    const cur = s.months[S.month]?.value ?? null, pmv = s.months[MONTHS[MONTHS.indexOf(S.month) - 1]]?.value ?? null;
    let mom = null;
    if (cur != null && pmv != null) { const d = cur - pmv; mom = { up: d, text: hasDen(m) ? `${fmtSigned(d, decimalsOf(m))}%p` : pmv === 0 ? "—" : `${fmtSigned(d / Math.abs(pmv) * 100, 1)}%` }; }
    const y = yoyOf(m, s), a = ytdOf(m, s), t = S.targets[m.id];
    const hit = t && cur != null ? (t.dir === "이상" ? cur >= t.v : cur <= t.v) : null;
    const tail = `<td class="n">${arrow(m, mom)}</td><td class="n">${y ? arrow(m, y) : "—"}</td><td class="n">${a ? `${fmt(a.cur, m)}${a.text ? ` (${arrow(m, a)})` : ""}` : "—"}</td>`;
    return { hasT: !!t, html: t
      ? `<tr><td>${esc(m.name)}</td><td class="n"><b>${fmt(cur, m)}</b> ${esc(unitOf(m))}</td><td class="n">${t.v.toLocaleString("ko-KR")} ${esc(unitOf(m))} ${t.dir}</td><td class="${hit == null ? "" : hit ? "good" : "bad"}">${hit == null ? "—" : hit ? "달성" : "미달"}</td>${tail}</tr>`
      : `<tr><td>${esc(m.name)}</td><td class="n"><b>${fmt(cur, m)}</b> ${esc(unitOf(m))}</td>${tail}</tr>` };
  }).filter(Boolean);
  const withT = rows.filter(r => r.hasT).map(r => r.html).join(""), noT = rows.filter(r => !r.hasT).map(r => r.html).join("");
  const head = `<th>전월 대비</th><th>전년 동월 대비</th><th>누적</th>`;
  box.innerHTML = `<div class="view"><h3>목표 관리 지표 <span class="muted small">목표는 가정값(metric_targets) · 누적은 연초~기준월, 괄호는 전년 동기 대비</span></h3><div class="scroll"><table class="vt"><thead><tr><th>지표</th><th>${esc(S.month)}</th><th>목표(가정)</th><th>달성</th>${head}</tr></thead><tbody>${withT}</tbody></table></div></div>`
    + (noT ? `<div class="view"><h3>참고 지표 <span class="muted small">목표값이 없는 지표 · 현재 상태 지표는 매달 같은 값</span></h3><div class="scroll"><table class="vt"><thead><tr><th>지표</th><th>${esc(S.month)}</th>${head}</tr></thead><tbody>${noT}</tbody></table></div></div>` : "");
}
renderReport();
