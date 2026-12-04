// 이 화면이 보는 프로젝트. 허브에 보내는 모든 요청에 ?project=폴더를 붙여서, 여러 프로젝트를 열어도 서로 섞이지 않게 합니다.
// PC 작업 화면(work.html)과 휴대폰이 같이 씁니다. dir: null = 안 붙임(허브가 마지막으로 본 프로젝트), "" = 프로젝트 없음
const PJ = { dir: null };
function pj(url) {
  if (PJ.dir === null || typeof url !== "string" || !url.startsWith("/api/") || /[?&]project=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}project=${encodeURIComponent(PJ.dir)}`;
}
{
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, opts) => realFetch(pj(url), opts);
  const RealES = window.EventSource;
  window.EventSource = class extends RealES {
    constructor(url, opts) {
      super(pj(url), opts);
    }
  };
}
