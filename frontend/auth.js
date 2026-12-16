(function () {
  "use strict";

  function q(id) { return document.getElementById(id); }

  // 登录/验证成功后的回跳地址：仅允许站内相对路径，防止开放重定向
  function nextUrl() {
    var next = new URLSearchParams(location.search).get("next");
    if (next && /^\/(?!\/)/.test(next)) return next;
    return "./index.html";
  }

  var views = { signup: q("view-signup"), verify: q("view-verify"), signin: q("view-signin") };
  var currentEmail = "";
  var resendTimer = null;

  function show(name) {
    Object.keys(views).forEach(function (key) {
      if (views[key]) views[key].hidden = key !== name;
    });
  }

  function setAlert(el, message, kind) {
    if (!el) return;
    el.textContent = message || "";
    el.className = "auth-alert" + (message ? " show" : "") + (kind ? " " + kind : "");
  }

  function detailMessage(data, fallback) {
    if (!data) return fallback;
    var d = data.detail;
    if (typeof d === "string") return d;
    if (d && typeof d === "object" && !Array.isArray(d)) return d.message || fallback;
    if (Array.isArray(d) && d.length && d[0] && d[0].msg) return "输入内容有误，请检查后重试。";
    return fallback;
  }

  async function postJson(url, body) {
    var res;
    try {
      res = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      return { ok: false, status: 0, data: null, message: "网络异常，请稍后重试。" };
    }
    var data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    if (!res.ok) {
      return { ok: false, status: res.status, data: data, message: detailMessage(data, "请求失败（HTTP " + res.status + "）") };
    }
    return { ok: true, status: res.status, data: data || {} };
  }

  function showVerify(email, resendAfter, devCode, note) {
    currentEmail = email;
    q("verify-email-text").textContent = email;
    q("verify-code").value = "";
    setAlert(q("verify-alert"), note || (devCode ? "开发模式：验证码为 " + devCode : ""), devCode || note ? "ok" : "");
    show("verify");
    startCountdown(resendAfter || 60);
    q("verify-code").focus();
  }

  function startCountdown(seconds) {
    var btn = q("resend-btn");
    if (!btn) return;
    if (resendTimer) clearInterval(resendTimer);
    var left = Math.max(1, parseInt(seconds, 10) || 60);
    btn.disabled = true;
    btn.textContent = left + "s 后可重新发送";
    resendTimer = setInterval(function () {
      left -= 1;
      if (left <= 0) {
        clearInterval(resendTimer);
        resendTimer = null;
        btn.disabled = false;
        btn.textContent = "重新发送验证码";
      } else {
        btn.textContent = left + "s 后可重新发送";
      }
    }, 1000);
  }

  /* ---------- 注册 ---------- */
  var formSignup = q("form-signup");
  if (formSignup) {
    formSignup.addEventListener("submit", async function (e) {
      e.preventDefault();
      var alertEl = q("signup-alert");
      var email = q("signup-email").value.trim();
      var password = q("signup-password").value;
      var confirm = q("signup-confirm").value;
      var invite = q("signup-invite").value.trim();
      var agree = q("signup-agree").checked;

      setAlert(alertEl, "");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return setAlert(alertEl, "请输入正确的邮箱地址。", "error");
      }
      if (password.length < 6) {
        return setAlert(alertEl, "密码至少需要 6 位。", "error");
      }
      if (password !== confirm) {
        return setAlert(alertEl, "两次输入的密码不一致。", "error");
      }
      if (!agree) {
        return setAlert(alertEl, "请先勾选同意服务条款与隐私政策。", "error");
      }

      var btn = q("signup-submit");
      btn.disabled = true;
      btn.textContent = "提交中…";
      var result = await postJson("/api/auth/register", {
        email: email,
        password: password,
        invitation_code: invite || null,
        agree_terms: agree,
      });
      btn.disabled = false;
      btn.textContent = "Continue";

      if (!result.ok) {
        return setAlert(alertEl, result.message, "error");
      }
      var data = result.data || {};
      showVerify(data.email || email, data.resend_after || 60, data.dev_code || "", "");
      setAlert(q("verify-alert"), data.dev_code ? "验证码已生成（开发模式）：" + data.dev_code : "验证码已发送，请查收邮箱。", "ok");
    });
  }

  /* ---------- 验证邮箱 ---------- */
  var formVerify = q("form-verify");
  if (formVerify) {
    formVerify.addEventListener("submit", async function (e) {
      e.preventDefault();
      var alertEl = q("verify-alert");
      var code = q("verify-code").value.trim();
      setAlert(alertEl, "");
      if (!/^\d{6}$/.test(code)) {
        return setAlert(alertEl, "请输入 6 位数字验证码。", "error");
      }
      var btn = q("verify-submit");
      btn.disabled = true;
      btn.textContent = "验证中…";
      var result = await postJson("/api/auth/verify-email", { email: currentEmail, code: code });
      btn.disabled = false;
      btn.textContent = "Verify & Create Account";
      if (!result.ok) {
        return setAlert(alertEl, result.message, "error");
      }
      setAlert(alertEl, "验证成功，正在跳转…", "ok");
      setTimeout(function () { location.href = nextUrl(); }, 600);
    });

    var codeInput = q("verify-code");
    if (codeInput) {
      codeInput.addEventListener("input", function () {
        codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
      });
    }
  }

  /* ---------- 重新发送验证码 ---------- */
  var resendBtn = q("resend-btn");
  if (resendBtn) {
    resendBtn.addEventListener("click", async function () {
      if (!currentEmail) return;
      resendBtn.disabled = true;
      var result = await postJson("/api/auth/resend-code", { email: currentEmail });
      if (!result.ok) {
        setAlert(q("verify-alert"), result.message, "error");
        resendBtn.disabled = false;
        return;
      }
      var data = result.data || {};
      setAlert(q("verify-alert"), data.dev_code ? "验证码已重新发送（开发模式）：" + data.dev_code : "验证码已重新发送，请查收邮箱。", "ok");
      startCountdown(data.resend_after || 60);
    });
  }

  /* ---------- 登录 ---------- */
  var formSignin = q("form-signin");
  if (formSignin) {
    formSignin.addEventListener("submit", async function (e) {
      e.preventDefault();
      var alertEl = q("signin-alert");
      var email = q("signin-email").value.trim();
      var password = q("signin-password").value;
      setAlert(alertEl, "");
      if (!email) return setAlert(alertEl, "请输入邮箱。", "error");
      if (!password) return setAlert(alertEl, "请输入密码。", "error");

      var btn = q("signin-submit");
      btn.disabled = true;
      btn.textContent = "登录中…";
      var result = await postJson("/api/auth/login", { email: email, password: password });
      btn.disabled = false;
      btn.textContent = "Sign In";

      if (!result.ok) {
        var d = result.data && result.data.detail;
        if (result.status === 403 && d && typeof d === "object" && d.code === "email_not_verified") {
          showVerify(email, 60, "", d.message || "该邮箱还没有完成验证，请查收验证码或重新发送。");
          return;
        }
        return setAlert(alertEl, result.message, "error");
      }
      setAlert(alertEl, "登录成功，正在跳转…", "ok");
      setTimeout(function () { location.href = nextUrl(); }, 500);
    });
  }

  /* ---------- 视图切换 ---------- */
  document.querySelectorAll("[data-goto]").forEach(function (link) {
    link.addEventListener("click", function (e) {
      e.preventDefault();
      var target = link.getAttribute("data-goto");
      if (target === "signup") {
        setAlert(q("signup-alert"), "");
        show("signup");
      } else if (target === "signin") {
        if (currentEmail) q("signin-email").value = currentEmail;
        setAlert(q("signin-alert"), "");
        show("signin");
      }
    });
  });

  /* ---------- 初始化视图 ---------- */
  var params = new URLSearchParams(location.search);
  var initial = params.get("mode") === "signin" ? "signin" : "signup";
  if (initial === "signin" && params.get("email")) q("signin-email").value = params.get("email");
  show(initial);
})();