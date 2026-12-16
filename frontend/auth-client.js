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

  window.AuthClient = {
    me: function () {
      return fetch("/api/auth/me", { credentials: "same-origin", signal: AbortSignal.timeout(8000) })
        .then(function (res) { return res.ok ? res.json() : { user: null }; })
        .then(function (data) { return (data && data.user) || null; })
        .catch(function () { return null; });
    },
    logout: function () {
      return fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(function () {});
    },
  };

  window.AuthClient.me().then(render);

  if (logoutBtn) {
    logoutBtn.addEventListener("click", function () {
      logoutBtn.disabled = true;
      window.AuthClient.logout().then(function () { location.reload(); });
    });
  }
})();