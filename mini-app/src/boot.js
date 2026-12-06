const app = document.getElementById("app");
const bootStatus = document.getElementById("boot-status");

if (window.top === window.self) {
  import("./app.js").then(() => {
    app.hidden = false;
  }).catch(() => {
    bootStatus.textContent = "The Mini App couldn’t load. Close it and try again.";
    bootStatus.hidden = false;
  });
} else {
  bootStatus.textContent = "Open Telegram Cleanup directly from your bot’s menu or in your browser.";
  bootStatus.hidden = false;
}
