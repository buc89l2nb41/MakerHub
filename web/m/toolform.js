// 플러그인 도구를 직접 실행하는 화면 조각. PC 화면(web/)과 휴대폰 화면(web/m/)이 같이 씁니다.
// 도구가 알려 주는 입력 스키마(JSON Schema)로 입력 칸을 만들고, 실행 → 진행 → 결과(그림·파일)를 보여 줍니다.
(function () {
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : String(kid));
    return e;
  };
  async function call(path, body) {
    const res = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { status: res.status });
    return data;
  }

  // 스키마 한 칸의 종류
  function kindOf(s) {
    if (!s || typeof s !== "object") return "json";
    if (Array.isArray(s.enum)) return "enum";
    const types = Array.isArray(s.type) ? s.type.filter((x) => x !== "null") : [s.type];
    const anyOf = (s.anyOf ?? s.oneOf ?? []).filter((x) => x.type !== "null");
    if (!s.type && anyOf.length === 1) return kindOf(anyOf[0]);
    if (anyOf.length && anyOf.every((x) => x.const !== undefined)) return "enum";
    const t = types[0];
    if (t === "string") return "string";
    if (t === "number" || t === "integer") return t;
    if (t === "boolean") return "boolean";
    if (t === "array" && s.items && ["string", "number", "integer"].includes(s.items.type) && !s.items.enum) return "list";
    return "json";
  }
  const enumValues = (s) => (Array.isArray(s.enum) ? s.enum : (s.anyOf ?? s.oneOf ?? []).filter((x) => x.const !== undefined).map((x) => x.const));

  // 입력 칸 만들기. read()는 입력값(빈 칸은 뺌)을 돌려주고, 잘못 넣었으면 오류를 던집니다.
  function buildForm(schema, initial = {}) {
    const props = schema?.properties ?? {};
    const required = new Set(schema?.required ?? []);
    const fields = [];
    const box = el("div", { class: "tf-form" });
    for (const [name, s] of Object.entries(props)) {
      const kind = kindOf(s);
      const init = initial?.[name];
      let input;
      if (kind === "enum") {
        input = el("select", {}, required.has(name) ? null : el("option", { value: "" }, "(비움)"), enumValues(s).map((v) => el("option", { value: JSON.stringify(v) }, String(v))));
        if (init !== undefined) input.value = JSON.stringify(init);
      } else if (kind === "boolean") {
        input = el("select", {}, required.has(name) ? null : el("option", { value: "" }, "(비움)"), el("option", { value: "true" }, "예"), el("option", { value: "false" }, "아니요"));
        if (init !== undefined) input.value = String(init);
      } else if (kind === "number" || kind === "integer") {
        input = el("input", { type: "number", inputmode: "decimal", step: kind === "integer" ? "1" : "any", min: s.minimum ?? null, max: s.maximum ?? null });
        if (init !== undefined) input.value = String(init);
      } else if (kind === "string") {
        const long = (s.maxLength ?? 0) > 200 || /prompt|text|desc|json|note|graph/i.test(name);
        input = long ? el("textarea", { rows: 3 }) : el("input", { type: "text", maxlength: s.maxLength ?? null });
        if (init !== undefined) input.value = String(init);
      } else if (kind === "list") {
        input = el("input", { type: "text", placeholder: "쉼표로 나눠 적기" });
        if (Array.isArray(init)) input.value = init.join(", ");
      } else {
        input = el("textarea", { rows: 4, class: "tf-json", spellcheck: "false", placeholder: "JSON" });
        if (init !== undefined) input.value = JSON.stringify(init, null, 2);
      }
      const label = el("label", { class: "tf-field" }, el("span", { class: "tf-name" }, s.title ?? name, required.has(name) ? el("b", { class: "tf-req" }, " *") : null), input, s.description ? el("small", { class: "tf-desc" }, s.description) : null);
      box.append(label);
      fields.push({ name, s, kind, input, required: required.has(name) });
    }
    if (!fields.length) box.append(el("p", { class: "tf-desc" }, "입력이 없는 도구입니다."));
    function read() {
      const out = {};
      for (const f of fields) {
        const v = f.input.value;
        if (v === "" || v == null) {
          if (f.required) throw new Error(`${f.s.title ?? f.name} 칸을 채워 주세요.`);
          continue;
        }
        if (f.kind === "enum") out[f.name] = JSON.parse(v);
        else if (f.kind === "boolean") out[f.name] = v === "true";
        else if (f.kind === "number" || f.kind === "integer") {
          const n = Number(v);
          if (!Number.isFinite(n) || (f.kind === "integer" && !Number.isInteger(n))) throw new Error(`${f.name}: 숫자를 넣어 주세요.`);
          out[f.name] = n;
        } else if (f.kind === "string") out[f.name] = v;
        else if (f.kind === "list") out[f.name] = v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => (f.s.items.type === "string" ? x : Number(x)));
        else {
          try {
            out[f.name] = JSON.parse(v);
          } catch {
            throw new Error(`${f.name}: JSON 모양이 아닙니다.`);
          }
        }
      }
      return out;
    }
    return { el: box, read };
  }

  const put = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
  const fmtSize = (n) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

  // 도구 하나의 실행 화면. opts: { plugin(도구 목록의 항목), tool(도구 정의), onImport?(job) }
  function runPanel({ plugin, tool, onImport }) {
    const action = plugin.actions?.[tool.name] ?? {};
    const paid = Boolean(action.paid);
    const form = buildForm(tool.inputSchema, action.test?.arguments ?? {});
    const status = el("div", { class: "tf-status" });
    const results = el("div", { class: "tf-results" });
    const runBtn = el("button", { class: "primary" }, paid ? "승인하고 실행 (유료)" : "실행");
    const cancelBtn = el("button", { hidden: true }, "취소");
    let current = null;
    let timer = null;
    const base = `/api/tools/${plugin.id}`;
    const fileUrl = (job, name) => `${base}/jobs/${job.id}/file?name=${encodeURIComponent(name)}`;

    function show(job) {
      const pct = job.total ? Math.round((100 * (job.progress ?? 0)) / job.total) : null;
      const label = { running: "실행 중", done: "끝남", failed: "실패", cancelled: "취소됨" }[job.state] ?? job.state;
      put(
        status,
        el("div", { class: `tf-state ${job.state}` }, el("b", {}, label), " ", job.message ?? ""),
        job.state === "running" ? el("div", { class: "tf-bar" }, el("span", { style: `width:${pct ?? 15}%` + (pct == null ? ";animation:tf-slide 1.2s infinite linear" : "") })) : null,
      );
      cancelBtn.hidden = job.state !== "running";
      runBtn.disabled = job.state === "running";
      if (job.state === "running") return results.replaceChildren();
      const files = job.files ?? [];
      put(
        results,
        ...files.filter((f) => f.type.startsWith("image/")).map((f) => el("a", { href: fileUrl(job, f.name), target: "_blank", rel: "noopener", class: "tf-img" }, el("img", { src: fileUrl(job, f.name), alt: f.name, loading: "lazy" }), el("small", {}, f.name))),
        ...files.filter((f) => f.type.startsWith("video/")).map((f) => el("video", { src: fileUrl(job, f.name), controls: true, class: "tf-video" })),
        files.length ? el("ul", { class: "tf-files" }, files.map((f) => el("li", {}, el("a", { href: fileUrl(job, f.name), target: "_blank", rel: "noopener" }, f.name), ` · ${fmtSize(f.size)}`))) : null,
        job.state === "done" && files.length && onImport ? el("button", { onclick: () => onImport(job) }, "프로젝트로 가져오기") : null,
      );
    }

    async function poll() {
      clearTimeout(timer);
      if (!current) return;
      try {
        const job = await call(`${base}/jobs/${current}`);
        show(job);
        if (job.state === "running") timer = setTimeout(poll, 800);
      } catch (e) {
        status.replaceChildren(el("div", { class: "tf-state failed" }, e.message));
      }
    }

    runBtn.onclick = async () => {
      let args;
      try {
        args = form.read();
      } catch (e) {
        status.replaceChildren(el("div", { class: "tf-state failed" }, e.message));
        return;
      }
      if (paid) {
        const cost = action.costHint?.note ? `\n예상 비용: ${action.costHint.note}${action.costHint.source ? ` (출처: ${action.costHint.source})` : ""}` : "\n예상 비용: 설명 파일에 적혀 있지 않습니다.";
        if (!confirm(`${tool.title ?? tool.name}은(는) 돈이 드는 도구입니다.${cost}\n\n입력:\n${JSON.stringify(args, null, 2).slice(0, 800)}\n\n이 입력으로 한 번 실행할까요?`)) return;
      }
      let confirmed = false;
      if (plugin.external && !paid) {
        if (!confirm("외부 프로그램의 도구라 비용과 영향을 알 수 없습니다. 실행할까요?")) return;
        confirmed = true;
      }
      try {
        const job = await call(`${base}/run`, { tool: tool.name, arguments: args, paidApproved: paid, confirmed });
        current = job.id;
        show(job);
        poll();
      } catch (e) {
        status.replaceChildren(el("div", { class: "tf-state failed" }, e.message));
      }
    };
    cancelBtn.onclick = async () => {
      if (!current) return;
      try {
        show(await call(`${base}/jobs/${current}/cancel`, {}));
        poll();
      } catch (e) {
        status.replaceChildren(el("div", { class: "tf-state failed" }, e.message));
      }
    };

    // 이 도구의 마지막 작업을 보여 줍니다 (다른 화면이나 휴대폰에서 돌린 것도)
    call(`${base}/jobs`)
      .then(({ jobs }) => {
        const last = jobs.find((j) => j.tool === tool.name);
        if (last && !current) {
          current = last.id;
          show(last);
          if (last.state === "running") poll();
        }
      })
      .catch(() => {});

    return el(
      "div",
      { class: "tf-panel" },
      form.el,
      el("div", { class: "tf-actions" }, runBtn, cancelBtn, paid ? el("small", { class: "tf-desc" }, action.costHint?.note ? `유료 · ${action.costHint.note}` : "유료") : null),
      status,
      results,
    );
  }

  window.ToolForm = { buildForm, runPanel };
})();
