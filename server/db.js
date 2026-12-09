const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'training.db');
const db = new DatabaseSync(DB_PATH);

const MAX_TOTAL_GROUPS = 200;

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'leader',
    teacher_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    active_course_id INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS courses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    owner_admin_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    opened_at INTEGER,
    closed_at INTEGER,
    UNIQUE(course_id, seq)
  );

  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    group_number INTEGER NOT NULL,
    name TEXT NOT NULL,
    leader_name TEXT DEFAULT '',
    owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(course_id, group_number)
  );

  CREATE TABLE IF NOT EXISTS submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    challenge_id INTEGER NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    content_url TEXT NOT NULL,
    note TEXT DEFAULT '',
    is_first INTEGER NOT NULL DEFAULT 0,
    is_best INTEGER NOT NULL DEFAULT 0,
    submitted_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(challenge_id, group_id)
  );

  CREATE TABLE IF NOT EXISTS score_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    challenge_id INTEGER REFERENCES challenges(id) ON DELETE SET NULL,
    submission_id INTEGER REFERENCES submissions(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    points INTEGER NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_groups_course ON groups(course_id, group_number);
  CREATE INDEX IF NOT EXISTS idx_submissions_challenge ON submissions(challenge_id, submitted_at);
  CREATE INDEX IF NOT EXISTS idx_score_logs_course_group ON score_logs(course_id, group_id);
`);

const groupCols = db.prepare('PRAGMA table_info(groups)').all();
if (!groupCols.some((c) => c.name === 'owner_user_id')) {
  db.exec('ALTER TABLE groups ADD COLUMN owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
}

const courseCols = db.prepare('PRAGMA table_info(courses)').all();
if (!courseCols.some((c) => c.name === 'owner_admin_id')) {
  db.exec('ALTER TABLE courses ADD COLUMN owner_admin_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
}

// Migrate legacy users table (which had global UNIQUE on username) to multi-teacher schema
const usersTableMeta = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
  .get();
const userCols = db.prepare('PRAGMA table_info(users)').all();
const needsUsersMigration =
  !userCols.some((c) => c.name === 'teacher_id') ||
  !userCols.some((c) => c.name === 'active_course_id') ||
  (usersTableMeta && /username\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(usersTableMeta.sql));

if (needsUsersMigration) {
  const hasTeacherId = userCols.some((c) => c.name === 'teacher_id');
  const hasActiveCourseId = userCols.some((c) => c.name === 'active_course_id');
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE;');
    db.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'leader',
        teacher_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        active_course_id INTEGER,
        created_at INTEGER NOT NULL
      );
      INSERT INTO users_new (id, username, password_hash, role, teacher_id, active_course_id, created_at)
      SELECT id, username, password_hash, role,
        ${hasTeacherId ? 'teacher_id' : 'NULL'},
        ${hasActiveCourseId ? 'active_course_id' : 'NULL'},
        created_at
      FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (_) {}
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_admin_username
    ON users (LOWER(username)) WHERE role = 'admin';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_leader_teacher_username
    ON users (teacher_id, LOWER(username)) WHERE role = 'leader';
  CREATE INDEX IF NOT EXISTS idx_courses_owner ON courses(owner_admin_id, created_at DESC);
`);

/**
 * Salted scrypt password hashing (backward-compatible with legacy sha256 hashes)
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash) return false;
  if (storedHash.startsWith('scrypt:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const [, salt, keyHex] = parts;
    const derived = crypto.scryptSync(String(password), salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  }
  // Legacy sha256 fallback
  const legacy = crypto.createHash('sha256').update(String(password)).digest('hex');
  return legacy === storedHash;
}

function runInTransaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch (_) {}
    throw err;
  }
}

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

function getDefaultTeacherId() {
  const row = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get();
  return row ? Number(row.id) : null;
}

function ensureAdminAccount() {
  let admin = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get();
  if (!admin) {
    const info = db
      .prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)')
      .run('admin', hashPassword('admin123'), 'admin', Date.now());
    admin = { id: Number(info.lastInsertRowid) };
  }
  const defaultAdminId = Number(admin.id);
  db.prepare('UPDATE courses SET owner_admin_id = ? WHERE owner_admin_id IS NULL').run(defaultAdminId);
  db.prepare("UPDATE users SET teacher_id = ? WHERE role = 'leader' AND teacher_id IS NULL").run(
    defaultAdminId
  );
  return defaultAdminId;
}

function createSession(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(
    token,
    userId,
    Date.now()
  );
  return token;
}

function getUserByToken(token) {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.role,
        CASE WHEN u.role = 'admin' THEN u.id ELSE u.teacher_id END AS teacherId
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(token);
  return row || null;
}

function createCourse({ title, description = '', challenges = null, ownerAdminId = null }) {
  const now = Date.now();
  const teacherId = Number(ownerAdminId || getDefaultTeacherId());
  const defaultChallenges =
    Array.isArray(challenges) && challenges.length > 0
      ? challenges
      : [
          { title: '挑战 1', description: '' },
          { title: '挑战 2', description: '' },
          { title: '挑战 3', description: '' },
        ];

  return runInTransaction(() => {
    db.prepare(
      "UPDATE courses SET status = 'archived' WHERE owner_admin_id = ? AND status = 'active'"
    ).run(teacherId);

    const res = db
      .prepare(
        'INSERT INTO courses (title, description, status, owner_admin_id, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(title.trim(), description.trim(), 'active', teacherId, now);
    const courseId = Number(res.lastInsertRowid);

    const insertChallenge = db.prepare(
      'INSERT INTO challenges (course_id, seq, title, description, status) VALUES (?, ?, ?, ?, ?)'
    );
    defaultChallenges.forEach((ch, idx) => {
      insertChallenge.run(
        courseId,
        idx + 1,
        (ch.title || `挑战 ${idx + 1}`).trim(),
        (ch.description || '').trim(),
        'pending'
      );
    });

    db.prepare('UPDATE users SET active_course_id = ? WHERE id = ?').run(courseId, teacherId);
    return getCourseSummary(courseId);
  });
}

function getCourseSummary(courseId) {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(courseId);
  if (!course) return null;
  const stats = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM groups WHERE course_id = ?) AS group_count,
        (SELECT COUNT(*) FROM submissions WHERE course_id = ?) AS submission_count`
    )
    .get(courseId, courseId);
  return { ...course, ...stats };
}

function ensureInitialCourse(ownerAdminId = null) {
  const teacherId = Number(ownerAdminId || getDefaultTeacherId());
  if (!teacherId) return null;
  const count = db
    .prepare('SELECT COUNT(*) AS cnt FROM courses WHERE owner_admin_id = ?')
    .get(teacherId).cnt;
  if (count === 0) {
    const today = new Date().toISOString().slice(0, 10);
    const created = createCourse({
      title: `实战培训课 (${today})`,
      description: '',
      ownerAdminId: teacherId,
    });
    return created.id;
  }

  const adminRow = db.prepare('SELECT active_course_id FROM users WHERE id = ?').get(teacherId);
  let activeId = adminRow?.active_course_id ? Number(adminRow.active_course_id) : null;
  if (
    !activeId ||
    !db
      .prepare('SELECT id FROM courses WHERE id = ? AND owner_admin_id = ?')
      .get(activeId, teacherId)
  ) {
    const legacySetting = Number(getSetting('active_course_id', '0'));
    if (
      legacySetting &&
      db
        .prepare('SELECT id FROM courses WHERE id = ? AND owner_admin_id = ?')
        .get(legacySetting, teacherId)
    ) {
      activeId = legacySetting;
    } else {
      const latest = db
        .prepare('SELECT id FROM courses WHERE owner_admin_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(teacherId);
      activeId = latest ? Number(latest.id) : null;
    }
    if (activeId) {
      db.prepare('UPDATE users SET active_course_id = ? WHERE id = ?').run(activeId, teacherId);
    }
  }
  return activeId;
}

function getActiveCourseId(teacherId = null) {
  const tid = Number(teacherId || getDefaultTeacherId());
  return ensureInitialCourse(tid);
}

function getTeacherInfo(teacherId = null) {
  let teacher = null;
  if (teacherId) {
    teacher = db
      .prepare("SELECT id, username FROM users WHERE id = ? AND role = 'admin'")
      .get(Number(teacherId));
  }
  if (!teacher) {
    const defaultId = getDefaultTeacherId();
    teacher = db
      .prepare("SELECT id, username FROM users WHERE id = ? AND role = 'admin'")
      .get(defaultId);
  }
  if (!teacher) return null;
  const activeCid = getActiveCourseId(teacher.id);
  const course = activeCid ? db.prepare('SELECT title FROM courses WHERE id = ?').get(activeCid) : null;
  return {
    teacherId: Number(teacher.id),
    teacherName: teacher.username,
    courseTitle: course?.title || '',
  };
}

function getTotalGroupCount(teacherId = null) {
  const tid = Number(teacherId || getDefaultTeacherId());
  return Number(
    db
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'leader' AND teacher_id = ?")
      .get(tid).cnt
  );
}

function getChallengesWithCounts(courseId) {
  return db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM submissions s WHERE s.challenge_id = c.id) AS submission_count
       FROM challenges c
       WHERE c.course_id = ?
       ORDER BY c.seq ASC`
    )
    .all(courseId);
}

function getLeaderboard(courseId) {
  const rows = db
    .prepare(
      `SELECT
        g.id,
        g.course_id,
        g.group_number,
        g.name,
        g.leader_name,
        g.owner_user_id,
        g.created_at,
        COALESCE(SUM(sl.points), 0) AS total_score,
        COALESCE(SUM(CASE WHEN sl.type = 'FIRST_SUBMIT' THEN 1 ELSE 0 END), 0) AS first_count,
        COALESCE(SUM(CASE WHEN sl.type = 'BEST_WORK' THEN 1 ELSE 0 END), 0) AS best_count,
        (SELECT COUNT(*) FROM submissions s WHERE s.group_id = g.id) AS submission_count
      FROM groups g
      LEFT JOIN score_logs sl ON sl.group_id = g.id AND sl.course_id = g.course_id
      WHERE g.course_id = ?
      GROUP BY g.id
      ORDER BY total_score DESC, best_count DESC, first_count DESC, submission_count DESC, g.group_number ASC`
    )
    .all(courseId);

  return rows.map((r, index) => ({
    ...r,
    rank: index + 1,
  }));
}

function getMyChallengesData(courseId, user) {
  const course = db
    .prepare('SELECT * FROM courses WHERE id = ? AND owner_admin_id = ?')
    .get(courseId, user.teacherId);
  if (!course) return null;

  const challenges = getChallengesWithCounts(courseId);
  const groupCount = Number(
    db.prepare('SELECT COUNT(*) AS cnt FROM groups WHERE course_id = ?').get(courseId).cnt
  );

  const leaderboard = getLeaderboard(courseId);
  const myGroup = user ? leaderboard.find((g) => g.owner_user_id === user.id) || null : null;

  // Strictly isolated: ONLY query submissions belonging to myGroup
  let mySubmissions = [];
  if (myGroup) {
    const raw = db
      .prepare(
        `SELECT s.*,
          (SELECT COUNT(*) FROM submissions s2 WHERE s2.challenge_id = s.challenge_id AND s2.submitted_at <= s.submitted_at) AS submit_order
         FROM submissions s
         WHERE s.course_id = ? AND s.group_id = ?
         ORDER BY s.challenge_id ASC`
      )
      .all(courseId, myGroup.id);

    mySubmissions = raw.map((s) => ({
      ...s,
      is_first: Boolean(s.is_first),
      is_best: Boolean(s.is_best),
    }));
  }

  return {
    course,
    challenges,
    groupCount,
    myGroup,
    mySubmissions,
    totalGroupsInApp: getTotalGroupCount(user.teacherId),
    maxTotalGroups: MAX_TOTAL_GROUPS,
  };
}

function getPlazaData(courseId, teacherId) {
  const course = db
    .prepare('SELECT * FROM courses WHERE id = ? AND owner_admin_id = ?')
    .get(courseId, teacherId);
  if (!course) return null;

  const challenges = getChallengesWithCounts(courseId);
  const groupCount = Number(
    db.prepare('SELECT COUNT(*) AS cnt FROM groups WHERE course_id = ?').get(courseId).cnt
  );

  const submissions = db
    .prepare(
      `SELECT
        s.*,
        g.group_number,
        g.name AS group_name,
        c.seq AS challenge_seq,
        c.title AS challenge_title
      FROM submissions s
      JOIN groups g ON g.id = s.group_id
      JOIN challenges c ON c.id = s.challenge_id
      WHERE s.course_id = ?
      ORDER BY s.submitted_at ASC`
    )
    .all(courseId);

  const seqCounters = {};
  const enriched = submissions.map((s) => {
    seqCounters[s.challenge_id] = (seqCounters[s.challenge_id] || 0) + 1;
    return {
      ...s,
      submit_order: seqCounters[s.challenge_id],
      is_first: Boolean(s.is_first),
      is_best: Boolean(s.is_best),
    };
  });

  return {
    course,
    challenges,
    groupCount,
    submissions: enriched,
  };
}

function removeUploadedFileByUrl(contentUrl) {
  if (!contentUrl || !contentUrl.startsWith('/uploads/')) return;
  const rel = contentUrl.slice('/uploads/'.length);
  const resolved = path.resolve(UPLOADS_DIR, rel);
  if (resolved.startsWith(path.resolve(UPLOADS_DIR))) {
    fs.unlink(resolved, () => {});
  }
}

ensureAdminAccount();
ensureInitialCourse();

module.exports = {
  db,
  DATA_DIR,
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
  getCourseSummary,
  getDefaultTeacherId,
  getTeacherInfo,
  getActiveCourseId,
  getTotalGroupCount,
  getLeaderboard,
  getMyChallengesData,
  getPlazaData,
  removeUploadedFileByUrl,
};
