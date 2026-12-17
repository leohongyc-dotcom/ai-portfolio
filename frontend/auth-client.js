(function () {
  "use strict";

  var cfg = window.SITE_CONFIG || {};

  document.querySelectorAll('[data-site="name"]').forEach(function (el) {
    if (cfg.name) el.textContent = cfg.name;
  });

  var loginEl = document.getElementById("nav-login");
  var userBox = document.getElementById("nav-user");
  var userEmail = document.getElementById("nav-user-email");
  var logoutBtn = document.getElementById("nav-logout");

  function render(user) {
    if (loginEl && userBox) {
      if (user) {
        loginEl.hidden = true;
        userBox.hidden = false;
        if (userEmail) userEmail.textContent = user.display_name || user.email || "";
      } else {
        loginEl.hidden = false;
        userBox.hidden = true;
      }
    }
  }

  var mePromise = null;
  var currentUser = null;

  function fetchMe() {
    if (!mePromise) {
      mePromise = fetch("/api/auth/me", { credentials: "same-origin", signal: AbortSignal.timeout(8000) })
        .then(function (res) { return res.ok ? res.json() : { user: null }; })
        .then(function (data) {
          currentUser = (data && data.user) || null;
          return currentUser;
        })
        .catch(function () {
          currentUser = null;
          return null;
        });
    }
    return mePromise;
  }

  window.AuthClient = {
    me: fetchMe,
    user: function () { return currentUser; },
    logout: function () {
      return fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(function () {});
    },
  };

  fetchMe().then(render).then(function () {
    document.documentElement.classList.remove("auth-pending");
  });

  if (logoutBtn) {
    logoutBtn.addEventListener("click", function () {
      logoutBtn.disabled = true;
      window.AuthClient.logout().then(function () { location.reload(); });
    });
  }
})();