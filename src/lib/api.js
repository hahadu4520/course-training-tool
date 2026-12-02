const TOKEN_KEY = 'training_tool_auth_token';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function apiFetch(url, options = {}) {
  const token = getToken();
  const headers = { ...(options.headers || {}) };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(url, { ...options, headers });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    throw new Error((data && data.error) || `请求失败 (${res.status})`);
  }
  return data;
}

export function subscribeEvents({ onStateChanged, onCelebration }) {
  let es = null;
  let closed = false;
  let retryTimer = null;

  function connect() {
    if (closed) return;
    es = new EventSource('/api/events');
    es.addEventListener('state_changed', (e) => {
      try {
        onStateChanged?.(JSON.parse(e.data));
      } catch (_) {}
    });
    es.addEventListener('celebration', (e) => {
      try {
        onCelebration?.(JSON.parse(e.data));
      } catch (_) {}
    });
    es.onerror = () => {
      es.close();
      if (!closed) {
        retryTimer = setTimeout(connect, 2500);
      }
    };
  }

  connect();

  return () => {
    closed = true;
    clearTimeout(retryTimer);
    if (es) es.close();
  };
}

export function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export async function compressImageIfNeeded(file) {
  if (!file || !file.type.startsWith('image/') || file.type === 'image/gif') {
    return file;
  }
  if (file.size <= 1.2 * 1024 * 1024) {
    return file;
  }
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const maxDim = 1600;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width >= height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob) return resolve(file);
          const compressed = new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), {
            type: 'image/jpeg',
          });
          resolve(compressed.size < file.size ? compressed : file);
        },
        'image/jpeg',
        0.85
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}
