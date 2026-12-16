(function () {
  "use strict";

  var cfg = Object.assign(
    { name: "Leo", email: "", github: "", apiBase: "" },
    window.SITE_CONFIG || {}
  );
  var apiBase = String(cfg.apiBase || "").replace(/\/+$/, "");

  /* ---------- 站点信息填充 ---------- */
  if (cfg.name) document.title = cfg.name + " · AI 全栈工程师";

  document.querySelectorAll('[data-site="name"]').forEach(function (el) {
    el.textContent = cfg.name;
  });
  document.querySelectorAll('[data-site="email"]').forEach(function (el) {
    if (cfg.email) {
      if (el.tagName === "A") el.href = "mailto:" + cfg.email;
      if (el.classList.contains("btn")) el.textContent = cfg.email;
    }
  });
  document.querySelectorAll('[data-site="github"]').forEach(function (el) {
    if (cfg.github) {
      el.href = cfg.github;
      el.hidden = false;
      el.target = "_blank";
      el.rel = "noopener";
    } else {
      el.hidden = true;
    }
  });

  /* ---------- Demo 对话 ---------- */
  var modelSelect = document.getElementById("model-select");
  var statusEl = document.getElementById("api-status");
  var chatLog = document.getElementById("chat-log");
  var form = document.getElementById("chat-form");
  var input = document.getElementById("chat-input");
  var sendBtn = document.getElementById("chat-send");
  var chips = document.getElementById("chips");
  var demoBar = document.getElementById("demo-bar");
  var loadingEl = document.getElementById("demo-loading");
  var lockedPanel = document.getElementById("demo-locked");
  var lockedText = document.getElementById("demo-locked-text");

  if (!modelSelect || !chatLog || !form) return;

  var history = []; // [{ role: "user" | "assistant", content: string }]
  var busy = false;
  var authorized = false;

  function setStatus(text, state) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.dataset.state = state;
  }

  function addBubble(role, text) {
    var bubble = document.createElement("div");
    bubble.className = "bubble " + role;
    var p = document.createElement("p");
    p.textContent = text;
    bubble.appendChild(p);
    chatLog.appendChild(bubble);
    chatLog.scrollTop = chatLog.scrollHeight;
    return bubble;
  }

  function addMeta(bubble, text) {
    var meta = document.createElement("div");
    meta.className = "bubble-meta";
    meta.textContent = text;
    bubble.appendChild(meta);
  }

  function fillModels(models, selected) {
    modelSelect.innerHTML = "";
    models.forEach(function (id) {
      var opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id;
      if (id === selected) opt.selected = true;
      modelSelect.appendChild(opt);
    });
  }

  async function loadModels() {
    try {
      var res = await fetch(apiBase + "/api/models", { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      var data = await res.json();
      if (!Array.isArray(data.models) || !data.models.length) throw new Error("empty models");
      fillModels(data.models, data.default);
      setStatus("已登录 · API 已连接", "ok");
    } catch (err) {
      fillModels(["gpt-6.3-astra", "gpt-6-luna", "gpt-5.6-luna"], "gpt-6.3-astra");
      setStatus("API 未连接 — 请稍后再试", "down");
    }
  }

  function scrollToBottom() {
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  /* ---------- 登录态控制：未登录隐藏输入区，只展示登录提示 ---------- */
  function setLocked(expired) {
    authorized = false;
    if (loadingEl) loadingEl.hidden = true;
    if (demoBar) demoBar.hidden = true;
    chatLog.hidden = true;
    form.hidden = true;
    if (chips) chips.hidden = true;
    if (lockedPanel) lockedPanel.hidden = false;
    if (expired && lockedText) {
      lockedText.textContent = "登录状态已失效，请重新登录后继续对话。";
    }
  }

  function setUnlocked() {
    authorized = true;
    if (loadingEl) loadingEl.hidden = true;
    if (demoBar) demoBar.hidden = false;
    chatLog.hidden = false;
    form.hidden = false;
    if (chips) chips.hidden = false;
    if (lockedPanel) lockedPanel.hidden = true;
    addBubble(
      "assistant",
      "你好 👋 我是这个站点的在线演示助手，回答由大模型实时生成。可以点下面推荐的问题，或者直接问我。"
    );
    loadModels();
  }

  async function send(text) {
    var content = String(text || "").trim();
    if (!content || busy || !authorized) return;

    busy = true;
    sendBtn.disabled = true;
    input.disabled = true;

    addBubble("user", content);
    history.push({ role: "user", content: content });
    input.value = "";

    var pending = addBubble("assistant", "思考中…");
    pending.classList.add("pending");

    var payload = {
      model: modelSelect.value || null,
      messages: history.slice(-12)
    };

    try {
      var res = await fetch(apiBase + "/api/chat", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(75000)
      });
      if (res.status === 401) {
        // 会话过期或被踢下线：撤回本次输入并回到登录提示
        pending.remove();
        history.pop();
        setLocked(true);
        return;
      }
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        var detail = typeof data.detail === "string" ? data.detail : "请求失败（HTTP " + res.status + "）";
        throw new Error(detail);
      }
      pending.classList.remove("pending");
      pending.querySelector("p").textContent = data.reply || "（空回复）";
      addMeta(pending, data.model + " · " + (data.latency_ms / 1000).toFixed(1) + "s");
      history.push({ role: "assistant", content: data.reply || "" });
      scrollToBottom();
    } catch (err) {
      pending.classList.remove("pending");
      pending.classList.add("error");
      pending.querySelector("p").textContent = "抱歉，" + (err && err.message ? err.message : "请求失败") + "。请稍后再试。";
      history.pop(); // 发送失败时撤回用户消息，方便重发
    } finally {
      busy = false;
      sendBtn.disabled = false;
      input.disabled = false;
      if (authorized) input.focus();
    }
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    send(input.value);
  });

  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(input.value);
    }
  });

  if (chips) {
    chips.addEventListener("click", function (e) {
      var btn = e.target.closest(".chip");
      if (!btn) return;
      send(btn.textContent.trim());
    });
  }

  /* ---------- 启动：先确认登录态，再决定是否展示对话区 ---------- */
  function boot() {
    if (!window.AuthClient || !window.AuthClient.me) {
      setLocked(false);
      return;
    }
    window.AuthClient.me()
      .then(function (user) {
        if (user) setUnlocked();
        else setLocked(false);
      })
      .catch(function () {
        setLocked(false);
      });
  }

  boot();
})();