# HeartLink

网页版 HeartLink 的 Android 壳工程。

- 网页源码：仓库根目录 `index.html`（GitHub Pages 部署）
- APK 工程：`android/`（Kotlin + WebView）
- 自动构建：`.github/workflows/build-apk.yml`，push main 后产出 debug APK 并发布到 Release

## 与网页版的差异

APK 内通过 `android/app/src/main/assets/heartlink_bridge.js` 在 document-start 注入，补上 WebView 缺失的能力：

1. `Notification` 垫片 —— 站点自己的通知调用转成系统通知
2. Blob 导出截获 —— 导出 JSON 落到系统下载目录
3. `navigator.permissions.query` 兜底
4. 网易云搜索改用原生桥 + weapi 加密，直连 music.163.com（绕开浏览器 CORS）
