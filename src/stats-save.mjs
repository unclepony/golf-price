// 매일 분석 자료: 사이트 방문·유입·쿠팡 클릭 하루 합계를 저장소에 남긴다 (node src/stats-save.mjs)
// /admin/data?day=YYYY-MM-DD 를 읽어 data/stats/YYYY-MM-DD.json { date, by: { 종류: { 키: 횟수 } } } 로 저장.
// 그저께·어제(확정)와 오늘(중간본, 다음 실행이 다시 덮어씀) 세 날을 저장한다 — 각 파일에 저장 시각 saved(한국 시각)를 남긴다 — 하루 실행이 실패하거나 자정 넘어 늦게 돌아도 빠진 날이 다음 실행에 채워진다. 필요: ADMIN_PASS (GitHub Secrets). 없으면 건너뛴다.
// 종류: pv visit ref refland refurl kw dev cty out(페이지|상품) outref pos seen(쿠팡 버튼이 화면에 보인 페이지뷰) seenpos(처음 보인 버튼 위치) seenref(버튼이 보인 페이지뷰의 유입 경로) nav(사이트 안 이동 '앞 페이지|다음 페이지') navpos(이동을 일으킨 링크 묶음 '묶음|앞 종류→다음 종류', 2026-11-18~) navnoref(앞 페이지 정보 없이 이어진 페이지뷰 '이 탭의 앞 페이지|이 페이지', 2026-11-20~) depth·stay(페이지를 떠날 때 내려간 깊이·머문 시간 구간 '페이지|구간') landgdev(가이드 쪽 바깥 착지 기기 '가이드 주소|기기', 2026-12-19~) landref(바깥 착지 '유입 경로|쪽 종류|기기', 2026-12-22~) stayout(떠날 때 '쪽 종류|기기|머문 시간|이동함·이동 없음', 2026-12-06~) act(사람이 처음 조작한 페이지뷰 '유입 경로|페이지') outact(쿠팡 클릭 전 사람 조작 여부 '조작 후|조작 없이|유입 경로') pvprice(상품 페이지뷰의 가격 표시 상태 '가격 보임|가격 숨김|링크 없음|페이지', 2026-11-07~), 그리고 by 밖의 journey(쿠팡 클릭별 거쳐 온 길, 2026-11-06~) — err(방문 기록 오류, 2026-12-28~) — functions/api/hit.js 참고. 개인정보 없음.
import { join } from 'node:path';
import { ROOT, writeJson, todayKst } from './lib.mjs';

const SITE_URL = (process.env.SITE_URL || 'https://choicegolf.unclepony.com').replace(/\/$/, '');
const pass = process.env.ADMIN_PASS;
if (!pass) {
  console.log('방문 통계 저장 건너뜀: ADMIN_PASS 가 없습니다 (GitHub Secrets 에 추가).');
  process.exit(0);
}
for (const day of [todayKst(-2), todayKst(-1), todayKst()]) {
  const res = await fetch(`${SITE_URL}/admin/data?day=${day}`, { headers: { authorization: `Basic ${Buffer.from(`stats:${pass}`).toString('base64')}` } });
  const j = await res.json().catch(() => ({ error: `응답 ${res.status}` }));
  if (j.error) { console.log(`방문 통계 ${day} 실패: ${j.error}`); process.exitCode = 1; continue; }
  const by = {};
  for (const r of j.rows) (by[r.kind] ??= {})[r.k] = r.n;
  // journey: 쿠팡 클릭 한 번 = 한 줄(유입 경로·첫 페이지·거쳐 온 페이지·쪽수·머문 초·기기·버튼, 시각은 시까지). 2026-11-06 부터.
  // saved: 저장한 한국 시각(2026-12-08~). 앞 10자리가 date 보다 늦으면 그날이 다 찬 파일, 같으면 그날 중간에 저장된 중간본이다.
  // daily.yml 예약이 몇 시간씩 늦어 아침 판단 작업이 '어제 파일'을 다 찬 것으로 잘못 읽던 것을 막는다(pv 가 있어도 중간본일 수 있음).
  const saved = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16) + '+09:00';
  writeJson(join(ROOT, 'data', 'stats', `${day}.json`), Array.isArray(j.journey) ? { date: day, saved, by, journey: j.journey } : { date: day, saved, by });
  const sum = (k) => Object.values(by[k] ?? {}).reduce((a, b) => a + b, 0);
  console.log(`방문 통계 ${day}: 페이지뷰 ${sum('pv')}, 방문 ${sum('visit')}, 쿠팡 클릭 ${sum('out')}${sum('err') ? ` · ⚠ 방문 기록 오류 ${sum('err')}회 (${Object.keys(by.err).join(' / ').slice(0, 200)})` : ''}`);
}
