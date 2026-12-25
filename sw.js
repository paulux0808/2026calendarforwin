/* 학사일정 — 서비스 워커. 인터넷이 없거나 느려도 앱 화면과 글꼴이 뜨게 한다.
   시트 자료는 앱이 localStorage 사본으로 따로 다룬다. 여기서는 손대지 않는다.
   아래 세 가지만 응답하고, 나머지 요청(시트·Apps Script·archive/ 등)은 가로채지 않는다.
     앱 화면  네트워크 우선, 늦거나 실패하면 사본
     글꼴     사본 우선 (버전이 주소에 박혀 있어 바뀌지 않는다)
     아이콘   사본을 먼저 주고 뒤에서 갱신 */
"use strict";

const WAIT_MS = 4000;   // 앱 화면을 기다리는 한도
const FONT_MAX = 200;   // 글꼴 한 버전이 CSS 1 + 조각 92. 버전이 두 번 바뀌면 옛것부터 지운다

const HOME = new URL("./", self.registration.scope).href;
const INDEX = new URL("index.html", HOME).href;
const ASSETS = [
  "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
  "icons/icon-maskable-512.png", "icons/apple-touch-icon.png"
].map(p => new URL(p, HOME).href);
const FONT = /\/pretendard@v?\d+\.\d+\.\d+\/(?:.+\/)?variable\/.+\.(?:css|woff2)$/;

/* github.io 는 같은 출처를 여러 프로젝트가 나눠 쓴다. 경로를 이름에 넣어 남의 캐시와 섞이지 않게 한다 */
const PREFIX = `haksa:${new URL(HOME).pathname}:`;
const SHELL = PREFIX + "shell-1", FONTS = PREFIX + "font-1";

/* 저장소가 막히거나 가득 차도 화면은 떠야 하므로 캐시 실패는 삼킨다 */
async function look(name, url){
  try{ return await (await caches.open(name)).match(url, { ignoreVary:true }); }catch{ return undefined; }
}
async function keep(name, url, res){
  try{ await (await caches.open(name)).put(url, res); }catch{}
}

/* ============ 설치 ============ */
self.addEventListener("install", ev => {
  self.skipWaiting();
  // 하나를 못 받아도 설치는 끝낸다. 빠진 것은 다음에 열 때 채워진다
  ev.waitUntil(Promise.allSettled([loadPage(HOME), ...ASSETS.map(loadAsset)]));
});
self.addEventListener("activate", ev => ev.waitUntil((async () => {
  try{
    const old = (await caches.keys()).filter(k => k.startsWith(PREFIX) && k !== SHELL && k !== FONTS);
    await Promise.all(old.map(k => caches.delete(k)));
  }catch{}
  await self.clients.claim();
})()));

/* ============ 요청 ============ */
self.addEventListener("fetch", ev => {
  const req = ev.request;
  if(req.method !== "GET") return;
  const url = new URL(req.url), at = url.origin + url.pathname;
  if(req.mode === "navigate"){
    if(at === HOME || at === INDEX) ev.respondWith(page(ev));
  }else if(ASSETS.includes(req.url)){
    ev.respondWith(asset(ev));
  }else if(url.origin === "https://cdn.jsdelivr.net" && req.mode === "cors" && FONT.test(url.pathname)){
    ev.respondWith(font(ev));
  }
});

/* ============ 앱 화면 ============ */
/* 배포가 바로 보여야 하므로 HTTP 캐시도 건너뛴다. 넘겨주기(redirect)는 따라가지 않고 브라우저에 맡긴다 */
async function loadPage(url){
  const res = await fetch(url, { cache:"no-cache", redirect:"manual" });
  if(res.status === 200 && res.type === "basic"){
    await res.clone().arrayBuffer();   // 본문이 오다 끊기면 여기서 실패로 친다
    await keep(SHELL, HOME, res.clone());
  }
  return res;
}
async function page(ev){
  const net = loadPage(ev.request.url);
  ev.waitUntil(net.catch(() => {}));   // 한도를 넘겨 늦게 와도 사본은 갱신한다
  const res = await Promise.race([net.catch(() => null), new Promise(ok => setTimeout(ok, WAIT_MS))]);
  // 404·410 은 사본으로 덮지 않는다. 앱을 내리거나 옮겼는데 옛 화면이 계속 뜨면 안 된다
  if(res && (res.status < 400 || res.status === 404 || res.status === 410)) return res;
  return await look(SHELL, HOME) || res || net;
}

/* ============ 아이콘·매니페스트 ============ */
async function loadAsset(url){
  const res = await fetch(url, { cache:"no-cache" });
  if(res.status === 200 && !res.redirected) await keep(SHELL, url, res.clone());
  return res;
}
async function asset(ev){
  const net = loadAsset(ev.request.url);
  ev.waitUntil(net.catch(() => {}));
  return await look(SHELL, ev.request.url) || net;
}

/* ============ 글꼴 ============ */
async function font(ev){
  const url = ev.request.url, hit = await look(FONTS, url);
  if(hit) return hit;
  const res = await fetch(ev.request);
  if(res.status === 200 && res.type === "cors") ev.waitUntil(keep(FONTS, url, res.clone()).then(trimFonts));
  return res;
}
async function trimFonts(){
  try{
    const c = await caches.open(FONTS), all = await c.keys();   // 넣은 순서대로 나온다
    await Promise.all(all.slice(0, Math.max(0, all.length - FONT_MAX)).map(r => c.delete(r)));
  }catch{}
}
