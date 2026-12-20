// 상품 설정과 가격 기록으로 정적 사이트(site/)를 만든다.
// 가격 기록이 없는 상품은 구매 가이드 페이지로, 있는 상품은 가격 추이 페이지로 만든다.
// 사용: node src/build.mjs        → 실제 데이터 (data/)
//       node src/build.mjs --demo → 샘플 데이터 (data-demo/)
import { rmSync, readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, loadConfig, loadLinks, historyDir, readJson, writeText as rawWrite, todayKst } from './lib.mjs';
import { beginnerIssues, releaseIssues } from './rules.mjs';
import { loadQa, qaRelatedBlock, writeQaPages } from './qa.mjs';
import { megaNav, listBlock, buyBox, infoTable, pdTabs, itemInfo, homeHero, homeQuick, homeBest, homeBestData, endBuy } from './renew.mjs';
import { publicVideos, isShorts, isVideoId, videoIssues } from './videos.mjs';
import { writeJpPages } from './jp.mjs';

const DEMO = process.argv.includes('--demo');
const SITE = readJson(join(ROOT, 'config', 'site.json'), {});
// 사이트 주소: config/site.json url 이 먼저(2026-10-22 choicegolf.unclepony.com 으로 이전), 없으면 환경 변수 SITE_URL
const SITE_URL = (SITE.url || process.env.SITE_URL || 'https://choicegolf.unclepony.com').replace(/\/$/, '');
const SITE_NAME = SITE.name || '초이스골프';
const OUT = join(ROOT, 'site');
// 안내 문구는 config/notices.json 한 곳에서 관리한다 (고지·점수·가격 안내)
const NOTICES = readJson(join(ROOT, 'config', 'notices.json'), {});
const DISCLOSURE = NOTICES.disclosure;
// 구글 색인 회복(질문함 #44, 2026-11-11 사장님 결정): 얇은 자동 쪽 목록(config/noindex.json — src/noindex-list.mjs 가 만든다, 기준은 docs/google-index-recovery-2026-11.md).
// 여기 있는 주소는 사이트맵·llms.txt 에서 빼고 <meta name="googlebot" content="noindex,follow"> 를 붙인다. 주소는 그대로 열린다(301·404 없음).
// googlebot 만 막는 이유: 구글 품질 판단 때문의 조치이고, 쿠팡 이동이 가장 많은 ChatGPT 유입(빙 색인을 씀)은 지키기 위해. bot 을 'robots' 로 바꾸면 모든 검색엔진에 적용. 되돌리기: paths 를 비운다
const NOINDEX_CONF = readJson(join(ROOT, 'config', 'noindex.json'), {});
// 새 자동 쪽(2026-11-13 골프 상품 늘리기 재개): newAuto 가 'noindex' 면 목록(스냅숏)에 없는 자동 쪽(/p·/vs·/g 실력별·/jp 하위)도
// kept(활동 있음)·pin(사장님 지시 등 고정)에 오르기 전까지 같은 대우. 활동이 생기면 node src/noindex-list.mjs --promote 로 kept 에 올린다
const NOINDEX_LIST = new Set(NOINDEX_CONF.paths ?? []);
const NOINDEX_KEEP = new Set([...Object.keys(NOINDEX_CONF.kept ?? {}), ...Object.keys(NOINDEX_CONF.pin ?? {})]);
const AUTO_PAGE = (p) => p.startsWith('/p/') || p.startsWith('/vs/') || /^\/g\/.+-(beginner|intermediate|advanced|pro)$/.test(p) || p.startsWith('/jp/');
const NOINDEX = { has: (p) => !NOINDEX_KEEP.has(p) && (NOINDEX_LIST.has(p) || (NOINDEX_CONF.newAuto === 'noindex' && AUTO_PAGE(p))), on: NOINDEX_LIST.size > 0 || NOINDEX_CONF.newAuto === 'noindex' };
const NOINDEX_BOT = NOINDEX_CONF.bot === 'robots' ? 'robots' : 'googlebot';
// 가격 출처 상태: API 가격 기록(추이)이 하나라도 있으면 api, 매일 공식 API 로 판매가만 확인하면 refresh(config/coupang-refresh.json, 2026-11-11), 아니면 manual (링크 생성 때 확인·직접 입력)
const PRICE_MODE = (() => {
  const dir = historyDir(process.argv.includes('--demo'));
  if (existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.json') && (readJson(join(dir, f), {}).points ?? []).some((p) => (p.src ?? 'api') === 'api'))) return 'api';
  return existsSync(join(ROOT, 'config', 'coupang-refresh.json')) && !process.argv.includes('--demo') ? 'refresh' : 'manual';
})();
const PRICE_NOTE = NOTICES.price?.[PRICE_MODE];

// ---------- 콘텐츠 업데이트일 (가격 확인일과 분리) ----------
// 페이지 <main> 본문에서 가격·날짜를 뺀 내용의 지문(hash)을 config/content-state.json 에 저장하고,
// 지문이 바뀐 페이지만 '마지막 업데이트'와 sitemap lastmod 를 갱신하며 IndexNow 대기열(pending)에 넣는다.
// 가격만 바뀐 페이지는 지문이 같아서 날짜가 바뀌지 않는다.
const STATE_FILE = join(ROOT, 'config', 'content-state.json');
const prevState = readJson(STATE_FILE, null);
const SEEDING = !prevState; // 처음 만들 때는 기존 updated 값을 씨앗으로 쓰고 전송 대기열은 비워 둔다
// 지문 계산 방식 판(KEY_V). 방식을 바꾼 첫 빌드에서는 예전 방식(prevState.keyV)으로도 계산해 같으면 날짜를 그대로 두고 새 지문만 저장한다
// (방식만 바뀌어 모든 페이지 날짜가 한꺼번에 바뀌지 않게). v2(2026-10-25): 상품 수·다른 가이드 썸네일·가격대 칸·로켓배송 표시 제외
// v3(2026-10-26 gp-1026-1): 현재 판매가로 정해지는 문장·묶음(<!--pdep--> 표시: '가격별' 탭, '예산을 줄이고 싶다면', '가격대는 ○○') 제외.
// 판매가 때문에 순위·판매 가능 여부가 바뀐 것은 그대로 날짜를 바꾼다
// v4(2026-10-29 gp-1029-2): 상품 FAQ '비슷한 모델과 차이'의 '가격대는 ○○, △△입니다'(<!--pdep4-->, 10/28 d018691 에서 빠져 있던 것)와
// /jp 계산기 환율(data-rate, 매일 ECB 값) 제외. 10/29 매일 갱신에서 날짜가 바뀐 73쪽 중 11쪽이 이 두 가지뿐이었다
// v5(2026-11-03 셀프 개선): 상품 정보 표의 같은 이름 줄(브랜드 두 번)을 합친 표(<!--tbl5-->). v4 이하로 계산할 때는 <!--tbl4:…--> 의 예전 표로 바꿔 넣는다
// v6(2026-11-03 관제탑 낮): 상세 첫 화면 구매 상자 버튼(bbox-btn)도 '현재 가격 보기'↔'이 가격 보기'를 같은 것으로 본다.
// 판매가 14일 숨김이 풀리거나 걸릴 때 이 버튼 글자만 바뀌어 11/03 매일 갱신(b8e8c78) /p 85쪽 날짜가 바뀌었다(ebuy-btn 은 v1부터 맞춰 둠)
// v7(2026-12-21 site-golf-price): 상품 카드·상세의 'NEW' 표시(<span class="new-mark">)도 뺀다. 들어온 지 30일(NEW_DAYS)이 지나
// 표시만 사라질 때 본문은 그대로인데 '마지막 업데이트'가 바뀌었다(1/1 빌드 시험: 12/31→1/1 지문 바뀐 30쪽 중 /p 16쪽이 이것뿐)
const KEY_V = 7;
const pdep = (t) => (t ? `<!--pdep-->${t}<!--/pdep-->` : '');
const pdep4 = (t) => (t ? `<!--pdep4-->${t}<!--/pdep4-->` : '');
const PREV_KEY_V = prevState?.keyV ?? 1;
const state = { _설명: 'build.mjs 가 관리한다. pages: 주소별 본문 지문(h)과 콘텐츠 업데이트일(d). pending: IndexNow 로 보낼 주소(콘텐츠가 바뀐·새로 생긴·삭제된 페이지). 직접 고치지 않는다.', keyV: KEY_V, pages: {}, pending: prevState?.pending ?? [] };
const pageDates = {};
const TODAY = todayKst();
function contentKey(html, v = KEY_V) {
  const a = html.indexOf('<main');
  const b = html.indexOf('</main>');
  let main = a >= 0 && b > a ? html.slice(a, b) : html;
  // v5 표(<!--tbl5-->)는 v4 이하로 계산할 때 예전 표(<!--tbl4:base64-->)로 바꾼다(판 바뀐 첫 빌드에서 예전 지문과 같게). 아래 정리보다 먼저 해야 예전 표에도 같은 정리가 들어간다
  main =
    v >= 5
      ? main.replace(/<!--\/?tbl5-->/g, '').replace(/<!--tbl4:[A-Za-z0-9+/=]*-->/g, '')
      : main.replace(/<!--tbl5-->[\s\S]*?<!--\/tbl5-->/g, '').replace(/<!--tbl4:([A-Za-z0-9+/=]*)-->/g, (_, b) => Buffer.from(b, 'base64').toString());
  main = main
    .replace(/<div class="stickybuy cat-sb"[\s\S]*?<\/div>/g, '')
    .replace(/"pr":\d+,"pd":"[^"]*"/g, '')
    .replace(/<p class="updated"[\s\S]*?<\/p>/g, '')
    // 가격 기록에서 나오는 부분(판단 문구·그래프·통계·가격 하락 목록)은 가격만 바뀌어도 달라지므로 뺀다
    .replace(/<!--phist-->[\s\S]*?<!--\/phist-->/g, '')
    // 쿠팡 이동 주소(직접 링크·/go/ 추적 링크)는 같은 것으로 본다
    .replace(/href="(?:\/go\/[^"]*|https:\/\/link\.coupang\.com\/[^"]*)"/g, 'href="#out"')
    // 가격 표시 요소는 통째로 뺀다 (14일이 지나 가격을 숨겨도 콘텐츠 날짜가 바뀌지 않게)
    .replace(/<p class="(?:price-line|pt-won|pd-won|cc-won)[^"]*">[\s\S]*?<\/p>/g, '')
    .replace(/<span class="pshort[^"]*">[\s\S]*?<\/small><\/span>/g, '')
    .replace(/<span class="sb-t">[\s\S]*?<\/span>(?=<a)/g, '')
    .replace(/<p class="verdict[\s\S]*?<\/p>/g, '')
    .replace(/<svg class="chart"[\s\S]*?<\/svg>/g, '')
    .replace(/<section class="stats">[\s\S]*?<\/section>/g, '')
    .replace(/<section class="block drops">[\s\S]*?<\/section>/g, '')
    .replace(/\(\d+일 기록/g, '(# 기록')
    .replace(/[+-]?\d+(?:\.\d+)?%/g, '#%')
    .replace(/[\d,]+원/g, '#원')
    .replace(/\d+월 \d+일/g, '#')
    .replace(/\d+\.\d+ 확인/g, '# 확인')
    .replace(/ stale/g, '')
    .replace(/ · 오래된 가격/g, '')
    // 상세 끝 구매 상자 버튼은 가격이 숨겨지면 '현재 가격 보기'로 바뀐다 — 예전 글자로 맞춰 지문이 바뀌지 않게
    .replace(/(class="btn ebuy-btn"[^>]*>)쿠팡에서 현재 가격 보기/g, '$1쿠팡에서 이 가격 보기');
  if (v >= 6) main = main.replace(/(class="btn bbox-btn"[^>]*>)쿠팡에서 현재 가격 보기/g, '$1쿠팡에서 이 가격 보기');
  if (v >= 7) main = main.replace(/<span class="new-mark">NEW<\/span>/g, '');
  // v4 표시(<!--pdep4-->)·환율은 v3 이하로 계산할 때 표시만 지운다(판 바뀐 첫 빌드에서 예전 지문과 같게)
  main =
    v >= 4
      ? main.replace(/<!--pdep4-->[\s\S]*?<!--\/pdep4-->/g, '').replace(/ data-rate="[\d.]*"/g, '')
      : main.replace(/<!--\/?pdep4-->/g, '');
  // v3 표시(<!--pdep-->)는 v2 이하로 계산할 때 표시만 지운다(판 바뀐 첫 빌드에서 예전 지문과 같게)
  main =
    v >= 3
      ? main
          .replace(/ ?<!--pdep-->[\s\S]*?<!--\/pdep-->/g, '')
          // 상품 정보 표의 가격대 줄, 분류 목록 카드의 로켓배송 표시와 '로켓배송만' 개수도 매일 판매가·배송 정보로 바뀐다
          .replace(/<tr><th scope="row">가격대<\/th><td>[^<]*<\/td><\/tr>/g, '')
          .replace(/<span class="pc-rocket">로켓배송<\/span>/g, '')
          // 분류 목록 필터의 가격대·배송 묶음(항목과 개수가 현재 판매가·로켓배송으로 정해짐)
          .replace(/<fieldset class="plp-g"><legend>(?:가격대|배송)<\/legend>[\s\S]*?<\/fieldset>/g, '')
      : main.replace(/<!--\/?pdep-->/g, '');
  if (v >= 2)
    main = main
      // 현재 가격에서 나오는 가격대 칸(₩ 저가~프리미엄)과 정렬용 data-price 도 뺀다 (매일 가격 갱신만으로 날짜가 바뀌지 않게)
      .replace(/<span class="lvl lvl-\d"[^>]*>[\s\S]*?<\/em><\/span>/g, '')
      .replace(/ data-(?:price|lvl|rocket)="\d*"/g, '')
      // 로켓배송 표시는 쿠팡 API 가 매일 주는 배송 정보라 뺀다
      .replace(/<p class="bbox-r">[\s\S]*?<\/p>/g, '')
      .replace(/<span class="tag rocket">로켓배송<\/span>/g, '')
      // 다른 가이드 카드의 썸네일(그 가이드 1위들의 사진)과 상품 수(예: '32종 비교', '399개 상품')는 어느 분류에 상품을 하나 더해도
      // 모든 페이지에서 바뀌므로 같은 것으로 본다. 상품을 더한 분류 페이지·가이드는 목록 줄이 늘어서 지문이 그대로 바뀐다
      .replace(/<div class="gthumb">[\s\S]*?<\/div>/g, '')
      .replace(/\d+(?:~\d+)?종/g, '#종')
      .replace(/\d+개 (상품|비교 가이드)/g, '#개 $1');
  return createHash('sha1').update(main).digest('hex').slice(0, 16);
}
function writeText(path, text) {
  if (!path.endsWith('.html') || DEMO) return rawWrite(path, text);
  const canon = (text.match(/<link rel="canonical" href="([^"]*)">/) ?? [])[1];
  const url = canon?.startsWith(SITE_URL) ? canon.slice(SITE_URL.length) || '/' : null;
  if (!url || /<meta name="robots" content="noindex">/.test(text)) return rawWrite(path, text.replaceAll('%%UPD%%', TODAY).replaceAll('%%UPDL%%', TODAY.replaceAll('-', '.')));
  const h = contentKey(text);
  const old = prevState?.pages?.[url];
  const seed = (text.match(/data-seed="(\d{4}-\d\d-\d\d)"/) ?? [])[1];
  let d;
  if (old && (old.h === h || (PREV_KEY_V !== KEY_V && old.h === contentKey(text, PREV_KEY_V)))) d = old.d;
  else if (SEEDING) d = seed ?? TODAY;
  else {
    d = TODAY;
    state.pending.push({ url, kind: old ? 'updated' : 'new', d });
  }
  state.pages[url] = { h, d };
  pageDates[url] = d;
  rawWrite(path, text.replaceAll('%%UPD%%', d).replaceAll('%%UPDL%%', d.replaceAll('-', '.')));
}

// 빌드 버전: 배포된 페이지가 어느 커밋으로 만들어졌는지 하단과 /version.json 에 표시 (예전 사본을 보고 있는지 구분용)
const BUILD_COMMIT = (process.env.CF_PAGES_COMMIT_SHA || (() => {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
})()).slice(0, 7);
const ASSET_V = createHash('md5').update(readFileSync(join(ROOT, 'src', 'style.css')) + readFileSync(join(ROOT, 'src', 'app.js'))).digest('hex').slice(0, 8); // CSS·JS 내용이 바뀌면 주소도 바뀐다(브라우저 캐시로 옛 CSS 를 쓰지 않게)
const BUILD_AT = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');

const config = loadConfig();
const links = loadLinks();
const picks = readJson(join(ROOT, 'config', 'picks.json'), {});
// 판매 종료 추정(쿠팡 API 에서 5일 연속 못 찾음 → picks.json gone, src/prices/coupang-refresh.mjs): 쿠팡 링크를 숨겨 순위·목록·홈·비교에서 빠지게 한다. 상품 주소는 그대로 둔다(검색 순위 보호)
const GONE = Object.fromEntries(Object.entries(picks).filter(([, v]) => v?.gone).map(([id, v]) => [id, v.gone]));
for (const id of Object.keys(GONE)) delete links[id];
// 새 상품 표시: 추가한 날(products.json added)부터 NEW_DAYS 일 동안 'NEW'
const NEW_DAYS = 30;
const isNew = (p) => !!p?.added && (Date.parse(todayKst()) - Date.parse(p.added)) / 864e5 < NEW_DAYS;
// 초보 기준에 맞는 옵션으로 바꿀 쿠팡 상품 (config/variants.json): link 를 채우면 기존 링크·상품 정보를 대신한다
const variants = readJson(join(ROOT, 'config', 'variants.json'), {});
for (const [id, v] of Object.entries(variants)) {
  if (!v?.link) continue;
  links[id] = v.link;
  picks[id] = { ...picks[id], title: v.title ?? picks[id]?.title, price: v.price ?? null, image: v.image ?? picks[id]?.image, rocket: !!v.rocket, checked: v.checked ?? picks[id]?.checked };
}
const siteConf = readJson(join(ROOT, 'config', 'site.json'), {});
const VERIFY = [
  siteConf.googleVerification && `<meta name="google-site-verification" content="${siteConf.googleVerification}">`,
  // Bing 웹마스터 소유 확인(2026-11-19) — ChatGPT 검색이 Bing 색인을 쓴다
  siteConf.bingVerification && `<meta name="msvalidate.01" content="${siteConf.bingVerification}">`,
  siteConf.naverVerification && `<meta name="naver-site-verification" content="${siteConf.naverVerification}">`,
  `<link rel="alternate" type="application/rss+xml" title="${SITE.name ?? ''}" href="${SITE_URL}/rss.xml">`,
]
  .filter(Boolean)
  .join('\n');
const cats = config.categories;
const catName = Object.fromEntries(cats.map((c) => [c.id, c.name]));

// ---------- 유틸 ----------
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const won = (n) => `${Math.round(n).toLocaleString('ko-KR')}원`;
const shortWon = (n) => (n >= 10000 ? `${+(n / 10000).toFixed(n >= 1e6 ? 0 : 1)}만` : `${Math.round(n / 1000)}천`);
const pct = (a, b) => ((a - b) / b) * 100;
const md = (d) => `${+d.slice(5, 7)}.${+d.slice(8, 10)}`;
const addDays = (d, n) => new Date(Date.parse(d) + n * 86400e3).toISOString().slice(0, 10);

// ---------- 통계와 판단 ----------
function analyze(points) {
  const last = points.at(-1);
  const cur = last.low;
  const allMin = Math.min(...points.map((p) => p.low));
  const from30 = addDays(last.d, -30);
  const p30 = points.filter((p) => p.d >= from30);
  const avg30 = p30.reduce((s, p) => s + p.low, 0) / p30.length;
  const min30 = Math.min(...p30.map((p) => p.low));
  const prev7 = [...points].reverse().find((p) => p.d <= addDays(last.d, -7));
  const change7 = prev7 ? cur - prev7.low : null;

  let v;
  if (points.length < 7) {
    v = { cls: 'wait', label: '데이터 수집 중', text: `가격 기록이 ${points.length}일치라 아직 판단하기 이릅니다.` };
  } else if (cur <= allMin * 1.02) {
    v = { cls: 'good', label: '역대 최저가 근처', text: `기록된 최저가(${won(allMin)})와 2% 이내입니다. 사기 좋은 때예요.` };
  } else if (cur <= avg30 * 0.95) {
    v = { cls: 'good', label: '평소보다 저렴', text: `최근 30일 평균보다 ${Math.abs(pct(cur, avg30)).toFixed(1)}% 낮습니다.` };
  } else if (cur >= avg30 * 1.05) {
    v = { cls: 'bad', label: '평소보다 비쌈', text: `최근 30일 평균보다 ${pct(cur, avg30).toFixed(1)}% 높습니다. 조금 기다려 보세요.` };
  } else {
    v = { cls: 'mid', label: '평균 수준', text: `최근 30일 평균(${won(avg30)})과 비슷한 가격입니다.` };
  }
  return { cur, last, allMin, avg30, min30, change7, verdict: v, days: points.length };
}

// ---------- 가격 그래프 (SVG) ----------
function chart(points, allMin) {
  const pts = points.slice(-180);
  const W = 720, H = 260, L = 56, R = 16, T = 16, B = 32;
  const lows = pts.map((p) => p.low);
  let lo = Math.min(...lows), hi = Math.max(...lows);
  const pad = Math.max((hi - lo) * 0.12, hi * 0.01);
  lo -= pad; hi += pad;
  const x = (i) => L + (pts.length === 1 ? (W - L - R) / 2 : (i / (pts.length - 1)) * (W - L - R));
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.low).toFixed(1)}`).join('');
  const area = `${line}L${x(pts.length - 1).toFixed(1)},${H - B}L${x(0).toFixed(1)},${H - B}Z`;
  const grid = [0, 0.5, 1].map((f) => {
    const v = lo + (hi - lo) * f;
    return `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${shortWon(v)}</text>`;
  });
  const xi = [...new Set([0, Math.floor((pts.length - 1) / 2), pts.length - 1])];
  const xl = xi.map((i) => `<text class="axis" x="${x(i)}" y="${H - 10}" text-anchor="middle">${md(pts[i].d)}</text>`);
  const minY = y(allMin);
  const lastI = pts.length - 1;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="최근 ${pts.length}일 최저가 추이">
${grid.join('')}
<path class="area" d="${area}"/>
<path class="line" d="${line}"/>
<line class="minline" x1="${L}" x2="${W - R}" y1="${minY}" y2="${minY}"/>
<text class="minlabel" x="${W - R}" y="${minY - 6}" text-anchor="end">역대 최저 ${won(allMin)}</text>
<circle class="dot" cx="${x(lastI)}" cy="${y(pts[lastI].low)}" r="4.5"/>
${xl.join('')}
</svg>`;
}

// ---------- 레이아웃 ----------
const SEARCH_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><line x1="15.5" y1="15.5" x2="21" y2="21" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
function catIcon(c) {
  const e = entries.find((x) => x.p.category === c.id);
  const src = e && imageOf(e.p.id, e.hist);
  return src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" width="212" height="212">` : `<span>${esc(c.name.slice(0, 1))}</span>`;
}
function header() {
  const catLinks = cats
    .map((c) => `<a href="/c/${c.id}"><span class="ci">${catIcon(c)}</span>${esc(c.name)}<small>${entries.filter((e) => e.p.category === c.id).length}</small></a>`)
    .join('');
  return `<div class="util"><div class="wrap util-in"><span>${DISCLOSURE}</span><nav><a href="/about">운영 안내</a></nav></div></div>
${DEMO ? '<p class="demo">샘플 데이터로 만든 미리보기입니다. 표시된 가격은 실제 가격이 아닙니다.</p>' : ''}
<header class="hd"><div class="wrap hd-in">
<a class="logo" href="/" aria-label="${esc(SITE_NAME)} 홈"><span class="logo-emb"><img src="/assets/logo-mark.png" width="48" height="48" alt=""></span><span class="logo-txt"><span class="logo-name">${esc(SITE.logoBefore ?? '')}<b>${esc(SITE.logoAccent ?? SITE_NAME)}</b>${esc(SITE.logoAfter ?? '')}</span>${SITE.logoSub ? `<small class="logo-sub">${esc(SITE.logoSub)}</small>` : ''}</span></a>
<form class="search" action="/search" role="search" autocomplete="off">
<input type="search" name="q" id="q" placeholder="찾는 골프용품을 검색해 보세요 (예: 드라이버, 프로V1)" aria-label="골프용품 검색">
<button type="submit" aria-label="검색">${SEARCH_ICON}</button>
<div class="suggest" id="suggest" hidden></div>
</form>
<div class="hd-icons">
<button type="button" class="hd-ico" id="recentBtn"><span class="hd-ico-i"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>최근 본 상품<b id="recentCount"></b></button>
<a class="hd-ico" href="/#guides"><span class="hd-ico-i"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 19V11M12 19V5M19 19v-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></span>비교 가이드</a>
<div class="recent-panel" id="recentPanel" hidden></div>
</div>
</div></header>
${megaNav(rctx())}`;
}

// 공유 미리보기 이미지(카카오톡·커뮤니티·SNS): 쿠팡 썸네일을 큰 크기(492)로
const bigImage = (src) => (src ? src.replace('/212x212ex/', '/492x492ex/') : '');
const BRAND_OG = `${SITE_URL}/assets/og.png`; // 1200×630
function ogImageFor(path) {
  if (path === '/' || path === '/jp' || path.startsWith('/jp/') || path === '/qa' || path.startsWith('/qa/')) return BRAND_OG; // 첫 화면·일본 정가 비교·초보 Q&A: 상품 사진 대신 로고 공유 이미지
  if (VS_OG[path]) return bigImage(imageOf(VS_OG[path], entryById[VS_OG[path]]?.hist));
  const m = path.match(/^\/p\/(.+)$/);
  if (m) return bigImage(imageOf(m[1], entryById[m[1]]?.hist));
  const g = pageGuides.find((x) => path === `/g/${x.slug}` || path.startsWith(`/g/${x.slug}-`));
  const skill = g && Object.entries(SKILL_EN).find(([, en]) => path === `/g/${g.slug}-${en}`)?.[0];
  const top = g ? (skill ? rankedPicks(g).find((pk) => pk.skill === skill) : rankedPicks(g)[0]) : null;
  if (top) return bigImage(imageOf(top.id, byId[top.id]?.hist));
  const gift = GIFT_PAGES.find((x) => path === `/g/${x.slug}`)?.items[0];
  if (gift) return bigImage(imageOf(gift.id, byId[gift.id]?.hist));
  const c = cats.find((x) => path === `/c/${x.id}`);
  const first = c ? pageGuides.find((x) => guideCat(x)?.id === c.id) : pageGuides[0];
  const pk = first && rankedPicks(first)[0];
  return pk ? bigImage(imageOf(pk.id, byId[pk.id]?.hist)) : '';
}
function layout({ title, desc, path, body, recent, ld = [], raw = false }) {
  const full = raw || title === SITE_NAME ? title : `${title} | ${SITE_NAME}`;
  const ogImg = ogImageFor(path);
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="build" content="${BUILD_COMMIT} ${BUILD_AT}">
<title>${esc(full)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE_URL}${path}">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${SITE_URL}${path}">
<meta property="og:site_name" content="${esc(SITE_NAME)}">
<meta property="og:locale" content="ko_KR">
${ogImg ? `<meta property="og:image" content="${esc(ogImg)}">\n<meta property="og:image:width" content="${ogImg === BRAND_OG ? 1200 : 492}">\n<meta property="og:image:height" content="${ogImg === BRAND_OG ? 630 : 492}">\n<meta name="twitter:card" content="summary_large_image">` : '<meta name="twitter:card" content="summary">'}
${DEMO ? '<meta name="robots" content="noindex">' : path === '/' ? VERIFY : NOINDEX.has(path) ? `<meta name="${NOINDEX_BOT}" content="noindex,follow">` : ''}
<link rel="stylesheet" href="/assets/style.css?v=${ASSET_V}">
<link rel="icon" href="/assets/icon-48.png" sizes="48x48" type="image/png">
<link rel="apple-touch-icon" href="/assets/icon-180.png">
${ld.map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, '\\u003c')}</script>`).join('\n')}
</head>
<body>
${header()}
<main class="wrap"${recent ? ` data-recent="${esc(JSON.stringify(recent))}"` : ''}>
${body}
</main>
<footer class="wrap foot">
<p>${DISCLOSURE}</p>
<p>${PRICE_NOTE} 구매 전 판매 페이지에서 가격과 옵션을 꼭 확인하세요.</p>
<p>점수는 이 사이트의 주관적인 참고 점수이며 공식 평가가 아닙니다. 상품 이미지는 쿠팡 파트너스가 제공하는 이미지입니다.</p>
<p class="family"><a href="/qa">골프 초보 Q&amp;A</a> · <a href="/about">운영 안내·운영자 소개</a></p>
<p class="contact">협업·광고 문의 <a href="mailto:golfpricedev@gmail.com">golfpricedev@gmail.com</a></p>
<p class="build">사이트 버전 ${BUILD_AT} (KST) · ${BUILD_COMMIT || 'local'}</p>
</footer>
<script src="/assets/app.js?v=${ASSET_V}" defer></script>
</body>
</html>
`;
}

// 구조화 데이터 (리뷰·평점 스키마는 직접 사용 리뷰가 아니므로 넣지 않는다)
const crumbLd = (items) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: `${SITE_URL}${path}` })),
});
const listLd = (name, ids) => ({
  '@context': 'https://schema.org',
  '@type': 'ItemList',
  name,
  numberOfItems: ids.length,
  itemListElement: ids.map((id, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE_URL}/p/${id}`, name: config.products.find((p) => p.id === id)?.name })),
});
// 상품 쪽 구조화 자료(2026-11-22 관제탑): Product + Offer. 평점·리뷰는 넣지 않는다(없는 것을 지어내지 않음).
// 가격은 화면에 보일 때(판매처 링크가 있고 최근 확인한 가격)만 offers 로 넣는다. <head> 에 들어가므로 콘텐츠 지문(본문 <main>)에는 영향이 없다.
// 근거: ChatGPT 쇼핑·Bing 이 상품 선택 자료로 가격·설명 구조화 자료를 쓴다고 밝혔는데 상품 쪽에 Product 자료가 없었다.
// 12/10 실험: 상품 id 글자 코드 합이 짝수인 상품만 구조화 자료에서 offers 를 뺀다(같은 사이트·같은 주 안의 반반 비교, sonnet 검토).
// 분석 때 같은 식으로 나눈다: [...id].reduce((a, c) => a + c.codePointAt(0), 0) % 2 === 0 → 뺀 쪽. 끝내려면 이 함수가 false 를 돌려주게.
const noOfferLd = (id) => [...id].reduce((a, c) => a + c.codePointAt(0), 0) % 2 === 0;
const productLd = (p, hist) => {
  const sp = sellable(p.id) && !GONE[p.id] ? freshPrice(p.id) : null;
  const img = bigImage(imageOf(p.id, hist));
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.name,
    brand: { '@type': 'Brand', name: p.name.split(' ')[0] },
    ...(catName[p.category] ? { category: catName[p.category] } : {}),
    ...(img ? { image: img } : {}),
    ...(p.summary ? { description: String(p.summary).slice(0, 300) } : {}),
    url: `${SITE_URL}/p/${p.id}`,
    // 2026-12-10 저녁 관제탑 실험(#86 예정): offers(가격·판매자 '쿠팡')를 뺀다. 11/22 이 자료를 넣은 주부터 ChatGPT 손님의 상품 쪽 착지가
    // 주 18 → 11 → 5 로 줄었는데 ChatGPT-User 의 상품 쪽 읽기는 16~32 로 그대로였다(홈기어도 13 → 1 → 3, 읽기 19~22).
    // 가설(11/22 변경 묶음 중 하나 — 가격 상자 위로·고정 버튼과 섞임): 판매자가 쿠팡인 상품 자료가 답변 화면 쇼핑 카드로 쓰여 우리 쪽 링크가 덜 눌림.
    // 되돌리기: git revert(또는 noOfferLd 가 false 를 돌려주게).
    ...(sp && !noOfferLd(p.id) ? { offers: { '@type': 'Offer', price: sp.won, priceCurrency: 'KRW', url: `${SITE_URL}/p/${p.id}`, seller: { '@type': 'Organization', name: '쿠팡' } } } : {}),
  };
};
const ymd = (d) => (d ? d.replaceAll('-', '.') : '');
// 날짜는 페이지를 쓸 때 본문 지문으로 정한다 (d 는 처음 기록할 때의 씨앗)
const updatedTag = (d) => `<p class="updated"${d ? ` data-seed="${d}"` : ''}>마지막 업데이트 <time datetime="%%UPD%%">%%UPDL%%</time></p>`;
const max2 = (...ds) => ds.filter(Boolean).sort().at(-1);
const imageOf = (id, hist) => hist?.latest?.image ?? picks[id]?.image;
// 확인일 기준 쿠팡 판매가 (API 가격 기록이 있으면 그 값을 우선)
const PRICE_DATE = SITE.priceCheckedAt ?? '';
const priceDateLabel = PRICE_DATE ? `${+PRICE_DATE.slice(5, 7)}.${+PRICE_DATE.slice(8, 10)}` : '';
const pickPrice = (id) => picks[id]?.price ?? null;
// 순서용 기준 가격(2026-11-08 gp-1108-1): 동점 순위 정리·결론의 예산 추천·'가장 싸게 시작하려면' 모델 고르기에만 쓴다.
// 매일 쿠팡 갱신이 판매가를 바꾸면 동점 모델 순서가 뒤집혀 '같은 단계 1위'·비교 상대·결론 표가 바뀌고 /p 100쪽 넘게 날짜가 바뀌었다
// (11/06→11/07 시험: 지문 바뀐 쪽 131. ±5% 기준은 131 그대로 — 순서를 뒤집는 변동이 대개 10~30%, ±30% 는 43).
// 판매가가 ±30% 넘게 바뀌거나 월요일(주 1회 정기, rebaseline --weekly 와 같은 날)에만 오늘 값으로 다시 정한다.
// 보이는 판매가·확인일·제목 가격대·가격 단계는 그대로 현재 판매가(pickPrice·freshPrice)다.
// config/price-basis.json 은 build.mjs 가 관리하고 매일 갱신 커밋(git add config)이 이어받는다. 되돌리기: orderPrice 를 pickPrice 로 바꾸면 된다
const BASIS_FILE = join(ROOT, 'config', 'price-basis.json');
const BASIS_BAND = 0.3;
const BASIS_WEEKLY = new Date(Date.parse(todayKst())).getUTCDay() === 1;
const basisPrev = readJson(BASIS_FILE, {})?.items ?? {};
const basis = {};
let basisMoved = 0;
for (const [id, v] of Object.entries(picks)) {
  const cur = v?.price;
  if (!cur) continue;
  const b = basisPrev[id];
  if (b?.won && (b.won === cur || (!BASIS_WEEKLY && Math.abs(cur - b.won) / b.won <= BASIS_BAND))) basis[id] = b;
  else {
    basis[id] = { won: cur, d: todayKst() };
    if (b?.won) basisMoved++;
  }
}
const orderPrice = (id) => basis[id]?.won ?? pickPrice(id);
const BUILD_DAY = todayKst();
const PRICE_STALE_DAYS = NOTICES.priceStaleDays ?? 14; // 확인한 지 이보다 오래된 가격은 숨기고 '현재 가격 보기' 버튼만 보여 준다
const dayLabel = (d) => `${+d.slice(5, 7)}월 ${+d.slice(8, 10)}일`;
const daysAgo = (d) => Math.round((Date.parse(BUILD_DAY) - Date.parse(d)) / 864e5);
// 보여 줄 가격: 가격 이력(data/history: 직접 입력·API)과 링크 생성 때 확인한 판매가 중 가장 최근 것
const SRC_LABEL = { api: '최근 최저가', manual: '쿠팡 판매가', link: '쿠팡 판매가' };
function shownPrice(id) {
  if (!links[id] && !entryById[id]?.hist?.latest?.link) return null;
  const last = entryById[id]?.hist?.points?.at(-1);
  const pk = picks[id];
  const snap = pk?.price ? { won: pk.price, d: pk.checked ?? PRICE_DATE, kind: 'link' } : null;
  const hist = last ? { won: last.low, d: last.d, kind: last.src ?? 'api', allMin: entryById[id]?.a?.allMin } : null;
  if (hist && (!snap || hist.d >= snap.d)) return hist;
  return snap;
}
// 화면에 보여도 되는 가격 (확인한 지 PRICE_STALE_DAYS 이내)
const freshPrice = (id) => {
  const sp = shownPrice(id);
  return sp && daysAgo(sp.d) <= PRICE_STALE_DAYS ? sp : null;
};
function priceLine(id, cls = 'price-line') {
  const sp = freshPrice(id);
  if (!sp) return !shownPrice(id) && extOf(id) ? `<p class="${cls} none"><small>쿠팡 판매처 없음 · 가격 정보 없음</small></p>` : '';
  return `<p class="${cls}"><b>${won(sp.won)}</b><small>${SRC_LABEL[sp.kind] ?? '쿠팡 판매가'} · ${dayLabel(sp.d)} 확인 · 현재 가격과 다를 수 있음</small></p>`;
}
const priceShort = (id) => {
  const sp = freshPrice(id);
  return sp ? `<span class="pshort">${won(sp.won)}<small>${+sp.d.slice(5, 7)}.${+sp.d.slice(8, 10)} 확인</small></span>` : '';
};
// 가격 단계: 아이템(카테고리)별 가격 구간(priceBands) 기준 저가·중가·고가·프리미엄 (숫자 가격은 표시하지 않음)
const LEVELS = ['', '저가', '중가', '고가', '프리미엄'];
const SKILLS = ['초심자', '중급', '고급', '프로'];
function priceLevel(id) {
  const p = pickPrice(id);
  const prod = config.products.find((x) => x.id === id);
  const bands = cats.find((c) => c.id === prod?.category)?.priceBands;
  if (!p || !bands) return null;
  const n = p < bands[0] ? 1 : p < bands[1] ? 2 : p < bands[2] ? 3 : 4;
  return { n, label: LEVELS[n], marks: '₩'.repeat(n) };
}
const skillOf = (id) => {
  for (const g of guides) {
    const pk = g.picks.find((x) => x.id === id);
    if (pk?.skill) return pk.skill;
  }
  return null;
};
const skillBadge = (id) => {
  const s = skillOf(id);
  return s ? `<span class="skill sk-${SKILLS.indexOf(s) + 1}">${s}</span>` : '';
};
// 가격대 표시: 지도·리뷰 사이트처럼 ₩ 네 칸 중 채운 칸만 진하게(글자 라벨은 화면 읽기·툴팁으로)
const lvlHtml = (n, label) => `<span class="lvl lvl-${n}" title="가격대: ${label}"><i>${'₩'.repeat(n)}</i><s>${'₩'.repeat(4 - n)}</s><em>${label}</em></span>`;
const levelBadge = (id) => {
  const lv = priceLevel(id);
  return lv ? lvlHtml(lv.n, lv.label) : '';
};
// 가격 수준 + 쿠팡 링크
// 쿠팡에 없는 상품: 공식몰 등 다른 판매처 일반 링크(제휴 아님)
// 쿠팡으로 나가는 주소: 클릭 추적(config/site.json clickTracking)을 켜면 /go/{상품ID} 를 거친다 (Pages Functions 가 클릭 수만 세고 302 이동)
const CLICK_TRACKING = SITE.clickTracking === true && !process.argv.includes('--demo');
const rawLink = (id) => links[id] ?? entryById[id]?.hist?.latest?.link ?? null;
const outHref = (id) => (rawLink(id) ? (CLICK_TRACKING ? `/go/${encodeURIComponent(id)}` : rawLink(id)) : null);
const extOf = (id) => config.products.find((x) => x.id === id)?.external ?? null;
function levelLink(id, hist, extra = '쿠팡에서 가격 보기 ›') {
  const lv = priceLevel(id);
  const link = outHref(id);
  const ext = extOf(id);
  if (!link && ext) {
    return `<a class="lvl-link" href="${esc(ext.url)}" target="_blank" rel="nofollow noopener"><span class="lvl lvl-0">${lv ? `<i>${lv.marks}</i><em>${lv.label}</em>` : '공식몰 확인'}</span><small>${esc(ext.store)} ›</small></a>`;
  }
  if (!lv) return '';
  const inner = `${lvlHtml(lv.n, lv.label)}${link ? `<small>${extra}</small>` : ''}`;
  return link ? `<a class="lvl-link" href="${esc(link)}" target="_blank" rel="sponsored nofollow noopener">${inner}</a>` : `<span class="lvl-link">${inner}</span>`;
}
function priceTag(id, a, cls = 'pt-price') {
  const b = skillBadge(id) + levelBadge(id);
  return b ? `<p class="${cls} tierline">${b}</p>` : '';
}

// ---------- 투어·뉴스 소식, 설명 그림 ----------
const news = readJson(join(ROOT, 'config', 'news.json'), {});
const NEWS_NOTE = '선수 사용 정보는 보도 시점 기준이며, 선수의 장비는 대회마다 바뀔 수 있습니다. 해당 선수가 이 사이트나 판매 상품을 추천하는 것은 아닙니다.';
function newsBlock(id, heading = 'h2') {
  const items = news[id];
  if (!items?.length) return '';
  return `<section class="news"><${heading}>투어·뉴스 소식</${heading}><ul>${items
    .map(
      (n) =>
        `<li>${esc(n.text)} <a class="src" href="${esc(n.url)}" target="_blank" rel="nofollow noopener">출처: ${esc(n.source)}, ${esc(n.date)}</a></li>`,
    )
    .join('')}</ul><p class="note">${NEWS_NOTE}</p></section>`;
}
const FIGURE_BY_CATEGORY = { driver: 'driver-loft', putter: 'putter-shapes', ball: 'ball-layers', shoes: 'shoe-soles', rangefinder: 'slope' };
const figCache = {};
function figure(category) {
  const name = FIGURE_BY_CATEGORY[category];
  if (!name) return '';
  figCache[name] ??= readFileSync(join(ROOT, 'src', 'figures', `${name}.svg`), 'utf8');
  return `<figure class="fig">${figCache[name]}</figure>`;
}

function buyButton(id, hist) {
  const link = outHref(id);
  const ext = extOf(id);
  if (!link && ext) {
    return `<p class="linked">판매처: ${esc(ext.store)} (쿠팡에 국내 정품 판매가 없어 다른 판매처로 연결합니다)</p>
<a class="btn ext" href="${esc(ext.url)}" target="_blank" rel="nofollow noopener">${esc(ext.store)}에서 가격·재고 보기</a>
<p class="note">위 버튼은 제휴 링크가 아니며, 이 사이트는 이 링크로 수수료를 받지 않습니다. 가격·재고는 판매처에서 확인하세요.</p>`;
  }
  if (!link) return '';
  const linked = links[id] ? picks[id]?.title : hist?.latest?.title;
  return `${linked ? `<p class="linked">연결 상품: ${esc(linked)}</p>` : ''}
<a class="btn" href="${esc(link)}" target="_blank" rel="sponsored nofollow noopener">쿠팡에서 현재 가격 보기</a>
<p class="note">위 버튼은 쿠팡 파트너스 링크입니다.</p>`;
}

function card({ p, hist, a }) {
  const image = imageOf(p.id, hist);
  const img = image
    ? `<img src="${esc(image)}" alt="${esc(p.name)}" loading="lazy" decoding="async" width="212" height="212">`
    : `<span class="ph">${esc(catName[p.category]?.slice(0, 1) ?? '⛳')}</span>`;
  let info;
  if (a) {
    const ch =
      a.change7 == null || a.change7 === 0
        ? ''
        : `<span class="${a.change7 < 0 ? 'down' : 'up'}">${a.change7 < 0 ? '▼' : '▲'} ${won(Math.abs(a.change7))} (7일)</span>`;
    info = `<span class="badge ${a.verdict.cls}">${a.verdict.label}</span>
<h3>${esc(p.name)}</h3>
<p class="price">${won(a.cur)}</p>
<p class="meta">${ch}</p>`;
  } else {
    info = `<span class="badge wait">구매 가이드</span>
<h3>${esc(p.name)}</h3>
<p class="meta">${esc(p.points?.[0] ?? '')}</p>`;
  }
  return `<a class="card" href="/p/${p.id}"><div class="thumb">${img}</div><div class="info">${info}</div></a>`;
}

const grid = (items) => `<div class="grid">${items.map(card).join('')}</div>`;

// ---------- 쿠팡 링크 비율 검사 (60% 이상 유지) ----------
{
  const total = config.products.length;
  const coupang = config.products.filter((p) => links[p.id]).length;
  const ratio = coupang / total;
  console.log(`쿠팡 링크 상품 ${coupang}/${total} (${(ratio * 100).toFixed(1)}%)`);
  if (ratio < 0.6) {
    console.error('쿠팡 링크 상품 비율이 60% 미만입니다. 쿠팡 상품을 늘리거나 다른 판매처 상품을 줄이세요.');
    process.exit(1);
  }
}

// ---------- 데이터 읽기 ----------
const dir = historyDir(DEMO);
const entries = config.products.map((p) => {
  const hist = readJson(join(dir, `${p.id}.json`));
  return { p, hist, a: hist?.points?.length ? analyze(hist.points) : null };
});
const tracked = entries.filter((e) => e.a);
const entryById = Object.fromEntries(entries.map((e) => [e.p.id, e]));
const updated = tracked.map((e) => e.a.last.d).sort().at(-1) ?? todayKst();

rmSync(OUT, { recursive: true, force: true });
writeText(join(OUT, 'assets', 'style.css'), readFileSync(join(ROOT, 'src', 'style.css'), 'utf8'));
writeText(join(OUT, 'assets', 'app.js'), readFileSync(join(ROOT, 'src', 'app.js'), 'utf8'));
// PC 손님용 '휴대폰으로 이어 보기' QR(2026-11-22 사장님 승인, 질문함 #68): app.js 가 넓은 PC 화면에서만 받는다. qrcode-generator 1.4.4(MIT)
writeText(join(OUT, 'assets', 'qr.js'), readFileSync(join(ROOT, 'src', 'vendor', 'qrcode.js'), 'utf8'));
// 로고(2026-10-23 사장님 그림: 조랑말+골프클럽, 'CHOICE GOLF'): 머리글 그림·아이콘(탭·홈 화면)·공유 이미지. 만든 방법: README '로고'
for (const f of ['logo-mark.png', 'icon-48.png', 'icon-180.png', 'icon-512.png', 'og.png']) copyFileSync(join(ROOT, 'src', 'figures', f), join(OUT, 'assets', f));
copyFileSync(join(ROOT, 'src', 'figures', 'icon-48.png'), join(OUT, 'favicon.ico')); // /favicon.ico 를 바로 찾는 브라우저·검색엔진용(PNG 내용, 대부분 읽음)
// 검색엔진용 로고 그림(구조화 데이터 Organization.logo 는 PNG 를 권장): src/figures/logo-512.png
if (existsSync(join(ROOT, 'src', 'figures', 'logo-512.png'))) copyFileSync(join(ROOT, 'src', 'figures', 'logo-512.png'), join(OUT, 'assets', 'logo.png'));

// ---------- 비교·추천 가이드 데이터와 타일 ----------
const guides = readJson(join(ROOT, 'config', 'guides.json'), { guides: [] }).guides;
for (const g of guides) for (const pk of g.picks) if (variants[pk.id]?.link && variants[pk.id].specs) pk.specs = variants[pk.id].specs;
// 출시 칸 형식 검사: 'YYYY년' 또는 빈 값 (모르는 연도는 지어내지 않고 비워 둔다)
{
  const bad = guides.flatMap((g) => releaseIssues(g).map((r) => `  ${g.slug} · ${r.id}: "${r.value}"`));
  if (bad.length) {
    console.error(`출시 칸은 "YYYY년" 형식이거나 비워 두어야 합니다:\n${bad.join('\n')}`);
    process.exit(1);
  }
}
const byId = Object.fromEntries(entries.map((e) => [e.p.id, e]));
const SCORE_NOTE = NOTICES.score;
const avg = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const dots = (n) => `<span class="dots" aria-label="5점 중 ${n}점">${'●'.repeat(n)}<i>${'●'.repeat(5 - n)}</i></span>`;
function guideTile(g) {
  const imgs = rankedPicks(g).map((pk) => imageOf(pk.id, byId[pk.id].hist)).filter(Boolean).slice(0, 4);
  return `<a class="gcard" href="/g/${g.slug}">
<div class="gthumb">${imgs.map((src) => `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" width="212" height="212">`).join('')}</div>
<div class="ginfo"><span class="badge good">${rankedPicks(g).length}종 비교</span><h3>${esc(g.title)}</h3><p>${esc(g.desc)}</p></div>
</a>`;
}
const guideGrid = (list) => `<div class="ggrid">${list.map(guideTile).join('')}</div>`;

const shortTitle = (t) => t.split(':')[0].trim();
// 쿠팡 링크(또는 API 기록 링크)가 있는 상품만 순위·대표 모델·실력별 페이지에 넣는다. 공식몰만 있는 상품은 '판매처 없음' 참고 목록으로
const sellable = (id) => !!(links[id] ?? byId[id]?.hist?.latest?.link);
// 다른 가이드에 합쳐진 가이드(mergeInto)는 따로 페이지를 만들지 않는다
const pageGuides = guides.filter((g) => !g.mergeInto);
// 시즌 선물 가이드 (config/gifts.json): 이미 가이드에 있고 쿠팡 링크가 있는 상품만, 예산 구간은 확인한 쿠팡 판매가로 빌드 때 나눈다
const GIFT_PAGES = DEMO
  ? []
  : (readJson(join(ROOT, 'config', 'gifts.json'), { pages: [] }).pages ?? []).map((gp) => {
      const items = gp.items.filter((it) => byId[it.id] && sellable(it.id) && guides.some((g) => g.slug === it.guide && g.picks.some((pk) => pk.id === it.id)));
      const n = String(items.length);
      return { ...gp, items, title: gp.title.replace('{n}', n), desc: gp.desc.replace('{n}', n) };
    });
// 초보 Q&A 글 (content/qa, src/qa.mjs): 검사를 통과한 글만 게시하고, 관련 가이드 페이지에서 연결한다
const QA = loadQa(new Set(pageGuides.map((g) => g.slug)));
if (QA.bad.length) console.warn(`경고: 게시하지 않은 초보 Q&A 글 ${QA.bad.length}편\n${QA.bad.map((x) => `  ${x}`).join('\n')}`);
// 유튜브 관련 영상 (config/videos.json ← node src/videos-sync.mjs): 공개된 영상만, 클릭하면 그때 유튜브 플레이어를 불러온다
const VIDEOS = readJson(join(ROOT, 'config', 'videos.json'), {});
{
  const bad = videoIssues(VIDEOS, new Set(pageGuides.map((g) => g.slug)));
  if (bad.length) console.warn(`경고: config/videos.json 형식 문제 ${bad.length}건 (해당 영상은 그대로 두고 빌드 계속)\n${bad.map((x) => `  ${x}`).join('\n')}`);
}
function videoBlock(g) {
  const list = publicVideos(VIDEOS[g.slug]).filter((v) => isVideoId(v.id) && v.title);
  if (!list.length) return '';
  const card = (v) => {
    const sh = isShorts(v);
    const url = sh ? `https://www.youtube.com/shorts/${v.id}` : `https://www.youtube.com/watch?v=${v.id}`;
    return `<figure class="vcard${sh ? ' vshort' : ''}"><a class="vplay" href="${url}" data-yt="${esc(v.id)}" target="_blank" rel="noopener" aria-label="${esc(v.title)} 영상 재생"><img src="https://i.ytimg.com/vi/${esc(v.id)}/hqdefault.jpg" alt="" loading="lazy" decoding="async" width="480" height="360"><span class="vbtn" aria-hidden="true"></span>${sh ? '<span class="vtag">쇼츠</span>' : ''}</a><figcaption><a href="${url}" target="_blank" rel="noopener">${esc(v.title)}</a></figcaption></figure>`;
  };
  const long = list.filter((v) => !isShorts(v));
  const shorts = list.filter(isShorts);
  return `<section id="videos" class="videos"><h2>관련 영상 <small>${esc(SITE.youtubeName ?? `${SITE_NAME} 유튜브`)}</small></h2><div class="vrow">${[...long, ...shorts].map(card).join('')}</div>${SITE.youtube ? `<a class="more-link" href="${esc(SITE.youtube)}" target="_blank" rel="noopener">유튜브 채널에서 더 보기 ›</a>` : ''}</section>`;
}
const mergedInto = (g) => guides.filter((m) => m.mergeInto === g.slug);
// 실력 단계가 다른 제품끼리는 한 줄로 세우지 않는다: 같은 단계 안에서의 순위만 쓴다
const skillIdx = (pk) => (pk.skill ? SKILLS.indexOf(pk.skill) : 9);
const totalScore = (pk) => (pk.scores?.length ? avg(pk.scores) : 0);
function stageRank(g, id) {
  const pk = g.picks.find((x) => x.id === id);
  if (!pk || !sellable(id)) return null;
  if (warned(g, pk)) return { r: null, n: 0, skill: pk.skill ?? null, warn: true, label: '옵션 확인 필요' };
  const same = rankedPicks(g).filter((x) => (x.skill ?? null) === (pk.skill ?? null) && !warned(g, x));
  const r = same.findIndex((x) => x.id === id) + 1;
  return { r, n: same.length, skill: pk.skill ?? null, label: pk.skill ? `${pk.skill} 추천 ${r}위` : `${same.length}종 중 ${r}위` };
}
// 남녀 공용 표시: 여성 가이드에 넣은 남성용·공용 사양
const unisexBadge = (pk) => (pk?.unisex ? '<span class="tag unisex">남녀 공용 추천</span>' : '');
// 출시 연도(사양 행 '출시' 또는 '세대')
function yearOf(g, pk) {
  const i = (g.specRows ?? []).findIndex((r) => /출시|세대/.test(r));
  const m = i >= 0 ? String(pk.specs?.[i] ?? '').match(/(20\d\d)/) : null;
  return m ? +m[1] : null;
}
const CUR_YEAR = +todayKst().slice(0, 4);
// 상품별 최고 편집 점수 (가이드 점수 중 가장 높은 값)
const scoreOf = {};
for (const g of guides) for (const pk of g.picks) if (pk.scores?.length) scoreOf[pk.id] = Math.max(scoreOf[pk.id] ?? 0, avg(pk.scores));
// 가이드 안 상품을 종합 점수 순으로
// 동점이면 첫 비교 항목 점수가 높은 제품, 그래도 같으면 쿠팡 판매가가 낮은 제품을 앞에 둔다
// 초보 기준(로프트·샤프트)에 맞지 않는 연결 상품은 '옵션 확인 필요'로 순위에서 빼고 목록 뒤로 보낸다 (config/variants.json 으로 권장 옵션이 들어오면 자동으로 순위에 돌아온다)
const warned = (g, pk) => issuesOf(g, pk).length > 0;
const rankedPicks = (g) =>
  g.picks
    .filter((pk) => byId[pk.id] && sellable(pk.id))
    .sort((x, y) => warned(g, x) - warned(g, y) || totalScore(y) - totalScore(x) || (y.scores?.[tieIdx(g)] ?? 0) - (x.scores?.[tieIdx(g)] ?? 0) || (orderPrice(x.id) ?? 9e9) - (orderPrice(y.id) ?? 9e9));
// 동점 기준 항목: 쉬움 계열 항목(쉬움·초보 적합·관용성·정렬·가벼움)이 있으면 그것, 없으면 첫 항목
function tieIdx(g) {
  const c = g.criteria ?? [];
  for (const re of [/쉬움|초보 적합/, /관용성|정렬|방향/, /가벼움/]) {
    const i = c.findIndex((x) => re.test(x));
    if (i >= 0) return i;
  }
  return 0;
}
// 표 안 정렬: 실력 단계 순 → 단계 안 점수 순
const stagedPicks = (g) => [...rankedPicks(g)].sort((x, y) => skillIdx(x) - skillIdx(y)); // 단계 안에서는 rankedPicks 순서(순위 → 옵션 확인 필요) 유지
// 실력 단계별 대표(1위): 남녀 공용으로 끌어온 모델보다 해당 가이드 전용 모델을 우선
const stageTop = (g, skill) => {
  const ps = rankedPicks(g).filter((pk) => pk.skill === skill);
  return ps.find((pk) => !pk.unisex && !warned(g, pk)) ?? ps.find((pk) => !warned(g, pk)) ?? ps[0];
};
// 같은 가이드 안 '종류 묶음'(2026-12-20 낮 관제탑): 연습용품 가이드는 스윙 연습기·퍼팅 연습기·네트·매트를 한 순위(실력 단계)에 섞는다.
// 그래서 스윙 트레이너 상품 쪽의 '같은 단계 1위'·'예산을 줄이고 싶다면'·'비슷한 상품과 차이'·비교표가 퍼팅 연습볼·손목 아대를 권했다.
// 14일(12/06~19) ChatGPT 손님 /p 착지 25 중 10 이 연습용품 쪽인데 쿠팡 이동은 1. 가이드 '종류' 칸 값을 묶어 같은 종류를 먼저 고른다.
// 같은 종류가 없으면 예전처럼 고른다. 다른 가이드는 KIND_FAMILY 에 없으므로 바뀌지 않는다.
const KIND_FAMILY = {
  'practice-gear-recommend': [
    [/퍼팅|퍼트|홀컵/, '퍼팅 연습용품'],
    [/네트|연습망|치핑|칩핑|어프로치|벙커|임팩트 백/, '네트·타격 연습용품'],
    [/매트|티|공|볼 픽업|바구니|회수기|공급기|라인 마킹|타겟/, '매트·공·티 연습용품'],
    [/./, '스윙·자세 연습용품'],
  ],
};
function kindOf(g, id) {
  const fam = KIND_FAMILY[g.slug];
  if (!fam) return null;
  const i = (g.specRows ?? []).findIndex((r) => /^(종류|유형)$/.test(r));
  const v = String(g.picks.find((x) => x.id === id)?.specs?.[i] ?? '');
  if (i < 0 || !v || v === '-') return null;
  return fam.find(([re]) => re.test(v))?.[1] ?? null;
}
// 목록에서 pk 와 같은 종류를 앞으로(종류 묶음이 없는 가이드는 그대로)
const kindFirst = (g, pk, list) => {
  const k = kindOf(g, pk.id);
  return k ? [...list.filter((x) => kindOf(g, x.id) === k), ...list.filter((x) => kindOf(g, x.id) !== k)] : list;
};
// 같은 종류만(종류 묶음이 없는 가이드는 그대로)
const kindOnly = (g, pk, list) => {
  const k = kindOf(g, pk.id);
  return k ? list.filter((x) => kindOf(g, x.id) === k) : list;
};
// 쿠팡 판매처가 없는 참고 모델
const offerless = (g) => g.picks.filter((pk) => byId[pk.id] && !sellable(pk.id));
// 가격대: 가이드 안에서 가장 싼 상품 대비 상대 비교 (2026-10 쿠팡 판매가 기준)
function priceTier(g, id) {
  const prices = g.picks.map((pk) => picks[pk.id]?.price).filter(Boolean);
  const p = picks[id]?.price;
  if (!p || !prices.length) return '';
  const r = p / Math.min(...prices);
  return '₩'.repeat(r <= 1.3 ? 1 : r <= 2 ? 2 : r <= 3 ? 3 : 4);
}
// 비교 인포그래픽 표: 제품을 열로, 비교 항목을 행으로
function infographic(g, highlight, opts = {}) {
  // 비교 대상이 많으면(8종 초과) 전체 표 대신 실력 단계별 1위(대표 모델)만 보여 주고, 전체는 수준별 탭·실력별 페이지에서 본다
  const hlSkill = highlight && g.picks.length > 8 ? g.picks.find((pk) => pk.id === highlight)?.skill : null;
  if (hlSkill && !opts.ids) {
    const hk = kindOf(g, highlight);
    const kIds = hk ? rankedPicks(g).filter((pk) => pk.skill === hlSkill && kindOf(g, pk.id) === hk).map((pk) => pk.id) : [];
    opts = kIds.length >= 2
      ? { ...opts, ids: kIds, title: `${hlSkill} ${hk}`, kindRank: kIds }
      : { ...opts, ids: g.picks.filter((pk) => pk.skill === hlSkill).map((pk) => pk.id), title: `${hlSkill} ${shortTitle(g.title)}` };
  }
  const many = !opts.ids && g.picks.length > 8 && g.picks.some((pk) => pk.skill);
  const reps = many ? SKILLS.map((s) => stageTop(g, s)).filter(Boolean) : null;
  if (many) opts = { ...opts, title: opts.title ?? `${shortTitle(g.title)} · 실력별 대표 모델` };
  const ps0 = reps ?? (opts.ids ? stagedPicks(g).filter((pk) => opts.ids.includes(pk.id)) : stagedPicks(g));
  const psAll = opts.byPrice ? [...ps0].sort((x, y) => (priceLevel(x.id)?.n ?? 9) - (priceLevel(y.id)?.n ?? 9)) : ps0;
  // 좌우 스크롤이 생기지 않게 상위 IG_MAX 개만 보여 준다(보고 있는 상품은 빠지지 않게). 나머지는 '전체 보기' 링크로
  const IG_MAX = 4;
  let ps = psAll.slice(0, IG_MAX);
  if (highlight && !ps.some((pk) => pk.id === highlight) && psAll.some((pk) => pk.id === highlight)) ps = [...ps.slice(0, IG_MAX - 1), psAll.find((pk) => pk.id === highlight)];
  const cut = psAll.length - ps.length;
  const sameSkill = ps.length && ps.every((pk) => pk.skill && pk.skill === ps[0].skill) && skillGroups(g).some((x) => x.skill === ps[0].skill);
  const moreHref = sameSkill ? skillPath(g, ps[0].skill) : `/g/${g.slug}#tiers`;
  const crit = g.criteria ?? [];
  const col = (pk, i) => {
    const { p, hist } = byId[pk.id];
    const image = imageOf(p.id, hist);
    return `<th class="c${i + 1}${pk.id === highlight ? ' hl' : ''}"><a href="/p/${p.id}">${image ? `<img src="${esc(image)}" alt="${esc(p.name)}" loading="lazy" decoding="async" width="212" height="212">` : `<span class="noimg">${esc(catName[p.category] ?? '')}<small>${esc(extOf(p.id)?.store ?? '')}</small></span>`}<span class="ig-rank">${esc(opts.kindRank && !warned(g, pk) ? `${pk.skill} ${opts.title.slice(pk.skill.length + 1)} ${opts.kindRank.indexOf(pk.id) + 1}위` : stageRank(g, pk.id)?.label ?? '')}</span><b>${esc(p.name)}</b><span class="ig-role">${esc(pk.role)}</span>${unisexBadge(pk)}</a></th>`;
  };
  const row = (icon, label, cell, cls = '') =>
    `<tr class="${cls}"><th scope="row">${label}</th>${ps.map((pk, i) => `<td class="c${i + 1}${pk.id === highlight ? ' hl' : ''}">${cell(pk)}</td>`).join('')}</tr>`;
  return `<div class="ig-wrap"><div class="ig-head"><p class="ig-kicker">${esc(SITE_NAME)} 비교표</p><h3>${esc(opts.title ?? shortTitle(g.title))} <span>${reps ? `전체 ${rankedPicks(g).length}종 · 실력 단계별 추천 1위` : `${ps.length}종 한눈에 비교`}</span></h3></div>
<div class="ig-scroll"><table class="ig ig-n${ps.length}"><colgroup><col class="ig-lab">${ps.map((_, i) => `<col class="c${i + 1}">`).join('')}</colgroup><thead><tr><th class="ig-corner"></th>${ps.map(col).join('')}</tr></thead><tbody>
${ps.some((pk) => pk.dist) ? row('', '비거리', (pk) => (pk.dist ? `<b class="ig-total">${pk.dist}<small>/10</small></b><span class="bar dist"><i style="width:${pk.dist * 10}%"></i></span>` : '-')) : ''}
${row('', '편집 점수', (pk) => (pk.scores ? `<b class="ig-total">${avg(pk.scores).toFixed(1)}</b><span class="bar"><i style="width:${(avg(pk.scores) / 5) * 100}%"></i></span>` : '-'), 'r-total')}
${row('', '실력·가격대', (pk) => `<span class="tierline">${pk.skill ? `<span class="skill sk-${SKILLS.indexOf(pk.skill) + 1}">${pk.skill}</span>` : skillBadge(pk.id)}${levelBadge(pk.id)}</span>`)}
${row('', '한마디', (pk) => `<b class="ig-short">${esc(pk.short ?? pk.role)}</b>`)}
${(g.specRows ?? []).map((label, si) => row('', esc(label.replace('연결 상품 ', '')), (pk) => `<span class="ig-spec">${esc(pk.specs?.[si] || '-')}</span>`)).join('')}
${ps.some((pk) => issuesOf(g, pk).length) ? row('', '확인할 점', (pk) => issuesOf(g, pk).map((x) => `<span class="tag warn">${esc(x.msg)}</span>`).join('') || '-') : ''}
${row('', '강점', (pk) => `<span class="ig-plus">${esc(pk.plus ?? pk.pros?.[0] ?? '-')}</span>`)}
${row('', '약점', (pk) => `<span class="ig-minus">${esc(pk.minus ?? pk.cons?.[0] ?? '-')}</span>`)}
${crit.length ? row('', '항목별', (pk) => (pk.scores ? `<span class="ig-crits">${crit.map((c, i) => `<span><em>${esc(c.split('·')[0])}</em>${dots(pk.scores[i])}</span>`).join('')}</span>` : '-')) : ''}
${row('', '가격', (pk) => `${levelBadge(pk.id)}${priceShort(pk.id)}${buyBtn(pk.id, 'btn xs')}`, 'r-price')}
</tbody></table></div>
${cut > 0 ? `<p class="ig-more"><a href="${moreHref}">나머지 ${cut}종까지 전체 순위 보기 ›</a></p>` : ''}${reps ? `<p class="ig-more">${skillGroups(g).map((x) => `<a href="${skillPath(g, x.skill)}"><span class="skill sk-${SKILLS.indexOf(x.skill) + 1}">${x.skill}</span> ${x.ids.length}종 전체 비교 ›</a>`).join('')}</p>` : ''}${reps ? oldModelNote(g, reps) : ''}<p class="note">점수는 주관적 참고 점수(공식 평가 아님) · 순위는 같은 실력 단계 안에서만 매깁니다 · 가격은 링크 생성 시 확인한 쿠팡 판매가로 현재 가격과 다를 수 있음 · 버튼은 쿠팡 파트너스 링크</p></div>`;
}
// 수준별 비교: 실력(초심자·중급·고급·프로) / 가격(저가·중가·고가·프리미엄) 탭으로 나눠 비교
let tierSeq = 0;
function tierCompare(g) {
  const ps = rankedPicks(g);
  const short = shortTitle(g.title);
  const groups = [];
  if (ps.some((pk) => pk.skill)) groups.push({ name: '실력별', items: SKILLS.map((s) => ({ label: s, ids: ps.filter((pk) => pk.skill === s).map((pk) => pk.id) })).filter((it) => it.ids.length) });
  groups.push({ name: '가격별', items: LEVELS.slice(1).map((l) => ({ label: l, ids: ps.filter((pk) => priceLevel(pk.id)?.label === l).map((pk) => pk.id) })) });
  const all = groups.flatMap((gr) => gr.items.map((it) => ({ ...it, group: gr.name })));
  const first = all.find((it) => it.ids.length);
  const key = `t${++tierSeq}`;
  const btn = (it) => {
    const id = `${key}-${it.group}-${it.label}`;
    return `<button type="button" class="tab${it === first ? ' on' : ''}" data-tab="${esc(id)}"${it.ids.length ? '' : ' disabled'}>${esc(it.label)} <small>${it.ids.length}</small></button>`;
  };
  return `<section class="tiers tabs-wrap"><h2>수준별 비교 <small>실력과 가격대로 나눠 보기</small></h2>
${groups.map((gr) => { const r = `<div class="tier-row"><span class="tier-gname">${gr.name}</span><div class="tabs" role="tablist">${gr.items.map((it) => btn(all.find((a) => a.group === gr.name && a.label === it.label))).join('')}</div></div>`; return gr.name === '가격별' ? pdep(r) : r; }).join('')}
${all
  .filter((it) => it.ids.length)
  .map((it) => { const t = `<div class="tabpanel${it === first ? ' on' : ''}" data-panel="${esc(`${key}-${it.group}-${it.label}`)}">${infographic(g, null, { ids: it.ids, title: `${it.label} ${short}` })}</div>`; return it.group === '가격별' ? pdep(t) : t; })
  .join('')}
</section>`;
}
const guidesFor = (catId) => pageGuides.filter((g) => g.picks.some((pk) => byId[pk.id]?.p.category === catId));
const genderLabel = (g, c) => (g.gender && g.gender !== '공용' ? `${g.gender} ${c.name} 비교` : `${c.name} 비교`);
const guideCat = (g) => cats.find((c) => c.id === byId[g.picks[0]?.id]?.p.category);
const guideName = (g) => {
  const c = guideCat(g);
  if (g.menuName) return g.menuName;
  return `${g.gender && g.gender !== '공용' ? `${g.gender} ` : ''}${c?.name ?? ''} 비교 및 선택 가이드`;
};
// 웨지 그라인드 비교 (guides.json 의 grinds·matrix): 솔 모양은 직접 그린 개념도
function soleSvg(gr) {
  const h = 10 + gr.sole * 5;
  const y = 8;
  const rel = gr.relief ?? '';
  return `<svg class="sole" viewBox="0 0 124 ${y + h + 6}" role="img" aria-label="${esc(gr.name)} 솔 모양 개념도">
<path class="sole-base" d="M6,${y} L118,${y} Q122,${y} 120,${y + h * 0.55} Q114,${y + h} 62,${y + h} Q12,${y + h} 6,${y + h * 0.55} Z"/>
${rel.includes('trail') ? `<path class="sole-cut" d="M24,${y + h * 0.72} Q62,${y + h * 0.82} 100,${y + h * 0.72} L104,${y + h * 0.9} Q62,${y + h + 1} 20,${y + h * 0.9} Z"/>` : ''}
${rel.includes('heel') ? `<path class="sole-cut" d="M6,${y + h * 0.3} L26,${y + h} L6,${y + h} Z"/>` : ''}
${rel.includes('toe') ? `<path class="sole-cut" d="M120,${y + h * 0.3} L98,${y + h} L122,${y + h} Z"/>` : ''}
<line class="sole-le" x1="6" y1="${y}" x2="118" y2="${y}"/><text x="4" y="${y + h + 5}" class="sole-tx">힐</text><text x="110" y="${y + h + 5}" class="sole-tx">토</text></svg>`;
}
function grindCompare(g) {
  if (!g.grinds?.length) return '';
  const gs = g.grinds;
  const row = (icon, label, cell) => `<tr><th scope="row">${label}</th>${gs.map((gr) => `<td>${cell(gr)}</td>`).join('')}</tr>`;
  const meter = (n) => `<span class="meter">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`;
  const m = g.matrix;
  return `<section id="grind" class="grind"><div class="ig-wrap"><div class="ig-head"><p class="ig-kicker">${esc(SITE_NAME)} 비교표</p><h3>그라인드별 비교 <span>${gs.length}종 한눈에 보기</span></h3></div>
<div class="tablewrap ig-scroll"><table class="ig grind-t"><thead><tr><th class="ig-corner"></th>${gs.map((gr) => `<th><span class="gk">${esc(gr.k)}</span>${soleSvg(gr)}<b>${esc(gr.name)}</b></th>`).join('')}</tr></thead><tbody>
${row('🎯', '추천 실력', (gr) => `<span class="skill sk-${SKILLS.indexOf(gr.skill) + 1}">${esc(gr.skill)}</span>`)}
${row('📏', '바운스', (gr) => `${meter(gr.b)}<small class="ig-spec">${esc(gr.bounce)}</small>`)}
${row('🪶', '솔 폭', (gr) => meter(gr.sole))}
${row('🔓', '페이스 열기', (gr) => meter(gr.open))}
${row('📐', '대표 로프트', (gr) => `<span class="ig-spec">${esc(gr.lofts)}</span>`)}
${row('🏌️', '스윙 유형', (gr) => `<b class="ig-short">${esc(gr.swing)}</b>`)}
${row('🌱', '잔디·벙커', (gr) => `<span class="ig-spec">${esc(gr.turf)}</span>`)}
${row('💬', '이럴 때', (gr) => `<span class="ig-plus">${esc(gr.use)}</span>`)}
</tbody></table></div>
<p class="note">솔 모양은 이해를 돕기 위해 직접 그린 개념도이며 실제 형상과 다릅니다 · 바운스는 세대·로프트마다 달라 대표값입니다 · 정확한 스펙은 공식몰 확인</p></div>
${m ? `<h3 class="grind-mh">내 스윙 × 잔디 조건으로 고르기</h3><div class="tablewrap"><table class="grind-m"><thead><tr><th></th>${m.cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${m.rows.map((r) => `<tr><th scope="row">${esc(r.h)}</th>${r.v.map((v) => `<td><b>${esc(v)}</b></td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}
<div class="grind-cards">${gs.map((gr) => `<div><span class="gk">${esc(gr.k)}</span><b>${esc(gr.name)}</b><p>${esc(gr.desc)}</p></div>`).join('')}</div></section>`;
}

// 실력 단계별 비교 페이지 (/g/{slug}-{beginner|intermediate|advanced|pro})
const SKILL_EN = { 초심자: 'beginner', 중급: 'intermediate', 고급: 'advanced', 프로: 'pro' };
const skillPath = (g, s) => `/g/${g.slug}-${SKILL_EN[s]}`;
const MIN_SKILL_PAGE = 3; // 이보다 적으면 실력별 페이지를 만들지 않고 상위 가이드로 보낸다
const skillGroupsAll = (g) => SKILLS.map((skill) => ({ skill, ids: g.picks.filter((pk) => pk.skill === skill && byId[pk.id] && sellable(pk.id)).map((pk) => pk.id) }));
const skillGroups = (g) => (g.mergeInto ? [] : skillGroupsAll(g).filter((x) => x.ids.length >= MIN_SKILL_PAGE));
// 메뉴·칩에 쓰는 가격대 범위 문구 (데이터에서 계산)
function levelRange(ids) {
  const ns = ids.map((id) => priceLevel(id)?.n).filter(Boolean);
  if (!ns.length) return '';
  const lo = Math.min(...ns), hi = Math.max(...ns);
  return lo === hi ? LEVELS[lo] : `${LEVELS[lo]}~${LEVELS[hi]}`;
}
// 점수 기준 설명 (가이드 상단)
function criteriaBox(g) {
  const crit = g.criteria ?? [];
  if (!crit.length) return '';
  const w = Math.round(100 / crit.length);
  return `<aside class="crit-box"><b>점수 기준</b><p>${crit.map((c) => `${esc(c)} ${w}%`).join(' · ')}를 각 5점 만점으로 매긴 뒤 평균한 <b>주관적 편집 점수</b>입니다.${g.picks.some((pk) => pk.skill) ? ' 실력 단계마다 기대하는 성능이 달라, <b>순위는 같은 실력 단계 안에서만</b> 매깁니다.' : ''} 편집 점수가 같으면 ${esc(crit[tieIdx(g)])} 점수가 높은 제품, 그래도 같으면 쿠팡 판매가가 낮은 제품을 앞 순위로 둡니다.${g.picks.some((pk) => byId[pk.id] && warned(g, pk)) ? ' 연결된 쿠팡 상품의 옵션(로프트·샤프트)이 초보 기준과 맞지 않는 제품은 <b>“옵션 확인 필요”</b>로 표시하고 순위에서 뺍니다.' : ''} <a href="/about#score">점수 매기는 방법</a></p></aside>`;
}
// 초보 기준(로프트·샤프트) 점검 결과
function issuesOf(g, pk) {
  return beginnerIssues(g, pk, byId[pk.id]?.p.category, picks);
}
// 구매 버튼: 쿠팡(파트너스) 또는 공식몰(제휴 아님)
function buyBtn(id, cls = 'btn sm', label = '쿠팡에서 현재 가격 보기') {
  const link = outHref(id);
  if (link) return `<a class="${cls}" href="${esc(link)}" target="_blank" rel="sponsored nofollow noopener">${esc(label)}</a>`;
  const ext = extOf(id);
  return ext ? `<a class="${cls} ext" href="${esc(ext.url)}" target="_blank" rel="nofollow noopener">${esc(ext.store)}에서 보기</a>` : '';
}
// 제목용 가격 표기: 정확한 금액 대신 'N만원대' (기준가 기준이라 매일 바뀌지 않는다)
// 1만 원 아래는 '0만원대'가 되지 않게 천원 단위로(2026-10-27 관제탑: 장갑 제목 '0만원대부터')
const manwonBand = (n) => (n >= 1e6 ? `${Math.floor(n / 1e5) * 10}만원대` : n >= 1e4 ? `${Math.floor(n / 1e4)}만원대` : n >= 1e3 ? `${Math.floor(n / 1e3)}천원대` : `${n}원`);
function baseMin(ids) {
  // 제목의 'N만원대부터'는 본문에 보이는 가격 범위(확인한 지 14일 안의 판매가)와 같은 값에서 계산한다(2026-11-22 관제탑:
  // 홈기어 로봇청소기 제목 '45만원대부터' vs 본문 '498,800원~' — 숨겨진 옛 가격이 제목에만 남아 있었다). 보이는 가격이 하나도 없을 때만 기록된 가격을 쓴다.
  const fresh = ids.map((id) => freshPrice(id)?.won).filter(Boolean);
  if (fresh.length) return Math.min(...fresh);
  const xs = ids.map((id) => pickPrice(id)).filter(Boolean);
  return xs.length ? Math.min(...xs) : null;
}
function priceRange(ids) {
  const xs = ids.map((id) => freshPrice(id)).filter(Boolean);
  if (!xs.length) return null;
  const w = xs.map((x) => x.won);
  return { min: Math.min(...w), max: Math.max(...w), d: xs.map((x) => x.d).sort().at(-1) };
}
// 검색에서 많이 쓰는 실력 표현
const SKILL_WORD = { 초심자: '초보', 중급: '중급자', 고급: '상급자', 프로: '프로' };
// 아이템×성별×실력별 '고르는 법'·FAQ·한 줄 결론 수동 지정 (config/howto.json, 키: 카테고리|성별|실력)
const howto = readJson(join(ROOT, 'config', 'howto.json'), {});
const howtoOf = (g, skill) => howto[`${guideCat(g)?.id}|${g.gender ?? '공용'}|${skill ?? '전체'}`];
const faqLd = (faq) => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
function howtoBlock(h) {
  if (!h) return '';
  return `${h.sections?.length ? `<section id="howto" class="prose howto"><h2>${esc(h.title ?? '고르는 법')}</h2>${h.sections.map((x) => `<h3>${esc(x.h)}</h3>${String(x.p).split('\n').map((t) => `<p>${esc(t)}</p>`).join('')}`).join('')}</section>` : ''}
${h.faq?.length ? `<section id="faq" class="prose"><h2>자주 묻는 질문</h2>${h.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}</section>` : ''}`;
}
// '쉬움'에 해당하는 비교 항목 위치
const easyIdx = (g) => {
  const c = g.criteria ?? [];
  for (const re of [/쉬움|초보 적합/, /관용성|정렬|방향/, /가벼움/]) {
    const i = c.findIndex((x) => re.test(x));
    if (i >= 0) return i;
  }
  return -1;
};
// AI 답변·검색 요약용 '바로 답'(2026-10-24 gp-1024-2, 사장님 10/23 규칙): howto.json 의 answerFirst 가 켜진 실력별 페이지에만
// 첫 문단(1위·용도별 1순위·가격 범위와 확인일) + 짧은 결론 표. 값은 모두 기존 데이터(편집 점수·판매가·확인일)에서 계산하고, 표에는 쿠팡 버튼을 넣지 않는다(상품 상세 내부 링크만)
function answerBlock(g, ps, skill) {
  const rows = ps.filter((pk) => stageRank(g, pk.id)?.r);
  if (rows.length < 2) return '';
  const nm = (pk) => byId[pk.id].p.name;
  const top = rows[0];
  const ei = easyIdx(g);
  const easy = ei >= 0 ? [...rows].sort((a, b) => (b.scores?.[ei] ?? 0) - (a.scores?.[ei] ?? 0) || totalScore(b) - totalScore(a))[0] : null;
  const priced = rows.map((pk) => ({ pk, sp: freshPrice(pk.id) })).filter((x) => x.sp);
  const cheap = [...priced].sort((a, b) => (orderPrice(a.pk.id) ?? a.sp.won) - (orderPrice(b.pk.id) ?? b.sp.won) || a.sp.won - b.sp.won)[0]; // 고르기는 기준 가격(gp-1108-1), 보이는 금액은 판매가
  const ds = priced.map((x) => x.sp.d).sort();
  const dRange = ds.length ? (ds[0] === ds.at(-1) ? dayLabel(ds[0]) : `${dayLabel(ds[0])}~${dayLabel(ds.at(-1))}`) : '';
  const ws = priced.map((x) => x.sp.won);
  const topSp = freshPrice(top.id);
  const crit = g.criteria ?? [];
  const word = `${SKILL_WORD[skill]} ${catWord(guideCat(g))}`;
  const ph = (t) => `<!--phist-->${t}<!--/phist-->`; // 가격·확인일은 콘텐츠 지문에서 뺀다(가격만 바뀌면 '마지막 업데이트'가 바뀌지 않게)
  const parts = [];
  if (easy && easy.id !== top.id) parts.push(`${esc(crit[ei])}을 가장 중요하게 보면 <a href="/p/${easy.id}">${esc(nm(easy))}</a>`);
  if (cheap && cheap.pk.id !== top.id) parts.push(`가장 싸게 시작하려면 <a href="/p/${cheap.pk.id}">${esc(nm(cheap.pk))}</a>${ph(`(${won(cheap.sp.won)})`)}`);
  const lead = `<p class="answer-lead"><b>결론:</b> ${esc(word)} ${rows.length}종 중 1위는 <a href="/p/${top.id}"><b>${esc(nm(top))}</b></a>입니다(편집 점수 ${totalScore(top).toFixed(1)}/5${topSp ? ph(`, 쿠팡 판매가 ${won(topSp.won)}`) : ''}).${parts.length ? ` ${parts.join(', ')}가 맞습니다.` : ''}${ws.length ? ph(` ${rows.length}종의 쿠팡 판매가는 ${won(Math.min(...ws))}~${won(Math.max(...ws))}(${dRange} 확인, 현재 가격과 다를 수 있음)입니다.`) : ''}</p>`;
  const tr = rows
    .map((pk) => {
      const sp = freshPrice(pk.id);
      return `<tr><td class="ar">${stageRank(g, pk.id).r}위</td><td><a href="/p/${pk.id}">${esc(nm(pk))}</a><small>${esc(pk.short ?? pk.role ?? '')}</small></td><td class="as">${totalScore(pk).toFixed(1)}</td><td class="aw">${ph(sp ? `${won(sp.won)}<small>${+sp.d.slice(5, 7)}.${+sp.d.slice(8, 10)} 확인</small>` : '<small>판매처에서 확인</small>')}</td></tr>`;
    })
    .join('');
  return `<section class="answer" aria-label="바로 답">${lead}
<div class="tablewrap"><table class="answer-t"><caption>${esc(word)} 결론 표 · 순위는 주관적 편집 점수(5점 만점)</caption><thead><tr><th>순위</th><th>모델 · 특징</th><th>점수</th><th>쿠팡 판매가</th></tr></thead><tbody>${tr}</tbody></table></div></section>`;
}
// 전체 가이드·분류 첫 화면용 '바로 답'(2026-10-25 gp-1025-2): guides.json 의 answerFirst 가 켜진 가이드에만
// 실력 단계별 1위 + 판매가 범위·확인일 + 짧은 결론 표. 값은 answerBlock 과 같은 기존 데이터(편집 점수·판매가·확인일)
// inCat(2026-11-11 셀프 개선): 분류 페이지(/c/)에서는 성별 가이드의 결론 앞에 '여성'·'남성'을 붙인다.
// /c/shoes 첫 화면에 여성 가이드 결론만 '골프화 14종 … 1위'로 떠서 분류 전체 1위처럼 읽혔다(남성 가이드는 실력 단계 1위가 1개뿐이라 결론이 안 나옴).
function answerTops(g) {
  // 실력 단계가 없는 가이드(골프백 등, 2026-10-25 gp-1025-2 이어서)는 종합 편집 점수 상위 3개
  const noSkill = !g.picks.some((pk) => pk.skill);
  const tops = noSkill
    ? rankedPicks(g).filter((pk) => stageRank(g, pk.id)?.r).slice(0, 3).map((pk, i) => ({ s: `${i + 1}위`, pk }))
    : SKILLS.map((s) => ({ s, pk: stageTop(g, s) })).filter((x) => x.pk && stageRank(g, x.pk.id)?.r);
  return { noSkill, tops };
}
// 분류 첫 화면 '여성용' 바로가기 줄(2026-12-06 저녁 관제탑, 실험): /c/shoes 는 남성 결론 표가 먼저 나오고 여성 결론은 그 아래라
// 휴대폰 첫 화면에서 여성 답이 안 보였다(11/21~12/05 /c/shoes 착지 9 → 이동 2 모두 남성, 같은 2주 골프화 이동 10 중 8이 여성 모델).
// guides.json catWomenLine 이 켜진 가이드의 결론 문장 바로 아래에, 같은 분류 여성 가이드의 실력별 1위와 여성 결론 표로 가는 링크 한 줄.
function womenJump(wg) {
  if (!wg?.answerFirst) return '';
  wg.ansId = true; // 여기서 가리키는 여성 결론에만 id(다른 분류 쪽은 지문·갱신일이 바뀌지 않게, 12/06 sonnet 검토)
  const { tops } = answerTops(wg);
  if (tops.length < 2) return '';
  const nm = (pk) => byId[pk.id].p.name;
  return `<p class="answer-lead"><b>여성용:</b> 여성 ${esc(guideCat(wg)?.name ?? '')}는 ${tops.map((x) => `${esc(SKILL_WORD[x.s] ?? x.s)}는 <a href="/p/${x.pk.id}"><b>${esc(nm(x.pk))}</b></a>`).join(', ')}가 1위입니다(주관적 편집 점수 기준) — <a href="#ans-${wg.slug}">여성 결론 표 보기</a></p>`;
}
function stageAnswer(g, inCat = false, jump = '') {
  if (!g.answerFirst) return '';
  const { noSkill, tops } = answerTops(g);
  if (tops.length < 2) return '';
  const all = rankedPicks(g).filter((pk) => stageRank(g, pk.id)?.r);
  const nm = (pk) => byId[pk.id].p.name;
  const ph = (t) => `<!--phist-->${t}<!--/phist-->`; // 가격·확인일은 콘텐츠 지문에서 뺀다
  const priced = all.map((pk) => freshPrice(pk.id)).filter(Boolean);
  const ws = priced.map((sp) => sp.won);
  const ds = priced.map((sp) => sp.d).sort();
  const dRange = ds.length ? (ds[0] === ds.at(-1) ? dayLabel(ds[0]) : `${dayLabel(ds[0])}~${dayLabel(ds.at(-1))}`) : '';
  const word = (inCat && g.gender && g.gender !== '공용' ? `${g.gender} ` : '') + (guideCat(g)?.name ?? ''); // 분류 페이지가 catWord 정의보다 먼저 만들어지므로 분류명을 그대로 쓴다
  const topLink = (x) => `<a href="/p/${x.pk.id}"><b>${esc(nm(x.pk))}</b></a>`;
  // 제목의 종 수(전체)와 결론의 종 수(순위에 든 모델)가 다르면 왜 다른지 밝힌다(2026-10-26 gp-1026-2: 아이언 제목 56종·결론 50종)
  const total = rankedPicks(g).length; // 제목·h1 과 같은 계산(쿠팡 판매처가 있는 모델 수)
  const cnt = total > all.length ? `${all.length}종(전체 ${total}종 중 옵션 확인이 끝난 모델)` : `${all.length}종`;
  const lead = `<p class="answer-lead"><b>결론:</b> ${esc(word)} ${cnt}을 ${noSkill ? `비교하면 ${topLink(tops[0])}${hasBatchim(nm(tops[0].pk)) ? '이' : '가'} 1위, 그다음은 ${tops.slice(1).map(topLink).join(', ')} 순입니다(주관적 편집 점수 기준).` : `실력 단계별로 비교하면 ${tops.map((x) => `${esc(SKILL_WORD[x.s])}는 ${topLink(x)}`).join(', ')}가 1위입니다(주관적 편집 점수 기준).`}${ws.length ? ph(` ${all.length}종의 쿠팡 판매가는 ${won(Math.min(...ws))}~${won(Math.max(...ws))}(${dRange} 확인, 현재 가격과 다를 수 있음)입니다.`) : ''}</p>`;
  // 여성 1순위 한 줄(2026-11-27 관제탑 gp-1127-2, 11-26 제안): 남녀 공용 가이드(guides.json womenTop)는 결론 표 상위가 모두 남성용이라 여성 질문의 답이 첫 화면에 없었다.
  // 결론 문장 끝에만 붙인다(결론 표·예산 표는 실험 #57~#60 판단 전이라 그대로). 여성 모델 = 상품 이름에 여성·우먼·레이디가 든 모델, 순서는 rankedPicks(편집 점수) 그대로
  const wAll = g.womenTop && g.gender === '공용' ? all.filter((pk) => /여성|우먼|레이디/.test(nm(pk)) && !GONE[pk.id]) : [];
  const wTop = wAll.length >= 3 ? wAll[0] : null;
  const wLine = wTop ? `<p class="answer-lead"><b>여성용:</b> 이름에 여성용 표기가 있는 ${wAll.length}종 중에서는 <a href="/p/${wTop.id}"><b>${esc(nm(wTop))}</b></a>${hasBatchim(nm(wTop)) ? '이' : '가'} 1위입니다(주관적 편집 점수 ${totalScore(wTop).toFixed(1)}점${freshPrice(wTop.id) ? ph(`, 쿠팡 판매가 ${won(freshPrice(wTop.id).won)}·${dayLabel(freshPrice(wTop.id).d)} 확인`) : ''}).</p>` : '';
  // 용도별 줄(2026-11-10 관제탑: /c 첫 화면 이탈이 많아 '용도별 1순위·가격대·확인일'을 표에): 예산 1순위 = 편집 점수가 중간값 이상인 모델 중 기준가가 가장 낮은 것
  const sc = all.map(totalScore).sort((a, b) => b - a);
  const median = sc[Math.floor((sc.length - 1) / 2)];
  const budget = all.filter((pk) => totalScore(pk) >= median && pickPrice(pk.id) && !tops.some((t) => t.pk.id === pk.id)).sort((a, b) => orderPrice(a.id) - orderPrice(b.id))[0];
  const rows = [...tops.map((t) => ({ ...t, label: noSkill ? t.s : `<span class="skill sk-${SKILLS.indexOf(t.s) + 1}">${t.s}</span>` })), ...(budget ? [{ pk: budget, label: '예산 1순위' }] : [])];
  const tr = rows
    .map(({ pk, label }) => {
      const sp = freshPrice(pk.id);
      // 쿠팡 판매가 칸 아래 '쿠팡에서 보기'(2026-11-13 셀프 개선): /c/ 첫 화면 결론 표에 가격만 있고 쿠팡 링크가 없어, 첫 쿠팡 버튼이 휴대폰에서 9,000~24,000px 아래였다.
      // 판매 상태에 따라 바뀌는 링크라 가격처럼 콘텐츠 지문에서 뺀다(ph). 판매 종료(gone)·링크 없는 상품은 outHref 가 null 이라 안 붙는다
      const go = GONE[pk.id] ? null : outHref(pk.id);
      return `<tr><td class="ar">${label}</td><td><a href="/p/${pk.id}">${esc(nm(pk))}</a><small>${esc(pk.short ?? pk.role ?? '')}</small></td><td class="as">${totalScore(pk).toFixed(1)}</td><td class="al">${esc(priceLevel(pk.id)?.label ?? '-')}</td><td class="aw">${ph((sp ? `${won(sp.won)}<small>${+sp.d.slice(5, 7)}.${+sp.d.slice(8, 10)} 확인</small>` : '<small>판매처에서 확인</small>') + (go ? `<a class="answer-go" href="${esc(go)}" target="_blank" rel="sponsored nofollow noopener">쿠팡에서 보기</a>` : ''))}</td></tr>`;
    })
    .join('');
  return `<section class="answer"${inCat && g.ansId ? ` id="ans-${g.slug}"` : ''} aria-label="바로 답">${lead}${wLine}${jump}
<div class="tablewrap"><table class="answer-t"><caption>${esc(word)} ${noSkill ? '상위 3개' : '실력별 1위'}${budget ? '·예산 1순위' : ''} 결론 표 · 순위는 ${noSkill ? '' : '같은 실력 단계 안의 '}주관적 편집 점수(5점 만점)${budget ? ', 예산 1순위는 점수가 중간 이상인 모델 중 가장 싼 모델' : ''}, 가격대는 같은 분류 안 비교</caption><thead><tr><th>${noSkill ? '순위' : '실력'}</th><th>모델 · 특징</th><th>점수</th><th>가격대</th><th>쿠팡 판매가</th></tr></thead><tbody>${tr}</tbody></table></div></section>`;
}
// 브랜드별 정리(2026-11-10 관제탑: '골프백·골프공·장갑 브랜드 순위' 검색 수요). guides.json brandSection 이 켜진 가이드에만.
// 이 가이드에 넣은 모델만 센다: 모델 수·쿠팡 판매가 범위(확인일)·대표 모델(편집 점수 최고). 인기·판매 순위가 아님을 적는다
function brandSection(g) {
  if (!g.brandSection) return '';
  const all = rankedPicks(g);
  const by = new Map();
  for (const pk of all) {
    const b = byId[pk.id].p.name.split(/\s+/)[0];
    if (!by.has(b)) by.set(b, []);
    by.get(b).push(pk);
  }
  if (by.size < 3) return '';
  const ph = (t) => `<!--phist-->${t}<!--/phist-->`;
  const rows = [...by.entries()]
    .sort((x, y) => y[1].length - x[1].length || x[0].localeCompare(y[0], 'ko'))
    .map(([b, ps]) => {
      const pr = ps.map((pk) => freshPrice(pk.id)).filter(Boolean);
      const ws = pr.map((sp) => sp.won);
      const ds = pr.map((sp) => sp.d).sort();
      const range = ws.length ? `${won(Math.min(...ws))}${ws.length > 1 && Math.max(...ws) !== Math.min(...ws) ? `~${won(Math.max(...ws))}` : ''}<small>${ds[0] === ds.at(-1) ? dayLabel(ds[0]) : `${dayLabel(ds[0])}~${dayLabel(ds.at(-1))}`} 확인</small>` : '<small>판매처에서 확인</small>';
      const top = [...ps].sort((x, y) => totalScore(y) - totalScore(x))[0];
      return `<tr><td><b>${esc(b)}</b></td><td class="as">${ps.length}종</td><td class="aw">${ph(range)}</td><td><a href="/p/${top.id}">${esc(byId[top.id].p.name)}</a><small>편집 점수 ${totalScore(top).toFixed(1)}</small></td></tr>`;
    })
    .join('');
  const word = guideCat(g)?.name ?? '';
  return `<section class="prose brands" id="brands"><h2>${esc(word)} 브랜드별 정리</h2><p>이 가이드에서 비교한 ${all.length}종을 브랜드별로 묶었습니다. 브랜드마다 넣은 모델 수, 쿠팡 판매가 범위, 대표 모델(이 사이트 편집 점수가 가장 높은 모델)을 정리했습니다.</p>
<div class="tablewrap"><table class="answer-t"><caption>정렬: 이 가이드에 넣은 모델 수가 많은 순(같으면 가나다순). 판매량·인기 순위가 아니며, 점수는 주관적 편집 점수(5점 만점), 가격은 확인일 기준이라 현재 가격과 다를 수 있습니다.</caption><thead><tr><th>브랜드</th><th>모델 수</th><th>쿠팡 판매가</th><th>대표 모델</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}
// 계절 묶음(2026-11-11 장갑 3번: 11월 장갑 주문·겨울 수요): guides.json season { id, title, months, match, lead, home } — 그 달(한국 시간)에만
// 가이드·분류 첫 화면(바로 답 아래)과 홈 '많이 찾는 주제'에 보인다. 상품 이름에 match 낱말이 든 모델만, 같은 성별 안에서 편집 점수 순. 가격·확인일은 지문에서 뺀다
const seasonOn = (g) => !!g.season?.months?.includes(Number(TODAY.slice(5, 7)));
// 예산별 1순위 표(2026-11-22 관제탑): 가이드 위쪽에 '○○만원 미만 / ○~○만원 / ○○만원 이상' 가격 구간마다 편집 점수 순위가 가장 높은 상품을
// 가격·쿠팡 버튼과 함께 둔다. 실력 단계 표만으로는 "20만원대 골프백 추천" 같은 예산 질문의 답이 쪽 안에 없었다(새 쪽은 만들지 않는다).
// 구간 경계는 그 가이드 상품들의 실제 쿠팡 판매가 분포(3등분)를 단위(5천·1만·10만원)로 맞춘 값이고, 순위는 rankedPicks 그대로다. 가격은 콘텐츠 지문에서 뺀다.
function budgetBox(g) {
  const ps = rankedPicks(g).filter((pk) => !GONE[pk.id] && outHref(pk.id) && freshPrice(pk.id) && !warned(g, pk));
  if (ps.length < 9) return '';
  const prices = ps.map((pk) => freshPrice(pk.id).won).sort((a, b) => a - b);
  const unitOf = (w) => (w >= 300000 ? 100000 : w >= 60000 ? 10000 : 5000);
  const at = (q) => prices[Math.floor((prices.length - 1) * q)];
  const cutsBy = (unit) => [1 / 3, 2 / 3].map((q) => Math.max(unit, Math.round(at(q) / unit) * unit));
  let [c1, c2] = cutsBy(unitOf(prices[prices.length - 1]));
  // 2026-11-29 낮 관제탑: 가장 비싼 한 상품 때문에 단위가 10만원이 되면 싼 상품이 몰린 가이드(연습용품 5,300~520,000원 → 두 경계 모두 10만원,
  // 웨지 → 두 경계 모두 20만원)는 구간이 하나로 겹쳐 표가 통째로 빠졌다. 겹칠 때만 2/3 지점 가격으로 단위를 다시 고른다(이미 표가 있는 가이드는 그대로).
  let fell = false;
  if (!(c1 < c2)) { [c1, c2] = cutsBy(unitOf(at(2 / 3))); fell = true; }
  if (!(c1 < c2)) return '';
  // 다시 고른 표는 한 표 안에서 표기를 맞춘다(25,000원~5만원처럼 섞이지 않게 — sonnet 검토). 원래 표는 예전 표기 그대로
  const mixed = fell && (c1 % 10000 !== 0 || c2 % 10000 !== 0);
  const man = (w) => (!mixed && w % 10000 === 0 ? `${w / 10000}만원` : won(w));
  const bands = [[`${man(c1)} 미만`, (w) => w < c1], [`${man(c1)}~${man(c2)}`, (w) => w >= c1 && w < c2], [`${man(c2)} 이상`, (w) => w >= c2]];
  const rows = bands.map(([label, f]) => [label, ps.find((pk) => f(freshPrice(pk.id).won)), ps.filter((pk) => f(freshPrice(pk.id).won)).length]).filter(([, pk]) => pk);
  if (rows.length < 2) return '';
  return `<section class="answer budget" aria-label="예산별 1순위"><h2 class="budget-h">예산별 1순위</h2><!--phist--><table class="answer-t"><thead><tr><th>예산</th><th>모델 · 특징</th><th>쿠팡 판매가</th></tr></thead><tbody>${rows
    .map(([label, pk, n]) => { const sp = freshPrice(pk.id); return `<tr><td class="ar"><b>${esc(label)}</b><small>${n}종 중</small></td><td><a href="/p/${pk.id}">${esc(byId[pk.id].p.name)}</a><small>${esc(pk.short ?? pk.role ?? '')}${pk.skill ? ` · ${esc(pk.skill)}` : ''}</small></td><td class="aw">${won(sp.won)}<small>${+sp.d.slice(5, 7)}.${+sp.d.slice(8, 10)} 확인</small><a class="answer-go" href="${esc(outHref(pk.id))}" target="_blank" rel="sponsored nofollow noopener">쿠팡에서 보기</a></td></tr>`; })
    .join('')}</tbody></table><p class="note">가격 구간은 이 비교에 있는 상품의 쿠팡 판매가 분포로 나눴고, 구간마다 편집 점수 순위가 가장 높은 상품입니다(주관적 편집 점수 기준).</p><!--/phist--></section>`;
}
function seasonSection(g, inCat = false) {
  if (!seasonOn(g)) return '';
  const re = new RegExp(g.season.match);
  const ps = rankedPicks(g).filter((pk) => re.test(byId[pk.id]?.p.name ?? '') && outHref(pk.id) && !GONE[pk.id]);
  if (ps.length < 2) return '';
  const sex = (n) => (/여성|우먼|레이디/.test(n) ? '여성' : /남성/.test(n) ? '남성' : '판매처 확인');
  const ord = { 남성: 0, 여성: 1, '판매처 확인': 2 };
  const rows = [...ps]
    .sort((a, b) => ord[sex(byId[a.id].p.name)] - ord[sex(byId[b.id].p.name)] || totalScore(b) - totalScore(a))
    .map((pk) => {
      const nm = byId[pk.id].p.name;
      const sp = freshPrice(pk.id);
      return `<tr><td><a href="/p/${pk.id}">${esc(nm)}</a><small>${esc(pk.short ?? pk.role ?? '')}</small></td><td class="al">${sex(nm) === '판매처 확인' ? (/양손/.test(nm) ? '양손 · 성별 확인' : '성별 확인') : `${esc(sex(nm))}${/양손/.test(nm) ? '·양손' : ''}`}</td><td class="as">${totalScore(pk).toFixed(1)}</td><td class="aw">${phist(sp ? `${won(sp.won)}<small>${+sp.d.slice(5, 7)}.${+sp.d.slice(8, 10)} 확인</small>` : '<small>판매처에서 확인</small>')}<a class="season-go" href="${esc(outHref(pk.id))}" target="_blank" rel="sponsored nofollow noopener">쿠팡에서 보기</a></td></tr>`;
    })
    .join('');
  return `<section class="answer season" id="${esc(g.season.id)}" aria-label="${esc(g.season.title)}"><p class="answer-lead"><b>${esc(g.season.title)}:</b> ${inCat ? `${esc(guideName(g))}에서 ` : ''}${esc(String(g.season.lead ?? '').replace('{n}', String(ps.length)))}</p>
<div class="tablewrap"><table class="answer-t"><caption>${esc(g.season.title)} · 같은 성별 안에서 주관적 편집 점수 순, 가격은 확인일 기준이라 현재 가격과 다를 수 있음</caption><thead><tr><th>모델 · 특징</th><th>구분</th><th>점수</th><th>쿠팡 판매가</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}
// 한 줄 결론: 예산 기준 1개 + 쉬움(초보·중급) 또는 성능(상급·프로) 기준 1개. howto.json 의 conclusion 으로 수동 지정 가능
function conclusionBox(g, ps, skill) {
  if (ps.length < 2) return '';
  const man = howtoOf(g, skill)?.conclusion ?? {};
  const pick = (id) => ps.find((pk) => pk.id === id);
  // 초보 기준(로프트·샤프트)에 맞지 않는 연결 상품은 결론 후보에서 뒤로 미룬다
  const ok = ps.filter((pk) => !issuesOf(g, pk).length);
  const pool = ok.length >= 2 ? ok : ps;
  const sc = pool.map(totalScore).sort((a, b) => b - a);
  const median = sc[Math.floor((sc.length - 1) / 2)];
  const budget = pick(man.budget) ?? [...pool].filter((pk) => totalScore(pk) >= median && pickPrice(pk.id)).sort((a, b) => orderPrice(a.id) - orderPrice(b.id))[0];
  const hard = skill === '고급' || skill === '프로';
  const ei = easyIdx(g);
  const order = hard || ei < 0 ? pool : [...pool].sort((a, b) => (b.scores?.[ei] ?? 0) - (a.scores?.[ei] ?? 0) || totalScore(b) - totalScore(a));
  const second = pick(man.easy) ?? order.find((pk) => pk.id !== budget?.id);
  const card = (label, why, pk) => {
    if (!pk) return '';
    const p = byId[pk.id].p;
    const image = imageOf(p.id, byId[pk.id].hist);
    return `<div class="cc"><span class="cc-l">${esc(label)}</span><a class="cc-p" href="/p/${p.id}">${image ? `<img src="${esc(image)}" alt="" width="64" height="64" loading="lazy" decoding="async">` : ''}<span><b>${esc(p.name)}</b><small>${esc(why)}</small></span></a>${priceLine(p.id, 'cc-won')}${buyBtn(p.id, 'btn sm')}</div>`;
  };
  return `<section class="conclusion" aria-label="한 줄 결론"><h2>한 줄 결론</h2><div class="cc-grid">
${card('예산 기준 추천', man.budget ? '편집자 지정' : '편집 점수 상위 절반 중 쿠팡 판매가가 가장 낮은 모델', budget)}
${card(hard || ei < 0 ? '성능 기준 추천' : '쉬움 기준 추천', man.easy ? '편집자 지정' : hard || ei < 0 ? '이 단계 편집 점수 1위' : `${(g.criteria ?? [])[ei]} 점수가 가장 높은 모델`, second)}
</div></section>`;
}
// 모바일 하단 고정: 1위 상품 가격 보기
function stickyBuy(pk, label = '1위', btnText = '1위 상품 가격 보기', aria = '1위 상품 바로가기') {
  if (!pk) return '';
  const p = byId[pk.id].p;
  const sp = freshPrice(p.id);
  // 2026-11-19 셀프 개선: 상품 이름을 상품 상세(/p/) 링크로 — 10-20~11-18 고정 버튼 쿠팡 클릭 0건(가이드 페이지뷰 217), 쿠팡 클릭은 상품 페이지에서 가장 많이 남.
  // .sb-t 는 통째로 콘텐츠 지문에서 빠지므로(contentKey) '마지막 업데이트'·IndexNow 는 바뀌지 않는다
  return `<div class="stickybuy" role="complementary" aria-label="${esc(aria)}"><span class="sb-t"><b>${esc(label)}</b> <a class="sb-p" href="/p/${p.id}">${esc(p.name)}</a>${sp ? ` · ${won(sp.won)}` : ''}</span>${buyBtn(p.id, 'btn sm', btnText)}</div>`;
}
// 구형 모델이 실력별 1위일 때 이유와 최신 모델 1위
function oldModelNote(g, reps) {
  const lines = reps
    .map((pk) => {
      const y = yearOf(g, pk);
      if (!y || y >= CUR_YEAR - 1) return '';
      const crit = g.criteria ?? [];
      const bi = crit.findIndex((c) => c.includes('가성비'));
      const why = bi >= 0 && pk.scores?.[bi] >= 4 ? '가성비(가격 대비 성능) 점수가 높아' : '항목 점수 합계가 높아';
      const newer = rankedPicks(g).find((x) => x.skill === pk.skill && (yearOf(g, x) ?? 0) >= CUR_YEAR - 1);
      return `<li><b>${esc(pk.skill)} 1위 ${esc(byId[pk.id].p.name)}</b>는 ${y}년 모델로, ${why} 1위입니다.${newer ? ` ${CUR_YEAR - 1}년 이후 모델 중에서는 <a href="/p/${newer.id}">${esc(byId[newer.id].p.name)}</a>가 1위입니다.` : ''}</li>`;
    })
    .filter(Boolean);
  return lines.length ? `<ul class="old-note">${lines.join('')}</ul>` : '';
}
// 쿠팡 판매처가 없는 참고 모델 목록
function offerlessList(g) {
  const xs = offerless(g);
  if (!xs.length) return '';
  return `<section class="offerless"><h3>쿠팡 판매처 없는 참고 모델 <small>순위·비교표에서 제외</small></h3><ul>${xs
    .map((pk) => {
      const p = byId[pk.id].p;
      const ext = extOf(p.id);
      return `<li><a href="/p/${p.id}">${esc(p.name)}</a> <span class="tag none">판매처 없음</span> <small>${esc(pk.short ?? pk.role ?? '')}${ext ? ` · <a href="${esc(ext.url)}" target="_blank" rel="nofollow noopener">${esc(ext.store)}에서 확인 ›</a> (제휴 아님)` : ''}</small></li>`;
    })
    .join('')}</ul><p class="note">쿠팡에 국내 정품 판매처가 없는 모델입니다. 가격을 확인할 수 없어 순위에서 뺐습니다.</p></section>`;
}
const DIST_NOTE = '비거리 점수는 헤드 설계(반발·스핀·탄도)와 일반적인 사용자 평가를 바탕으로, 각 제품이 맞는 스윙 스피드에서 낼 수 있는 거리 잠재력을 매긴 주관적 참고값(10점 만점)입니다. 실측 비거리가 아니며 스윙에 맞지 않는 제품은 오히려 거리가 줄 수 있습니다.';
// 비거리 비교 추천: 비거리 점수 순위 + 실력별 비거리 1위
function distCompare(g, ids) {
  const ps = g.picks.filter((pk) => pk.dist && byId[pk.id] && sellable(pk.id) && (!ids || ids.includes(pk.id)));
  if (!ps.length) return '';
  const sorted = [...ps].sort((x, y) => y.dist - x.dist || (y.scores ? avg(y.scores) : 0) - (x.scores ? avg(x.scores) : 0));
  const tops = ids ? [] : SKILLS.map((s) => ({ s, pk: sorted.find((pk) => pk.skill === s && !pk.unisex) ?? sorted.find((pk) => pk.skill === s) })).filter((x) => x.pk);
  const sk = (s) => `<span class="skill sk-${SKILLS.indexOf(s) + 1}">${s}</span>`;
  return `<section class="dist"><h2>비거리 비교 추천 <small>거리 잠재력 순위</small></h2>
${tops.length ? `<div class="dist-top">${tops
    .map(({ s, pk }) => {
      const { p, hist } = byId[pk.id];
      const image = imageOf(p.id, hist);
      return `<a href="/p/${p.id}">${sk(s)}<span class="dist-tl">${esc(s)} 비거리 추천</span>${image ? `<img src="${esc(image)}" alt="" loading="lazy" decoding="async" width="212" height="212">` : ''}<b>${esc(p.name)}</b><span class="dist-n">${pk.dist}<small>/10</small></span>${levelBadge(p.id)}</a>`;
    })
    .join('')}</div>` : ''}
<ol class="dist-list">${sorted
    .map((pk) => {
      const { p, hist } = byId[pk.id];
      const image = imageOf(p.id, hist);
      return `<li><a href="/p/${p.id}">${image ? `<img src="${esc(image)}" alt="" loading="lazy" decoding="async" width="212" height="212">` : '<span class="dimg"></span>'}<span class="dname"><b>${esc(p.name)}</b><span class="tierline">${pk.skill ? sk(pk.skill) : ''}${levelBadge(p.id)}</span></span><span class="bar dist"><i style="width:${pk.dist * 10}%"></i></span><b class="dnum">${pk.dist}</b></a></li>`;
    })
    .join('')}</ol>
<p class="note">※ ${DIST_NOTE}</p></section>`;
}

// ---------- 상품 상세: 사진 갤러리와 비교 분석 ----------
const galleryConf = readJson(join(ROOT, 'config', 'gallery.json'), { base: '', images: {} });
function galleryOf(p, hist) {
  const list = (galleryConf.images[p.id] ?? []).map((path) => galleryConf.base + path);
  const first = imageOf(p.id, hist);
  if (!list.length && first) list.push(first);
  return [...new Set(list)];
}
function gallery(p, hist) {
  const imgs = galleryOf(p, hist);
  if (!imgs.length) return '';
  return `<div class="gal">
<div class="gal-main"><img id="galMain" src="${esc(imgs[0])}" alt="${esc(p.name)}" width="492" height="492" fetchpriority="high"></div>
${imgs.length > 1 ? `<div class="gal-thumbs">${imgs.map((src, i) => `<button type="button" class="gal-t${i === 0 ? ' on' : ''}" data-src="${esc(src)}" aria-label="사진 ${i + 1}"><img src="${esc(src)}" alt="" loading="lazy" decoding="async" width="212" height="212"></button>`).join('')}</div>` : ''}
<p class="gal-note">쿠팡 판매 상품 사진 · 판매처마다 옵션 구성이 다를 수 있습니다</p>
</div>`;
}
const guidesOf = (id) => guides.filter((g) => g.picks.some((pk) => pk.id === id) && !g.mergeInto);
function analysis(p) {
  return guidesOf(p.id)
    .map((g) => {
      const pk = g.picks.find((x) => x.id === p.id);
      const sr = stageRank(g, p.id);
      const total = pk.scores ? avg(pk.scores) : null;
      return `<section class="ana">
<div class="ana-head">
<div class="ana-score"><b>${total ? total.toFixed(1) : '-'}</b><small>/ 5</small><span>편집 점수</span></div>
<div><p class="ana-kicker">${esc(guideName(g))}${unisexBadge(pk)}</p><h2>${sr ? `<em>${esc(sr.label)}</em>${sr.warn ? ' <small>(연결 상품 옵션이 초보 기준과 맞지 않아 순위 제외)</small>' : sr.skill ? ` <small>(${esc(sr.skill)} ${sr.n}종 중${(() => { const k = kindOf(g, p.id); if (!k || sr.warn) return ''; const kl = rankedPicks(g).filter((x) => (x.skill ?? null) === sr.skill && !warned(g, x) && kindOf(g, x.id) === k); const kr = kl.findIndex((x) => x.id === p.id) + 1; return kr && kl.length >= 2 ? ` · ${esc(k)} ${kr}위` : ''; })()})</small>` : ''}` : '<em>순위 제외</em> <small>(쿠팡 판매처 없음)</small>'} · ${esc(pk.role)}</h2>
${pk.verdict ? `<p class="ana-verdict">“${esc(pk.verdict)}”</p>` : ''}</div>
</div>
<div class="ana-grid">
<div class="ana-crit">${(g.criteria ?? []).map((c, i) => `<div class="ana-row"><span>${esc(c)}</span><span class="bar"><i style="width:${(pk.scores?.[i] ?? 0) * 20}%"></i></span><b>${pk.scores?.[i] ?? '-'}</b></div>`).join('')}</div>
<div class="ana-pc"><p class="pro">${(pk.pros ?? []).map((t) => `＋ ${esc(t)}`).join('<br>')}</p><p class="con">${(pk.cons ?? []).map((t) => `－ ${esc(t)}`).join('<br>')}</p></div>
</div>
${sellable(p.id) ? infographic(g, p.id) : ''}
<a class="more-link" href="/g/${g.slug}">${esc(shortTitle(g.title))} 비교 전체 보기 ›</a>
</section>`;
    })
    .join('');
}

// 가격 기록 영역: 일별 기록(직접 입력·API)이 있을 때만 추이 그래프(30일·90일)와 역대 최저가 대비 현재가를 보여 준다.
// 기록이 없으면 영역 자체를 숨기고, 가격이 14일을 넘으면 한 줄 안내만 둔다. 가격 안내 문단은 푸터에 한 번만 있다.
function priceHistory(p, hist, a) {
  if (!sellable(p.id) || !a) return '';
  // 가격 기록 영역은 가격만 바뀌어도 내용이 달라지므로 <!--phist--> 표시 사이를 콘텐츠 지문에서 뺀다
  if (!freshPrice(p.id)) return `<!--phist--><p class="note phist-stale">최근 확인한 가격이 ${PRICE_STALE_DAYS}일을 넘어 가격 정보를 숨겼습니다. 쿠팡에서 현재 가격을 확인하세요.</p><!--/phist-->`;
  const vsMin = pct(a.cur, a.allMin);
  const panel = (days, on) => {
    const from = addDays(a.last.d, -days);
    const pts = hist.points.filter((pt) => pt.d >= from);
    return `<div class="tabpanel${on ? ' on' : ''}" data-panel="ph${days}">${pts.length > 1 ? chart(pts, a.allMin) : '<p class="note">기록이 더 쌓이면 그래프가 표시됩니다.</p>'}</div>`;
  };
  return `<!--phist--><section class="phist tabs-wrap"><h2>가격 추이 <small>(${a.days}일 기록 · ${dayLabel(a.last.d)} 기준)</small></h2>
<p class="verdict ${a.verdict.cls}"><b>${a.verdict.label}</b> · ${esc(a.verdict.text)}</p>
<section class="stats">
<div><span>${PRICE_MODE === 'api' ? '최근 최저가' : '최근 확인가'}</span><b>${won(a.cur)}</b></div>
<div><span>역대 최저가</span><b>${won(a.allMin)}</b></div>
<div><span>역대 최저 대비</span><b class="${vsMin > 0 ? 'up' : ''}">${vsMin > 0.05 ? `+${vsMin.toFixed(1)}%` : '최저가'}</b></div>
<div><span>30일 평균</span><b>${won(a.avg30)}</b></div>
</section>
<div class="tabs" role="tablist"><button type="button" class="tab on" data-tab="ph30">최근 30일</button><button type="button" class="tab" data-tab="ph90">최근 90일</button></div>
${panel(30, true)}${panel(90, false)}
</section><!--/phist-->`;
}

// ---------- 상품 설명 자동 작성: 데이터(사양·실력 단계·강점·약점·추천 대상·같은 가이드 상품)만 조합하고, 사실을 지어내지 않는다 ----------
// 상품의 대표 가이드(쿠팡 판매처가 있으면 처음 등록된 가이드)와 그 안의 평가
const mainPick = (id) => {
  const g = guidesOf(id)[0];
  return g ? { g, pk: g.picks.find((x) => x.id === id) } : null;
};
// 판매 종료·쿠팡 판매처 없는 상품 페이지: 쿠팡 가격 상자 대신 같은 가이드에서 지금 쿠팡 링크가 있는 상품 3개(같은 실력 단계 먼저)를 보여 준다.
// 막다른 화면에서 바로 나가는 방문을 비교 상품으로 잇기 위함(2026-11-04 셀프 개선). 판매 상태에 따라 바뀌는 영역이라 가격처럼 콘텐츠 지문에서 뺀다(phist)
// 2026-11-21: 성별이 섞인 가이드(장갑 등)에서 '여성 겨울 양손 장갑' 판매 종료 페이지에 남성 양피 장갑 3개가 대신 나와(11-20 ChatGPT 방문, 이동 0),
// 상품명·역할·사양에 같은 성별·용도 낱말(여성, 겨울·방한, 양손)이 있는 상품을 먼저 보여 준다. 성별이 다르면 뒤로 보낸다
const ALT_FEATS = [/여성|레이디|우먼|women/i, /겨울|방한|보온|윈터/, /양손/];
const altText = (x) => [byId[x.id]?.p.name, x.role, ...(x.specs ?? [])].join(' ');
function altLike(base, x) {
  const a = altText(base), b = altText(x);
  return ALT_FEATS.reduce((n, re, i) => n + (re.test(a) && re.test(b) ? 1 : 0) - (i === 0 && re.test(a) !== re.test(b) ? 1 : 0), 0);
}
function altBox(p) {
  const mp = mainPick(p.id);
  if (!mp) return '';
  const pool = rankedPicks(mp.g).filter((x) => x.id !== p.id && !warned(mp.g, x));
  const sk = mp.pk?.skill ?? null;
  const base = mp.pk ?? { id: p.id };
  const list = [...pool.filter((x) => (x.skill ?? null) === sk), ...pool.filter((x) => (x.skill ?? null) !== sk)]
    .map((x, i) => ({ x, i, s: altLike(base, x) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((o) => o.x)
    .slice(0, 3);
  if (!list.length) return '';
  const why = GONE[p.id] ? '이 상품은 지금 쿠팡에서 찾을 수 없습니다.' : '이 상품은 쿠팡 판매처가 없습니다.';
  return `<!--phist--><div class="pd-alt"><p class="pd-alt-k">${why} 같은 비교에서 지금 볼 수 있는 상품${sk && (list[0].skill ?? null) === sk ? ` (${esc(sk)} 먼저)` : ''}</p><ul>${list.map((x) => `<li><a href="/p/${x.id}">${esc(byId[x.id].p.name)}${x.skill ? ` <small>${esc(x.skill)}</small>` : ''} ›</a></li>`).join('')}</ul></div><!--/phist-->`;
}
// 판매 중인 상품 페이지: 요약 아래에 같은 비교의 다른 상품 3개(같은 실력 단계 먼저, 점수가 가까운 순)를 보여 준다.
// 11-04·11-16 가이드에서 상품 페이지를 하나씩 열고 10초 안에 목록으로 돌아가 다음 상품을 여는 '목록 ↔ 상품 왕복' 방문(클릭 0)이 반복돼,
// 상품 페이지 위쪽에서 바로 옆 상품으로 넘어갈 길을 낸다(2026-11-17 셀프 개선 실험). 순위·판매 상태로 바뀌는 영역이라 콘텐츠 지문에서 뺀다(phist)
// 소모품 상자(2026-11-22 관제탑, 실험): 채·장비 상품 쪽에 장갑·공 1순위를 가격·쿠팡 버튼과 함께 둔다.
// 근거(쿠팡 주문 10/01~11/21): 골프채 클릭 46회에 골프채 구매 0건, 장갑은 클릭 7회에 자연 주문 5건(4건이 실제 장갑).
// 순위·가격은 장갑·공 가이드 자료 그대로(새 문구·숫자 없음). 장갑·공·연습용품 쪽에는 두지 않는다.
const ACC_FROM = new Set(['driver', 'wood', 'utility', 'iron', 'wedge', 'putter', 'rangefinder', 'gps', 'launch', 'shoes', 'bag']);
function accBox(p) {
  if (!ACC_FROM.has(p.category)) return '';
  const top = (cat) => {
    const g = guidesFor(cat)[0];
    const pk = g && rankedPicks(g).find((x) => byId[x.id]?.p.category === cat && !warned(g, x) && !GONE[x.id] && outHref(x.id) && freshPrice(x.id));
    return pk ? [catName[cat] ?? cat, pk] : null;
  };
  const rows = [top('glove'), top('ball')].filter(Boolean);
  if (!rows.length) return '';
  return `<div class="accbox"><p class="accbox-h">함께 준비할 소모품</p>${rows
    .map(([label, x]) => `<div class="acc-row"><span class="acc-t"><small>${esc(label)} 편집 점수 1순위</small><a href="/p/${x.id}">${esc(byId[x.id].p.name)}</a><!--phist--><b>${won(freshPrice(x.id).won)}</b><!--/phist--></span>${buyBtn(x.id, 'btn sm', '가격 보기')}</div>`)
    .join('')}</div>`;
}
function peerBox(p) {
  if (!sellable(p.id)) return '';
  const mp = mainPick(p.id);
  if (!mp?.pk) return '';
  const pool = kindFirst(mp.g, mp.pk, rankedPicks(mp.g).filter((x) => x.id !== p.id && !warned(mp.g, x)));
  const sk = mp.pk.skill ?? null;
  const near = (a, b) => Math.abs(totalScore(a) - totalScore(mp.pk)) - Math.abs(totalScore(b) - totalScore(mp.pk));
  const kd = kindOf(mp.g, mp.pk.id);
  const sameK = (x) => !kd || kindOf(mp.g, x.id) === kd;
  const list = [...pool.filter((x) => (x.skill ?? null) === sk && sameK(x)).sort(near), ...pool.filter((x) => sameK(x) && (x.skill ?? null) !== sk), ...pool.filter((x) => !sameK(x) && (x.skill ?? null) === sk).sort(near), ...pool.filter((x) => !sameK(x) && (x.skill ?? null) !== sk)].slice(0, 3);
  if (!list.length) return '';
  return `<!--phist--><div class="pd-alt pd-peer"><p class="pd-alt-k">같은 비교의 다른 상품${sk && list.some((x) => (x.skill ?? null) === sk) ? ` (${esc(sk)} 먼저)` : ''}</p><ul>${list.map((x) => `<li><a href="/p/${x.id}">${esc(byId[x.id].p.name)}${x.skill ? ` <small>${esc(x.skill)}</small>` : ''} ›</a></li>`).join('')}</ul></div><!--/phist-->`;
}
// 사양 칸 중 구매 판단에 쓰는 것(번호·로프트·샤프트·구성·길이 등)을 '이름 값' 형태로
const SPEC_KEYS = /번호|로프트|샤프트|사양|구성|길이|헤드|유형|구조|소재|조임/;
function specPairs(g, pk) {
  return (g.specRows ?? [])
    .map((label, i) => ({ label: label.replace('연결 상품 ', ''), value: pk.specs?.[i] }))
    .filter((x) => x.value && x.value !== '-' && !/판매처 확인|공식몰 확인/.test(x.value) && SPEC_KEYS.test(x.label));
}
// 메타 설명: 사양 + 가격대(N만원대, 기준가) + 실력 단계·추천 대상
function productDesc(p) {
  const m = mainPick(p.id);
  if (!m) return `${p.name}: ${p.summary}`.slice(0, 160);
  const { g, pk } = m;
  const specs = specPairs(g, pk).map((x) => `${x.label} ${x.value}`).join(' · ');
  const base = pickPrice(p.id);
  const who = pk.skill ? `${SKILL_WORD[pk.skill]}용` : '';
  return `${p.name}${specs ? ` — ${specs}` : ''}${base ? `, 쿠팡 판매가 ${manwonBand(base)}` : ''}. ${who ? `${who}으로 ` : ''}${pk.forWhom}께 맞는 모델로 분류했습니다. 강점: ${pk.plus ?? pk.pros?.[0] ?? ''}.`.slice(0, 160);
}
// 같은 실력 단계의 비교 상품(순위에 든 상품 중 점수가 가까운 순)
function peersOf(g, pk, n = 2) {
  const near = (list) => list.sort((x, y) => Math.abs(totalScore(x) - totalScore(pk)) - Math.abs(totalScore(y) - totalScore(pk))).slice(0, n);
  if (kindOf(g, pk.id)) {
    const kin = kindOnly(g, pk, rankedPicks(g).filter((x) => x.id !== pk.id && !warned(g, x)));
    const kSame = near(kin.filter((x) => (x.skill ?? null) === (pk.skill ?? null)));
    if (kSame.length) return kSame;
    if (kin.length) return near(kin);
  }
  const same = near(rankedPicks(g).filter((x) => x.id !== pk.id && (x.skill ?? null) === (pk.skill ?? null) && !warned(g, x)));
  if (same.length) return same;
  // 같은 단계에 다른 모델이 없으면(가이드에서 그 단계 1종뿐) 다른 단계에서 점수가 가까운 모델과 비교 — 2026-11-25 '비슷한 모델 차이'가 빠진 상품 쪽 3곳
  return near(rankedPicks(g).filter((x) => x.id !== pk.id && !warned(g, x)));
}
// 본문 2~3문단: 이런 분께 맞아요 / 이런 분은 다른 선택이 나아요 / 비슷한 상품과 차이
function productStory(p) {
  const m = mainPick(p.id);
  if (!m) return '';
  const { g, pk } = m;
  const crit = g.criteria ?? [];
  const name = (id) => byId[id].p.name;
  const link = (id) => `<a href="/p/${id}">${esc(name(id))}</a>`;
  const iss = issuesOf(g, pk);
  // 1) 이런 분께 맞아요
  const fit = `<p>${esc(pk.forWhom)}께 맞는 모델입니다.${pk.skill ? ` ${esc(guideName(g))}에서 <b>${esc(SKILL_WORD[pk.skill])}</b> 단계로 분류했습니다.` : ''}${pk.pros?.length ? ` 강점으로 꼽은 점: ${pk.pros.map((t) => esc(t.replace(/[.。]\s*$/, ''))).join(' · ')}.` : ''}</p>`;
  // 2) 이런 분은 다른 선택이 나아요
  const others = [];
  if (iss.length) others.push(`연결된 쿠팡 상품은 ${esc(iss.map((x) => x.msg.split(' · ')[0].replace('연결 상품 ', '')).join(', '))} 옵션이라 초보 기준과 맞지 않습니다. 같은 모델의 ${esc(variantsNeed(p.id) || '권장 옵션')}을 고르세요.`);
  if (pk.cons?.length) others.push(`감안할 점: ${pk.cons.map((t) => esc(t.replace(/[.。]\s*$/, ''))).join(' · ')}. 이 점이 마음에 걸린다면 다른 모델을 함께 보세요.`);
  const cheaper = kindOnly(g, pk, rankedPicks(g))
    .filter((x) => x.id !== pk.id && (x.skill ?? null) === (pk.skill ?? null) && !warned(g, x) && pickPrice(x.id) && pickPrice(pk.id) && priceLevel(x.id)?.n < priceLevel(pk.id)?.n)
    .sort((x, y) => totalScore(y) - totalScore(x))[0];
  if (cheaper) others.push(pdep(`예산을 줄이고 싶다면 같은 단계의 ${link(cheaper.id)}(${esc(priceLevel(cheaper.id).label)})가 있습니다.`));
  const si = pk.skill ? SKILLS.indexOf(pk.skill) : -1;
  if (si > 0) {
    const easier = kindOnly(g, pk, rankedPicks(g)).find((x) => x.skill === SKILLS[si - 1] && !warned(g, x));
    if (easier) others.push(`더 쉽게 다룰 모델을 원하면 ${esc(SKILL_WORD[SKILLS[si - 1]])} 단계 1위 ${link(easier.id)}를 보세요.`);
  }
  const alt = others.length ? `<p>${others.join(' ')}</p>` : '';
  // 3) 비슷한 상품과 차이 (주관 점수 비교)
  const diffs = peersOf(g, pk)
    .map((x) => {
      const up = [], down = [];
      crit.forEach((c, i) => {
        const d = (pk.scores?.[i] ?? 0) - (x.scores?.[i] ?? 0);
        if (d >= 1) up.push(c);
        if (d <= -1) down.push(c);
      });
      const lv = priceLevel(pk.id)?.label && priceLevel(x.id)?.label ? pdep(` 가격대는 ${esc(priceLevel(pk.id).label)}, ${esc(josa(name(x.id), '은', '는'))} ${esc(priceLevel(x.id).label)}입니다.`) : '';
      const stg = (x.skill ?? null) !== (pk.skill ?? null) ? `(${x.skill ? `${esc(SKILL_WORD[x.skill])} 단계` : '단계 미지정'})` : '';
      if (!up.length && !down.length) return `<li>${link(x.id)}${stg}와는 항목별 점수가 비슷합니다.${lv}</li>`;
      return `<li>${link(x.id)}${stg}보다 ${up.length ? `${esc(up.join('·'))} 점수는 높게` : ''}${up.length && down.length ? ', ' : ''}${down.length ? `${esc(down.join('·'))} 점수는 낮게` : ''} 매겼습니다.${lv}</li>`;
    })
    .join('');
  const near = diffs ? `<h3>비슷한 상품과 차이</h3><ul>${diffs}</ul><p class="note">점수 비교는 이 사이트의 주관적 편집 점수 기준입니다.</p>` : '';
  return `<section class="prose story"><h2>이런 분께 맞아요</h2>${fit}${alt ? `<h3>이런 분은 다른 선택이 나아요</h3>${alt}` : ''}${near}</section>`;
}
// 상품 첫 화면 '바로 답'(2026-10-28 관제탑: ChatGPT 유입은 첫 문장 답을 인용): 추천 대상·감안할 점·쿠팡 판매가(확인일)·같은 단계 1위
const phist = (t) => `<!--phist-->${t}<!--/phist-->`; // 가격·확인일은 콘텐츠 지문에서 뺀다
function productAnswer(p) {
  const m = mainPick(p.id);
  if (!m) return '';
  const { g, pk } = m;
  const nm = p.name;
  const sp = freshPrice(p.id);
  const sr = stageRank(g, p.id);
  const stage = pk.skill ? `${SKILL_WORD[pk.skill]} 단계` : '';
  const kd = kindOf(g, p.id);
  const kTop = kd ? kindOnly(g, pk, rankedPicks(g)).find((x) => (x.skill ?? null) === (pk.skill ?? null) && !warned(g, x)) : null;
  const top = kTop ?? (pk.skill ? stageTop(g, pk.skill) : rankedPicks(g)[0]);
  const scope = `${stage ? `${stage} ` : ''}${kTop ? `${kd} ` : ''}`;
  const rankTxt = top && top.id === p.id && sr && !sr.warn
    ? ` ${esc(guideName(g))}에서 ${esc(scope)}1위 모델입니다.`
    : top && top.id !== p.id ? ` 같은 ${scope ? esc(scope.trim()) : '비교'} 1위는 <a href="/p/${top.id}">${esc(byId[top.id].p.name)}</a>입니다.` : '';
  return `<p class="answer-lead pd-answer"><b>결론:</b> ${esc(nm)}${hasBatchim(nm) ? '은' : '는'} ${pk.skill ? `${esc(SKILL_WORD[pk.skill])}용으로 ` : ''}${esc(pk.forWhom)}께 맞는 모델입니다.${pk.cons?.[0] ? ` 감안할 점: ${esc(pk.cons[0].replace(/[.。]$/, ''))}.` : ''}${sp ? phist(` 쿠팡 판매가 ${won(sp.won)}(${dayLabel(sp.d)} 확인, 현재 가격과 다를 수 있음).`) : ''}${rankTxt}</p>`;
}
// 상품 FAQ '비슷한 모델과 차이'(2026-10-28 관제탑: ChatGPT 에 'A vs B'·'○○ 어때?'로 묻는다). 같은 단계 비교 상품 1~2개, 편집 점수·가격대·판매가만
// 상품 쪽 질문 2개 추가(2026-11-22 관제탑): "단점은?", "누구에게 맞나요?" — 답은 가이드 자료(cons·pros·forWhom) 그대로, 새로 지은 내용 없음.
// 근거: ChatGPT 손님은 "○○ 단점"처럼 묻는데 상품 쪽에 '단점' 낱말이 한 번도 없었다(감안할 점·아쉬운 점으로만 적음).
function extraFaq(p) {
  const pk = mainPick(p.id)?.pk;
  if (!pk) return [];
  const out = [];
  if (pk.cons?.length) out.push({ q: `${p.name} 단점은?`, a: `단점(감안할 점)은 ${pk.cons.join(', ')}입니다.${pk.pros?.length ? ` 강점은 ${pk.pros.join(', ')}입니다.` : ''}` });
  if (pk.forWhom) out.push({ q: `${p.name} 누구에게 맞나요?`, a: `이런 분께 맞습니다: ${pk.forWhom}.` });
  return out;
}
function productFaq(p) {
  const m = mainPick(p.id);
  if (!m) return [];
  const { g, pk } = m;
  const crit = g.criteria ?? [];
  const nm = p.name;
  return peersOf(g, pk, 2).map((x) => {
    const xn = byId[x.id].p.name;
    const up = [], down = [];
    crit.forEach((c, i) => {
      const d = (pk.scores?.[i] ?? 0) - (x.scores?.[i] ?? 0);
      if (d >= 1) up.push(c);
      if (d <= -1) down.push(c);
    });
    const tw = (k, w) => `${k}${hasBatchim(k) ? '은' : '는'} ${w ? `${SKILL_WORD[w]} 단계` : '단계를 따로 정하지 않은 모델'}`;
    const same = (x.skill ?? null) !== (pk.skill ?? null) ? `${guideName(g)}에서 ${tw(nm, pk.skill)}, ${tw(xn, x.skill)}입니다.` : pk.skill ? `두 모델 모두 ${guideName(g)}에서 ${SKILL_WORD[pk.skill]} 단계로 분류했습니다.` : `두 모델 모두 ${guideName(g)}에서 비교했습니다.`;
    const diff = up.length || down.length
      ? ` ${nm}${hasBatchim(nm) ? '은' : '는'} ${[up.length ? `${up.join('·')} 점수를 더 높게` : '', down.length ? `${down.join('·')} 점수를 더 낮게` : ''].filter(Boolean).join(', ')} 매겼습니다(주관적 편집 점수).`
      : ' 항목별 편집 점수는 비슷합니다.';
    const lv = priceLevel(p.id)?.label && priceLevel(x.id)?.label ? ` 가격대는 ${nm} ${priceLevel(p.id).label}, ${xn} ${priceLevel(x.id).label}입니다.` : '';
    const a1 = freshPrice(p.id), a2 = freshPrice(x.id);
    const pr = a1 && a2 ? ` 쿠팡 판매가는 ${won(a1.won)}(${dayLabel(a1.d)} 확인)과 ${won(a2.won)}(${dayLabel(a2.d)} 확인)입니다.` : '';
    return { q: `${nm}${hasBatchim(nm) ? '과' : '와'} ${xn}의 차이는?`, a: `${same}${diff}`, lv, pr, x: x.id };
  });
}
// 같은 상품 묶음(2026-11-11 장갑 1번: 장갑은 소모품이라 묶음이 손님에게 싸고 주문 금액은 커진다): products.json pack = 낱장 상품 → 묶음 상품 id.
// 낱장 쪽에는 묶음(1장 기준 가격 함께)을, 묶음 쪽에는 '사이즈 먼저 확인할 낱장'을 보여 준다. 가격·확인일은 콘텐츠 지문에서 뺀다
const PACK_OF = Object.fromEntries(config.products.filter((x) => x.pack).map((x) => [x.pack, x.id]));
function packBox(p) {
  const other = p.pack ?? PACK_OF[p.id];
  if (!other || !byId[other] || GONE[other] || !outHref(other)) return '';
  const isPack = !p.pack;
  const n = Number(/(\d+)\s*장/.exec(byId[isPack ? p.id : other].p.name)?.[1] ?? 0);
  const sp = freshPrice(other);
  const per = !isPack && sp && n > 1 ? ` · 1장 기준 약 ${won(Math.round(sp.won / n / 100) * 100)}` : '';
  const lead = isPack ? '사이즈를 먼저 확인하려면 같은 장갑 낱장' : `같은 장갑 ${n > 1 ? `${n}장 ` : ''}묶음도 있습니다`;
  return `<div class="pd-pack"><p class="pd-pack-k">${esc(lead)}</p><p class="pd-pack-n"><a href="/p/${other}">${esc(byId[other].p.name)}</a>${sp ? phist(` <span>쿠팡 판매가 ${won(sp.won)} (${dayLabel(sp.d)} 확인${per})</span>`) : ''}</p><a class="btn pd-pack-btn" href="${esc(outHref(other))}" target="_blank" rel="sponsored nofollow noopener">쿠팡에서 ${isPack ? '낱장' : '묶음'} 보기</a></div>`;
}
const variantsNeedMap = readJson(join(ROOT, 'config', 'variants.json'), {});
const variantsNeed = (id) => variantsNeedMap[id]?.need ?? '';
// 구매 전 확인할 점: 옵션·사이즈·로프트·샤프트·정품 여부처럼 구매 전에 확인할 것만 (장점은 넣지 않는다)
const CHECK_HINT = /확인|선택|옵션|사이즈|구성|버전|정품|AS|길이|로프트|샤프트|강도|번호|수량|호환/;
const CATEGORY_CHECKS = {
  driver: ['판매 페이지 옵션에서 로프트와 샤프트 강도(R·SR·S 등)를 확인하세요.'],
  wood: ['번호(3번·5번·7번)와 로프트, 샤프트 강도를 옵션에서 확인하세요.'],
  utility: ['번호와 로프트, 샤프트 강도를 옵션에서 확인하세요.'],
  iron: ['세트 구성(몇 번부터 몇 번까지, 몇 자루)과 샤프트 종류·강도를 확인하세요.'],
  wedge: ['로프트·바운스와 샤프트를 옵션에서 확인하세요.'],
  putter: ['길이(33·34인치 등)와 헤드 모양을 옵션에서 확인하세요.'],
  ball: ['구성 수량(더즌·알 수)과 색상을 확인하세요.'],
  shoes: ['사이즈(mm)와 발볼 너비를 확인하세요.'],
  glove: ['사이즈와 착용 손(왼손·양손)을 확인하세요.'],
  rangefinder: ['국내 정식 AS 가능 여부를 확인하세요.'],
  gps: ['국내 정식 AS 가능 여부와 국내 골프장 지도 지원을 확인하세요.'],
  launch: ['국내 정식 AS 가능 여부와 함께 쓸 앱·기기 호환을 확인하세요.'],
  bag: ['크기·무게와 수납 구성을 확인하세요.'],
  practice: ['구성품과 크기를 확인하세요.'],
};
function buyChecks(p) {
  const m = mainPick(p.id);
  const out = [];
  if (m) {
    const iss = issuesOf(m.g, m.pk);
    for (const x of iss) out.push(`${x.msg} — 같은 모델의 권장 옵션을 고르세요.`);
    const covered = (label) => (iss.some((x) => x.kind === 'loft') && /로프트|번호/.test(label)) || (iss.some((x) => x.kind === 'shaft') && /샤프트/.test(label));
    for (const x of specPairs(m.g, m.pk)) if (/번호|로프트|샤프트|사양|구성|길이/.test(x.label) && !covered(x.label)) out.push(`이 사이트가 연결한 상품의 ${x.label}: ${x.value} — 원하는 옵션인지 확인하세요.`);
  }
  out.push(...(CATEGORY_CHECKS[p.category] ?? []));
  out.push(...(p.points ?? []).filter((t) => CHECK_HINT.test(t) && !/^\d/.test(t)));
  out.push('국내 정품(병행수입·해외직구 아님)인지, 쿠팡 직매입인지 판매자 배송인지 판매 페이지에서 확인하세요.');
  return [...new Set(out)];
}

// ---------- A vs B 1:1 비교 페이지 (/vs/{A}-vs-{B}) ----------
// 구매 직전에 "A vs B"로 찾는 사람을 위한 페이지. 대량 생성을 막기 위해 '실제로 함께 비교되는' 두 모델만 만든다:
//  - 같은 가이드(같은 카테고리) 안의 두 모델, 판매처가 있고(링크 준비 중 포함) 옵션 경고·남녀 공용으로 끌어온 모델이 아닌 것
//  - 추천 단계가 같거나 바로 옆 단계, 또는 같은 시리즈(두 단계 차이까지). 이름의 종류 표시(게이밍·기계식 등)가 같아야 함
//  - 데이터가 실제로 달라야 함: 항목 점수가 1개 이상 다르고, 점수·주요 사양 차이가 합쳐서 2개 이상
//  - 사이트 전체 VS_MAX 개, 상품 하나당 VS_PER_PRODUCT 개까지. 쿠팡 링크가 있는 상품·같은 단계·높은 단계를 먼저, 가이드마다 돌아가며 고른다
// 문장은 모두 데이터(단계·항목 점수·사양·장단점·추천 대상)에서 조합하고, 사실이나 가격을 지어내지 않는다.
const VS_MAX = 150;
const VS_PER_PRODUCT = 3;
// 두 상품 모두 쿠팡 링크가 있을 때만 만든다(2026-10-19 관제탑)
const vsListed = (id) => sellable(id);
const VS_STRIP = null; // 제목용 짧은 이름: 끝에 붙은 일반 명사(무선·이어폰 등)를 뗀다 (모델명에 숫자·영문 코드가 남을 때만)
// 받침 여부 (조사 고르기): 한글은 받침, 숫자·영문은 읽는 소리 기준
function hasBatchim(word) {
  const w = String(word).replace(/\s*\([^)]*\)\s*$/, '').trim();
  const ch = w.at(-1) ?? '';
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
  if (/[0-9]/.test(ch)) return '013678'.includes(ch);
  if (/[a-z]/i.test(ch)) return /[lmnr]/i.test(ch);
  return false;
}
const josa = (w, withB, without) => `${w}${hasBatchim(w) ? withB : without}`;
function vsShort(full) {
  const name = full.replace(/\s*\(\d+(?:더즌|개입|구)\)$/, ''); // 수량 표기(1더즌 등)는 제목에서 뺀다
  if (!VS_STRIP) return name;
  let base = name;
  let code = '';
  const m = base.match(/^(.*?)\s*(\([A-Z-]*[0-9][A-Z0-9-]*\))$/); // 숫자가 든 모델 코드만 (예: HT08, A1289)
  if (m) [base, code] = [m[1], ` ${m[2]}`];
  let out = base;
  while (VS_STRIP.test(out)) out = out.replace(VS_STRIP, '');
  // 남은 이름에 숫자·영문 모델 코드가 없으면(예: 애플 매직 마우스) 원래 이름을 쓴다
  if (out === base || !/[0-9A-Za-z]/.test(out.split(/\s+/).slice(1).join(' ') + code)) return name;
  return `${out}${code}`;
}
const brandOf = (id) => byId[id].p.name.split(/\s+/)[0];
// 같은 시리즈(브랜드 + 다음 낱말, 예: 애플 에어팟·로지텍 MX)는 두 단계 차이까지 비교한다
const seriesOf = (id) => byId[id].p.name.split(/\s+/).slice(0, 2).join(' ');
// 이름에 든 종류 표시가 서로 다르면(예: 게이밍 마우스 vs 사무용 마우스) 함께 비교하지 않는다
const VS_TYPES = [/여성/];
const sameType = (x, y) => VS_TYPES.every((re) => re.test(byId[x].p.name) === re.test(byId[y].p.name));
const vsSpecOk = (v) => !!v && v !== '-' && !/확인/.test(String(v));
const vsLabel = (l) => l.replace('연결 상품 ', '');
// 두 모델의 차이: 항목 점수(1점 이상)와 주요 사양('연결 상품' 칸은 판매 옵션이라 차이 계산에서 뺀다)
function vsDiff(g, x, y) {
  const crit = (g.criteria ?? []).map((c, i) => ({ c, i, a: x.scores?.[i], b: y.scores?.[i] })).filter((r) => r.a != null && r.b != null && r.a !== r.b);
  const spec = (g.specRows ?? [])
    .map((label, i) => ({ label: vsLabel(label), raw: label, i, a: String(x.specs?.[i] ?? ''), b: String(y.specs?.[i] ?? '') }))
    .filter((r) => !/^연결 상품/.test(r.raw) && vsSpecOk(r.a) && vsSpecOk(r.b) && r.a !== r.b);
  return { crit, spec };
}
const vsTierIdx = (pk) => (pk.skill ? SKILLS.indexOf(pk.skill) : -1);
// 한 번 공개한 비교 주소(config/url-manifest.json)는 데이터가 바뀌어도 유지한다: 두 상품이 아직 같은 가이드에 있으면 계속 만들고,
// 상품이 빠져 만들 수 없게 되면 남은 상품 페이지(없으면 홈)로 301 (VS_GONE → _redirects)
const VS_KNOWN = DEMO ? [] : (readJson(join(ROOT, 'config', 'url-manifest.json'), {}).urls ?? []).filter((u) => u.startsWith('/vs/'));
const vsIdsOf = (path) => {
  const m = path.match(/^\/vs\/(.+?)-vs-(.+)$/);
  return m ? [m[1], m[2]] : [];
};
const VS_PAIRS = (() => {
  const pinned = [];
  for (const path of VS_KNOWN) {
    const [ia, ib] = vsIdsOf(path);
    const g = pageGuides.find((x) => [ia, ib].every((id) => byId[id] && vsListed(id) && x.picks.some((pk) => pk.id === id && pk.scores?.length)));
    if (!g) continue;
    const a = g.picks.find((pk) => pk.id === ia), b = g.picks.find((pk) => pk.id === ib);
    pinned.push({ g, a, b, gap: Math.abs(vsTierIdx(a) - vsTierIdx(b)), sameBrand: brandOf(ia) === brandOf(ib), d: vsDiff(g, a, b), key: [ia, ib].sort().join('|'), path });
  }
  const perGuide = pageGuides.map((g) => {
    const n = (g.criteria ?? []).length;
    const kindRow = (g.specRows ?? []).findIndex((r) => /^종류$/.test(r));
    const ps = rankedPicks(g).filter((pk) => vsListed(pk.id) && !warned(g, pk) && !pk.unisex && n && pk.scores?.length === n);
    const cands = [];
    for (let i = 0; i < ps.length; i++)
      for (let j = i + 1; j < ps.length; j++) {
        const x = ps[i], y = ps[j];
        const tx = vsTierIdx(x), ty = vsTierIdx(y);
        const gap = tx < 0 || ty < 0 ? (tx === ty ? 0 : 9) : Math.abs(tx - ty);
        const sameBrand = brandOf(x.id) === brandOf(y.id);
        if (!(gap <= 1 || (seriesOf(x.id) === seriesOf(y.id) && gap <= 2)) || !sameType(x.id, y.id)) continue;
        if (kindRow >= 0 && vsSpecOk(x.specs?.[kindRow]) && vsSpecOk(y.specs?.[kindRow]) && x.specs[kindRow] !== y.specs[kindRow]) continue; // 종류가 다른 연습기 등은 비교하지 않는다
        const d = vsDiff(g, x, y);
        if (!d.crit.length || d.crit.length + d.spec.length < 2) continue;
        // 높은 단계(같으면 편집 점수가 높은 모델)를 앞에 둔다
        const [a, b] = ty > tx || (ty === tx && totalScore(y) > totalScore(x)) ? [y, x] : [x, y];
        const linkN = (sellable(a.id) ? 1 : 0) + (sellable(b.id) ? 1 : 0);
        const pri = linkN * 1000 + (gap === 0 ? 300 : sameBrand ? 200 : 100) + Math.max(tx, ty, 0) * 20 + Math.min(d.crit.length + d.spec.length, 6) * 5 + totalScore(a) + totalScore(b);
        cands.push({ g, a, b, gap, sameBrand, d: vsDiff(g, a, b), pri, grp: [a.skill ?? '', b.skill ?? ''].sort().join('|'), key: [a.id, b.id].sort().join('|') });
      }
    // 단계 조합(예: 초심자끼리, 중급-고급)마다 돌아가며 넣어 한 단계에만 몰리지 않게 한다 (높은 단계 조합이 먼저)
    cands.sort((p, q) => q.pri - p.pri);
    const groups = [...new Set(cands.map((v) => v.grp))].sort((x, y) => {
      const t = (k) => Math.max(...k.split('|').map((n) => SKILLS.indexOf(n)));
      return t(y) - t(x) || cands.findIndex((v) => v.grp === x) - cands.findIndex((v) => v.grp === y);
    });
    const byGrp = groups.map((k) => cands.filter((v) => v.grp === k));
    const mixed = [];
    for (let r = 0; byGrp.some((xs) => xs.length > r); r++) for (const xs of byGrp) if (xs[r]) mixed.push(xs[r]);
    return mixed;
  });
  const out = [...pinned];
  const used = new Set(pinned.map((v) => v.key));
  const per = {};
  for (const v of pinned) for (const id of [v.a.id, v.b.id]) per[id] = (per[id] ?? 0) + 1;
  let moved = true;
  while (out.length < VS_MAX && moved) {
    moved = false;
    for (const cands of perGuide) {
      if (out.length >= VS_MAX) break;
      const k = cands.findIndex((v) => !used.has(v.key) && (per[v.a.id] ?? 0) < VS_PER_PRODUCT && (per[v.b.id] ?? 0) < VS_PER_PRODUCT);
      if (k < 0) continue;
      const v = cands.splice(k, 1)[0];
      used.add(v.key);
      per[v.a.id] = (per[v.a.id] ?? 0) + 1;
      per[v.b.id] = (per[v.b.id] ?? 0) + 1;
      out.push({ ...v, path: `/vs/${v.a.id}-vs-${v.b.id}` });
      moved = true;
    }
  }
  return out;
})();
const VS_OG = Object.fromEntries(VS_PAIRS.map((v) => [v.path, v.a.id]));
const VS_GONE = VS_KNOWN.filter((u) => !VS_OG[u]).map((u) => `${u} ${vsIdsOf(u).find((id) => byId[id]) ? `/p/${vsIdsOf(u).find((id) => byId[id])}` : '/'} 301`);
const vsOf = (id) => VS_PAIRS.filter((v) => v.a.id === id || v.b.id === id);
const vsName = (pk) => vsShort(byId[pk.id].p.name);
// 추천 대상 문구: '…분, …면 ○○ 버전'처럼 덧붙인 설명은 앞부분만 쓴다
function vsWho(pk) {
  const t = String(pk.forWhom ?? '').trim();
  const m = t.match(/^(.*?분)[,.]\s/);
  const w = m ? m[1] : t;
  return `${w}${w.endsWith('분') ? '께' : w.endsWith('환경') ? '에' : '에게'}`;
}
// 결론·FAQ 문장 (모두 데이터에서)
function vsText(v) {
  const { g, a, b, d } = v;
  const A = vsName(a), B = vsName(b);
  let tier;
  if (a.skill && b.skill && a.skill === b.skill) {
    const ra = stageRank(g, a.id)?.r, rb = stageRank(g, b.id)?.r;
    tier = `두 모델 모두 ${SKILL_WORD[a.skill]} 단계로 분류했고${ra && rb ? `, 같은 단계 안 순위는 ${A} ${ra}위, ${B} ${rb}위입니다` : ''}.`;
  } else if (a.skill && b.skill) {
    tier = `${josa(A, '은', '는')} ${SKILL_WORD[a.skill]} 단계, ${josa(B, '은', '는')} ${SKILL_WORD[b.skill]} 단계 모델입니다.${v.sameBrand ? ` 같은 ${brandOf(a.id)} 제품 가운데 단계가 다른 두 모델입니다.` : ''}`;
  } else {
    tier = `두 모델 모두 ${guideCat(g)?.name ?? ''} 비교에 넣은 모델이며, 편집 점수는 ${A} ${totalScore(a).toFixed(1)}점, ${B} ${totalScore(b).toFixed(1)}점입니다.`;
  }
  const ups = d.crit.filter((r) => r.a > r.b).map((r) => r.c);
  const downs = d.crit.filter((r) => r.b > r.a).map((r) => r.c);
  let score;
  if (ups.length && downs.length) score = `항목 점수로는 ${josa(A, '이', '가')} ${ups.join('·')}에서, ${josa(B, '이', '가')} ${downs.join('·')}에서 앞섭니다.`;
  else {
    const [W, xs] = ups.length ? [A, ups] : [B, downs];
    score = `항목 점수로는 ${josa(W, '이', '가')} ${xs.join('·')}에서 앞서고, 나머지 항목은 점수가 같습니다.`;
  }
  const who = `${josa(A, '은', '는')} ${vsWho(a)}, ${josa(B, '은', '는')} ${vsWho(b)} 맞습니다.`;
  const specs = d.spec.slice(0, 3).map((r) => `${josa(r.label, '은', '는')} ${A} ${r.a}, ${B} ${r.b}입니다.`);
  const specLine = specs.length ? `사양을 보면 ${specs.join(' ')}` : `점수 차이는 ${d.crit.map((r) => `${r.c} ${A} ${r.a}점·${B} ${r.b}점`).join(', ')}입니다.`;
  const faq = [
    { q: `${josa(A, '과', '와')} ${B} 중 무엇을 사야 하나요?`, a: `${who} ${score}` },
    { q: `${josa(A, '과', '와')} ${B}의 가장 큰 차이는 무엇인가요?`, a: `${tier} ${specLine}` },
  ];
  if (a.cons?.length && b.cons?.length) faq.push({ q: `${josa(A, '과', '와')} ${B}의 단점은 무엇인가요?`, a: `${A}: ${a.cons.join(', ')}. ${B}: ${b.cons.join(', ')}.` });
  return { A, B, tier, score, who, faq };
}
// 상품·가이드 페이지의 '자주 비교하는 모델' 목록
function vsLinkList(list, self) {
  if (!list.length) return '';
  const img = (id) => {
    const src = imageOf(id, byId[id].hist);
    return src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" width="48" height="48">` : `<span class="vs-ph">${esc(catName[byId[id].p.category]?.slice(0, 1) ?? '·')}</span>`;
  };
  return `<ul class="vs-list">${list
    .map((v) => {
      const other = self ? (v.a.id === self ? v.b : v.a) : null;
      const sub = other ? `${other.skill ? `${other.skill} · ` : ''}${esc(other.role ?? '')}` : `${v.a.skill && v.b.skill ? (v.a.skill === v.b.skill ? `${esc(v.a.skill)} 단계 맞대결` : `${esc(v.a.skill)} vs ${esc(v.b.skill)}`) : esc(`${v.a.role} vs ${v.b.role}`)}`;
      return `<li><a href="${v.path}"><span class="vs-imgs">${img(v.a.id)}${img(v.b.id)}</span><span class="vs-lt"><b>${esc(vsName(v.a))} <i>vs</i> ${esc(vsName(v.b))}</b><small>${sub}</small></span></a></li>`;
    })
    .join('')}</ul>`;
}
function vsProductBlock(id) {
  const list = vsOf(id);
  if (!list.length) return '';
  return `<section class="vs-links" id="vs"><h2>자주 비교하는 모델 <small>1:1 비교</small></h2>${vsLinkList(list, id)}</section>`;
}
function vsTierBlock(g, skill) {
  const list = VS_PAIRS.filter((v) => v.g.slug === g.slug && (v.a.skill === skill || v.b.skill === skill));
  if (!list.length) return '';
  return `<section class="vs-links" id="vs"><h2>${esc(SKILL_WORD[skill])} 모델 1:1 비교 <small>${list.length}개</small></h2>${vsLinkList(list)}</section>`;
}
function vsGuideBlock(g) {
  const list = VS_PAIRS.filter((v) => v.g.slug === g.slug);
  if (!list.length) return '';
  return `<section class="vs-links" id="vs"><h2>자주 비교하는 모델 <small>${list.length}개 1:1 비교</small></h2>${vsLinkList(list)}</section>`;
}
function writeVsPages() {
  for (const v of VS_PAIRS) {
    const { g, a, b, d } = v;
    const t = vsText(v);
    const c = guideCat(g);
    const pa = byId[a.id].p, pb = byId[b.id].p;
    const crit = g.criteria ?? [];
    const title = `${t.A} vs ${t.B}: 무엇을 살까 (${CUR_YEAR})`;
    const side = (pk, cls) => {
      const p = byId[pk.id].p;
      const image = imageOf(p.id, byId[pk.id].hist);
      const sr = stageRank(g, pk.id);
      return `<div class="vs-side ${cls}"><a class="vs-img" href="/p/${p.id}">${image ? `<img src="${esc(image)}" alt="${esc(p.name)}" width="212" height="212" decoding="async">` : `<span class="vs-ph">${esc(c?.name?.slice(0, 1) ?? '·')}</span>`}</a>
<p class="vs-tags">${pk.skill ? `<span class="skill sk-${SKILLS.indexOf(pk.skill) + 1}">${esc(pk.skill)}</span>` : ''}${levelBadge(p.id)}</p>
<h2><a href="/p/${p.id}">${esc(p.name)}</a></h2>
<p class="vs-role">${esc(pk.short ?? pk.role)}${sr?.label ? ` · ${esc(sr.label)}` : ''}</p>
<p class="vs-total"><b>${totalScore(pk).toFixed(1)}</b><small>/5 편집 점수</small></p>
${priceLine(p.id, 'price-line vs-price')}
<div class="vs-btn">${buyBtn(p.id, 'btn sm', '쿠팡 가격 보기') || ''}</div></div>`;
    };
    const bar = (n) => `<span class="vs-bar"><i style="width:${(n ?? 0) * 20}%"></i></span><b>${n ?? '-'}</b>`;
    const scoreRows = crit
      .map((cn, i) => {
        const x = a.scores[i], y = b.scores[i];
        const win = x > y ? `<em class="a">${esc(t.A)} 우세</em>` : y > x ? `<em class="b">${esc(t.B)} 우세</em>` : '<em>같음</em>';
        return `<div class="vs-crit"><p class="vs-cn">${esc(cn)} ${win}</p><div class="vs-line a"><span>${esc(t.A)}</span>${bar(x)}</div><div class="vs-line b"><span>${esc(t.B)}</span>${bar(y)}</div></div>`;
      })
      .join('');
    const specRow = (label, va, vb, raw = false) => `<tr${!raw && va !== vb ? ' class="diff"' : ''}><th scope="row">${esc(label)}</th><td>${raw ? va : esc(va || '-')}</td><td>${raw ? vb : esc(vb || '-')}</td></tr>`;
    const list = (xs) => (xs?.length ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '-');
    const tierCell = (pk) => (pk.skill ? `<span class="skill sk-${SKILLS.indexOf(pk.skill) + 1}">${esc(pk.skill)}</span> ${esc(stageRank(g, pk.id)?.label ?? '')}` : esc(stageRank(g, pk.id)?.label ?? '-'));
    const specTable = `<div class="tablewrap"><table class="vs-table"><thead><tr><th></th><th><a href="/p/${a.id}">${esc(t.A)}</a></th><th><a href="/p/${b.id}">${esc(t.B)}</a></th></tr></thead><tbody>
${specRow('추천 단계·순위', tierCell(a), tierCell(b), true)}
${specRow('편집 점수', `${totalScore(a).toFixed(1)} / 5`, `${totalScore(b).toFixed(1)} / 5`)}
${levelBadge(a.id) || levelBadge(b.id) ? specRow('가격대', levelBadge(a.id) || '-', levelBadge(b.id) || '-', true) : ''}
${specRow('한마디', a.short ?? a.role, b.short ?? b.role)}
${(g.specRows ?? []).map((label, i) => specRow(vsLabel(label), String(a.specs?.[i] ?? ''), String(b.specs?.[i] ?? ''))).join('')}
${specRow('장점', list(a.pros), list(b.pros), true)}
${specRow('단점', list(a.cons), list(b.cons), true)}
</tbody></table></div>`;
    const whoCard = (pk, other, cls, nm) => {
      const wins = d.crit.filter((r) => (pk === a ? r.a > r.b : r.b > r.a)).map((r) => `<li><b>${esc(r.c)}</b> ${pk === a ? r.a : r.b}점 <small>(${esc(vsName(other))} ${pk === a ? r.b : r.a}점)</small></li>`);
      return `<div class="vs-who-c ${cls}"><p class="vs-who-k">이런 분은</p><h3><a href="/p/${pk.id}">${esc(nm)}</a></h3><p class="vs-fw">${esc(pk.forWhom)}</p>
${wins.length ? `<p class="vs-sub">더 높게 매긴 항목</p><ul class="vs-why">${wins.join('')}</ul>` : ''}
${pk.pros?.length ? `<p class="vs-sub">장점</p><ul class="vs-pro">${pk.pros.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
${pk.cons?.length ? `<p class="vs-sub">감안할 점</p><ul class="vs-con">${pk.cons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
${pk.verdict ? `<p class="vs-vd">“${esc(pk.verdict)}”</p>` : ''}</div>`;
    };
    const more = VS_PAIRS.filter((x) => x !== v && (x.a.id === a.id || x.b.id === a.id || x.a.id === b.id || x.b.id === b.id)).slice(0, 6);
    const desc = `${t.A} vs ${t.B} 비교: ${t.who} ${t.score}`.slice(0, 160);
    const body = `<nav class="crumb"><a href="/">홈</a> › <a href="/c/${c?.id}">${esc(c?.name ?? '')}</a> › <a href="/g/${g.slug}">${esc(guideName(g))}</a> › 1:1 비교</nav>
<p class="g-kicker">${esc(c?.name ?? '')} 1:1 비교</p>
<h1>${esc(t.A)} <span class="vs-x">vs</span> ${esc(t.B)} <small>무엇을 살까</small></h1>
${updatedTag(max2(g.updated, pa.updated, pb.updated))}
<section class="vs-hero">${side(a, 'a')}<span class="vs-mid" aria-hidden="true">VS</span>${side(b, 'b')}</section>
<section class="vs-verdict" aria-label="결론"><h2>결론부터</h2><p><b>${esc(t.who)}</b></p><p>${esc(t.score)} ${esc(t.tier)}</p></section>
<section class="vs-who"><h2>이런 분은 ${esc(t.A)}, 이런 분은 ${esc(t.B)}</h2><div class="vs-who-g">${whoCard(a, b, 'a', t.A)}${whoCard(b, a, 'b', t.B)}</div></section>
<section class="vs-scores"><h2>항목별 점수 비교 <small>5점 만점</small></h2><p class="vs-legend"><span class="a">${esc(t.A)}</span><span class="b">${esc(t.B)}</span></p><div class="vs-crits">${scoreRows}</div><p class="note">※ ${SCORE_NOTE}</p></section>
<section class="vs-spec"><h2>사양·특징 비교</h2>${specTable}<p class="note">색이 칠해진 줄은 두 모델이 다른 항목입니다. 사양은 ${esc(guideName(g))}의 비교표와 같은 자료입니다.</p></section>
<section class="vs-buy"><h2>판매처에서 확인하기</h2><div class="vs-buy-g">${[a, b].map((pk) => `<div><b>${esc(byId[pk.id].p.name)}</b>${priceLine(pk.id, 'price-line vs-price')}${buyBtn(pk.id, 'btn') || ''}</div>`).join('')}</div>${sellable(a.id) || sellable(b.id) ? '<p class="note">쿠팡 버튼은 쿠팡 파트너스 링크입니다. 가격과 옵션은 판매 페이지에서 확인하세요.</p>' : ''}</section>
<section id="faq" class="prose"><h2>자주 묻는 질문</h2>${t.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}</section>
<section class="vs-links"><h2>더 보기</h2><ul class="vs-go"><li><a href="/g/${g.slug}">${esc(guideName(g))} — ${rankedPicks(g).length}종 전체 비교 ›</a></li><li><a href="/p/${a.id}">${esc(pa.name)} 자세히 보기 ›</a></li><li><a href="/p/${b.id}">${esc(pb.name)} 자세히 보기 ›</a></li></ul>${more.length ? `<h3>함께 많이 보는 비교</h3>${vsLinkList(more)}` : ''}</section>`;
    writeText(
      join(OUT, 'vs', `${a.id}-vs-${b.id}.html`),
      layout({
        title,
        desc,
        path: v.path,
        body,
        ld: [crumbLd([['홈', '/'], [c?.name ?? '', `/c/${c?.id}`], [guideName(g), `/g/${g.slug}`], [`${t.A} vs ${t.B}`, v.path]]), faqLd(t.faq)],
      }),
    );
  }
}

// ---------- 리뉴얼 화면 재료 (src/renew.mjs) ----------
let RCTX;
const rctx = () =>
  (RCTX ??= {
    esc, won, cats, entries, picks, scoreOf, pageGuides, imageOf, freshPrice, skillOf, priceLevel, sellable, outHref,
    guidesFor, guideCat, guideName, rankedPicks, skillGroups, skillPath, mainPick,
    catName: (id) => cats.find((c) => c.id === id)?.name ?? '',
    isNew,
    qa: QA.list,
    hasJp: existsSync(join(ROOT, 'config', 'jp-models.json')),
  });

// ---------- 상품 페이지 ----------
// 상세 이미지 재료(DETAIL_DUMP=1 node src/build.mjs → .detail/data.json → node src/detail-render.mjs)
// 손으로 적은 가이드 제목·설명·소개의 전체 상품 수(guides.json picks 수, 예: '56종')를 사이트에 실제로 나오는 수(rankedPicks: 쿠팡 판매처가 있는 모델)로 맞춘다
// (2026-10-27: 아이언 h1 56종 · 제목·메타 54종 · 결론 50종이 서로 달랐음 — 판매 종료 2종이 손으로 적은 수에 남아 있었다). 같은 계산(rankedPicks)에서 나오게 한다
for (const g of guides) {
  const n = g.picks.length;
  const live = rankedPicks(g).length;
  if (!n || live === n) continue;
  const re = new RegExp(`(?<![\\d~])${n}종`, 'g');
  for (const k of ['title', 'desc', 'intro']) if (typeof g[k] === 'string') g[k] = g[k].replace(re, `${live}종`);
}
const DETAIL_DATA = [];
const detailImg = (id) => (existsSync(join(ROOT, 'content', 'detail', `${id}.webp`)) ? `/detail/${id}.webp` : null);
for (const { p, hist, a } of entries) {
  {
    const m = mainPick(p.id);
    const sr = m && stageRank(m.g, p.id);
    DETAIL_DATA.push({
      site: SITE_NAME,
      host: new URL(SITE_URL).host,
      id: p.id, name: p.name, brand: p.name.split(/\s+/)[0], short: m?.pk.short ?? m?.pk.role ?? '', skill: m?.pk.skill ?? '', rank: sr && !sr.warn ? sr.label : '',
      level: priceLevel(p.id) ? `${priceLevel(p.id).label} 가격대` : '', image: bigImage(imageOf(p.id, hist)) || '', forWhom: m?.pk.forWhom ?? '', guide: m ? guideName(m.g) : '',
      criteria: m?.g.criteria ?? [], scores: m?.pk.scores ?? [], total: m?.pk.scores?.length ? avg(m.pk.scores) : 0,
      specs: m ? (m.g.specRows ?? []).map((k, i) => [k, String(m.pk.specs?.[i] ?? '')]) : [], pros: m?.pk.pros ?? [], cons: m?.pk.cons ?? [], verdict: m?.pk.verdict ?? '',
      checks: buyChecks(p), date: (m?.g.updated ?? p.updated ?? '').replaceAll('-', '.'),
    });
  }
  const cat = cats.find((c) => c.id === p.category);
  const crumb = `<nav class="crumb"><a href="/">홈</a> › <a href="/c/${p.category}">${esc(cat.name)}</a></nav>`;
  const checks = buyChecks(p);
  // 제목: 모델명 + 쿠팡 판매가(N만원대, 기준가라 매일 바뀌지 않음) + 한 줄 평가(2026-10-28 관제탑)
  const tm = mainPick(p.id);
  const tBase = pickPrice(p.id);
  const title = tm && tBase && tm.pk.plus ? `${p.name} 쿠팡 ${manwonBand(tBase)} · ${tm.pk.plus}` : `${p.name} 가격·스펙·추천 대상`;
  const desc = productDesc(p);
  const faq = productFaq(p);
  const xfaq = extraFaq(p);
  const sc = scoreOf[p.id];
  const top = guidesOf(p.id).filter((g) => !g.mergeInto).map((g) => ({ g, sr: stageRank(g, p.id) }));
  const pdVideo = guidesOf(p.id).map((g) => videoBlock(g)).find(Boolean)?.replace('<section id="videos" class="videos">', '<section id="videos" class="videos">') ?? '';
  const body = `${crumb}
<section class="pd">
${gallery(p, hist)}
<div class="pd-info">
<span class="pt-cat">${esc(cat.name)}</span>
<h1>${esc(p.name)}</h1>
${updatedTag(p.updated)}
<div class="pt-badges">${isNew(p) ? '<span class="new-mark">NEW</span>' : ''}${GONE[p.id] ? `<span class="tag none">판매 종료·품절 추정 (${ymd(GONE[p.id])} 이후 쿠팡에서 찾을 수 없음)</span>` : ''}${picks[p.id]?.rocket ? '<span class="tag rocket">로켓배송</span>' : ''}${sc ? `<span class="tag score">편집 점수 ${sc.toFixed(1)}</span>` : ''}${top.map(({ g, sr }) => (sr ? `<span class="tag ${sr.warn ? 'warn' : 'rank'}">${esc(guideName(g).replace(' 비교 및 선택 가이드', ''))} ${esc(sr.label)}</span>` : '')).join('')}${sellable(p.id) ? '' : '<span class="tag none">쿠팡 판매처 없음</span>'}</div>
${buyBox(rctx(), p) || `<div class="pd-price">${buyButton(p.id, hist)}</div>${altBox(p)}`}
${packBox(p)}
${productAnswer(p)}
${accBox(p)}
${links[p.id] && picks[p.id]?.title ? `<p class="linked">연결 상품: ${esc(picks[p.id].title)}</p>` : ''}
${infoTable(rctx(), p)}
<p class="pd-sum">${esc(p.summary)}</p>${peerBox(p)}
</div>
</section>
${pdTabs([['info', '상세 정보'], ...(pdVideo ? [['videos', '영상']] : []), ['history', '가격 기록']])}
<section id="info" class="pd-detail">
${detailImg(p.id) ? `<img class="pd-dimg" src="${detailImg(p.id)}" alt="${esc(p.name)} 상세 정보: 추천 대상, 항목별 편집 점수, 핵심 사양, 강점과 감안할 점, 구매 전 확인" loading="lazy" decoding="async" width="860">` : ''}
${endBuy(rctx(), p, hist)}
${mainPick(p.id) ? `<a class="pd-cmp" href="/g/${mainPick(p.id).g.slug}"><span>${esc(guideName(mainPick(p.id).g))}</span><b>실력별 비교 보기 ›</b></a>` : ''}
<details class="pd-more"${detailImg(p.id) ? '' : ' open'}><summary>상세 설명을 글로 보기</summary>
${checks.length ? `<section><h2>구매 전 확인할 점</h2><ul class="checks">${checks.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>` : ''}
${productStory(p)}
${analysis(p)}
${vsProductBlock(p.id)}
${newsBlock(p.id)}
<section class="prose"><h2>${esc(cat.name)} 고르는 법</h2><p>${esc(cat.intro)}</p>${figure(p.category)}<ul>${cat.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>
</details>
${faq.length || xfaq.length ? `<section class="prose pd-faq"><h2>자주 묻는 질문</h2>${xfaq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}${faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}${pdep4(esc(f.lv))}${f.pr ? phist(esc(f.pr)) : ''} <a href="/p/${f.x}">${esc(byId[f.x].p.name)} 보기 ›</a></p>`).join('')}<p class="note">점수 비교는 이 사이트의 주관적 편집 점수 기준이며, 가격은 확인일 기준이라 현재 가격과 다를 수 있습니다.</p></section>` : ''}
</section>
${pdVideo}
<div id="history">${priceHistory(p, hist, a)}</div>
${outHref(p.id) || extOf(p.id) ? stickyBuy({ id: p.id }, '이 상품', '가격 보기') : ''}`;
  writeText(
    join(OUT, 'p', `${p.id}.html`),
    layout({ title, desc, path: `/p/${p.id}`, body, recent: { id: p.id, n: p.name, i: imageOf(p.id, hist) ?? '' }, ld: [crumbLd([['홈', '/'], [cat.name, `/c/${p.category}`], [p.name, `/p/${p.id}`]]), productLd(p, hist), ...(faq.length || xfaq.length ? [faqLd([...xfaq, ...faq.map((f) => ({ q: f.q, a: f.a + f.lv }))])] : [])] }),
  );
}

if (process.env.DETAIL_DUMP) rawWrite(join(ROOT, '.detail', 'data.json'), JSON.stringify(DETAIL_DATA));
// 상세 이미지 파일 복사 (content/detail → site/detail)
if (existsSync(join(ROOT, 'content', 'detail'))) mkdirSync(join(OUT, 'detail'), { recursive: true });
if (existsSync(join(ROOT, 'content', 'detail'))) for (const f of readdirSync(join(ROOT, 'content', 'detail'))) if (f.endsWith('.webp')) copyFileSync(join(ROOT, 'content', 'detail', f), join(OUT, 'detail', f));

// ---------- 분류 페이지 ----------
// 분류 쪽 제목·설명도 사장님 10/23 'AI 답변' 형식(기준 연도·종 수·가격 시작대, 설명 첫머리에 가격 범위·확인일·1순위)으로(2026-12-08 낮 관제탑).
// 근거: ChatGPT 색인 로봇이 가장 많이 읽는 쪽이 /c(14일 1,019번 — /c/ball 77·/c/shoes 75·/c/bag 63번/주)인데,
// 제목은 '추천 순위·비교 (2026): 브랜드별 상위 모델…', 설명은 '…정리했습니다. 상품명 나열 등.'이라 가격·1순위 바로 답이 없었다(/g 가이드는 이미 이 형식).
// 1순위는 본문 첫 화면 stageAnswer 와 같은 기준(stageRank 1위: 초보 단계, 단계 없는 가이드는 종합 1위). 가이드(/g) 제목과 겹치지 않게 '가격 비교'를 앞에 둔다.
// shoes 는 실험 #70(/c/shoes 첫 화면 여성 줄, 12/20 판정)과 섞이지 않게 그때까지 예전 제목·설명을 둔다.
const CAT_META_HOLD = new Set(['shoes']);
// 검색어와 다른 분류명은 제목·설명에서만 검색어를 함께 쓴다(구글 노출 '골프워치 추천' ↔ 분류명 'GPS 시계') — 분류·가이드 쪽 공용이라 여기 둔다
const SEARCH_WORD = { 'GPS 시계': '골프워치(GPS 시계)' };
const catWord = (c) => SEARCH_WORD[c?.name] ?? c?.name ?? '';
function catTop(g) {
  // 본문 첫 화면 결론(stageAnswer → answerTops)의 첫 줄과 같은 모델: 단계 있으면 초보 1위(공용·옵션 확인 필요는 뒤로), 없으면 종합 1위
  const t = answerTops(g).tops[0];
  return t ? { ...t.pk, skill: t.pk.skill ?? null } : null;
}
function catMeta(c, items) {
  const ids = items.filter((e) => sellable(e.p.id)).map((e) => e.p.id);
  const own = pageGuides.filter((g) => guideCat(g)?.id === c.id);
  const pr = priceRange(ids);
  const bm = baseMin(ids);
  if (CAT_META_HOLD.has(c.id) || !ids.length || !pr) return null;
  const word = catWord(c);
  const tops = own.map((g) => ({ g, pk: catTop(g) })).filter((x) => x.pk);
  const who = (x) => (tops.length > 1 && x.g.gender && x.g.gender !== '공용' ? `${x.g.gender} ` : '');
  const lv = (x) => (x.pk.skill === '초심자' ? '초보 ' : '');
  const top = tops.length ? ` ${tops.map((x) => `${who(x)}${lv(x)}1순위는 ${byId[x.pk.id].p.name}`).join(', ')}.` : '';
  // 가이드(/g '○○ 추천 순위: 초보~프로 N종')와 같은 글로 보이지 않게 /c 는 '브랜드별 판매가 비교' 쪽으로 나눈다(sonnet 검토 12/08)
  const ds = ids.map((id) => freshPrice(id)?.d).filter(Boolean).sort();
  const dRange = ds[0] === ds.at(-1) ? dayLabel(ds[0]) : `${dayLabel(ds[0])}~${dayLabel(ds.at(-1))}`;
  return {
    title: `${word} 브랜드별 가격 비교 ${CUR_YEAR}: ${ids.length}종 쿠팡 판매가${bm ? ` | ${manwonBand(bm)}부터` : ''}`,
    desc: `${word} 쿠팡 판매가 ${won(pr.min)}~${won(pr.max)}, ${ids.length}종 브랜드별 비교(${dRange} 확인).${top ? `${top.slice(0, -1)}(주관적 편집 점수 기준).` : ''}`.slice(0, 160),
  };
}
for (const c of cats) {
  const items = entries.filter((e) => e.p.category === c.id && !GONE[e.p.id]);
  const related = guidesFor(c.id);
  const meta = catMeta(c, items);
  writeText(
    join(OUT, 'c', `${c.id}.html`),
    layout({
      title: meta?.title ?? `${c.name} 추천 순위·비교 (${CUR_YEAR}): 브랜드별 상위 모델 점수·장단점`,
      raw: !!meta,
      desc: meta?.desc ?? `${c.name} ${items.filter((e) => sellable(e.p.id)).length}종을 실력 단계·가격대별로 비교하고 장단점과 주관적 편집 점수, 쿠팡 판매가를 정리했습니다. ${items.slice(0, 6).map((e) => e.p.name).join(', ')} 등.`.slice(0, 160),
      path: `/c/${c.id}`,
      ld: [crumbLd([['홈', '/'], [c.name, `/c/${c.id}`]]), ...(related[0] ? [listLd(`${c.name} 추천 순위`, rankedPicks(related[0]).slice(0, 30).map((pk) => pk.id))] : [])],
      body: `<nav class="crumb"><a href="/">홈</a> › ${esc(c.name)}</nav>
<h1>${esc(c.name)}</h1>
${updatedTag(max2(...related.map((g) => g.updated)))}${related.map((g) => stageAnswer(g, true, g.catWomenLine ? womenJump(related.find((w) => w.gender === '여성' && w !== g)) : '')).join('')}${related.map((g) => seasonSection(g, true)).join('')}
<p class="plp-intro">${esc(c.intro)}</p>
${listBlock(rctx(), c, items)}
${related.length ? `<h2 class="plp-h2">${esc(c.name)} 실력별 비교 가이드</h2>` : ''}
${related.length > 1 ? `<nav class="gtabs">${related.map((g) => `<a href="#g-${g.slug}">${esc(genderLabel(g, c))}</a>`).join('')}</nav>` : ''}
${related.map((g) => `<section id="g-${g.slug}" class="cat-cmp">${related.length > 1 ? `<h2 class="cat-cmp-h"><span class="gender g-${esc(g.gender ?? '공용')}">${esc(g.gender ?? '공용')}</span>${esc(c.name)} 비교</h2>` : ''}${infographic(g)}${tierCompare(g)}<a class="more-link" href="/g/${g.slug}">장단점·고르는 법 전체 보기 ›</a></section>`).join('')}
<section class="prose"><h2>${esc(c.name)} 고르는 법</h2><p>${esc(c.intro)}</p>${figure(c.id)}<ul>${c.tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>`,
    }),
  );
}

// ---------- 비교·추천 가이드 페이지 ----------
// 제목: "[성별] [아이템] 추천 N종 비교 (연도) | 최저가원부터" — 최저가는 페이지 상품의 쿠팡 판매가에서 계산
// SEARCH_WORD·catWord 는 분류 페이지 쪽(위)에 있다
function guideTitle(g, skill) {
  const c = guideCat(g);
  const who = g.gender && g.gender !== '공용' ? `${g.gender} ` : '';
  const ids = skill ? skillGroups(g).find((x) => x.skill === skill)?.ids ?? [] : rankedPicks(g).map((pk) => pk.id);
  const bm = baseMin(ids);
  const band = bm ? ` | ${manwonBand(bm)}부터` : '';
  // 실력 단계로 나눈 대표 페이지: 검색어('○○ 추천 2026', '○○ 순위', '초보 ○○')에 맞춘다. 단계별 1위가 있어 '순위'는 실제 내용과 같다
  if (!skill && skillGroups(g).length) return `${who}${catWord(c)} 추천 ${CUR_YEAR} 순위: 초보~프로 ${ids.length}종 비교${band}`;
  // 실력 단계가 없는 가이드(골프백·장갑·골프화, 2026-10-27 관제탑): 종합 편집 점수 순위('N종 중 N위')가 있어 '순위'는 실제 내용과 같다
  if (!skill && ids.length >= 3) return `${who}${catWord(c)} 추천 ${CUR_YEAR} 순위: ${ids.length}종 비교${band}`;
  return `${who}${skill ? `${SKILL_WORD[skill]} ` : ''}${catWord(c)} 추천 ${ids.length}종 비교 (${CUR_YEAR})${band}`;
}
// 메타 설명: 가격 범위 + 핵심 추천 대상
function guideDesc(g, skill) {
  const c = guideCat(g);
  const who = g.gender && g.gender !== '공용' ? `${g.gender} ` : '';
  const ps = skill ? rankedPicks(g).filter((pk) => pk.skill === skill) : rankedPicks(g);
  const pr = priceRange(ps.map((pk) => pk.id));
  const top = ps[0];
  const head = `${who}${skill ? `${SKILL_WORD[skill]} ` : ''}${catWord(c)} ${ps.length}종 비교`;
  const price = pr ? ` 쿠팡 판매가 ${won(pr.min)}~${won(pr.max)}(${dayLabel(pr.d)} 확인).` : '';
  // 실력 구분 없는 대표 페이지: 검색어('초보 ○○ 추천')에 맞게 초보 1위를 앞에 둔다(없으면 기존 설명)
  const beg = !skill ? ps.find((pk) => pk.skill === '초심자') : null;
  // 실력 단계가 없는 가이드: 순위 배지·stageAnswer 와 같은 기준(종합 편집 점수, 옵션 확인 필요·판매 종료 제외)의 1~3위를 바로 답으로(2026-10-27 관제탑, 사장님 10/23 규칙)
  const tops = !skill && !beg ? ps.filter((pk) => stageRank(g, pk.id)?.r).slice(0, 3) : [];
  const nm = (pk) => byId[pk.id].p.name;
  const target = skill && top ? ` ${top.forWhom}께 맞춘 추천으로, 1위는 ${byId[top.id].p.name}.` : beg ? ` 처음 사는 초보라면 1순위는 ${byId[beg.id].p.name}, 중급·고급·프로 추천도 함께.` : tops.length >= 2 ? ` 편집 점수 1위는 ${nm(tops[0])}, 그다음 ${tops.slice(1).map(nm).join('·')}.` : ` ${g.desc}`;
  return `${head}:${price}${target}`.slice(0, 160);
}
for (const g of pageGuides) {
  const picksIn = stagedPicks(g);
  const crit = g.criteria ?? [];
  const totalOf = (pk) => (pk.scores?.length ? avg(pk.scores) : null);
  const best = Math.max(...picksIn.map((pk) => totalOf(pk) ?? 0));
  const scoreRows = picksIn
    .map((pk) => {
      const { p, hist } = byId[pk.id];
      const image = imageOf(p.id, hist);
      const link = outHref(p.id);
      const total = totalOf(pk);
      return `<tr>
<td class="pcell">${image ? `<img src="${esc(image)}" alt="" loading="lazy" width="48" height="48">` : ''}<a href="/p/${p.id}">${esc(p.name)}</a><br>${pk.skill ? `<span class="skill sk-${SKILLS.indexOf(pk.skill) + 1}">${pk.skill}</span> ` : ''}<span class="badge mid">${esc(pk.role)}</span></td>
${crit.map((_, i) => `<td class="sc">${pk.scores ? dots(pk.scores[i]) : '-'}</td>`).join('')}
<td class="total">${total ? `<b>${total.toFixed(1)}</b><small>/5</small>${stageRank(g, pk.id)?.r === 1 ? `<br><span class="badge good">${esc(stageRank(g, pk.id).label)}</span>` : ''}` : '-'}</td>
<td>${link ? `<a class="btn sm" href="${esc(link)}" target="_blank" rel="sponsored nofollow noopener">쿠팡 가격 보기</a>` : ''}</td>
</tr>`;
    })
    .join('');
  const proRows = picksIn
    .map((pk) => {
      const { p } = byId[pk.id];
      return `<tr><td class="pname"><a href="/p/${p.id}">${esc(p.name)}</a></td>
<td class="t pro"><ul>${(pk.pros ?? []).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></td>
<td class="t con"><ul>${(pk.cons ?? []).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></td></tr>`;
    })
    .join('');
  const cards = picksIn
    .map((pk) => {
      const { p, hist } = byId[pk.id];
      const image = imageOf(p.id, hist);
      const total = totalOf(pk);
      return `<section class="pick"><h2>${esc(p.name)} <small>${esc(pk.role)}</small>${total ? ` <span class="badge good">${total.toFixed(1)}/5</span>` : ''}${unisexBadge(pk)}</h2>
<div class="pick-body">${image ? `<img class="pick-img" src="${esc(image)}" alt="${esc(p.name)}" loading="lazy" decoding="async" width="212" height="212">` : ''}<div>
<p>${esc(p.summary)}</p><p><b>이런 분께:</b> ${esc(pk.forWhom)}</p>${newsBlock(p.id, 'h3')}${buyButton(p.id, hist)}</div></div></section>`;
    })
    .join('');
  writeText(
    join(OUT, 'g', `${g.slug}.html`),
    layout({
      title: guideTitle(g),
      raw: true,
      desc: guideDesc(g),
      path: `/g/${g.slug}`,
      ld: [
        crumbLd([['홈', '/'], [guideCat(g)?.name ?? '', `/c/${guideCat(g)?.id}`], [guideName(g), `/g/${g.slug}`]]),
        listLd(g.title, stagedPicks(g).map((pk) => pk.id)),
        ...(g.faq?.length ? [faqLd(g.faq)] : []),
      ],
      body: `<nav class="crumb"><a href="/">홈</a> › <a href="/c/${guideCat(g)?.id}">${esc(guideCat(g)?.name ?? '')}</a>${g.gender && g.gender !== '공용' ? ` › ${esc(g.gender)}` : ''}</nav>
<p class="g-kicker">${g.gender ? `<span class="gender g-${esc(g.gender)}">${esc(g.genderBadge ?? (g.gender === '공용' ? '남녀공용' : g.gender))}</span>` : ''}${esc(guideName(g))}</p>
<h1>${esc(g.title)}</h1>
${updatedTag(g.updated)}${stageAnswer(g)}${budgetBox(g)}${seasonSection(g)}
${skillGroups(g).length ? '' : conclusionBox(g, rankedPicks(g), null)}
<section class="prose"><p>${esc(String(g.intro ?? '').replace(/(?:[0-9]+|[가-힣]{1,5})[ ]?(?:가지|종)[를을]? 비교했습니다/, `${rankedPicks(g).length}종을 비교했습니다`))}</p></section>
${criteriaBox(g)}
${brandSection(g)}
<nav class="toc">${mergedInto(g).some((m) => m.grinds) ? '<a href="#vokey">보키 그라인드 비교</a>' : ''}<a href="#cmp">비교표</a><a href="#tiers">수준별 비교</a>${g.picks.some((pk) => pk.dist) ? '<a href="#dist">비거리 비교</a>' : ''}<a href="#scores">항목별 점수</a><a href="#models">모델별 분석</a><a href="#choose">선택 가이드</a><a href="#faq">자주 묻는 질문</a></nav>
<section id="cmp">${infographic(g)}${offerlessList(g)}</section>
${skillNav(g)}<div id="tiers">${tierCompare(g)}</div>
<div id="dist">${distCompare(g)}</div>
<section id="scores"><h2>한눈에 비교: 항목별 점수</h2><div class="tablewrap"><table class="scores"><thead><tr><th>모델</th>${crit.map((c) => `<th>${esc(c)}</th>`).join('')}<th>종합</th><th></th></tr></thead><tbody>${scoreRows}</tbody></table></div>
<p class="note score-note">※ ${SCORE_NOTE}</p>
</section>
<div id="models">${cards}</div>
<section id="choose" class="choose"><h2>선택 가이드: 이렇게 고르세요</h2>
<div class="choose-pick">${stagedPicks(g)
        .map((pk) => `<a href="/p/${pk.id}"><span class="tierline">${pk.skill ? `<span class="skill sk-${SKILLS.indexOf(pk.skill) + 1}">${pk.skill}</span>` : ''}<span class="badge mid">${esc(pk.role)}</span>${unisexBadge(pk)}</span><b>${esc(byId[pk.id].p.name)}</b><small>${esc(pk.forWhom)}</small></a>`)
        .join('')}</div>
${figure(guideCat(g)?.id)}
<div class="prose">${g.sections.map((s) => `<h3>${esc(s.h)}</h3><p>${esc(s.p)}</p>`).join('')}</div></section>
${mergedInto(g)
  .map((m) => `<section id="vokey" class="merged"><h2>${esc(m.menuName ?? shortTitle(m.title))}</h2><p class="prose">${esc(m.intro)}</p>${grindCompare(m)}<div class="prose">${m.sections.map((x) => `<h3>${esc(x.h)}</h3><p>${esc(x.p)}</p>`).join('')}</div><div class="prose">${m.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}</div></section>`)
  .join('')}
${vsGuideBlock(g)}
<section id="faq" class="prose"><h2>자주 묻는 질문</h2>${g.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}</section>
${videoBlock(g)}
${qaRelatedBlock(QA.list, g.slug, esc)}
<section><h2>다른 비교·추천 가이드</h2>${guideGrid(pageGuides.filter((o) => o.slug !== g.slug))}</section>
${skillGroups(g).length ? stickyBuy(rankedPicks(g).find((pk) => pk.skill === SKILLS[0]), `${SKILLS[0]} 1위`) : stickyBuy(rankedPicks(g)[0])}`,
    }),
  );
}

// 시즌 선물 가이드 페이지 (/g/{slug}): 예산 구간별로 상품을 묶고, 각 상품은 원래 비교 가이드로 연결한다
for (const gp of GIFT_PAGES) {
  const priceOf = (id) => shownPrice(id)?.won ?? pickPrice(id);
  const bandOf = (id) => gp.bands.findIndex((b) => b.max == null || (priceOf(id) ?? Infinity) < b.max);
  const guideOfItem = (it) => pageGuides.find((g) => g.slug === it.guide) ?? pageGuides.find((g) => guides.find((x) => x.slug === it.guide)?.mergeInto === g.slug);
  const pkOf = (it) => guides.find((g) => g.slug === it.guide)?.picks.find((pk) => pk.id === it.id);
  const groups = gp.bands
    .map((b, i) => ({ b, i, items: gp.items.filter((it) => bandOf(it.id) === i).sort((x, y) => (priceOf(x.id) ?? 0) - (priceOf(y.id) ?? 0)) }))
    .filter((x) => x.items.length);
  const itemHtml = (it) => {
    const { p, hist } = byId[it.id];
    const pk = pkOf(it);
    const g = guideOfItem(it);
    const image = imageOf(p.id, hist);
    return `<section class="pick"><h3>${esc(p.name)} <small>${esc(catName[p.category] ?? '')}</small></h3>
<p class="tierline">${skillBadge(p.id)}${levelBadge(p.id)}</p>
<div class="pick-body">${image ? `<img class="pick-img" src="${esc(image)}" alt="${esc(p.name)}" loading="lazy" decoding="async" width="212" height="212">` : ''}<div>
<p>${esc(p.summary)}</p>${pk?.forWhom ? `<p><b>이런 분께:</b> ${esc(pk.forWhom)}</p>` : ''}${it.note ? `<p><b>선물 포인트:</b> ${esc(it.note)}</p>` : ''}
${priceLine(p.id)}${buyButton(p.id, hist)}
${g ? `<a class="more-link" href="/g/${g.slug}">${esc(guideName(g))}에서 비교해 보기 ›</a>` : ''} <a class="more-link" href="/p/${p.id}">상품 자세히 보기 ›</a></div></div></section>`;
  };
  const related = [...new Set(gp.items.map((it) => guideOfItem(it)).filter(Boolean))];
  const path = `/g/${gp.slug}`;
  // 2026-12-18 저녁 관제탑: 첫 화면 '예산별 대표 선물' 표 + 바로 답 한 줄 + 휴대폰 하단 고정 버튼.
  // 14일(12/04~17) 사람 방문 0 · ChatGPT-User 읽기 0 인데 OAI-SearchBot 은 하루 5→14 로 늘었다. 10/23 'AI 답변에 잘 나오게' 형식
  // (첫 화면 결론 표·바로 답)이 이 쪽에만 없었다. 구간마다 config/gifts.json items 순서에서 가장 앞의 판매가 확인 상품. 대표가 가격 확인 여부로 바뀌므로
  // 바로 답 문장도 지문에서 뺀다(sonnet 검토). 제목의 '크리스마스'는 1월 첫 주에 되돌릴 것.
  const repOf = (x) => [...x.items].sort((a, b) => gp.items.indexOf(a) - gp.items.indexOf(b)).map((it) => it.id).find((id) => !GONE[id] && outHref(id) && freshPrice(id));
  const reps = groups.map((x) => [x, repOf(x)]).filter(([, id]) => id);
  const bandWord = (x) => x.b.h.split(':')[0].trim();
  const giftTop = reps.length >= 2
    ? `<section class="answer budget" aria-label="예산별 대표 선물"><!--phist--><p class="answer-lead"><b>바로 답:</b> ${reps.map(([x, id]) => `${esc(bandWord(x))}이면 <a href="/p/${id}">${esc(byId[id].p.name)}</a>`).join(', ')}부터 보세요. 사이즈·사양을 골라야 하는 클럽은 뺐습니다.</p><!--/phist--><h2 class="budget-h">예산별 대표 선물</h2><!--phist--><table class="answer-t"><thead><tr><th>예산</th><th>선물 · 종류</th><th>쿠팡 판매가</th></tr></thead><tbody>${reps
        .map(([x, id]) => { const sp = freshPrice(id); return `<tr><td class="ar"><b>${esc(bandWord(x))}</b><small>${x.items.length}가지 중</small></td><td><a href="/p/${id}">${esc(byId[id].p.name)}</a><small>${esc(catName[byId[id].p.category] ?? '')}</small></td><td class="aw">${won(sp.won)}<small>${+sp.d.slice(5, 7)}.${+sp.d.slice(8, 10)} 확인</small><a class="answer-go" href="${esc(outHref(id))}" target="_blank" rel="sponsored nofollow noopener">쿠팡에서 보기</a></td></tr>`; })
        .join('')}</tbody></table><p class="note">예산 구간은 확인한 날짜의 쿠팡 판매가로 나눴고, 구간마다 판매가가 확인된 상품 가운데 이 목록 설정 순서에서 가장 앞의 상품입니다. 가격은 현재와 다를 수 있습니다. 표의 쿠팡 버튼은 쿠팡 파트너스 링크입니다.</p><!--/phist--></section>`
    : '';
  writeText(
    join(OUT, 'g', `${gp.slug}.html`),
    layout({
      title: gp.title,
      raw: true,
      desc: gp.desc,
      path,
      ld: [crumbLd([['홈', '/'], [gp.h1, path]]), listLd(gp.h1, groups.flatMap((x) => x.items.map((it) => it.id))), ...(gp.faq?.length ? [faqLd(gp.faq)] : [])],
      body: `<nav class="crumb"><a href="/">홈</a> › ${esc(gp.h1)}</nav>
<h1>${esc(gp.title)}</h1>
${updatedTag(gp.updated)}
${giftTop}
<section class="prose">${gp.intro.map((t) => `<p>${esc(t)}</p>`).join('')}</section>
<nav class="toc">${groups.map((x) => `<a href="#budget-${x.i + 1}">${esc(x.b.h.split(':')[0])}</a>`).join('')}<a href="#tips">고르는 법</a><a href="#faq">자주 묻는 질문</a></nav>
<p class="note">예산 구간은 확인한 날짜의 쿠팡 판매가로 나눴습니다. 가격은 옵션과 시점에 따라 달라질 수 있으니 구매 전 판매 페이지에서 확인하세요. 실력 단계와 가격대 표시는 각 상품을 비교한 가이드 기준입니다.</p>
${groups.map((x) => `<section id="budget-${x.i + 1}"><h2>${esc(x.b.h)}</h2><p>${esc(x.b.p)}</p>${x.items.map(itemHtml).join('')}</section>`).join('\n')}
<section id="tips" class="prose"><h2>골프 선물 고르는 법</h2>${gp.tips.map((t) => `<h3>${esc(t.h)}</h3><p>${esc(t.p)}</p>`).join('')}</section>
<section id="faq" class="prose"><h2>자주 묻는 질문</h2>${gp.faq.map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`).join('')}</section>
<section><h2>관련 비교 가이드</h2>${guideGrid(related)}</section>
${reps.length ? stickyBuy({ id: reps[0][1] }, `${bandWord(reps[0][0])} 대표`, '가격 보기', '예산별 대표 선물 바로가기') : ''}`,
    }),
  );
}

// 실력 단계 바로가기 칩
function skillNav(g, active) {
  const gs = skillGroups(g);
  if (!gs.length) return '';
  return `<nav class="skillnav" aria-label="실력별 비교"><span>실력별 비교</span><a href="/g/${g.slug}"${active ? '' : ' class="on"'}>전체 ${rankedPicks(g).length}종</a>${gs
    .map((x) => `<a href="${skillPath(g, x.skill)}"${x.skill === active ? ' class="on"' : ''}><span class="skill sk-${SKILLS.indexOf(x.skill) + 1}">${x.skill}</span> ${x.ids.length}종</a>`)
    .join('')}</nav>`;
}
// 실력 단계별 비교 페이지: 해당 실력대 상품을 순위 순으로
for (const g of pageGuides) {
  const c = guideCat(g);
  const who = g.gender && g.gender !== '공용' ? `${g.gender} ` : '';
  for (const { skill, ids } of skillGroups(g)) {
    const ps = rankedPicks(g).filter((pk) => ids.includes(pk.id));
    const levels = LEVELS.filter((l) => l && ps.some((pk) => priceLevel(pk.id)?.label === l));
    const name = `${who}${SKILL_WORD[skill]} ${c?.name ?? ''}`;
    const h = howtoOf(g, skill);
    writeText(
      join(OUT, 'g', `${g.slug}-${SKILL_EN[skill]}.html`),
      layout({
        title: guideTitle(g, skill),
        raw: true,
        desc: guideDesc(g, skill),
        path: skillPath(g, skill),
        ld: [
          crumbLd([['홈', '/'], [c?.name ?? '', `/c/${c?.id}`], [guideName(g), `/g/${g.slug}`], [`${SKILL_WORD[skill]}`, skillPath(g, skill)]]),
          listLd(`${name} 추천`, ps.map((pk) => pk.id)),
          ...(h?.faq?.length ? [faqLd(h.faq)] : []),
        ],
        body: `<nav class="crumb"><a href="/">홈</a> › <a href="/c/${c?.id}">${esc(c?.name ?? '')}</a>${who ? ` › <a href="/g/${g.slug}">${esc(g.gender)}</a>` : ''} › ${esc(SKILL_WORD[skill])}</nav>
<p class="g-kicker"><span class="skill sk-${SKILLS.indexOf(skill) + 1}">${skill}</span>${esc(guideName(g))}</p>
<h1>${esc(name)} 추천 비교 <small>${ps.length}종${pdep(` · ${esc(levels.join('·'))}`)}</small></h1>
${updatedTag(max2(g.updated, h?.updated))}
${h?.answerFirst ? answerBlock(g, ps, skill) : ''}
${conclusionBox(g, ps, skill)}
${criteriaBox(g)}
${skillNav(g, skill)}
<section id="cmp">${infographic(g, null, { ids, title: `${name} 순위` })}</section>
${howtoBlock(h)}
${distCompare(g, ids)}
<section class="choose"><h2>${esc(SKILL_WORD[skill])}에게 맞는 선택</h2><div class="choose-pick">${ps
          .map((pk) => `<a href="/p/${pk.id}"><span class="tierline"><span class="badge good">${esc(stageRank(g, pk.id)?.label ?? '')}</span>${levelBadge(pk.id)}<span class="badge mid">${esc(pk.role)}</span>${unisexBadge(pk)}</span><b>${esc(byId[pk.id].p.name)}</b><small>${esc(pk.forWhom)}</small><small class="vd">${esc(pk.verdict ?? '')}</small></a>`)
          .join('')}</div></section>
<p class="note score-note">※ ${SCORE_NOTE}</p>
${vsTierBlock(g, skill)}
<a class="more-link" href="/g/${g.slug}">${esc(guideName(g))} 전체 보기 ›</a>
${stickyBuy(ps[0])}`,
      }),
    );
  }
}

// ---------- 메인 페이지 ----------
const deals = tracked.filter((e) => e.a.verdict.cls === 'good');


// 에누리식 상품 타일: 큰 이미지, 이름, 배지, 점수, 가격(기록이 있을 때)
function ptile({ p, hist, a }) {
  const image = imageOf(p.id, hist);
  const sc = scoreOf[p.id];
  const rocket = picks[p.id]?.rocket;
  return `<a class="ptile" href="/p/${p.id}">
<div class="pt-img">${image ? `<img src="${esc(image)}" alt="${esc(p.name)}" loading="lazy" decoding="async" width="212" height="212">` : `<span class="ph">${esc(catName[p.category]?.slice(0, 1) ?? '')}</span>`}</div>
<div class="pt-body"><span class="pt-cat">${esc(catName[p.category])}</span><h3>${esc(p.name)}</h3>
<div class="pt-badges">${rocket ? '<span class="tag rocket">로켓배송</span>' : ''}${sc ? `<span class="tag score">편집 점수 ${sc.toFixed(1)}</span>` : ''}</div>
${priceTag(p.id, a)}${priceLine(p.id, 'pt-won')}<p class="pt-cta">특징·비교 보기 ›</p></div>
</a>`;
}
function prow(items) { return `<div class="prow">${items.map(ptile).join('')}</div>`; }

// 움직이는 비교 배너: 가이드마다 한 장, 상품 4개의 종합 점수 막대
const BANNER_TONES = { driver: 'tone-a', putter: 'tone-b', ball: 'tone-c', rangefinder: 'tone-d', shoes: 'tone-e', set: 'tone-f' };
function banner(g, i) {
  const ps = g.picks.filter((pk) => byId[pk.id]);
  const ranked = [...ps].sort((x, y) => (y.scores ? avg(y.scores) : 0) - (x.scores ? avg(x.scores) : 0));
  const top = ranked[0];
  const tone = BANNER_TONES[byId[ps[0].id].p.category] ?? 'tone-a';
  return `<a class="slide ${tone}${i === 0 ? ' on' : ''}" href="/g/${g.slug}" aria-label="${esc(g.title)}">
<div class="sl-text">
<span class="sl-badge">${ps.length}종 비교</span>
<h2>${esc(shortTitle(g.title))}</h2>
<p class="sl-sub">${esc(g.title.split(':')[1]?.trim() ?? '')}</p>
${top?.scores ? `<p class="sl-top">종합 1위 <b>${esc(byId[top.id].p.name)}</b> <span>${avg(top.scores).toFixed(1)}점</span></p>` : ''}
<ul class="sl-bars">${ranked
    .map((pk) => {
      const s = pk.scores ? avg(pk.scores) : 0;
      return `<li><span class="nm">${esc(byId[pk.id].p.name)}</span><span class="bar"><i style="width:${(s / 5) * 100}%"></i></span><b>${s.toFixed(1)}</b></li>`;
    })
    .join('')}</ul>
<span class="sl-cta">비교 전체 보기 ›</span>
</div>
<div class="sl-imgs">${ranked.filter((pk) => imageOf(pk.id, byId[pk.id].hist)).slice(0, 4).map((pk) => `<img src="${esc(imageOf(pk.id, byId[pk.id].hist))}" alt="" loading="${i === 0 ? 'eager' : 'lazy'}">`).join('')}</div>
</a>`;
}

// 홈: ① 한 문장 소개 + 카테고리 바로가기 ② 내 실력에 맞는 장비 찾기 ③ 대표 가이드 ④ 최근 가격 하락(기록이 있을 때) ⑤ 고지
const homeCats = cats
  .map((c) => `<a href="/c/${c.id}"><span class="ci">${catIcon(c)}</span><span>${esc(c.name)}</span></a>`)
  .join('');
// 장비 찾기 데이터: 가이드 속 판매처 있는 상품 (아이템·성별·실력·가격대)
const finderData = {
  items: pageGuides.flatMap((g) =>
    rankedPicks(g).map((pk) => {
      const { p, hist } = byId[pk.id];
      const sp = freshPrice(p.id);
      return { c: p.category, g: g.gender ?? '공용', s: pk.skill ?? '', lv: priceLevel(p.id)?.n ?? 0, n: p.name, i: imageOf(p.id, hist) ?? '', u: `/p/${p.id}`, r: pk.role, sc: +totalScore(pk).toFixed(1), pr: sp?.won ?? 0, pd: sp ? dayLabel(sp.d) : '', x: pk.unisex ? 1 : 0, l: outHref(p.id) ?? '', w: warned(g, pk) ? 1 : 0 };
    }),
  ),
  pages: pageGuides.map((g) => ({ c: guideCat(g)?.id, g: g.gender ?? '공용', u: `/g/${g.slug}`, sk: Object.fromEntries(skillGroups(g).map((x) => [x.skill, skillPath(g, x.skill)])) })),
};
const finderCats = cats.filter((c) => pageGuides.some((g) => guideCat(g)?.id === c.id));
const FEATURED = ['driver-recommend-2026', 'womens-driver-recommend', 'iron-recommend', 'womens-iron-recommend', 'putter-recommend', 'wedge-recommend'];
const featured = FEATURED.map((slug) => pageGuides.find((g) => g.slug === slug)).filter(Boolean);
// 홈 '분야별 초보 1위' 한 줄(2026-12-07 아침 관제탑, 실험): ChatGPT-User 가 11/30~12/06 초이스골프에서 가장 많이 읽은 쪽이 홈(/)인데
// 홈 위쪽은 인기 상품 슬라이드뿐이라 '초보에게 맞는 모델' 답이 없었다. 각 비교 가이드 결론 표와 같은 계산(stageTop 초심자 1위)으로
// 분야 이름은 그 가이드(/g, 휴대폰 결론 표에서 이동이 가장 많이 나는 쪽)로, 모델 이름은 상품 쪽으로 잇는다. 되돌리기: 이 블록과 hhero 의 ${HOME_BEGIN} 삭제.
const HOME_BEGIN_SLUGS = [['driver-recommend-2026', '남성 드라이버'], ['womens-driver-recommend', '여성 드라이버'], ['iron-recommend', '남성 아이언'], ['womens-iron-recommend', '여성 아이언'], ['putter-recommend', '퍼터'], ['golf-ball-compare', '골프공'], ['rangefinder-recommend', '거리측정기'], ['golf-shoes-recommend', '남성 골프화'], ['womens-shoes-recommend', '여성 골프화']];
const HOME_BEGIN = (() => {
  const items = HOME_BEGIN_SLUGS.map(([slug, label]) => {
    const g = pageGuides.find((x) => x.slug === slug);
    const pk = g && stageTop(g, '초심자');
    return pk && stageRank(g, pk.id)?.r && byId[pk.id] && !GONE[pk.id] ? `<a href="/g/${slug}">${esc(label)}</a> <a href="/p/${pk.id}"><b>${esc(byId[pk.id].p.name)}</b></a>` : '';
  }).filter(Boolean);
  return items.length >= 5 ? `<p class="answer-lead home-begin"><b>분야별 초보 1위:</b> ${items.join(' · ')} (각 비교 가이드 결론 표 기준, 주관적 편집 점수)</p>` : '';
})();
// 최근 가격 하락: API 기록이 7일 이상 쌓인 상품 중 7일 전보다 3% 이상 내린 것
const drops = tracked
  .filter((e) => e.a.change7 != null && e.a.change7 < 0 && Math.abs(e.a.change7) / (e.a.cur - e.a.change7) >= 0.03 && sellable(e.p.id))
  .sort((x, y) => x.a.change7 / (x.a.cur - x.a.change7) - y.a.change7 / (y.a.cur - y.a.change7))
  .slice(0, 8);

// 홈 배너·베스트: 최근 7일 상품 페이지 방문수(data/stats, 매일 저장) 순. 방문 자료가 모자라면 가이드 실력별 1위로 채운다
const VIEWS = {};
{
  const dir = join(ROOT, 'data', 'stats');
  if (existsSync(dir))
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort().slice(-7))
      for (const [k, n] of Object.entries(readJson(join(dir, f), {}).by?.pv ?? {})) if (k.startsWith('/p/')) VIEWS[k.slice(3)] = (VIEWS[k.slice(3)] ?? 0) + n;
}
const HOME_ALL = entries.filter((e) => sellable(e.p.id)).map((e) => itemInfo(rctx(), e));
const HOME_RANKED = [...HOME_ALL].sort((x, y) => (VIEWS[y.id] ?? 0) - (VIEWS[x.id] ?? 0) || y.score - x.score);
const heroIds = [...new Set([...HOME_RANKED.filter((x) => VIEWS[x.id] && x.image).slice(0, 8).map((x) => x.id), ...pageGuides.filter((g) => !g.gender || g.gender !== '여성').flatMap((g) => SKILLS.map((s) => stageTop(g, s)?.id).filter(Boolean).slice(0, 1))])].slice(0, 9);
const HERO = heroIds.map((id) => {
  const it = HOME_ALL.find((x) => x.id === id);
  const m = mainPick(id);
  const sr = m && stageRank(m.g, id);
  return it && { ...it, kicker: `${catName[it.cat] ?? ''}${sr && !sr.warn ? ` · ${sr.label}` : ''}`, sub: m?.pk.short ?? m?.pk.role ?? '' };
}).filter(Boolean);
// 홈 '많이 찾는 주제'(2026-11-10 관제탑: ChatGPT 손님 착지가 많은 주제 — 연습용품·골프백·골프화·퍼터·거리측정기). 없는 주소는 빼고 그린다
const HOME_TOPICS = (() => {
  const items = [
    ...pageGuides.filter((g) => seasonOn(g) && g.season.home).map((g) => [`/g/${g.slug}#${g.season.id}`, g.season.home]), // 계절 묶음(겨울 골프장갑 등, 그 달에만)
    ['/g/practice-gear-recommend', '연습용품 추천'],
    ['/g/golf-bag-recommend', '골프백 추천·브랜드별'],
    ['/c/shoes', '골프화 추천'],
    ['/c/putter', '퍼터 순위'],
    ['/g/rangefinder-recommend', '거리측정기 추천'],
  ].filter(([u]) => existsSync(join(OUT, `${u.split('#')[0].slice(1)}.html`)));
  return items.length ? `<nav class="htopics" aria-label="많이 찾는 주제"><b>많이 찾는 주제</b>${items.map(([u, t]) => `<a href="${u}">${esc(t)}</a>`).join('')}</nav>` : '';
})();
// 인스타 앱 손님 바로 가기(2026-11-12 관제탑 낮): 프로필 링크는 홈으로 오는데, 릴스는 '프로필 링크의 가이드에서 실력별 비교'라고 안내한다.
// 홈 첫 화면엔 실력별 가이드가 바로 안 보여(메뉴 → 분류 → 가이드) template 으로만 넣고, app.js 가 인스타 앱 브라우저에서만 꺼내 맨 위에 보인다(실력별 순위는 각 가이드 안)(검색엔진·다른 손님 화면은 그대로)
const IG_ROW = (() => {
  const order = [...FEATURED.map((slug) => pageGuides.find((g) => g.slug === slug)).filter(Boolean), ...pageGuides.filter((g) => !FEATURED.includes(g.slug))];
  const items = order.filter((g) => existsSync(join(OUT, 'g', `${g.slug}.html`)));
  return items.length ? `<template id="igrow"><nav class="htopics igrow" aria-label="인스타 릴스에서 본 비교"><b>릴스에서 본 가이드</b>${items.map((g) => `<a href="/g/${g.slug}">${esc(guideName(g).replace(/ 비교 및 선택 가이드$/, ' 비교'))}</a>`).join('')}</nav></template>` : '';
})();
// 홈 '실시간 베스트' 탭·'장비 찾기' 자료는 따로 파일로(합쳐 약 1.2MB 를 HTML 에 넣으면 휴대폰 첫 화면이 느려짐 — 2026-11-12). 내용이 바뀌면 주소(?v=)도 바뀐다
const homeJson = (name, obj) => {
  const text = JSON.stringify(obj);
  writeText(join(OUT, 'assets', name), text);
  return `/assets/${name}?v=${createHash('md5').update(text).digest('hex').slice(0, 8)}`;
};
const BEST_URL = homeJson('home-best.json', homeBestData(HOME_ALL));
const FINDER_URL = homeJson('home-finder.json', finderData);
writeText(
  join(OUT, 'index.html'),
  layout({
    title: `${SITE_NAME} | 골프용품 추천·비교·가격 ${CUR_YEAR}`,
    ld: [
      { '@context': 'https://schema.org', '@type': 'WebSite', name: SITE_NAME, alternateName: [SITE.nameEn, ...(SITE.formerNames ?? [])].filter(Boolean), url: `${SITE_URL}/`, potentialAction: { '@type': 'SearchAction', target: `${SITE_URL}/search?q={search_term_string}`, 'query-input': 'required name=search_term_string' } },
      { '@context': 'https://schema.org', '@type': 'Organization', name: SITE_NAME, alternateName: [SITE.nameEn, ...(SITE.formerNames ?? [])].filter(Boolean), url: `${SITE_URL}/`, logo: `${SITE_URL}/assets/logo.png` },
    ],
    raw: true,
    desc: `드라이버·우드·유틸리티·아이언·웨지·퍼터부터 골프공·거리측정기·골프화까지 ${cats.length}개 골프용품을 실력(초심자~프로)·성별·가격대별로 비교합니다. 장단점과 주관적 편집 점수, 쿠팡 판매가를 함께 정리했습니다.`,
    path: '/',
    body: `${IG_ROW}${homeHero(rctx(), HERO)}
${HOME_TOPICS}
${homeQuick(rctx())}
${homeBest(rctx(), HOME_RANKED, BEST_URL)}
<section class="hhero">
<h1>골프용품을 <em>실력·성별·가격대</em>별로 비교해, 나에게 맞는 모델과 쿠팡 판매가를 한 번에 보여 드립니다.</h1>
<p>${pageGuides.length}개 비교 가이드 · ${entries.filter((e) => sellable(e.p.id)).length}개 상품 · 점수는 주관적 참고 점수이며 순위는 같은 실력 단계 안에서만 매깁니다.</p>
${HOME_BEGIN}
<nav class="hcats" aria-label="카테고리 바로가기">${homeCats}</nav>
</section>

<section class="finder" id="finder" data-src="${esc(FINDER_URL)}"><h2>내 실력에 맞는 장비 찾기</h2>
<form class="finder-f" onsubmit="return false">
<label>아이템<select name="c">${finderCats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
<label>성별<select name="g"><option value="">전체</option><option>남성</option><option>여성</option></select></label>
<label>실력<select name="s"><option value="">전체</option>${SKILLS.map((x) => `<option>${x}</option>`).join('')}</select></label>
<label>예산<select name="lv"><option value="0">전체</option>${LEVELS.slice(1).map((l, i) => `<option value="${i + 1}">${l}</option>`).join('')}</select></label>
</form>
<div class="finder-r" id="finderR"></div>
</section>

<section class="block" id="guides"><div class="block-h"><h2>대표 비교 가이드</h2><span>실력 단계별 5종씩 비교</span></div>${guideGrid(featured)}
<details class="allguides"><summary>모든 비교 가이드 보기 (${pageGuides.length}개)</summary><ul>${pageGuides.map((g) => `<li><a href="/g/${g.slug}">${esc(guideName(g))}</a> <small>${rankedPicks(g).length}종</small></li>`).join('')}</ul></details>${GIFT_PAGES.map((gp) => `<a class="more-link" href="/g/${gp.slug}">${esc(gp.h1)}: 예산별 골퍼 선물 추천 ›</a>`).join(' ')}</section>

${drops.length ? `<section class="block drops"><div class="block-h"><h2>최근 가격 하락</h2><span>7일 전 기록보다 내린 상품</span></div>${prow(drops)}</section>` : ''}

<section class="hnote"><p>※ ${SCORE_NOTE}</p><p>※ ${PRICE_NOTE}</p></section>`,
  }),
);

// ---------- 검색 ----------
writeText(
  join(OUT, 'assets', 'search.json'),
  JSON.stringify({
    products: entries.map((e) => ({
      id: e.p.id,
      n: e.p.name,
      k: `${e.p.query} ${catName[e.p.category]} ${(e.p.must ?? []).join(' ')} ${(e.p.mustAny ?? []).join(' ')}`,
      c: catName[e.p.category],
      u: `/p/${e.p.id}`,
      i: imageOf(e.p.id, e.hist) ?? '',
      d: e.p.summary,
      s: scoreOf[e.p.id] ? +scoreOf[e.p.id].toFixed(1) : null,
      r: !!picks[e.p.id]?.rocket,
      l: outHref(e.p.id) ?? e.p.external?.url ?? '',
      st: links[e.p.id] ? '쿠팡' : e.p.external?.store ?? '',
      pr: null,
      lv: priceLevel(e.p.id)?.label ?? '',
      lvn: priceLevel(e.p.id)?.n ?? 0,
    })),
    guides: pageGuides.map((g) => ({
      t: g.title,
      u: `/g/${g.slug}`,
      k: g.desc,
      crit: g.criteria ?? [],
      picks: rankedPicks(g)
        .map((pk) => ({ id: pk.id, n: byId[pk.id].p.name, role: pk.role, s: pk.scores ? +avg(pk.scores).toFixed(1) : null, sc: pk.scores ?? [], pro: pk.pros?.[0] ?? '', con: pk.cons?.[0] ?? '', i: imageOf(pk.id, byId[pk.id].hist) ?? '', u: `/p/${pk.id}` }))
        .sort((x, y) => (y.s ?? 0) - (x.s ?? 0)),
    })),
  }),
);
writeText(
  join(OUT, 'search.html'),
  layout({
    title: '검색',
    desc: `${SITE_NAME} 검색`,
    path: '/search',
    body: `<h1 id="sTitle">검색</h1><div id="sResults" class="sresults"></div>`,
  }).replace('<meta name="description"', '<meta name="robots" content="noindex">\n<meta name="description"'),
);

// ---------- 없는 주소 (404) ----------
// Cloudflare Pages 는 404.html 이 없으면 모든 없는 주소에 홈 내용을 200 으로 돌려준다(검색엔진에 '내용 없는 중복 페이지'로 보임).
// 이 파일이 있으면 없는 주소는 404 상태로 이 화면을 보여 준다. canonical 은 넣지 않는다.
writeText(
  join(OUT, '404.html'),
  layout({
    title: '페이지를 찾을 수 없습니다',
    desc: `${SITE_NAME}에 없는 주소입니다.`,
    path: '/404',
    body: `<h1>페이지를 찾을 수 없습니다</h1>
<section class="prose">
<p>주소가 바뀌었거나 없어진 페이지입니다. 아래에서 찾는 분야를 골라 주세요.</p>
<ul>${cats.map((c) => `<li><a href="/c/${c.id}">${esc(c.name)}</a></li>`).join('')}</ul>
<p><a href="/">홈으로 가기</a> · <a href="/search">검색</a></p>
</section>`,
  })
    .replace('<meta name="description"', '<meta name="robots" content="noindex">\n<meta name="description"')
    .replace(/<link rel="canonical" href="[^"]*">\n/, '')
    .replace(/<meta property="og:url" content="[^"]*">\n/, '')
    .replace(/<meta property="og:image[^"]*" content="[^"]*">\n/g, '')
    .replace(/<meta name="twitter:card" content="[^"]*">/, '<meta name="twitter:card" content="summary">'),
);

// ---------- 운영 안내 ----------
// 운영자 소개·문의는 config/site.json 의 about.operator / about.contact 를 채우면 표시된다 (비어 있으면 숨김)
const ABOUT = SITE.about ?? {};
writeText(
  join(OUT, 'about.html'),
  layout({
    title: '운영 안내: 점수·가격 수집·업데이트 방법',
    desc: `${SITE_NAME}가 골프용품 점수를 매기는 방법, 쿠팡 판매가를 확인·기록하는 방법, 업데이트 주기와 제휴 안내입니다.`,
    path: '/about',
    ld: [crumbLd([['홈', '/'], ['운영 안내', '/about']])],
    body: `<h1>운영 안내</h1>
<nav class="toc"><a href="#what">사이트 소개</a>${ABOUT.operator ? '<a href="#operator">운영자</a>' : ''}<a href="#score">점수 매기는 방법</a><a href="#price">가격 수집 방법</a><a href="#update">업데이트 주기</a><a href="#ad">제휴 안내</a></nav>
<section class="prose" id="what">
<h2>무엇을 하는 사이트인가요?</h2>
<p>드라이버부터 골프공·거리측정기까지 ${cats.length}개 골프용품을 실력 단계(초심자·중급·고급·프로)와 성별, 가격대로 나눠 비교합니다. 제조사 공개 정보와 보도된 투어 소식, 일반적인 사용자 평가를 모아 정리한 <b>비교 정보</b>이며, 이 사이트가 제품을 직접 시타·측정한 결과는 아닙니다.</p>
</section>
${ABOUT.operator ? `<section class="prose" id="operator"><h2>운영자 소개</h2>${String(ABOUT.operator).split('\n').map((t) => `<p>${esc(t)}</p>`).join('')}${ABOUT.contact ? `<p>문의: ${esc(ABOUT.contact)}</p>` : ''}</section>` : ''}
<section class="prose" id="score">
<h2>점수 매기는 방법</h2>
<ul>
<li>가이드마다 4개 비교 항목(예: 드라이버는 관용성·타구감·초보 적합·가성비)을 정하고, 각 항목을 5점 만점으로 매깁니다.</li>
<li>편집 점수는 4개 항목 점수를 <b>같은 비중(각 25%)으로 평균</b>한 값입니다.</li>
<li>실력 단계마다 기대하는 성능이 달라(예: 초심자는 관용성, 프로는 조작성), <b>순위는 같은 실력 단계 안에서만</b> 매깁니다. 단계가 다른 제품을 한 줄로 세운 '종합 순위'는 두지 않습니다.</li>
<li>점수 근거: 제조사 공개 사양, 보도된 투어 사용 소식(출처 표기), 일반적인 사용자 평가, 확인 시점의 판매가. 직접 측정한 시험 결과가 아니며 개인의 체형·스윙에 따라 체감은 다릅니다.</li>
<li>비거리 점수(드라이버)는 헤드 설계로 본 거리 잠재력에 대한 주관적 참고값(10점 만점)입니다.</li>
<li>쿠팡에 국내 정품 판매처가 없는 모델은 가격을 확인할 수 없어 순위에서 빼고 '판매처 없음'으로 따로 표시합니다.</li>
</ul>
<p class="note">※ ${SCORE_NOTE}</p>
</section>
<section class="prose" id="price">
<h2>가격 수집 방법</h2>
<p>${PRICE_NOTE}</p>
<ul>
${(NOTICES.priceDetails?.[PRICE_MODE] ?? []).map((t) => `<li>${esc(t)}</li>`).join('')}
${PRICE_MODE === 'api' ? `<li>"사기 좋은 때" 판단: 역대 최저가와 2% 이내면 '역대 최저가 근처', 최근 30일 평균보다 5% 이상 낮으면 '평소보다 저렴', 5% 이상 높으면 '평소보다 비쌈', 기록이 7일 미만이면 '데이터 수집 중'입니다.</li>` : ''}
<li>해외직구·구매대행·병행수입 상품은 비교와 가격 기록에서 뺍니다.</li>
</ul>
</section>
<section class="prose" id="update">
<h2>업데이트 주기</h2>
<ul>
<li>가이드와 상품 정보: 신모델 출시나 판매처 변경이 있을 때 고치며, 각 페이지 상단에 '마지막 업데이트' 날짜를 적습니다.</li>
<li>가격: ${PRICE_MODE === 'manual' ? 'API 승인 뒤 매일 자동 기록' : '쿠팡 파트너스 공식 API로 매일 한 번 확인'}, 사이트는 하루 한 번 다시 만들어집니다. 가격만 바뀐 경우에는 '마지막 업데이트' 날짜를 바꾸지 않습니다.</li>
<li>가격대 단계와 동점 순위에 쓰는 기준가는 가격이 10% 이상 변했을 때나 주 1회 정기 재계산 때만 바뀌어, 순위가 매일 흔들리지 않습니다.</li>
</ul>
</section>
<section class="prose" id="ad">
<h2>제휴 안내</h2>
<p>${DISCLOSURE} 링크를 통해 구매하셔도 구매자에게 추가 비용은 없습니다. 쿠팡 외 판매처(공식몰) 링크는 제휴 링크가 아니며 수수료를 받지 않습니다.</p>
<p>상품 이미지는 쿠팡 파트너스가 제공하는 이미지이며, 설명 그림은 이 사이트가 직접 그린 개념도입니다.</p>
</section>`,
  }),
);

// ---------- 없어진 페이지 주소 이동 (Cloudflare Pages _redirects) ----------
// 상품이 3종 미만이라 만들지 않는 실력별 페이지 → 상위 가이드, 합쳐진 가이드 → 합친 가이드
const REDIRECTS = [
  ...pageGuides.flatMap((g) => SKILLS.filter((sk) => g.picks.some((pk) => pk.skill === sk) && !skillGroups(g).some((x) => x.skill === sk)).map((sk) => `${skillPath(g, sk)} /g/${g.slug} 301`)),
  ...guides.filter((g) => g.mergeInto).map((g) => `/g/${g.slug} /g/${g.mergeInto}#vokey 301`),
  ...VS_GONE,
];
const STATIC_REDIRECTS = [
    '/c/set / 301',
    '/g/beginner-full-set / 301',
    '/g/budget-golf-ball /c/ball 301',
    '/p/pgm-vct3-set / 301',
    '/p/callaway-xr-set / 301',
    '/p/xxio14-set / 301',
    '/p/taylormade-rbz-sl2-set / 301',
    '/p/honma-d1-ball /c/ball 301',
    '/p/srixon-distance-ball /c/ball 301',
    '/p/callaway-supersoft-ball /c/ball 301',
    '/p/titleist-velocity-ball /c/ball 301',
    '/p/taylormade-sim2-max-women-driver /c/driver 301',
    '/p/nike-infinity-g-shoes /c/shoes 301',
    '/p/voicecaddie-laser-fit2 /c/rangefinder 301',
    '/p/scotty-cameron-phantom-putter /c/putter 301',
];
rawWrite(join(OUT, '_redirects'), [...STATIC_REDIRECTS, ...REDIRECTS].join('\n') + '\n');

// ---------- 검색엔진용 파일 ----------
// 사이트맵 lastmod = 콘텐츠 업데이트일 (가격만 바뀐 날은 반영하지 않는다)
// 초보 Q&A 글 (/qa)
const QA_URLS = DEMO ? [] : writeQaPages({ list: QA.list, layout, writeText, esc, OUT, crumbLd, faqLd, updatedTag, guideName, guideBySlug: (s) => pageGuides.find((g) => g.slug === s), siteUrl: SITE_URL, siteName: SITE_NAME });
// A vs B 비교 페이지
writeVsPages();
// 일본 골프채 정가 비교 (/jp, 새 섹션)
const JP_URLS = DEMO ? [] : writeJpPages({ layout, writeText, esc, won, OUT, crumbLd, updatedTag, hasProduct: (id) => !!entryById[id], productName: (id) => entryById[id]?.p.name ?? id });
const urls = [
  '/',
  '/about',
  ...QA_URLS,
  ...pageGuides.map((g) => `/g/${g.slug}`),
  ...GIFT_PAGES.map((gp) => `/g/${gp.slug}`),
  ...pageGuides.flatMap((g) => skillGroups(g).map((x) => skillPath(g, x.skill))),
  ...cats.map((c) => `/c/${c.id}`),
  ...entries.map((e) => `/p/${e.p.id}`),
  ...VS_PAIRS.map((v) => v.path),
  ...JP_URLS,
].map((u) => [u, pageDates[u] ?? TODAY]);

// URL 보호: 한 번 공개한 주소(config/url-manifest.json)가 사라지면 경고하고, _redirects 에 301 이 없으면 빌드를 멈춘다
if (!DEMO) {
  const MANIFEST = join(ROOT, 'config', 'url-manifest.json');
  const known = readJson(MANIFEST, null);
  const now = new Set(urls.map(([u]) => u));
  const redirectFrom = new Map([...STATIC_REDIRECTS, ...REDIRECTS].map((l) => l.split(/\s+/)).map(([f, t, c]) => [f, { t, c }]));
  // 한 번이라도 공개한 주소 중 지금 없는 것은 모두 301 이 있어야 한다. 경고는 직전 빌드 이후 새로 사라진 주소만
  const gone = (known?.urls ?? []).filter((u) => !now.has(u));
  const missing = gone.filter((u) => redirectFrom.get(u)?.c !== '301');
  const newlyGone = (known?.live ?? []).filter((u) => !now.has(u));
  if (newlyGone.length) console.warn(`경고: 직전 빌드에 있던 주소 ${newlyGone.length}개가 사라졌습니다.\n${newlyGone.map((u) => `  ${u} → ${redirectFrom.get(u)?.t ?? '(리다이렉트 없음)'}`).join('\n')}`);
  if (missing.length) {
    console.error(`빌드 중단: 사라진 주소에 301 리다이렉트가 없습니다. _redirects 규칙을 추가하세요.\n${missing.map((u) => '  ' + u).join('\n')}`);
    process.exit(1);
  }
  // 삭제된 페이지도 IndexNow 로 알린다
  for (const u of Object.keys(prevState?.pages ?? {})) if (!state.pages[u] && !SEEDING) state.pending.push({ url: u, kind: 'removed', d: TODAY });
  const all = [...new Set([...(known?.urls ?? []), ...now, ...(known ? [] : [...redirectFrom.keys()])])].sort();
  writeFileSync(MANIFEST, JSON.stringify({ _설명: 'build.mjs 가 관리. urls: 한 번이라도 공개한 주소(사라지면 _redirects 에 301 이 있어야 빌드 통과), live: 직전 빌드의 주소(새로 사라진 주소 경고용).', urls: all, live: [...now].sort() }, null, 2) + '\n');
  // 같은 주소가 여러 번 쌓이지 않게 정리
  const seen = new Set();
  state.pending = state.pending.reverse().filter((x) => !seen.has(x.url) && seen.add(x.url)).reverse();
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
  writeFileSync(BASIS_FILE, JSON.stringify({ _설명: 'build.mjs 가 관리한다(gp-1108-1). 상품별 순서용 기준 가격(won)과 정한 날(d). 동점 순위·예산 추천·가장 싼 모델 고르기에만 쓴다. 판매가가 ±30% 넘게 바뀌거나 월요일에만 갱신. 직접 고치지 않는다.', band: BASIS_BAND, items: Object.fromEntries(Object.entries(basis).sort()) }, null, 2) + '\n');
  console.log(`기준 가격: ${Object.keys(basis).length}개 중 오늘 다시 정함 ${basisMoved}개(${BASIS_WEEKLY ? '월요일 정기' : `±${BASIS_BAND * 100}% 넘음`})`);
  if (state.pending.length) console.log(`IndexNow 대기열: ${state.pending.length}개 (node src/indexnow.mjs 로 전송)`);
}
// 클릭 추적용 이동 표 (functions/go/[id].js 가 읽는다)
rawWrite(join(OUT, 'assets', 'go.json'), JSON.stringify(Object.fromEntries(config.products.map((p) => [p.id, rawLink(p.id)]).filter(([, v]) => v))));
// AI 검색·도우미용 안내 (llms.txt): 사이트가 무엇이고 어떤 페이지가 있는지 AI 가 읽기 쉬운 형태로
if (!DEMO) {
  const line = (g) => {
    const ps = rankedPicks(g);
    const pr = priceRange(ps.map((pk) => pk.id));
    return `- [${guideName(g)}](${SITE_URL}/g/${g.slug}): ${ps.length}종${pr ? `, 쿠팡 판매가 ${won(pr.min)}~${won(pr.max)}` : ''}. ${g.desc}`;
  };
  const skillLines = pageGuides.flatMap((g) => skillGroups(g).filter((x) => !NOINDEX.has(skillPath(g, x.skill))).map((x) => `- [${guideName(g).replace(' 비교 및 선택 가이드', '')} ${SKILL_WORD[x.skill]}](${SITE_URL}${skillPath(g, x.skill)}): ${x.ids.length}종`));
  rawWrite(
    join(OUT, 'llms.txt'),
    `# ${SITE_NAME}

> 골프용품(드라이버·우드·유틸리티·아이언·웨지·퍼터·골프공·거리측정기·GPS 시계·스윙 분석기·골프화·골프백·장갑·연습용품)을 실력 단계(초보·중급자·상급자·프로)와 성별, 가격대(저가~프리미엄)별로 비교하는 한국어 사이트입니다.

- 점수: ${SCORE_NOTE}
- 순위: 실력 단계가 다른 제품끼리는 순위를 매기지 않고, 같은 실력 단계 안에서만 매깁니다. 초보 기준(로프트·샤프트)에 맞지 않는 연결 상품은 '옵션 확인 필요'로 표시하고 순위에서 뺍니다.
- 가격: ${PRICE_NOTE}
- 제휴: ${DISCLOSURE} 상품 링크는 쿠팡 파트너스 링크입니다.
- 운영 안내(점수·가격 수집 방법): ${SITE_URL}/about

## 비교 가이드
${pageGuides.map(line).join('\n')}

${GIFT_PAGES.length ? `## 시즌 선물 가이드
${GIFT_PAGES.map((gp) => `- [${gp.title}](${SITE_URL}/g/${gp.slug}): ${gp.desc}`).join('\n')}

` : ''}## 실력별 비교
${skillLines.join('\n')}

${QA.list.length ? `## 초보 Q&A
${QA.list.map((a) => `- [${a.title}](${SITE_URL}/qa/${a.slug}): ${a.desc}`).join('\n')}

` : ''}## 1:1 비교 (A vs B)
${VS_PAIRS.filter((v) => !NOINDEX.has(v.path)).map((v) => `- [${vsName(v.a)} vs ${vsName(v.b)}](${SITE_URL}${v.path})`).join('\n')}

## 일본 골프채 정가 비교
${JP_URLS.length ? `- [일본 골프채 가격 비교: 일본 정가 vs 한국 정가](${SITE_URL}/jp): 일본 제조사 정가와 한국 공식 정가를 환율로 비교, 직구 세금은 관세청 안내 링크
- [일본 골프채 직구 세금·통관 안내](${SITE_URL}/jp/customs)` : ''}

## 카테고리
${cats.map((c) => `- [${c.name}](${SITE_URL}/c/${c.id})`).join('\n')}
`,
  );
}
// 빌드 버전 파일
rawWrite(join(OUT, 'version.json'), JSON.stringify({ commit: BUILD_COMMIT, builtAt: `${BUILD_AT} KST` }));
// IndexNow 키 파일
if (SITE.indexNowKey && !DEMO) rawWrite(join(OUT, `${SITE.indexNowKey}.txt`), SITE.indexNowKey);
// 전체 쪽 목록(사이트맵에서 뺀 쪽 포함): 방문 집계(functions/api/hit.js)·화면 점검(qa-visual)이 읽는다 — 사이트맵에서 빼도 방문·쿠팡 이동은 계속 센다
rawWrite(join(OUT, 'assets', 'pages.txt'), urls.map(([u]) => u).join('\n') + '\n');
if (NOINDEX.on) console.log(`사이트맵 ${urls.filter(([u]) => !NOINDEX.has(u)).length}쪽 (얇은 자동 쪽 ${urls.filter(([u]) => NOINDEX.has(u)).length}쪽은 빼고 ${NOINDEX_BOT} noindex — 목록 ${urls.filter(([u]) => NOINDEX_LIST.has(u)).length}·목록 밖 새 자동 쪽 ${urls.filter(([u]) => NOINDEX.has(u) && !NOINDEX_LIST.has(u)).length} — config/noindex.json)`);
rawWrite(
  join(OUT, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .filter(([u]) => !NOINDEX.has(u))
    .map(([u, d]) => `<url><loc>${SITE_URL}${u}</loc><lastmod>${d}</lastmod></url>`)
    .join('\n')}\n</urlset>\n`,
);
// RSS(네이버 서치어드바이저 'RSS 제출'용): 초보 Q&A 글 + 새로 넣은 상품(added), 최근 50개
if (!DEMO) {
  const xml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const rfc = (d) => new Date(`${d}T09:00:00+09:00`).toUTCString();
  const items = [
    ...QA.list.filter((a) => a.date).map((a) => ({ title: a.title, link: `/qa/${a.slug}`, desc: a.desc, date: a.date })),
    ...config.products.filter((p) => p.added && !GONE[p.id]).map((p) => ({ title: p.name, link: `/p/${p.id}`, desc: p.summary, date: p.added })),
  ]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 50);
  rawWrite(
    join(OUT, 'rss.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>\n<title>${xml(SITE_NAME)}</title>\n<link>${SITE_URL}/</link>\n<description>${xml(SITE.tagline || SITE_NAME)}</description>\n<language>ko</language>\n${items
      .map((it) => `<item><title>${xml(it.title)}</title><link>${SITE_URL}${it.link}</link><guid>${SITE_URL}${it.link}</guid><description>${xml(it.desc)}</description><pubDate>${rfc(it.date)}</pubDate></item>`)
      .join('\n')}\n</channel></rss>\n`,
  );
}
// Bing·ChatGPT 검색용 상품 쪽 목록(2026-11-20 관제탑, 사장님 승인): 구글용 sitemap.xml 에서 뺀 상품 쪽(/p/)을 따로 적는다.
// 11/11 사이트맵에서 뺀 뒤 ChatGPT 손님의 상품 쪽 착지와 구매가 끊겼다. 구글은 이 쪽들에 googlebot noindex 가 그대로라 영향 없다.
// robots.txt 에는 적지 않는다(구글이 읽지 않게). Bing 웹마스터에 직접 제출하고 IndexNow 로 알린다. 되돌리기: 이 블록 삭제.
if (!DEMO) rawWrite(
  join(OUT, 'sitemap-products.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .filter(([u]) => u.startsWith('/p/') && NOINDEX.has(u))
    .map(([u, d]) => `<url><loc>${SITE_URL}${u}</loc><lastmod>${d}</lastmod></url>`)
    .join('\n')}\n</urlset>\n`,
);
writeText(join(OUT, 'robots.txt'), DEMO ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nAllow: /\nDisallow: /go/\nDisallow: /admin\nDisallow: /api/\nSitemap: ${SITE_URL}/sitemap.xml\n`);

{
  const n = pageGuides.reduce((s2, g) => s2 + g.picks.filter((pk) => byId[pk.id] && issuesOf(g, pk).length).length, 0);
  if (n) console.log(`참고: 초보 기준(로프트·샤프트)에 맞지 않는 연결 상품 ${n}개 — node src/audit.mjs 로 목록 확인, config/variants.json 으로 교체`);
}
console.log(`사이트 생성 완료: 상품 ${entries.length}개 (가격 기록 ${tracked.length}개, 가이드 ${entries.length - tracked.length}개) → site/${DEMO ? ' (샘플 데이터)' : ''}`);
