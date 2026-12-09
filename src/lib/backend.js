import { createClient } from '@supabase/supabase-js';
import QRCode from 'qrcode';
import {
  apiFetch,
  getToken,
  setToken,
  subscribeEvents as subscribeLocalEvents,
  compressImageIfNeeded,
} from './api';

const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

export const isCloudMode = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

// On deployed Cloudflare Pages (non-localhost), route Supabase requests through
// same-origin `/supabase` Pages Function proxy so mainland China phones / WeChat
// never hit *.supabase.co directly (prevents iOS `TypeError: Load failed`).
const isLocalDev =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

const EFFECTIVE_SUPABASE_URL =
  isCloudMode && !isLocalDev && typeof window !== 'undefined'
    ? `${window.location.origin}/supabase`
    : SUPABASE_URL;

const supabase = isCloudMode ? createClient(EFFECTIVE_SUPABASE_URL, SUPABASE_ANON_KEY) : null;

function formatFriendlyError(err) {
  const msg = String(err?.message || err || '请求失败');
  if (/load failed|failed to fetch|networkerror|fetch failed/i.test(msg)) {
    return '网络连接失败，请稍后重试（或切换 4G/5G/Wi-Fi）';
  }
  return msg;
}

async function rpc(name, params = {}) {
  try {
    const { data, error } = await supabase.rpc(name, params);
    if (error) {
      throw new Error(formatFriendlyError(error));
    }
    return data;
  } catch (err) {
    throw new Error(formatFriendlyError(err));
  }
}

function getStoragePathFromPublicUrl(url) {
  if (!url) return null;
  const marker = '/storage/v1/object/public/artifacts/';
  const idx = url.indexOf(marker);
  if (idx === -1) return null;
  return decodeURIComponent(url.slice(idx + marker.length));
}

export async function getTeacherInfo(teacherId = null) {
  if (isCloudMode) {
    return rpc('rpc_get_teacher_info', { p_teacher_id: teacherId ? Number(teacherId) : null });
  }
  const qs = teacherId ? `?teacherId=${encodeURIComponent(teacherId)}` : '';
  return apiFetch(`/api/teacher-info${qs}`);
}

export async function getMe() {
  const token = getToken();
  if (!token) return { user: null };
  if (isCloudMode) {
    return rpc('rpc_me', { p_token: token });
  }
  return apiFetch('/api/auth/me');
}

export async function login({ username, password, mode, teacherId = null }) {
  if (isCloudMode) {
    return rpc('rpc_login', {
      p_username: username,
      p_password: password,
      p_mode: mode,
      p_teacher_id: teacherId ? Number(teacherId) : null,
    });
  }
  return apiFetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username,
      password,
      mode,
      teacherId: teacherId ? Number(teacherId) : null,
    }),
  });
}

export async function logout() {
  const token = getToken();
  try {
    if (isCloudMode) {
      if (token) await rpc('rpc_logout', { p_token: token });
    } else {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    }
  } catch (_) {}
  setToken('');
}

export async function getNetworkQr(teacherId = null) {
  if (isCloudMode) {
    const baseUrl = teacherId
      ? `${window.location.origin}/?t=${encodeURIComponent(teacherId)}`
      : window.location.origin;
    const qrDataUrl = await QRCode.toDataURL(baseUrl, {
      width: 420,
      margin: 2,
      color: { dark: '#2D2622', light: '#FFFFFF' },
    });
    return { baseUrl, qrDataUrl };
  }
  const qs = teacherId ? `?teacherId=${encodeURIComponent(teacherId)}` : '';
  return apiFetch(`/api/network${qs}`);
}

export async function getCourses() {
  if (isCloudMode) {
    return rpc('rpc_get_courses', { p_token: getToken() });
  }
  return apiFetch('/api/courses');
}

export async function createCourse({ title, challenges }) {
  if (isCloudMode) {
    return rpc('rpc_create_course', {
      p_token: getToken(),
      p_title: title,
      p_challenges: challenges,
    });
  }
  return apiFetch('/api/courses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, challenges }),
  });
}

export async function activateCourse(courseId) {
  if (isCloudMode) {
    return rpc('rpc_activate_course', {
      p_token: getToken(),
      p_course_id: courseId,
    });
  }
  return apiFetch(`/api/courses/${courseId}/activate`, { method: 'POST' });
}

export async function updateChallenge(challengeId, { title, status }) {
  if (isCloudMode) {
    return rpc('rpc_update_challenge', {
      p_token: getToken(),
      p_challenge_id: challengeId,
      p_title: title ?? null,
      p_status: status ?? null,
    });
  }
  return apiFetch(`/api/challenges/${challengeId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, status }),
  });
}

export async function joinCourse(courseId, groupName) {
  if (isCloudMode) {
    return rpc('rpc_join_course', {
      p_token: getToken(),
      p_course_id: courseId,
    });
  }
  return apiFetch('/api/groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ courseId, name: groupName }),
  });
}

export async function getMyChallenges(courseId) {
  if (isCloudMode) {
    return rpc('rpc_get_my_challenges', {
      p_token: getToken(),
      p_course_id: courseId || null,
    });
  }
  return apiFetch(`/api/my-challenges?courseId=${courseId}`);
}

export async function getPlaza(courseId) {
  if (isCloudMode) {
    return rpc('rpc_get_plaza', {
      p_token: getToken(),
      p_course_id: courseId || null,
    });
  }
  return apiFetch(`/api/plaza?courseId=${courseId}`);
}

export async function getLeaderboard(courseId) {
  if (isCloudMode) {
    return rpc('rpc_get_leaderboard', {
      p_token: getToken(),
      p_course_id: courseId || null,
    });
  }
  return apiFetch(`/api/leaderboard?courseId=${courseId}`);
}

export async function submitArtifact({ courseId, challengeId, groupId, type, file, linkUrl, note }) {
  if (isCloudMode) {
    let contentUrl = String(linkUrl || '').trim();
    if (type === 'link') {
      if (!/^https?:\/\//i.test(contentUrl)) contentUrl = `https://${contentUrl}`;
    } else {
      const finalFile = type === 'image' ? await compressImageIfNeeded(file) : file;
      const ext = (finalFile.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
      const rand = Math.random().toString(36).slice(2, 10);
      const storagePath = `course_${courseId}/group_${groupId}/${Date.now()}-${rand}.${ext}`;

      const { error: upErr } = await supabase.storage
        .from('artifacts')
        .upload(storagePath, finalFile, {
          contentType: finalFile.type || undefined,
          upsert: false,
        });
      if (upErr) {
        throw new Error(`文件上传失败：${upErr.message}`);
      }
      const { data: pub } = supabase.storage.from('artifacts').getPublicUrl(storagePath);
      contentUrl = pub.publicUrl;
    }

    const res = await rpc('rpc_submit_artifact', {
      p_token: getToken(),
      p_challenge_id: challengeId,
      p_group_id: groupId,
      p_type: type,
      p_content_url: contentUrl,
      p_note: note || '',
    });

    // Clean up old replaced file in Supabase Storage if any
    if (res?.oldContentUrl && res.oldContentUrl !== contentUrl) {
      const oldPath = getStoragePathFromPublicUrl(res.oldContentUrl);
      if (oldPath) {
        supabase.storage.from('artifacts').remove([oldPath]).catch(() => {});
      }
    }
    return res;
  }

  const fd = new FormData();
  fd.append('challengeId', String(challengeId));
  fd.append('groupId', String(groupId));
  fd.append('type', type);
  fd.append('note', note || '');
  if (type === 'link') {
    fd.append('contentUrl', linkUrl);
  } else {
    const finalFile = type === 'image' ? await compressImageIfNeeded(file) : file;
    fd.append('file', finalFile);
  }
  return apiFetch('/api/submissions', { method: 'POST', body: fd });
}

export async function toggleBest(submissionId) {
  if (isCloudMode) {
    return rpc('rpc_toggle_best', {
      p_token: getToken(),
      p_submission_id: submissionId,
    });
  }
  return apiFetch(`/api/submissions/${submissionId}/toggle-best`, { method: 'POST' });
}

export async function deleteSubmission(submissionId) {
  if (isCloudMode) {
    const res = await rpc('rpc_delete_submission', {
      p_token: getToken(),
      p_submission_id: submissionId,
    });
    const oldPath = getStoragePathFromPublicUrl(res?.contentUrl);
    if (oldPath) {
      supabase.storage.from('artifacts').remove([oldPath]).catch(() => {});
    }
    return res;
  }
  return apiFetch(`/api/submissions/${submissionId}`, { method: 'DELETE' });
}

export async function deleteGroup(groupId) {
  if (isCloudMode) {
    return rpc('rpc_delete_group', {
      p_token: getToken(),
      p_group_id: groupId,
    });
  }
  return apiFetch(`/api/groups/${groupId}`, { method: 'DELETE' });
}

export async function adjustManualScore({ courseId, groupId, points, reason }) {
  if (isCloudMode) {
    return rpc('rpc_manual_score', {
      p_token: getToken(),
      p_course_id: courseId,
      p_group_id: groupId,
      p_points: points,
      p_reason: reason,
    });
  }
  return apiFetch('/api/scores/manual', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ courseId, groupId, points, reason }),
  });
}

export function subscribeLive({ onStateChanged, onCelebration }) {
  if (isCloudMode) {
    // Poll every 8s as a reliable fallback when WebSockets are blocked on mobile/WeChat
    const pollTimer = setInterval(() => {
      onStateChanged?.({ reason: 'poll' });
    }, 8000);

    // Also try Supabase Realtime when direct WS is reachable
    let channel = null;
    try {
      const rtClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      channel = rtClient
        .channel('training-live')
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'realtime_signals' },
          (payload) => {
            const row = payload.new;
            if (!row) return;
            if (row.event_type === 'state_changed') {
              onStateChanged?.(row.payload || {});
            } else if (row.event_type === 'celebration') {
              onCelebration?.(row.payload || {});
            }
          }
        )
        .subscribe();
    } catch (_) {}

    return () => {
      clearInterval(pollTimer);
      if (channel) {
        try {
          channel.unsubscribe();
        } catch (_) {}
      }
    };
  }
  return subscribeLocalEvents({ onStateChanged, onCelebration });
}

function escapeCsv(val) {
  const s = String(val ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function triggerCsvDownload(filename, lines) {
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportSingleCourseCsv(courseTitle, groups) {
  const lines = [
    `课程,${escapeCsv(courseTitle)}`,
    '',
    '排名,组号,小组名称,总积分,首交(+5),最佳(+10),提交数',
    ...groups.map((g) =>
      [g.rank, `#${g.group_number}`, g.name, g.total_score, g.first_count, g.best_count, g.submission_count]
        .map(escapeCsv)
        .join(',')
    ),
  ];
  triggerCsvDownload(`${courseTitle}-排行榜.csv`, lines);
}

export async function exportMultiDayScoresCsv() {
  const data = isCloudMode
    ? await rpc('rpc_export_all_scores', { p_token: getToken() })
    : await apiFetch('/api/export-all-scores');

  const courses = data.courses || [];
  const rows = data.rows || [];

  // Group by user_id (same group across Day 1, Day 2, Day 3...)
  const byUser = new Map();
  rows.forEach((r) => {
    if (!byUser.has(r.user_id)) {
      byUser.set(r.user_id, { groupName: r.group_name, byCourse: new Map(), grandTotal: 0 });
    }
    const entry = byUser.get(r.user_id);
    entry.byCourse.set(r.course_id, r);
    entry.grandTotal += Number(r.course_total || 0);
  });

  const sortedTeams = [...byUser.values()].sort((a, b) => b.grandTotal - a.grandTotal);

  const header = ['总排名', '小组名称'];
  courses.forEach((c) => {
    header.push(`${c.title}-挑战1`, `${c.title}-挑战2`, `${c.title}-挑战3`, `${c.title}-调分`, `${c.title}-小计`);
  });
  header.push('全部课程总分');

  const lines = [header.map(escapeCsv).join(',')];
  sortedTeams.forEach((team, idx) => {
    const cols = [idx + 1, team.groupName];
    courses.forEach((c) => {
      const r = team.byCourse.get(c.id);
      if (r) {
        cols.push(r.ch1_score, r.ch2_score, r.ch3_score, r.manual_score, r.course_total);
      } else {
        cols.push(0, 0, 0, 0, 0);
      }
    });
    cols.push(team.grandTotal);
    lines.push(cols.map(escapeCsv).join(','));
  });

  triggerCsvDownload(`多日课程分挑战积分总表.csv`, lines);
}
