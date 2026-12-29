# 《马克思主义基本原理》离线刷题系统

基于 PDF 原题库（绪论–第四章，共 498 题）构建的纯静态 PWA 刷题网站，支持 **Windows / iPhone 离线刷题** 与 **GitHub Gist 私有云自动双向同步**。

## 一、上线到 GitHub Pages（仅需 2 分钟）

1. 在 GitHub 新建一个仓库（例如命名为 `marxism-quiz`，建议设为 Public，GitHub 免费账号 Public 仓库即可开 Pages）。
2. 在本目录打开 PowerShell，执行：

```powershell
cd C:\Users\ZHT\.gemini\antigravity\scratch\marxism-quiz
git init
git branch -M main
git add .
git commit -m "init marxism quiz pwa with gist sync"
git remote add origin https://github.com/<你的GitHub用户名>/marxism-quiz.git
git push -u origin main
```

3. 打开仓库页面 → **Settings** → 左侧 **Pages** → Source 选 **Deploy from a branch** → Branch 选 `main` / `/ (root)` → 点击 **Save**。
4. 等待约 1 分钟，即可通过 `https://<你的GitHub用户名>.github.io/marxism-quiz/` 在电脑和 iPhone 上随时访问。

## 二、iPhone 安装到桌面（像 App 一样离线刷题）

1. 用 iPhone 的 **Safari** 打开上面的 GitHub Pages 网址。
2. 点击底部中间的 **分享按钮** → 选择 **「添加到主屏幕」** → 点「添加」。
3. 首次打开后，Service Worker 会把全部 498 道题缓存到手机本地，之后**在地铁、教室、无网环境也能秒开刷题**。

## 三、开启手机 & 电脑自动同步（GitHub Gist）

1. 获取 Token：登录 GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Tokens (classic)** → **Generate new token (classic)**，**只勾选 `gist`**，生成并复制 `ghp_...`。
2. 在电脑网页点右上角 **「云同步」**：填入 Token，**Gist ID 留空**，点 **「保存配置并立即同步」**，系统会自动创建一个**私有 Gist** 并完成首次上传。
3. 点击 **「复制本机配对码」**，把 `MXSYNC1:...` 发给手机（如微信文件传输助手）。
4. 在 iPhone 点右上角 **「云同步」**，把配对码粘贴进底部输入框点 **「一键连接」**，双端即刻自动合并同步。

> **安全提示**：你的做题数据保存在 GitHub **Private（私有）Gist** 中，仅你本人可见；配对码包含你的 `gist` Token，请勿发给他人。
