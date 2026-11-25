const LOGIN_URL = 'https://www.accuradio.com/log-in';
const loginButton = document.getElementById('login-button');
const errorMessage = document.getElementById('error-message');

function updateOnlineState() {
  errorMessage.hidden = navigator.onLine;
  loginButton.disabled = !navigator.onLine;
}

async function openLogin() {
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
