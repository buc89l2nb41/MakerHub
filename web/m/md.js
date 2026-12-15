// 마크다운 글을 화면 요소로 그립니다: 제목, 문단, 목록(겹친 것도), 표, 인용, 구분선, 코드 블록, `코드`, **굵게**, *기울임*, ~~취소~~, 링크.
// PC 작업 화면(work.html)과 휴대폰이 같이 씁니다. HTML은 넣지 않고 글자로만 둡니다. h()를 씁니다.
// opts.code(글): `코드` 조각, opts.block(언어, 코드): 코드 블록, opts.local(글): 이 PC 주소를 링크로 바꾼 조각들
const MD_LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(?=\S)/;
const MD_FENCE = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;
const MD_HEAD = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const MD_HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const MD_TABLE_LINE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

function mdNodes(text, opts = {}) {
  const code = opts.code ?? ((s) => h("code", {}, s));
  const block = opts.block ?? ((lang, s) => h("pre", {}, s));
  const local = opts.local ?? ((s) => [s]);
  const outLink = (url, label) => h("a", { class: "md-link", href: url, title: url, target: "_blank", rel: "noopener noreferrer" }, label);

  // 글 속 주소를 누를 수 있게 합니다. 주소 뒤에 붙은 한글(https://a.com에서)과 마침표는 주소가 아닙니다.
  const plain = (s) =>
    local(s.replace(/<br\s*\/?>/gi, "\n")).flatMap((part) => {
      if (typeof part !== "string") return [part];
      const out = [];
      let last = 0;
      for (const m of part.matchAll(/https?:\/\/[^\s<>"'`)\]|ㄱ-힣]+/g)) {
        const url = m[0].replace(/[.,;:!?*]+$/, "");
        out.push(part.slice(last, m.index), outLink(url, url));
        last = m.index + url.length;
      }
      out.push(part.slice(last));
      // `코드` 없이 쓴 3D 모델 파일 이름(collision.glb 등)도 코드 조각처럼 다뤄서, 프로젝트에 있으면 누르면 열리게 합니다.
      return out
        .flatMap((x) => {
          if (typeof x !== "string" || !opts.code) return [x];
          const res = [];
          let at = 0;
          for (const m of x.matchAll(/[A-Za-z0-9_][\w./\\:-]*\.(?:glb|gltf|fbx|obj)(?![\w.])/gi)) {
            res.push(x.slice(at, m.index), code(m[0]));
            at = m.index + m[0].length;
          }
          res.push(x.slice(at));
          return res;
        })
        .filter((x) => x !== "");
    });

  const link = (label, href) => {
    const name = label.replace(/[`*]/g, "");
    if (/^https?:\/\//i.test(href)) {
      const [a] = local(href); // 이 PC 주소면 MakerHub 안에서 엽니다
      if (!a?.nodeType) return [outLink(href, name)];
      a.textContent = name;
      return [a];
    }
    if (/^([a-z][a-z\d+.-]+:|#)/i.test(href)) return [name]; // 다른 종류의 주소는 열지 않습니다
    const file = href.replace(/#.*$/, "");
    return file.endsWith(name) ? [code(file)] : [name, " (", code(file), ")"];
  };

  const inline = (s) => {
    const out = [];
    const re = /`([^`\n]+)`|\*\*((?:`[^`\n]*`|[^`\n])+?)\*\*|~~([^~\n]+)~~|\[([^\]\n]+)\]\(([^()\s]+)\)|\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\w*])/g;
    let last = 0;
    for (const m of s.matchAll(re)) {
      if (m[6] != null && /[\w*]/.test(s[m.index - 1] ?? "")) continue; // 2*3*4 같은 글
      if (m.index > last) out.push(...plain(s.slice(last, m.index)));
      if (m[1] != null) out.push(code(m[1]));
      else if (m[2] != null) out.push(h("b", {}, inline(m[2])));
      else if (m[3] != null) out.push(h("s", {}, inline(m[3])));
      else if (m[4] != null) out.push(...link(m[4], m[5]));
      else out.push(h("i", {}, inline(m[6])));
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push(...plain(s.slice(last)));
    return out;
  };

  // 표 한 줄을 칸으로 나눕니다. `코드` 속 |와 \| 는 나누지 않습니다.
  const cells = (row) => {
    const out = [""];
    for (const t of row.trim().replace(/^\|/, "").replace(/\|$/, "").match(/`[^`]*`|\\\||\||[^|`\\]+|./g) ?? []) {
      if (t === "|") out.push("");
      else out[out.length - 1] += t === "\\|" ? "|" : t;
    }
    return out.map((c) => c.trim());
  };

  const blocks = (lines) => {
    const out = [];
    const table = (i) => lines[i].includes("|") && lines[i + 1]?.includes("|") && MD_TABLE_LINE.test(lines[i + 1]);
    const starts = (i) => MD_FENCE.test(lines[i]) || MD_HEAD.test(lines[i]) || MD_HR.test(lines[i]) || MD_LIST.test(lines[i]) || /^\s*>/.test(lines[i]) || table(i);
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      let m;
      if (!l.trim()) i++;
      else if ((m = l.match(MD_FENCE))) {
        // 답이 오는 중이라 아직 닫히지 않은 블록도 끝까지 코드로 봅니다.
        const pad = l.match(/^\s*/)[0].length;
        const buf = [];
        for (i++; i < lines.length && !(lines[i].trim().startsWith(m[1]) && !lines[i].trim().replace(/^[`~]+/, "")); i++) buf.push(lines[i].replace(new RegExp(`^\\s{0,${pad}}`), ""));
        i++;
        out.push(block(m[2].trim(), buf.join("\n")));
      } else if ((m = l.match(MD_HEAD))) {
        out.push(h(`h${Math.min(m[1].length + 2, 6)}`, {}, inline(m[2])));
        i++;
      } else if (MD_HR.test(l)) {
        out.push(h("hr"));
        i++;
      } else if (table(i)) {
        const head = cells(l);
        const rows = [];
        for (i += 2; i < lines.length && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
        out.push(h("div", { class: "md-table" }, h("table", {}, h("tr", {}, head.map((c) => h("th", {}, inline(c)))), rows.map((r) => h("tr", {}, head.map((_, k) => h("td", {}, inline(r[k] ?? ""))))))));
      } else if (/^\s*>/.test(l)) {
        const buf = [];
        for (; i < lines.length && /^\s*>/.test(lines[i]); i++) buf.push(lines[i].replace(/^\s*>\s?/, ""));
        out.push(h("blockquote", {}, blocks(buf)));
      } else if ((m = l.match(MD_LIST))) {
        const base = m[1].length;
        const ordered = /\d/.test(m[2]);
        const list = h(ordered ? "ol" : "ul", ordered && parseInt(m[2]) !== 1 ? { start: parseInt(m[2]) } : {});
        while (i < lines.length && (m = lines[i].match(MD_LIST)) && m[1].length <= base + 1 && /\d/.test(m[2]) === ordered && !MD_HR.test(lines[i])) {
          const pad = m[0].length;
          const buf = [lines[i].slice(pad)];
          // 더 들여 쓴 줄은 이 항목에 딸린 글입니다 (빈 줄이 끼어도).
          for (i++; i < lines.length; i++) {
            if (!lines[i].trim()) {
              let k = i;
              while (k < lines.length && !lines[k].trim()) k++;
              if (k >= lines.length || lines[k].match(/^\s*/)[0].length <= base + 1) break;
              buf.push("");
            } else if (lines[i].match(/^\s*/)[0].length > base + 1 || lines[i].startsWith("\t")) buf.push(lines[i].replace(new RegExp(`^(\\t| {1,${pad}})`), ""));
            else if (!starts(i)) buf.push(lines[i].trim());
            else break;
          }
          buf[0] = buf[0].replace(/^\[([ xX])\] /, (_, x) => (x === " " ? "☐ " : "☑ "));
          list.append(h("li", {}, blocks(buf)));
          let k = i;
          while (k < lines.length && !lines[k].trim()) k++;
          if (k < lines.length && MD_LIST.test(lines[k])) i = k; // 항목 사이 빈 줄
        }
        out.push(list);
      } else {
        const buf = [l.trim()];
        for (i++; i < lines.length && lines[i].trim() && !starts(i); i++) buf.push(lines[i].trim());
        out.push(h("p", {}, inline(buf.join("\n"))));
      }
    }
    return out;
  };
  return blocks(String(text).split(/\r?\n/));
}
