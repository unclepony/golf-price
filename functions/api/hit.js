// 방문·쿠팡 클릭 집계 /api/hit — Cloudflare Pages Functions (D1 바인딩 이름 CLICKS)
// 사이트 스크립트(assets/app.js)가 navigator.sendBeacon 으로 보낸다. 쿠팡 링크 자체는 바꾸지 않는다(사용자는 파트너스 링크로 바로 이동).
// - 저장: 날짜·종류·키·횟수 합계만 (migrations/0002_stats.sql). IP·쿠키·브라우저 정보·사용자 ID 는 저장하지 않는다
// - 사이트맵에 없는 경로·다른 사이트에서 온 요청·검색 로봇은 세지 않는다
// - 이 함수는 쿠팡에 어떤 요청도 보내지 않는다
const BOT = /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse|facebookexternalhit|embedly|python|curl|wget|httpclient/i;
let PATHS = null; // 사이트맵의 경로
let HREF2ID = null; // 쿠팡 링크 → 상품ID (assets/go.json 을 뒤집음)

// 2026-11-26(과제 gp-1126-3): 쪽 목록을 못 읽으면(빈 목록) 담아 두지 않고 다음 요청에서 다시 읽는다.
// 전에는 한 번 빈 목록이 담기면 그 작업 공간이 살아 있는 동안 모든 방문이 '목록에 없는 쪽'으로 조용히 버려질 수 있었다
// (11/25 낮 외부 방문 기록이 1건으로 끊김 — 같은 날 skip·bot 기록은 정상이라 이 단계가 가장 유력한 후보. 확정은 아님).
async function tables(env, url) {
  if (!PATHS || !PATHS.size) {
    // 전체 쪽 목록(assets/pages.txt, 2026-11-11): 사이트맵에서 뺀 noindex 쪽도 방문·쿠팡 이동을 센다. 목록이 없으면 사이트맵
    const txt = await env.ASSETS.fetch(new URL('/assets/pages.txt', url)).then((r) => (r.ok ? r.text() : '')).catch(() => '');
    if (txt.trim()) PATHS = new Set(txt.split('\n').map((s) => s.trim()).filter(Boolean).map(norm));
    else {
      const xml = await env.ASSETS.fetch(new URL('/sitemap.xml', url)).then((r) => (r.ok ? r.text() : '')).catch(() => '');
      PATHS = new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => norm(new URL(m[1]).pathname)));
    }
    const go = await env.ASSETS.fetch(new URL('/assets/go.json', url)).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    HREF2ID = new Map(Object.entries(go).map(([id, href]) => [href, id]));
  }
}
const OLD_SITE_HOSTS = new Set(['golfprice.unclepony.com', 'golf-price.pages.dev']); // 이전한 옛 주소(2026-10-22)
const norm = (p) => (p.length > 1 ? p.replace(/\/+$/, '').replace(/\.html$/, '') : p) || '/';
const day = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); // 한국 시간 날짜
// golfvideo 영상 공개 시각(한국 시간, golfvideo src/daily.mjs SLOTS 07:30·18:00). 공개 시각부터 60분 안이면 true (techprice hit.js 와 같은 형식)
const SLOTS = [7 * 60 + 30, 18 * 60];
const afterSlot = () => { const t = new Date(Date.now() + 9 * 3600e3); const m = t.getUTCHours() * 60 + t.getUTCMinutes(); return SLOTS.some((slot) => m >= slot && m < slot + 60); };

// 유입 경로 판정 → { src: 큰 분류, kw: 검색어(넘어올 때만), url: 들어온 외부 페이지(호스트+경로) }
// - 브라우저는 보통 다른 사이트 주소를 '도메인까지만' 넘기므로 url 은 도메인만 남는 경우가 많다. 구글은 검색어를 넘기지 않는다(서치콘솔에서 확인)
// - 카카오톡·네이버 앱·인스타그램 등 앱 안 브라우저는 출처를 안 넘기는 경우가 많아, 출처가 없으면 브라우저 정보로 앱을 알아본다
// - 주소에 utm_source 가 있으면(직접 만든 공유 링크) 그것을 우선한다
const ENGINES = [
  [/gemini\.google\.com$/, 'Gemini'], [/(^|\.)google\./, '구글', 'q'], [/naver\.com$/, '네이버', 'query'], [/(daum\.net|kakao\.com)$/, '다음·카카오', 'q'],
  [/bing\.com$/, '빙', 'q'], [/(chatgpt\.com|openai\.com)$/, 'ChatGPT'], [/perplexity\.ai$/, 'Perplexity'], [/claude\.ai$/, 'Claude'],
  [/(youtube\.com|youtu\.be)$/, '유튜브'], [/(instagram\.com)$/, '인스타그램'], [/(facebook\.com|fb\.com)$/, '페이스북'], [/threads\.(net|com)$/, '스레드'],
  [/(x\.com|t\.co|twitter\.com)$/, 'X(트위터)'], [/duckduckgo\.com$/, 'DuckDuckGo', 'q'], [/yahoo\./, '야후', 'p'], [/zum\.com$/, '줌', 'query'],
];
const APPS = [ // 출처가 비었을 때 브라우저 정보로 판정
  [/KAKAOTALK/i, '카카오톡'], [/NAVER\(inapp|NAVER\//, '네이버 앱'], [/DaumApps/i, '다음 앱'], [/Instagram/i, '인스타그램'],
  [/FBAN|FBAV/i, '페이스북'], [/Line\//, '라인'], [/Band\//i, '밴드'], [/GSA\//, '구글 앱'],
];
const ANDROID_APPS = { 'com.google.android.googlequicksearchbox': '구글 앱', 'com.google.android.gm': 'Gmail', 'com.kakao.talk': '카카오톡', 'com.nhn.android.search': '네이버 앱', 'com.instagram.android': '인스타그램' };

function source(ref, host, ua, qs) {
  const utm = new URLSearchParams(qs || '');
  if (utm.get('utm_source')) {
    const camp = ['utm_source', 'utm_medium', 'utm_campaign'].map((k) => utm.get(k)).filter(Boolean).join(' / ').slice(0, 80);
    return { src: `캠페인: ${utm.get('utm_source').slice(0, 30)}`, url: camp };
  }
  if (!ref) {
    for (const [re, name] of APPS) if (re.test(ua)) return { src: name };
    return { src: '직접·북마크' };
  }
  let u;
  try { u = new URL(ref); } catch { return { src: '기타' }; }
  if (u.protocol === 'android-app:') return { src: ANDROID_APPS[u.hostname] ?? `앱: ${u.hostname.slice(0, 40)}` };
  const h = u.hostname.replace(/^(www|m)\./, '');
  if (h === host || OLD_SITE_HOSTS.has(h)) return { src: '' }; // 옛 주소에서 301 로 넘어온 경우도 사이트 안 이동
  const url = (h + (u.pathname.length > 1 ? u.pathname : '')).slice(0, 120);
  for (const [re, name, qk] of ENGINES) {
    if (re.test(h)) {
      const kw = qk ? (u.searchParams.get(qk) ?? '').trim().slice(0, 60) : '';
      return { src: name, kw, url: qk ? '' : url };
    }
  }
  return { src: h.slice(0, 60), url };
}
function device(ua) {
  if (/iPad|Tablet|(Android(?!.*Mobile))/i.test(ua)) return '태블릿';
  if (/Mobi|iPhone|Android/i.test(ua)) return '모바일';
  return 'PC';
}

// 사람이 아닌 방문·우리 방문은 통계에서 빼고 'skip'(이유별)으로만 센다.
// 2026-10-19: 유튜브·구글 링크 검사기가 영상·프로필 링크마다 2번씩 들어와 유입을 부풀린 것을 확인(비공개 영상 링크도 2번).
// - 데이터센터(클라우드) 망에서 온 방문: 링크 검사기·크롤러·서버 — 사람은 집·회사·휴대폰 망에서 온다
// - 내부 방문: /admin 에 로그인한 브라우저에 붙는 쿠키(upi_internal=1)가 있으면 사장님·관리자 방문
const DC_ASN = new Set([15169, 396982, 19527, 36040, 16509, 14618, 8075, 8068, 14061, 16276, 24940, 63949, 45102, 37963, 132203, 31898, 20473, 9009, 51167, 60781, 16265, 32934, 54113, 202425, 212238, 46606, 40021, 35916, 62567, 136907, 55990, 45090]);
function skipReason(request) {
  if (/(?:^|;\s*)upi_internal=1(?:;|$)/.test(request.headers.get('cookie') ?? '')) return '내부(관리자 브라우저)';
  const asn = request.cf?.asn;
  if (asn && DC_ASN.has(asn)) return `데이터센터 AS${asn} ${String(request.cf?.asOrganization ?? '').slice(0, 30)}`.trim();
  return '';
}

// 판매까지의 과정(journey 표, 2026-11-06 사장님): 쿠팡 클릭 한 번 = 한 줄. 유입 경로·검색어·캠페인, 이 탭의 첫 페이지·거쳐 온 페이지(최근 6쪽)·쪽수·머문 초·기기·버튼 위치.
// unclepony-ops 판매 내역(/sales)이 쿠팡 주문(누른 상품 번호·날짜)과 이 줄을 잇는다. IP·쿠키·사용자 ID 는 저장하지 않는다(시각은 분까지).
function journey(db, waitUntil, x) {
  const p = (v) => String(v ?? '').slice(0, 120);
  const j = x.j && typeof x.j === 'object' ? x.j : {};
  const tr = (Array.isArray(j.tr) ? j.tr : []).filter((t) => typeof t === 'string' && t.startsWith('/')).slice(-6).map((t) => t.slice(0, 100)).join(' → ');
  const at = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16);
  waitUntil(db.prepare('INSERT INTO journey (at, day, pid, page, src, kw, url, land, trail, steps, secs, dev, pos) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)')
    .bind(at, at.slice(0, 10), p(x.pid), p(x.page), p(x.src), p(x.kw), p(x.url), typeof j.l === 'string' ? j.l.slice(0, 120) : '', tr, Math.min(999, Number(j.n) || 0), Math.min(86400, Number(j.s) || 0), p(x.dev), p(x.pos)).run().catch(() => {}));
}

// 방문 기록이 오류로 죽으면 그 사실만 'err' 칸에 남긴다(2026-12-28 저녁 관제탑, 테크기어 49db6ff 와 같은 장치):
// 테크기어는 11/26~12/28 함수 한 줄이 지워져 캠페인·검색 유입이 33일 동안 조용히 사라졌다. 이제 data/stats 의 by.err 에 '오류 이름: 내용'이 하루 횟수로 찍힌다(개인 정보 없음).
export async function onRequestPost(ctx) {
  try {
    return await record(ctx);
  } catch (e) {
    console.error('hit 기록 오류', e);
    try {
      // 날짜는 여기서 따로 낸다 — day() 정의가 지워져도 err 는 남게(12/28 저녁 sonnet 지적)
      const d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
      const msg = String(`${e?.name ?? 'Error'}: ${e?.message ?? ''}`).replace(/[\u0000-\u001f]/g, ' ').slice(0, 80) || 'Error';
      ctx.waitUntil(ctx.env.CLICKS.prepare('INSERT INTO stats (day, kind, k, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT(day, kind, k) DO UPDATE SET n = n + 1').bind(d, 'err', msg).run().catch(() => {}));
    } catch { /* 기록도 못 하면 그냥 넘어간다 */ }
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }
}

async function record({ request, env, waitUntil }) {
  const done = new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  if (!env.CLICKS) return done;
  const url = new URL(request.url);
  const h = request.headers;
  const ua = h.get('user-agent') ?? '';
  const origin = h.get('origin');
  // Origin 이 'null'·깨진 값이면 다른 곳에서 온 신호로 보고 버린다(new URL 이 던지면 err 칸에 가짜 오류가 쌓이므로 — 테크기어 12/28 sonnet 지적)
  let originHost = '';
  try { originHost = origin ? new URL(origin).host : url.host; } catch { return done; }
  if (originHost !== url.host || BOT.test(ua)) return done;
  const skip = skipReason(request);
  if (skip) {
    const sb = await request.json().catch(() => null);
    if (sb?.t === 'pv' && sb.v) waitUntil(env.CLICKS.prepare('INSERT INTO stats (day, kind, k, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT(day, kind, k) DO UPDATE SET n = n + 1').bind(day(), 'skip', skip).run().catch(() => {}));
    // 2026-12-09 낮 관제탑: 걸러진 방문의 쿠팡 클릭도 이유별 횟수만 센다(skipout). 쿠팡 API 클릭 41 중 사이트 기록 22 — 빠진 몫이 이 필터인지 가리려고. 외부 합계에는 넣지 않는다.
    else if (sb?.t === 'out') waitUntil(env.CLICKS.prepare('INSERT INTO stats (day, kind, k, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT(day, kind, k) DO UPDATE SET n = n + 1').bind(day(), 'skipout', skip).run().catch(() => {}));
    return done;
  }
  const raw = await request.text();
  if (raw.length > 3000) return done;
  let b;
  try { b = JSON.parse(raw); } catch { return done; }
  // 깨진 본문(null·객체가 아닌 값·문자열 아닌 p)은 버린다 — 바깥에서 보낸 가짜 신호가 err 칸에 쌓이지 않게(12/28 저녁 sonnet 지적)
  if (!b || typeof b !== 'object' || (b.p != null && typeof b.p !== 'string')) return done;
  await tables(env, url);
  const path = norm(String(b.p ?? '').slice(0, 200));
  if (!PATHS.has(path)) {
    // 버린 방문 수를 남긴다(2026-11-26): 키 '목록 비어 있음' 또는 '목록에 없음|쪽 종류'. 방문 첫 페이지뷰만, 하루 합계(개인 정보 없음)
    if (b.t === 'pv' && b.v) {
      const why = PATHS.size ? `목록에 없음|${path === '/' ? '홈' : `/${path.split('/')[1] ?? ''}`.slice(0, 12)}` : '목록 비어 있음';
      waitUntil(env.CLICKS.prepare('INSERT INTO stats (day, kind, k, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT(day, kind, k) DO UPDATE SET n = n + 1').bind(day(), 'miss', why).run().catch(() => {}));
    }
    return done;
  }

  const host = url.hostname.replace(/^www\./, '');
  // 이 방문의 유입 경로: 첫 페이지의 출처·주소 조건을 브라우저 탭이 기억했다가 매 신호에 함께 보낸다(sessionStorage, 서버에 사용자 ID 없음)
  const s = source(String(b.r ?? ''), host, ua, String(b.q ?? '').slice(0, 300));
  const src = s.src || '직접·북마크';
  // 외부 유입 여부(2026-10-22 사장님: 실제 외부 유입만 보고 싶다) — 직접·북마크·카카오톡(지인)·제휴사 관리 화면·운영 페이지에서 온 것은 외부가 아님
  const ext = !/^(직접·북마크|카카오톡)$/.test(src) && !/linkprice.com|ops.unclepony.com/.test(src);
  const d = day();
  const pageKind = (p) => (p === '/' ? '홈' : `/${String(p).split('/')[1] ?? ''}`.slice(0, 12)); // 쪽 종류: 홈, /p, /g, /c, /vs …
  const rows = [];
  if (b.t === 'pv') {
    rows.push(['pv', path]);
    if (ext) rows.push(['xpv', path]); // 외부 유입 페이지뷰
    // 상품 페이지 가격 표시 상태별 페이지뷰(2026-11-07) — 키: 상태|페이지. out(페이지|상품)과 견주면 '가격 보임 vs 숨김' 쿠팡 클릭률이 나온다
    if (path.startsWith('/p/') && ['가격 보임', '가격 숨김', '링크 없음'].includes(b.ps)) rows.push(['pvprice', `${b.ps}|${path}`]);
    if (b.v) {
      rows.push(['visit', path], ['ref', src], ['refland', `${src}|${path}`], ['dev', device(ua)], ['landdev', `${pageKind(path)}|${device(ua)}|${ext ? '외부' : '직접·지인'}`], ['cty', String(request.cf?.country ?? '??').slice(0, 4)]);
      // 가이드 쪽 하나하나의 바깥 착지 기기(2026-12-19 담당 에이전트) — 키 '가이드 주소|기기'. landdev 는 쪽 종류(/g)까지만이라
      // 실험 판정 때 특정 가이드(예: 선물 가이드)의 휴대폰 착지를 빼거나 가이드별 휴대폰 이동률(journey 의 page·dev 와 견줌)을 낼 수 없었다
      if (ext && path.startsWith('/g/')) rows.push(['landgdev', `${path}|${device(ua)}`]);
      // 바깥 착지의 유입 경로×쪽 종류×기기(2026-12-22 담당 에이전트, gp-1222-2) — 키 '유입 경로|쪽 종류|기기'. refland 에는 기기가, landdev 에는 유입 경로가 없어
      // 'ChatGPT 휴대폰 손님이 어느 쪽 종류에서 빠졌나'를 가를 수 없었다. 바깥 손님만(지인·직접 뺌), 개인 정보 없음
      if (ext) rows.push(['landref', `${src}|${pageKind(path)}|${device(ua)}`.slice(0, 120)]);
      // 통과한 방문의 네트워크(ASN)·시간대 — 유튜브 링크마다 하루 2번씩 들어오는 방문이 사람인지 검사기인지 망으로 가린다(2026-10-23 관제탑, youtubeking 과 같은 형식, 개인 식별 정보 아님)
      if (request.cf?.asn) rows.push(['asn', `AS${request.cf.asn} ${String(request.cf?.asOrganization ?? '').slice(0, 30)}`.trim()]);
      // 캠페인(utm) 방문의 망|캠페인|기기(2026-10-29, techprice 6c3978a 와 같은 형식) — 영상 링크마다 2번씩 오는 방문이 같은 망·PC·공개 직후인지 가린다
      if (s.url && src.startsWith('캠페인')) rows.push(['asncamp', `${request.cf?.asn ? `AS${request.cf.asn} ${String(request.cf?.asOrganization ?? '').slice(0, 30)}`.trim() : '(망 모름)'}|${s.url}|${device(ua)}`.slice(0, 200)]);
      rows.push(['hour', new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 13)]);
      if (s.kw) rows.push(['kw', `${src}|${s.kw}`]);
      if (s.url) rows.push(['refurl', s.url]);
      // 공개 직후 자동 방문 의심 칸(2026-11-11 관제탑, techprice tp-1105-2 와 같은 형식): 유튜브 캠페인 + PC + 공개 1시간 안인 방문을 캠페인별로 따로 센다.
      // 유튜브 손님 2주 50명·쿠팡 이동 0 중 링크마다 정확히 2번씩 오는 방문이 사람인지 가리려는 것. 외부 합계에서 빼지 않는다(칸만 — 판정은 사람이)
      if (s.url && /^youtube \//.test(s.url) && device(ua) === 'PC' && afterSlot()) {
        rows.push(['ytbot', s.url]);
        // 같은 방문의 착지 쪽 종류(2026-11-29 담당 에이전트) — 키 '쪽 종류|PC'. landdev '…|PC|외부' 에서 빼면 사람으로 보이는 PC 외부 착지가 된다(11/28 PC 외부 착지 5 중 4 가 이 방문)
        rows.push(['ytbotland', `${pageKind(path)}|PC`]);
      }
    } else if (b.f) {
      // 사이트 안 이동: 앞 페이지|이 페이지 (둘 다 사이트맵 경로일 때만)
      const prev = norm(String(b.f).slice(0, 200));
      if (PATHS.has(prev) && prev !== path) {
        rows.push(['nav', `${prev}|${path}`]);
        // 이동을 일으킨 링크 묶음(2026-11-18) — 키: 묶음|앞 종류→다음 종류(예: '같은 비교 다른 상품|/p→/p'). 페이지 주소는 nav 에 있으므로 종류만
        const kind = (x) => (x === '/' ? '/' : x.match(/^\/[^/]+/)?.[0] ?? '?');
        const w = String(b.nw ?? '').replace(/[^\p{L}\p{N} ·]/gu, '').slice(0, 20);
        if (w) rows.push(['navpos', `${w}|${kind(prev)}→${kind(path)}`]);
      }
    } else if (b.nr) {
      // 앞 페이지(referrer) 없이 이어진 페이지뷰(2026-11-20) — 키: 이 탭의 바로 앞 페이지|이 페이지. 같은 페이지면 '(같은 쪽)'(새로 고침·뒤로 가기), 사이트맵 밖이면 '(모름)'
      const tp = norm(String(b.nr).slice(0, 200));
      rows.push(['navnoref', `${tp === path ? '(같은 쪽)' : PATHS.has(tp) ? tp : '(모름)'}|${path}`]);
    }
  } else if (b.t === 'out') {
    const href = String(b.h ?? '');
    const id = HREF2ID.get(href) ?? /^\/go\/([\w-]+)/.exec(href)?.[1] ?? '(알 수 없음)';
    if (s.url && src.startsWith('캠페인')) rows.push(['outcamp', `${s.url}|${id}`.slice(0, 160)]); // 영상(utm_campaign)별 쿠팡 클릭
    // 클릭 전에 사람 조작(마우스·터치·키)이 있었나(2026-10-24) — '조작 없이'는 프로그램이 누른 클릭(AI 에이전트·자동화)일 가능성. 키: 조작 여부|유입 경로
    rows.push(['outact', `${b.a === 1 ? '조작 후' : b.a === 0 ? '조작 없이' : '알 수 없음'}|${src}`]);
    rows.push(['out', `${path}|${id}`], ['outref', src], ['outdev', `${pageKind(path)}|${device(ua)}|${String(b.w ?? '기타').replace(/[^\p{L}\p{N} ·]/gu, '').slice(0, 20) || '기타'}`], ['pos', String(b.w ?? '기타').replace(/[^\p{L}\p{N} ·]/gu, '').slice(0, 20) || '기타']);
    // 기기별 쿠팡 이동을 외부·직접 으로 나눔(2026-11-28 담당 에이전트, gp-1128-1) — 키 형식이 landdev(쪽 종류|기기|외부 또는 직접·지인)와 같아 바로 나누면 기기별 이동률이 된다. outdev 는 누른 위치용으로 그대로 둔다
    rows.push(['outdevx', `${pageKind(path)}|${device(ua)}|${ext ? '외부' : '직접·지인'}`]);
    journey(env.CLICKS, waitUntil, { pid: id, page: path, src, kw: s.kw, url: s.url, j: b.j, dev: device(ua), pos: b.w });
  } else if (b.t === 'aff') {
    // 쿠팡 외 제휴 링크 클릭(예: agoda-tokyo) — 쿠팡 클릭(out)과 따로 센다
    const k = String(b.k ?? '').replace(/[^\w-]/g, '').slice(0, 40);
    if (!k) return done;
    rows.push(['aff', `${path}|${k}`], ['affref', src]);
  } else if (b.t === 'qr') {
    // PC '휴대폰으로 이어 보기' QR 상자(2026-11-22 실험): 보임·닫음 — 키: 쪽 종류|보임·닫음. 찍고 온 방문은 유입 '캠페인: qr' 로 잡힌다
    rows.push(['qr', `${pageKind(path)}|${b.k === 'close' ? '닫음' : '보임'}`]);
  } else if (b.t === 'seen') {
    // 쿠팡 버튼이 화면에 처음 보인 페이지뷰(페이지당 1회) — 키: 페이지, 그리고 처음 보인 버튼 위치
    rows.push(['seen', path], ['seendev', `${pageKind(path)}|${device(ua)}`], ['seenpos', String(b.w ?? '기타').replace(/[^\p{L}\p{N} ·]/gu, '').slice(0, 20) || '기타']);
    // 유입 경로별 '버튼 봄'(2026-10-26) — outref 와 견주면 경로별 '버튼 본 뒤 클릭률'(예: ChatGPT vs 유튜브)이 나온다
    rows.push(['seenref', src]);
  } else if (b.t === 'eng') {
    // 페이지를 떠날 때 한 번: 내려간 깊이·머문 시간 구간(정해진 이름만) — 키: 페이지|구간
    const D = ['첫 화면', '25%', '50%', '75%', '끝까지'], S = ['10초 미만', '10~30초', '30초~1분', '1~3분', '3분 이상'];
    if (D.includes(b.d)) rows.push(['depth', `${path}|${b.d}`]);
    if (S.includes(b.s)) rows.push(['stay', `${path}|${b.s}`]);
    // 쪽 종류|기기|머문 시간|쿠팡 이동 여부(2026-12-06 담당) — '10초 미만'이 빨리 사러 간 손님인지 바로 나간 손님인지 가른다
    if (S.includes(b.s)) rows.push(['stayout', `${pageKind(path)}|${device(ua)}|${b.s}|${b.o ? '이동함' : '이동 없음'}`]);
    if (!rows.length) return done;
  } else if (b.t === 'act') {
    // 페이지뷰에서 사람이 처음 조작했을 때 한 번(2026-10-23) — 키: 유입 경로|페이지. 같은 키의 pv 와 견주면 '조작 없이 열기만 한' 비율이 나온다
    rows.push(['act', `${src}|${path}`]);
  } else return done;

  const sql = 'INSERT INTO stats (day, kind, k, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT(day, kind, k) DO UPDATE SET n = n + 1';
  waitUntil(env.CLICKS.batch(rows.map(([kind, k]) => env.CLICKS.prepare(sql).bind(d, kind, k))).catch(() => {}));
  return done;
}
