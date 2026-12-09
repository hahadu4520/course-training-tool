const express = require('express');
const cors = require('cors');
const multer = require('multer');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const {
  db,
  UPLOADS_DIR,
  MAX_TOTAL_GROUPS,
  hashPassword,
  verifyPassword,
  runInTransaction,
  getSetting,
  setSetting,
  createSession,
  getUserByToken,
  createCourse,
  getDefaultTeacherId,
  getTeacherInfo,
  getActiveCourseId,
  getTotalGroupCount,
  getLeaderboard,
  getMyChallengesData,
  getPlazaData,
  removeUploadedFileByUrl,
} = require('./db');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use('/uploads', express.static(UPLOADS_DIR));

// Temp upload staging before moving into isolated course_<id>/group_<id>/ directory
const TEMP_DIR = path.join(UPLOADS_DIR, '_tmp');
fs.mkdirSync(TEMP_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, TEMP_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.bin';
    const safeExt = ext.replace(/[^a-z0-9.]/g, '') || '.bin';
    const unique = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${safeExt}`;
    cb(null, unique);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 150 * 1024 * 1024 },
});

// --- Auth Middleware ---
function attachUser(req, _res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  req.user = getUserByToken(token);
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: '请先登录账号' });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: '请先登录管理员账号' });
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: '仅老师管理员可执行此操作' });
  }
  next();
}

app.use(attachUser);

// --- SSE ---
const sseClients = new Set();

function broadcast(event, payload) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

function getLocalIPv4Addresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addresses.push({ name, address: net.address });
      }
    }
  }
  addresses.sort((a, b) => {
    const score = (ip) => {
      if (ip.startsWith('192.168.')) return 0;
      if (ip.startsWith('10.')) return 1;
      if (ip.startsWith('172.')) return 2;
      return 3;
    };
    return score(a.address) - score(b.address);
  });
  return addresses;
}

function getEffectiveBaseUrl() {
  const custom = getSetting('custom_base_url', '').trim().replace(/\/+$/, '');
  if (custom) return custom;
  const ips = getLocalIPv4Addresses();
  const primaryIp = ips.length > 0 ? ips[0].address : 'localhost';
  return `http://${primaryIp}:${PORT}`;
}

// --- Auth Endpoints ---
app.get('/api/teacher-info', (req, res) => {
  const tid = req.query.teacherId ? Number(req.query.teacherId) : null;
  const info = getTeacherInfo(Number.isFinite(tid) && tid > 0 ? tid : null);
  res.json(info || { teacherId: null, teacherName: '', courseTitle: '' });
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.user || null });
});

app.post('/api/auth/login', (req, res) => {
  try {
    const { username = '', password = '', mode = 'leader_login', teacherId = null } = req.body || {};
    const cleanName = String(username).trim();
    const cleanPwd = String(password || '');

    if (!cleanName) {
      return res.status(400).json({
        error: mode === 'admin' || mode === 'admin_register' ? '请输入老师账号' : '请输入小组名称',
      });
    }
    if (!cleanPwd) {
      return res.status(400).json({ error: '请输入密码' });
    }

    if (mode === 'admin_register') {
      if (cleanName.length > 30) {
        return res.status(400).json({ error: '老师账号最多 30 个字' });
      }
      if (cleanPwd.length < 4) {
        return res.status(400).json({ error: '老师密码至少需要 4 位' });
      }
      const created = runInTransaction(() => {
        const dup = db
          .prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND role = 'admin'")
          .get(cleanName);
        if (dup) {
          throw Object.assign(new Error(`老师账号「${cleanName}」已存在，请直接登录或换一个账号`), {
            statusCode: 409,
          });
        }
        const now = Date.now();
        const uInfo = db
          .prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)')
          .run(cleanName, hashPassword(cleanPwd), 'admin', now);
        const newAdminId = Number(uInfo.lastInsertRowid);

        const cInfo = db
          .prepare(
            'INSERT INTO courses (title, description, status, owner_admin_id, created_at) VALUES (?, ?, ?, ?, ?)'
          )
          .run('Day 1：实战培训课', '', 'active', newAdminId, now);
        const cid = Number(cInfo.lastInsertRowid);

        const insCh = db.prepare(
          'INSERT INTO challenges (course_id, seq, title, description, status) VALUES (?, ?, ?, ?, ?)'
        );
        insCh.run(cid, 1, '挑战 1', '', 'pending');
        insCh.run(cid, 2, '挑战 2', '', 'pending');
        insCh.run(cid, 3, '挑战 3', '', 'pending');

        db.prepare('UPDATE users SET active_course_id = ? WHERE id = ?').run(cid, newAdminId);
        const token = createSession(newAdminId);
        return {
          token,
          user: { id: newAdminId, username: cleanName, role: 'admin', teacherId: newAdminId },
        };
      });
      return res.json(created);
    }

    if (mode === 'admin') {
      const admin = db
        .prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?) AND role = 'admin'")
        .get(cleanName);
      if (!admin || !verifyPassword(cleanPwd, admin.password_hash)) {
        return res.status(401).json({ error: '老师账号或密码错误' });
      }
      if (!admin.password_hash.startsWith('scrypt:')) {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
          hashPassword(cleanPwd),
          admin.id
        );
      }
      const token = createSession(admin.id);
      return res.json({
        token,
        user: { id: admin.id, username: admin.username, role: admin.role, teacherId: admin.id },
      });
    }

    // Group leader login/register with Group Name + Password (strictly scoped to teacherId)
    if (cleanName.length > 30) {
      return res.status(400).json({ error: '小组名称最多 30 个字' });
    }
    if (cleanPwd.length < 3) {
      return res.status(400).json({ error: '密码至少需要 3 位' });
    }

    const parsedTid = teacherId ? Number(teacherId) : getDefaultTeacherId();
    const targetTeacher = db
      .prepare("SELECT id FROM users WHERE id = ? AND role = 'admin'")
      .get(parsedTid);
    if (!targetTeacher) {
      return res.status(404).json({ error: '对应的老师教室不存在，请重新扫描老师二维码' });
    }
    const tid = Number(targetTeacher.id);

    const result = runInTransaction(() => {
      const activeCourseId = getActiveCourseId(tid);
      if (!activeCourseId) {
        throw Object.assign(new Error('该老师尚未创建课程'), { statusCode: 400 });
      }

      const existing = db
        .prepare(
          "SELECT * FROM users WHERE role = 'leader' AND teacher_id = ? AND LOWER(username) = LOWER(?)"
        )
        .get(tid, cleanName);

      let userId;
      let finalUsername;

      if (mode === 'leader_register') {
        if (existing) {
          throw Object.assign(
            new Error(`「${existing.username}」已被创建，请切换到「已有小组登录」`),
            { statusCode: 409 }
          );
        }
        const leaderCount = getTotalGroupCount(tid);
        if (leaderCount >= MAX_TOTAL_GROUPS) {
          throw Object.assign(
            new Error(`当前教室已达到最大组别上限（共 ${MAX_TOTAL_GROUPS} 组），无法继续创建新组`),
            { statusCode: 400 }
          );
        }
        const info = db
          .prepare(
            'INSERT INTO users (username, password_hash, role, teacher_id, created_at) VALUES (?, ?, ?, ?, ?)'
          )
          .run(cleanName, hashPassword(cleanPwd), 'leader', tid, Date.now());
        userId = Number(info.lastInsertRowid);
        finalUsername = cleanName;
      } else {
        if (!existing) {
          throw Object.assign(
            new Error(`未找到「${cleanName}」小组，请检查组名是否输错；首次参加请切换到「创建新小组」`),
            { statusCode: 404 }
          );
        }
        if (existing.password_hash && !verifyPassword(cleanPwd, existing.password_hash)) {
          throw Object.assign(new Error('密码错误，请核对你们组的密码'), {
            statusCode: 401,
          });
        }
        if (!existing.password_hash || !existing.password_hash.startsWith('scrypt:')) {
          db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
            hashPassword(cleanPwd),
            existing.id
          );
        }
        userId = existing.id;
        finalUsername = existing.username;
      }

      let group = db
        .prepare('SELECT * FROM groups WHERE course_id = ? AND owner_user_id = ?')
        .get(activeCourseId, userId);

      let createdNewGroup = false;
      if (!group) {
        const maxRow = db
          .prepare('SELECT COALESCE(MAX(group_number), 0) AS max_num FROM groups WHERE course_id = ?')
          .get(activeCourseId);
        const nextNum = Number(maxRow.max_num) + 1;
        const gInfo = db
          .prepare(
            'INSERT INTO groups (course_id, group_number, name, leader_name, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .run(activeCourseId, nextNum, finalUsername, finalUsername, userId, Date.now());
        group = db.prepare('SELECT * FROM groups WHERE id = ?').get(Number(gInfo.lastInsertRowid));
        createdNewGroup = true;
      }

      const token = createSession(userId);
      return {
        token,
        user: { id: userId, username: finalUsername, role: 'leader', teacherId: tid },
        group,
        createdNewGroup,
        activeCourseId,
        teacherId: tid,
      };
    });

    if (result.createdNewGroup) {
      broadcast('state_changed', {
        teacherId: result.teacherId,
        courseId: result.activeCourseId,
        reason: 'group_created',
      });
    }

    return res.json({
      token: result.token,
      user: result.user,
      group: result.group,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (token) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }
  res.json({ ok: true });
});

// --- SSE Endpoint ---
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

  sseClients.add(res);
  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (_) {
      clearInterval(keepAlive);
      sseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

// --- Network & Teacher-Scoped Entry QR ---
app.get('/api/network', async (req, res) => {
  try {
    const interfaces = getLocalIPv4Addresses();
    const customBaseUrl = getSetting('custom_base_url', '');
    const rawBaseUrl = getEffectiveBaseUrl();
    const tid = req.query.teacherId
      ? Number(req.query.teacherId)
      : req.user?.teacherId || getDefaultTeacherId();
    const baseUrl = tid ? `${rawBaseUrl}/?t=${tid}` : rawBaseUrl;
    const qrDataUrl = await QRCode.toDataURL(baseUrl, {
      width: 420,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    });
    res.json({ port: PORT, interfaces, customBaseUrl, baseUrl, qrDataUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Courses ---
app.get('/api/courses', requireAuth, (req, res) => {
  const teacherId = req.user.teacherId;
  const activeId = getActiveCourseId(teacherId);
  const courses = db
    .prepare('SELECT * FROM courses WHERE owner_admin_id = ? ORDER BY created_at DESC')
    .all(teacherId);
  const enriched = courses.map((c) => {
    const groupCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM groups WHERE course_id = ?')
      .get(c.id).cnt;
    return { ...c, is_active: c.id === activeId, group_count: groupCount };
  });
  res.json({ activeCourseId: activeId, courses: enriched });
});

app.post('/api/courses', requireAdmin, (req, res) => {
  try {
    const { title, description = '', challenges } = req.body || {};
    if (!title || !title.trim()) {
      return res.status(400).json({ error: '请输入课程名称' });
    }
    const course = createCourse({ title, description, challenges, ownerAdminId: req.user.id });
    broadcast('state_changed', {
      teacherId: req.user.id,
      courseId: course.id,
      reason: 'course_created',
    });
    res.status(201).json({ course });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/courses/:id/activate', requireAdmin, (req, res) => {
  const courseId = Number(req.params.id);
  const existing = db
    .prepare('SELECT * FROM courses WHERE id = ? AND owner_admin_id = ?')
    .get(courseId, req.user.id);
  if (!existing) return res.status(404).json({ error: '课程不存在或无权操作' });

  runInTransaction(() => {
    db.prepare(
      "UPDATE courses SET status = 'archived' WHERE owner_admin_id = ? AND status = 'active'"
    ).run(req.user.id);
    db.prepare("UPDATE courses SET status = 'active' WHERE id = ?").run(courseId);
    db.prepare('UPDATE users SET active_course_id = ? WHERE id = ?').run(courseId, req.user.id);
  });
  broadcast('state_changed', {
    teacherId: req.user.id,
    courseId,
    reason: 'course_activated',
  });
  res.json({ ok: true, activeCourseId: courseId });
});

// --- ISOLATED READ ENDPOINTS ---
// 1. My Challenges (Strictly returns ONLY the logged-in leader's own group submissions)
app.get('/api/my-challenges', requireAuth, (req, res) => {
  const activeCourseId = getActiveCourseId(req.user.teacherId);
  const courseId = req.query.courseId ? Number(req.query.courseId) : activeCourseId;
  const data = getMyChallengesData(courseId, req.user);
  if (!data) return res.status(404).json({ error: '课程不存在或无权查看' });
  res.json({ activeCourseId, ...data });
});

// 2. Plaza (Public showcase of all groups' submissions across challenges in this teacher's course)
app.get('/api/plaza', requireAuth, (req, res) => {
  const activeCourseId = getActiveCourseId(req.user.teacherId);
  const courseId = req.query.courseId ? Number(req.query.courseId) : activeCourseId;
  const data = getPlazaData(courseId, req.user.teacherId);
  if (!data) return res.status(404).json({ error: '课程不存在或无权查看' });
  res.json({ activeCourseId, ...data });
});

// 3. Leaderboard (Scores & rankings only — no artifact URLs, strictly this teacher's course)
app.get('/api/leaderboard', requireAuth, (req, res) => {
  const activeCourseId = getActiveCourseId(req.user.teacherId);
  const courseId = req.query.courseId ? Number(req.query.courseId) : activeCourseId;
  const course = db
    .prepare('SELECT * FROM courses WHERE id = ? AND owner_admin_id = ?')
    .get(courseId, req.user.teacherId);
  if (!course) return res.status(404).json({ error: '课程不存在或无权查看' });
  res.json({
    activeCourseId,
    course,
    groups: getLeaderboard(courseId),
    totalGroupsInApp: getTotalGroupCount(req.user.teacherId),
    maxTotalGroups: MAX_TOTAL_GROUPS,
  });
});

// --- Challenges (Admin only) ---
app.patch('/api/challenges/:id', requireAdmin, (req, res) => {
  const challengeId = Number(req.params.id);
  const existing = db
    .prepare(
      `SELECT ch.* FROM challenges ch
       JOIN courses c ON c.id = ch.course_id
       WHERE ch.id = ? AND c.owner_admin_id = ?`
    )
    .get(challengeId, req.user.id);
  if (!existing) return res.status(404).json({ error: '挑战不存在或无权操作' });

  const { title, description, status } = req.body || {};
  const now = Date.now();

  runInTransaction(() => {
    const newTitle = title !== undefined ? String(title).trim() || existing.title : existing.title;
    const newDesc =
      description !== undefined ? String(description).trim() : existing.description;
    const newStatus =
      status && ['pending', 'open', 'closed'].includes(status) ? status : existing.status;

    if (newStatus === 'open' && existing.status !== 'open') {
      db.prepare(
        "UPDATE challenges SET status = 'closed', closed_at = ? WHERE course_id = ? AND status = 'open' AND id != ?"
      ).run(now, existing.course_id, challengeId);
    }

    const openedAt = newStatus === 'open' ? existing.opened_at || now : existing.opened_at;
    const closedAt = newStatus === 'closed' ? now : existing.closed_at;

    db.prepare(
      'UPDATE challenges SET title = ?, description = ?, status = ?, opened_at = ?, closed_at = ? WHERE id = ?'
    ).run(newTitle, newDesc, newStatus, openedAt, closedAt, challengeId);
  });

  broadcast('state_changed', {
    teacherId: req.user.id,
    courseId: existing.course_id,
    reason: 'challenge_updated',
  });
  const updated = db.prepare('SELECT * FROM challenges WHERE id = ?').get(challengeId);
  res.json({ challenge: updated });
});

// --- Groups ---
app.post('/api/groups', requireAuth, (req, res) => {
  try {
    const { courseId, name } = req.body || {};
    const teacherId = req.user.teacherId;
    const targetCourseId = courseId ? Number(courseId) : getActiveCourseId(teacherId);
    const trimmedName = String(name || req.user.username || '').trim();

    if (!trimmedName) {
      return res.status(400).json({ error: '请输入小组名称' });
    }
    if (trimmedName.length > 30) {
      return res.status(400).json({ error: '小组名称最多 30 个字' });
    }

    const group = runInTransaction(() => {
      const course = db
        .prepare('SELECT id FROM courses WHERE id = ? AND owner_admin_id = ?')
        .get(targetCourseId, teacherId);
      if (!course) throw Object.assign(new Error('课程不存在或不属于当前老师'), { statusCode: 404 });

      if (req.user.role !== 'admin') {
        const alreadyOwned = db
          .prepare('SELECT * FROM groups WHERE course_id = ? AND owner_user_id = ?')
          .get(targetCourseId, req.user.id);
        if (alreadyOwned) {
          return alreadyOwned;
        }
      }

      const dup = db
        .prepare('SELECT id, group_number FROM groups WHERE course_id = ? AND LOWER(name) = LOWER(?)')
        .get(targetCourseId, trimmedName);
      if (dup) {
        throw Object.assign(
          new Error(`「${trimmedName}」已被使用（第 ${dup.group_number} 组），请换一个名称`),
          { statusCode: 409 }
        );
      }

      const maxRow = db
        .prepare('SELECT COALESCE(MAX(group_number), 0) AS max_num FROM groups WHERE course_id = ?')
        .get(targetCourseId);
      const nextNum = Number(maxRow.max_num) + 1;

      const info = db
        .prepare(
          'INSERT INTO groups (course_id, group_number, name, leader_name, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(targetCourseId, nextNum, trimmedName, req.user.username, req.user.id, Date.now());

      return db.prepare('SELECT * FROM groups WHERE id = ?').get(Number(info.lastInsertRowid));
    });

    broadcast('state_changed', {
      teacherId,
      courseId: targetCourseId,
      reason: 'group_created',
    });
    res.status(201).json({ group });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.delete('/api/groups/:id', requireAdmin, (req, res) => {
  const groupId = Number(req.params.id);
  const existing = db
    .prepare(
      `SELECT g.* FROM groups g
       JOIN courses c ON c.id = g.course_id
       WHERE g.id = ? AND c.owner_admin_id = ?`
    )
    .get(groupId, req.user.id);
  if (!existing) return res.status(404).json({ error: '小组不存在或无权操作' });

  // Clean up uploaded files belonging to this group
  const subs = db.prepare('SELECT content_url FROM submissions WHERE group_id = ?').all(groupId);
  subs.forEach((s) => removeUploadedFileByUrl(s.content_url));

  db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
  broadcast('state_changed', {
    teacherId: req.user.id,
    courseId: existing.course_id,
    reason: 'group_deleted',
  });
  res.json({ ok: true });
});

// --- Submissions (Files stored in isolated course_<id>/group_<id>/ folder) ---
app.post('/api/submissions', requireAuth, upload.single('file'), (req, res) => {
  let finalFilePath = null;
  try {
    const challengeId = Number(req.body.challengeId);
    const groupId = Number(req.body.groupId);
    const type = String(req.body.type || '').trim();
    const note = String(req.body.note || '').trim();
    let contentUrl = String(req.body.contentUrl || '').trim();

    if (!challengeId || !groupId) {
      return res.status(400).json({ error: '缺少挑战或小组信息' });
    }
    if (!['image', 'video', 'link'].includes(type)) {
      return res.status(400).json({ error: '不支持的产物类型' });
    }

    if (type === 'image' || type === 'video') {
      if (!req.file) {
        return res.status(400).json({ error: type === 'image' ? '请上传图片文件' : '请上传视频文件' });
      }
    } else if (type === 'link') {
      if (!contentUrl) {
        return res.status(400).json({ error: '请填写网页工具链接' });
      }
      if (!/^https?:\/\//i.test(contentUrl)) {
        contentUrl = `https://${contentUrl}`;
      }
    }

    let celebrationEvent = null;
    let oldContentUrlToDelete = null;

    const result = runInTransaction(() => {
      const challenge = db
        .prepare(
          `SELECT ch.*, c.owner_admin_id FROM challenges ch
           JOIN courses c ON c.id = ch.course_id
           WHERE ch.id = ? AND c.owner_admin_id = ?`
        )
        .get(challengeId, req.user.teacherId);
      if (!challenge) throw Object.assign(new Error('挑战不存在或无权提交'), { statusCode: 404 });
      if (challenge.status !== 'open') {
        throw Object.assign(
          new Error(
            challenge.status === 'pending'
              ? '该挑战尚未开启，请等待老师开始'
              : '该挑战已结束提交'
          ),
          { statusCode: 400 }
        );
      }

      const group = db
        .prepare('SELECT * FROM groups WHERE id = ? AND course_id = ?')
        .get(groupId, challenge.course_id);
      if (!group) throw Object.assign(new Error('小组不存在或不属于当前课程'), { statusCode: 404 });

      if (req.user.role !== 'admin' && group.owner_user_id !== req.user.id) {
        throw Object.assign(new Error('只能为自己创建的小组提交产物'), { statusCode: 403 });
      }

      // Move uploaded file into isolated course_<id>/group_<id>/ directory
      if (req.file) {
        const subDir = path.join(UPLOADS_DIR, `course_${challenge.course_id}`, `group_${group.id}`);
        fs.mkdirSync(subDir, { recursive: true });
        finalFilePath = path.join(subDir, req.file.filename);
        fs.renameSync(req.file.path, finalFilePath);
        contentUrl = `/uploads/course_${challenge.course_id}/group_${group.id}/${req.file.filename}`;
      }

      const now = Date.now();
      const existingSub = db
        .prepare('SELECT * FROM submissions WHERE challenge_id = ? AND group_id = ?')
        .get(challengeId, groupId);

      let submissionId;
      let isFirstAwarded = false;

      if (existingSub) {
        if (existingSub.content_url !== contentUrl) {
          oldContentUrlToDelete = existingSub.content_url;
        }
        db.prepare(
          'UPDATE submissions SET type = ?, content_url = ?, note = ?, updated_at = ? WHERE id = ?'
        ).run(type, contentUrl, note, now, existingSub.id);
        submissionId = existingSub.id;
      } else {
        const countRow = db
          .prepare('SELECT COUNT(*) AS cnt FROM submissions WHERE challenge_id = ?')
          .get(challengeId);
        const isFirst = Number(countRow.cnt) === 0 ? 1 : 0;

        const info = db
          .prepare(
            `INSERT INTO submissions
              (course_id, challenge_id, group_id, type, content_url, note, is_first, is_best, submitted_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
          )
          .run(challenge.course_id, challengeId, groupId, type, contentUrl, note, isFirst, now, now);
        submissionId = Number(info.lastInsertRowid);

        // Base submission score: +10 points for submitting a challenge artifact
        db.prepare(
          `INSERT INTO score_logs
            (course_id, group_id, challenge_id, submission_id, type, points, reason, created_at)
           VALUES (?, ?, ?, ?, 'BASE_SUBMIT', 10, ?, ?)`
        ).run(challenge.course_id, groupId, challengeId, submissionId, `挑战 ${challenge.seq} 提交作品`, now);

        if (isFirst === 1) {
          isFirstAwarded = true;
          const reason = `挑战 ${challenge.seq} 首个提交`;
          db.prepare(
            `INSERT INTO score_logs
              (course_id, group_id, challenge_id, submission_id, type, points, reason, created_at)
             VALUES (?, ?, ?, ?, 'FIRST_SUBMIT', 5, ?, ?)`
          ).run(challenge.course_id, groupId, challengeId, submissionId, reason, now);

          celebrationEvent = {
            teacherId: challenge.owner_admin_id,
            type: 'FIRST_SUBMIT',
            courseId: challenge.course_id,
            groupNumber: group.group_number,
            groupName: group.name,
            points: 5,
            reason,
            timestamp: now,
          };
        }
      }

      const submission = db.prepare('SELECT * FROM submissions WHERE id = ?').get(submissionId);
      const orderRow = db
        .prepare(
          'SELECT COUNT(*) AS ord FROM submissions WHERE challenge_id = ? AND submitted_at <= ?'
        )
        .get(challengeId, submission.submitted_at);

      return {
        teacherId: challenge.owner_admin_id,
        courseId: challenge.course_id,
        submission: {
          ...submission,
          is_first: Boolean(submission.is_first),
          is_best: Boolean(submission.is_best),
          submit_order: Number(orderRow.ord),
        },
        isFirstAwarded,
        isUpdate: Boolean(existingSub),
      };
    });

    if (oldContentUrlToDelete) {
      removeUploadedFileByUrl(oldContentUrlToDelete);
    }

    broadcast('state_changed', {
      teacherId: result.teacherId,
      courseId: result.courseId,
      reason: 'submission_created',
    });
    if (celebrationEvent) broadcast('celebration', celebrationEvent);
    res.status(201).json(result);
  } catch (err) {
    if (finalFilePath) fs.unlink(finalFilePath, () => {});
    else if (req.file) fs.unlink(req.file.path, () => {});
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/submissions/:id/toggle-best', requireAdmin, (req, res) => {
  const submissionId = Number(req.params.id);
  let celebrationEvent = null;

  try {
    const result = runInTransaction(() => {
      const sub = db
        .prepare(
          `SELECT s.* FROM submissions s
           JOIN courses c ON c.id = s.course_id
           WHERE s.id = ? AND c.owner_admin_id = ?`
        )
        .get(submissionId, req.user.id);
      if (!sub) throw Object.assign(new Error('提交记录不存在或无权操作'), { statusCode: 404 });

      const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(sub.group_id);
      const challenge = db.prepare('SELECT * FROM challenges WHERE id = ?').get(sub.challenge_id);
      const now = Date.now();

      if (sub.is_best) {
        db.prepare('UPDATE submissions SET is_best = 0 WHERE id = ?').run(submissionId);
        db.prepare("DELETE FROM score_logs WHERE submission_id = ? AND type = 'BEST_WORK'").run(
          submissionId
        );
        return { courseId: sub.course_id, is_best: false };
      } else {
        db.prepare('UPDATE submissions SET is_best = 1 WHERE id = ?').run(submissionId);
        const reason = `挑战 ${challenge ? challenge.seq : ''} 最佳产物`.trim();
        db.prepare(
          `INSERT INTO score_logs
            (course_id, group_id, challenge_id, submission_id, type, points, reason, created_at)
           VALUES (?, ?, ?, ?, 'BEST_WORK', 10, ?, ?)`
        ).run(sub.course_id, sub.group_id, sub.challenge_id, submissionId, reason, now);

        celebrationEvent = {
          teacherId: req.user.id,
          type: 'BEST_WORK',
          courseId: sub.course_id,
          groupNumber: group.group_number,
          groupName: group.name,
          points: 10,
          reason,
          timestamp: now,
        };
        return { courseId: sub.course_id, is_best: true };
      }
    });

    broadcast('state_changed', {
      teacherId: req.user.id,
      courseId: result.courseId,
      reason: 'best_toggled',
    });
    if (celebrationEvent) broadcast('celebration', celebrationEvent);
    res.json({ ok: true, is_best: result.is_best });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.delete('/api/submissions/:id', requireAdmin, (req, res) => {
  const submissionId = Number(req.params.id);
  const sub = db
    .prepare(
      `SELECT s.* FROM submissions s
       JOIN courses c ON c.id = s.course_id
       WHERE s.id = ? AND c.owner_admin_id = ?`
    )
    .get(submissionId, req.user.id);
  if (!sub) return res.status(404).json({ error: '提交记录不存在或无权操作' });

  db.prepare('DELETE FROM submissions WHERE id = ?').run(submissionId);
  removeUploadedFileByUrl(sub.content_url);

  broadcast('state_changed', {
    teacherId: req.user.id,
    courseId: sub.course_id,
    reason: 'submission_deleted',
  });
  res.json({ ok: true });
});

app.post('/api/scores/manual', requireAdmin, (req, res) => {
  const { courseId, groupId, points, reason = '老师加减分' } = req.body || {};
  const pts = Number(points);
  if (!groupId || !Number.isFinite(pts) || pts === 0) {
    return res.status(400).json({ error: '请输入有效的非零分值' });
  }

  const group = db
    .prepare(
      `SELECT g.* FROM groups g
       JOIN courses c ON c.id = g.course_id
       WHERE g.id = ? AND c.owner_admin_id = ?`
    )
    .get(Number(groupId), req.user.id);
  if (!group) return res.status(404).json({ error: '小组不存在或无权操作' });
  const targetCourseId = courseId ? Number(courseId) : group.course_id;
  if (targetCourseId !== group.course_id) {
    const ownedCourse = db
      .prepare('SELECT id FROM courses WHERE id = ? AND owner_admin_id = ?')
      .get(targetCourseId, req.user.id);
    if (!ownedCourse) return res.status(403).json({ error: '课程不存在或无权操作' });
  }

  db.prepare(
    `INSERT INTO score_logs (course_id, group_id, type, points, reason, created_at)
     VALUES (?, ?, 'MANUAL', ?, ?, ?)`
  ).run(targetCourseId, group.id, pts, String(reason || '').trim() || '老师调分', Date.now());

  broadcast('state_changed', {
    teacherId: req.user.id,
    courseId: targetCourseId,
    reason: 'manual_score',
  });
  res.json({ ok: true });
});

app.get('/api/export-all-scores', requireAdmin, (req, res) => {
  const courses = db
    .prepare('SELECT id, title, created_at FROM courses WHERE owner_admin_id = ? ORDER BY created_at ASC')
    .all(req.user.id);
  const rows = db
    .prepare(
      `SELECT
        u.id AS user_id,
        u.username AS group_name,
        g.course_id,
        g.group_number,
        COALESCE(SUM(CASE WHEN ch.seq = 1 THEN sl.points ELSE 0 END), 0) AS ch1_score,
        COALESCE(SUM(CASE WHEN ch.seq = 2 THEN sl.points ELSE 0 END), 0) AS ch2_score,
        COALESCE(SUM(CASE WHEN ch.seq = 3 THEN sl.points ELSE 0 END), 0) AS ch3_score,
        COALESCE(SUM(CASE WHEN sl.challenge_id IS NULL THEN sl.points ELSE 0 END), 0) AS manual_score,
        COALESCE(SUM(sl.points), 0) AS course_total
      FROM users u
      JOIN groups g ON g.owner_user_id = u.id
      JOIN courses c ON c.id = g.course_id AND c.owner_admin_id = ?
      LEFT JOIN score_logs sl ON sl.group_id = g.id AND sl.course_id = g.course_id
      LEFT JOIN challenges ch ON ch.id = sl.challenge_id
      WHERE u.role = 'leader' AND u.teacher_id = ?
      GROUP BY u.id, u.username, g.course_id, g.group_number`
    )
    .all(req.user.id, req.user.id);
  res.json({ courses, rows });
});

app.get('/api/courses/:id/export', requireAdmin, (req, res) => {
  const courseId = Number(req.params.id);
  const course = db
    .prepare('SELECT * FROM courses WHERE id = ? AND owner_admin_id = ?')
    .get(courseId, req.user.id);
  if (!course) return res.status(404).send('课程不存在或无权操作');
  const groups = getLeaderboard(courseId);

  const escapeCsv = (val) => {
    const s = String(val ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const lines = [
    `课程,${escapeCsv(course.title)}`,
    '',
    '排名,组号,小组名称,总积分,首交(+5),最佳(+10),提交数',
    ...groups.map((g) =>
      [g.rank, `#${g.group_number}`, g.name, g.total_score, g.first_count, g.best_count, g.submission_count]
        .map(escapeCsv)
        .join(',')
    ),
  ];

  const filename = encodeURIComponent(`${course.title}-排行榜.csv`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
  res.send('\uFEFF' + lines.join('\r\n'));
});

const DIST_DIR = path.join(__dirname, '..', 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: '文件过大，请控制在 150MB 以内' });
  }
  res.status(500).json({ error: err.message || '服务器错误' });
});

app.listen(PORT, '0.0.0.0', () => {
  const ips = getLocalIPv4Addresses();
  console.log('\n=================================================');
  console.log('  课程实战挑战平台已启动（统一入口）');
  console.log(`  本机访问：http://localhost:${PORT}`);
  if (ips.length > 0) {
    console.log(`  局域网访问：http://${ips[0].address}:${PORT}`);
  }
  console.log('  默认老师管理员账号：admin / admin123');
  console.log('=================================================\n');
});
