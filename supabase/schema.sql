-- ============================================================================
-- 课程实战挑战平台 - Supabase 完整建表、权限函数与存储桶配置 SQL
-- 使用方式：打开 Supabase 控制台 -> SQL Editor -> New query -> 全部粘贴 -> Run
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. 基础数据表
CREATE TABLE IF NOT EXISTS public.settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'leader' CHECK (role IN ('admin', 'leader')),
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.sessions (
  token TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.courses (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.challenges (
  id BIGSERIAL PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  seq INT NOT NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'open', 'closed')),
  opened_at BIGINT,
  closed_at BIGINT,
  UNIQUE(course_id, seq)
);

CREATE TABLE IF NOT EXISTS public.groups (
  id BIGSERIAL PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  group_number INT NOT NULL,
  name TEXT NOT NULL,
  leader_name TEXT DEFAULT '',
  owner_user_id BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at BIGINT NOT NULL,
  UNIQUE(course_id, group_number)
);

CREATE TABLE IF NOT EXISTS public.submissions (
  id BIGSERIAL PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  challenge_id BIGINT NOT NULL REFERENCES public.challenges(id) ON DELETE CASCADE,
  group_id BIGINT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('image', 'video', 'link')),
  content_url TEXT NOT NULL,
  note TEXT DEFAULT '',
  is_first BOOLEAN NOT NULL DEFAULT FALSE,
  is_best BOOLEAN NOT NULL DEFAULT FALSE,
  submitted_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE(challenge_id, group_id)
);

CREATE TABLE IF NOT EXISTS public.score_logs (
  id BIGSERIAL PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  group_id BIGINT NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  challenge_id BIGINT REFERENCES public.challenges(id) ON DELETE SET NULL,
  submission_id BIGINT REFERENCES public.submissions(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('BASE_SUBMIT', 'FIRST_SUBMIT', 'BEST_WORK', 'MANUAL')),
  points INT NOT NULL,
  reason TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

-- 若已执行过旧版 schema.sql，自动升级 score_logs.type 约束以支持 BASE_SUBMIT
ALTER TABLE public.score_logs DROP CONSTRAINT IF EXISTS score_logs_type_check;
ALTER TABLE public.score_logs
  ADD CONSTRAINT score_logs_type_check CHECK (type IN ('BASE_SUBMIT', 'FIRST_SUBMIT', 'BEST_WORK', 'MANUAL'));

CREATE INDEX IF NOT EXISTS idx_groups_course ON public.groups(course_id, group_number);
CREATE INDEX IF NOT EXISTS idx_submissions_challenge ON public.submissions(challenge_id, submitted_at);
CREATE INDEX IF NOT EXISTS idx_score_logs_course_group ON public.score_logs(course_id, group_id);

-- 2. 开启 RLS（禁止匿名客户端直接读写表，所有操作统一走下方 SECURITY DEFINER RPC）
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.score_logs ENABLE ROW LEVEL SECURITY;

-- 仅允许 Realtime 监听变更通知（通过只读信号表，不暴露敏感数据）
CREATE TABLE IF NOT EXISTS public.realtime_signals (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at BIGINT NOT NULL
);
ALTER TABLE public.realtime_signals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "allow_anon_read_signals" ON public.realtime_signals;
CREATE POLICY "allow_anon_read_signals" ON public.realtime_signals FOR SELECT TO anon, authenticated USING (true);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'realtime_signals'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.realtime_signals;
  END IF;
END $$;

-- 3. 创建文件存储桶 artifacts（图片/视频直传）
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('artifacts', 'artifacts', true, 52428800)
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = 52428800;

DROP POLICY IF EXISTS "artifacts_public_read" ON storage.objects;
CREATE POLICY "artifacts_public_read" ON storage.objects
  FOR SELECT TO anon, authenticated USING (bucket_id = 'artifacts');

DROP POLICY IF EXISTS "artifacts_anon_insert" ON storage.objects;
CREATE POLICY "artifacts_anon_insert" ON storage.objects
  FOR INSERT TO anon, authenticated WITH CHECK (bucket_id = 'artifacts');

DROP POLICY IF EXISTS "artifacts_anon_delete" ON storage.objects;
CREATE POLICY "artifacts_anon_delete" ON storage.objects
  FOR DELETE TO anon, authenticated USING (bucket_id = 'artifacts');

-- 4. 初始化默认老师管理员（admin / admin123，上线后建议在 SQL 里修改密码）与默认首节课
DO $$
DECLARE
  v_now BIGINT := (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_course_id BIGINT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE role = 'admin') THEN
    INSERT INTO public.users (username, password_hash, role, created_at)
    VALUES ('admin', crypt('admin123', gen_salt('bf')), 'admin', v_now);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.courses) THEN
    INSERT INTO public.courses (title, description, status, created_at)
    VALUES ('Day 1：实战培训课', '', 'active', v_now)
    RETURNING id INTO v_course_id;

    INSERT INTO public.challenges (course_id, seq, title, status) VALUES
      (v_course_id, 1, '挑战 1', 'pending'),
      (v_course_id, 2, '挑战 2', 'pending'),
      (v_course_id, 3, '挑战 3', 'pending');

    INSERT INTO public.settings (key, value)
    VALUES ('active_course_id', v_course_id::TEXT)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  END IF;
END $$;

-- 5. 辅助函数：发送实时信号 & 校验 Token
CREATE OR REPLACE FUNCTION public._emit_signal(p_event_type TEXT, p_payload JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO public.realtime_signals (event_type, payload, created_at)
  VALUES (p_event_type, COALESCE(p_payload, '{}'::jsonb), (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT);
  -- 保留最近 200 条信号即可
  DELETE FROM public.realtime_signals
  WHERE id < (SELECT COALESCE(MAX(id), 0) - 200 FROM public.realtime_signals);
END;
$$;

CREATE OR REPLACE FUNCTION public._auth_user(p_token TEXT)
RETURNS TABLE(id BIGINT, username TEXT, role TEXT) LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF p_token IS NULL OR length(trim(p_token)) = 0 THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT u.id, u.username, u.role
    FROM public.sessions s
    JOIN public.users u ON u.id = s.user_id
    WHERE s.token = p_token;
END;
$$;

CREATE OR REPLACE FUNCTION public._active_course_id()
RETURNS BIGINT LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_id BIGINT;
BEGIN
  SELECT value::BIGINT INTO v_id FROM public.settings WHERE key = 'active_course_id';
  IF v_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.courses WHERE id = v_id) THEN
    SELECT id INTO v_id FROM public.courses ORDER BY created_at DESC LIMIT 1;
  END IF;
  RETURN v_id;
END;
$$;

-- 6. 业务 RPC 接口

-- 6.1 获取当前登录用户
CREATE OR REPLACE FUNCTION public.rpc_me(p_token TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('user', NULL);
  END IF;
  RETURN jsonb_build_object('user', jsonb_build_object('id', v_user.id, 'username', v_user.username, 'role', v_user.role));
END;
$$;

-- 6.2 登录 / 组长创建新小组（明确区分 leader_login / leader_register / admin，防止输错字误建僵尸组）
CREATE OR REPLACE FUNCTION public.rpc_login(p_username TEXT, p_password TEXT, p_mode TEXT DEFAULT 'leader_login')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_name TEXT := trim(COALESCE(p_username, ''));
  v_pwd TEXT := COALESCE(p_password, '');
  v_now BIGINT := (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_user RECORD;
  v_user_id BIGINT;
  v_final_name TEXT;
  v_token TEXT;
  v_active_cid BIGINT;
  v_group RECORD;
  v_next_num INT;
  v_leader_count INT;
  v_created_group BOOLEAN := FALSE;
BEGIN
  IF length(v_name) = 0 THEN
    RAISE EXCEPTION '%', CASE WHEN p_mode = 'admin' THEN '请输入管理员账号' ELSE '请输入小组名称' END;
  END IF;
  IF length(v_pwd) = 0 THEN
    RAISE EXCEPTION '请输入密码';
  END IF;

  IF p_mode = 'admin' THEN
    SELECT * INTO v_user FROM public.users WHERE lower(username) = lower(v_name) AND role = 'admin';
    IF NOT FOUND OR v_user.password_hash <> crypt(v_pwd, v_user.password_hash) THEN
      RAISE EXCEPTION '管理员账号或密码错误';
    END IF;
    v_token := encode(gen_random_bytes(24), 'hex');
    INSERT INTO public.sessions (token, user_id, created_at) VALUES (v_token, v_user.id, v_now);
    RETURN jsonb_build_object(
      'token', v_token,
      'user', jsonb_build_object('id', v_user.id, 'username', v_user.username, 'role', v_user.role)
    );
  END IF;

  IF length(v_name) > 30 THEN
    RAISE EXCEPTION '小组名称最多 30 个字';
  END IF;
  IF length(v_pwd) < 3 THEN
    RAISE EXCEPTION '密码至少需要 3 位';
  END IF;

  PERFORM pg_advisory_xact_lock(99001);
  v_active_cid := public._active_course_id();

  SELECT * INTO v_user FROM public.users WHERE lower(username) = lower(v_name);

  IF p_mode = 'leader_register' THEN
    IF FOUND THEN
      IF v_user.role = 'admin' THEN
        RAISE EXCEPTION '该名称为系统保留账号，请换一个小组名称';
      END IF;
      RAISE EXCEPTION '「%」已被创建，请切换到「已有小组登录」', v_user.username;
    END IF;

    SELECT COUNT(*) INTO v_leader_count FROM public.users WHERE role = 'leader';
    IF v_leader_count >= 100 THEN
      RAISE EXCEPTION '已达到应用最大组别上限（共 100 组），无法继续创建新组';
    END IF;

    INSERT INTO public.users (username, password_hash, role, created_at)
    VALUES (v_name, crypt(v_pwd, gen_salt('bf')), 'leader', v_now)
    RETURNING id INTO v_user_id;
    v_final_name := v_name;
  ELSE
    -- leader_login（默认）：只允许已有小组登录，输错组名直接拦截
    IF NOT FOUND THEN
      RAISE EXCEPTION '未找到「%」小组，请检查组名是否输错；首次参加请切换到「创建新小组」', v_name;
    END IF;
    IF v_user.role = 'admin' THEN
      RAISE EXCEPTION '该名称为管理员账号，请切换到「老师管理员」登录';
    END IF;
    IF v_user.password_hash <> crypt(v_pwd, v_user.password_hash) THEN
      RAISE EXCEPTION '密码错误，请核对你们组的密码';
    END IF;
    v_user_id := v_user.id;
    v_final_name := v_user.username;
  END IF;

  -- 确保该组长在当前活跃课程中已有小组
  SELECT * INTO v_group FROM public.groups WHERE course_id = v_active_cid AND owner_user_id = v_user_id;
  IF NOT FOUND THEN
    SELECT COALESCE(MAX(group_number), 0) + 1 INTO v_next_num FROM public.groups WHERE course_id = v_active_cid;
    INSERT INTO public.groups (course_id, group_number, name, leader_name, owner_user_id, created_at)
    VALUES (v_active_cid, v_next_num, v_final_name, v_final_name, v_user_id, v_now)
    RETURNING * INTO v_group;
    v_created_group := TRUE;
  END IF;

  v_token := encode(gen_random_bytes(24), 'hex');
  INSERT INTO public.sessions (token, user_id, created_at) VALUES (v_token, v_user_id, v_now);

  IF v_created_group THEN
    PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', v_active_cid, 'reason', 'group_created'));
  END IF;

  RETURN jsonb_build_object(
    'token', v_token,
    'user', jsonb_build_object('id', v_user_id, 'username', v_final_name, 'role', 'leader'),
    'group', to_jsonb(v_group)
  );
END;
$$;

-- 6.3 退出登录
CREATE OR REPLACE FUNCTION public.rpc_logout(p_token TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  DELETE FROM public.sessions WHERE token = p_token;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.4 课程列表
CREATE OR REPLACE FUNCTION public.rpc_get_courses(p_token TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_active_cid BIGINT := public._active_course_id();
  v_courses JSONB;
BEGIN
  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.created_at DESC), '[]'::jsonb)
  INTO v_courses
  FROM (
    SELECT c.*,
      (c.id = v_active_cid) AS is_active,
      (SELECT COUNT(*) FROM public.groups g WHERE g.course_id = c.id) AS group_count
    FROM public.courses c
  ) t;
  RETURN jsonb_build_object('activeCourseId', v_active_cid, 'courses', v_courses);
END;
$$;

-- 6.5 新建课程（管理员，旧课归档保留，新课重新计分）
CREATE OR REPLACE FUNCTION public.rpc_create_course(p_token TEXT, p_title TEXT, p_challenges JSONB DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_now BIGINT := (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_cid BIGINT;
  v_ch_title TEXT;
  v_idx INT;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND OR v_user.role <> 'admin' THEN
    RAISE EXCEPTION '仅老师管理员可执行此操作';
  END IF;
  IF length(trim(COALESCE(p_title, ''))) = 0 THEN
    RAISE EXCEPTION '请输入课程名称';
  END IF;

  UPDATE public.courses SET status = 'archived' WHERE status = 'active';
  INSERT INTO public.courses (title, description, status, created_at)
  VALUES (trim(p_title), '', 'active', v_now)
  RETURNING id INTO v_cid;

  FOR v_idx IN 1..3 LOOP
    v_ch_title := NULL;
    IF p_challenges IS NOT NULL AND jsonb_typeof(p_challenges) = 'array' AND jsonb_array_length(p_challenges) >= v_idx THEN
      v_ch_title := trim(COALESCE(p_challenges->(v_idx - 1)->>'title', ''));
    END IF;
    INSERT INTO public.challenges (course_id, seq, title, status)
    VALUES (v_cid, v_idx, COALESCE(NULLIF(v_ch_title, ''), '挑战 ' || v_idx), 'pending');
  END LOOP;

  INSERT INTO public.settings (key, value) VALUES ('active_course_id', v_cid::TEXT)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', v_cid, 'reason', 'course_created'));
  RETURN jsonb_build_object('course', jsonb_build_object('id', v_cid, 'title', trim(p_title)));
END;
$$;

-- 6.6 切换当前活跃课程（管理员）
CREATE OR REPLACE FUNCTION public.rpc_activate_course(p_token TEXT, p_course_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND OR v_user.role <> 'admin' THEN
    RAISE EXCEPTION '仅老师管理员可执行此操作';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.courses WHERE id = p_course_id) THEN
    RAISE EXCEPTION '课程不存在';
  END IF;

  UPDATE public.courses SET status = 'archived' WHERE status = 'active';
  UPDATE public.courses SET status = 'active' WHERE id = p_course_id;
  INSERT INTO public.settings (key, value) VALUES ('active_course_id', p_course_id::TEXT)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', p_course_id, 'reason', 'course_activated'));
  RETURN jsonb_build_object('ok', true, 'activeCourseId', p_course_id);
END;
$$;

-- 6.7 更新挑战标题/开关（管理员）
CREATE OR REPLACE FUNCTION public.rpc_update_challenge(p_token TEXT, p_challenge_id BIGINT, p_title TEXT DEFAULT NULL, p_status TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_ch RECORD;
  v_now BIGINT := (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_new_status TEXT;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND OR v_user.role <> 'admin' THEN
    RAISE EXCEPTION '仅老师管理员可执行此操作';
  END IF;
  SELECT * INTO v_ch FROM public.challenges WHERE id = p_challenge_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '挑战不存在';
  END IF;

  v_new_status := COALESCE(NULLIF(p_status, ''), v_ch.status);
  IF v_new_status = 'open' AND v_ch.status <> 'open' THEN
    UPDATE public.challenges SET status = 'closed', closed_at = v_now
    WHERE course_id = v_ch.course_id AND status = 'open' AND id <> p_challenge_id;
  END IF;

  UPDATE public.challenges SET
    title = COALESCE(NULLIF(trim(p_title), ''), title),
    status = v_new_status,
    opened_at = CASE WHEN v_new_status = 'open' THEN COALESCE(opened_at, v_now) ELSE opened_at END,
    closed_at = CASE WHEN v_new_status = 'closed' THEN v_now ELSE closed_at END
  WHERE id = p_challenge_id;

  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', v_ch.course_id, 'reason', 'challenge_updated'));
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.8 已登录组长加入新课程
CREATE OR REPLACE FUNCTION public.rpc_join_course(p_token TEXT, p_course_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_group RECORD;
  v_next_num INT;
  v_now BIGINT := (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION '请先登录';
  END IF;

  PERFORM pg_advisory_xact_lock(99002);
  SELECT * INTO v_group FROM public.groups WHERE course_id = p_course_id AND owner_user_id = v_user.id;
  IF FOUND THEN
    RETURN jsonb_build_object('group', to_jsonb(v_group));
  END IF;

  SELECT COALESCE(MAX(group_number), 0) + 1 INTO v_next_num FROM public.groups WHERE course_id = p_course_id;
  INSERT INTO public.groups (course_id, group_number, name, leader_name, owner_user_id, created_at)
  VALUES (p_course_id, v_next_num, v_user.username, v_user.username, v_user.id, v_now)
  RETURNING * INTO v_group;

  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', p_course_id, 'reason', 'group_created'));
  RETURN jsonb_build_object('group', to_jsonb(v_group));
END;
$$;

-- 6.9 我的挑战（严格数据隔离：仅返回当前登录组长自己小组的提交）
CREATE OR REPLACE FUNCTION public.rpc_get_my_challenges(p_token TEXT, p_course_id BIGINT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_active_cid BIGINT := public._active_course_id();
  v_cid BIGINT := COALESCE(p_course_id, v_active_cid);
  v_course RECORD;
  v_challenges JSONB;
  v_my_group JSONB;
  v_my_group_id BIGINT;
  v_my_subs JSONB := '[]'::jsonb;
  v_group_count INT;
  v_leader_count INT;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION '请先登录'; END IF;

  SELECT * INTO v_course FROM public.courses WHERE id = v_cid;
  IF NOT FOUND THEN RAISE EXCEPTION '课程不存在'; END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.seq ASC), '[]'::jsonb)
  INTO v_challenges
  FROM (
    SELECT c.*,
      (SELECT COUNT(*) FROM public.submissions s WHERE s.challenge_id = c.id) AS submission_count
    FROM public.challenges c
    WHERE c.course_id = v_cid
  ) t;

  SELECT COUNT(*) INTO v_group_count FROM public.groups WHERE course_id = v_cid;
  SELECT COUNT(*) INTO v_leader_count FROM public.users WHERE role = 'leader';

  SELECT row_to_json(ranked)::jsonb, ranked.id
  INTO v_my_group, v_my_group_id
  FROM (
    SELECT g.*,
      COALESCE(SUM(sl.points), 0)::INT AS total_score,
      RANK() OVER (ORDER BY COALESCE(SUM(sl.points), 0) DESC, g.group_number ASC)::INT AS rank
    FROM public.groups g
    LEFT JOIN public.score_logs sl ON sl.group_id = g.id AND sl.course_id = g.course_id
    WHERE g.course_id = v_cid
    GROUP BY g.id
  ) ranked
  WHERE ranked.owner_user_id = v_user.id
  LIMIT 1;

  IF v_my_group_id IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.challenge_id ASC), '[]'::jsonb)
    INTO v_my_subs
    FROM (
      SELECT s.*,
        (SELECT COUNT(*) FROM public.submissions s2
         WHERE s2.challenge_id = s.challenge_id AND s2.submitted_at <= s.submitted_at)::INT AS submit_order
      FROM public.submissions s
      WHERE s.course_id = v_cid AND s.group_id = v_my_group_id
    ) t;
  END IF;

  RETURN jsonb_build_object(
    'activeCourseId', v_active_cid,
    'course', to_jsonb(v_course),
    'challenges', v_challenges,
    'groupCount', v_group_count,
    'myGroup', v_my_group,
    'mySubmissions', v_my_subs,
    'totalGroupsInApp', v_leader_count,
    'maxTotalGroups', 100
  );
END;
$$;

-- 6.10 成果广场（全员可见）
CREATE OR REPLACE FUNCTION public.rpc_get_plaza(p_token TEXT, p_course_id BIGINT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_active_cid BIGINT := public._active_course_id();
  v_cid BIGINT := COALESCE(p_course_id, v_active_cid);
  v_course RECORD;
  v_challenges JSONB;
  v_subs JSONB;
  v_group_count INT;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION '请先登录'; END IF;

  SELECT * INTO v_course FROM public.courses WHERE id = v_cid;
  IF NOT FOUND THEN RAISE EXCEPTION '课程不存在'; END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.seq ASC), '[]'::jsonb)
  INTO v_challenges
  FROM (
    SELECT c.*,
      (SELECT COUNT(*) FROM public.submissions s WHERE s.challenge_id = c.id) AS submission_count
    FROM public.challenges c
    WHERE c.course_id = v_cid
  ) t;

  SELECT COUNT(*) INTO v_group_count FROM public.groups WHERE course_id = v_cid;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.submitted_at ASC), '[]'::jsonb)
  INTO v_subs
  FROM (
    SELECT s.*,
      g.group_number,
      g.name AS group_name,
      c.seq AS challenge_seq,
      c.title AS challenge_title,
      ROW_NUMBER() OVER (PARTITION BY s.challenge_id ORDER BY s.submitted_at ASC)::INT AS submit_order
    FROM public.submissions s
    JOIN public.groups g ON g.id = s.group_id
    JOIN public.challenges c ON c.id = s.challenge_id
    WHERE s.course_id = v_cid
  ) t;

  RETURN jsonb_build_object(
    'activeCourseId', v_active_cid,
    'course', to_jsonb(v_course),
    'challenges', v_challenges,
    'groupCount', v_group_count,
    'submissions', v_subs
  );
END;
$$;

-- 6.11 排行榜（仅积分与排名，不含作品链接）
CREATE OR REPLACE FUNCTION public.rpc_get_leaderboard(p_token TEXT, p_course_id BIGINT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_active_cid BIGINT := public._active_course_id();
  v_cid BIGINT := COALESCE(p_course_id, v_active_cid);
  v_course RECORD;
  v_groups JSONB;
  v_leader_count INT;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION '请先登录'; END IF;

  SELECT * INTO v_course FROM public.courses WHERE id = v_cid;
  IF NOT FOUND THEN RAISE EXCEPTION '课程不存在'; END IF;

  SELECT COUNT(*) INTO v_leader_count FROM public.users WHERE role = 'leader';

  SELECT COALESCE(jsonb_agg(row_to_json(ranked) ORDER BY ranked.rank ASC), '[]'::jsonb)
  INTO v_groups
  FROM (
    SELECT t.*,
      ROW_NUMBER() OVER (
        ORDER BY t.total_score DESC, t.best_count DESC, t.first_count DESC, t.submission_count DESC, t.group_number ASC
      )::INT AS rank
    FROM (
      SELECT g.id, g.course_id, g.group_number, g.name, g.leader_name, g.owner_user_id, g.created_at,
        COALESCE(SUM(sl.points), 0)::INT AS total_score,
        COALESCE(SUM(CASE WHEN sl.type = 'FIRST_SUBMIT' THEN 1 ELSE 0 END), 0)::INT AS first_count,
        COALESCE(SUM(CASE WHEN sl.type = 'BEST_WORK' THEN 1 ELSE 0 END), 0)::INT AS best_count,
        (SELECT COUNT(*) FROM public.submissions s WHERE s.group_id = g.id)::INT AS submission_count
      FROM public.groups g
      LEFT JOIN public.score_logs sl ON sl.group_id = g.id AND sl.course_id = g.course_id
      WHERE g.course_id = v_cid
      GROUP BY g.id
    ) t
  ) ranked;

  RETURN jsonb_build_object(
    'activeCourseId', v_active_cid,
    'course', to_jsonb(v_course),
    'groups', v_groups,
    'totalGroupsInApp', v_leader_count,
    'maxTotalGroups', 100
  );
END;
$$;

-- 6.12 提交产物（原子锁确保 50 组并发只有第 1 名拿 +5 分）
CREATE OR REPLACE FUNCTION public.rpc_submit_artifact(
  p_token TEXT,
  p_challenge_id BIGINT,
  p_group_id BIGINT,
  p_type TEXT,
  p_content_url TEXT,
  p_note TEXT DEFAULT ''
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_ch RECORD;
  v_group RECORD;
  v_existing RECORD;
  v_now BIGINT := (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_count INT;
  v_sub_id BIGINT;
  v_is_first BOOLEAN := FALSE;
  v_old_url TEXT := NULL;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION '请先登录'; END IF;

  IF p_type NOT IN ('image', 'video', 'link') THEN
    RAISE EXCEPTION '不支持的产物类型';
  END IF;

  PERFORM pg_advisory_xact_lock(p_challenge_id);

  SELECT * INTO v_ch FROM public.challenges WHERE id = p_challenge_id;
  IF NOT FOUND THEN RAISE EXCEPTION '挑战不存在'; END IF;
  IF v_ch.status <> 'open' THEN
    RAISE EXCEPTION '%', CASE WHEN v_ch.status = 'pending' THEN '该挑战尚未开启，请等待老师开始' ELSE '该挑战已结束提交' END;
  END IF;

  SELECT * INTO v_group FROM public.groups WHERE id = p_group_id AND course_id = v_ch.course_id;
  IF NOT FOUND THEN RAISE EXCEPTION '小组不存在或不属于当前课程'; END IF;
  IF v_user.role <> 'admin' AND v_group.owner_user_id <> v_user.id THEN
    RAISE EXCEPTION '只能为自己创建的小组提交产物';
  END IF;

  SELECT * INTO v_existing FROM public.submissions WHERE challenge_id = p_challenge_id AND group_id = p_group_id;
  IF FOUND THEN
    v_old_url := v_existing.content_url;
    UPDATE public.submissions
    SET type = p_type, content_url = trim(p_content_url), note = trim(COALESCE(p_note, '')), updated_at = v_now
    WHERE id = v_existing.id;
    v_sub_id := v_existing.id;
  ELSE
    SELECT COUNT(*) INTO v_count FROM public.submissions WHERE challenge_id = p_challenge_id;
    v_is_first := (v_count = 0);

    INSERT INTO public.submissions (course_id, challenge_id, group_id, type, content_url, note, is_first, is_best, submitted_at, updated_at)
    VALUES (v_ch.course_id, p_challenge_id, p_group_id, p_type, trim(p_content_url), trim(COALESCE(p_note, '')), v_is_first, FALSE, v_now, v_now)
    RETURNING id INTO v_sub_id;

    -- 提交作品基础分：每个挑战提交即 +10 分（重新更新不重复加分）
    INSERT INTO public.score_logs (course_id, group_id, challenge_id, submission_id, type, points, reason, created_at)
    VALUES (v_ch.course_id, p_group_id, p_challenge_id, v_sub_id, 'BASE_SUBMIT', 10, '挑战 ' || v_ch.seq || ' 提交作品', v_now);

    IF v_is_first THEN
      INSERT INTO public.score_logs (course_id, group_id, challenge_id, submission_id, type, points, reason, created_at)
      VALUES (v_ch.course_id, p_group_id, p_challenge_id, v_sub_id, 'FIRST_SUBMIT', 5, '挑战 ' || v_ch.seq || ' 首个提交', v_now);

      PERFORM public._emit_signal('celebration', jsonb_build_object(
        'type', 'FIRST_SUBMIT',
        'courseId', v_ch.course_id,
        'groupNumber', v_group.group_number,
        'groupName', v_group.name,
        'points', 5,
        'reason', '挑战 ' || v_ch.seq || ' 首个提交'
      ));
    END IF;
  END IF;

  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', v_ch.course_id, 'reason', 'submission_created'));
  RETURN jsonb_build_object('ok', true, 'submissionId', v_sub_id, 'isFirstAwarded', v_is_first, 'oldContentUrl', v_old_url);
END;
$$;

-- 6.13 评定/取消最佳产物（管理员，+10分）
CREATE OR REPLACE FUNCTION public.rpc_toggle_best(p_token TEXT, p_submission_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_sub RECORD;
  v_group RECORD;
  v_ch RECORD;
  v_now BIGINT := (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND OR v_user.role <> 'admin' THEN RAISE EXCEPTION '仅老师管理员可执行此操作'; END IF;

  SELECT * INTO v_sub FROM public.submissions WHERE id = p_submission_id;
  IF NOT FOUND THEN RAISE EXCEPTION '提交记录不存在'; END IF;

  SELECT * INTO v_group FROM public.groups WHERE id = v_sub.group_id;
  SELECT * INTO v_ch FROM public.challenges WHERE id = v_sub.challenge_id;

  IF v_sub.is_best THEN
    UPDATE public.submissions SET is_best = FALSE WHERE id = p_submission_id;
    DELETE FROM public.score_logs WHERE submission_id = p_submission_id AND type = 'BEST_WORK';
  ELSE
    UPDATE public.submissions SET is_best = TRUE WHERE id = p_submission_id;
    INSERT INTO public.score_logs (course_id, group_id, challenge_id, submission_id, type, points, reason, created_at)
    VALUES (v_sub.course_id, v_sub.group_id, v_sub.challenge_id, p_submission_id, 'BEST_WORK', 10, '挑战 ' || v_ch.seq || ' 最佳产物', v_now);

    PERFORM public._emit_signal('celebration', jsonb_build_object(
      'type', 'BEST_WORK',
      'courseId', v_sub.course_id,
      'groupNumber', v_group.group_number,
      'groupName', v_group.name,
      'points', 10,
      'reason', '挑战 ' || v_ch.seq || ' 最佳产物'
    ));
  END IF;

  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', v_sub.course_id, 'reason', 'best_toggled'));
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.14 删除提交 / 删除小组 / 手动加减分（管理员）
CREATE OR REPLACE FUNCTION public.rpc_delete_submission(p_token TEXT, p_submission_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_sub RECORD;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND OR v_user.role <> 'admin' THEN RAISE EXCEPTION '仅老师管理员可执行此操作'; END IF;
  SELECT * INTO v_sub FROM public.submissions WHERE id = p_submission_id;
  IF NOT FOUND THEN RAISE EXCEPTION '提交记录不存在'; END IF;

  DELETE FROM public.submissions WHERE id = p_submission_id;
  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', v_sub.course_id, 'reason', 'submission_deleted'));
  RETURN jsonb_build_object('ok', true, 'contentUrl', v_sub.content_url);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_delete_group(p_token TEXT, p_group_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_g RECORD;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND OR v_user.role <> 'admin' THEN RAISE EXCEPTION '仅老师管理员可执行此操作'; END IF;
  SELECT * INTO v_g FROM public.groups WHERE id = p_group_id;
  IF NOT FOUND THEN RAISE EXCEPTION '小组不存在'; END IF;

  DELETE FROM public.groups WHERE id = p_group_id;
  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', v_g.course_id, 'reason', 'group_deleted'));
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_manual_score(p_token TEXT, p_course_id BIGINT, p_group_id BIGINT, p_points INT, p_reason TEXT DEFAULT '老师调分')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND OR v_user.role <> 'admin' THEN RAISE EXCEPTION '仅老师管理员可执行此操作'; END IF;
  IF p_points = 0 THEN RAISE EXCEPTION '分值不能为 0'; END IF;

  INSERT INTO public.score_logs (course_id, group_id, type, points, reason, created_at)
  VALUES (p_course_id, p_group_id, 'MANUAL', p_points, COALESCE(NULLIF(trim(p_reason), ''), '老师调分'), (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT);

  PERFORM public._emit_signal('state_changed', jsonb_build_object('courseId', p_course_id, 'reason', 'manual_score'));
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.15 多日（3天）全课程分挑战积分明细导出（管理员）
CREATE OR REPLACE FUNCTION public.rpc_export_all_scores(p_token TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user RECORD;
  v_courses JSONB;
  v_rows JSONB;
BEGIN
  SELECT * INTO v_user FROM public._auth_user(p_token) LIMIT 1;
  IF NOT FOUND OR v_user.role <> 'admin' THEN RAISE EXCEPTION '仅老师管理员可执行此操作'; END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(c) ORDER BY c.created_at ASC), '[]'::jsonb)
  INTO v_courses
  FROM (
    SELECT id, title, created_at FROM public.courses
  ) c;

  SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      u.id AS user_id,
      u.username AS group_name,
      g.course_id,
      g.group_number,
      COALESCE(SUM(CASE WHEN ch.seq = 1 THEN sl.points ELSE 0 END), 0)::INT AS ch1_score,
      COALESCE(SUM(CASE WHEN ch.seq = 2 THEN sl.points ELSE 0 END), 0)::INT AS ch2_score,
      COALESCE(SUM(CASE WHEN ch.seq = 3 THEN sl.points ELSE 0 END), 0)::INT AS ch3_score,
      COALESCE(SUM(CASE WHEN sl.challenge_id IS NULL THEN sl.points ELSE 0 END), 0)::INT AS manual_score,
      COALESCE(SUM(sl.points), 0)::INT AS course_total
    FROM public.users u
    JOIN public.groups g ON g.owner_user_id = u.id
    LEFT JOIN public.score_logs sl ON sl.group_id = g.id AND sl.course_id = g.course_id
    LEFT JOIN public.challenges ch ON ch.id = sl.challenge_id
    WHERE u.role = 'leader'
    GROUP BY u.id, u.username, g.course_id, g.group_number
  ) r;

  RETURN jsonb_build_object('courses', v_courses, 'rows', v_rows);
END;
$$;

-- 授予 anon / authenticated 调用 RPC 的权限
GRANT EXECUTE ON FUNCTION public.rpc_me(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_login(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_logout(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_courses(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_course(TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_activate_course(TEXT, BIGINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_update_challenge(TEXT, BIGINT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_join_course(TEXT, BIGINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_my_challenges(TEXT, BIGINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_plaza(TEXT, BIGINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_get_leaderboard(TEXT, BIGINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_submit_artifact(TEXT, BIGINT, BIGINT, TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_toggle_best(TEXT, BIGINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_delete_submission(TEXT, BIGINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_delete_group(TEXT, BIGINT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_manual_score(TEXT, BIGINT, BIGINT, INT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_export_all_scores(TEXT) TO anon, authenticated;
