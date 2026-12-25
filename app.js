/**
 * ============================================================================
 * FRONTEND LOGIC - SiLapor Sarpras (E-Lapor Fasilitas Sekolah)
 * Terintegrasi dengan Google Apps Script Web App API (Tahap 1)
 * ============================================================================
 */

const API_URL =
  'https://script.google.com/macros/s/AKfycbzkTCZAE5IJfmJLnI9veqTCgDgbrBYLYdkO6ZOXjvpRuPaAwozMUrmNxUw_Gz-4P_k32w/exec';

const IMAGE_COMPRESSION = {
  MAX_WIDTH: 800,
  JPEG_QUALITY: 0.7,
};

const DEFAULT_REFERENCES = {
  lokasi: [
    'Ruang Kelas X-A',
    'Lab Komputer 1',
    'Perpustakaan',
    'Toilet Siswa',
    'Lapangan',
  ],
  kategori: [
    'Kelistrikan',
    'Elektronik / Proyektor',
    'Meubelair (Meja/Kursi)',
    'Sanitasi / Air',
    'Bangunan',
  ],
};

const STATUS_OPTIONS = ['Semua', 'Menunggu', 'Diproses', 'Selesai', 'Ditolak'];
const ADMIN_SESSION_KEY = 'silapor_admin_session_v1';

const state = {
  activeTab: 'lapor',
  reports: [],
  references: { lokasi: [], kategori: [] },
  isLoadingReports: false,
  publicStatusFilter: 'Semua',
  publicSearch: '',
  adminSession: null,
  adminFilters: {
    search: '',
    status: 'Semua',
    kategori: 'Semua',
    urgensi: 'Semua',
  },
  reportPhoto: null, // { base64, mimeType, fileName, originalSize, compressedSize, width, height }
  adminFinishPhoto: null, // { base64, mimeType, fileName, ... }
  lastCreatedTicketId: '',
};

/* ============================================================================
 * INISIALISASI APLIKASI
 * ============================================================================ */

document.addEventListener('DOMContentLoaded', () => {
  restoreAdminSession();
  bindNavigationEvents();
  bindReportFormEvents();
  bindTrackAndPublicEvents();
  bindAdminEvents();
  bindModalEvents();

  renderStatusFilterChips();
  loadReferences();
  loadReports({ silent: true });

  // Sinkronisasi tab dari hash URL (opsional: #lacak / #admin)
  const initialHash = window.location.hash.replace('#', '').toLowerCase();
  if (['lapor', 'lacak', 'admin'].includes(initialHash)) {
    switchTab(initialHash);
  }
});

/* ============================================================================
 * KOMUNIKASI API (GET & POST CORS-SAFE)
 * ============================================================================ */

async function apiGet(params = {}) {
  const url = new URL(API_URL);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      url.searchParams.set(key, String(value));
    }
  });

  const response = await fetch(url.toString(), {
    method: 'GET',
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error('Gagal menghubungi server (HTTP ' + response.status + ').');
  }

  return parseGasJsonResponse(response);
}

/**
 * Menggunakan header Content-Type: text/plain;charset=utf-8 agar tidak memicu
 * preflight CORS (OPTIONS) saat memanggil Google Apps Script Web App.
 */
async function apiPost(payload) {
  const response = await fetch(API_URL, {
    method: 'POST',
    redirect: 'follow',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error('Gagal mengirim data ke server (HTTP ' + response.status + ').');
  }

  return parseGasJsonResponse(response);
}

async function parseGasJsonResponse(response) {
  const rawText = await response.text();
  try {
    return JSON.parse(rawText);
  } catch (err) {
    throw new Error('Respons server bukan JSON yang valid. Periksa status deployment Apps Script.');
  }
}

/* ============================================================================
 * LOAD REFERENSI & DAFTAR LAPORAN
 * ============================================================================ */

async function loadReferences() {
  try {
    const res = await apiGet({ action: 'getReferences' });
    if (res.success && res.data) {
      const lokasi = Array.isArray(res.data.lokasi) && res.data.lokasi.length > 0
        ? res.data.lokasi
        : DEFAULT_REFERENCES.lokasi;
      const kategori = Array.isArray(res.data.kategori) && res.data.kategori.length > 0
        ? res.data.kategori
        : DEFAULT_REFERENCES.kategori;
      state.references = { lokasi, kategori };
    } else {
      state.references = { ...DEFAULT_REFERENCES };
    }
  } catch (err) {
    state.references = { ...DEFAULT_REFERENCES };
    showToast('Menggunakan daftar lokasi & kategori default (gagal memuat server).', 'warning');
  }

  populateReferenceSelects();
}

function populateReferenceSelects() {
  const lokasiEl = document.getElementById('lokasi');
  const kategoriEl = document.getElementById('kategori');
  const adminKategoriEl = document.getElementById('admin-filter-kategori');

  const prevLokasi = lokasiEl.value;
  const prevKategori = kategoriEl.value;
  const prevAdminKategori = adminKategoriEl.value;

  lokasiEl.innerHTML =
    '<option value="">— Pilih lokasi / ruangan —</option>' +
    state.references.lokasi
      .map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`)
      .join('');
  if (prevLokasi) lokasiEl.value = prevLokasi;

  kategoriEl.innerHTML =
    '<option value="">— Pilih kategori kerusakan —</option>' +
    state.references.kategori
      .map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`)
      .join('');
  if (prevKategori) kategoriEl.value = prevKategori;

  // Gabungkan referensi + kategori unik yang sudah ada pada laporan
  const allKategori = [...state.references.kategori];
  state.reports.forEach((rep) => {
    const kat = String(rep.Kategori || '').trim();
    if (kat && !allKategori.includes(kat)) allKategori.push(kat);
  });

  adminKategoriEl.innerHTML =
    '<option value="Semua">Semua Kategori</option>' +
    allKategori
      .map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`)
      .join('');
  if (prevAdminKategori && allKategori.includes(prevAdminKategori)) {
    adminKategoriEl.value = prevAdminKategori;
  }
}

async function loadReports({ silent = false } = {}) {
  const refreshIcon = document.getElementById('refresh-global-icon');
  if (refreshIcon) refreshIcon.classList.add('animate-spin');

  state.isLoadingReports = true;
  if (!silent || state.reports.length === 0) {
    renderPublicReportsSkeleton();
    renderAdminReportsSkeleton();
  }

  try {
    const res = await apiGet({ action: 'getReports' });
    if (!res.success) {
      throw new Error(res.message || 'Gagal memuat daftar laporan.');
    }
    state.reports = Array.isArray(res.data) ? res.data : [];
    setConnectionStatus(true);
    populateReferenceSelects();
    renderPublicReports();
    renderAdminDashboard();

    if (!silent) {
      showToast('Data laporan berhasil diperbarui.', 'success');
    }
  } catch (err) {
    setConnectionStatus(false);
    if (!silent) {
      showToast(err.message || 'Tidak dapat memuat laporan.', 'error');
    }
    renderReportsLoadError(err.message);
  } finally {
    state.isLoadingReports = false;
    if (refreshIcon) refreshIcon.classList.remove('animate-spin');
  }
}

function setConnectionStatus(isOnline) {
  const badge = document.getElementById('connection-badge');
  if (!badge) return;
  if (isOnline) {
    badge.className =
      'hidden sm:inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/70';
    badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Online';
  } else {
    badge.className =
      'hidden sm:inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full bg-rose-50 text-rose-700 border border-rose-200/70';
    badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>Terputus';
  }
}

/* ============================================================================
 * NAVIGASI BOTTOM BAR
 * ============================================================================ */

function bindNavigationEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
    });
  });

  document.getElementById('btn-refresh-global').addEventListener('click', () => {
    loadReports({ silent: false });
    loadReferences();
  });
}

function switchTab(tabName) {
  if (!['lapor', 'lacak', 'admin'].includes(tabName)) return;
  state.activeTab = tabName;

  // Toggle panels
  document.getElementById('view-lapor').classList.toggle('hidden', tabName !== 'lapor');
  document.getElementById('view-lacak').classList.toggle('hidden', tabName !== 'lacak');
  document.getElementById('view-admin').classList.toggle('hidden', tabName !== 'admin');

  // Active nav styling
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    const pill = btn.querySelector('.nav-pill');
    if (isActive) {
      btn.classList.remove('text-slate-500', 'font-semibold', 'hover:text-slate-800');
      btn.classList.add('text-blue-600', 'font-bold');
      pill.classList.remove('bg-transparent');
      pill.classList.add('bg-blue-50');
    } else {
      btn.classList.remove('text-blue-600', 'font-bold');
      btn.classList.add('text-slate-500', 'font-semibold', 'hover:text-slate-800');
      pill.classList.remove('bg-blue-50');
      pill.classList.add('bg-transparent');
    }
  });

  if (tabName === 'lacak') {
    renderPublicReports();
  } else if (tabName === 'admin') {
    syncAdminView();
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
  history.replaceState(null, '', '#' + tabName);
}

/* ============================================================================
 * KOMPRESI FOTO OTOMATIS (HTML5 Canvas: maks. lebar 800px, JPEG quality 0.7)
 * ============================================================================ */

function compressImageFile(
  file,
  maxWidth = IMAGE_COMPRESSION.MAX_WIDTH,
  quality = IMAGE_COMPRESSION.JPEG_QUALITY
) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('File yang dipilih harus berupa gambar (JPG/PNG/WebP).'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.onload = (event) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak dapat diproses oleh browser.'));
      img.onload = () => {
        let targetWidth = img.naturalWidth || img.width;
        let targetHeight = img.naturalHeight || img.height;

        if (targetWidth > maxWidth) {
          const ratio = maxWidth / targetWidth;
          targetWidth = maxWidth;
          targetHeight = Math.round(targetHeight * ratio);
        }

        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;

        const ctx = canvas.getContext('2d');
        // Isi latar putih agar gambar PNG transparan tidak menjadi hitam saat diubah ke JPEG
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetWidth, targetHeight);
        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64Body = dataUrl.split(',')[1] || '';
        const approxCompressedBytes = Math.round((base64Body.length * 3) / 4);

        const cleanBaseName = (file.name || 'foto_laporan').replace(/\.[^/.]+$/, '');
        resolve({
          dataUrl,
          base64: dataUrl,
          mimeType: 'image/jpeg',
          fileName: cleanBaseName + '.jpg',
          originalSize: file.size,
          compressedSize: approxCompressedBytes,
          width: targetWidth,
          height: targetHeight,
        });
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return (bytes / 1024).toFixed(0) + ' KB';
  }
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

/* ============================================================================
 * VIEW 1: FORM LAPORAN KERUSAKAN
 * ============================================================================ */

function bindReportFormEvents() {
  const form = document.getElementById('report-form');
  const cameraInput = document.getElementById('foto-camera-input');
  const galleryInput = document.getElementById('foto-gallery-input');

  document.getElementById('btn-open-camera').addEventListener('click', () => cameraInput.click());
  document.getElementById('btn-open-gallery').addEventListener('click', () => galleryInput.click());
  document.getElementById('btn-change-foto').addEventListener('click', () => galleryInput.click());
  document.getElementById('btn-remove-foto').addEventListener('click', clearReportPhoto);

  cameraInput.addEventListener('change', (e) => handleReportPhotoSelected(e.target));
  galleryInput.addEventListener('change', (e) => handleReportPhotoSelected(e.target));

  // Clear inline validation error when user interacts
  ['namaPelapor', 'kelasPeran', 'lokasi', 'kategori', 'deskripsi'].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener('input', () => clearFieldError(el));
    el.addEventListener('change', () => clearFieldError(el));
  });

  form.addEventListener('submit', handleReportSubmit);

  // Success modal actions
  document.getElementById('btn-copy-ticket').addEventListener('click', async () => {
    if (!state.lastCreatedTicketId) return;
    try {
      await navigator.clipboard.writeText(state.lastCreatedTicketId);
      showToast('Kode tiket ' + state.lastCreatedTicketId + ' disalin!', 'success');
    } catch {
      showToast('Tidak dapat menyalin otomatis. Silakan salin manual.', 'warning');
    }
  });

  document.getElementById('btn-track-after-submit').addEventListener('click', () => {
    closeModal('modal-success');
    const ticketId = state.lastCreatedTicketId;
    switchTab('lacak');
    if (ticketId) {
      document.getElementById('track-input').value = ticketId;
      trackTicketById(ticketId);
    }
  });

  document.getElementById('btn-close-success').addEventListener('click', () => {
    closeModal('modal-success');
  });
}

async function handleReportPhotoSelected(inputEl) {
  const file = inputEl.files && inputEl.files[0];
  if (!file) return;

  const pickerBox = document.getElementById('foto-picker-box');
  const compressingBox = document.getElementById('foto-compressing');
  const previewBox = document.getElementById('foto-preview-box');

  pickerBox.classList.add('hidden');
  previewBox.classList.add('hidden');
  compressingBox.classList.remove('hidden');

  try {
    const compressed = await compressImageFile(file);
    state.reportPhoto = compressed;

    document.getElementById('foto-preview-img').src = compressed.dataUrl;
    document.getElementById('foto-preview-meta').textContent =
      `Siap kirim: ${formatFileSize(compressed.originalSize)} → ${formatFileSize(compressed.compressedSize)}`;
    document.getElementById('foto-preview-dims').textContent =
      `Resolusi ${compressed.width}×${compressed.height} px • JPEG 70%`;

    compressingBox.classList.add('hidden');
    previewBox.classList.remove('hidden');
  } catch (err) {
    compressingBox.classList.add('hidden');
    pickerBox.classList.remove('hidden');
    showToast(err.message || 'Gagal memproses foto.', 'error');
  } finally {
    // Reset input so selecting the same photo again triggers change event
    inputEl.value = '';
  }
}

function clearReportPhoto() {
  state.reportPhoto = null;
  document.getElementById('foto-camera-input').value = '';
  document.getElementById('foto-gallery-input').value = '';
  document.getElementById('foto-preview-img').src = '';
  document.getElementById('foto-preview-box').classList.add('hidden');
  document.getElementById('foto-compressing').classList.add('hidden');
  document.getElementById('foto-picker-box').classList.remove('hidden');
}

function validateReportForm() {
  const fields = [
    { id: 'namaPelapor', message: 'Nama lengkap wajib diisi.' },
    { id: 'kelasPeran', message: 'Kelas atau status wajib diisi.' },
    { id: 'lokasi', message: 'Pilih lokasi/ruangan kerusakan.' },
    { id: 'kategori', message: 'Pilih kategori kerusakan.' },
    { id: 'deskripsi', message: 'Tuliskan deskripsi kerusakan minimal 5 karakter.', minLen: 5 },
  ];

  let firstInvalid = null;

  fields.forEach(({ id, message, minLen }) => {
    const el = document.getElementById(id);
    const val = el.value.trim();
    if (!val || (minLen && val.length < minLen)) {
      setFieldError(el, message);
      if (!firstInvalid) firstInvalid = el;
    } else {
      clearFieldError(el);
    }
  });

  if (firstInvalid) {
    firstInvalid.focus();
    firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return false;
  }

  return true;
}

function getFieldErrorElement(inputEl) {
  return (
    inputEl.parentElement.querySelector(':scope > .field-error') ||
    (inputEl.parentElement.parentElement &&
      inputEl.parentElement.parentElement.querySelector(':scope > .field-error'))
  );
}

function setFieldError(inputEl, message) {
  inputEl.classList.add('border-rose-500', 'ring-2', 'ring-rose-500/15');
  inputEl.classList.remove('border-slate-300');
  const errEl = getFieldErrorElement(inputEl);
  if (errEl) {
    errEl.textContent = message;
    errEl.classList.remove('hidden');
  }
}

function clearFieldError(inputEl) {
  inputEl.classList.remove('border-rose-500', 'ring-2', 'ring-rose-500/15');
  inputEl.classList.add('border-slate-300');
  const errEl = getFieldErrorElement(inputEl);
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
}

async function handleReportSubmit(event) {
  event.preventDefault();
  if (!validateReportForm()) {
    showToast('Mohon lengkapi semua kolom wajib terlebih dahulu.', 'warning');
    return;
  }

  const urgensiChecked = document.querySelector('input[name="urgensi"]:checked');
  const payload = {
    action: 'createReport',
    namaPelapor: document.getElementById('namaPelapor').value.trim(),
    kelasPeran: document.getElementById('kelasPeran').value.trim(),
    lokasi: document.getElementById('lokasi').value.trim(),
    kategori: document.getElementById('kategori').value.trim(),
    urgensi: urgensiChecked ? urgensiChecked.value : 'Sedang',
    deskripsi: document.getElementById('deskripsi').value.trim(),
  };

  if (state.reportPhoto) {
    payload.fotoBase64 = state.reportPhoto.base64;
    payload.fotoMimeType = state.reportPhoto.mimeType;
    payload.fotoName = state.reportPhoto.fileName;
  }

  const submitBtn = document.getElementById('btn-submit-report');
  submitBtn.disabled = true;
  showLoading(
    'Mengirim Laporan...',
    state.reportPhoto ? 'Mengunggah foto & mencatat tiket' : 'Menyimpan data ke sistem'
  );

  try {
    const res = await apiPost(payload);
    if (!res.success || !res.data) {
      throw new Error(res.message || 'Gagal mengirim laporan.');
    }

    const created = res.data;
    state.lastCreatedTicketId = created.ID_Tiket || '';
    state.reports.unshift(created);
    setConnectionStatus(true);

    // Reset form
    document.getElementById('report-form').reset();
    clearReportPhoto();

    // Tampilkan modal sukses tiket
    document.getElementById('success-ticket-id').textContent = state.lastCreatedTicketId;
    openModal('modal-success');

    // Segarkan tampilan daftar di latar belakang
    renderPublicReports();
    renderAdminDashboard();
  } catch (err) {
    showToast(err.message || 'Terjadi kesalahan saat mengirim laporan.', 'error');
  } finally {
    submitBtn.disabled = false;
    hideLoading();
  }
}

/* ============================================================================
 * VIEW 2: LACAK TIKET & DAFTAR LAPORAN PUBLIK
 * ============================================================================ */

function bindTrackAndPublicEvents() {
  document.getElementById('track-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const ticketId = document.getElementById('track-input').value.trim();
    if (!ticketId) {
      showToast('Masukkan nomor tiket terlebih dahulu.', 'warning');
      return;
    }
    trackTicketById(ticketId);
  });

  document.getElementById('public-search').addEventListener('input', (e) => {
    state.publicSearch = e.target.value.trim().toLowerCase();
    renderPublicReports();
  });
}

async function trackTicketById(ticketId) {
  const resultBox = document.getElementById('track-result');
  const btn = document.getElementById('btn-track-ticket');

  btn.disabled = true;
  resultBox.classList.remove('hidden');
  resultBox.innerHTML = `
    <div class="rounded-xl border border-slate-200 bg-slate-50 p-4 flex items-center gap-3 text-sm text-slate-600">
      <svg class="w-4 h-4 animate-spin text-blue-600 shrink-0" fill="none" viewBox="0 0 24 24">
        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
      </svg>
      Mencari laporan <strong>${escapeHtml(ticketId)}</strong>...
    </div>
  `;

  try {
    const res = await apiGet({ action: 'trackReport', ticketId });
    if (!res.success || !res.data) {
      resultBox.innerHTML = `
        <div class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 flex items-start gap-2.5">
          <svg class="w-5 h-5 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <div>
            <p class="font-bold">Tiket tidak ditemukan</p>
            <p class="text-xs mt-0.5">${escapeHtml(res.message || 'Periksa kembali penulisan kode tiket Anda.')}</p>
          </div>
        </div>
      `;
      return;
    }

    const r = res.data;
    resultBox.innerHTML = buildTrackResultHtml(r);
  } catch (err) {
    resultBox.innerHTML = `
      <div class="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        ${escapeHtml(err.message || 'Gagal melacak tiket.')}
      </div>
    `;
  } finally {
    btn.disabled = false;
  }
}

function buildTrackResultHtml(r) {
  const status = r.Status || 'Menunggu';
  const stepIndex = getStatusStepIndex(status);
  const isRejected = status === 'Ditolak';

  const timelineHtml = isRejected
    ? `
      <div class="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 flex items-center gap-2">
        <span class="w-2 h-2 rounded-full bg-rose-500"></span>
        Laporan Ditolak — lihat catatan admin di bawah untuk alasan lengkap.
      </div>
    `
    : `
      <div class="grid grid-cols-3 gap-2 pt-1">
        ${['Menunggu', 'Diproses', 'Selesai']
          .map((label, idx) => {
            const done = stepIndex >= idx;
            return `
              <div class="text-center">
                <div class="h-1.5 rounded-full ${done ? 'bg-blue-600' : 'bg-slate-200'} mb-1.5"></div>
                <span class="text-[11px] font-bold ${done ? 'text-blue-700' : 'text-slate-400'}">${label}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;

  const awalImg = isSafeImageUrl(r.URL_Foto_Awal)
    ? `
      <button type="button" onclick="openLightbox('${escapeAttr(r.URL_Foto_Awal)}')" class="group relative overflow-hidden rounded-lg border border-slate-200 bg-slate-100 aspect-video text-left">
        <img src="${escapeAttr(r.URL_Foto_Awal)}" alt="Foto kerusakan awal" loading="lazy" onerror="handleBrokenImage(this)" class="w-full h-full object-cover group-hover:scale-105 transition" />
        <span class="absolute bottom-1.5 left-1.5 text-[10px] font-bold bg-slate-900/75 text-white px-2 py-0.5 rounded-md">Foto Awal</span>
      </button>
    `
    : '';

  const selesaiImg = isSafeImageUrl(r.URL_Foto_Selesai)
    ? `
      <button type="button" onclick="openLightbox('${escapeAttr(r.URL_Foto_Selesai)}')" class="group relative overflow-hidden rounded-lg border border-emerald-200 bg-emerald-50 aspect-video text-left">
        <img src="${escapeAttr(r.URL_Foto_Selesai)}" alt="Foto hasil perbaikan" loading="lazy" onerror="handleBrokenImage(this)" class="w-full h-full object-cover group-hover:scale-105 transition" />
        <span class="absolute bottom-1.5 left-1.5 text-[10px] font-bold bg-emerald-700/85 text-white px-2 py-0.5 rounded-md">Hasil Perbaikan</span>
      </button>
    `
    : '';

  const photosBlock =
    awalImg || selesaiImg
      ? `<div class="grid grid-cols-1 ${awalImg && selesaiImg ? 'sm:grid-cols-2' : ''} gap-2.5">${awalImg}${selesaiImg}</div>`
      : '';

  return `
    <div class="rounded-xl border border-blue-200 bg-blue-50/40 p-4 space-y-3.5">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p class="text-[11px] font-semibold text-blue-600 uppercase tracking-wider">Hasil Pelacakan</p>
          <p class="text-base font-extrabold text-slate-900">${escapeHtml(r.ID_Tiket)}</p>
          <p class="text-xs text-slate-500">Dilaporkan: ${escapeHtml(formatDisplayDate(r.Tanggal_Lapor))}</p>
        </div>
        <div class="flex items-center gap-1.5">
          ${renderUrgencyBadge(r.Urgensi)}
          ${renderStatusBadge(status)}
        </div>
      </div>

      ${timelineHtml}

      <div class="bg-white rounded-xl border border-slate-200/80 p-3.5 space-y-2 text-xs sm:text-sm">
        <div class="flex flex-wrap gap-x-4 gap-y-1 text-slate-600">
          <span><strong class="text-slate-800">Lokasi:</strong> ${escapeHtml(r.Lokasi)}</span>
          <span><strong class="text-slate-800">Kategori:</strong> ${escapeHtml(r.Kategori)}</span>
        </div>
        <p class="text-slate-700 leading-relaxed">${escapeHtml(r.Deskripsi)}</p>
        <p class="text-xs text-slate-500">Pelapor: ${escapeHtml(r.Nama_Pelapor)} (${escapeHtml(r.Kelas_Peran)})</p>
      </div>

      ${
        r.Catatan_Admin
          ? `
        <div class="rounded-xl bg-white border border-slate-200/80 p-3.5 text-xs sm:text-sm">
          <p class="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Catatan Tim Sarpras</p>
          <p class="text-slate-800 font-medium">${escapeHtml(r.Catatan_Admin)}</p>
          ${r.Tanggal_Update ? `<p class="text-[11px] text-slate-400 mt-1.5">Diperbarui: ${escapeHtml(formatDisplayDate(r.Tanggal_Update))}</p>` : ''}
        </div>
      `
          : ''
      }

      ${photosBlock}
    </div>
  `;
}

function renderStatusFilterChips() {
  const pubContainer = document.getElementById('public-status-filters');
  const adminContainer = document.getElementById('admin-status-pills');

  const counts = getStatusCounts(state.reports);

  pubContainer.innerHTML = STATUS_OPTIONS.map((status) => {
    const active = state.publicStatusFilter === status;
    const count = status === 'Semua' ? state.reports.length : counts[status] || 0;
    return `
      <button
        type="button"
        data-public-status="${status}"
        class="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold border transition ${
          active
            ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
            : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
        }"
      >
        <span>${status}</span>
        <span class="px-1.5 py-0.5 rounded-full text-[10px] ${
          active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
        }">${count}</span>
      </button>
    `;
  }).join('');

  pubContainer.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.publicStatusFilter = btn.dataset.publicStatus;
      renderStatusFilterChips();
      renderPublicReports();
    });
  });

  if (adminContainer) {
    adminContainer.innerHTML = STATUS_OPTIONS.map((status) => {
      const active = state.adminFilters.status === status;
      const count = status === 'Semua' ? state.reports.length : counts[status] || 0;
      return `
        <button
          type="button"
          data-admin-status="${status}"
          class="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold border transition ${
            active
              ? 'bg-slate-900 text-white border-slate-900'
              : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-slate-300'
          }"
        >
          <span>${status}</span>
          <span class="text-[10px] ${active ? 'text-slate-300' : 'text-slate-400'}">${count}</span>
        </button>
      `;
    }).join('');

    adminContainer.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.adminFilters.status = btn.dataset.adminStatus;
        document.getElementById('admin-filter-status').value = state.adminFilters.status;
        renderStatusFilterChips();
        renderAdminReportsList();
      });
    });
  }
}

function renderPublicReportsSkeleton() {
  const container = document.getElementById('public-reports-list');
  container.innerHTML = [1, 2, 3, 4]
    .map(
      () => `
      <div class="bg-white rounded-2xl border border-slate-200/80 p-4 animate-pulse space-y-3">
        <div class="flex justify-between">
          <div class="h-4 w-28 bg-slate-200 rounded"></div>
          <div class="h-5 w-16 bg-slate-200 rounded-full"></div>
        </div>
        <div class="h-3.5 w-3/4 bg-slate-200 rounded"></div>
        <div class="h-3 w-full bg-slate-100 rounded"></div>
        <div class="h-3 w-2/3 bg-slate-100 rounded"></div>
      </div>
    `
    )
    .join('');
}

function renderPublicReports() {
  renderStatusFilterChips();
  const container = document.getElementById('public-reports-list');

  const filtered = state.reports.filter((r) => {
    if (state.publicStatusFilter !== 'Semua' && r.Status !== state.publicStatusFilter) {
      return false;
    }
    if (state.publicSearch) {
      const haystack = [
        r.ID_Tiket,
        r.Nama_Pelapor,
        r.Lokasi,
        r.Kategori,
        r.Deskripsi,
        r.Status,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(state.publicSearch)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="md:col-span-2 bg-white rounded-2xl border border-slate-200/80 p-8 text-center">
        <p class="text-sm font-bold text-slate-700">Belum ada laporan yang sesuai</p>
        <p class="text-xs text-slate-500 mt-1">Coba ubah kata kunci pencarian atau filter status.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filtered
    .map((r) => {
      const hasThumb = isSafeImageUrl(r.URL_Foto_Awal);
      return `
        <article
          onclick="openPublicDetailModal('${escapeAttr(r.ID_Tiket)}')"
          class="cursor-pointer bg-white rounded-2xl border border-slate-200/80 hover:border-blue-300 shadow-soft p-4 flex flex-col gap-3 transition active:scale-[0.99]"
        >
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="text-xs font-extrabold text-blue-600 tracking-wide">${escapeHtml(r.ID_Tiket)}</p>
              <p class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(formatDisplayDate(r.Tanggal_Lapor))}</p>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              ${renderUrgencyBadge(r.Urgensi)}
              ${renderStatusBadge(r.Status)}
            </div>
          </div>

          <div class="flex gap-3">
            ${
              hasThumb
                ? `<img src="${escapeAttr(r.URL_Foto_Awal)}" alt="Foto ${escapeAttr(r.Lokasi)}" loading="lazy" onerror="handleBrokenImage(this)" class="w-16 h-16 rounded-xl object-cover border border-slate-200 shrink-0 bg-slate-100" />`
                : ''
            }
            <div class="min-w-0 flex-1">
              <p class="text-sm font-bold text-slate-900 truncate">${escapeHtml(r.Lokasi)}</p>
              <p class="text-[11px] font-semibold text-slate-500 mb-1">${escapeHtml(r.Kategori)}</p>
              <p class="text-xs text-slate-600 line-clamp-2 leading-relaxed">${escapeHtml(r.Deskripsi)}</p>
            </div>
          </div>

          <div class="flex items-center justify-between pt-2.5 border-t border-slate-100 text-[11px] text-slate-500">
            <span class="truncate">${escapeHtml(r.Nama_Pelapor)} • ${escapeHtml(r.Kelas_Peran)}</span>
            <span class="font-bold text-blue-600 shrink-0">Detail →</span>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderReportsLoadError(message) {
  const pubContainer = document.getElementById('public-reports-list');
  const html = `
    <div class="md:col-span-2 bg-rose-50 rounded-2xl border border-rose-200 p-6 text-center space-y-2.5">
      <p class="text-sm font-bold text-rose-700">Gagal memuat data laporan</p>
      <p class="text-xs text-rose-600">${escapeHtml(message || 'Periksa koneksi internet Anda.')}</p>
      <button
        type="button"
        onclick="loadReports({ silent: false })"
        class="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold px-4 py-2 hover:bg-rose-700 transition"
      >
        Coba Lagi
      </button>
    </div>
  `;
  pubContainer.innerHTML = html;
  const adminContainer = document.getElementById('admin-reports-container');
  if (adminContainer) adminContainer.innerHTML = html;
}

function openPublicDetailModal(ticketId) {
  const report = state.reports.find((r) => String(r.ID_Tiket) === String(ticketId));
  if (!report) return;

  document.getElementById('detail-ticket-id').textContent = report.ID_Tiket;
  document.getElementById('modal-detail-body').innerHTML = buildTrackResultHtml(report);
  openModal('modal-detail');
}

/* ============================================================================
 * VIEW 3: LOGIN & DASHBOARD ADMIN SARPRAS
 * ============================================================================ */

function restoreAdminSession() {
  try {
    const saved = sessionStorage.getItem(ADMIN_SESSION_KEY);
    if (saved) {
      state.adminSession = JSON.parse(saved);
    }
  } catch {
    state.adminSession = null;
  }
}

function syncAdminView() {
  const loginBox = document.getElementById('admin-login-box');
  const dashBox = document.getElementById('admin-dashboard-box');

  if (state.adminSession && state.adminSession.username) {
    loginBox.classList.add('hidden');
    dashBox.classList.remove('hidden');
    document.getElementById('admin-welcome-name').textContent =
      state.adminSession.namaLengkap || state.adminSession.username;
    renderAdminDashboard();
  } else {
    dashBox.classList.add('hidden');
    loginBox.classList.remove('hidden');
  }
}

function bindAdminEvents() {
  document.getElementById('admin-login-form').addEventListener('submit', handleAdminLogin);

  document.getElementById('btn-toggle-password').addEventListener('click', () => {
    const input = document.getElementById('admin-password');
    const isPassword = input.type === 'password';
    input.type = isPassword ? 'text' : 'password';
    document.getElementById('eye-icon-open').classList.toggle('hidden', isPassword);
    document.getElementById('eye-icon-closed').classList.toggle('hidden', !isPassword);
  });

  document.getElementById('btn-admin-logout').addEventListener('click', () => {
    state.adminSession = null;
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    document.getElementById('admin-login-form').reset();
    syncAdminView();
    showToast('Anda telah keluar dari mode Admin.', 'info');
  });

  document.getElementById('btn-admin-print').addEventListener('click', () => {
    document.getElementById('print-meta').textContent =
      'Dicetak oleh: ' +
      (state.adminSession ? state.adminSession.namaLengkap : 'Admin') +
      ' • Tanggal cetak: ' +
      new Date().toLocaleString('id-ID');
    window.print();
  });

  // Admin filters
  document.getElementById('admin-search').addEventListener('input', (e) => {
    state.adminFilters.search = e.target.value.trim().toLowerCase();
    renderAdminReportsList();
  });
  document.getElementById('admin-filter-status').addEventListener('change', (e) => {
    state.adminFilters.status = e.target.value;
    renderStatusFilterChips();
    renderAdminReportsList();
  });
  document.getElementById('admin-filter-kategori').addEventListener('change', (e) => {
    state.adminFilters.kategori = e.target.value;
    renderAdminReportsList();
  });
  document.getElementById('admin-filter-urgensi').addEventListener('change', (e) => {
    state.adminFilters.urgensi = e.target.value;
    renderAdminReportsList();
  });

  // Admin update modal photo picker
  const adminFotoInput = document.getElementById('admin-foto-selesai-input');
  document.getElementById('btn-admin-pick-foto').addEventListener('click', () => adminFotoInput.click());
  document.getElementById('btn-admin-remove-foto').addEventListener('click', clearAdminFinishPhoto);
  adminFotoInput.addEventListener('change', handleAdminFinishPhotoSelected);

  // Admin update form submit
  document.getElementById('admin-update-form').addEventListener('submit', handleAdminUpdateSubmit);
}

async function handleAdminLogin(event) {
  event.preventDefault();
  const username = document.getElementById('admin-username').value.trim();
  const password = document.getElementById('admin-password').value;
  const errBox = document.getElementById('admin-login-error');
  const loginBtn = document.getElementById('btn-admin-login');

  errBox.classList.add('hidden');
  if (!username || !password) {
    errBox.textContent = 'Username dan password wajib diisi.';
    errBox.classList.remove('hidden');
    return;
  }

  loginBtn.disabled = true;
  showLoading('Memverifikasi Akun...', 'Mengecek data admin');

  try {
    const res = await apiPost({ action: 'loginAdmin', username, password });
    if (!res.success || !res.data) {
      throw new Error(res.message || 'Username atau password salah.');
    }

    state.adminSession = res.data;
    sessionStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(res.data));
    syncAdminView();
    showToast('Selamat datang, ' + (res.data.namaLengkap || res.data.username) + '!', 'success');
    loadReports({ silent: true });
  } catch (err) {
    errBox.textContent = err.message || 'Login gagal.';
    errBox.classList.remove('hidden');
  } finally {
    loginBtn.disabled = false;
    hideLoading();
  }
}

function renderAdminDashboard() {
  if (!state.adminSession) return;

  const counts = getStatusCounts(state.reports);
  document.getElementById('stat-total').textContent = state.reports.length;
  document.getElementById('stat-menunggu').textContent = counts.Menunggu || 0;
  document.getElementById('stat-diproses').textContent = counts.Diproses || 0;
  document.getElementById('stat-selesai').textContent = counts.Selesai || 0;

  renderStatusFilterChips();
  renderAdminReportsList();
}

function renderAdminReportsSkeleton() {
  const container = document.getElementById('admin-reports-container');
  if (!container) return;
  container.innerHTML = `
    <div class="bg-white rounded-2xl border border-slate-200/80 p-5 animate-pulse space-y-3">
      <div class="h-4 w-48 bg-slate-200 rounded"></div>
      <div class="h-12 w-full bg-slate-100 rounded-xl"></div>
      <div class="h-12 w-full bg-slate-100 rounded-xl"></div>
      <div class="h-12 w-full bg-slate-100 rounded-xl"></div>
    </div>
  `;
}

function getFilteredAdminReports() {
  return state.reports.filter((r) => {
    const f = state.adminFilters;
    if (f.status !== 'Semua' && r.Status !== f.status) return false;
    if (f.kategori !== 'Semua' && r.Kategori !== f.kategori) return false;
    if (f.urgensi !== 'Semua' && r.Urgensi !== f.urgensi) return false;
    if (f.search) {
      const hay = [
        r.ID_Tiket,
        r.Nama_Pelapor,
        r.Kelas_Peran,
        r.Lokasi,
        r.Kategori,
        r.Deskripsi,
        r.Catatan_Admin,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(f.search)) return false;
    }
    return true;
  });
}

function renderAdminReportsList() {
  const container = document.getElementById('admin-reports-container');
  if (!container || !state.adminSession) return;

  const filtered = getFilteredAdminReports();

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-soft p-8 text-center">
        <p class="text-sm font-bold text-slate-700">Tidak ada laporan yang cocok dengan filter</p>
        <p class="text-xs text-slate-500 mt-1">Ubah filter status, kategori, urgensi, atau kata kunci pencarian.</p>
      </div>
    `;
    return;
  }

  // Desktop Table + Mobile Card List
  const desktopRows = filtered
    .map(
      (r) => `
      <tr class="hover:bg-slate-50/80 transition border-b border-slate-100 last:border-b-0">
        <td class="px-4 py-3.5 align-top whitespace-nowrap">
          <p class="text-xs font-extrabold text-blue-600">${escapeHtml(r.ID_Tiket)}</p>
          <p class="text-[11px] text-slate-400 mt-0.5">${escapeHtml(formatDisplayDate(r.Tanggal_Lapor))}</p>
        </td>
        <td class="px-4 py-3.5 align-top">
          <p class="text-xs font-bold text-slate-900">${escapeHtml(r.Nama_Pelapor)}</p>
          <p class="text-[11px] text-slate-500">${escapeHtml(r.Kelas_Peran)}</p>
        </td>
        <td class="px-4 py-3.5 align-top max-w-[260px]">
          <p class="text-xs font-bold text-slate-900">${escapeHtml(r.Lokasi)}</p>
          <p class="text-[11px] text-slate-500 mb-0.5">${escapeHtml(r.Kategori)}</p>
          <p class="text-xs text-slate-600 line-clamp-2">${escapeHtml(r.Deskripsi)}</p>
          ${r.Catatan_Admin ? `<p class="text-[11px] text-indigo-700 mt-1 italic">Catatan: ${escapeHtml(r.Catatan_Admin)}</p>` : ''}
        </td>
        <td class="px-4 py-3.5 align-top whitespace-nowrap">
          ${renderUrgencyBadge(r.Urgensi)}
        </td>
        <td class="px-4 py-3.5 align-top whitespace-nowrap">
          ${renderStatusBadge(r.Status)}
        </td>
        <td class="px-4 py-3.5 align-top text-right whitespace-nowrap no-print">
          <button
            type="button"
            onclick="openAdminUpdateModal('${escapeAttr(r.ID_Tiket)}')"
            class="inline-flex items-center gap-1 rounded-xl bg-slate-900 hover:bg-blue-600 text-white text-xs font-bold px-3 py-1.5 transition"
          >
            Kelola
          </button>
        </td>
      </tr>
    `
    )
    .join('');

  const mobileCards = filtered
    .map((r) => {
      const hasThumb = isSafeImageUrl(r.URL_Foto_Awal);
      return `
        <article class="bg-white rounded-2xl border border-slate-200/80 shadow-soft p-4 space-y-3 print-card">
          <div class="flex items-start justify-between gap-2">
            <div>
              <p class="text-xs font-extrabold text-blue-600">${escapeHtml(r.ID_Tiket)}</p>
              <p class="text-[11px] text-slate-400">${escapeHtml(formatDisplayDate(r.Tanggal_Lapor))}</p>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              ${renderUrgencyBadge(r.Urgensi)}
              ${renderStatusBadge(r.Status)}
            </div>
          </div>

          <div class="flex gap-3">
            ${
              hasThumb
                ? `<button type="button" onclick="openLightbox('${escapeAttr(r.URL_Foto_Awal)}')" class="shrink-0">
                    <img src="${escapeAttr(r.URL_Foto_Awal)}" alt="Foto" loading="lazy" onerror="handleBrokenImage(this)" class="w-16 h-16 rounded-xl object-cover border border-slate-200 bg-slate-100" />
                  </button>`
                : ''
            }
            <div class="min-w-0 flex-1 text-xs space-y-0.5">
              <p class="font-bold text-slate-900">${escapeHtml(r.Lokasi)} <span class="font-normal text-slate-400">• ${escapeHtml(r.Kategori)}</span></p>
              <p class="text-slate-600 leading-relaxed line-clamp-2">${escapeHtml(r.Deskripsi)}</p>
              <p class="text-[11px] text-slate-500">Oleh: ${escapeHtml(r.Nama_Pelapor)} (${escapeHtml(r.Kelas_Peran)})</p>
            </div>
          </div>

          ${
            r.Catatan_Admin
              ? `<p class="text-[11px] bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1.5 text-slate-700"><strong>Catatan:</strong> ${escapeHtml(r.Catatan_Admin)}</p>`
              : ''
          }

          <div class="flex justify-end pt-1 no-print">
            <button
              type="button"
              onclick="openAdminUpdateModal('${escapeAttr(r.ID_Tiket)}')"
              class="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 hover:bg-blue-600 text-white text-xs font-bold px-4 py-2 transition"
            >
              Ubah Status & Catatan
            </button>
          </div>
        </article>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="hidden md:block bg-white rounded-2xl border border-slate-200/80 shadow-soft overflow-hidden print-card">
      <div class="overflow-x-auto">
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <th class="px-4 py-3">Tiket & Waktu</th>
              <th class="px-4 py-3">Pelapor</th>
              <th class="px-4 py-3">Lokasi & Deskripsi</th>
              <th class="px-4 py-3">Urgensi</th>
              <th class="px-4 py-3">Status</th>
              <th class="px-4 py-3 text-right no-print">Aksi</th>
            </tr>
          </thead>
          <tbody>
            ${desktopRows}
          </tbody>
        </table>
      </div>
    </div>

    <div class="md:hidden space-y-3">
      ${mobileCards}
    </div>
  `;
}

function openAdminUpdateModal(ticketId) {
  const report = state.reports.find((r) => String(r.ID_Tiket) === String(ticketId));
  if (!report) return;

  clearAdminFinishPhoto();

  document.getElementById('admin-modal-ticket-id').textContent = report.ID_Tiket;
  document.getElementById('admin-update-ticket-id').value = report.ID_Tiket;
  document.getElementById('admin-update-status').value = report.Status || 'Menunggu';
  document.getElementById('admin-update-note').value = report.Catatan_Admin || '';

  const awalImgHtml = isSafeImageUrl(report.URL_Foto_Awal)
    ? `
      <button type="button" onclick="openLightbox('${escapeAttr(report.URL_Foto_Awal)}')" class="relative rounded-lg overflow-hidden border border-slate-200 bg-slate-100 block w-full">
        <img src="${escapeAttr(report.URL_Foto_Awal)}" alt="Foto kerusakan awal" onerror="handleBrokenImage(this)" class="w-full max-h-44 object-contain" />
        <span class="absolute bottom-1.5 left-1.5 text-[10px] font-bold bg-slate-900/75 text-white px-2 py-0.5 rounded-md">Foto Awal</span>
      </button>
    `
    : '<p class="text-[11px] text-slate-400 italic">Tidak ada foto awal dilampirkan.</p>';

  const selesaiImgHtml = isSafeImageUrl(report.URL_Foto_Selesai)
    ? `
      <button type="button" onclick="openLightbox('${escapeAttr(report.URL_Foto_Selesai)}')" class="relative rounded-lg overflow-hidden border border-emerald-200 bg-emerald-50 block w-full">
        <img src="${escapeAttr(report.URL_Foto_Selesai)}" alt="Foto selesai saat ini" onerror="handleBrokenImage(this)" class="w-full max-h-44 object-contain" />
        <span class="absolute bottom-1.5 left-1.5 text-[10px] font-bold bg-emerald-700/85 text-white px-2 py-0.5 rounded-md">Foto Selesai Tersimpan</span>
      </button>
    `
    : '';

  document.getElementById('admin-modal-summary').innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="font-bold text-slate-900">${escapeHtml(report.Lokasi)} <span class="font-normal text-slate-500">• ${escapeHtml(report.Kategori)}</span></p>
      ${renderUrgencyBadge(report.Urgensi)}
    </div>
    <p class="text-xs text-slate-700 leading-relaxed">${escapeHtml(report.Deskripsi)}</p>
    <p class="text-[11px] text-slate-500">Pelapor: ${escapeHtml(report.Nama_Pelapor)} (${escapeHtml(report.Kelas_Peran)}) • ${escapeHtml(formatDisplayDate(report.Tanggal_Lapor))}</p>
    <div class="grid grid-cols-1 ${selesaiImgHtml ? 'sm:grid-cols-2' : ''} gap-2 pt-1">
      ${awalImgHtml}
      ${selesaiImgHtml}
    </div>
  `;

  openModal('modal-admin-update');
}

async function handleAdminFinishPhotoSelected(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const statusSpan = document.getElementById('admin-foto-status');
  statusSpan.textContent = 'Mengompresi foto...';

  try {
    const compressed = await compressImageFile(file);
    state.adminFinishPhoto = compressed;

    document.getElementById('admin-foto-preview-img').src = compressed.dataUrl;
    document.getElementById('admin-foto-preview-meta').textContent =
      `${formatFileSize(compressed.originalSize)} → ${formatFileSize(compressed.compressedSize)} (${compressed.width}×${compressed.height} px)`;
    document.getElementById('admin-foto-preview-box').classList.remove('hidden');
    statusSpan.textContent = '';
  } catch (err) {
    statusSpan.textContent = '';
    showToast(err.message || 'Gagal memproses foto hasil perbaikan.', 'error');
  } finally {
    event.target.value = '';
  }
}

function clearAdminFinishPhoto() {
  state.adminFinishPhoto = null;
  document.getElementById('admin-foto-selesai-input').value = '';
  document.getElementById('admin-foto-preview-img').src = '';
  document.getElementById('admin-foto-preview-box').classList.add('hidden');
  document.getElementById('admin-foto-status').textContent = '';
}

async function handleAdminUpdateSubmit(event) {
  event.preventDefault();

  const ticketId = document.getElementById('admin-update-ticket-id').value.trim();
  const status = document.getElementById('admin-update-status').value;
  const catatanAdmin = document.getElementById('admin-update-note').value.trim();

  if (!ticketId || !status) return;

  const payload = {
    action: 'updateReport',
    ticketId,
    status,
    catatanAdmin,
  };

  if (state.adminFinishPhoto) {
    payload.fotoSelesaiBase64 = state.adminFinishPhoto.base64;
    payload.fotoSelesaiMimeType = state.adminFinishPhoto.mimeType;
    payload.fotoSelesaiName = ticketId + '_selesai.jpg';
  }

  const saveBtn = document.getElementById('btn-admin-save-update');
  saveBtn.disabled = true;
  showLoading(
    'Menyimpan Perubahan...',
    state.adminFinishPhoto ? 'Mengunggah foto selesai & update status' : 'Memperbarui data laporan'
  );

  try {
    const res = await apiPost(payload);
    if (!res.success || !res.data) {
      throw new Error(res.message || 'Gagal memperbarui laporan.');
    }

    const updated = res.data;
    const idx = state.reports.findIndex(
      (r) => String(r.ID_Tiket).toUpperCase() === String(updated.ID_Tiket).toUpperCase()
    );
    if (idx !== -1) {
      state.reports[idx] = updated;
    }

    closeModal('modal-admin-update');
    clearAdminFinishPhoto();
    renderAdminDashboard();
    renderPublicReports();
    showToast('Laporan ' + ticketId + ' berhasil diperbarui menjadi "' + status + '".', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal menyimpan perubahan.', 'error');
  } finally {
    saveBtn.disabled = false;
    hideLoading();
  }
}

/* ============================================================================
 * MODAL, LIGHTBOX, LOADING & TOAST HELPERS
 * ============================================================================ */

function bindModalEvents() {
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  ['modal-success', 'modal-detail', 'modal-admin-update', 'modal-image'].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener('click', (e) => {
      if (e.target === el) closeModal(id);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      ['modal-image', 'modal-admin-update', 'modal-detail', 'modal-success'].forEach((id) => {
        const el = document.getElementById(id);
        if (!el.classList.contains('hidden')) closeModal(id);
      });
    }
  });
}

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('hidden');
  el.classList.add('flex');
  document.body.style.overflow = 'hidden';
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add('hidden');
  el.classList.remove('flex');

  const anyOpen = ['modal-success', 'modal-detail', 'modal-admin-update', 'modal-image'].some(
    (mid) => !document.getElementById(mid).classList.contains('hidden')
  );
  if (!anyOpen) {
    document.body.style.overflow = '';
  }
}

function openLightbox(url) {
  if (!isSafeImageUrl(url)) return;
  document.getElementById('lightbox-img').src = url;
  openModal('modal-image');
}

function showLoading(title = 'Memproses...', subtitle = 'Mohon tunggu sebentar') {
  document.getElementById('loading-title').textContent = title;
  document.getElementById('loading-subtitle').textContent = subtitle;
  const overlay = document.getElementById('loading-overlay');
  overlay.classList.remove('hidden');
  overlay.classList.add('flex');
}

function hideLoading() {
  const overlay = document.getElementById('loading-overlay');
  overlay.classList.add('hidden');
  overlay.classList.remove('flex');
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const styles = {
    success: 'bg-emerald-600 text-white',
    error: 'bg-rose-600 text-white',
    warning: 'bg-amber-500 text-white',
    info: 'bg-slate-900 text-white',
  };

  const toast = document.createElement('div');
  toast.className = `toast-item pointer-events-auto rounded-xl px-4 py-2.5 text-xs sm:text-sm font-semibold shadow-lg text-center ${styles[type] || styles.info}`;
  toast.textContent = message;

  container.appendChild(toast);
  setTimeout(() => {
    toast.style.transition = 'opacity 0.25s ease';
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 260);
  }, 3400);
}

/* ============================================================================
 * UI BADGES & UTILITIES
 * ============================================================================ */

function getStatusCounts(reports) {
  return reports.reduce((acc, r) => {
    const s = r.Status || 'Menunggu';
    acc[s] = (acc[s] || 0) + 1;
    return acc;
  }, {});
}

function getStatusStepIndex(status) {
  switch (String(status || '').toLowerCase()) {
    case 'selesai':
      return 2;
    case 'diproses':
      return 1;
    default:
      return 0;
  }
}

function renderStatusBadge(status) {
  const s = String(status || 'Menunggu');
  const map = {
    Menunggu: 'bg-amber-50 text-amber-700 border-amber-200',
    Diproses: 'bg-blue-50 text-blue-700 border-blue-200',
    Selesai: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Ditolak: 'bg-rose-50 text-rose-700 border-rose-200',
  };
  const cls = map[s] || 'bg-slate-100 text-slate-700 border-slate-200';
  return `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold border ${cls}">${escapeHtml(s)}</span>`;
}

function renderUrgencyBadge(urgency) {
  const u = String(urgency || 'Sedang');
  const map = {
    Darurat: 'bg-rose-600 text-white border-rose-600',
    Sedang: 'bg-amber-100/80 text-amber-800 border-amber-200',
    Rendah: 'bg-slate-100 text-slate-600 border-slate-200',
  };
  const cls = map[u] || map.Sedang;
  return `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${cls}">${escapeHtml(u)}</span>`;
}

function formatDisplayDate(raw) {
  if (!raw) return '-';
  const normalized = String(raw).trim().replace(' ', 'T');
  const d = new Date(normalized);
  if (isNaN(d.getTime())) return String(raw);
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isSafeImageUrl(url) {
  if (!url) return false;
  const trimmed = String(url).trim();
  return /^https?:\/\//i.test(trimmed);
}

function handleBrokenImage(imgEl) {
  imgEl.onerror = null;
  imgEl.src =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 120'%3E%3Crect width='200' height='120' fill='%23f1f5f9'/%3E%3Ctext x='100' y='64' font-family='sans-serif' font-size='12' text-anchor='middle' fill='%2394a3b8'%3EFoto gagal dimuat%3C/text%3E%3C/svg%3E";
}

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
