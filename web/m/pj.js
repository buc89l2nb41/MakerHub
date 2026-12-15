// 이 화면이 보는 프로젝트. 허브에 보내는 모든 요청에 ?project=폴더를 붙여서, 여러 프로젝트를 열어도 서로 섞이지 않게 합니다.
// PC 작업 화면(work.html)과 휴대폰이 같이 씁니다. dir: null = 안 붙임(허브가 마지막으로 본 프로젝트), "" = 프로젝트 없음
// chat: 이 화면이 보는 대화 번호. 대화 하나에 대한 요청(보내기, 멈추기, 붙이기 등)에 ?chat=을 붙여서, 그 사이 다른 곳에서
// 대화를 바꿨어도 보던 대화로 갑니다. 지금 보는 대화를 묻는 state와 프로젝트 전체에 대한 요청에는 붙이지 않습니다.
const PJ = { dir: null, chat: null };
const PJ_NO_CHAT = /^\/api\/agent\/(state|sessions|new|switch|rename|delete|mode|models|model|decide)(\?|$)/;
function pj(url) {
  if (typeof url !== "string" || !url.startsWith("/api/")) return url;
  if (PJ.chat && url.startsWith("/api/agent/") && !PJ_NO_CHAT.test(url) && !/[?&]chat=/.test(url)) url = `${url}${url.includes("?") ? "&" : "?"}chat=${encodeURIComponent(PJ.chat)}`;
  if (PJ.dir === null || /[?&]project=/.test(url)) return url;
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

// 3D 모델(GLB·GLTF·FBX·OBJ) 보기 화면 주소. src는 허브가 내주는 파일 주소입니다.
const MODEL_EXT = /\.(glb|gltf|fbx|obj)$/i;
const modelViewUrl = (src, name) => `/m/model.html?src=${encodeURIComponent(pj(src))}&name=${encodeURIComponent(name)}`;
