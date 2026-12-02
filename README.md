# 课程实战挑战平台 (Course Training Tool)

面向线下/混合多日课程培训的实时分组挑战与积分系统，同时支持 **Cloudflare Pages + Supabase 免费云端上线** 与 **本地零依赖运行**。

## 核心功能

- **统一入口 + 角色权限**：
  - **老师管理员**（默认 `admin` / `admin123`）：新建课程（旧课归档保留、新课清零重计）、开关 3 个挑战、修改挑战名称、评选最佳产物（+10 分）、手动调分、导出单课 CSV 与**多日分挑战积分总表 CSV**。
  - **组长账号**（小组名称 + 小组密码）：首次输入自动建组并按创建时间编号（全应用最多 100 个组长账号，3 天复用到新课不撞上限），挑战开启时上传图片 / 视频 / 网页链接，首个提交自动 +5 分。
- **三个页面 + 严格数据隔离**：
  - **我的挑战 / 挑战管理**：后端接口强制按组隔离，组长仅能看到自己组上传的产物。
  - **成果广场**：所有人公开浏览每个挑战下各组作品，老师可直接点评评优。
  - **排行榜**：前三名领奖台 + 完整积分榜 + 历史课程切换。

---

## 免费云端上线步骤（Cloudflare Pages + Supabase）

### 第一步：在 Supabase 执行一键建表 SQL
1. 登录 [Supabase](https://supabase.com/)，新建一个项目（Region 建议选 **Singapore** 或 **Tokyo**）。
2. 进入左侧 **SQL Editor** → **New query**，将仓库中 [`supabase/schema.sql`](./supabase/schema.sql) 的全部内容粘贴进去，点击 **Run** 执行。
3. 进入左侧 **Project Settings** → **API**，复制以下两个值：
   - `Project URL`（形如 `https://xxxx.supabase.co`）
   - `anon public` key（或 `Publishable key`）

### 第二步：在 Cloudflare Pages 连接 GitHub 部署
1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 选择仓库 `course-training-tool`，构建配置如下：
   - **Framework preset**：`Vite`
   - **Build command**：`npm run build`
   - **Build output directory**：`dist`
3. 在 **Environment variables（环境变量）** 中添加两项：
   - `VITE_SUPABASE_URL` = 你的 Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` = 你的 Supabase anon key
4. 点击 **Save and Deploy**，1 分钟即可获得永久免费的 HTTPS 线上网址！

> 安全提示：上线后可在 Supabase SQL Editor 执行以下语句修改默认老师密码：
> ```sql
> UPDATE public.users SET password_hash = crypt('你的新密码', gen_salt('bf')) WHERE username = 'admin';
> ```

---

## 本地运行方式（无需配置 Supabase）

```bash
npm install
npm run build
npm start
```

访问 `http://localhost:3000`（不配置 `.env` 时自动使用本地 SQLite `data/training.db` 和 `data/uploads/`）。
