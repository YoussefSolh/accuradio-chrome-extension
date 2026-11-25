const LOGIN_URL = 'https://www.accuradio.com/log-in';
const loginButton = document.getElementById('login-button');
const errorMessage = document.getElementById('error-message');

function updateOnlineState() {
  errorMessage.hidden = navigator.onLine;
  loginButton.disabled = !navigator.onLine;
}

let opening = false;

async function openLogin() {
  if (opening) return;
  opening = true;
  try {
    await focusOrCreateLoginTab();
  } finally {
    opening = false;
  }
}

async function focusOrCreateLoginTab() {
  const [existing] = await chrome.tabs.query({ url: 'https://www.accuradio.com/log-in*' });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: LOGIN_URL });
  }
}

loginButton.addEventListener('click', openLogin);
window.addEventListener('online', updateOnlineState);
window.addEventListener('offline', updateOnlineState);
updateOnlineState();
