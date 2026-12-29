# 归巢 · ST-Nest

候鸟计划的 SillyTavern 服务端插件。Alpha 1 只做本地环境调查，配合 [迁徙](https://github.com/Dont-hele/ST-Migration) 使用。暂不提供备份、云端传输、加密或跨设备合并。

## 安装

在 SillyTavern 根目录执行以下命令。Windows PowerShell 和 Termux 用法相同。使用 Node.js 内置模块，无需在插件目录安装依赖。

```sh
git clone https://github.com/Dont-hele/ST-Nest.git plugins/ST-Nest
```

确认酒馆的 config.yaml 已设置 `enableServerPlugins: true`，重启酒馆，再安装前端。服务端插件以酒馆进程的权限运行，请先审阅代码。如果旧版已安装在 plugins/nest，请先停服并将旧版移出 plugins，避免重复注册。

## 扫描范围

使用酒馆管理员身份，点击前端的「开始扫描」。插件只读取请求者自己的用户目录统计、全局扩展与插件清单、运行环境和 Git 变动摘要。跳过目录内的符号链接，统计逻辑文件大小。数据库仅计大小。没有 Git 或未检测到仓库时仍可使用目录统计。

接口为 POST /api/plugins/nest/scan，使用酒馆登录与请求头。不接受自定义扫描路径。报告包含分支名、源码变动路径、扩展名和目录名，分享前请检查。扫描不是原子快照，建议空闲时进行。

## 更新

在酒馆根目录执行 `git -C plugins/ST-Nest pull --ff-only`，然后重启酒馆。卸载时停服并将插件目录移出 plugins。
