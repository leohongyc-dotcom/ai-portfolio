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
  var authTabs = q("auth-tabs");
  var currentEmail = "";
  var resendTimer = null;

  function show(name) {
    Object.keys(views).forEach(function (key) {
      if (views[key]) views[key].hidden = key !== name;
    });
    if (authTabs) {
      authTabs.hidden = name === "verify";
      authTabs.querySelectorAll("[data-view]").forEach(function (tab) {
        var active = tab.getAttribute("data-view") === name;
        tab.setAttribute("aria-selected", active ? "true" : "false");
        tab.classList.toggle("active", active);
      });
    }
    var label = name === "signin" ? "登录" : name === "signup" ? "注册" : "邮箱验证";
    document.title = label + " · Leo · 数据平台 / AI 全栈工程师";
  }

  // 在登录 / 注册两种模式间切换，并把当前模式写进地址栏（刷新后仍停留在同一模式）
  function go(name) {
    if (name === "signup") {
      setAlert(q("signup-alert"), "");
    } else if (name === "signin") {
      if (currentEmail) q("signin-email").value = currentEmail;
      setAlert(q("signin-alert"), "");
    }
    show(name);
    try {
      var search = new URLSearchParams(location.search);
      search.set("mode", name);
      history.replaceState(null, "", location.pathname + "?" + search.toString() + location.hash);
    } catch (err) { /* 忽略不支持 History API 的环境 */ }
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

  /* ---------- 密码强度规则（与后端 worker/src/auth.py 的 validate_password 一致） ---------- */
  var PASSWORD_MIN_LENGTH = 10;
  var PASSWORD_MAX_LENGTH = 128;
  var PASSWORD_COMMON = {
    "password": 1, "password1": 1, "password12": 1, "password123": 1, "password1234": 1,
    "password123!": 1, "passw0rd": 1, "p@ssw0rd": 1, "p@ssword1": 1, "p@ssword123": 1,
    "12345678": 1, "123456789": 1, "1234567890": 1, "1234567890!": 1, "87654321": 1,
    "11111111": 1, "00000000": 1, "88888888": 1, "66666666": 1,
    "qwerty123": 1, "qwerty1234": 1, "qwertyuiop": 1, "qwer1234": 1, "1q2w3e4r": 1, "1qaz2wsx": 1,
    "zaq12wsx": 1, "asdf1234": 1, "asdfghjkl": 1, "abc12345": 1, "abc123456": 1, "abcdef123": 1,
    "iloveyou1": 1, "admin123": 1, "admin1234": 1, "admin12345": 1, "welcome1": 1, "welcome123": 1,
    "letmein1": 1, "changeme": 1, "changeme1": 1, "woaini1314": 1, "aa123456": 1, "a12345678": 1,
    "a123456789": 1, "leohongyc": 1, "leohongyc2026": 1, "leo2026": 1, "hongyc2026": 1
  };
  var PASSWORD_SEQUENCES = ["0123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiop", "asdfghjkl", "zxcvbnm"];

  function hasPasswordSequence(pwd) {
    var lowered = pwd.toLowerCase();
    for (var i = 0; i < PASSWORD_SEQUENCES.length; i += 1) {
      var row = PASSWORD_SEQUENCES[i];
      var variants = [row, row.split("").reverse().join("")];
      for (var v = 0; v < variants.length; v += 1) {
        for (var j = 0; j + 4 <= variants[v].length; j += 1) {
          if (lowered.indexOf(variants[v].slice(j, j + 4)) !== -1) return true;
        }
      }
    }
    return false;
  }

  function passwordRuleState(password, email) {
    var pwd = password || "";
    var lower = pwd.toLowerCase();
    var classes = 0;
    if (/[a-z]/.test(pwd)) classes += 1;
    if (/[A-Z]/.test(pwd)) classes += 1;
    if (/[0-9]/.test(pwd)) classes += 1;
    if (/[^\p{L}\p{N}]/u.test(pwd)) classes += 1;
    var local = (email || "").split("@")[0].trim().toLowerCase();
    var weak = lower in PASSWORD_COMMON || (local.length >= 3 && lower.indexOf(local) !== -1) ||
      /(.)\1{3}/.test(pwd) || hasPasswordSequence(pwd);
    return {
      length: pwd.length >= PASSWORD_MIN_LENGTH && pwd.length <= PASSWORD_MAX_LENGTH && !/\s/.test(pwd),
      classes: classes >= 3,
      simple: pwd.length > 0 && !weak,
      weak: weak
    };
  }

  // 与后端 validate_password 相同的规则和提示文案，只返回第一条不满足的原因
  function passwordProblem(password, email) {
    var pwd = password || "";
    if (pwd.length < PASSWORD_MIN_LENGTH) return "密码至少需要 " + PASSWORD_MIN_LENGTH + " 位。";
    if (pwd.length > PASSWORD_MAX_LENGTH) return "密码不能超过 " + PASSWORD_MAX_LENGTH + " 位。";
    if (/\s/.test(pwd)) return "密码不能包含空格。";
    var state = passwordRuleState(pwd, email);
    if (!state.classes) return "密码需包含大写字母、小写字母、数字、特殊符号中的至少三类。";
    var lower = pwd.toLowerCase();
    if (lower in PASSWORD_COMMON) return "该密码过于常见，请换一个更难猜的密码。";
    var local = (email || "").split("@")[0].trim().toLowerCase();
    if (local.length >= 3 && lower.indexOf(local) !== -1) return "密码不能包含邮箱地址中的用户名。";
    if (/(.)\1{3}/.test(pwd)) return "密码不能包含 4 位以上连续重复的字符。";
    if (hasPasswordSequence(pwd)) return "密码不能包含 4 位以上连续顺序的字符（如 1234、abcd）。";
    return "";
  }

  function updatePasswordRules() {
    var list = q("signup-pw-rules");
    var input = q("signup-password");
    if (!list || !input) return;
    var pwd = input.value;
    var email = (q("signup-email") && q("signup-email").value || "").trim();
    var state = passwordRuleState(pwd, email);
    list.querySelectorAll("[data-pw-rule]").forEach(function (li) {
      var key = li.getAttribute("data-pw-rule");
      li.classList.toggle("ok", pwd.length > 0 && !!state[key]);
    });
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
      var pwError = passwordProblem(password, email);
      if (pwError) {
        updatePasswordRules();
        return setAlert(alertEl, pwError, "error");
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

  /* ---------- 眼睛图标：点击显示密码，鼠标移开或焦点离开后自动隐藏 ---------- */
  function setPasswordVisible(btn, show) {
    var input = q(btn.getAttribute("data-pw-toggle"));
    if (!input) return;
    input.type = show ? "text" : "password";
    btn.setAttribute("aria-label", show ? "隐藏密码" : "显示密码");
    btn.title = show ? "隐藏密码" : "显示密码";
    btn.setAttribute("aria-pressed", show ? "true" : "false");
    if (show) {
      input.focus();
      if (input.setSelectionRange) {
        try { input.setSelectionRange(input.value.length, input.value.length); } catch (err) { /* 忽略不支持的类型 */ }
      }
    }
  }

  document.querySelectorAll("[data-pw-toggle]").forEach(function (btn) {
    var input = q(btn.getAttribute("data-pw-toggle"));
    if (!input) return;
    var wrap = btn.closest ? btn.closest(".pw-wrap") : null;
    btn.addEventListener("click", function () {
      setPasswordVisible(btn, input.type === "password");
    });
    if (!wrap) return;
    // 鼠标移出密码框（含眼睛按钮）区域 → 自动恢复隐藏
    wrap.addEventListener("pointerleave", function () {
      if (input.type === "text") setPasswordVisible(btn, false);
    });
    // 键盘操作：焦点离开密码框区域 → 同样隐藏
    wrap.addEventListener("focusout", function (e) {
      if (input.type === "text" && !wrap.contains(e.relatedTarget)) setPasswordVisible(btn, false);
    });
  });

  /* ---------- 视图切换 ---------- */
  // 条款链接在 label 里：点击链接时阻止事件冒泡，避免误勾选/取消「同意」复选框
  document.querySelectorAll(".checkbox-row a").forEach(function (link) {
    link.addEventListener("click", function (e) { e.stopPropagation(); });
  });
  var signupPw = q("signup-password");
  if (signupPw) signupPw.addEventListener("input", updatePasswordRules);
  var signupEmail = q("signup-email");
  if (signupEmail) signupEmail.addEventListener("input", updatePasswordRules);
  if (signupPw) updatePasswordRules();

  if (authTabs) {
    authTabs.querySelectorAll(".auth-tab").forEach(function (tab) {
      tab.addEventListener("click", function () { go(tab.getAttribute("data-view")); });
    });
  }

  document.querySelectorAll("[data-goto]").forEach(function (link) {
    link.addEventListener("click", function (e) {
      e.preventDefault();
      go(link.getAttribute("data-goto"));
    });
  });

  /* ---------- 初始化视图 ---------- */
  // 默认是「登录」；要看注册页用 ?mode=signup（顶部「注册」标签切换）
  var params = new URLSearchParams(location.search);
  var initial = params.get("mode") === "signup" ? "signup" : "signin";
  if (initial === "signin" && params.get("email")) q("signin-email").value = params.get("email");
  show(initial);
})();