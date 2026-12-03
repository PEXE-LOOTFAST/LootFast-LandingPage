document.documentElement.classList.add('js');

// LootFast API. The only place the backend address is set.
const API_BASE_URL = 'https://lootfast-be.onrender.com/api/v1';

const header = document.querySelector('[data-nav]');
const menu = header?.querySelector('.menu-button');
const navigation = document.querySelector('#navigation');
const navLinks = navigation ? [...navigation.querySelectorAll('a')] : [];

// Mobile menu ---------------------------------------------------------------
function setMenu(open) {
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? 'Đóng menu' : 'Mở menu');
  header.classList.toggle('menu-open', open);
}

if (menu) {
  menu.addEventListener('click', () => setMenu(menu.getAttribute('aria-expanded') !== 'true'));
  navLinks.forEach(link => link.addEventListener('click', () => setMenu(false)));

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      setMenu(false);
      menu.focus();
    }
  });

  document.addEventListener('click', event => {
    if (menu.getAttribute('aria-expanded') === 'true' && !header.contains(event.target)) setMenu(false);
  });

  matchMedia('(min-width: 901px)').addEventListener('change', event => {
    if (event.matches) setMenu(false);
  });
}

// Footer year ----------------------------------------------------------------
const year = document.querySelector('#year');
if (year) year.textContent = new Date().getFullYear();

if ('IntersectionObserver' in window) {
  // Reveal sections once as they enter the viewport.
  const revealObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('visible');
      revealObserver.unobserve(entry.target);
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  document.querySelectorAll('.reveal').forEach(el => revealObserver.observe(el));

  // Give the floating nav a shadow once the page has scrolled.
  if (header) {
    const sentinel = document.createElement('div');
    sentinel.setAttribute('aria-hidden', 'true');
    sentinel.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:8px;pointer-events:none';
    document.body.prepend(sentinel);
    new IntersectionObserver(([entry]) => header.classList.toggle('is-scrolled', !entry.isIntersecting)).observe(sentinel);
  }

  // Highlight the section currently being read, in the nav and in a page's table of contents.
  const tocLinks = [...document.querySelectorAll('[data-toc] a')];
  const sectionLinks = [...navLinks, ...tocLinks]
    .filter(link => link.hash && link.pathname === location.pathname && !link.classList.contains('button'));
  const sections = [...new Set(sectionLinks.map(link => document.querySelector(link.hash)).filter(Boolean))];
  const activeObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      sectionLinks.forEach(link => {
        if (link.hash === `#${entry.target.id}`) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  sections.forEach(section => activeObserver.observe(section));
} else {
  document.querySelectorAll('.reveal').forEach(el => el.classList.add('visible'));
}

// Account deletion request (/delete-account) ----------------------------------

class RequestError extends Error {
  constructor(status, code) {
    super(`HTTP ${status}${code ? ` ${code}` : ''}`);
    this.status = status;
    this.code = code;
  }
}

async function postJson(path, body, signal) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal,
    cache: 'no-store',
    credentials: 'omit',
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new RequestError(response.status, payload?.error?.code);
  return payload?.data ?? null;
}

const deletionRoot = document.querySelector('[data-deletion]');
if (deletionRoot) initAccountDeletion(deletionRoot);

function initAccountDeletion(root) {
  // The Render server sleeps when idle and can take about 2 minutes to start.
  const REQUEST_TIMEOUT_MS = 150_000;
  const WAKE_HINT_AFTER_MS = 3_000;
  const RESEND_COOLDOWN_MS = 60_000;
  const SUPPORT_EMAIL = 'support@lootfast.id.vn';

  const steps = {
    email: root.querySelector('[data-step="email"]'),
    confirm: root.querySelector('[data-step="confirm"]'),
    done: root.querySelector('[data-step="done"]'),
  };
  const dots = [...root.querySelectorAll('[data-step-dot]')];
  const emailInput = steps.email.elements.email;
  const otpInput = steps.confirm.elements.otp;
  const reasonInput = steps.confirm.elements.reason;
  const ackInput = steps.confirm.elements.ack;
  const resendButton = root.querySelector('[data-resend]');
  const changeEmailButton = root.querySelector('[data-change-email]');
  const status = root.querySelector('[data-status]');
  const statusSpinner = status.querySelector('[data-status-spinner]');
  const statusIcon = status.querySelector('[data-status-icon]');
  const statusTitle = status.querySelector('[data-status-title]');
  const statusDetail = status.querySelector('[data-status-detail]');
  const retryButton = status.querySelector('[data-retry]');
  const live = root.querySelector('[data-live]');

  let email = '';
  let busy = false;
  let retry = null;
  let resendAvailableAt = 0;
  let resendTimer = 0;
  // A confirm request that timed out may still have reached the server and used up the code.
  let confirmMayHaveLanded = false;

  // Start waking the server while the visitor reads and types. The response is not needed.
  fetch(new URL('/actuator/health', API_BASE_URL), { mode: 'no-cors', cache: 'no-store' }).catch(() => {});

  // Status and announcements --------------------------------------------------
  function announce(text) {
    live.textContent = '';
    setTimeout(() => { live.textContent = text; }, 60);
  }

  function setStatus({ tone = '', title, detail = '', spinner = false, icon = 'i-alert', canRetry = false }) {
    status.hidden = false;
    if (tone) status.dataset.tone = tone;
    else delete status.dataset.tone;
    statusSpinner.hidden = !spinner;
    statusIcon.toggleAttribute('hidden', spinner); // SVG elements have no .hidden property
    statusIcon.firstElementChild.setAttribute('href', `#${icon}`);
    statusTitle.textContent = title;
    statusDetail.textContent = detail;
    statusDetail.hidden = !detail;
    retryButton.hidden = !canRetry;
  }

  function showConnecting(elapsedMs) {
    const seconds = Math.round(elapsedMs / 1000);
    setStatus({
      title: 'Đang kết nối máy chủ…',
      detail: elapsedMs < WAKE_HINT_AFTER_MS ? '' : `Máy chủ có thể mất khoảng 2 phút để khởi động. Vui lòng giữ trang này mở (${seconds} giây).`,
      spinner: true,
    });
  }

  function showError(title, detail, canRetry) {
    setStatus({ tone: 'error', title, detail, canRetry });
    announce(`${title} ${detail}`);
  }

  function showInfo(title, detail, icon = 'i-check') {
    setStatus({ tone: 'info', title, detail, icon });
    announce(`${title} ${detail}`);
  }

  function hideStatus() {
    status.hidden = true;
  }

  // Field errors ---------------------------------------------------------------
  function setFieldError(input, message) {
    const error = root.querySelector(`#${input.id}-error`);
    input.setAttribute('aria-invalid', 'true');
    error.textContent = message;
    error.hidden = false;
    return input;
  }

  function clearFieldError(input) {
    const error = root.querySelector(`#${input.id}-error`);
    input.removeAttribute('aria-invalid');
    error.hidden = true;
    error.textContent = '';
  }

  [emailInput, otpInput, ackInput].forEach(input => {
    input.addEventListener(input.type === 'checkbox' ? 'change' : 'input', () => clearFieldError(input));
  });

  const reasonCount = root.querySelector('[data-reason-count]');
  reasonInput.addEventListener('input', () => { reasonCount.textContent = reasonInput.value.length; });

  // Steps ----------------------------------------------------------------------
  function showStep(name) {
    Object.entries(steps).forEach(([key, element]) => { element.hidden = key !== name; });
    const order = ['email', 'confirm', 'done'];
    dots.forEach(dot => {
      const position = order.indexOf(dot.dataset.stepDot);
      const current = order.indexOf(name);
      dot.classList.toggle('is-done', position < current);
      if (position === current) dot.setAttribute('aria-current', 'step');
      else dot.removeAttribute('aria-current');
    });
    hideStatus();

    if (name === 'email') {
      emailInput.focus();
    } else if (name === 'confirm') {
      root.querySelector('[data-email-echo]').textContent = email;
      otpInput.value = '';
      clearFieldError(otpInput);
      confirmMayHaveLanded = false;
      otpInput.focus();
      announce('Nếu email có tài khoản LootFast, mã xác nhận đã được gửi. Nhập mã để tiếp tục.');
    } else {
      steps.done.querySelector('h2').focus();
      root.scrollIntoView({ block: 'start' });
    }
  }

  function updateResendButton() {
    const left = Math.ceil((resendAvailableAt - Date.now()) / 1000);
    resendButton.textContent = left > 0 ? `Gửi lại mã (${left} giây)` : 'Gửi lại mã';
    resendButton.disabled = busy || left > 0;
    if (left <= 0) clearInterval(resendTimer);
  }

  function startResendCooldown() {
    resendAvailableAt = Date.now() + RESEND_COOLDOWN_MS;
    clearInterval(resendTimer);
    resendTimer = setInterval(updateResendButton, 1000);
    updateResendButton();
  }

  function setBusy(on) {
    busy = on;
    root.querySelectorAll('button[type="submit"]').forEach(button => {
      button.disabled = on;
      button.setAttribute('aria-busy', String(on));
    });
    changeEmailButton.disabled = on;
    retryButton.disabled = on;
    updateResendButton();
  }

  // Requests ---------------------------------------------------------------------
  // Runs one request at a time; extra clicks and Enter presses while it runs are ignored.
  async function send(request, { onSuccess, onError, retryWith }) {
    if (busy) return;
    retry = retryWith;
    setBusy(true);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const startedAt = Date.now();
    showConnecting(0);
    announce('Đang kết nối máy chủ…');
    const ticker = setInterval(() => showConnecting(Date.now() - startedAt), 1000);

    try {
      const data = await request(controller.signal);
      clearInterval(ticker);
      hideStatus();
      setBusy(false);
      onSuccess(data);
    } catch (error) {
      clearInterval(ticker);
      setBusy(false);
      if (controller.signal.aborted) {
        onError?.(error, 'timeout');
        showError('Máy chủ chưa phản hồi sau 150 giây.', 'Máy chủ có thể vẫn đang khởi động. Hãy thử lại.', true);
      } else if (!(error instanceof RequestError)) {
        onError?.(error, 'network');
        showError('Không kết nối được máy chủ.', 'Kiểm tra kết nối mạng rồi thử lại.', true);
      } else if (!onError?.(error, 'http')) {
        if (error.status === 429) showError('Bạn thao tác hơi nhanh.', 'Chờ khoảng một phút rồi thử lại.', true);
        else showError('Máy chủ đang gặp sự cố.', `Vui lòng thử lại sau ít phút (mã lỗi ${error.status}).`, true);
      }
    } finally {
      clearTimeout(timeout);
      clearInterval(ticker);
    }
  }

  retryButton.addEventListener('click', () => retry?.());

  function submit(form) {
    if (form.requestSubmit) form.requestSubmit();
    else form.dispatchEvent(new Event('submit', { cancelable: true }));
  }

  // Step 1: email → one-time code. The server answers the same way whether or not the email
  // has an account, so the page never reveals that either.
  steps.email.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const value = emailInput.value.trim();
    emailInput.value = value;
    if (!value || !emailInput.checkValidity()) {
      setFieldError(emailInput, 'Nhập email hợp lệ, ví dụ ban@example.com.').focus();
      return;
    }
    clearFieldError(emailInput);

    send(signal => postJson('/public/account-deletion/otp', { email: value }, signal), {
      retryWith: () => submit(steps.email),
      onSuccess: () => {
        email = value;
        startResendCooldown();
        showStep('confirm');
      },
      onError: (error, kind) => {
        if (kind !== 'http' || error.status !== 400) return false;
        hideStatus();
        setFieldError(emailInput, 'Email chưa đúng định dạng. Kiểm tra lại rồi gửi.').focus();
        return true;
      },
    });
  });

  resendButton.addEventListener('click', () => {
    if (busy || Date.now() < resendAvailableAt) return;
    send(signal => postJson('/public/account-deletion/otp', { email }, signal), {
      retryWith: () => resendButton.click(),
      onSuccess: () => {
        startResendCooldown();
        otpInput.value = '';
        clearFieldError(otpInput);
        otpInput.focus();
        showInfo('Đã gửi lại.', 'Nếu email có tài khoản LootFast, mã mới đã được gửi. Hãy dùng mã mới nhất.');
      },
    });
  });

  changeEmailButton.addEventListener('click', () => {
    if (!busy) showStep('email');
  });

  // Step 2: code + optional reason → deletion request.
  steps.confirm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const otp = otpInput.value.replace(/\s+/g, '');
    otpInput.value = otp;
    const reason = reasonInput.value.trim();

    const invalid = [];
    if (!otp) invalid.push(setFieldError(otpInput, 'Nhập mã xác nhận trong email.'));
    else clearFieldError(otpInput);
    if (!ackInput.checked) invalid.push(setFieldError(ackInput, 'Đánh dấu ô này để xác nhận bạn muốn xóa tài khoản.'));
    else clearFieldError(ackInput);
    if (invalid.length) {
      invalid[0].focus();
      return;
    }

    const body = reason ? { email, otp, reason } : { email, otp };
    send(signal => postJson('/public/account-deletion/requests', body, signal), {
      retryWith: () => submit(steps.confirm),
      onSuccess: data => {
        const due = root.querySelector('[data-due]');
        const dueAt = data?.dueAt ? new Date(data.dueAt) : null;
        due.textContent = dueAt && !Number.isNaN(dueAt.getTime())
          ? `trước ngày ${new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(dueAt)}`
          : 'trong vòng 30 ngày';
        clearInterval(resendTimer);
        showStep('done');
        announce(`Đã nhận yêu cầu xóa tài khoản. Hạn xử lý ${due.textContent}.`);
      },
      onError: (error, kind) => {
        if (kind !== 'http') {
          confirmMayHaveLanded = true;
          return false;
        }
        if (error.code === 'OTP_INVALID') {
          setFieldError(otpInput, 'Mã không đúng hoặc đã hết hạn. Kiểm tra lại mã trong email, hoặc bấm “Gửi lại mã”.');
          if (confirmMayHaveLanded) {
            showInfo('Yêu cầu trước có thể đã được ghi nhận.', 'Lần gửi trước bị gián đoạn nên mã có thể đã được dùng. Hãy xem email xác nhận trước khi gửi lại.', 'i-info');
          } else {
            hideStatus();
            announce('Mã không đúng hoặc đã hết hạn.');
          }
          otpInput.select();
          otpInput.focus();
          return true;
        }
        if (error.status === 403) {
          showError('Tài khoản này không tự gửi yêu cầu xóa được.', `Vui lòng liên hệ ${SUPPORT_EMAIL} để được hỗ trợ.`, false);
          return true;
        }
        if (error.status === 400) {
          showError('Thông tin chưa hợp lệ.', 'Kiểm tra lại mã xác nhận và lý do (tối đa 500 ký tự) rồi gửi lại.', false);
          return true;
        }
        return false;
      },
    });
  });
}
