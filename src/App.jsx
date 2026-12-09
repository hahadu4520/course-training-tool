import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  QrCode,
  Plus,
  LogOut,
  Play,
  Square,
  Upload,
  Image as ImageIcon,
  Video,
  Link2,
  ExternalLink,
  Trash2,
  Download,
  Edit3,
  X,
  Shield,
  Users,
  LayoutGrid,
  CheckCircle2,
  ChevronRight,
} from 'lucide-react';
import {
  getToken,
  setToken,
  formatTime,
} from './lib/api';
import {
  getTeacherInfo,
  getMe,
  login,
  logout,
  getNetworkQr,
  getCourses,
  createCourse,
  activateCourse,
  updateChallenge,
  joinCourse,
  getMyChallenges,
  getPlaza,
  getLeaderboard,
  submitArtifact,
  toggleBest,
  deleteSubmission,
  deleteGroup,
  adjustManualScore,
  subscribeLive,
  exportSingleCourseCsv,
  exportMultiDayScoresCsv,
} from './lib/backend';
import { playCelebrationSound } from './lib/sound';

export default function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);

  // Login form: 'leader' | 'admin', plus sub-actions: 'login' | 'register'
  const [loginMode, setLoginMode] = useState('leader');
  const [leaderAction, setLeaderAction] = useState('login'); // 'login' | 'register'
  const [adminAction, setAdminAction] = useState('login'); // 'login' | 'register'
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  // Scoped teacher classroom from URL (?t=<teacherId>)
  const urlTeacherId = useMemo(() => {
    const raw = new URLSearchParams(window.location.search).get('t');
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, []);
  const [teacherInfo, setTeacherInfo] = useState(null);

  // Course & Network
  const [courses, setCourses] = useState([]);
  const [selectedCourseId, setSelectedCourseId] = useState(null);
  const [network, setNetwork] = useState(null);

  // Isolated tab states
  const [tab, setTab] = useState('my'); // 'my' | 'plaza' | 'rank'
  const [myData, setMyData] = useState(null);
  const [plazaData, setPlazaData] = useState(null);
  const [rankData, setRankData] = useState(null);
  const [selectedChallengeId, setSelectedChallengeId] = useState(null);

  // Join new course button for already-logged-in leader
  const [joiningCourse, setJoiningCourse] = useState(false);
  const [joinError, setJoinError] = useState('');

  // Modals
  const [showQr, setShowQr] = useState(false);
  const [showSubmit, setShowSubmit] = useState(false);
  const [showNewCourse, setShowNewCourse] = useState(false);
  const [editingChallenge, setEditingChallenge] = useState(null);
  const [previewSub, setPreviewSub] = useState(null);

  // Submit form state
  const [artifactType, setArtifactType] = useState('image');
  const [file, setFile] = useState(null);
  const [filePreview, setFilePreview] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  // New course form state
  const [newCourseTitle, setNewCourseTitle] = useState('');
  const [newChallengeTitles, setNewChallengeTitles] = useState(['挑战 1', '挑战 2', '挑战 3']);

  // Celebration toast
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);

  useEffect(() => {
    if (!getToken()) {
      setAuthReady(true);
      return;
    }
    getMe()
      .then((res) => {
        const me = res.user || null;
        // If a leader scanned a different teacher's QR (?t=<id>), switch to that classroom's login
        if (
          me &&
          me.role === 'leader' &&
          urlTeacherId &&
          me.teacherId &&
          Number(me.teacherId) !== Number(urlTeacherId)
        ) {
          setToken('');
          setUser(null);
        } else {
          setUser(me);
        }
      })
      .catch(() => setToken(''))
      .finally(() => setAuthReady(true));
  }, [urlTeacherId]);

  useEffect(() => {
    if (user) return;
    getTeacherInfo(urlTeacherId)
      .then((info) => setTeacherInfo(info || null))
      .catch(() => setTeacherInfo(null));
  }, [user, urlTeacherId]);

  const loadData = useCallback(
    async (courseIdOverride = selectedCourseId) => {
      try {
        const [crs, net] = await Promise.all([getCourses(), getNetworkQr(user?.teacherId)]);
        setCourses(crs.courses || []);
        setNetwork(net);

        const targetId = courseIdOverride || crs.activeCourseId;
        setSelectedCourseId(targetId);

        const [myRes, plazaRes, rankRes] = await Promise.all([
          getMyChallenges(targetId),
          getPlaza(targetId),
          getLeaderboard(targetId),
        ]);

        setMyData(myRes);
        setPlazaData(plazaRes);
        setRankData(rankRes);

        setSelectedChallengeId((prev) => {
          if (prev && myRes.challenges.some((c) => c.id === prev)) return prev;
          const openCh = myRes.challenges.find((c) => c.status === 'open');
          return openCh ? openCh.id : myRes.challenges[0]?.id || null;
        });

        setPreviewSub((prev) =>
          prev ? plazaRes.submissions.find((s) => s.id === prev.id) || null : null
        );
      } catch (err) {
        console.error(err);
      }
    },
    [selectedCourseId, user?.teacherId]
  );

  useEffect(() => {
    if (!user) return;
    loadData();
  }, [user, loadData]);

  useEffect(() => {
    if (!user) return;
    const unsub = subscribeLive({
      onStateChanged: (ev) => {
        if (ev?.teacherId && user?.teacherId && Number(ev.teacherId) !== Number(user.teacherId)) {
          return;
        }
        loadData();
      },
      onCelebration: (ev) => {
        if (ev?.teacherId && user?.teacherId && Number(ev.teacherId) !== Number(user.teacherId)) {
          return;
        }
        setToast(ev);
        playCelebrationSound(ev.type);
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(null), 5000);
      },
    });
    return () => {
      clearTimeout(toastTimerRef.current);
      unsub();
    };
  }, [user, loadData]);

  const openChallengeId = useMemo(
    () => myData?.challenges?.find((c) => c.status === 'open')?.id || null,
    [myData]
  );
  useEffect(() => {
    if (openChallengeId && myData?.course?.id === myData?.activeCourseId) {
      setSelectedChallengeId(openChallengeId);
    }
  }, [openChallengeId, myData?.course?.id, myData?.activeCourseId]);

  const isAdmin = user?.role === 'admin';
  const isViewingActive = myData && myData.course.id === myData.activeCourseId;
  const myGroup = myData?.myGroup || null;

  const currentChallenge = useMemo(
    () => myData?.challenges?.find((c) => c.id === selectedChallengeId) || null,
    [myData, selectedChallengeId]
  );

  const myCurrentSubmission = useMemo(() => {
    if (!myData || !selectedChallengeId) return null;
    return myData.mySubmissions.find((s) => s.challenge_id === selectedChallengeId) || null;
  }, [myData, selectedChallengeId]);

  const plazaChallengeSubmissions = useMemo(() => {
    if (!plazaData || !selectedChallengeId) return [];
    return plazaData.submissions.filter((s) => s.challenge_id === selectedChallengeId);
  }, [plazaData, selectedChallengeId]);

  const canLeaderSubmit =
    !isAdmin && Boolean(myGroup) && Boolean(isViewingActive) && currentChallenge?.status === 'open';

  // --- Handlers ---
  const handleLogin = async (e) => {
    e.preventDefault();
    setLoginError('');
    setLoggingIn(true);
    try {
      const apiMode =
        loginMode === 'admin'
          ? adminAction === 'register'
            ? 'admin_register'
            : 'admin'
          : leaderAction === 'register'
          ? 'leader_register'
          : 'leader_login';
      const res = await login({
        username: username.trim(),
        password,
        mode: apiMode,
        teacherId: loginMode === 'leader' ? urlTeacherId || teacherInfo?.teacherId || null : null,
      });
      setToken(res.token);
      setUser(res.user);
      setPassword('');
      setTab(res.user.role === 'admin' ? 'plaza' : 'my');
    } catch (err) {
      setLoginError(err.message);
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    setUser(null);
    setMyData(null);
    setPlazaData(null);
    setRankData(null);
    setSelectedCourseId(null);
  };

  const handleJoinCurrentCourse = async () => {
    if (!user || !myData) return;
    setJoinError('');
    setJoiningCourse(true);
    try {
      await joinCourse(myData.course.id, user.username);
      await loadData();
    } catch (err) {
      setJoinError(err.message);
    } finally {
      setJoiningCourse(false);
    }
  };

  const handleSubmitArtifact = async (e) => {
    e.preventDefault();
    if (!myGroup || !currentChallenge) return;
    setSubmitError('');

    if (artifactType === 'link' && !linkUrl.trim()) {
      setSubmitError('请填写网页链接');
      return;
    }
    if ((artifactType === 'image' || artifactType === 'video') && !file) {
      setSubmitError(artifactType === 'image' ? '请选择图片' : '请选择视频');
      return;
    }

    setSubmitting(true);
    try {
      await submitArtifact({
        courseId: myData.course.id,
        challengeId: currentChallenge.id,
        groupId: myGroup.id,
        type: artifactType,
        file,
        linkUrl: linkUrl.trim(),
        note: note.trim(),
      });
      setShowSubmit(false);
      setFile(null);
      if (filePreview) URL.revokeObjectURL(filePreview);
      setFilePreview('');
      setLinkUrl('');
      setNote('');
      await loadData();
    } catch (err) {
      setSubmitError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleChallenge = async (ch) => {
    const nextStatus = ch.status === 'open' ? 'closed' : 'open';
    try {
      await updateChallenge(ch.id, { status: nextStatus });
      await loadData();
    } catch (err) {
      alert(err.message);
    }
  };

  const handleSaveChallengeTitle = async (e) => {
    e.preventDefault();
    if (!editingChallenge) return;
    try {
      await updateChallenge(editingChallenge.id, { title: editingChallenge.title });
      setEditingChallenge(null);
      await loadData();
    } catch (err) {
      alert(err.message);
    }
  };

  const handleToggleBest = async (submissionId) => {
    try {
      await toggleBest(submissionId);
      await loadData();
    } catch (err) {
      alert(err.message);
    }
  };

  const handleDeleteSubmission = async (submissionId) => {
    if (!confirm('确认删除该提交记录？')) return;
    try {
      await deleteSubmission(submissionId);
      setPreviewSub(null);
      await loadData();
    } catch (err) {
      alert(err.message);
    }
  };

  const handleQuickScore = async (groupId, points) => {
    try {
      await adjustManualScore({
        courseId: rankData.course.id,
        groupId,
        points,
        reason: points > 0 ? '老师奖励加分' : '老师扣分调整',
      });
      await loadData();
    } catch (err) {
      alert(err.message);
    }
  };

  const handleDeleteGroup = async (g) => {
    if (!confirm(`确认删除「#${g.group_number} ${g.name}」？`)) return;
    try {
      await deleteGroup(g.id);
      await loadData();
    } catch (err) {
      alert(err.message);
    }
  };

  const handleCreateCourse = async (e) => {
    e.preventDefault();
    if (!newCourseTitle.trim()) return;
    try {
      const res = await createCourse({
        title: newCourseTitle.trim(),
        challenges: newChallengeTitles.map((t, i) => ({ title: t.trim() || `挑战 ${i + 1}` })),
      });
      setShowNewCourse(false);
      setNewCourseTitle('');
      setSelectedCourseId(res.course.id);
      await loadData(res.course.id);
    } catch (err) {
      alert(err.message);
    }
  };

  const handleActivateCourse = async (courseId) => {
    try {
      await activateCourse(courseId);
      await loadData(courseId);
    } catch (err) {
      alert(err.message);
    }
  };

  const handleExportCsv = () => {
    if (!rankData) return;
    exportSingleCourseCsv(rankData.course.title, rankData.groups);
  };

  const handleExportMultiDayCsv = async () => {
    try {
      await exportMultiDayScoresCsv();
    } catch (err) {
      alert(err.message);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#FFFBF4] flex items-center justify-center text-[#96887B] text-sm">
        正在进入教室...
      </div>
    );
  }

  // --- Clean Warm Login Screen ---
  if (!user) {
    return (
      <div className="min-h-screen bg-[#FFFBF4] flex items-center justify-center p-4">
        <div className="w-full max-w-sm soft-modal rounded-3xl p-8 space-y-6">
          <div className="text-center space-y-2">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-[#FFF3CC] flex items-center justify-center text-2xl">
              🏆
            </div>
            <h1 className="text-2xl font-bold text-[#2D2622] tracking-tight pt-1">
              课程实战挑战赛
            </h1>
            <p className="text-xs text-[#8C7E72]">选择你的身份，开启今天的挑战吧</p>
          </div>

          <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#F6EFE4] rounded-2xl">
            <button
              type="button"
              onClick={() => {
                setLoginMode('leader');
                setLoginError('');
                if (username === 'admin') setUsername('');
              }}
              className={`py-2 text-sm font-semibold rounded-xl transition ${
                loginMode === 'leader'
                  ? 'bg-[#FF7849] text-white shadow-xs'
                  : 'text-[#6E6054] hover:text-[#2D2622]'
              }`}
            >
              🙋 组长入口
            </button>
            <button
              type="button"
              onClick={() => {
                setLoginMode('admin');
                setLoginError('');
                if (adminAction === 'login' && !username) setUsername('admin');
              }}
              className={`py-2 text-sm font-semibold rounded-xl transition ${
                loginMode === 'admin'
                  ? 'bg-[#2BB673] text-white shadow-xs'
                  : 'text-[#6E6054] hover:text-[#2D2622]'
              }`}
            >
              👩‍🏫 老师管理员
            </button>
          </div>

          {loginMode === 'leader' && teacherInfo?.teacherName && (
            <div className="text-center text-xs bg-[#FFF6EC] border border-[#F3DFC8] text-[#7A5B3E] rounded-xl px-3 py-2">
              当前教室：<span className="font-bold text-[#2D2622]">{teacherInfo.teacherName}</span>
              {teacherInfo.courseTitle ? ` · ${teacherInfo.courseTitle}` : ''}
            </div>
          )}

          {loginMode === 'leader' ? (
            <div className="flex items-center justify-center gap-6 border-b border-[#F2EAE0] pb-2.5 text-xs font-bold">
              <button
                type="button"
                onClick={() => {
                  setLeaderAction('login');
                  setLoginError('');
                }}
                className={`pb-1 transition border-b-2 ${
                  leaderAction === 'login'
                    ? 'text-[#FF7849] border-[#FF7849]'
                    : 'text-[#96887B] border-transparent hover:text-[#5C5046]'
                }`}
              >
                已有小组登录
              </button>
              <button
                type="button"
                onClick={() => {
                  setLeaderAction('register');
                  setLoginError('');
                }}
                className={`pb-1 transition border-b-2 ${
                  leaderAction === 'register'
                    ? 'text-[#FF7849] border-[#FF7849]'
                    : 'text-[#96887B] border-transparent hover:text-[#5C5046]'
                }`}
              >
                创建新小组
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-6 border-b border-[#F2EAE0] pb-2.5 text-xs font-bold">
              <button
                type="button"
                onClick={() => {
                  setAdminAction('login');
                  setLoginError('');
                  if (!username) setUsername('admin');
                }}
                className={`pb-1 transition border-b-2 ${
                  adminAction === 'login'
                    ? 'text-[#2BB673] border-[#2BB673]'
                    : 'text-[#96887B] border-transparent hover:text-[#5C5046]'
                }`}
              >
                老师登录
              </button>
              <button
                type="button"
                onClick={() => {
                  setAdminAction('register');
                  setLoginError('');
                  if (username === 'admin') setUsername('');
                }}
                className={`pb-1 transition border-b-2 ${
                  adminAction === 'register'
                    ? 'text-[#2BB673] border-[#2BB673]'
                    : 'text-[#96887B] border-transparent hover:text-[#5C5046]'
                }`}
              >
                注册老师账号
              </button>
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#5C5046] mb-1.5">
                {loginMode === 'admin' ? '老师账号' : '小组名称'}
              </label>
              <input
                type="text"
                required
                maxLength={30}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={
                  loginMode === 'admin'
                    ? adminAction === 'register'
                      ? '设置老师账号（如 张老师）'
                      : '输入老师账号（默认 admin）'
                    : leaderAction === 'register'
                    ? '给你们组起个响亮的名字'
                    : '输入已创建的小组名称'
                }
                className="w-full px-4 py-2.5 rounded-xl border border-[#E6DAC8] bg-[#FFFDF9] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#FF7849]/30 focus:border-[#FF7849] text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#5C5046] mb-1.5">
                {loginMode === 'admin' ? '老师密码' : '小组密码'}
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  loginMode === 'admin'
                    ? adminAction === 'register'
                      ? '设置登录密码（至少4位）'
                      : '请输入老师密码'
                    : leaderAction === 'register'
                    ? '设置本组密码（至少3位）'
                    : '输入本组密码'
                }
                className="w-full px-4 py-2.5 rounded-xl border border-[#E6DAC8] bg-[#FFFDF9] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#FF7849]/30 focus:border-[#FF7849] text-sm"
              />
              {loginMode === 'leader' ? (
                <p className="text-[11px] text-[#96887B] mt-1.5 leading-relaxed">
                  {leaderAction === 'register'
                    ? '创建后将按时间自动编号，后续 3 天均凭此组名与密码登录'
                    : '输错组名不会误建新组；首次参加请点上方「创建新小组」'}
                </p>
              ) : (
                <p className="text-[11px] text-[#96887B] mt-1.5 leading-relaxed">
                  {adminAction === 'register'
                    ? '注册后将自动开通独立教室与专属扫码链接，与其他老师数据完全隔离'
                    : '使用你注册的老师账号登录管理自己的课程与小组'}
                </p>
              )}
            </div>

            {loginError && (
              <div className="text-xs font-medium text-[#B42318] bg-[#FFF0EE] border border-[#FECDCA] rounded-xl px-3.5 py-2.5">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loggingIn}
              className={`w-full py-3 rounded-xl text-white text-sm font-bold transition disabled:opacity-50 ${
                loginMode === 'admin'
                  ? 'bg-[#2BB673] hover:bg-[#239F63]'
                  : 'bg-[#FF7849] hover:bg-[#F06535]'
              }`}
            >
              {loggingIn
                ? '正在进入...'
                : loginMode === 'admin'
                ? adminAction === 'register'
                  ? '注册老师账号并开通教室'
                  : '进入老师管理台'
                : leaderAction === 'register'
                ? '创建新小组并进入'
                : '登录进入课堂'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (!myData || !plazaData || !rankData) {
    return (
      <div className="min-h-screen bg-[#FFFBF4] flex items-center justify-center text-[#96887B] text-sm">
        正在加载课堂数据...
      </div>
    );
  }

  // Reusable left sidebar for Challenges (breaks monotonous horizontal stacking!)
  const renderChallengeSidebar = (challengesList, mode) => (
    <aside className="w-full lg:w-72 shrink-0 space-y-2.5">
      <div className="px-2 flex items-center justify-between">
        <span className="text-xs font-bold text-[#96887B] tracking-wide">本课挑战关卡</span>
        <span className="text-[11px] text-[#B0A294]">共 {challengesList.length} 关</span>
      </div>

      <div className="grid grid-cols-3 lg:grid-cols-1 gap-2.5">
        {challengesList.map((ch) => {
          const selected = ch.id === selectedChallengeId;
          const myDone = myData.mySubmissions.some((s) => s.challenge_id === ch.id);
          const isOpen = ch.status === 'open';
          const isClosed = ch.status === 'closed';

          return (
            <div
              key={ch.id}
              onClick={() => setSelectedChallengeId(ch.id)}
              className={`rounded-2xl p-3.5 cursor-pointer transition border ${
                selected
                  ? mode === 'plaza'
                    ? 'bg-[#EBF5FF] border-[#99CBFF] shadow-xs'
                    : 'bg-[#FFF3EC] border-[#FFC2A8] shadow-xs'
                  : 'bg-white border-[#EFE7DA] hover:border-[#DFD2BE]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-7 h-7 rounded-xl flex items-center justify-center text-xs font-bold shrink-0 ${
                      selected
                        ? mode === 'plaza'
                          ? 'bg-[#3898FF] text-white'
                          : 'bg-[#FF7849] text-white'
                        : 'bg-[#F6EFE4] text-[#7D6F63]'
                    }`}
                  >
                    0{ch.seq}
                  </span>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-[#2D2622] truncate">{ch.title}</div>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <span
                        className={`text-[11px] font-semibold ${
                          isOpen
                            ? 'text-[#1D8A56]'
                            : isClosed
                            ? 'text-[#B07A00]'
                            : 'text-[#9A8C7E]'
                        }`}
                      >
                        {isOpen ? '● 进行中' : isClosed ? '已结束' : '未开启'}
                      </span>
                      <span className="hidden lg:inline text-[11px] text-[#B0A294]">·</span>
                      <span className="hidden lg:inline text-[11px] text-[#8C7E72]">
                        {mode === 'my' && !isAdmin
                          ? myDone
                            ? '本组已交'
                            : '待提交'
                          : `${ch.submission_count} 份作品`}
                      </span>
                    </div>
                  </div>
                </div>

                {selected && (
                  <ChevronRight
                    className={`hidden lg:block w-4 h-4 shrink-0 mt-1.5 ${
                      mode === 'plaza' ? 'text-[#3898FF]' : 'text-[#FF7849]'
                    }`}
                  />
                )}
              </div>

              {/* Admin quick controls inside vertical sidebar item */}
              {mode === 'my' && isAdmin && (
                <div className="hidden lg:flex items-center justify-between gap-2 mt-3 pt-2.5 border-t border-[#EFE7DA]/80">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingChallenge({ ...ch });
                    }}
                    className="inline-flex items-center gap-1 text-xs text-[#8C7E72] hover:text-[#2D2622]"
                  >
                    <Edit3 className="w-3 h-3" /> 改名
                  </button>
                  {isViewingActive && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleChallenge(ch);
                      }}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                        isOpen
                          ? 'bg-[#FFF0C2] hover:bg-[#FFE38E] text-[#8F6000]'
                          : 'bg-[#2BB673] hover:bg-[#229A5F] text-white'
                      }`}
                    >
                      {isOpen ? (
                        <>
                          <Square className="w-3 h-3" /> 结束
                        </>
                      ) : (
                        <>
                          <Play className="w-3 h-3" /> 开启
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Scoring rule tip card on desktop sidebar */}
      <div className="hidden lg:block rounded-2xl bg-[#FFF7E0] border border-[#F5E4B3] p-4 space-y-1.5">
        <div className="text-xs font-bold text-[#8A5D00]">🎯 计分规则</div>
        <p className="text-xs text-[#7D6329] leading-relaxed">
          提交作品基础 <span className="font-bold text-[#1D8A56]">+10 分</span>；每轮<strong>第 1 个提交</strong>额外 <span className="font-bold text-[#D96B00]">+5 分</span>；现场评为<strong>最佳产物</strong>额外 <span className="font-bold text-[#D93664]">+10 分</span>。
        </p>
      </div>
    </aside>
  );

  return (
    <div className="min-h-screen bg-[#FFFBF4] text-[#2D2622] pb-20">
      {/* Soft Celebration Toast */}
      {toast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-pop-in">
          <div className="px-5 py-3 rounded-2xl bg-[#FFF3CC] text-[#2D2622] border border-[#F2D57E] shadow-lg flex items-center gap-3 text-sm">
            <span className="text-lg">{toast.type === 'BEST_WORK' ? '👑' : '⚡'}</span>
            <span className="font-bold">
              #{toast.groupNumber} {toast.groupName} · {toast.reason}
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-[#FF5C85] text-white font-bold text-xs">
              +{toast.points} 分
            </span>
          </div>
        </div>
      )}

      {/* Top Header */}
      <header className="bg-white/95 border-b border-[#EFE7DA] sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-2">
          {/* Left: Course Selector */}
          <div className="flex items-center gap-2 min-w-0">
            <select
              value={selectedCourseId || ''}
              onChange={(e) => {
                const cid = Number(e.target.value);
                setSelectedCourseId(cid);
                loadData(cid);
              }}
              className="min-w-[84px] max-w-[120px] sm:max-w-[210px] truncate px-2.5 py-1.5 rounded-xl border border-[#E6DAC8] bg-[#FFFBF4] text-xs sm:text-sm font-semibold text-[#2D2622] focus:outline-none focus:border-[#FF7849]"
            >
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.is_active ? '● ' : '[历史] '}
                  {c.title}
                </option>
              ))}
            </select>

            {isAdmin && (
              <button
                onClick={() => {
                  const today = new Date().toISOString().slice(0, 10);
                  setNewCourseTitle(`新课程 (${today})`);
                  setShowNewCourse(true);
                }}
                className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#FF7849] hover:bg-[#F06535] text-white text-xs font-bold transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">开新课</span>
              </button>
            )}

            {isAdmin && !isViewingActive && (
              <button
                onClick={() => handleActivateCourse(myData.course.id)}
                className="shrink-0 px-3 py-1.5 rounded-xl bg-[#FFF3CC] hover:bg-[#FFE8A3] text-[#8A5D00] text-xs font-bold transition"
              >
                设为当前课
              </button>
            )}
          </div>

          {/* Center: 3 Clean Tabs */}
          <div className="flex items-center bg-[#F6EFE4] p-1 rounded-2xl shrink-0 gap-1">
            <button
              onClick={() => setTab('my')}
              className={`px-3 sm:px-4 py-1.5 rounded-xl text-xs sm:text-sm font-bold transition ${
                tab === 'my'
                  ? 'bg-[#FF7849] text-white shadow-xs'
                  : 'text-[#6E6054] hover:text-[#2D2622]'
              }`}
            >
              {isAdmin ? '挑战管理' : '我的挑战'}
            </button>
            <button
              onClick={() => setTab('plaza')}
              className={`px-3 sm:px-4 py-1.5 rounded-xl text-xs sm:text-sm font-bold transition ${
                tab === 'plaza'
                  ? 'bg-[#3898FF] text-white shadow-xs'
                  : 'text-[#6E6054] hover:text-[#2D2622]'
              }`}
            >
              成果广场
            </button>
            <button
              onClick={() => setTab('rank')}
              className={`px-3 sm:px-4 py-1.5 rounded-xl text-xs sm:text-sm font-bold transition flex items-center gap-1.5 ${
                tab === 'rank'
                  ? 'bg-[#FFD24C] text-[#2D2622] shadow-xs'
                  : 'text-[#6E6054] hover:text-[#2D2622]'
              }`}
            >
              <span>排行榜</span>
              <span
                className={`text-[11px] px-1.5 rounded-full font-semibold ${
                  tab === 'rank' ? 'bg-white/80 text-[#2D2622]' : 'bg-[#EAE0D0] text-[#6E6054]'
                }`}
              >
                {rankData.groups.length}
              </span>
            </button>
          </div>

          {/* Right: QR + Account */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => setShowQr(true)}
              title="扫码进入"
              className="p-2 rounded-xl border border-[#E6DAC8] bg-[#FFFBF4] hover:bg-[#F6EFE4] text-[#5C5046] transition"
            >
              <QrCode className="w-4 h-4" />
            </button>

            <div className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F6EFE4] text-xs font-semibold text-[#5C5046]">
              {isAdmin ? (
                <Shield className="w-3.5 h-3.5 text-[#2BB673]" />
              ) : (
                <Users className="w-3.5 h-3.5 text-[#FF7849]" />
              )}
              <span>
                {isAdmin
                  ? `老师 (${user.username})`
                  : myGroup
                  ? `#${myGroup.group_number} ${myGroup.name}`
                  : `组长 · ${user.username}`}
              </span>
            </div>

            <button
              onClick={handleLogout}
              title="切换账号 / 退出"
              className="p-2 rounded-xl border border-[#E6DAC8] bg-[#FFFBF4] hover:bg-[#FFE8EF] hover:border-[#FFC2D4] text-[#7D6F63] hover:text-[#D93664] transition"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-4 pt-6 space-y-6">
        {/* Leader: one-click join if teacher opened a new course */}
        {!isAdmin && isViewingActive && !myGroup && (
          <div className="soft-card rounded-2xl px-5 py-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-bold text-[#2D2622] text-sm">
                🎉 新课程已开启！以「{user.username}」加入本节课吧
              </div>
              <p className="text-xs text-[#8C7E72] mt-0.5">
                全应用组别配额 {myData.totalGroupsInApp} / {myData.maxTotalGroups}
              </p>
              {joinError && <p className="text-xs text-[#D92D20] mt-1">{joinError}</p>}
            </div>
            <button
              onClick={handleJoinCurrentCourse}
              disabled={joiningCourse || myData.totalGroupsInApp >= myData.maxTotalGroups}
              className="px-4 py-2 rounded-xl bg-[#FF7849] hover:bg-[#F06535] text-white text-sm font-bold disabled:opacity-50 transition"
            >
              {joiningCourse ? '加入中...' : `加入本课（编号 #${myData.groupCount + 1}）`}
            </button>
          </div>
        )}

        {/* TAB 1: MY CHALLENGES / ADMIN CONTROL (Left Sidebar + Right Stage) */}
        {tab === 'my' && (
          <div className="flex flex-col lg:flex-row gap-6 items-start">
            {renderChallengeSidebar(myData.challenges, 'my')}

            <section className="flex-1 w-full min-w-0">
              {isAdmin ? (
                <div className="soft-card rounded-3xl p-7 space-y-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <span className="inline-block text-xs font-bold text-[#FF7849] bg-[#FFF0EA] px-3 py-1 rounded-full mb-2">
                        挑战 {currentChallenge?.seq}
                      </span>
                      <h2 className="text-xl font-bold text-[#2D2622]">
                        {currentChallenge?.title}
                      </h2>
                      <p className="text-xs text-[#8C7E72] mt-1">
                        当前状态：
                        {currentChallenge?.status === 'open'
                          ? '正在开放提交'
                          : currentChallenge?.status === 'closed'
                          ? '已截止提交'
                          : '尚未开启'}
                      </p>
                    </div>

                    {isViewingActive && currentChallenge && (
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setEditingChallenge({ ...currentChallenge })}
                          className="px-3.5 py-2 rounded-xl border border-[#E6DAC8] hover:bg-[#FFFBF4] text-xs font-bold text-[#5C5046]"
                        >
                          修改标题
                        </button>
                        <button
                          onClick={() => handleToggleChallenge(currentChallenge)}
                          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition ${
                            currentChallenge.status === 'open'
                              ? 'bg-[#FFF0C2] hover:bg-[#FFE38E] text-[#8F6000]'
                              : 'bg-[#2BB673] hover:bg-[#229A5F] text-white'
                          }`}
                        >
                          {currentChallenge.status === 'open' ? (
                            <>
                              <Square className="w-3.5 h-3.5" /> 结束本轮提交
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5" /> 开启本轮挑战
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Clean Stat Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div className="rounded-2xl bg-[#FFFBF4] border border-[#EFE7DA] p-4">
                      <div className="text-xs text-[#8C7E72]">本轮已交作品</div>
                      <div className="text-2xl font-bold text-[#2D2622] mt-1">
                        {currentChallenge?.submission_count || 0}
                        <span className="text-xs font-normal text-[#96887B] ml-1">
                          / {myData.groupCount} 组
                        </span>
                      </div>
                    </div>
                    <div className="rounded-2xl bg-[#FFFBF4] border border-[#EFE7DA] p-4">
                      <div className="text-xs text-[#8C7E72]">本课小组总数</div>
                      <div className="text-2xl font-bold text-[#2D2622] mt-1">
                        {myData.groupCount}
                        <span className="text-xs font-normal text-[#96887B] ml-1">组</span>
                      </div>
                    </div>
                    <div className="rounded-2xl bg-[#FFFBF4] border border-[#EFE7DA] p-4 col-span-2 sm:col-span-1">
                      <div className="text-xs text-[#8C7E72]">全应用组数配额</div>
                      <div className="text-2xl font-bold text-[#2D2622] mt-1">
                        {myData.totalGroupsInApp}
                        <span className="text-xs font-normal text-[#96887B] ml-1">
                          / {myData.maxTotalGroups}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 flex items-center justify-between flex-wrap gap-3 border-t border-[#F4ECE0]">
                    <p className="text-xs text-[#8C7E72]">
                      前往「成果广场」查看全班作品并评定最佳产物（+10 分）
                    </p>
                    <button
                      onClick={() => setTab('plaza')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#3898FF] hover:bg-[#2385F0] text-white text-sm font-bold transition"
                    >
                      <LayoutGrid className="w-4 h-4" />
                      去成果广场点评
                    </button>
                  </div>
                </div>
              ) : (
                /* LEADER WORKSPACE: Strictly isolated to own group */
                <div className="soft-card rounded-3xl p-6 sm:p-7 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 mb-1.5">
                        <span className="text-xs font-bold text-[#FF7849] bg-[#FFF0EA] px-2.5 py-0.5 rounded-full">
                          挑战 {currentChallenge?.seq}
                        </span>
                        <span
                          className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${
                            currentChallenge?.status === 'open'
                              ? 'bg-[#E6F8EE] text-[#1D8A56]'
                              : currentChallenge?.status === 'closed'
                              ? 'bg-[#FFF5D6] text-[#9A6700]'
                              : 'bg-[#F6EFE4] text-[#8C7E72]'
                          }`}
                        >
                          {currentChallenge?.status === 'open'
                            ? '进行中'
                            : currentChallenge?.status === 'closed'
                            ? '已结束'
                            : '未开启'}
                        </span>
                      </div>
                      <h2 className="font-bold text-[#2D2622] text-xl">
                        {currentChallenge?.title}
                      </h2>
                      {myGroup && (
                        <p className="text-xs text-[#8C7E72] mt-1">
                          #{myGroup.group_number} {myGroup.name} · 这里仅展示本组成果
                        </p>
                      )}
                    </div>
                  </div>

                  {myCurrentSubmission ? (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-[#1D8A56] bg-[#E6F8EE] px-2.5 py-1 rounded-full inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            已提交（第 {myCurrentSubmission.submit_order} 交）
                          </span>
                          <span className="text-[#96887B]">
                            {formatTime(myCurrentSubmission.submitted_at)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {myCurrentSubmission.is_first && (
                            <span className="px-2.5 py-1 rounded-full bg-[#FFF3CC] text-[#8A5D00] font-bold">
                              ⚡ 首交 +5分
                            </span>
                          )}
                          {myCurrentSubmission.is_best && (
                            <span className="px-2.5 py-1 rounded-full bg-[#FFE8EF] text-[#C2255C] font-bold">
                              👑 最佳 +10分
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="rounded-2xl bg-[#FFFBF4] border border-[#EFE7DA] p-5 flex flex-col items-center justify-center">
                        {myCurrentSubmission.type === 'image' && (
                          <img
                            src={myCurrentSubmission.content_url}
                            alt="本组成果"
                            className="max-h-[420px] max-w-full rounded-2xl object-contain"
                          />
                        )}
                        {myCurrentSubmission.type === 'video' && (
                          <video
                            src={myCurrentSubmission.content_url}
                            controls
                            className="max-h-[420px] max-w-full rounded-2xl bg-[#2D2622]"
                          />
                        )}
                        {myCurrentSubmission.type === 'link' && (
                          <a
                            href={myCurrentSubmission.content_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-2 text-sm font-semibold text-[#1D78D8] hover:underline break-all py-6"
                          >
                            <ExternalLink className="w-4 h-4 shrink-0" />
                            <span>{myCurrentSubmission.content_url}</span>
                          </a>
                        )}
                        {myCurrentSubmission.note && (
                          <p className="text-xs text-[#6E6054] mt-3.5 bg-white px-4 py-1.5 rounded-full border border-[#EFE7DA]">
                            📝 {myCurrentSubmission.note}
                          </p>
                        )}
                      </div>

                      {canLeaderSubmit && (
                        <div className="flex justify-center pt-1">
                          <button
                            onClick={() => {
                              setSubmitError('');
                              setShowSubmit(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#FFF3EC] hover:bg-[#FFE5D6] text-[#D95525] text-sm font-bold transition"
                          >
                            <Upload className="w-4 h-4" />
                            重新上传 / 更新本轮成果
                          </button>
                        </div>
                      )}
                    </div>
                  ) : canLeaderSubmit ? (
                    <div className="rounded-2xl border-2 border-dashed border-[#FFD0BC] py-16 px-6 text-center space-y-3.5 bg-[#FFF8F4]">
                      <div className="w-14 h-14 rounded-2xl bg-[#FFF0EA] text-2xl flex items-center justify-center mx-auto">
                        🚀
                      </div>
                      <div>
                        <p className="font-bold text-[#2D2622] text-base">
                          上传本组在「{currentChallenge?.title}」的成果
                        </p>
                        <p className="text-xs text-[#8C7E72] mt-1">
                          支持图片、视频或网页工具链接，提交即得 +10 分，第 1 个提交再加 +5 分
                        </p>
                      </div>
                      <button
                        onClick={() => {
                          setSubmitError('');
                          setShowSubmit(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-6 py-3 rounded-xl bg-[#FF7849] hover:bg-[#F06535] text-white text-sm font-bold transition"
                      >
                        <Upload className="w-4 h-4" />
                        上传本轮成果
                      </button>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-dashed border-[#E6DAC8] py-16 px-6 text-center text-[#8C7E72] space-y-3 bg-[#FFFDF9]">
                      {currentChallenge?.status === 'pending' ? (
                        <>
                          <div className="text-3xl">⏳</div>
                          <p className="text-sm font-semibold text-[#6E6054]">
                            等待老师开启本轮挑战
                          </p>
                        </>
                      ) : !isViewingActive ? (
                        <>
                          <div className="text-3xl">📚</div>
                          <p className="text-sm font-semibold text-[#6E6054]">
                            当前正在查看历史课程，无法提交成果
                          </p>
                        </>
                      ) : !myGroup ? (
                        <>
                          <div className="text-3xl">🙋</div>
                          <p className="text-sm font-semibold text-[#6E6054]">
                            本轮挑战正在进行中，请先加入本节课即可上传成果
                          </p>
                          <button
                            onClick={handleJoinCurrentCourse}
                            disabled={
                              joiningCourse || myData.totalGroupsInApp >= myData.maxTotalGroups
                            }
                            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#FF7849] hover:bg-[#F06535] text-white text-sm font-bold disabled:opacity-50 transition"
                          >
                            {joiningCourse
                              ? '加入中...'
                              : `以「${user.username}」加入本课（编号 #${myData.groupCount + 1}）`}
                          </button>
                        </>
                      ) : (
                        <>
                          <div className="text-3xl">🔒</div>
                          <p className="text-sm font-semibold text-[#6E6054]">本轮挑战已结束提交</p>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: PUBLIC PLAZA (Left Challenge Sidebar + Right Gallery) */}
        {tab === 'plaza' && (
          <div className="flex flex-col lg:flex-row gap-6 items-start">
            {renderChallengeSidebar(plazaData.challenges, 'plaza')}

            <section className="flex-1 w-full min-w-0 space-y-4">
              <div className="flex items-center justify-between px-1">
                <h2 className="font-bold text-[#2D2622] text-base">
                  {currentChallenge?.title} · 全部作品（{plazaChallengeSubmissions.length}）
                </h2>
                <span className="text-xs text-[#96887B]">点击卡片查看详情</span>
              </div>

              {plazaChallengeSubmissions.length === 0 ? (
                <div className="soft-card rounded-3xl py-24 text-center space-y-2">
                  <div className="text-4xl">🎨</div>
                  <p className="text-sm font-semibold text-[#8C7E72]">
                    当前挑战还没有小组上传作品
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                  {plazaChallengeSubmissions.map((sub) => (
                    <div
                      key={sub.id}
                      onClick={() => setPreviewSub(sub)}
                      className={`bg-white rounded-2xl overflow-hidden cursor-pointer transition hover:-translate-y-0.5 hover:shadow-md border ${
                        sub.is_best
                          ? 'border-[#FFB3C7] ring-1 ring-[#FFE0E9]'
                          : sub.is_first
                          ? 'border-[#FFE082]'
                          : 'border-[#EFE7DA]'
                      }`}
                    >
                      <div className="relative h-44 bg-[#F8F3EA] flex items-center justify-center overflow-hidden">
                        {sub.type === 'image' && (
                          <img
                            src={sub.content_url}
                            alt={sub.group_name}
                            className="w-full h-full object-cover"
                          />
                        )}
                        {sub.type === 'video' && (
                          <div className="relative w-full h-full bg-[#2D2622] flex items-center justify-center">
                            <video
                              src={sub.content_url}
                              className="w-full h-full object-cover opacity-80"
                              muted
                            />
                            <div className="w-11 h-11 rounded-full bg-white/90 flex items-center justify-center absolute shadow">
                              <Video className="w-5 h-5 text-[#2D2622]" />
                            </div>
                          </div>
                        )}
                        {sub.type === 'link' && (
                          <div className="p-5 text-center space-y-2">
                            <div className="w-11 h-11 rounded-2xl bg-[#EBF5FF] flex items-center justify-center mx-auto">
                              <Link2 className="w-5 h-5 text-[#3898FF]" />
                            </div>
                            <p className="text-xs font-medium text-[#1D78D8] line-clamp-2 break-all">
                              {sub.content_url}
                            </p>
                          </div>
                        )}

                        <span className="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full bg-white/95 text-[#2D2622] text-[11px] font-bold shadow-xs">
                          第 {sub.submit_order} 交
                        </span>

                        <div className="absolute top-2.5 right-2.5 flex gap-1">
                          {sub.is_first && (
                            <span className="px-2 py-0.5 rounded-full bg-[#FFD24C] text-[#2D2622] text-[11px] font-bold shadow-xs">
                              ⚡ +5
                            </span>
                          )}
                          {sub.is_best && (
                            <span className="px-2 py-0.5 rounded-full bg-[#FF5C85] text-white text-[11px] font-bold shadow-xs">
                              👑 +10
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="p-3.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-[#2D2622] truncate">
                            <span className="text-[#FF7849] mr-1">#{sub.group_number}</span>
                            {sub.group_name}
                          </div>
                          <div className="text-xs text-[#96887B] truncate mt-0.5">
                            {sub.note || formatTime(sub.submitted_at)}
                          </div>
                        </div>

                        {isAdmin && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleBest(sub.id);
                            }}
                            className={`shrink-0 px-2.5 py-1.5 rounded-xl text-xs font-bold transition ${
                              sub.is_best
                                ? 'bg-[#FF5C85] text-white'
                                : 'bg-[#FFF5D6] hover:bg-[#FFE8A3] text-[#8A5D00]'
                            }`}
                          >
                            {sub.is_best ? '已评最佳' : '评最佳 +10'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 3: LEADERBOARD (Top 3 Podium + Clean Full Ranking List) */}
        {tab === 'rank' && (
          <div className="space-y-5">
            {/* Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
              <div className="flex items-center gap-2.5">
                <h2 className="font-bold text-[#2D2622] text-lg">🏆 本课积分排行榜</h2>
                <span className="text-xs font-medium text-[#8C7E72] bg-[#F6EFE4] px-2.5 py-1 rounded-full">
                  本课 {rankData.groups.length} 组 · 全站 {rankData.totalGroupsInApp}/
                  {rankData.maxTotalGroups}
                </span>
              </div>

              {isAdmin && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleExportCsv}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-white border border-[#E6DAC8] hover:bg-[#FFFBF4] text-xs font-bold text-[#5C5046] transition"
                  >
                    <Download className="w-3.5 h-3.5 text-[#FF7849]" />
                    导出本课 CSV
                  </button>
                  <button
                    onClick={handleExportMultiDayCsv}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#FFF3CC] hover:bg-[#FFE8A3] text-xs font-bold text-[#8A5D00] transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    导出多日分挑战总表
                  </button>
                </div>
              )}
            </div>

            {rankData.groups.length === 0 ? (
              <div className="soft-card rounded-3xl py-20 text-center space-y-2">
                <div className="text-3xl">🌱</div>
                <p className="text-sm font-semibold text-[#8C7E72]">还没有小组加入本节课</p>
              </div>
            ) : (
              <>
                {/* Top 3 Highlight Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {rankData.groups.slice(0, 3).map((g) => {
                    const isFirst = g.rank === 1;
                    return (
                      <div
                        key={g.id}
                        className={`rounded-3xl p-5 border transition ${
                          isFirst
                            ? 'bg-[#FFF8DE] border-[#F5DC8B]'
                            : g.rank === 2
                            ? 'bg-white border-[#E5E7EB]'
                            : 'bg-[#FFF6EE] border-[#F6D7BC]'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-3">
                          <span className="text-2xl">
                            {g.rank === 1 ? '🥇' : g.rank === 2 ? '🥈' : '🥉'}
                          </span>
                          {isFirst && g.total_score > 0 && (
                            <span className="text-xs font-bold text-[#8A5D00] bg-[#FFE89E] px-2.5 py-1 rounded-full">
                              🎁 冠军礼物
                            </span>
                          )}
                        </div>
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-[#FF7849]">
                              第 {g.group_number} 组
                            </div>
                            <div className="text-lg font-bold text-[#2D2622] truncate mt-0.5">
                              {g.name}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-3xl font-extrabold text-[#2D2622]">
                              {g.total_score}
                            </span>
                            <span className="text-xs text-[#8C7E72] ml-0.5">分</span>
                          </div>
                        </div>
                        <div className="mt-3 pt-3 border-t border-black/5 flex items-center justify-between text-xs text-[#7D6F63]">
                          <span>已交 {g.submission_count}/3</span>
                          <div className="flex items-center gap-2">
                            {g.first_count > 0 && (
                              <span className="text-[#B87A00] font-semibold">
                                ⚡ ×{g.first_count}
                              </span>
                            )}
                            {g.best_count > 0 && (
                              <span className="text-[#D93664] font-semibold">
                                👑 ×{g.best_count}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Full Ranking List */}
                <div className="soft-card rounded-3xl overflow-hidden">
                  <div className="divide-y divide-[#F4ECE0]">
                    {rankData.groups.map((g) => (
                      <div
                        key={g.id}
                        className={`px-5 py-3.5 flex items-center justify-between gap-3 ${
                          g.rank === 1 ? 'bg-[#FFFDF5]' : 'bg-white'
                        }`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <span
                            className={`w-8 h-8 rounded-xl flex items-center justify-center text-xs font-bold shrink-0 ${
                              g.rank === 1
                                ? 'bg-[#FFF0B8] text-[#8A5D00]'
                                : g.rank === 2
                                ? 'bg-[#F1F3F5] text-[#495057]'
                                : g.rank === 3
                                ? 'bg-[#FFE8D4] text-[#9C4A1A]'
                                : 'bg-[#F6EFE4] text-[#8C7E72]'
                            }`}
                          >
                            {g.rank}
                          </span>

                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-sm text-[#2D2622] truncate">
                                <span className="text-[#FF7849] mr-1">#{g.group_number}</span>
                                {g.name}
                              </span>
                              {myGroup && g.id === myGroup.id && (
                                <span className="text-[10px] font-bold bg-[#FF7849] text-white px-2 py-0.5 rounded-full shrink-0">
                                  本组
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[#96887B] flex items-center gap-2.5 mt-0.5">
                              <span>已交 {g.submission_count}/3</span>
                              {g.first_count > 0 && (
                                <span className="text-[#B87A00]">首交×{g.first_count}</span>
                              )}
                              {g.best_count > 0 && (
                                <span className="text-[#D93664]">最佳×{g.best_count}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          {isAdmin && (
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => handleQuickScore(g.id, 5)}
                                className="px-2.5 py-1 rounded-lg bg-[#E6F8EE] hover:bg-[#2BB673] text-[#1D8A56] hover:text-white text-xs font-bold transition"
                              >
                                +5
                              </button>
                              <button
                                onClick={() => handleQuickScore(g.id, -5)}
                                className="px-2.5 py-1 rounded-lg bg-[#FFE8EF] hover:bg-[#FF5C85] text-[#C2255C] hover:text-white text-xs font-bold transition"
                              >
                                -5
                              </button>
                              <button
                                onClick={() => handleDeleteGroup(g)}
                                title="删除小组"
                                className="p-1.5 rounded-lg text-[#C7B9A5] hover:text-[#FF5C85] hover:bg-[#FFE8EF]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                          <div className="text-right min-w-[54px]">
                            <span className="text-lg font-extrabold text-[#2D2622]">
                              {g.total_score}
                            </span>
                            <span className="text-xs text-[#96887B] ml-0.5">分</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </main>

      {/* MODAL: QR Code */}
      {showQr && network?.qrDataUrl && (
        <div
          onClick={() => setShowQr(false)}
          className="fixed inset-0 z-50 bg-[#2D2622]/40 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="soft-modal rounded-3xl max-w-sm w-full p-7 text-center relative"
          >
            <button
              onClick={() => setShowQr(false)}
              className="absolute top-4 right-4 p-1.5 rounded-xl hover:bg-[#F6EFE4] text-[#8C7E72]"
            >
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-lg font-bold text-[#2D2622] mb-1">📱 组长扫码进入</h3>
            <p className="text-xs text-[#8C7E72] mb-1">{myData.course.title}</p>
            {isAdmin && (
              <p className="text-[11px] text-[#2BB673] font-medium mb-3">
                专属教室（{user.username}），扫码自动进入你的独立课堂
              </p>
            )}
            <img
              src={network.qrDataUrl}
              alt="扫码进入"
              className="w-60 h-60 mx-auto rounded-2xl border border-[#EFE7DA] p-1"
            />
            <p className="mt-3 text-xs font-mono text-[#6E6054] bg-[#FFFBF4] border border-[#EFE7DA] py-2 px-3 rounded-xl break-all">
              {network.baseUrl}
            </p>
          </div>
        </div>
      )}

      {/* MODAL: Submit Artifact */}
      {showSubmit && currentChallenge && (
        <div
          onClick={() => setShowSubmit(false)}
          className="fixed inset-0 z-50 bg-[#2D2622]/40 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="soft-modal rounded-3xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-[#2D2622]">📤 上传成果：{currentChallenge.title}</h3>
              <button
                onClick={() => setShowSubmit(false)}
                className="p-1 rounded-xl hover:bg-[#F6EFE4] text-[#8C7E72]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitArtifact} className="space-y-4">
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'image', label: '图片', icon: ImageIcon },
                  { id: 'video', label: '视频', icon: Video },
                  { id: 'link', label: '网页链接', icon: Link2 },
                ].map((t) => {
                  const Icon = t.icon;
                  const active = artifactType === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setArtifactType(t.id);
                        setFile(null);
                        if (filePreview) URL.revokeObjectURL(filePreview);
                        setFilePreview('');
                        setSubmitError('');
                      }}
                      className={`py-2.5 rounded-xl text-xs font-bold flex flex-col items-center gap-1 transition border ${
                        active
                          ? 'bg-[#FFF3CC] text-[#8A5D00] border-[#F0D075]'
                          : 'bg-[#FFFBF4] text-[#7D6F63] border-[#EFE7DA]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {artifactType === 'link' ? (
                <input
                  type="text"
                  value={linkUrl}
                  onChange={(e) => setLinkUrl(e.target.value)}
                  placeholder="粘贴网页工具链接（https://...）"
                  className="w-full px-4 py-2.5 rounded-xl border border-[#E6DAC8] bg-[#FFFDF9] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#FF7849]/30 focus:border-[#FF7849] text-sm"
                />
              ) : (
                <label className="block cursor-pointer border-2 border-dashed border-[#E6DAC8] hover:border-[#FF7849] rounded-2xl p-5 text-center bg-[#FFFBF4] transition">
                  <input
                    type="file"
                    accept={artifactType === 'image' ? 'image/*' : 'video/*'}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      setFile(f);
                      if (filePreview) URL.revokeObjectURL(filePreview);
                      setFilePreview(URL.createObjectURL(f));
                    }}
                    className="hidden"
                  />
                  {filePreview ? (
                    <div className="space-y-2">
                      {artifactType === 'image' ? (
                        <img
                          src={filePreview}
                          alt="预览"
                          className="max-h-40 mx-auto rounded-xl object-contain"
                        />
                      ) : (
                        <video src={filePreview} controls className="max-h-40 mx-auto rounded-xl" />
                      )}
                      <p className="text-xs text-[#7D6F63] truncate">{file?.name}</p>
                    </div>
                  ) : (
                    <div className="space-y-1.5 text-[#7D6F63]">
                      <Upload className="w-6 h-6 mx-auto text-[#FF7849]" />
                      <p className="text-xs font-semibold">
                        点击选择{artifactType === 'image' ? '图片' : '视频'}
                      </p>
                    </div>
                  )}
                </label>
              )}

              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="一句话介绍你们的作品（选填）"
                maxLength={80}
                className="w-full px-4 py-2.5 rounded-xl border border-[#E6DAC8] bg-[#FFFDF9] focus:bg-white focus:outline-none focus:border-[#FF7849] text-sm"
              />

              {submitError && (
                <p className="text-xs font-medium text-[#B42318] bg-[#FFF0EE] px-3 py-2 rounded-xl">
                  {submitError}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3 rounded-xl bg-[#FF7849] hover:bg-[#F06535] text-white text-sm font-bold disabled:opacity-50 transition"
              >
                {submitting ? '上传中...' : '确认提交'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Artifact Preview */}
      {previewSub && (
        <div
          onClick={() => setPreviewSub(null)}
          className="fixed inset-0 z-50 bg-[#2D2622]/70 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="soft-modal rounded-3xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[#EFE7DA] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="font-bold text-[#2D2622] truncate">
                  <span className="text-[#FF7849] mr-1">#{previewSub.group_number}</span>
                  {previewSub.group_name}
                </span>
                <span className="text-xs text-[#8C7E72]">第 {previewSub.submit_order} 交</span>
                {previewSub.is_first && (
                  <span className="text-xs font-bold bg-[#FFF3CC] text-[#8A5D00] px-2.5 py-0.5 rounded-full">
                    ⚡ +5 首交
                  </span>
                )}
                {previewSub.is_best && (
                  <span className="text-xs font-bold bg-[#FFE8EF] text-[#C2255C] px-2.5 py-0.5 rounded-full">
                    👑 +10 最佳
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {isAdmin && (
                  <>
                    <button
                      onClick={() => handleToggleBest(previewSub.id)}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition ${
                        previewSub.is_best
                          ? 'bg-[#FF5C85] text-white'
                          : 'bg-[#FFD24C] hover:bg-[#F7C636] text-[#2D2622]'
                      }`}
                    >
                      {previewSub.is_best ? '取消最佳' : '评为最佳 +10'}
                    </button>
                    <button
                      onClick={() => handleDeleteSubmission(previewSub.id)}
                      className="p-2 rounded-xl text-[#8C7E72] hover:text-[#FF5C85] hover:bg-[#FFE8EF]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </>
                )}
                <button
                  onClick={() => setPreviewSub(null)}
                  className="p-1.5 rounded-xl text-[#8C7E72] hover:bg-[#F6EFE4]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-6 overflow-y-auto flex flex-col items-center justify-center bg-[#FFFBF4]">
              {previewSub.type === 'image' && (
                <img
                  src={previewSub.content_url}
                  alt=""
                  className="max-h-[65vh] max-w-full rounded-2xl object-contain bg-white"
                />
              )}
              {previewSub.type === 'video' && (
                <video
                  src={previewSub.content_url}
                  controls
                  autoPlay
                  className="max-h-[65vh] max-w-full rounded-2xl bg-[#2D2622]"
                />
              )}
              {previewSub.type === 'link' && (
                <div className="py-10 text-center space-y-4">
                  <p className="text-sm font-mono text-[#5C5046] break-all bg-white px-4 py-3 rounded-2xl border border-[#EFE7DA]">
                    {previewSub.content_url}
                  </p>
                  <a
                    href={previewSub.content_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#3898FF] hover:bg-[#2385F0] text-white text-sm font-bold transition"
                  >
                    <ExternalLink className="w-4 h-4" />
                    打开网页链接
                  </a>
                </div>
              )}
              {previewSub.note && (
                <p className="mt-4 text-sm text-[#5C5046] bg-white px-4 py-2 rounded-full border border-[#EFE7DA]">
                  📝 {previewSub.note}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: New Course (Admin) */}
      {showNewCourse && (
        <div
          onClick={() => setShowNewCourse(false)}
          className="fixed inset-0 z-50 bg-[#2D2622]/40 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="soft-modal rounded-3xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-[#2D2622]">📚 新建课程（积分重新开始）</h3>
              <button
                onClick={() => setShowNewCourse(false)}
                className="p-1 rounded-xl hover:bg-[#F6EFE4] text-[#8C7E72]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[#8C7E72]">
              旧课程数据保留在历史记录中；新课程积分清零重新开始。
            </p>
            <form onSubmit={handleCreateCourse} className="space-y-3">
              <input
                type="text"
                required
                value={newCourseTitle}
                onChange={(e) => setNewCourseTitle(e.target.value)}
                placeholder="课程名称"
                className="w-full px-4 py-2.5 rounded-xl border border-[#E6DAC8] bg-[#FFFDF9] focus:bg-white focus:outline-none focus:border-[#FF7849] text-sm font-semibold"
              />
              {newChallengeTitles.map((t, i) => (
                <input
                  key={i}
                  type="text"
                  value={t}
                  onChange={(e) => {
                    const next = [...newChallengeTitles];
                    next[i] = e.target.value;
                    setNewChallengeTitles(next);
                  }}
                  className="w-full px-4 py-2 rounded-xl border border-[#EFE7DA] bg-[#FFFDF9] focus:bg-white focus:outline-none focus:border-[#FF7849] text-sm"
                />
              ))}
              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-[#FF7849] hover:bg-[#F06535] text-white text-sm font-bold transition"
              >
                创建新课程
              </button>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Edit Challenge Title (Admin) */}
      {editingChallenge && (
        <div
          onClick={() => setEditingChallenge(null)}
          className="fixed inset-0 z-50 bg-[#2D2622]/40 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="soft-modal rounded-3xl max-w-sm w-full p-6 space-y-4"
          >
            <h3 className="font-bold text-[#2D2622]">✏️ 修改挑战 {editingChallenge.seq} 名称</h3>
            <form onSubmit={handleSaveChallengeTitle} className="space-y-3">
              <input
                type="text"
                required
                value={editingChallenge.title}
                onChange={(e) =>
                  setEditingChallenge({ ...editingChallenge, title: e.target.value })
                }
                className="w-full px-4 py-2.5 rounded-xl border border-[#E6DAC8] bg-[#FFFDF9] focus:bg-white focus:outline-none focus:border-[#2BB673] text-sm font-semibold"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingChallenge(null)}
                  className="px-4 py-2 rounded-xl border border-[#E6DAC8] text-sm font-semibold text-[#6E6054]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-[#2BB673] hover:bg-[#229A5F] text-white text-sm font-bold transition"
                >
                  保存
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
