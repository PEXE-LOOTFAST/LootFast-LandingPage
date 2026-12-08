// Premium upgrade (/upgrade) ------------------------------------------------------
// Sign in → pick a published plan → create an order → pay on VNPAY. VNPAY sends the browser to the
// backend, which redirects back here with ?orderId=… (VNPAY_FE_RESULT_URL). The page never marks an
// order as paid itself: it only reads the order the backend confirmed through VNPAY's IPN.
// API_BASE_URL comes from app.js, which loads first.

(() => {
  const root = document.querySelector('[data-upgrade]');
  if (!root) return;

  // The Render server sleeps when idle and can take about 2 minutes to start.
  const REQUEST_TIMEOUT_MS = 150_000;
  const WAKE_HINT_AFTER_MS = 3_000;
  // VNPAY's IPN usually lands within seconds of the browser coming back.
  const RESULT_POLL_MS = 3_000;
  const RESULT_POLL_ATTEMPTS = 20;
  const SUPPORT_EMAIL = 'support@lootfast.id.vn';
  const SESSION_KEY = 'lootfast.upgrade.session';
  const ORDER_KEYS_KEY = 'lootfast.upgrade.orderKeys';

  const AUDIENCES = {
    BUYER: { role: 'BUYER', title: 'Premium cho người mua' },
    MERCHANT: { role: 'MERCHANT', title: 'Người bán Cao cấp' },
  };
  const BENEFIT_LABELS = {
    BUYER_SAVED_FILTERS: 'Lưu bộ lọc tìm kiếm và nhận thông báo khi có deal hợp',
    MERCHANT_ADVANCED_REPORTS: 'Báo cáo bán hàng nâng cao cho quán',
  };

  const steps = {
    signin: root.querySelector('[data-step="signin"]'),
    plans: root.querySelector('[data-step="plans"]'),
    result: root.querySelector('[data-step="result"]'),
  };
  const dots = [...root.querySelectorAll('[data-step-dot]')];
  const emailInput = steps.signin.elements.email;
  const passwordInput = steps.signin.elements.password;
  const planList = root.querySelector('[data-plan-list]');
  const status = root.querySelector('[data-status]');
  const statusSpinner = status.querySelector('[data-status-spinner]');
  const statusIcon = status.querySelector('[data-status-icon]');
  const statusTitle = status.querySelector('[data-status-title]');
  const statusDetail = status.querySelector('[data-status-detail]');
  const retryButton = status.querySelector('[data-retry]');
  const live = root.querySelector('[data-live]');
  const result = {
    icon: root.querySelector('[data-result-icon]'),
    title: root.querySelector('[data-result-title]'),
    due: root.querySelector('[data-result-due]'),
    until: root.querySelector('[data-result-until]'),
    detail: root.querySelector('[data-result-detail]'),
    refresh: root.querySelector('[data-result-refresh]'),
    back: root.querySelector('[data-result-back]'),
  };

  let busy = false;
  let retry = null;
  let pollTimer = 0;
  // Order id VNPAY sent the browser back with, waiting for a sign-in if the session was lost.
  let pendingResultOrderId = null;

  // Start waking the server while the visitor reads and types. The response is not needed.
  fetch(new URL('/actuator/health', API_BASE_URL), { mode: 'no-cors', cache: 'no-store' }).catch(() => {});

  // Storage ------------------------------------------------------------------------
  // sessionStorage survives the round trip to VNPAY in the same tab and is gone when it closes.
  function readStore(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? 'null');
    } catch {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      if (value == null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Private mode or blocked storage: the page still works until it is reloaded.
    }
  }

  let session = readStore(SESSION_KEY);
  if (!session?.accessToken || !(session.expiresAt > Date.now())) session = null;

  function saveSession(data) {
    session = {
      accessToken: data.accessToken,
      // Leave a minute of margin so a request never goes out with a token about to expire.
      expiresAt: Date.now() + Math.max(0, (Number(data.expiresIn) || 0) - 60) * 1000,
      email: data.email,
      roles: Array.isArray(data.roles) && data.roles.length ? data.roles : [data.role].filter(Boolean),
    };
    writeStore(SESSION_KEY, session);
  }

  function clearSession() {
    session = null;
    writeStore(SESSION_KEY, null);
  }

  // One Idempotency-Key per plan revision, so a retried "Pay" never creates a second order.
  function orderKeyFor(planId) {
    const keys = readStore(ORDER_KEYS_KEY) ?? {};
    if (!keys[planId]) {
      keys[planId] = crypto.randomUUID();
      writeStore(ORDER_KEYS_KEY, keys);
    }
    return keys[planId];
  }

  function forgetOrderKey(planId) {
    const keys = readStore(ORDER_KEYS_KEY) ?? {};
    delete keys[planId];
    writeStore(ORDER_KEYS_KEY, keys);
  }

  // Requests -------------------------------------------------------------------------
  class RequestError extends Error {
    constructor(status, code) {
      super(`HTTP ${status}${code ? ` ${code}` : ''}`);
      this.status = status;
      this.code = code;
    }
  }

  async function api(path, { method = 'GET', body, auth = false, headers = {}, signal } = {}) {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(auth && session ? { Authorization: `Bearer ${session.accessToken}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
      cache: 'no-store',
      credentials: 'omit',
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new RequestError(response.status, payload?.error?.code);
    return payload?.data ?? null;
  }

  // Status and announcements -----------------------------------------------------------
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

  function showConnecting(elapsedMs, title = 'Đang kết nối máy chủ…') {
    const seconds = Math.round(elapsedMs / 1000);
    setStatus({
      title,
      detail: elapsedMs < WAKE_HINT_AFTER_MS ? '' : `Máy chủ có thể mất khoảng 2 phút để khởi động. Vui lòng giữ trang này mở (${seconds} giây).`,
      spinner: true,
    });
  }

  function showError(title, detail, canRetry) {
    setStatus({ tone: 'error', title, detail, canRetry });
    announce(`${title} ${detail}`);
  }

  function hideStatus() {
    status.hidden = true;
  }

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

  [emailInput, passwordInput].forEach(input => input.addEventListener('input', () => clearFieldError(input)));

  function setBusy(on) {
    busy = on;
    root.querySelectorAll('button').forEach(button => {
      if (button === retryButton) return;
      button.disabled = on;
      if (button.type === 'submit' || button.dataset.pay !== undefined) button.setAttribute('aria-busy', String(on));
    });
    retryButton.disabled = on;
  }

  // Runs one request at a time; extra clicks while it runs are ignored.
  async function send(request, { onSuccess, onError, retryWith, label }) {
    if (busy) return;
    retry = retryWith;
    setBusy(true);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const startedAt = Date.now();
    showConnecting(0, label);
    announce(label ?? 'Đang kết nối máy chủ…');
    const ticker = setInterval(() => showConnecting(Date.now() - startedAt, label), 1000);

    try {
      const data = await request(controller.signal);
      clearInterval(ticker);
      hideStatus();
      setBusy(false);
      await onSuccess(data);
    } catch (error) {
      clearInterval(ticker);
      setBusy(false);
      if (controller.signal.aborted) {
        showError('Máy chủ chưa phản hồi sau 150 giây.', 'Máy chủ có thể vẫn đang khởi động. Hãy thử lại.', true);
      } else if (!(error instanceof RequestError)) {
        showError('Không kết nối được máy chủ.', 'Kiểm tra kết nối mạng rồi thử lại.', true);
      } else if (error.status === 401 && session) {
        signOut('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
      } else if (!onError?.(error)) {
        if (error.status === 429) showError('Bạn thao tác hơi nhanh.', 'Chờ khoảng một phút rồi thử lại.', true);
        else showError('Máy chủ đang gặp sự cố.', `Vui lòng thử lại sau ít phút (mã lỗi ${error.status}).`, true);
      }
    } finally {
      clearTimeout(timeout);
      clearInterval(ticker);
    }
  }

  retryButton.addEventListener('click', () => retry?.());

  // Steps --------------------------------------------------------------------------------
  function showStep(name) {
    Object.entries(steps).forEach(([key, element]) => { element.hidden = key !== name; });
    const order = ['signin', 'plans', 'result'];
    dots.forEach(dot => {
      const position = order.indexOf(dot.dataset.stepDot);
      const current = order.indexOf(name);
      dot.classList.toggle('is-done', position < current);
      if (position === current) dot.setAttribute('aria-current', 'step');
      else dot.removeAttribute('aria-current');
    });
    hideStatus();
    if (name !== 'result') clearTimeout(pollTimer);
  }

  function signOut(message) {
    clearSession();
    showStep('signin');
    passwordInput.value = '';
    emailInput.focus();
    if (message) {
      setStatus({ tone: 'info', title: message, icon: 'i-info' });
      announce(message);
    }
  }

  root.querySelector('[data-signout]').addEventListener('click', () => signOut());

  // Formatting ---------------------------------------------------------------------------
  const money = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 });
  const dateFormat = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });

  function formatDate(value) {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? dateFormat.format(date) : null;
  }

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    Object.entries(props).forEach(([key, value]) => {
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else node.setAttribute(key, value);
    });
    children.filter(Boolean).forEach(child => node.append(child));
    return node;
  }

  // Step 1: sign in --------------------------------------------------------------------------
  function submit(form) {
    if (form.requestSubmit) form.requestSubmit();
    else form.dispatchEvent(new Event('submit', { cancelable: true }));
  }

  steps.signin.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const email = emailInput.value.trim();
    emailInput.value = email;
    const password = passwordInput.value;

    const invalid = [];
    if (!email || !emailInput.checkValidity()) invalid.push(setFieldError(emailInput, 'Nhập email hợp lệ, ví dụ ban@example.com.'));
    else clearFieldError(emailInput);
    if (!password) invalid.push(setFieldError(passwordInput, 'Nhập mật khẩu.'));
    else clearFieldError(passwordInput);
    if (invalid.length) {
      invalid[0].focus();
      return;
    }

    send(signal => api('/auth/signin', { method: 'POST', body: { email, password }, signal }), {
      label: 'Đang đăng nhập…',
      retryWith: () => submit(steps.signin),
      onSuccess: async data => {
        if (data?.passwordChangeRequired) {
          showError('Tài khoản cần đổi mật khẩu trước.', 'Đăng nhập ứng dụng LootFast để đổi mật khẩu tạm, rồi quay lại trang này.', false);
          return;
        }
        saveSession(data);
        passwordInput.value = '';
        if (pendingResultOrderId) await showResult(pendingResultOrderId);
        else await loadPlans();
      },
      onError: error => {
        const messages = {
          INVALID_CREDENTIALS: ['Email hoặc mật khẩu chưa đúng.', 'Nếu bạn chỉ đăng nhập ứng dụng bằng Google, hãy đặt mật khẩu qua “Quên mật khẩu” trong ứng dụng.'],
          ACCOUNT_NOT_VERIFIED: ['Tài khoản chưa xác minh email.', 'Mở ứng dụng LootFast để xác minh email trước.'],
          ACCOUNT_LOCKED: ['Tài khoản đang bị khóa.', `Liên hệ ${SUPPORT_EMAIL} để được hỗ trợ.`],
          TEMPORARY_PASSWORD_EXPIRED: ['Mật khẩu tạm đã hết hạn.', `Liên hệ ${SUPPORT_EMAIL} để được cấp lại.`],
        };
        const message = messages[error.code];
        if (!message) return false;
        showError(message[0], message[1], false);
        if (error.code === 'INVALID_CREDENTIALS') passwordInput.select();
        return true;
      },
    });
  });

  // Step 2: plans -------------------------------------------------------------------------------
  async function loadPlans() {
    const audiences = Object.keys(AUDIENCES).filter(key => session.roles.includes(AUDIENCES[key].role));
    showStep('plans');
    root.querySelector('[data-account]').textContent = session.email ?? '';
    planList.replaceChildren();

    if (!audiences.length) {
      planList.append(el('p', { class: 'form-status', text: 'Tài khoản này không có gói nâng cấp nào để mua.' }));
      return;
    }

    await send(
      signal => Promise.all(audiences.map(async audience => {
        const [plans, subscription] = await Promise.all([
          api(`/premium/plans?audience=${audience}&size=10`, { signal }),
          api(`/premium/me/benefits?audience=${audience}`, { auth: true, signal }),
        ]);
        return { audience, plans: plans?.items ?? [], subscription };
      })),
      {
        label: 'Đang tải các gói…',
        retryWith: () => loadPlans(),
        onSuccess: groups => {
          renderPlans(groups);
          steps.plans.querySelector('h2').focus();
        },
      },
    );
  }

  function renderPlans(groups) {
    planList.replaceChildren();
    let shown = 0;

    groups.forEach(({ audience, plans, subscription }) => {
      const paid = plans.filter(plan => plan.priceVnd > 0).sort((a, b) => a.priceVnd - b.priceVnd);
      const activeUntil = subscription?.status === 'ACTIVE' ? formatDate(subscription.paidEndsAt) : null;
      const section = el('section', { class: 'plan-group', 'aria-label': AUDIENCES[audience].title }, [
        el('h3', { text: AUDIENCES[audience].title }),
        activeUntil ? el('p', { class: 'plan-active' }, [el('span', { class: 'tag tag-keep', text: 'Đang dùng' }), ` đến ${activeUntil}. Mua thêm sẽ cộng nối tiếp thời hạn.`]) : null,
      ]);

      if (!paid.length) section.append(el('p', { class: 'form-intro', text: 'Gói này chưa mở bán. Vui lòng quay lại sau.' }));
      paid.forEach(plan => { section.append(renderPlan(plan)); shown += 1; });
      planList.append(section);
    });

    if (!shown) announce('Hiện chưa có gói nào mở bán.');
  }

  function renderPlan(plan) {
    const termsId = `terms-${plan.id}`;
    const benefits = (plan.benefits ?? []).map(benefit => BENEFIT_LABELS[benefit] ?? benefit);
    const checkbox = el('input', { id: termsId, type: 'checkbox', 'aria-describedby': `${termsId}-error` });
    const termsLabel = el('span', {}, [
      'Tôi đồng ý ',
      el('a', { href: '/terms', target: '_blank', rel: 'noopener', text: 'Điều khoản sử dụng' }),
      plan.termsVersion ? ` (phiên bản ${plan.termsVersion})` : '',
      ' và hiểu gói không tự gia hạn.',
    ]);
    const error = el('p', { class: 'field-error', id: `${termsId}-error`, hidden: '' });
    const payButton = el('button', { class: 'button', type: 'button', 'data-pay': '' }, ['Thanh toán qua VNPAY']);

    checkbox.addEventListener('change', () => clearFieldError(checkbox));
    payButton.addEventListener('click', () => {
      if (busy) return;
      if (!checkbox.checked) {
        setFieldError(checkbox, 'Đánh dấu ô này để đồng ý điều khoản trước khi thanh toán.').focus();
        return;
      }
      startCheckout(plan);
    });

    return el('article', { class: 'plan-card' }, [
      el('div', { class: 'plan-head' }, [
        el('h4', { text: plan.name }),
        el('p', { class: 'plan-price' }, [el('strong', { text: money.format(plan.priceVnd) }), ` / ${plan.durationDays} ngày`]),
      ]),
      plan.description ? el('p', { class: 'plan-description', text: plan.description }) : null,
      benefits.length ? el('ul', { class: 'plan-benefits' }, benefits.map(text => el('li', { text }))) : null,
      el('label', { class: 'check' }, [checkbox, termsLabel]),
      error,
      el('div', { class: 'form-actions' }, [payButton]),
    ]);
  }

  // Step 2b: order → VNPAY ------------------------------------------------------------------------
  function checkoutError(error, plan) {
    const messages = {
      PAYMENT_NOT_CONFIGURED: ['Thanh toán VNPAY đang tạm ngưng.', 'Vui lòng thử lại sau.'],
      MERCHANT_NOT_APPROVED: ['Quán chưa được duyệt.', 'Gói Người bán Cao cấp mở sau khi hồ sơ bán hàng được duyệt.'],
      ACCOUNT_NOT_VERIFIED: ['Tài khoản chưa xác minh email.', 'Mở ứng dụng LootFast để xác minh email trước.'],
      ACCOUNT_LOCKED: ['Tài khoản đang bị khóa.', `Liên hệ ${SUPPORT_EMAIL} để được hỗ trợ.`],
      PAYMENT_RETRY_LATER: ['Bạn đã tạo quá nhiều đơn trong một giờ.', 'Vui lòng thử lại sau.'],
      PREMIUM_PLAN_NOT_FOUND: ['Gói này vừa ngừng bán hoặc đã đổi.', 'Tải lại danh sách gói rồi chọn lại.'],
      CONSENT_VERSION_OUTDATED: ['Điều khoản của gói vừa được cập nhật.', 'Tải lại danh sách gói, đọc điều khoản mới rồi đồng ý lại.'],
      IDEMPOTENCY_CONFLICT: ['Đơn trước không khớp với gói này.', 'Tải lại danh sách gói rồi thử lại.'],
      IDEMPOTENCY_KEY_EXPIRED: ['Đơn trước đã quá hạn.', 'Bấm thanh toán lại để tạo đơn mới.'],
      PAYMENT_STATE_CONFLICT: ['Đơn này đã hết hạn thanh toán.', 'Bấm thanh toán lại để tạo đơn mới.'],
    };
    const message = messages[error.code];
    if (!message) return false;
    if (['IDEMPOTENCY_CONFLICT', 'IDEMPOTENCY_KEY_EXPIRED', 'PAYMENT_STATE_CONFLICT', 'CONSENT_VERSION_OUTDATED', 'PREMIUM_PLAN_NOT_FOUND'].includes(error.code)) forgetOrderKey(plan.id);
    const reload = ['CONSENT_VERSION_OUTDATED', 'PREMIUM_PLAN_NOT_FOUND', 'IDEMPOTENCY_CONFLICT'].includes(error.code);
    retry = reload ? () => loadPlans() : () => startCheckout(plan);
    showError(message[0], message[1], true);
    return true;
  }

  // An unexpired order for the same side already exists (e.g. the visitor closed VNPAY): continue it.
  async function findOpenOrder(audience, signal) {
    const page = await api('/premium/orders?page=0&size=20', { auth: true, signal });
    return (page?.items ?? []).find(order =>
      order.status === 'PENDING_PAYMENT'
      && order.plan?.audience === audience
      && new Date(order.expiresAt).getTime() > Date.now());
  }

  function startCheckout(plan) {
    send(
      async signal => {
        let order;
        try {
          order = await api('/premium/orders', {
            method: 'POST',
            auth: true,
            headers: { 'Idempotency-Key': orderKeyFor(plan.id) },
            body: { planRevisionId: plan.id, termsDocumentId: plan.termsDocumentId, acceptTerms: true },
            signal,
          });
        } catch (error) {
          if (!(error instanceof RequestError) || error.code !== 'PREMIUM_CHECKOUT_CONFLICT') throw error;
          order = await findOpenOrder(plan.audience, signal);
          if (!order) throw error;
        }
        return api(`/premium/orders/${order.id}/payment-attempts`, { method: 'POST', auth: true, signal });
      },
      {
        label: 'Đang tạo đơn thanh toán…',
        retryWith: () => startCheckout(plan),
        onSuccess: payment => {
          const url = payment?.paymentUrl;
          if (!url || !/^https:\/\//.test(url)) {
            showError('Không nhận được liên kết thanh toán.', 'Vui lòng thử lại sau ít phút.', true);
            return;
          }
          // A finished order must not be reused by the next purchase of the same plan.
          forgetOrderKey(plan.id);
          setStatus({ title: 'Đang chuyển sang VNPAY…', spinner: true });
          announce('Đang chuyển sang VNPAY.');
          location.assign(url);
        },
        onError: error => {
          if (error.code === 'PREMIUM_CHECKOUT_CONFLICT') {
            showError('Bạn đang có một đơn chưa thanh toán.', 'Đơn cũ giữ chỗ tối đa 15 phút. Chờ đơn hết hạn rồi thử lại.', true);
            return true;
          }
          return checkoutError(error, plan);
        },
      },
    );
  }

  // Step 3: result after VNPAY ------------------------------------------------------------------
  const RESULTS = {
    FULFILLED: { tone: 'ok', title: 'Gói đã được kích hoạt', detail: 'Mở lại ứng dụng LootFast để dùng quyền lợi mới.' },
    PENDING_PAYMENT: { tone: 'wait', title: 'Đang chờ VNPAY xác nhận', detail: 'Nếu bạn đã thanh toán, gói sẽ tự kích hoạt trong ít phút. Bấm “Kiểm tra lại” sau một lúc.' },
    AWAITING_RECONCILIATION: { tone: 'wait', title: 'Đang đối soát với VNPAY', detail: `Đơn đã hết thời gian chờ nhưng chưa có xác nhận cuối từ VNPAY. Nếu tiền đã bị trừ, gói sẽ được kích hoạt sau khi đối soát; cần hỗ trợ, hãy gửi email tới ${SUPPORT_EMAIL}.` },
    REVIEW_REQUIRED: { tone: 'wait', title: 'Thanh toán đang được kiểm tra', detail: `LootFast cần kiểm tra thêm giao dịch này. Chúng tôi sẽ liên hệ qua email; cần hỗ trợ, hãy gửi email tới ${SUPPORT_EMAIL}.` },
    PAYMENT_FAILED: { tone: 'fail', title: 'Thanh toán chưa thành công', detail: 'Bạn chưa bị tính phí cho gói này. Có thể chọn gói và thanh toán lại.' },
    EXPIRED: { tone: 'fail', title: 'Đơn đã hết hạn', detail: 'Đơn chưa được thanh toán trong 15 phút. Có thể chọn gói và thanh toán lại.' },
  };

  function renderResult(order, subscription) {
    const outcome = RESULTS[order?.status] ?? RESULTS.PENDING_PAYMENT;
    showStep('result');
    result.icon.dataset.tone = outcome.tone;
    result.icon.firstElementChild.firstElementChild.setAttribute('href', outcome.tone === 'ok' ? '#i-check' : outcome.tone === 'fail' ? '#i-alert' : '#i-clock');
    result.title.textContent = order?.plan?.name && outcome.tone === 'ok' ? `${outcome.title}: ${order.plan.name}` : outcome.title;
    result.detail.textContent = outcome.detail;
    const until = outcome.tone === 'ok' ? formatDate(subscription?.paidEndsAt) : null;
    result.due.hidden = !until;
    result.until.textContent = until ?? '';
    result.refresh.hidden = outcome.tone !== 'wait';
    result.title.focus();
    announce(`${result.title.textContent}. ${outcome.detail}`);
  }

  async function showResult(orderId, attempt = 0) {
    clearTimeout(pollTimer);
    await send(
      async signal => {
        const order = await api(`/premium/orders/${orderId}`, { auth: true, signal });
        const subscription = order?.status === 'FULFILLED'
          ? await api(`/premium/me/benefits?audience=${order.plan.audience}`, { auth: true, signal }).catch(() => null)
          : null;
        return { order, subscription };
      },
      {
        label: 'Đang kiểm tra kết quả thanh toán…',
        retryWith: () => showResult(orderId),
        onSuccess: ({ order, subscription }) => {
          pendingResultOrderId = null;
          renderResult(order, subscription);
          // The IPN may still be on its way: check again for a minute before asking the visitor.
          if (order?.status === 'PENDING_PAYMENT' && attempt < RESULT_POLL_ATTEMPTS) {
            pollTimer = setTimeout(() => showResult(orderId, attempt + 1), RESULT_POLL_MS);
          }
        },
        onError: error => {
          if (error.code !== 'PREMIUM_ORDER_NOT_FOUND') return false;
          pendingResultOrderId = null;
          showError('Không tìm thấy đơn này trong tài khoản đang đăng nhập.', 'Kiểm tra bạn đã đăng nhập đúng tài khoản đã thanh toán.', false);
          return true;
        },
      },
    );
  }

  result.refresh.addEventListener('click', () => {
    const orderId = result.refresh.dataset.orderId;
    if (orderId) showResult(orderId);
  });
  result.back.addEventListener('click', () => loadPlans());

  // Start -----------------------------------------------------------------------------------------
  const params = new URLSearchParams(location.search);
  const returnedOrderId = params.get('orderId');
  const returnedError = params.get('error');
  // Drop the query so a reload or a shared link does not replay the VNPAY return.
  if (returnedOrderId || returnedError) history.replaceState(null, '', location.pathname);

  const isUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value ?? '');

  if (returnedOrderId && isUuid(returnedOrderId)) {
    result.refresh.dataset.orderId = returnedOrderId;
    if (session) {
      showResult(returnedOrderId);
    } else {
      pendingResultOrderId = returnedOrderId;
      showStep('signin');
      setStatus({ tone: 'info', title: 'Đăng nhập để xem kết quả thanh toán.', detail: 'Dùng đúng tài khoản bạn vừa thanh toán.', icon: 'i-info' });
    }
  } else if (returnedError) {
    if (session) loadPlans();
    else showStep('signin');
    showError('VNPAY trả về thông tin không hợp lệ.', `Nếu tiền đã bị trừ, hãy gửi email tới ${SUPPORT_EMAIL} kèm thời gian thanh toán.`, false);
  } else if (session) {
    loadPlans();
  }
})();
