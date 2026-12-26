<div align="center">
  <img src="webapp/icon.png" alt="投影渲染图标" width="88" height="88" />
  <h1>投影渲染</h1>
  <p><b>Standalone Litematic Renderer</b> — Minecraft Java 结构三维预览、双视角展示卡生成、选区编辑、材料统计与二维微时序红石实验工具</p>
  <p>
    <a href="https://github.com/wocenimenma0220/Standalone-Litematic-Renderer/releases/latest">下载发行版</a>
    | <a href="docs/修复记录.md">更新日志</a>
    | <a href="docs/DEVELOPMENT.md">开发与构建</a>
    | <a href="https://github.com/wocenimenma0220/Standalone-Litematic-Renderer/issues">问题反馈</a>
  </p>
  <p>Windows x64 | Java 21 渲染引擎 | Electron 44 | 作者 LiteKinda</p>
</div>

在 Windows 上查看和编辑 Minecraft Java 版结构，统计材料，导出 PNG、旋转 GIF 或双视角展示图。首次使用时选择本地游戏实例，之后可直接打开 `.litematic`、`.nbt` 和 `.schem` 文件。

- 作者 **LiteKinda**：[B 站主页](https://space.bilibili.com/107835436?spm_id_from=333.788.0.0)
- **XeKr 红显材质包**（**XeKr**）：[B 站主页](https://space.bilibili.com/5930630?spm_id_from=333.788.upinfo.head.click) | [Modrinth 下载](https://modrinth.com/resourcepack/xk-redstone-display/versions)
- **护眼大补丸**（**黑山大叔**）：[B 站主页](https://space.bilibili.com/19428259?spm_id_from=333.788.upinfo.detail.click)

---

## 获取与快速开始

前往 [GitHub Releases](https://github.com/wocenimenma0220/Standalone-Litematic-Renderer/releases/latest) 下载适配 Windows 10/11 (x64) 的任意一种发行包（均内置运行时，无需单独安装 Java 或 Node.js）：

| 分发形态 | 文件名 | 适用场景与更新方式 |
| --- | --- | --- |
| **Windows 安装版（推荐）** | `Litematic-Viewer-<版本>-win-x64-setup.exe` | 支持快捷方式、文件关联和应用内增量更新 |
| **绿色便携 ZIP 版** | `Litematic-Viewer-<版本>-win-x64.zip` | 完整解压至任意可写目录后双击 `投影渲染.exe` 即可运行；内置版本检测并在有新版本时弹窗引导下载新版压缩包 |

从资源管理器打开另一个投影时，应用会复用当前窗口。使用旧版安装程序的用户可运行新版安装包更新启动器和快捷方式。

### 选择游戏实例

1. 确认启动器已下载所需版本的 Minecraft Java 版客户端。投影渲染直接从本地客户端 JAR 读取原版模型和贴图。
2. 首次打开时，在 **游戏实例** 窗口中选择版本目录，例如 `.minecraft\versions\26.3`。若 `.minecraft` 中只有一个可用实例，也可以直接选择该根目录。
3. 打开自己的结构文件，或试用随附的[功能演示投影](docs/examples/功能演示.litematic)。下次启动时会复用已保存的联动设置。切换游戏版本或移动客户端后，可在 **游戏实例** 中重新选择目录。

---

## 工作区（1.3.5）

### 1. 三维预览

![三维预览和右侧属性面板](docs/images/01-preview.jpg)

- 拖动旋转，滚轮缩放。顶部可切换预设视角，按 `V` 进入漫游。画布右上角的坐标轴跟随视角旋转。
- 左侧选择工具，右侧显示对应参数。点击右上角的侧栏按钮可收起面板。底部显示渲染状态，控制台和性能统计按需打开。
- 大型投影分块加载。可在资源面板调整材质包，也可在游戏实例中切换本地版本并配置方块映射。

### 2. 导出与自动出图

![双视角展示图和导出设置](docs/images/06-sheet-mode.jpg)

- 点击右上角 **导出**，选择 GPU 极速或 CPU 精确、分辨率和背景。支持 PNG、旋转 GIF 和展示图。
- 开启 **自动出图** 后，打开投影会直接保存展示图。可选保存目录、主副视角和自动复制到剪贴板。点击 **三维预览** 返回模型。
- 在 **设置 → 展示图设置** 中拖动调整排版，选择元数据、图标和背景。生成后可缩放查看、另存或重新导出。

### 3. 剖切、搜索与指令

![剖切面板中的逐层查看](docs/images/02-selection.jpg)

- 在 **剖切** 中圈选区域或按 Y 轴逐层查看。用 **搜索** 按中文名或方块 ID 高亮并定位方块。
- 按 `/` 输入指令，`Tab` 补全，方向键翻阅历史。顶栏 **指令表** 列出全局操作和批量编辑指令。

### 4. 材料清单与容器库存统计

![材料清单：建材与容器内容物分离统计、水桶换冰与 XLSX / CSV 导出](docs/images/03-materials.jpg)

- 严格区分 **「建材」** 与 **「容器内容物」**，防止混算；内置中英文/ID 搜索筛选，自动换算为 `组 / 个 / 潜影盒`。
- 支持一键将建材中的水桶按 1:1 换算为普通冰块（不影响容器内物品），并支持合并或拆分导出为 **XLSX（Excel）** 或 **CSV**。

### 5. 投影编辑

![投影编辑，分类方块工具栏、36 格背包快捷栏、调试棒与实时三维编辑](docs/images/04-editor.jpg)

- 按 `G` 进入投影编辑。左键删除，右键放置，中键吸取。右键容器可查看库存，`Shift + 右键` 在容器表面放置方块。调试棒可修改方块属性。
- 编辑仅存在于临时副本，导出时统一保存为 `.litematic`，不会误改原文件。

### 6. 二维搭建与微时序红石排查

![俯视矿车环线与右侧时序面板](docs/images/05-board-timing.jpg)

- 提供「侧视」与「俯视」两种平面红石与实体沙盒（对齐 Minecraft Java 26.3 本地参考源码逻辑），支持红石元件、活塞与准连接 / BUD、容器漏斗冷却、铁轨矿车、TNT 爆炸冲量及基础水流/熔岩扩散。
- 支持按 **1 gt / 下一阶段 / 下一事件** 单步排查并查看实时事件队列与状态变化记录；画布会自动暂存并在下次打开时恢复（默认暂停），也支持导出/加载 `.json`（示例见 [docs/examples](docs/examples/)）。
- 更多实现边界见 [二维搭建范围说明](docs/二维微时序测试版说明.md) 与 [二维 TNT 与流体实现](docs/二维TNT与流体实现.md)。

---

## 支持的格式

| 格式 | 用途 | 备注 |
| --- | --- | --- |
| `.litematic` | 三维查看、展示卡导出、材料统计与编辑 | 编辑结果统一导出为 `.litematic` |
| `.nbt` | 导入 Minecraft Java 结构文件 | 多调色板默认读取第一套，不支持任意 SNBT |
| `.schem` | 导入 Sponge v2 / v3 结构 | 不做游戏 DataFixer 跨版本迁移 |
| `.json` | 二维画布存档 | 在“二维搭建”界面保存或打开 |

> Java `.nbt` 和 Sponge `.schem` 当前限制总体积不超过 1600 万格、单轴范围 1–16384，暂不支持老版本数字 ID `.schematic` 或基岩版结构。

---

## 常用快捷键

顶栏 **快捷键** 可查看和调整按键。

| 操作 | 默认按键 |
| --- | --- |
| 漫游 | `V` |
| 投影编辑 | `G` |
| 选点 | `B` |
| 输入指令 | `/` |
| 快捷栏 | `1–9` |
| 调试棒 | `0` |
| 撤销、重做 | `Ctrl + Z`、`Ctrl + Shift + Z` |
| 全屏 | `F11` |

---

## 从源码构建与热渲染开发

需要 **Windows、PowerShell 7（或 5.1）、JDK 21+、Node.js**（打包发行版需 JDK 自带 `jlink` 及系统 `.NET Framework` `csc.exe`）。

```powershell
git clone https://github.com/wocenimenma0220/Standalone-Litematic-Renderer.git
cd Standalone-Litematic-Renderer

# 安装 Electron 依赖
.\install.bat

# 开发热渲染调试（修改 CSS 自动热替换并保留 3D 现场，修改 HTML/JS 自动重载）
npm --prefix webapp run dev
```

打包全套发行产物（输出便携 ZIP、增量补丁 ZIP、Windows 安装包 `*-setup.exe`、`latest.json` 及 `SHA256SUMS` 至 `dist/`）：

```powershell
.\package.ps1 -JdkHome 'C:\path\to\jdk'
```

运行自动化回归验证：

```powershell
# 快速检查使用测试夹具
.\verify.ps1 -JdkHome 'C:\path\to\jdk'

# 完整检查默认复用游戏实例设置，也可指定本地客户端 JAR
.\verify.ps1 -Profile Full -DesktopUi -JdkHome 'C:\path\to\jdk' -ClientJar 'C:\path\to\client.jar'
```

详细目录结构、回归测试开关与发版流水线说明见 [开发与验证文档](docs/DEVELOPMENT.md)。

---

## 目前已知边界

- 二维画布仅模拟当前选定平面（侧视 z=0，俯视 y=0），不包含区块加载、随机刻、熔炉/合成器生产配方或生物 AI。
- 部分模组方块或冷门实体缺少静态渲染适配，GPU 实时预览与软件导出画面之间偶尔存在轻微光影差异。
- 若原始投影导出时未保存箱子或实体 NBT，工具无法凭空补回库存。
- 便携版与安装版目前仅面向 Windows x64 构建与验证。

---

## 致谢与许可

`webapp/package.json` 标注为 `ISC`。用户自行导入的资源包适用各自的许可条款。

Minecraft 为 Mojang / Microsoft 商标，本项目为独立社区工具。如有建议或 Bug，欢迎附带版本号、复现步骤与最小投影样本提交 [Issue](https://github.com/wocenimenma0220/Standalone-Litematic-Renderer/issues)。
