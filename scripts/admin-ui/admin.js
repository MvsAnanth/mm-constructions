'use strict';

(() => {
  // ── Application State ──────────────────────────────────────────────────────
  const state = {
    csrfToken: '',
    username: '',
    existingIds: new Set(),
    inspection: null, // { token, originalFilename, pages, candidates, defaultCandidate, suggestions }
    buildingSelection: { mode: 'auto', filename: null, dataUrl: null, previewUrl: '' },
    mapsQueryEdited: false,
  };

  // ── DOM References ─────────────────────────────────────────────────────────
  const loginGate = document.getElementById('loginGate');
  const dashboardShell = document.getElementById('dashboardShell');
  const loginForm = document.getElementById('loginForm');
  const loginUsername = document.getElementById('loginUsername');
  const loginPassword = document.getElementById('loginPassword');
  const togglePasswordBtn = document.getElementById('togglePasswordBtn');
  const loginErrorBox = document.getElementById('loginErrorBox');
  const loginSubmitBtn = document.getElementById('loginSubmitBtn');
  const sessionUserPill = document.getElementById('sessionUserPill');
  const logoutBtn = document.getElementById('logoutBtn');

  const statCompleted = document.getElementById('statCompleted');
  const statOngoing = document.getElementById('statOngoing');
  const statMaps = document.getElementById('statMaps');
  const statLoose = document.getElementById('statLoose');

  const tabBtnOnboard = document.getElementById('tabBtnOnboard');
  const tabBtnInventory = document.getElementById('tabBtnInventory');
  const panelOnboard = document.getElementById('panelOnboard');
  const panelInventory = document.getElementById('panelInventory');

  const inspectForm = document.getElementById('inspectForm');
  const pdfFileInput = document.getElementById('pdfFileInput');
  const dropZone = document.getElementById('dropZone');
  const selectedFileName = document.getElementById('selectedFileName');
  const inspectBtn = document.getElementById('inspectBtn');
  const inspectAlert = document.getElementById('inspectAlert');

  const onboardingWorkspace = document.getElementById('onboardingWorkspace');
  const candidateList = document.getElementById('candidateList');
  const pagesPreviewList = document.getElementById('pagesPreviewList');
  const liveBuildingPreviewImg = document.getElementById('liveBuildingPreviewImg');
  const previewCardTag = document.getElementById('previewCardTag');
  const previewCardName = document.getElementById('previewCardName');
  const previewCardLoc = document.getElementById('previewCardLoc');
  const buildingSourceBadge = document.getElementById('buildingSourceBadge');
  const openCropBtn = document.getElementById('openCropBtn');
  const customBuildingInput = document.getElementById('customBuildingInput');

  const pdfTextPreview = document.getElementById('pdfTextPreview');
  const onboardForm = document.getElementById('onboardForm');
  const projIdInput = document.getElementById('projId');
  const projNameInput = document.getElementById('projName');
  const projTagInput = document.getElementById('projTag');
  const projMottoInput = document.getElementById('projMotto');
  const projShortLocInput = document.getElementById('projShortLoc');
  const projLocationInput = document.getElementById('projLocation');
  const projMapsQueryInput = document.getElementById('projMapsQuery');
  const projMapsUrlInput = document.getElementById('projMapsUrl');
  const projDescInput = document.getElementById('projDesc');
  const ongoingFieldsSet = document.getElementById('ongoingFieldsSet');
  const projProgressPct = document.getElementById('projProgressPct');
  const progressPctDisplay = document.getElementById('progressPctDisplay');
  const projProgressLabel = document.getElementById('projProgressLabel');
  const projUnitArea = document.getElementById('projUnitArea');
  const projAvailability = document.getElementById('projAvailability');
  const projProgressNote = document.getElementById('projProgressNote');
  const specsRowsContainer = document.getElementById('specsRowsContainer');
  const addSpecBtn = document.getElementById('addSpecBtn');
  const onboardAlert = document.getElementById('onboardAlert');
  const submitOnboardBtn = document.getElementById('submitOnboardBtn');
  const resetWizardBtn = document.getElementById('resetWizardBtn');

  const resultCard = document.getElementById('resultCard');
  const resultHeading = document.getElementById('resultHeading');
  const resultSubtitle = document.getElementById('resultSubtitle');
  const createdFilesList = document.getElementById('createdFilesList');
  const onboardLogPre = document.getElementById('onboardLogPre');
  const resultMapWrap = document.getElementById('resultMapWrap');
  const resultMapFrame = document.getElementById('resultMapFrame');
  const resultMapUrlText = document.getElementById('resultMapUrlText');
  const onboardAnotherBtn = document.getElementById('onboardAnotherBtn');

  const refreshMapsBtn = document.getElementById('refreshMapsBtn');
  const mapsRefreshStatus = document.getElementById('mapsRefreshStatus');
  const loosePdfsNotice = document.getElementById('loosePdfsNotice');
  const invOngoingGrid = document.getElementById('invOngoingGrid');
  const invCompletedGrid = document.getElementById('invCompletedGrid');

  const cropDialog = document.getElementById('cropDialog');
  const cropSourceCanvas = document.getElementById('cropSourceCanvas');
  const cropPreviewCanvas = document.getElementById('cropPreviewCanvas');
  const cropDimsLabel = document.getElementById('cropDimsLabel');
  const cropApplyBtn = document.getElementById('cropApplyBtn');
  const cropCancelBtn = document.getElementById('cropCancelBtn');
  const cropCancelTopBtn = document.getElementById('cropCancelTopBtn');

  // ── Accessible Validation & ARIA Sync (per Modern Web Guidance) ────────────
  const announcer = document.getElementById('ariaAnnouncer');
  let announceTimer;
  let announcedField;
  const flagged = new WeakSet();
  const announced = new WeakSet();

  const linkError = (el, shown) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };

  const spokenText = (node) => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    copy
      .querySelectorAll('[role="img"][aria-label]')
      .forEach((n) => n.replaceWith(`${n.getAttribute('aria-label')}: `));
    return copy.textContent.replace(/\s+/g, ' ').trim();
  };

  const announceError = (el) => {
    const error = document.getElementById(el.dataset.error);
    if (!error) return;
    const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
    clearTimeout(announceTimer);
    announcer.textContent = '';
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcer.textContent = label + spokenText(error);
    }, 500);
  };

  const syncAria = (el, announce = false) => {
    if (!el.matches?.('input, select, textarea')) return;
    if (el.form === loginForm) return;
    const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
    const invalid = supportsUserInvalid
      ? el.matches(':user-invalid')
      : el.classList.contains('user-invalid-fallback');
    if (invalid) {
      if (announce && !announced.has(el)) {
        announceError(el);
        announced.add(el);
      }
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      flagged.delete(el);
      announced.delete(el);
      if (announcedField === el) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
      }
    }
  };

  document.querySelectorAll('input, select, textarea').forEach((el) => {
    el.setAttribute('aria-invalid', 'false');
  });
  document.addEventListener('blur', (e) => syncAria(e.target, true), true);
  document.addEventListener('input', (e) => {
    if (e.target.hasAttribute('aria-invalid')) {
      if (!CSS.supports('selector(:user-invalid)')) {
        e.target.classList.toggle('user-invalid-fallback', !e.target.validity.valid);
      }
      syncAria(e.target);
    }
  });
  document.addEventListener('change', (e) => syncAria(e.target, true), true);
  document.addEventListener(
    'invalid',
    (e) => {
      announced.add(e.target);
      if (!CSS.supports('selector(:user-invalid)')) {
        e.target.classList.add('user-invalid-fallback');
      }
      syncAria(e.target);
    },
    true
  );

  function announceStatus(msg) {
    clearTimeout(announceTimer);
    announcer.textContent = '';
    setTimeout(() => {
      announcer.textContent = msg;
    }, 60);
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  function slugify(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  }

  function showAlert(el, msg, variant = 'error') {
    el.className = `alert-banner alert-${variant}`;
    el.textContent = msg;
    el.hidden = false;
  }

  function hideAlert(el) {
    el.hidden = true;
    el.textContent = '';
  }

  async function apiFetch(url, options = {}) {
    const headers = new Headers(options.headers || {});
    if (state.csrfToken && (!options.method || options.method.toUpperCase() !== 'GET')) {
      headers.set('X-CSRF-Token', state.csrfToken);
    }
    const res = await fetch(url, {
      ...options,
      headers,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }));
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      showLoginGate();
      throw new Error('Session expired. Please sign in again.');
    }
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.payload = data;
      throw err;
    }
    return data;
  }

  // ── Auth & Session ─────────────────────────────────────────────────────────

  function clearLoginValidation() {
    [loginUsername, loginPassword].forEach((el) => {
      el.classList.remove('login-field-invalid', 'user-invalid-fallback');
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
    });
    hideAlert(loginErrorBox);
  }

  function showLoginGate() {
    state.username = '';
    loginForm.reset();
    loginUsername.value = '';
    loginPassword.value = '';
    loginPassword.type = 'password';
    togglePasswordBtn.setAttribute('aria-pressed', 'false');
    togglePasswordBtn.setAttribute('aria-label', 'Show password');
    togglePasswordBtn.textContent = 'Show';
    clearLoginValidation();
    loginGate.hidden = false;
    dashboardShell.hidden = true;
    loginUsername.focus();
  }

  function showDashboard(username) {
    state.username = username;
    sessionUserPill.textContent = `Admin: ${username}`;
    clearLoginValidation();
    loginPassword.value = '';
    loginGate.hidden = true;
    dashboardShell.hidden = false;
    loadInventory();
  }

  [loginUsername, loginPassword].forEach((el) => {
    el.addEventListener('input', () => {
      el.classList.remove('login-field-invalid', 'user-invalid-fallback');
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      hideAlert(loginErrorBox);
    });
  });

  togglePasswordBtn.addEventListener('click', () => {
    const isVisible = loginPassword.type === 'text';
    loginPassword.type = isVisible ? 'password' : 'text';
    togglePasswordBtn.setAttribute('aria-pressed', String(!isVisible));
    togglePasswordBtn.setAttribute('aria-label', isVisible ? 'Show password' : 'Hide password');
    togglePasswordBtn.textContent = isVisible ? 'Show' : 'Hide';
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert(loginErrorBox);

    const userMissing = !loginUsername.value.trim();
    const passMissing = !loginPassword.value;

    loginUsername.classList.toggle('login-field-invalid', userMissing);
    loginUsername.setAttribute('aria-invalid', userMissing ? 'true' : 'false');
    linkError(loginUsername, userMissing);

    loginPassword.classList.toggle('login-field-invalid', passMissing);
    loginPassword.setAttribute('aria-invalid', passMissing ? 'true' : 'false');
    linkError(loginPassword, passMissing);

    if (userMissing || passMissing) {
      const firstInvalid = userMissing ? loginUsername : loginPassword;
      announceError(firstInvalid);
      firstInvalid.focus();
      return;
    }

    loginSubmitBtn.disabled = true;
    loginSubmitBtn.textContent = 'Signing in…';
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: loginUsername.value.trim(),
          password: loginPassword.value,
        }),
      });
      state.csrfToken = res.csrfToken;
      showDashboard(res.username);
    } catch (err) {
      showAlert(loginErrorBox, err.message, 'error');
      loginPassword.focus();
    } finally {
      loginSubmitBtn.disabled = false;
      loginSubmitBtn.textContent = 'Sign In to Admin Dashboard';
    }
  });

  logoutBtn.addEventListener('click', async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    state.csrfToken = '';
    resetWizard();
    showLoginGate();
  });

  // ── View Tabs ──────────────────────────────────────────────────────────────

  function switchTab(tab) {
    const isOnboard = tab === 'onboard';
    tabBtnOnboard.classList.toggle('active', isOnboard);
    tabBtnOnboard.setAttribute('aria-selected', String(isOnboard));
    tabBtnInventory.classList.toggle('active', !isOnboard);
    tabBtnInventory.setAttribute('aria-selected', String(!isOnboard));
    panelOnboard.hidden = !isOnboard;
    panelInventory.hidden = isOnboard;
    if (!isOnboard) loadInventory();
  }

  tabBtnOnboard.addEventListener('click', () => switchTab('onboard'));
  tabBtnInventory.addEventListener('click', () => switchTab('inventory'));

  // ── Category Toggle ────────────────────────────────────────────────────────

  function getSelectedCategory() {
    const checked = document.querySelector('input[name="projectType"]:checked');
    return checked ? checked.value : 'ongoing';
  }

  function syncCategoryFields() {
    const type = getSelectedCategory();
    const isOngoing = type === 'ongoing';
    ongoingFieldsSet.hidden = !isOngoing;
    if (!projMottoInput.dataset.touched) {
      projMottoInput.value = isOngoing
        ? 'Quality Homes, Trusted Builder'
        : 'Not Just A Home, Also Your Dream';
    }
    updateLiveCardPreview();
  }

  document.querySelectorAll('input[name="projectType"]').forEach((r) => {
    r.addEventListener('change', syncCategoryFields);
  });

  projMottoInput.addEventListener('input', () => {
    projMottoInput.dataset.touched = '1';
  });

  // ── Drop Zone & PDF Inspection ─────────────────────────────────────────────

  function updateFileLabel() {
    const file = pdfFileInput.files?.[0];
    if (file) {
      const mb = (file.size / (1024 * 1024)).toFixed(2);
      selectedFileName.textContent = `${file.name} (${mb} MB)`;
      selectedFileName.hidden = false;
    } else {
      selectedFileName.hidden = true;
    }
  }

  pdfFileInput.addEventListener('change', updateFileLabel);
  ['dragenter', 'dragover'].forEach((ev) => {
    dropZone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    dropZone.addEventListener(ev, () => dropZone.classList.remove('dragover'));
  });
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      const dt = new DataTransfer();
      dt.items.add(file);
      pdfFileInput.files = dt.files;
      updateFileLabel();
    }
  });

  inspectForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert(inspectAlert);
    if (!inspectForm.checkValidity()) {
      inspectForm.querySelector(':invalid')?.focus();
      return;
    }
    const file = pdfFileInput.files?.[0];
    if (!file) return;

    inspectBtn.disabled = true;
    inspectBtn.textContent = 'Extracting brochure text, pages & building renders…';
    resultCard.hidden = true;

    try {
      const fd = new FormData();
      fd.append('pdf', file);
      const res = await apiFetch('/api/inspect-pdf', {
        method: 'POST',
        body: fd,
      });
      populateFromInspection(res);
      announceStatus('Brochure inspected. Review the building render and project details.');
    } catch (err) {
      showAlert(inspectAlert, err.message, 'error');
    } finally {
      inspectBtn.disabled = false;
      inspectBtn.textContent = 'Inspect Brochure & Extract Assets';
    }
  });

  // ── Populate Step 2 & Step 3 ───────────────────────────────────────────────

  function populateFromInspection(data) {
    state.inspection = data;
    state.existingIds = new Set(data.existingIds || []);
    state.mapsQueryEdited = false;

    renderCandidates(data.candidates || [], data.defaultCandidate, data.pages || []);
    renderPagesStrip(data.pages || []);

    const sug = data.suggestions || {};
    pdfTextPreview.textContent = (sug.previewLines || []).join('\n') || '(No extractable text found in PDF)';

    projIdInput.value = sug.suggestedId || '';
    projNameInput.value = sug.name || '';
    projTagInput.value = 'Residential';
    projShortLocInput.value = sug.location ? sug.location.split(',').slice(0, 2).join(', ').trim() : '';
    projLocationInput.value = sug.location || '';
    projMapsQueryInput.value = sug.location ? slugify(sug.location).replace(/-/g, '+') : '';
    projMapsUrlInput.value = '';
    projUnitArea.value = sug.unitArea || '';
    projDescInput.value = buildDefaultDesc(sug);

    delete projMottoInput.dataset.touched;
    syncCategoryFields();

    // Populate default specification rows
    const type = getSelectedCategory();
    const defaultSpecs =
      type === 'ongoing'
        ? [
            ['Location', projLocationInput.value || 'Hyderabad'],
            ['Type', sug.unitType || 'Residential Apartments'],
            ['Status', 'Ongoing — Limited Units Available'],
            ...(sug.unitArea ? [['Area', sug.unitArea]] : []),
          ]
        : [
            ['Type', sug.unitType || 'Residential Apartments'],
            ['Location', projLocationInput.value || 'Hyderabad'],
            ['Status', 'Completed & Handed Over'],
            ...(sug.unitArea ? [['Unit Size', sug.unitArea]] : []),
          ];
    renderSpecsRows(defaultSpecs);

    validateProjectId();
    updateLiveCardPreview();

    onboardingWorkspace.hidden = false;
    onboardingWorkspace.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function buildDefaultDesc(sug) {
    const name = sug.name || 'This residential project';
    const loc = sug.location || 'Hyderabad';
    const areaPart = sug.unitArea ? ` (${sug.unitArea})` : '';
    return `${name} at ${loc} offers thoughtfully designed ${sug.unitType || 'residential apartments'}${areaPart} with quality construction and modern specifications.`;
  }

  function renderCandidates(candidates, defaultCandidate, pages) {
    candidateList.innerHTML = '';

    if (candidates.length === 0) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = 'No embedded building image detected on Page 1. Use "Crop Building from Page 1" or upload a custom PNG.';
      candidateList.appendChild(p);
      const fallbackUrl = pages[0]?.url || '';
      setBuildingSelection({ mode: 'auto', filename: null, dataUrl: null, previewUrl: fallbackUrl }, 'Fallback: Page 1 (crop recommended)');
      return;
    }

    candidates.forEach((cand) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'candidate-item';
      btn.dataset.filename = cand.filename;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(cand.filename === defaultCandidate));

      const img = document.createElement('img');
      img.src = cand.url;
      img.alt = `Extracted candidate ${cand.filename}`;

      const meta = document.createElement('div');
      meta.className = 'candidate-meta';
      const label = cand.isLikelyBackground ? 'Cover BG' : cand.filename === defaultCandidate ? 'Recommended' : 'Extracted';
      meta.textContent = `${label} · ${cand.width}×${cand.height}`;

      btn.appendChild(img);
      btn.appendChild(meta);

      btn.addEventListener('click', () => {
        selectCandidate(cand);
      });

      candidateList.appendChild(btn);
    });

    const initial = candidates.find((c) => c.filename === defaultCandidate) || candidates[0];
    if (initial) selectCandidate(initial);
  }

  function selectCandidate(cand) {
    candidateList.querySelectorAll('.candidate-item').forEach((el) => {
      const active = el.dataset.filename === cand.filename;
      el.classList.toggle('selected', active);
      el.setAttribute('aria-checked', String(active));
    });
    setBuildingSelection(
      { mode: 'candidate', filename: cand.filename, dataUrl: null, previewUrl: cand.url },
      `Selected: ${cand.filename} (${cand.width}×${cand.height})`
    );
  }

  function setBuildingSelection(sel, badgeText) {
    state.buildingSelection = sel;
    liveBuildingPreviewImg.src = sel.previewUrl || '';
    buildingSourceBadge.textContent = badgeText;
  }

  function renderPagesStrip(pages) {
    pagesPreviewList.innerHTML = '';
    pages.forEach((p) => {
      const card = document.createElement('div');
      card.className = 'page-thumb';
      const img = document.createElement('img');
      img.src = p.url;
      img.alt = p.name;
      const caption = document.createElement('span');
      caption.textContent = `${p.name}.jpg`;
      card.appendChild(img);
      card.appendChild(caption);
      pagesPreviewList.appendChild(card);
    });
  }

  // ── Custom Building Upload ─────────────────────────────────────────────────
  customBuildingInput.addEventListener('change', () => {
    const file = customBuildingInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      candidateList.querySelectorAll('.candidate-item').forEach((el) => {
        el.classList.remove('selected');
        el.setAttribute('aria-checked', 'false');
      });
      setBuildingSelection(
        { mode: 'upload', filename: null, dataUrl: String(reader.result), previewUrl: String(reader.result) },
        `Custom upload: ${file.name}`
      );
    };
    reader.readAsDataURL(file);
  });

  // ── Native <dialog> Crop Tool on Page 1 ────────────────────────────────────
  const cropState = { img: null, dragging: false, startX: 0, startY: 0, rect: null };

  openCropBtn.addEventListener('click', () => {
    const page1Url = state.inspection?.pages?.[0]?.url;
    if (!page1Url) return;

    const img = new Image();
    img.onload = () => {
      cropState.img = img;
      cropState.rect = null;
      cropApplyBtn.disabled = true;
      cropDimsLabel.textContent = 'Drag on Page 1 to select region';

      cropSourceCanvas.width = img.naturalWidth;
      cropSourceCanvas.height = img.naturalHeight;
      drawCropCanvas();

      const pCtx = cropPreviewCanvas.getContext('2d');
      cropPreviewCanvas.width = 240;
      cropPreviewCanvas.height = 180;
      pCtx.clearRect(0, 0, 240, 180);

      cropDialog.showModal();
    };
    img.src = page1Url;
  });

  function drawCropCanvas() {
    const ctx = cropSourceCanvas.getContext('2d');
    const img = cropState.img;
    if (!img) return;
    ctx.clearRect(0, 0, cropSourceCanvas.width, cropSourceCanvas.height);
    ctx.drawImage(img, 0, 0);

    if (cropState.rect && cropState.rect.w > 4 && cropState.rect.h > 4) {
      const { x, y, w, h } = cropState.rect;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.fillRect(0, 0, cropSourceCanvas.width, y);
      ctx.fillRect(0, y, x, h);
      ctx.fillRect(x + w, y, cropSourceCanvas.width - (x + w), h);
      ctx.fillRect(0, y + h, cropSourceCanvas.width, cropSourceCanvas.height - (y + h));

      ctx.strokeStyle = '#c9a84c';
      ctx.lineWidth = 4;
      ctx.strokeRect(x, y, w, h);
    }
  }

  function updateCropPreview() {
    const r = cropState.rect;
    const img = cropState.img;
    if (!r || !img || r.w < 20 || r.h < 20) {
      cropApplyBtn.disabled = true;
      return;
    }
    cropPreviewCanvas.width = r.w;
    cropPreviewCanvas.height = r.h;
    const pCtx = cropPreviewCanvas.getContext('2d');
    pCtx.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    cropDimsLabel.textContent = `${r.w} × ${r.h} px`;
    cropApplyBtn.disabled = false;
  }

  function canvasPoint(e) {
    const bounds = cropSourceCanvas.getBoundingClientRect();
    const scaleX = cropSourceCanvas.width / bounds.width;
    const scaleY = cropSourceCanvas.height / bounds.height;
    return {
      x: Math.max(0, Math.min(cropSourceCanvas.width, Math.round((e.clientX - bounds.left) * scaleX))),
      y: Math.max(0, Math.min(cropSourceCanvas.height, Math.round((e.clientY - bounds.top) * scaleY))),
    };
  }

  cropSourceCanvas.addEventListener('pointerdown', (e) => {
    cropSourceCanvas.setPointerCapture(e.pointerId);
    const pt = canvasPoint(e);
    cropState.dragging = true;
    cropState.startX = pt.x;
    cropState.startY = pt.y;
    cropState.rect = { x: pt.x, y: pt.y, w: 0, h: 0 };
  });

  cropSourceCanvas.addEventListener('pointermove', (e) => {
    if (!cropState.dragging) return;
    const pt = canvasPoint(e);
    cropState.rect = {
      x: Math.min(cropState.startX, pt.x),
      y: Math.min(cropState.startY, pt.y),
      w: Math.abs(pt.x - cropState.startX),
      h: Math.abs(pt.y - cropState.startY),
    };
    drawCropCanvas();
  });

  cropSourceCanvas.addEventListener('pointerup', () => {
    cropState.dragging = false;
    updateCropPreview();
  });

  cropApplyBtn.addEventListener('click', () => {
    const dataUrl = cropPreviewCanvas.toDataURL('image/png');
    candidateList.querySelectorAll('.candidate-item').forEach((el) => {
      el.classList.remove('selected');
      el.setAttribute('aria-checked', 'false');
    });
    setBuildingSelection(
      { mode: 'crop', filename: null, dataUrl, previewUrl: dataUrl },
      `Cropped from Page 1 (${cropPreviewCanvas.width}×${cropPreviewCanvas.height})`
    );
    cropDialog.close('apply');
  });

  [cropCancelBtn, cropCancelTopBtn].forEach((btn) => {
    btn.addEventListener('click', () => cropDialog.close('cancel'));
  });

  cropDialog.addEventListener('close', () => {
    cropDialog.returnValue = '';
  });

  // ── Live Card Preview & Field Sync ─────────────────────────────────────────

  function updateLiveCardPreview() {
    const type = getSelectedCategory();
    const tag = projTagInput.value.trim() || 'Residential';
    previewCardTag.textContent = type === 'ongoing' ? `Ongoing · ${tag}` : tag;
    previewCardName.textContent = projNameInput.value.trim() || 'Project Name';
    previewCardLoc.textContent = `📍 ${projShortLocInput.value.trim() || 'Location'}`;
  }

  function validateProjectId() {
    const raw = projIdInput.value.trim();
    const slug = slugify(raw);
    if (!raw) {
      projIdInput.setCustomValidity('Project ID is required.');
    } else if (raw !== slug) {
      projIdInput.setCustomValidity('Use lowercase letters, digits, and hyphens only.');
    } else if (state.existingIds.has(slug)) {
      projIdInput.setCustomValidity(`ID "${slug}" already exists. Choose a unique slug.`);
    } else {
      projIdInput.setCustomValidity('');
    }
    const errEl = document.getElementById('projIdError');
    if (errEl) {
      errEl.textContent = projIdInput.validationMessage
        ? `⚠ ${projIdInput.validationMessage}`
        : '⚠ Enter a unique lowercase slug.';
    }
  }

  projIdInput.addEventListener('input', validateProjectId);
  projNameInput.addEventListener('input', updateLiveCardPreview);
  projTagInput.addEventListener('input', updateLiveCardPreview);
  projShortLocInput.addEventListener('input', updateLiveCardPreview);

  projMapsQueryInput.addEventListener('input', () => {
    state.mapsQueryEdited = true;
  });
  projLocationInput.addEventListener('input', () => {
    if (!state.mapsQueryEdited) {
      projMapsQueryInput.value = slugify(projLocationInput.value).replace(/-/g, '+');
    }
  });

  projProgressPct.addEventListener('input', () => {
    progressPctDisplay.textContent = `${projProgressPct.value}%`;
  });

  // ── Specs Table Builder ────────────────────────────────────────────────────

  function addSpecRow(key = '', val = '') {
    const row = document.createElement('div');
    row.className = 'spec-row-item';

    const keyInput = document.createElement('input');
    keyInput.type = 'text';
    keyInput.className = 'spec-key';
    keyInput.placeholder = 'Spec label (e.g. Structure)';
    keyInput.value = key;
    keyInput.setAttribute('aria-label', 'Specification key');

    const valInput = document.createElement('input');
    valInput.type = 'text';
    valInput.className = 'spec-val';
    valInput.placeholder = 'Specification value';
    valInput.value = val;
    valInput.setAttribute('aria-label', 'Specification value');

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.textContent = 'Remove';
    delBtn.addEventListener('click', () => row.remove());

    row.appendChild(keyInput);
    row.appendChild(valInput);
    row.appendChild(delBtn);
    specsRowsContainer.appendChild(row);
  }

  function renderSpecsRows(specs) {
    specsRowsContainer.innerHTML = '';
    specs.forEach(([k, v]) => addSpecRow(k, v));
  }

  addSpecBtn.addEventListener('click', () => addSpecRow());

  function collectSpecs() {
    const rows = [];
    specsRowsContainer.querySelectorAll('.spec-row-item').forEach((row) => {
      const k = row.querySelector('.spec-key').value.trim();
      const v = row.querySelector('.spec-val').value.trim();
      if (k && v) rows.push([k, v]);
    });
    return rows;
  }

  // ── Submit Onboarding Pipeline ─────────────────────────────────────────────

  onboardForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAlert(onboardAlert);
    validateProjectId();

    if (!onboardForm.checkValidity()) {
      onboardForm.querySelector(':invalid')?.focus();
      return;
    }
    if (!state.inspection?.token) {
      showAlert(onboardAlert, 'Please upload and inspect a brochure PDF first.', 'error');
      return;
    }

    const type = getSelectedCategory();
    const payload = {
      token: state.inspection.token,
      type,
      buildingSelection: {
        mode: state.buildingSelection.mode,
        filename: state.buildingSelection.filename,
        dataUrl: state.buildingSelection.dataUrl,
      },
      fields: {
        id: projIdInput.value.trim(),
        name: projNameInput.value.trim(),
        tag: projTagInput.value.trim() || 'Residential',
        motto: projMottoInput.value.trim(),
        shortLoc: projShortLocInput.value.trim(),
        location: projLocationInput.value.trim(),
        mapsQuery: projMapsQueryInput.value.trim(),
        mapsUrl: projMapsUrlInput.value.trim(),
        desc: projDescInput.value.trim(),
        unitArea: projUnitArea.value.trim(),
        availability: projAvailability.value.trim(),
        progress: {
          percent: Number(projProgressPct.value),
          label: projProgressLabel.value.trim(),
          note: projProgressNote.value.trim(),
        },
        specs: collectSpecs(),
      },
    };

    submitOnboardBtn.disabled = true;
    submitOnboardBtn.textContent = 'Running onboarding & map geocoding…';

    try {
      const res = await apiFetch('/api/onboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      showOnboardSuccess(res);
      await loadInventory();
      announceStatus('Project onboarded successfully and maps updated.');
    } catch (err) {
      const msg = err.message || 'Onboarding failed.';
      showAlert(onboardAlert, msg, 'error');
      if (err.payload?.log) {
        onboardLogPre.textContent = err.payload.log;
      }
    } finally {
      submitOnboardBtn.disabled = false;
      submitOnboardBtn.textContent = 'Place PDF in data/ & Run Onboard Script';
    }
  });

  function showOnboardSuccess(res) {
    const r = res.result || {};
    const entry = r.entry || {};
    resultHeading.textContent = `"${entry.name || 'Project'}" (${entry.id || ''}) Onboarded`;
    resultSubtitle.textContent = `Placed PDF at ${res.placedLoosePdf}, processed via scripts/onboard.js, synced JS/JSON, and archived original PDF to ${r.archivedPdf || 'data/Processed/'}.`;

    createdFilesList.innerHTML = '';
    (r.createdFiles || []).forEach((filePath) => {
      const li = document.createElement('li');
      li.textContent = filePath;
      createdFilesList.appendChild(li);
    });

    onboardLogPre.textContent = res.log || '';

    if (r.mapEmbedUrl) {
      resultMapWrap.hidden = false;
      resultMapFrame.src = r.mapEmbedUrl;
      resultMapUrlText.textContent = r.mapEmbedUrl;
    } else {
      resultMapWrap.hidden = true;
      resultMapFrame.src = '';
      resultMapUrlText.textContent =
        'No coordinates resolved automatically (you can refine Maps Query / Share URL and re-run Resolve Maps).';
    }

    onboardingWorkspace.hidden = true;
    resultCard.hidden = false;
    resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function resetWizard() {
    inspectForm.reset();
    onboardForm.reset();
    selectedFileName.hidden = true;
    onboardingWorkspace.hidden = true;
    resultCard.hidden = true;
    hideAlert(inspectAlert);
    hideAlert(onboardAlert);
    state.inspection = null;
    state.buildingSelection = { mode: 'auto', filename: null, dataUrl: null, previewUrl: '' };
  }

  resetWizardBtn.addEventListener('click', resetWizard);
  onboardAnotherBtn.addEventListener('click', resetWizard);

  // ── Inventory & Maps Management ────────────────────────────────────────────

  async function loadInventory() {
    try {
      const data = await apiFetch('/api/projects');
      const completed = data.completed || [];
      const ongoing = data.ongoing || [];
      const maps = data.maps || {};
      const looseCompleted = data.loosePdfs?.completed || [];
      const looseOngoing = data.loosePdfs?.ongoing || [];

      state.existingIds = new Set(data.existingIds || []);

      statCompleted.textContent = String(completed.length);
      statOngoing.textContent = String(ongoing.length);
      statMaps.textContent = String(Object.keys(maps).length);
      statLoose.textContent = String(looseCompleted.length + looseOngoing.length);

      if (looseCompleted.length || looseOngoing.length) {
        const items = [
          ...looseCompleted.map((f) => `data/Completed/${f}`),
          ...looseOngoing.map((f) => `data/Ongoing/${f}`),
        ];
        showAlert(
          loosePdfsNotice,
          `Loose PDF(s) detected in data folder waiting to be onboarded: ${items.join(', ')}`,
          'warn'
        );
      } else {
        hideAlert(loosePdfsNotice);
      }

      renderInventoryGrid(invOngoingGrid, ongoing, maps, true);
      renderInventoryGrid(invCompletedGrid, completed, maps, false);
    } catch {
      // handled by apiFetch on 401
    }
  }

  function renderInventoryGrid(container, projects, maps, isOngoing) {
    container.innerHTML = '';
    projects.forEach((p) => {
      const card = document.createElement('article');
      card.className = 'inv-card';

      const img = document.createElement('img');
      img.src = `/preview/${p.dataDir}/building.png`;
      img.alt = p.name;
      img.loading = 'lazy';

      const body = document.createElement('div');
      body.className = 'inv-card-body';

      const title = document.createElement('div');
      title.className = 'inv-card-title';
      title.textContent = p.name;

      const idMeta = document.createElement('div');
      idMeta.className = 'inv-card-meta';
      idMeta.textContent = `ID: ${p.id}`;

      const locMeta = document.createElement('div');
      locMeta.className = 'inv-card-meta';
      locMeta.textContent = `📍 ${p.shortLoc}`;

      const pin = document.createElement('span');
      const hasMap = Boolean(maps[p.id]);
      pin.className = `pin-badge ${hasMap ? 'pin-ok' : 'pin-missing'}`;
      pin.textContent = hasMap ? '✔ Map pin in maps.js' : '⚠ Missing from maps.js';

      body.appendChild(title);
      body.appendChild(idMeta);
      body.appendChild(locMeta);
      if (isOngoing && p.progress) {
        const progMeta = document.createElement('div');
        progMeta.className = 'inv-card-meta';
        progMeta.textContent = `Progress: ${p.progress.percent}% — ${p.progress.label}`;
        body.appendChild(progMeta);
      }
      body.appendChild(pin);

      card.appendChild(img);
      card.appendChild(body);
      container.appendChild(card);
    });
  }

  refreshMapsBtn.addEventListener('click', async () => {
    hideAlert(mapsRefreshStatus);
    refreshMapsBtn.disabled = true;
    refreshMapsBtn.textContent = '↻ Resolving map coordinates…';
    try {
      const res = await apiFetch('/api/resolve-maps', { method: 'POST' });
      showAlert(
        mapsRefreshStatus,
        `Refreshed data/projects/maps.js (${res.count} project map pins resolved).`,
        'success'
      );
      await loadInventory();
    } catch (err) {
      showAlert(mapsRefreshStatus, err.message, 'error');
    } finally {
      refreshMapsBtn.disabled = false;
      refreshMapsBtn.textContent = '↻ Refresh All Map Coordinates';
    }
  });

  // ── Bootstrap ──────────────────────────────────────────────────────────────

  async function init() {
    try {
      const sess = await apiFetch('/api/auth/session');
      if (sess.authenticated) {
        state.csrfToken = sess.csrfToken;
        showDashboard(sess.username);
        return;
      }
    } catch {
      // fall through to login gate
    }
    showLoginGate();
  }

  init();
})();
