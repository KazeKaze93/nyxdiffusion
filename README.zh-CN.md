# NyxDiffusion

[English](README.md) · [Русский](README.ru.md) · **简体中文**

**[下载](https://github.com/KazeKaze93/nyxdiffusion/releases/latest)** · [Wiki](https://github.com/KazeKaze93/nyxdiffusion/wiki) · **[路线图](ROADMAP.md)** · [讨论](https://github.com/KazeKaze93/nyxdiffusion/discussions)

> 译自 [README.md](README.md)。如有出入，以英文为准。

**免费开源的桌面应用：在自己的电脑上生成图片，也能生成视频、声音和 3D 模型。**

先批量生成草稿，挑出满意的几张，再只对它们进行高清修复、修图或加文字。没有节点图，无需安装 Python，ComfyUI、Forge 或 A1111 的模型留在原处即可使用。

从这里开始（英文 Wiki）：[第一张图片](https://github.com/KazeKaze93/nyxdiffusion/wiki/First-picture) · [从 A1111、Forge 或 reForge 转来](https://github.com/KazeKaze93/nyxdiffusion/wiki/Coming-from-A1111-Forge-reForge) · [从 ComfyUI 转来](https://github.com/KazeKaze93/nyxdiffusion/wiki/Coming-from-ComfyUI)

它在 Windows 上运行；也有 Linux 软件包，但没有在真实机器上测试过。引擎是自带的：一份固定版本的 ComfyUI 核心作为库运行，没有节点图，也不加载节点包。

它面向引擎能组装的任何模型系列，而不是某一类图：目前是 SD 1.5、SDXL 及其 v-pred 模型、Anima、Z-Image、FLUX.1、Chroma、FLUX.2 klein、FLUX.3 klein、Qwen-Image、Qwen-Image 2.1、Krea 2、MiniMax H3 Image、MOSS-Image、ERNIE-Image、Ideogram 4 与 4.6 和 Ming-Image。

![三步完成：一批草稿，挑中几张，挑中的一张做高清修复，再加上文字](docs/images/hero.jpg)

**[观看 43 秒操作演示（YouTube）](https://youtu.be/SPy4vr-IcD0)**：36 张草稿，挑出三张做高清修复，其中一张用局部重绘完成，画面上标有真实用时。

> **状态：开发中。** 每个页面在应用里都能用，下文按它们现在的样子描述。在重要的地方会说明试过什么、用的是哪些模型；还缺什么，列在 [限制](#限制) 中。接下来的计划见 [路线图](ROADMAP.md)（英文）。

## 目录

- [功能](#功能)
- [环境要求](#环境要求)
- [安装](#安装)
- [快速开始](#快速开始)
- [生成](#生成)
- [模型](#模型)
- [参考图](#参考图)
- [工作区与大图查看](#工作区与大图查看)
- [高清修复与细节修复](#高清修复与细节修复)
- [修复](#修复)
- [调整](#调整)
- [文字](#文字)
- [视频](#视频)
- [音频](#音频)
- [3D](#3d)
- [X/Y/Z plot](#xyz-plot)
- [配方](#配方)
- [统计](#统计)
- [模型库](#模型库)
- [合并](#合并)
- [设置](#设置)
- [附加组件](#附加组件)
- [文件存放位置](#文件存放位置)
- [哪些数据会离开你的电脑](#哪些数据会离开你的电脑)
- [限制](#限制)
- [常见问题](#常见问题)
- [开发者文档](#开发者文档)
- [许可证](#许可证)

## 功能

| | |
|---|---|
| **先出草稿** | 按一次生成一张或一批。单击挑选，`X` 淘汰，`M` 生成更多与它相似的。 |
| **只对挑中的做高清修复** | 挑中的草稿先用放大算法放大，再由模型重绘一遍；随后检测器找出脸和手并放大重画，和 ADetailer 一样。 |
| **样式** | 单击选择 CSV 样式包里的样式，按 [Style Grid](https://github.com/KazeKaze93/sd-webui-style-organizer) 的规则与提示词合并；一组样式可存为预设。 |
| **提示词** | 每个提示词输入框都有标签自动补全；从图片读取标签或描述；用 TIPO 扩写短提示词；支持 A1111 语法、Dynamic Prompts 的变体和通配符。 |
| **模型** | 大模型、LoRA 和嵌入，带预览、触发词、备注和收藏；大模型可有自己的设置；显示每个模型用过和挑中的次数。 |
| **采样选项与 refiner** | Deep Shrink、HyperTile、FreeU、SAG、PAG、NAG、Detail Daemon、CFG Rescale、步数缓存等；第二个大模型可以混入，或接手最后几步。 |
| **速度** | 步数过半就显示图片，其余在后台完成；同一大模型和尺寸的批次可用 TensorRT 引擎。 |
| **参考图与 ControlNet** | 从参考图取姿势、人物或面部，具体取决于所选模型；最多四个 ControlNet 单元，每个都能看到模型所见。 |
| **Regional Prompter** | 二到四个人物各有自己的提示词：分列、分行、2 × 2 网格、手绘蒙版，或按姿势里的人物分区。 |
| **修复** | 十五个工具：人体（[sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix)）、图中文字（[sd-text-fix](https://github.com/KazeKaze93/sd-text-fix)）、局部重绘、修饰、扩图、图生图、用文字说明修改、重新打光、上色、LivePortrait、色彩与影调、裁剪、动态、图钉变形和像素画。也可以在 Photoshop、Krita 或 GIMP 中打开，每次保存都会作为新版本回来。 |
| **前后对比** | 图片的任一旧版本可与最新版并排，或放在同一条分割线下。 |
| **文字** | 对话气泡、说明文字、拟声词和整页漫画，不需要模型（[sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering)）。 |
| **视频** | 文生视频、图生视频、首尾帧、关键帧、会说话的图片、取自另一段视频的动作：MiniMax H3、Wan 2.1 和 2.2、Wan VACE、Wan Animate 2、SCAIL-2、HunyuanVideo 1.5、LTX-Video、带声音的 LTX-2.3 和 2.5。放大、插帧、循环、剪辑、导出到 Wallpaper Engine。 |
| **音频** | 由文字生成声音和歌曲：Stable Audio 3 和 Open、ACE-Step 1.5、ACE Music V1 Flash、MiniMax Music 3、YuE2。用现成的声音或录音中的声音朗读：VoxCPM2、Qwen3-TTS、OmniVoice、Supertonic 3 等。 |
| **3D** | 由一张图片生成物体模型：Hunyuan 3D 2.1、TRELLIS.2 和 Pixal3D，保存为 `.glb`。 |
| **X/Y/Z plot** | 最多三个轴，除非种子本身是轴，否则使用同一种子：以表格显示、一起缩放、带标题存为一张 PNG。 |
| **图库、配方、统计** | 挑中的图片都会保留，可按提示词、样式、模型和日期查找；整套设置存成一个 `.nyxd.json` 文件；哪些样式和设置常被挑中，哪些从未被挑中。 |
| **模型库** | 在 Civitai 和 Hugging Face 上查找模型，下载到对应文件夹并保持更新；向 Civitai 发草稿帖。 |
| **合并** | 按块合并大模型、烘焙 LoRA、提取 LoRA；保存前可在同一种子上比较。 |
| **附加组件、主题、语言** | 他人制作的样式包、LUT、字体、工具、页面、布局、主题和翻译：从 `.zip` 安装，无需重启。 |

## 环境要求

| | |
|---|---|
| 系统 | Windows 10 或 11，64 位。Linux x64（glibc、WebKitGTK 4.1，Ubuntu 22.04 或更新）：安装包尚未在真实机器上测试，见[安装](#安装)。没有 macOS 应用 |
| 显卡 | NVIDIA，GTX 16xx / RTX 20xx 或更新（CUDA 13 已不支持 GTX 10xx 及更早的显卡）。暂不支持 AMD 和 Intel 显卡。没有 NVIDIA 显卡时全部由处理器运行，速度较慢：在 12 核 Ryzen 9 9900X 上，一张 SD 1.5 图片（512 × 512，20 步）约 50 秒，一张 SDXL 图片（832 × 1216，25 步）约 6 分钟 |
| 显存 | SD 1.5 约 4 GB，SDXL 约 8 GB；Anima、Z-Image、FLUX.1、Chroma、FLUX.2 klein、FLUX.3 klein、Qwen-Image 2.1、MOSS-Image 和 ERNIE-Image 最好有 12 GB 或更多，Krea 2、Qwen-Image、MiniMax H3 Image 和 Ideogram 4 与 4.6 需要 16 GB（后三者还需要 32 GB 内存），用它们的 `.gguf` 文件可以更少 |
| 驱动 | NVIDIA 580 分支或更新的驱动；仅用处理器时不需要 |
| 内存 | 16 GB；较大的模型最好 32 GB。用处理器运行时，SDXL 最多占用 34 GB，SD 1.5 最多 10 GB：内存不足时请用 SD 1.5 |
| 磁盘 | 程序旁约 5 GB：程序本身约 150 MB，它自己的 Python 约 4.5 GB。图片和下载的模型另占空间。你的模型在原处读取，不会复制；只有首次启动时勾选的配套文件会被复制 |
| 模型 | SD 1.5 和 SDXL 大模型；还支持 Anima、Z-Image、FLUX.1（dev、schnell、Krea dev）、Chroma、FLUX.2 klein 4B 与 9B、FLUX.3 klein、Qwen-Image（第一版和 2512）、Qwen-Image 2.1、Krea 2、MiniMax H3 Image、MOSS-Image、ERNIE-Image（Turbo 和 base）、Ideogram 4 与 4.6 和 Ming-Image，可以是 `.safetensors` 或量化的 `.gguf` 文件（GGUF 加载器可在表单中安装），见 [模型](#模型) |
| Python | 不需要事先安装。应用第一次启动时会安装自己的 Python 3.12，所有包都是测试过的版本 |
| Node.js | 不需要。界面已经构建好，随程序提供 |
| 可选 | 模型的 `ultralytics` 文件夹中的检测模型（YOLO），用于高清修复中的细节修复。这类文件只按模型读取：含有其他内容的文件会被拒绝。文字工具的检测模型，没有它们时只凭外观查找文字。磁盘上的 WD 打标器，用于从图片读取标签和检查分区 |

## 安装

NyxDiffusion 是一个独立程序，在自己的窗口中运行。它自带一份 ComfyUI 核心（0.50.0），在自己的进程中作为库运行：没有节点图，不加载节点包。在 Windows 上用 `NyxDiffusion_<版本>_x64-setup.exe` 安装，不需要管理员权限，从开始菜单或桌面启动。安装程序在[发布页面](https://github.com/KazeKaze93/nyxdiffusion/releases/latest)。它没有 Windows 代码签名，第一次启动时 SmartScreen 可能会提示。请先用同一页面上的 `SHA256SUMS` [核对文件](https://github.com/KazeKaze93/nyxdiffusion/wiki/Install-on-Windows)；一致时点“更多信息”，再点“仍要运行”。

第一次启动时它会显示一个界面：一幅图片旁边是一张简短的表单（深色外观下是夜景，浅色外观下是同一场景的清晨）。表单里会问几件事，并自动填入在这台电脑上找到的内容：

1. 模型文件夹。它可以按 Stability Matrix 的共享模型方式排列（`StableDiffusion`、`Lora`……）、按 ComfyUI 的 `models` 文件夹（`checkpoints`、`loras`、`diffusion_models`……），或按 A1111、Forge、reForge 的 `models`（`Stable-diffusion`、`Lora`……，旁边是 `embeddings`）排列：排列方式由文件夹本身判断，下载的文件会放到那个程序也能读取的位置。如果还没有模型，会预先选好 `Library` 旁边的新文件夹 `Models`，继续时才创建；也可以改选任意空文件夹。
2. 是否从找到的 ComfyUI 中一次性复制：ControlNet 预处理器的模型（`comfyui_controlnet_aux` 的 `ckpts`）、文字工具的检测模型（sd-text-fix 的模型），ComfyUI 版 Style Grid 的样式包和缩略图，以及它的 `extra_model_paths.yaml`，引擎也会读取其中列出的模型文件夹（Stability Matrix 的 ComfyUI 把模型放在别处，只在这个文件里列出）。从找到的装有 Style Grid 的 A1111、Forge 或 reForge：Style Grid 的样式包（`styles.csv` 旁边的和扩展 `styles/` 里的）和缩略图。找到的每个安装各占一行，各有自己的勾选框，首次启动时全部勾选，以后再打开这些设置时都不勾选；`添加其他文件夹…` 可以添加没有找到的。之后 NyxDiffusion 不再需要它们。
3. 是否复制 NyxxWorks（NyxDiffusion 以前的名字）的图片、配方和笔记。

被复制的文件夹里的内容不会有任何改动。然后它在程序旁边安装自己的 Python：Python 3.12，所有包都是测试过的版本，下载约 3 GB；用处理器运行时（没有 NVIDIA 显卡，或勾选了 `仅使用处理器（CPU），不使用显卡`）约 500 MB。安装中断后，下次启动会从中断处继续。旧版本的设置文件如果指定了某个 ComfyUI，会被接管：那个 ComfyUI 的 `models` 成为模型文件夹，一次性复制在下次启动时进行。

在 Windows 上，除非你另选位置，它保存的一切都在程序旁边：`Library`、`Engine`、`Logs` 和 `settings.toml`（见 [文件存放位置](#文件存放位置)）；卸载程序时这些会保留。托盘图标可以显示窗口、打开图片文件夹和引擎日志、整理一份发到 GitHub 的问题报告（由你登录后自己发送）、重启引擎，以及再次打开这些设置。关闭窗口即退出程序；如果有任务正在运行，或工具里有未保存的内容，会先询问。引擎自己停止时，窗口会说明并显示日志的最后几行。

Linux（x64）版在[发布页面](https://github.com/KazeKaze93/nyxdiffusion/releases/latest)提供 AppImage 和 .deb，**尚未在真实机器上测试**：每次发布前都会在没有显卡的 Ubuntu 22.04、24.04 和 26.04 上启动一次，用 NVIDIA 显卡只在 WSL 2 的 Ubuntu 26.04 中试过。AppImage 使用桌面系统的图形库；系统中没有时请安装 `libegl1 libgles2 libgl1 libgbm1`。用 .deb 安装的应用通过包管理器更新，会询问密码。在那里它把所有内容保存在 `~/.local/share/NyxDiffusion`（`$XDG_DATA_HOME`），因为安装文件夹不可写。没有 macOS 应用。

**更新。** 应用在启动 20 秒后、以及保持打开时每天一次，到项目的 GitHub releases 查找新版本（`设置` › `更新` 中的 `启动时检查更新，之后每天一次`，默认开启），或在那里点 `立即检查` 时查找。有新版本时，无论打开哪个页面都会提示一次，`设置` 旁会保留一个圆点，直到安装为止；关闭该选项后两者都没有。找到的版本会连同说明显示在那里，托盘菜单也会提供 `安装 NyxDiffusion <版本>…`。你同意之前不会安装任何东西：它会先询问，并在仍有任务运行或工具里有未保存的内容时说明。更新包带有项目自己的签名，安装前会验证（这与安装程序所缺少的 Windows 代码签名不是一回事）；应用关闭，装好新版本后再次启动。`Library`、带 Python 的 `Engine`、`Logs` 和 `settings.toml` 会保留。当前版本的新功能也写在那里，无需联网；更新后会有一条通知指向它。没有签名密钥构建的版本不能自己更新：把新版本安装在旧版本之上即可，同样保留这些文件夹。

## 快速开始

1. 从开始菜单启动 NyxDiffusion。引擎就绪后窗口打开。默认打开“生成”；可在“设置 › 外观”的“启动时打开”中改为其他功能区或上次打开的功能区。旁边的“恢复上次会话”决定恢复什么：全部、仅模型及其 LoRA 和设置，或什么都不恢复。使用过配方时，第二项还会恢复配方设置的内容，包括它的提示词和高清修复设置。
2. 还没有模型？在 `生成` 页按 `选择模型`。DreamShaper 8 最小（2 GB），几乎所有显卡都能运行；其他模型画质更好，但需要更多显存。已有模型时，首次启动的页面会询问模型文件夹。
3. 在 `生成` 页右侧写提示词，需要时选择样式，然后按生成按钮（或 `Ctrl+Enter`）。图片出现在 `结果` 中。如果打开的是其他页面，全部完成后会有一条提示并可前往结果；`高清修复` 有自己的提示。
4. 单击值得留下的图片。它们会进入底部的工作区，重启后仍在。没有挑中的草稿过一段时间会被删除。
5. 要保存图片，指向它并按 `下载`：带提示词和参数的 PNG 会存入“下载”文件夹。在大图中（双击打开）用 `导出…` 可以不写入这些信息。
6. 要放大，在工作区中按 `高清修复`。每张挑中的草稿会被放大并补细节。结果在工作区和 `结果` 中取代原来的草稿，标为 `高清修复`，并一直留在工作区，直到你将其移出；再次按 `高清修复` 不会重复处理它。
7. 指向工作区里的图片，把它送到 `修复`，做漫画则送到 `文字`。顶栏的 `保留` 把结果放回工作区。

一个模型都没有时，`生成` 会提供五个入门模型：动漫、照片、细节与文字、用文字编辑、较弱的显卡；按一个按钮即可下载并填好设置。前两项可以选择模型：动漫有 Anima、NoobAI XL、Illustrious XL、Pony Diffusion V6 或 Animagine XL，照片有 Z-Image Turbo 或 RealVisXL。每个模型都注明使用普通语句还是标签、下载大小以及适用的 LoRA。也可以勾选几个一起下载：共用的文件只下载一次，事先显示总大小和剩余空间，停止或因关闭程序而中断的下载会从原处继续。`关于模型` 说明架构、适合的尺寸、显存、可用的 LoRA 以及提示词的写法。同一份列表也在 `模型库` 的 `从这里开始` 中。

想保留的设置可以固定：在 `生成参数` 中指向模型、尺寸、步数、CFG、采样器、调度器、种子或批次数，按下输入框上方的图钉，或在输入框内按 `Alt+P`。之后配方、图片的设置、Civitai 示例和更换模型都不会改动它，通知会说明哪些保持不变。你仍然可以手动修改。VAE、clip skip 等模型设置随固定的模型一起保留。

在任何位置按 `Ctrl+K` 打开快速查找：输入页面、`修复` 中的工具、操作或设置的几个字母，按 Enter 即可前往。也认得 A1111、Forge 和 ComfyUI 的名称：`PNG Info`、`Extras`、`Checkpoint Merger`、`KSampler`、`preset`。

只要有任务正在生成或等待，每个页面的顶栏都会显示队列：是什么任务、来自哪个页面、用的是哪段提示词。点叉移除一个等待中的任务，`移除所有等待中的任务` 一次全部移除，`停止` 结束正在生成的任务。生成按钮旁边的 `取消` 只针对在那里提交的任务，不影响视频或 `修复` 的任务。

左侧是页面栏：`生成` 和 `修复`，然后是 `X/Y/Z 图表`、`文字`、`视频`、`音频` 和 `3D`；下方是 `图库`、`配方`、`统计`、`模型库`、`合并` 和 `附加组件`；最底部是 `设置`。窗口较矮时，下方一组收进 `更多`。顶部的标志打开布局列表。顶栏显示当前位置和已加载的大模型。

把鼠标放在某项设置上，面板底部会给出解释。

## 生成

![生成页：模型和样式列表、样式卡片、右侧的提示词和设置](docs/images/compose.jpg)

中间显示可选的 `样式` 或 `结果`；提示词和设置始终在右侧。左侧列表和右侧面板都可以用标题处的按钮分别收起；`样式` 和 `结果` 分别记住各自的状态，已输入的内容不会丢失。面板收起后，边缘仍保留一个小的生成按钮。

### 样式

- 一个样式就是 A1111 系列样式 CSV 的一行。左侧的 **样式包** 选择一个样式包或 `全部样式包`；选择会被记住（启动时不打开任何分类），下面的分类和搜索都在其中进行。拖动列表边缘可以加宽。
- 单击添加，再次单击移除。选中卡片上的数字是它在提示词中的位置。星标加入收藏。
- 卡片上方的 `大小`：S 只有名称，M 是预览图或样式说明，L 还显示样式的标签及其权重和负面提示词。
- `预设` 是有名字的一组样式，一键加入提示词或替换当前所选；可以导入 Style Grid 的 `presets.json`，在那里已删除的预设可从其备份中找回。
- 预览可以是你选的图、为样式生成的图，或 Style Grid 已有的缩略图。样式包、分类、收藏或搜索上的 `生成预览图…` 会在后台补齐缺少的预览；期间要求的生成优先。
- 样式由样式包和名称共同确定：两个包里的同名样式是两个样式。
- 样式把自己的标签作为普通文字写进提示词和负面提示词，接在已有内容之后；带 `{prompt}` 的样式会把已有内容包在中间。已经有的标签不会再写一次。你手动修改或添加的内容归你：移除样式时，只收回它写入且你没有改动的部分。
- `样式和 LoRA` 用一行标记显示提示词的全部组成：样式、LoRA、随机样式。指向一个标记，两个输入框中对应的文字会突出显示。把它拖到这一行的任意位置，或按 `Alt` 加方向键，文字就会在提示词中移动。在输入框中按 `Ctrl+Z` 会同时恢复文字和标记。
- `完整提示词` 显示模型实际收到的内容：重复的标签只写一次并取较大权重；提示词需要的标签会从负面提示词中去掉。

样式包从 `Library/style_grid`（首次启动时的副本）和 `Library/styles`（放你自己的包）读取，从不改写。

### 提示词

- 支持 A1111 语法：权重（SD 1.5、SD 2、SDXL、Anima、FLUX.1 和 Chroma；其他系列的文本编码器不读取权重，`(词:1.3)` 按 `词` 处理，表单和图片信息都会说明）、`[a:b:when]`、`[a|b]`、`BREAK`；在 SD 1.5、SDXL、Anima 和 Z-Image 上还支持负权重 `(hat:-1)`（NegPiP）。步数按 A1111 的方式计算：高清修复接着第一遍的步数继续（`[a:b:1.5]` 在其中途切换）；Heun、DPM2、DPM++ SDE 和 DPM++ 2S a 每步调用模型两次，因此 `[a:b:10]` 在第五步切换。
- 在 SD 1.5 和 SDXL 上还支持 `a cat AND a dog:0.5`（每一部分按自己的权重影响画面），以及只写文件名的嵌入。其他模型把 `AND` 当作普通单词，也不接受 `BREAK`。提示词中未能使用的部分会在图片生成后说明，并显示在查看器中。
- **自动补全**：每个提示词输入框都会提供所选 LoRA 的触发词、booru 标签和样式。上下键移动，Enter 或 Tab 插入；用句子写的提示词中按 `Ctrl+Space` 呼出。使用 Anima 模型时，画师会以 `@名字` 的形式插入，这是 Anima 识别画师的写法；输入 `@` 加开头几个字母即可查找画师，未加 @ 的画师会在提示词下方列出。标签列表在 `设置` › `标签提示`。
- **随机样式**：`{sg:lighting}` 为每张图抽取该分类的一个样式，`{sgd:lighting}` 随机抽取，但在全部样式都出现过之前不会重复。
- **变体和通配符**，写法同 Dynamic Prompts：`{red|blue|green}`、`{2$$hat|scarf|gloves}`、`{0.2::rare|common}`，`__places__` 取 `wildcards/places.txt` 中的一行。
- `扩写` 用 TIPO 模型扩写短提示词，需要磁盘上有该模型（模型文件夹旁 `TIPO` 文件夹中的 `config.json`、`model.safetensors`、`tokenizer.model`、`added_tokens.json`）。它在处理器上运行。TIPO-100M 为 Apache-2.0，其余为 Kohaku License。
- 工作区的 `打开图片…`、`Ctrl+O` 或 `Ctrl+V` 可把你自己的图片拿来处理：它会进入图库和工作区，`修复` 和 `文字` 从那里取用。一次打开多张时，它们会作为一批放在 `结果` 中，均未挑选；拖到工作区则直接放入工作区。
- 把图片拖到提示词上会提供它的标签；拖到工作区会开始处理；拖到页面上会打开 `文件信息`：A1111、Forge、reForge、ComfyUI、SwarmUI、Fooocus、InvokeAI、NovelAI 或 NyxDiffusion 文件中的设置，可整体取用或逐项取用。A1111 系列的文件还会带入变异种子、第二遍处理及其 Hires steps，以及噪声的生成方式（其 RNG 和 ENSD 设置）：NyxDiffusion 只对这张图片照此生成，即采样选项 `A1111 noise`。从这里保存的文件能找回对应的图片，即使改了名、导出为 JPEG 或去掉了设置；在别处修改或重新保存过的文件无法识别，0.2.0 之前保存的也不行。校验和只保存在这台电脑上。

### 生成设置

按钮上方的那一行打开它们：提示词一侧变成面板，分为 `模型`、`图像`、`采样`、`高级` 和 `性能`。

- **批次**：`批次数` 和 `每批数量` 在按钮上方，与 A1111 相同：前者是运行几次，后者是每次几张，每张都与其种子单独生成时相同；显存不足时会减半重试。
- **第二个模型**：混入第一个，或作为 refiner 接手最后几步。
- **采样选项**，默认全部关闭：SAG、PAG、FreSca、APG、TCFG、Perp-Neg、Detail Daemon、NAG（CFG 1 的 FLUX.2 klein）、跳层引导（Anima、Z-Image、FLUX.1 dev、Chroma、FLUX.2 klein、Krea 2、MOSS-Image、ERNIE-Image、Ideogram 4）；CFG Rescale、Dynamic Thresholding、AutomaticCFG、Skimmed CFG；Deep Shrink、HyperTile、FreeU；Cutoff；Skip late CFG、DeepCache、EasyCache、LazyCache 和 Spectrum。模型不支持的不会提供。
- Clip skip（SD 1.5、SDXL）、自选 VAE、Anima、Z-Image、FLUX.1、Chroma、FLUX.3 klein、Qwen-Image、Krea 2、MOSS-Image 与 ERNIE-Image 的 Shift，FLUX.1 dev 与 Krea dev 的 Distilled CFG，以及文件中没有注明的 v-pred。
- 生成过程中，图块会显示每一步的画面。`跳过这张` 可放弃不满意的一张，本批其余图片继续生成。高清修复和 ADetailer 会标出正在处理的位置。可在 `设置` › `外观` 的 `在缩略图上显示每一步` 中关闭。
- `生成一半时显示图片` 在步数过半时显示图片，并在后台完成。`TensorRT 引擎`（SDXL 大模型）为每组大模型、LoRA 和尺寸构建一次，此后每步耗时约减少 45%。它只为提速，与 Turbo LoRA 无关，任何配方都不需要它。
- `透明背景`（LayerDiffuse，仅 SDXL）需要模型的 `layer_model` 文件夹中有 `layer_xl_transparent_attn.safetensors` 和 `vae_transparent_decoder.safetensors`。
- `无缝贴图` 生成可无缝拼接的纹理，或可环视的 360° 全景（SD 1.5 和 SDXL，不能与 TensorRT 同用）。

### 结果

![结果：最新一批放大显示，下面是之前的批次，底部是工作区](docs/images/pick.jpg)

- 最新一批在最上面，页面会自动滚动过去。`自动` 尺寸让图片适应空间：一张就放大，多张排成网格。
- 单击或 `Space` 挑选，`X` 淘汰，`M` 生成更多相似的（种子不变，每张另有自己的变异种子），`V` 或双击放大查看。`?` 列出按键。
- 批次菜单中的 `以挑选的图片生成新批次` 用相同的设置和新的种子生成一批贴近你所挑图片的新图：挑中的图片作为人物参考，最多三张，每张新图依次跟随其中一张。画面先构好图，再开始跟随，所以这一批仍有变化。模型或批次不支持时，菜单会说明原因。
- 保留所有批次。在 `设置` › `存储` 中可改为只保留最新的 12、50 或 200 批：此时开始新的一批，最旧一批中未挑中的草稿会被删除，`批次历史` 会提前提醒。在 0.2.0 或更早版本中建立的图库沿用原来的规则：如果你没有改过，就是最新的 12 批。旧草稿占用较多磁盘空间时，程序会提示一次是否清理。图片在被挑中期间不会删除；你添加过文字的图片、已用来制作版本、`视频` 页面的视频或 3D 模型的图片也不会；你从外部添加的图片同样不会，而且不占保留批次的名额。队列中的任务所需的图片会保留到任务结束。X/Y/Z plot 和合并中的对比单独计数，保留的数量相同：它们不会挤掉生成的草稿，接下来会删除什么写在它们自己的标题行上。
- 批次标题行上的图钉会让这一批保持放大显示，新批次出现在它旁边，例如把一个 LoRA 的十种权重与第一种对比。一次只能固定一批。重启后仍然保留，也不受 12 批的限制；取消固定之前，其中的草稿不会被删除。
- 任务一次运行一个，其余排队。每张图都是 PNG，参数按 A1111 系列的写法保存。

## 模型

在 `生成` 页列表顶部，`大模型`、`LoRA` 和 `嵌入` 以卡片形式打开你的模型文件夹。

- 按名称、触发词和标签搜索；按类型（图片、视频、声音、3D）和系列筛选；按文件夹、日期或使用情况排序。单击文件夹名称可将其折叠。单击打开模型详情：预览、说明、触发词、你的备注，LoRA 还有权重。
- 模型详情中的 `删除` 或 Delete 键会把文件连同预览图和设置文件移到回收站（Linux 上为桌面的回收站），`撤销` 可恢复。按住 Ctrl 或 Shift 单击可选中多个。模型已加载，或位于其他程序也在读取的文件夹时会先询问；没有回收站可用时会再单独询问一次。`在文件夹中显示` 打开文件所在位置。
- 程序打开时复制到文件夹的模型，在你回到窗口时就会列出，无需重启。
- 与大模型不属同一系列的 LoRA 折叠在末尾：一组 `其他模型系列，效果不保证`，另一组因架构不同而 `不适用于此大模型`。SDXL 大模型上的 `系列` 决定哪些 LoRA 适合它：NoobAI 和 Illustrious 算同一系列，也可以自己填写名称。
- 大模型卡片显示系列、文件大小、是否已加载，以及用它生成了多少张图片。卡片上的滑块按钮会选中它并采用推荐设置：有自带设置就用自带的，否则用该系列的常用设置；`撤销` 可恢复表单。
- 大模型可以有自己的设置，选中时自动使用。
- `<lora:name:0@0,1@0.5>` 让 LoRA 的权重随步数变化。`作用范围` 只在部分块上启用它（SD 1.5 和 SDXL）：只要画风不要内容，或相反。标签与 sd-webui-lora-block-weight 相同：`<lora:name:1:lbw=STYLE>`。

这里的文件夹按 ComfyUI 的 `models` 命名；按 Stability Matrix 排列时用它自己的名字（`StableDiffusion` 对应 `checkpoints`，以及 `Lora`、`DiffusionModels`、`TextEncoders`、`VAE` 等），按 A1111、Forge、reForge 排列时用它们的名字（`Stable-diffusion`、`Lora`、`VAE`、`ESRGAN`、`ControlNet`）；WebUI 没有对应文件夹的种类沿用 ComfyUI 的名字。

- **大模型**：来自 `checkpoints`，SD 1.5 和 SDXL，整体加载。FLUX.1 也可以这样：文件里有的部分直接取用，缺少的文本编码器或 VAE 才从旁边的文件夹取。
- **分部件加载的模型**，限 NyxDiffusion 知道如何组装的系列。这类模型是 `diffusion_models` 中的文件；它属于哪个系列，由文件头判断，而不是看文件名。NyxDiffusion 会在它旁边加载一个文本编码器和一个 VAE，与 ComfyUI 为该系列提供的官方工作流相同；缺少其中之一时，任务会说明缺的是哪个。

  | 系列 | 文本编码器（`text_encoders`） | VAE（`vae`） | 表单初始值 |
  |---|---|---|---|
  | Anima（Base、Aesthetic、Turbo） | `qwen_3_06b...` | `qwen_image_vae...` | 30 步，CFG 4.5，`euler`，`simple`；文件名含 `turbo` 时：10 步，CFG 1 |
  | Z-Image | `qwen_3_4b...` | `ae` | 25 步，CFG 4，`res_multistep`，`simple`；文件名含 `turbo` 时：8 步，CFG 1 |
  | FLUX.1 dev 和 Krea dev | `clip_l...` 和 `t5xxl...` | `ae` | 20 步，CFG 1，Distilled CFG 3.5，`euler`，`simple`；文件名含 `krea` 时：28 步，Distilled CFG 4.5；含 `turbo`、`hyper` 或 `8step` 时：8 步 |
  | FLUX.1 schnell | 同上 | `ae` | 4 步，CFG 1，`euler`，`simple`；它没有 Distilled CFG |
  | Chroma（HD、Base） | `t5xxl...` | `ae` | 26 步，CFG 3.5，`euler`，`beta`；文件名含 `flash` 时：8 步，CFG 1，`heun` |
  | FLUX.2 klein 4B 与 9B | 4B 用 `qwen_3_4b...`，9B 用 `qwen_3_8b...`（按文件头区分） | `flux2-vae...` | 4 步，CFG 1，`euler`；文件名含 `base` 时：20 步，CFG 5 |
  | FLUX.3 klein 及其 base | `qwen3vl_4b...` | `flux2-vae...` | 16 步，CFG 1，`euler`，`simple`；base（按文件头识别）：50 步，CFG 4 |
  | Qwen-Image（第一版、2512） | `qwen_2.5_vl_7b...` | `qwen_image_vae...` | 1328 × 1328，20 步，CFG 4，`euler`，`simple`；文件名含 `2512` 时：50 步；含 `distill` 时：15 步，CFG 1；含 `lightning`、`turbo` 或 `8step` 时：8 步，CFG 1；含 `4step` 时：4 步 |
  | Qwen-Image 2.1 | `qwen3vl_8b...` | `qwen_image_2.1_vae...` | 25 步，CFG 1，`euler`，`simple`；文件名含 `turbo` 时：8 步，使用它自己的调度器 `qwen_image_2.1_turbo` |
  | Krea 2（Turbo、Raw） | `qwen3vl_4b...` | `qwen_image_vae...` | 8 步，CFG 1，`euler`，`simple`；文件名含 `raw` 时：52 步，CFG 4.5 |
  | MOSS-Image（SFT、Base） | `qwen3.5_9b...` | `flux2-vae...` | 25 步，CFG 2.5，`er_sde`，`simple`，并在前一半步数里从负面提示词的计算中略去第 22 块，与其模板一致；文件名含 `turbo` 或 `8step` 时：8 步，CFG 1，`euler`；含 `4step` 时：4 步 |
  | ERNIE-Image（Turbo） | `ministral-3-3b...` | `flux2-vae...` | 8 步，CFG 1，`euler`，`simple`；base（文件名含 `ernie-image` 而不含 `turbo`）：20 步，CFG 4，作者建议 50 步 |
  | Ideogram 4 | `qwen3vl_8b...` | `flux2-vae...` | 20 步，CFG 7，`euler`；旁边还需要第二个模型，文件名含 `unconditional` |
  | Ideogram 4.6 | `qwen3vl_8b...` | `flux2-vae...` | 12 步，CFG 1，`euler`，只需一个模型 |
  | MiniMax H3 Image | `qwen3vl_32b_minimax...` | `minimax_h3_image_vae...` | 2048 × 2048，6 步，CFG 1，`euler`，`simple`，与其模板一致 |
  | Ming-Image（Design） | `ling_mini...` | `ming_image_vae...` | 12 步，CFG 1，`euler`，`simple`；按图片尺寸偏移流，与其模板一致 |

  除 Qwen-Image 和 MiniMax H3 Image 外全部为 1024 × 1024。后者为大图而设计：在 2048 下完整的手绘人物，在 1024 下可能会崩坏。它一次只生成一张图片。FLUX.2、Ideogram 4 和 4.6 有自己的调度，由图片尺寸决定，所以不能选择 `调度器`。Ideogram 4 不读取负面提示词，表单会说明。

  Qwen-Image 与 Qwen-Image 2512 的内部结构一样，由它们蒸馏出的文件也是，因此靠文件名区分：文件叫别的名字时，自己设好步数和 CFG，再按“将当前设置保存为”存给它。名字含 `edit` 的模型会被当作 Qwen-Image-Edit。使用 Lightning LoRA 时，按其名字设 4 或 8 步，CFG 设为 1。Qwen-Image-Edit 的 LoRA 也能加载到 Qwen-Image 上，但不保证效果；Qwen-Image 2.1 的 LoRA 不适用。

  FLUX.1 dev 和 Krea dev 的内部结构一样，因此靠文件名认出 Krea：文件叫别的名字时，自己设好 Distilled CFG 和步数，再按“将当前设置保存为”存给它。CFG 为 1 时负面提示词不起作用，表单会说明。NF4（bitsandbytes）文件，以及 Fill、Canny、Depth 和 Redux 会被认出并说明，但不能运行。
- **GGUF 模型。** 这些系列的模型也可以是 `diffusion_models` 中量化的 `.gguf` 文件（Q8_0、Q4_K 等），同样由文件头判断系列，文本编码器和 VAE 也相同。它由 city96 的 ComfyUI-GGUF 加载：表单会提供安装这个加载器（约 1 MB，装到 `Engine/gguf`），装好后 GGUF 模型就会出现在列表中。在 NVIDIA 显卡上，只要显存放得下，程序就把这种模型连同 LoRA 一起以解包后的形式保留在显存中，此时出图速度与 bf16 文件相近；放不下时，Q4_K 一类的文件每步耗时更长。在实测所用的显卡（RTX 5080）上，int8 文件比试过的所有 GGUF 都快。因此，在磁盘空间或内存不足，或没有 int8、fp8 文件时，才值得选用 GGUF。`视频` 页面同样可以使用其系列的 `.gguf` 文件，包括 Wan 2.2 14B 的两个文件。
- **其他系列的模型。** 上表没有、但 ComfyUI 认得的图片模型（Stable Diffusion 3.5、Lumina Image 2.0、HiDream、HunyuanImage 2.1、OmniGen2、AuraFlow 等）也会列出，表单会说明这里没有试过。由哪个文本编码器读取提示词、需要哪个 VAE，都是向 ComfyUI 自己的代码询问的，再到你的文件夹里查找。找到了什么、缺少什么，都显示在模型下方，也可以在那里另选文件，文本编码器最多四个。所选文件与该模型的设置一起保存。其中两个在 16 GB 上以 1024 实际运行过：Lumina Image 2.0（30 步）约 18 秒，Stable Diffusion 3.5 Medium 约 11 秒，高清修复和 LoRA 可用，显存只剩 12 GB 时也能运行。不含该模型任何层的 LoRA 会被拒绝。

  - 表单从稳妥的数值开始：1024 × 1024，30 步，CFG 4，`euler`，`simple`；文件名含 `turbo`、`schnell`、`lightning`、`distill`、`fast` 等时：8 步，CFG 1。请自行调整，再按“将当前设置保存为”。
  - 它按提示词出图，支持 ComfyUI 能读取的 LoRA 格式，图片可用高清修复。ControlNet、分区提示词、参考图、采样选项、ADetailer 以及修复工具对它关闭。
  - 不可能匹配的文本编码器或 VAE 会在加载前被拒绝，并给出文件名。
  - 这类模型中不按文字出图的文件（视频、声音、3D、仅用于编辑或重绘、放大）会在列表下方注明用途。这些系列的 GGUF 文件不会列出。
- **只用于编辑的模型**，放在 `diffusion_models`：它们按文字修改图片（`修复` 中的 `更改` 和 `重新打光`），不会出现在作画的模型列表中。每个都按 ComfyUI 自带的对应工作流组装。

  | 模型 | 识别方式 | 旁边需要 | 运行参数 |
  |---|---|---|---|
  | Qwen-Image-Edit（2511、2509、初版） | 文件头；2509 和初版靠文件名中的 `edit` | `text_encoders` 中的 `qwen_2.5_vl_7b...`，`vae` 中的 `qwen_image_vae...` | 20 步，CFG 4，`euler`，`simple`；编码器也会看图 |
  | FLUX.1 Kontext dev | FLUX.1 dev 的文件头加文件名中的 `kontext` | `text_encoders` 中的 `clip_l...` 和 `t5xxl...`，`vae` 中的 `ae` | 20 步，guidance 2.5（CFG 1），`euler`，`simple` |
  | IC-Light（`iclight_sd15_fc`；`iclight_sd15_fbc` 按背景照亮），仅用于 `重新打光` | 文件头 | `checkpoints` 中的一个 SD 1.5 大模型：图片本身的大模型若是 SD 1.5 就用它，否则用第一个 | 25 步，CFG 2，`dpmpp_2m_sde`，`karras`；先约 512×640，再放大 1.5 倍 |

  Chroma 用自然的英文写提示词，也支持负面提示词，而且有负面提示词时效果更好：没有它，画面偏暗，文字也可能散乱。Chroma 系列中的 Zeta-Chroma 会被识别，但不能运行；Chroma1-Radiance 在这里属于其他系列的模型（见上文），未试过。FLUX.1 的 LoRA 不适用于 Chroma，尽管其中大部分层对得上。

  ERNIE-Image 用自然的英文或中文写提示词，也能写较长的文字。作者的流程会先用另一个 6.9 GB 的语言模型改写提示词，这里不这样做，所以请把想看到的内容都写进提示词。

  Ideogram 4 只用详细的 JSON 描述训练过，因此它的文本编码器会先把你的提示词写成这样的描述：需要 4 至 12 秒，相同的提示词只写一次。描述会随图片保存，可在 `生成方式` 中查看。你自己写的 JSON 描述会原样使用；在生成参数中打开 `提示词保持原样` 可关闭改写。负面提示词不起作用。模型内部自带过滤：对某些提示词，无害的也会，它只画出写着 “Image blocked by safety filter” 的灰色图片。程序无法预知，也无法改变这一点；换个说法或换个种子有时有用。许可仅限非商业用途。
  Ideogram 4.6 是另一个独立的模型：擅长画文字，能跟随参考图，也能在修图中按文字更改图片（`更改`）。它的描述以同样方式写成。想让参考图中的人物换拿别的东西，请直接写明：`reads a book instead of holding the mug`。为 Ideogram 4 制作的 LoRA 能在它上面加载，但几乎看不出效果。许可同样仅限非商业用途，在 Hugging Face 上接受条款后才能下载文件。

  FLUX.3 klein 需要用自然的英文写出细节：描述太短，画面会很普通。FLUX.3 中只有 klein 能在这里出图；视频模型和提示词扩写模型（`pup`）会被识别，但不能运行。文件采用 FLUX Kommunity License，限制商业用途，在 Hugging Face 上接受许可后才能下载。为 base 制作的 LoRA 也能用在普通文件上。需要专用采样器的 LoRA（PDD）会被拒绝并说明原因。

  FLUX.2 klein 9B、FLUX.1 dev、Krea dev 和 Kontext dev 采用 Black Forest Labs 的非商业许可：在 Hugging Face 上接受许可后才能下载它们的文件。

  MiniMax H3 Image 的许可证不适用于欧盟、英国、韩国和美国；在其他地区，商业使用另有条件。视频模型 MiniMax H3 的 LoRA 可以在它上面加载，反之亦然，因为两者的层相同；但不保证效果。

生成过程与 ComfyUI 自带节点不同的地方：

- 提示词中的 `<lora:name:weight>` 标签会被取出并加载对应的 LoRA。`<lora:name:0.5:1>` 表示文本编码器权重 0.5、模型权重 1；也支持 `te=0.5`、`unet=1` 和 `dyn=16`（只用这么多秩），`<lyco:…>` 与 `<lora:…>` 相同。名称也可以是训练时的名称（A1111 的 `Alias from file`）。同一 LoRA 写两次则叠加两次。不支持 Hypernetwork。
- 为 Anima 2B 制作的 LoRA 用在 Anima 2.9B 模型上时，会放到对应的块上，凡是提示词中的 LoRA 起作用的地方都是如此；文件不会被改动。它为哪一个制作由文件判断。文件没有说明时按 2.9B 使用，可在该 LoRA 设置的 `适用于` 中另行指定（提示词中写作 `<lora:name:1:lbw=2B>`）。按块权重仅支持 SD 1.5 和 SDXL。
- 用 diffusers 保存的 LoRA 把强度（`lora_alpha`）写在文件头里：图片、视频和 `合并` 都会从那里读取。若无法读取，任务完成后会有提示指出是哪个 LoRA。
- 对已有图片的处理（高清修复、修复页的各个工具）只运行与其强度相应比例的步数：25 步、强度 0.4 就是 10 步。A1111、Forge 和 reForge 的图生图也是如此，但它们的高清修复会运行全部 25 步：在高清修复的设置中填写 `高清修复步数` 即可在这里也运行这么多步。从它们的图片取用设置时会自动填写。
- Fix 的工具重绘某一处的方式与 A1111 系列的 “only masked” 相同：取它周围的一个正方形，放大、重绘后贴回，这一处之外什么都不变。

## 参考图

![使用中的参考图：参考它的什么、权重多少](docs/images/references.jpg)

参考图是让模型跟随的图片。在 `参考图` 中从磁盘添加，或在大图查看中按 `用作参考图`。同时最多使用三张；模型支持时，每张各有权重。

`在 Openverse 上查找` 搜索开放许可的图片，标明每张的许可（NC：不得用于商业用途，ND：不得分享改动版本）并可按许可筛选，还会随所选图片保存作者、许可和页面：许可要求署名时请署名。

| 跟随什么 | 带过来的内容 |
|---|---|
| 姿势 | 身体的姿势。人物是谁、在哪里，由提示词决定 |
| 人物 | 图中是谁：头发、脸、画法。场景由词决定 |
| 面部 | 图中找到的脸和周围的头发。场景由提示词决定，写明衣服时衣服也由它决定。相似度很高，但不完全一致 |

模型能跟随什么、靠什么实现：

| | 姿势 | 人物 | 面部 |
|---|---|---|---|
| SD 和 SDXL | DWPose 配 `openpose` ControlNet | 大模型自身的注意力，无需额外模型 | 不提供 |
| Anima | 参考图的轮廓，配 Anima 的控制补丁 | Anima 的 IP-Adapter 配 SigLIP2 | 不提供 |
| FLUX.2 klein、FLUX.3 klein、Qwen-Image 2.1、Ideogram 4.6 和 MiniMax H3 Image | 不提供 | 模型自己读取图片 | 模型自己读取面部 |
| Krea 2 | DWPose 配 LoRA `krea2_turbo_openpose_controlnet` | LoRA `krea2_identity_edit_v2_r64` | 同一个 LoRA，给它面部 |
| Z-Image、FLUX.1、Chroma、Qwen-Image、MOSS-Image、ERNIE-Image 和 Ideogram 4 | 不提供 | 不提供 | 不提供 |

模型做不到的不会提供，页面会说明每张参考图是靠什么来跟随的。程序不会自行下载：模型必须已在磁盘上，其中一些（包括 Krea 2 的）可在 `设置` › `可选模型` 中安装。需要哪些文件、放在哪里、每种组合试下来的效果，见 [docs/REFERENCES.md](docs/REFERENCES.md)（英文）。

参考图中有多张脸时，页面会显示出来由你选择一张。找不到脸时会说明，并提供使用整张图片。

### ControlNet

`添加 ControlNet` 把参考图变成一个 ControlNet 单元：线稿、硬边缘、软边缘、涂鸦、深度、法线图、语义分割、姿势、Tile、重新上色、局部重绘或二维码。编辑器并排显示原图和模型所见，以及预处理器、模型、权重、步数和蒙版。最多四个单元。

预处理器是 `comfyui_controlnet_aux` 中对应部分的副本（DWPose、Lineart、Anime lineart、Depth Anything V2、Tile）以及核心自带的 Canny。只有文件在 `Engine/preprocessors` 中时才会提供。Union 模型会用于它支持的每一种类型。

除 SD 和 SDXL 外，每个 ControlNet 只适合一个模型系列。程序根据文件本身判断它属于哪个系列（与文件名无关），只在该系列中提供，用于其他系列时会拒绝。`设置` › `可选模型` › `ControlNet` 中每个系列都有一套；其他文件放入 `controlnet` 或 `model_patches`，LoRA 放入 `loras`。

| 模型 | 文件 | 跟随什么 |
| --- | --- | --- |
| Anima | `anima-lllite-…` (kohya-ss) | 线稿、边缘、涂鸦、深度、姿势，各有自己的文件；`any-test-like` 可读线稿和灰度图 |
| Z-Image | `Z-Image-Turbo-Fun-Controlnet-Union-2.1…` (alibaba-pai) | 边缘、软边、涂鸦、深度、姿势、明暗 |
| FLUX.1 | `FLUX.1-dev-ControlNet-Union-Pro-2.0…` (Shakker Labs), InstantX, XLabs | 边缘、软边、深度、姿势、明暗 |
| Qwen-Image | `Qwen-Image-2512-Fun-Controlnet-Union…` (alibaba-pai), InstantX, DiffSynth | 边缘、软边、涂鸦、深度、姿势、明暗 |
| Qwen-Image 2.1 | `Qwen-Image-2.1-Fun-Controlnet-Union…` (alibaba-pai) | 线稿、边缘、软边、涂鸦、深度、姿势、明暗 |
| MOSS-Image | `moss_image_sft_…_control_lora` | 边缘、深度或姿势：各有一个 LoRA，一次一个，不能配合分区、蒙版或步数范围 |

在 RTX 5080（16 GB）上以 1024 试过：Z-Image Turbo 9–17 秒，Anima 19–48 秒，FLUX.1 dev 20–33 秒，MOSS-Image 23–28 秒，Qwen-Image 2512（20 步）87–103 秒，Qwen-Image 2.1 15–33 秒。Z-Image 和 Qwen-Image 2.1 在显存只剩 12 GB 时也能出图。边缘也会保留引导图中的文字：在 MOSS-Image 和 Qwen-Image 上，招牌仍是原来的字，而深度则由提示词决定文字。InstantX 的 Qwen-Image 文件是为初版制作的，在 2512 上几乎不起作用。

Krea 2 的姿势通过参考图中的`姿势`设定。FLUX.2 klein、FLUX.3 klein、Chroma、ERNIE-Image、Ideogram 4 与 4.6、Ming-Image 和 MiniMax H3 Image 没有人发布过 ControlNet，页面会说明这一点。MiniMax H3 的 ControlNet 是为视频模型制作的。

参考图中的 `二维码` 可由链接生成二维码。用二维码 ControlNet（QR Code Monster）时，试过的图片在 SD 1.5 上权重 1.1 起、在 SDXL 上权重 1.6 到 2 可以扫描。图片会说明二维码能否读出以及内容；`生成方式` 中的 `重新检查` 会再查一次，修复之后也可以。二维码的白边要保持明亮。

### Regional Prompter

`划分画幅` 让二到四个人物各有自己的提示词和负面提示词；主提示词仍然描述整个画面。画面可以分为 `列`、`行` 或 `网格 2 × 2`，分割线可以拖动；也可以用 `蒙版` 手绘（按键 `1`–`4`，`E` 擦除，`[` `]` 画笔大小），或 `按姿势`，每个人物一个区域。

`区域提示词强度` 和 `区域隔离` 防止区域互相混淆。样式上方的 `样式放入` 决定单击的样式进入哪个区域。区域提示词中的 `<lora:…>` 只在该区域生效（SDXL）。区域可与姿势参考同用，不能与人物或面部参考同用。磁盘上有打标器时，每张图都会检查，若某个区域拿了另一个区域的外观会提示。

**手动设定姿势。** 姿势参考上的 `手动调整姿势` 把骨架叠在图片上：拖动关节和骨骼、镜像人物、最多添加到四个，然后按 `保留这个姿势`。只需要 `openpose` ControlNet；Anima 依据轮廓，所以不提供。

**现成姿势。** 参考图或 ControlNet 的图片旁边有 `现成姿势`：二十多个人物，站、走、跑、坐、跪、躺等。可以转到任意一侧，从上方或下方看，左右镜像，再按你的画幅比例取为骨架或深度图。它们在本机即时算出，不下载图片。

## 工作区与大图查看

![放大的图片：下方一条按钮栏，以及它的生成方式](docs/images/viewer.jpg)

工作区放着正在处理的图片，按进度分组：草稿、高清修复、已修复。图片会一直留在那里，直到你将其移出；橡皮擦可移出草稿、草稿以外的图片或全部图片，并可撤销。指向图片会出现 `修复`、`文字`、`做成视频`、`生成 3D` 和 `移出工作区`。`对所选图片` 菜单可以制作漫画页、拼图或 Civitai 草稿帖。

大图查看：滚轮缩放，拖动平移，`0` 适应窗口。单击图片以外的地方或按 `Esc` 关闭。

| 按键 | |
|---|---|
| `P` `X` | 挑选、淘汰 |
| `M` | 更多相似的 |
| `C` | 留在旁边与后面的图比较：两边始终显示同一位置和同一比例 |
| `B` | 旁边放上它的来源版本 |
| `S` | 并排或分割 |
| `H` | 隐藏按钮栏 |
| `←` `→` | 在本批中切换 |

- `生成方式` 显示提示词、样式和设置。单击可复制种子。
- `把标签加入提示词` 需要磁盘上有 WD 打标器；`生成描述并加入提示词` 需要描述模型（transformers 格式的 Florence-2、Qwen2.5-VL、Qwen3-VL 或 JoyCaption，放在模型文件夹旁的 `Captioners` 文件夹）。
- `在其他程序中编辑` 在 Photoshop、Krita、GIMP、Paint.NET 或 Clip Studio Paint 中打开图片；每次保存都会作为最新版本回来。
- `导出…` 输出 PNG、JPEG 或 WebP，可缩小、加水印，可带或不带生成设置。图库可以同样导出整批所选。

![大图查看中并排的两张图片，一起缩放和移动](docs/images/viewer-compare.jpg)

**前后对比。** 从工作区打开的图片可以与它的任一旧版本并排，两个窗格一起移动，或放在同一条分割线下。`分屏` 要求两张图片的宽高比一致。 版本列表中的 `将…设为当前版本` 会把旧版本作为新版本重新置顶，`保留` 之后提示中的 `撤销` 也是如此；不会删除任何内容。

![加了文字的图片与旧版本，在同一条分割线下](docs/images/before-after.jpg)

## 高清修复与细节修复

工作区中的 `高清修复` 用放大算法放大挑中的图片，再由模型重绘一遍。旁边的按钮打开设置：`放大算法`、`放大倍数`、`重绘幅度`、`高清修复步数` 和 `细节`。设置自动保存；`重置` 恢复最初的数值。

![左为高清修复后的图片，右为它的最新版本](docs/images/finished-compare.jpg)

- `仅放大` 只运行放大算法。开启的细节修复仍会执行。
- `分块高清修复` 以 1024 px 的小块处理，适合放大 2 倍以上显存不足的显卡。它不会增加细节，小块衔接不上时人物可能重复。
- `保留姿势` 会再次跟随姿势参考和姿势 ControlNet。
- 当 Kandinsky ImageSR 2.0 的文件在扩散模型中、FLUX.1 的 `ae.safetensors` 在 VAE 中时，它会作为放大算法提供：一步放大 2 或 4 倍，并补回细节。
- `对文件夹执行高清修复…` 对文件夹中的每张图做同样的处理。
- 图片菜单中的 `重新高清修复…` 用其他设置再做一次，从放大之前的版本开始。之前的结果保留在版本中。
- `监视文件夹中的新图片…`（在 `对文件夹执行高清修复…` 下方，以及把调整预设用于文件夹的地方）会持续处理：进入文件夹的每张新图片都会在你自己的任务之后经过高清修复或该预设。顶栏的标志显示进展，也可以暂停：可以看到正在对图片做什么（加载模型、放大、高清修复、ADetailer）以及完成了多少。原图只会被读取；结果在图库的 `生成方式` › `监视文件夹` 中，不会把你的批次挤出保留范围。如果这里没有图片所用的大模型，就用开启监视时正在使用的那个，并会在该处说明；你正在用的大模型不变。NyxDiffusion 自己保存文件的文件夹（系统的“下载”，除非在 `设置` › `存储` 中另选）不能监视。重启后监视处于暂停状态。

`细节` 与 ADetailer 相同：检测器找到位置，再用图片的提示词把每一处放大重画。

![从工作区打开的高清修复设置](docs/images/details-steps.jpg)

## 修复

从工作区把挑中的图片送到 `修复`。工具在左侧，分为四组。撤销、重做、`保留` 和 `关闭` 始终在右上角；切换工具时缩放和位置不变；按住 `\` 显示原图。

| 工具 | 作用 |
|---|---|
| **人体结构** | [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix) 的编辑器：标出手、肢体、眼睛或牙齿，摆好骨骼或 3D 手，由模型融合成多个变体。 |
| **文本** | [sd-text-fix](https://github.com/KazeKaze93/sd-text-fix) 的编辑器：单击图中一行文字，输入新的，由模型融入画面。 |
| **局部重绘** | 涂抹一处并说明应该是什么；其余部分不变。 |
| **修饰** | 用画笔修复斑点、不均色调和粗糙皮肤，无需模型：色调与纹理分开处理。 |
| **扩图** | 任意一侧增加画面，每侧最多 1024 px，总边长最多 4096 px。 |
| **图生图** | 按提示词重画整张图。强度约 0.4 保留原图而改变光线和色彩，约 0.75 重新绘制场景。 |
| **更改** | 用平常的话（`make it night`）告诉编辑模型要改什么：FLUX.2 klein、FLUX.3 klein、Qwen-Image 2.1、MiniMax H3 Image、Ideogram 4.6、Qwen-Image-Edit 或 FLUX.1 Kontext。提示词中还可以引用两张图，可以让人物穿上一张图中的衣服、摆出另一张图中的姿势，也可以画出角色设定图：四个方向、摊开的服装、主要颜色。 |
| **重新打光** | 在球面上设置最多三个光源，或手绘光线，立即可见；再由编辑模型或 IC-Light 使其自然。 |
| **上色** | 用 DDColor 给黑白照片上色。线稿可用几笔颜色填充（无需模型），或由编辑模型参照另一张图片上色。 |
| **调整** | 不用模型的色彩、影调和锐度，见[下文](#调整)。 |
| **裁切** | 手动或按数值裁剪、拉直、旋转、翻转。 |
| **像素画** | 大像素、少颜色，带老游戏机的调色板。 |
| **动效** | 不用视频模型，由静态图做循环视频：按深度运镜、手绘流动、粒子、光线、眨眼。 |
| **操控变形** | 用图钉弯曲图片的一部分，用于改姿势或做循环。 |
| **LivePortrait** | 面部跟随视频中的表情。 |

缺少模型的工具会提供安装：显示大小和许可，校验文件，无需重启。所有这类文件也集中在 `设置` › `可选模型`。

![局部重绘：涂抹的位置、提示词和可选的变体](docs/images/fix-repaint.jpg)

**局部重绘的细节。**

- 描述这一处，而不是整张图：`red balloon`。`点选物体` 用 Segment Anything 选中物体（`sams` 中的 SAM 或 SAM 2 文件夹），`自动查找` 选中脸、手或身体。`颜色` 先涂上颜色：红色笔触加上 `a bush of red roses`，强度高时会变成玫瑰。
- `移除物体`：先用周围内容填充（`inpaint` 文件夹中有 `big-lama.pt` 时用 LaMa），再由模型抹平。
- 局部重绘以及输入了自己提示词的扩图会使用生成该图片时的 LoRA：一个列出名称的开关，默认开启。已不存在的 LoRA 会列出名称。`移除物体` 不使用它们。
- 对远大于模型绘制尺寸的图片（面积约四倍以上），图生图以模型的尺寸工作，再把结果恢复到图片的尺寸。`工作分辨率` 可切换为完整尺寸。
- `本次修复用的大模型` 用另一个大模型绘制涂抹处，并采用适合该模型的设置。`生成` 页选中的大模型不变，版本中会记录是哪个模型画的。
- `换脸`（SD 1.5 和 SDXL）把参考图中的脸放到涂抹处。
- **涂抹的手**：在 `重画` 和 `人体结构` 中由检测器识别（`ultralytics` 中文件名含 `hand` 的文件；没有时请在提示词中写明是手）。随后最多有三个开关，显示程序自动为它做了什么，每一项都可以关闭：
  - `整只手`：只涂了一部分的手会被整只涂上，并留出少许余量。紧挨着手的内容也会重画。
  - `包含更多手周围的画面`：模型能看到更多画面，手的大小和颜色更容易保持。很小的手可能会损失细节。
  - `去掉：…`：提示词为空时，不使用描述整张图的标签（`1girl`、`solo`、`cowboy shot`），因为它们常常会在手的位置画出一个小人。你自己写的词和用句子写的提示词不会被删减。
  - 困难的姿势（侧面的手、弯曲的手指）仍会画错，需要多生成几个变体。偶尔手的颜色会不同。Anima 模型大多会保留原来的手指数量：请在 `人体结构` 中叠放一只 3D 手。
- `与周围相融` 让新内容贴合周围：SDXL 用局部重绘 ControlNet（union ProMax），Anima、FLUX.1 dev、Chroma、FLUX.2 klein、FLUX.3 klein、Krea 2、MOSS-Image、Qwen-Image 和 Ideogram 4 用额外的步数，耗时为两到四倍。只在有效时提供。在 Anima 上涂抹手部时会自动开启，`人体结构` 里也有。`羽化` 柔化边缘。

**大图查看中还有：** 去背景保存（`background_removal` 中的 BiRefNet 文件）和样机：海报、画框、手机、书、马克杯。

![人体结构工具](docs/images/fix-anatomy.jpg)

![文字工具：选中一行并重新输入](docs/images/fix-text.jpg)

`保留` 把结果放进工作区，之前的版本也会保留。这些工具的原版扩展既不需要安装，也不会受影响。

## 调整

![调整：图片上的预设、同一分割线下的前后对比、右侧的设置](docs/images/adjust.jpg)

调整不用模型：操作时在缩小的副本上计算预览，`保留` 时以完整尺寸生成新版本，并加入抖动避免天空出现色带。对加了文字的图片，调整的是文字下面的画面：之后打开 `文字` 并保留，文字会回到最上层。

| 分组 | 内容 |
|---|---|
| **影调** | 直方图上的各通道色阶与曲线、`雾气` |
| **色彩** | `白平衡` 与 `点选灰色的地方`、`饱和度`、`自然饱和度`；八种颜色的 `颜色范围`；`分离色调`；`.cube` LUT；`模仿图片的颜色`；`渐变映射` |
| **细节** | `锐化`、`精细细节`、`清晰度`、`降噪`、`JPEG 去瑕疵` |
| **光线** | `暗角`、`泛光`、`点状光晕`、按图片深度或渐变的 `景深` |
| **质感** | `线稿`、`半色调`、`颗粒`、`色差` |

- **分区。** `添加分区` 把调整限制在图片的一部分：`画笔`（`B` 绘制，`E` 擦除，`[` `]` 大小，`M` 显示蒙版）、`渐变`、`按亮度`、`按深度`、`人物` 或 `背景`。
- **预设。** `存为预设…` 以名称保存设置；预设可用于一张图、工作区中的所有图或一个文件夹。
- 分组上的眼睛显示去掉该分组的图片；按住 `\` 显示原图。

## 文字

![文字：图片上的说明文字和拟声词](docs/images/letter.jpg)

[sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering) 的编辑器：对话气泡、说明文字、拟声词、记号和自绘区域，直接画在图片上，不用模型。从工作区把图片送到这里。

- 双击气泡即可输入。左侧面板分两部分：`对象` 列出图片上的全部对象，选中的对象会在那里展开自己的设置；下面是文字的外观。工具在图片旁的竖条中：气泡和旁白、`画笔`、`橡皮`。`一次输入全部文字` 按行输入整张图的文字。
- `文字外观` 为整张图设置字体、颜色、情绪和边缘，每类文字都有现成的样子。
- `保留` 把加了文字的图片放进工作区。文字总是加在最新的无文字版本上，所以再次保留会替换旧文字。
- 摆放的内容及其样式随图片保存在图库中：删除图片时一并删除，撤销后一并恢复。
- 滚轮缩放图片或页面，按住中键或 `空格` 拖动，`适应` 显示全部。在分格上滚轮缩放其图片，按住 `Ctrl` 则缩放页面。

**漫画。** `漫画页` 把工作区、图库或磁盘中的图片排成分格：现成的版式或手动切分，图片可在格内移动和缩放，然后加气泡、说明文字，以及给画外人物的 `画外音文字框`。底部的长条保存漫画的各页：添加、重排、复制、重新打开；名称旁的菜单可重命名、复制或删除整部漫画，并可撤销。每一页都记住制作时的字体和颜色，缺少的字体会被指出。`导出` 把一页导出为 PNG，或把整部漫画导出为 CBZ 或 PNG 的 ZIP。要印在纸上，请在 `页面` 的 `用于印刷` 尺寸中选择：美漫、漫画 B5、A5、A4、方形或自定尺寸，300 dpi 并带出血。裁切线和文字安全线只在编辑时显示，不会保存到文件里；不足 300 dpi 的图片会标出实际 dpi。`用于印刷的 PDF` 是 RGB（sRGB）文件，其中为印刷厂标明了裁切框和出血框。也可以由文件夹中的文字说明生成页面。

程序自带字体（`fonts/bundled/`）；自己的字体放进 `fonts/`，或在 `设置` › `字体` 安装 Google 字体。所选字体缺少的字符（中文、日文、韩文、符号）会用系统中具备该字符的字体绘制；所有字体都没有的字符会被省略并列出。

## 视频

视频页用 ComfyUI 核心的视频模型，由文字或图片生成短视频，做法与 ComfyUI 自己为该模型准备的模板相同。`动效`、`操控变形` 和 LivePortrait 生成的视频也在这里。

| 系列 | 模型 | 旁边需要 | 生成 |
|---|---|---|---|
| MiniMax H3 | `diffusion_models` 中的 `minimax_h3_...` | 文本编码器 `qwen3vl_32b_minimax...`；VAE `minimax_h3_video_vae...` 和 `minimax_h3_audio_vae...` | 带声音；可指定首帧和尾帧；20 步，用 turbo LoRA 时 8 步（文件名含 `minimax_h3` 和 `turbo`，放在 `loras` 或 `diffusion_models`） |
| Wan 2.1 文生视频（1.3B、14B） | `diffusion_models` 中的 `wan2.1_t2v_...` | `umt5_xxl...`；`wan_2.1_vae` | 仅由文字生成；每秒 16 帧；30 步，CFG 6；开启 `EasyCache` 会跳过变化很小的步骤：1.3B 在默认阈值 0.1 下速度约为原来的 1.6 倍 |
| Wan 2.1 图生视频（14B，480p 或 720p） | `diffusion_models` 中的 `wan2.1_i2v_...` | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 由首帧图片生成；每秒 16 帧；20 步，CFG 5，配合 lightx2v 的 i2v LoRA（文件名含 `lightx2v` 和 `i2v`）为 6 步、CFG 1；带 `语音` 的用法见下文 |
| Wan 2.1 FLF2V（14B，720p） | `diffusion_models` 中的 `wan2.1_flf2v_...` | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 从首帧图片到尾帧图片，也可经过关键帧；每秒 16 帧；20 步，CFG 3 |
| Wan VACE 2.1（14B、1.3B） | `diffusion_models` 中的 `wan2.1_vace_14B...` 或 `wan2.1_vace_1.3B...`，也可用 GGUF | `umt5_xxl...`；`wan_2.1_vae` | 由文字、首帧、尾帧或首尾帧生成，可加`参考图`（视频里的人或物；1.3B 几乎不会遵循），或跟随另一段视频（`要跟随的视频`）：取其姿势、深度或轮廓，视频本身已是这类画面时可原样使用；姿势和深度需要 ControlNet 预处理器文件；每秒 16 帧；20 步，CFG 5；14B 配合 Wan 2.1 的 lightx2v 文生视频 LoRA 为 6 步 |
| Wan Animate 2（14B，蒸馏版） | `diffusion_models` 中元数据写明 `animate2` 的 Wan 2.1 图生视频文件 | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 让图片里的角色照着另一段视频里的人那样动（`动作来自`），包括脸和手；帧率与那段视频相同，不超过它的长度，保留它的声音；10 步，CFG 1 |
| SCAIL-2（Wan 2.1 14B） | `diffusion_models` 中的 `wan2.1_14B_SCAIL_2...` | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h`；`checkpoints` 中的 `sam3.1...`；`loras` 中它的 DPO LoRA，有则使用 | 让图片里的角色照着另一段视频里的某人那样动（`让图片动起来`），或在那段视频中取代他（`替换人物`）；也支持多人、动物和绘制的角色，`视频中的谁`用英文说明指的是谁；时长和帧率与那段视频相同；40 步，CFG 5；配合 Wan 2.1 的 lightx2v 图生视频 LoRA 为 6 步 |
| Wan 2.2 5B | `diffusion_models` 中的 `wan2.2_ti2v_5B...` | `umt5_xxl...`；`wan2.2_vae` | 由文字或首帧图片生成；每秒 24 帧；20 步，CFG 5 |
| Wan 2.2 14B | `diffusion_models` 中的两个文件：`wan2.2_t2v_high_noise_14B...` 和 `..._low_noise_...`（或 `i2v`），文件名只有这一处不同，在列表中显示为一个模型 | `umt5_xxl...`；`wan_2.1_vae` | T2V 由文字生成，I2V 由首帧、尾帧或两者生成；每秒 16 帧；20 步，两个文件各一半，CFG 3.5（有尾帧时为 4）；配合 lightx2v 的一对 LoRA（文件名含 `lightx2v`、`t2v` 或 `i2v`，以及 `high_noise` / `low_noise`）为 4 步、CFG 1 |
| Wan 2.2 S2V（14B） | `diffusion_models` 中的 `wan2.2_s2v_14B_...` | `umt5_xxl...`；`wan_2.1_vae`；`audio_encoders` 中的 `wav2vec2_large_english` | 由声音带动图片（必须选 `语音`）；每秒 16 帧，视频与声音等长，每段 77 帧；20 步，CFG 4.5，配合 lightx2v 的 Wan 2.2 t2v LoRA（文件名含 `lightx2v`、`t2v` 和 `high_noise`）为 4 步、CFG 1 |
| LTX-Video 0.9.x | `checkpoints` 中的 `ltx-video-2b-...`，VAE 在文件内 | `t5xxl...` | 由文字或首帧图片生成；每秒 24 帧；30 步，CFG 3；文件名含 `distilled` 时为 8 步、CFG 1 |
| LTX-2.5（22B，distilled） | `diffusion_models` 中的 `ltx-2.5-22b-distilled...` | `gemma4-12b-with-proj-ltx...`; `ltx-2.5-video-vae`, `ltx-2.5-audio-vae`; `ltx-2.5-latent-spatial`（在 `latent_upscale_models` 中） | 带声音和语音；由文字、首帧、尾帧或首尾帧生成；每秒 24 帧；两边均为 64 的倍数；步数固定：半尺寸 8 步加全尺寸 3 步，有尾帧时全尺寸 8 步；不使用 CFG，因此不使用负面提示词 |
| HunyuanVideo 1.5（8.3B） | `diffusion_models` 中的 `hunyuanvideo1.5_480p_t2v...`、`..._i2v...` 或 `..._i2v_step_distilled...`：它们的张量相同，由文件名区分 | `qwen_2.5_vl_7b...` 和 `byt5_small_glyphxl...`；`hunyuanvideo15_vae`；从图片开始的两个还需要 `clip_vision` 中的 `sigclip_vision_patch14_384` | 由文字或首帧生成（图生视频必须有首帧）；每秒 24 帧；20 步，CFG 6；`cfg_distilled` 文件按作者要求为 50 步、CFG 1；配合它的 lightx2v LoRA 为 4 步，但不适用于 `cfg_distilled` 文件（颜色会过曝）；`step_distilled` 为 8 步。RTX 5080 上 864×480 的 3 秒视频：用 LoRA 65 秒，完整步数 290 秒，`cfg_distilled` 约 330 秒（按 20 步 130 秒推算） |
| LTX-2.3（22B） | `diffusion_models` 中的 `ltx-2.3-22b-distilled...`；或同一文件夹中的 `ltx-2.3-22b-dev...`，并在 `loras` 中放入蒸馏 LoRA（`ltx-2.3-22b-distilled-lora...`），以一半强度使用；或 `checkpoints` 中 Lightricks 的完整 checkpoint（两者均可） | `gemma_3_12b...`；`text_encoders` 中的 `ltx-2.3_text_projection...`，`vae` 中的 `LTX23_video_vae...` 和 `LTX23_audio_vae...`（完整 checkpoint 已包含这三个）；`latent_upscale_models` 中的 `ltx-2.3-spatial-upscaler-x2...` | 与 LTX-2.5 相同：带声音和语音，由文字、首帧、尾帧或首尾帧生成；尺寸和步数相同 |

- 系列由文件头判断，而不是文件名；Wan 2.2 14B 的两个文件除外，因为它们的文件头相同。配套文件按名称中的片段查找。缺少另一半时会说明缺哪个文件。`设置` › `可选模型` 中可下载 Wan 2.2 14B（文生视频和图生视频各 35 GB）、LTX-2.3（34 GB）、LTX-2.5（37 GB）、HunyuanVideo 1.5（文生视频 27 GB，图生视频 20 GB）、SCAIL-2（27 GB）和 Wan VACE 1.3B（11 GB）。LTX-2.5 需先在 LTX-2.5 的模型页面接受许可协议，Hugging Face 才会凭你的令牌提供文件。其他系列需自行放入。
- 提示词下方的 `+ LoRA` 可将你自己的 LoRA 用于视频模型，方式与生成图片时相同：同样的模型架、带权重和触发词的标签，以及提示词中的 `<lora:名称:权重>`。为所选模型制作的排在前面，其余的折叠。Wan 2.2 14B 的双文件 LoRA 按名称识别（`high_noise` / `low_noise`、`High` / `Low`、`HN` / `LN`、`H` / `L`）：选择其中一个，另一个会以相同权重应用于它的半边，名称末尾的数字不同（`_high_20`、`_low_30`）时也一样；只有一个文件时，仅对应的半边使用它；名称未注明半边的则应用于两个半边。视频中每个 LoRA 只有一个权重，范围 -10 到 10，不支持按步数或按模块设置。与模型任何层都不匹配的 LoRA 会使任务停止并显示其名称；部分匹配时会说明匹配了多少层。所有系列都支持 LoRA；已用 MiniMax H3、LTX-2.3 和 Wan 2.2 14B 实际生成过视频；其他系列仅验证了 LoRA 的读取，未生成视频。
- 模式由素材位决定：没有图片就是文生视频；`首帧` 是图生视频；模型支持时还有 `尾帧`、`添加关键帧`、`语音` 或 `动作来自` 另一段视频。按钮会说明将生成什么。然后是提示词、分辨率、1 到 15 秒、种子，以及磁盘上有加速 LoRA 时的快速步数。
- 预览区播放所选视频，旁边是它的各个版本。`用完整步数生成` 用同一种子和全部步数重做草稿。`从尾帧继续生成` 从最后一帧开始下一段，`与前面的视频合并` 把一串连成一段，`在“修复”中打开此帧` 把这一帧变成图片。可保存为 MP4、WebM 或 GIF。
- `让它更流畅` 插入中间帧（`frame_interpolation` 中的 RIFE 或 FILM），`慢动作` 拉长视频，`放大视频` 运行 SeedVR2（文件在 `diffusion_models`，VAE 在 `vae`，1.5 到 4 倍）或 RelayVSR（按文件固定为 2 倍或 4 倍，可在 `设置` › `可选模型` 下载，每个 4.9 GB），`制作循环` 首尾相接。
- `保存为壁纸` 和 `保存为场景壁纸` 生成 Wallpaper Engine 文件夹；场景壁纸的图层会随鼠标移动。
- `语音` 配合 Wan 2.1 图生视频（14B）和 InfiniteTalk（`model_patches` 中的 `wan2.1_infiniteTalk_single`，`audio_encoders` 中的 `wav2vec2` 编码器）让图片说话或唱歌；有 `wan2.1_infiniteTalk_multi` 时两个人可以轮流说话。
- `剪辑视频` 打开剪辑器：时间线上的片段可修剪、加速或减速，直接切换或叠化，加音乐、字幕，以及适合 Shorts 或 Reels 的画幅。`根据语音生成字幕` 用 30 种语言写下片段中说的话，每行对应自己的时间；字幕可以编辑、烧录到视频中，也可保存为 `.srt`。它需要在 `设置` › `可选模型` › `音频` 中下载 3.5 GB。有音乐时，画面可以随音乐变化：`推近`、`闪光`或`RGB 分离`，跟随节拍或响度；片段下方的波形会显示效果出现的位置和强度。每秒最多三次闪光。
- 视频页和剪辑器中的 `添加视频…`，或把文件拖到页面上，可加入你自己的视频，长度不限：手机（竖拍保持竖直）、相机或屏幕录制。播放器能直接显示的会原样复制，其余重新编码为 H.264，HDR 转为普通色彩，最大 4K。事先会检查磁盘空间和内存，过程中可以取消。
- 所选视频旁边显示它的模型、步数、帧数和提示词。`使用其提示词和设置` 填好表单，并指出已不存在的内容；`复制全部元数据` 以文本形式复制。
- 在 16 GB 显卡上以 864×480：MiniMax H3，两段 3 秒带声音的草稿约 70 秒；Wan 2.1 1.3B，2 秒用 67 秒；Wan 2.2 5B，2 秒用 37 秒；LTX-Video 2B，3 秒用 21 秒。RelayVSR 将 1344×768 的 5 秒视频放大两倍约 20 秒，占用显存 10 GB；放大到 3840 宽约 40 秒，占用 14 GB。Wan 2.2 14B 以 640×640：使用一对 LoRA 时 5 秒约用 65 秒，20 步时用 8 到 9 分钟。LTX-2.5 以 1280×704：5 秒带声音用 35 到 55 秒，第一段更久；10 秒用 75 秒，15 秒约 2 分钟；1920×1088 的 5 秒约 90 秒，15 秒将近 7 分钟。LTX-2.3 在 1280×704 下：带声音的 5 秒约 30 秒，第一段 55 秒；768×768 两张图片之间的 4 秒用 28 秒；Lightricks 的完整 checkpoint（29 GB，配 distilled LoRA）85 秒，第一段 140 秒；GGUF Q4_K_M 第一段约 110 秒。Wan VACE 以 480×832：1.3B 的 3 秒视频约 85 到 140 秒；14B（GGUF Q6_K）配 6 步 LoRA 约 100 秒，20 步时将近 7 分钟。SCAIL-2 以 480×864：3 秒视频配 6 步 LoRA 约 105 秒，40 步时 19 分钟。在 Windows 上，常用长度的视频需要 26 GB 内存（包括页面文件，显卡上占用的也计算在内）；更长或更大的需要更多，最多 41 GB，程序会在开始前说明。内存放不下所有帧时，放大、插帧和取用另一段视频的动作也会同样被拒绝。内存充足时最多占用 37 GB，开始得更快。

## 音频

音频页用 ComfyUI 核心中的音频模型，由文字生成声音和歌曲，做法与 ComfyUI 为该模型提供的官方模板相同；它也能朗读文字。没有模型时，页面会提供安装；即使没有模型，也可以添加自己的声音并配到视频上。

| 系列 | 模型 | 旁边需要 | 生成 |
|---|---|---|---|
| Stable Audio Open 1.0 | `checkpoints` 中的 `stable-audio-open-1.0`，VAE 在文件内 | `text_encoders` 中的 `t5-base` | 由文字生成声音和音乐，1 到 47 秒；50 步，CFG 5 |
| Stable Audio 3 | `checkpoints` 中的 `stable_audio_3_medium...`（声音和音乐）、`stable_audio_3_small_sfx...`（声音）、`stable_audio_3_small_music...`（音乐），VAE 在其中；`_base` 文件也可用 | `text_encoders` 中的 `t5gemma_b_b_ul2` | 由文字生成声音和音乐，44.1 kHz 立体声，Medium 最长 380 秒，小型最长 120 秒；8 步，不用 CFG；`_base` 文件为 50 步，CFG 7；在 RTX 5080 上，小模型 1 至 3 秒，Medium 生成一分钟音乐约 6 秒，380 秒约 41 秒，占用 4 至 11 GB 显存 |
| ACE-Step 1.5 | `diffusion_models` 中的 `acestep_v1.5_...` | `text_encoders` 中的 `qwen_0.6b_ace15` 和 `qwen_1.7b_ace15`（或 `_4b_`）；`vae` 中的 `ace_1.5_vae`；`checkpoints` 中的 `ace_step_1.5_..._aio` 已全部包含，无需其他文件 | 带歌词或纯音乐的歌曲，10 到 240 秒；速度、调性、拍号和语言；8 步，文件名含 `base` 或 `sft` 且不含 `turbo` 时为 50 步、CFG 7 |
| ACE Music V1 Flash | `checkpoints` 中的 `ace_music_v1_flash_...`，文本编码器和 VAE 在其中 | 无 | 带歌词或纯音乐的歌曲，最长 10 分钟，48 kHz 立体声；模型根据风格描述自行决定速度、调性和语言（可在描述中写明），先写乐谱再生成音乐；长度是上限，歌曲可能提前结束；15 步 |
| MiniMax Music 3 | `diffusion_models` 中的 `minimax_music3_dit...` | `text_encoders` 中的 `minimax_music3_text_encoder...`；`vae` 中的 `minimax_music3_dav...` | 带歌词或纯音乐的歌曲，最长 5 分钟，44.1 kHz 立体声；速度、调性和语言写在风格里；歌曲可能提前结束；30 步，CFG 1.7；生成用时略短于歌曲本身的长度，占用 15 GB 显存 |
| YuE2（3B） | `checkpoints` 中的 `yue2_3b...`，全部在其中 | 无 | 最长 6 分钟的歌曲，48 kHz 立体声，为英文和中文设计，其他语言也能唱（俄语试过一首，声音干净）；它总会唱，没有歌词时会自己编；先写乐谱；歌曲可能提前结束；32 步；不可商用；一分钟音乐用 13 至 32 秒，占用 8 GB 显存 |
| VoxCPM2 | `voxcpm` 中的四个文件，4.6 GB；在 `设置` › `可选模型` › `音频` 或音频页下载 | 无 | 语音，48 kHz，长度随文字；10 步，CFG 2 |
| Supertonic 3 | `speech` 中的文件，0.4 GB；同样下载 | 无 | 语音，44.1 kHz，十个现成声音，在处理器上运行；8 步 |
| OmniVoice | `speech` 中的文件，3 GB；同样下载 | 无 | 语音，24 kHz，600 多种语言；权重不可用于商业用途；32 步 |
| Qwen3-TTS 1.7B，现成声音 | `speech` 中的文件，4.2 GB；同样下载 | 无 | 语音，24 kHz，10 种语言，九个声音，可用文字说明怎么说 |
| Qwen3-TTS 1.7B，样本声音 | `speech` 中的文件，4.2 GB；同样下载 | 无 | 语音，24 kHz，10 种语言 |
| MOSS-SoundEffect v2 | `speech` 中的一个文件，4 GB；同样下载 | 无 | 由英文或中文文字生成声音，1 到 30 秒，48 kHz；50 步 |
| KittenTTS 2 Mini、GigaEdge、Kokoro 82M、PocketTTS | `speech` 中的一个文件，0.3 到 1 GB；同样下载 | 无 | 语音，24 kHz，现成声音：KittenTTS 2 Mini 支持 15 种语言，GigaEdge 支持俄语，Kokoro 82M 支持 7 种语言，PocketTTS 支持英语 |
| Ming 3.0 TTS、Zonos 3 Mini、CosyVoice 3、Chatterbox、VibeVoice 1.5B、dots.tts、IndexTTS 2.5 | `speech` 中的一到三个文件，1.2 到 3.4 GB；同样下载 | 无 | 用样本的声音朗读；Ming 还能用文字描述的声音，dots.tts 还能自己选声音；IndexTTS 使用 bilibili 自己的许可 |
| MOSS-TTS-Local v1.5 | `speech` 中的一个文件，7.1 GB；同样下载 | 无 | 17 种语言的语音，包括俄语，48 kHz，用样本的声音或模型自己选的声音 |
| Higgs Audio v3、Fish Audio S2 Pro、Kitten TTS 2、Voxtral TTS、Breeze TTS 2 | `speech` 中的一个文件，3.2 到 6 GB；同样下载 | 无 | 用样本的声音朗读，前三个支持俄语；Kitten 还有 92 个现成声音，Voxtral 只有自带的 20 个，Breeze 还能用文字描述的声音。权重不可用于商业用途，Kitten 除外：年收入低于一百万美元时免费 |

- `设置` › `可选模型` › `音频` 中还可下载 Stable Audio 3 Small 的两个文件（5.3 GB）、MiniMax Music 3（11.1 GB）和 YuE2（3.7 GB）。
- `语音` 把文字读出来。VoxCPM2 会 30 种语言：用你描述的声音（`an old man, warm and slow`）、录音中的声音（`声音样本`，取前 30 秒），或模型按种子选的声音。长文字分段朗读，声音不变。模型没读完的句子会单独重读，仍未读完时会指出。Supertonic 3 会 31 种语言，不含中文，使用现成声音，不占用显卡。OmniVoice 按性别、年龄、音高和口音选声音，或用不超过 30 秒的样本，样本中的话需要告诉它（`识别所说内容` 可以代劳，与字幕用同一个下载）；Qwen3-TTS 知道这些话时模仿得更像；样本超过 30 秒时只使用声音，并会说明。在这里生成的样本，其文字已经知道。
- OmniVoice、Qwen3-TTS 以及表中从 MOSS-SoundEffect v2 起往下的模型在自己的进程中运行，使用各自文件夹中的软件包；显卡要用于别的事情时该进程就会结束。从 MOSS-SoundEffect v2 起往下的模型基于 [audio.cpp](https://github.com/0xShug0/audio.cpp)，40 MB，随其中第一个一起下载：可用于任何支持 Vulkan 的显卡，Apple 显卡用 Metal。
- 文字下方列出引擎适用的语言，也就是试听效果好的那些。引擎不认识的文字会被拒绝并说明原因。需要指明语言的引擎有 `语言` 一项；`根据文本` 会自动判断。
- 写明想要的声音，歌曲则写歌词；然后是时长和种子，ACE-Step 还有速度、每小节拍数、调和语言。
- 声音排成一行行，带播放器和波形，最新的在上，保存为 `.flac`。`添加音频文件` 加入你自己的文件，最大 256 MB。`生成方式` 显示模型、文字、速度和调性，并可 `使用其提示词和设置` 或 `复制全部元数据`。
- 视频页的 `使用这个声音` 把声音配到视频上。
- 在 16 GB 显卡上：Stable Audio，10 秒雨声用 10 秒；ACE-Step 1.5，40 秒歌曲用 13 秒；ACE Music V1 Flash，40 秒歌曲用 34 秒；VoxCPM2，33 秒语音用 19 秒。Supertonic 3 在处理器上，42 秒语音用 4 秒。

## 3D

3D 页由工作区中的一张图片生成物体的模型，做法与 ComfyUI 为该模型提供的官方模板相同，并在可旋转的查看器中显示。没有模型时，页面会提供两个可安装的模型，都附带去除背景的模型：Hunyuan 3D 2.1（7.3 GB，只有形状）和 Pixal3D（9.3 GB，带颜色）；以前生成的 3D 模型仍可查看。

| 系列 | 模型 | 旁边需要 | 生成 |
|---|---|---|---|
| Hunyuan 3D 2.1 | `checkpoints` 中的 `hunyuan_3d_v2.1`，图像编码器和 VAE 在文件内 | | 只有形状；30 步；细节 192 到 512 |
| TRELLIS.2 | `diffusion_models` 中的 `trellis_2_...` | `clip_vision` 中的 `dino_v3_vit_l`；`vae` 中的 `trellis_2_shape_vae...` 和 `trellis_2_texture_vae...` | 带贴图的形状（颜色、金属度与粗糙度、法线、阴影）；细节 1024 到 2048 |
| Pixal3D | `diffusion_models` 中的 `pixal3d_...`；多视角用 `pixal3d_multiview_...`，由文件名识别 | `clip_vision` 中的 `dino_v3_l_naf...`；`vae` 中 TRELLIS.2 的形状和贴图 VAE；`geometry_estimation` 中的 `moge_2_vitl_normal...`，用来求相机角度（没有时用常用角度） | 带贴图的形状，贴近图片；多视角文件还可接收物体的左侧、背面和右侧，有几张用几张（左右以物体自身为准：从左侧看它面朝左）。 RTX 5080 上 25 至 60 秒，占用 12 GB 显存；带黑色描边的画可能在侧面留下黑条，换一个种子颜色会变 |
| Direct3D-V3（1.1 或初版） | `diffusion_models` 中的 `direct3d_v3_..._512_...`、`..._1024_...` 和 `..._1536_...`，每个文件一级 | `clip_vision` 中的 `dino_v3_vit_h` | 本身不生成模型：再对照图片，把上面两者任一的形状做得更精细；`更精细的形状`：`低`（512）、`中`（1024）、`高`（1536） |

- 在工作中的图片上点 `生成 3D`，会带着这张图打开 3D。先去掉背景（磁盘上有 BiRefNet 时），再按模型的要求把物体放在中间。
- 表单：模型、去背景、`使用图片的颜色`（TRELLIS.2 和 Pixal3D；关闭时只有形状，更快）、细节、`更精细的形状`（磁盘上有 Direct3D-V3 时；默认关闭）、最多面数（模型会简化到这个数）、数量、种子。
- 模型以带缩略图的方块列出；查看器可用指针旋转、滚轮缩放、显示网格，`保存文件` 保存 `.glb`，Blender 和大多数 3D 软件都能打开。
- 查看器中的 `光照` 是围绕模型的影棚灯光或 HDRI。`更多光照…` 列出 Poly Haven 的免费（CC0）HDRI，可按名称和场所类型搜索（户外、室内、影棚、天空、夜晚）；`下载` 以 1k（照明足够）或 2k（模型后面的场景更清晰）把一个 HDRI 放进数据文件夹的 `hdri/`，使用时查看器会显示 `由 Poly Haven 提供`。只有打开列表时才会访问 Poly Haven。
- 在 16 GB 显卡上实测：Hunyuan 3D 2.1，约 200 000 个面，用时 40 到 50 秒；TRELLIS.2 带贴图，细节 1024 用时 120 秒（1536 用时 510 秒，几乎看不出差别）。Direct3D-V3 1.1（int8）细化：Hunyuan 选 `低` 用时 49 秒，选 `高` 用时 234 秒；TRELLIS.2 选 `中` 用时 179 秒。图片上画出的花纹不会变成浮雕；黏土渲染或法线贴图效果最好。

每个模型都有自己的许可证，下载前会显示：例如 Hunyuan 3D 的许可证不适用于欧盟、英国和韩国，Stable Audio 使用 Stability AI 的社区许可证。

## X/Y/Z plot

![X/Y/Z plot：同一种子，每格对应轴上的位置](docs/images/compare.jpg)

每张图的设置都相同，只因在一个、两个或三个轴上的位置而不同；除非种子本身是轴，否则种子也相同：加到提示词的文字、Prompt S/R、逐个使用某分类的样式、依次去掉样式、表情、CFG、步数、采样器、调度器、种子、LoRA 的权重或分块、采样选项。

- 数字可用 A1111 的范围写法（`3-9 (+2)`、`3-9 [4]`）、粘贴的列表，或 `起始值`、`终止值` 和 `步长`。`同时加入未更改的原图` 加入一张不变的图。
- 生成前就能看到表格、图片数量和大致时间。
- `全部缩放` 或在格子上按 `Ctrl` 加滚轮，让所有图片在同一位置放大；拖动时一起移动。
- `A` 把格子的设置放进表单。表格可以换种子重做，中断的可以补完，任何一张都能带标题存为一张 PNG。

## 配方

![配方：已保存的配方以及各自需要什么](docs/images/recipes.jpg)

配方是存成一个文件的整套做法：提示词、样式、模型、LoRA、设置、分区、ControlNet 和参考图、高清修复，需要时还有表格的轴。包含哪些由你决定。

- 保存当前设置，或在大图查看中保存某张图的设置，连同种子。`使用` 填好表单，`使用部分` 只填勾选的部分；撤销可恢复整个表单。配方所在的行显示作者的示例和用它生成的最新图片。
- 配方的图钉会把它放到 `生成` 页 `提示词与设置` 标题下面：在那里点一下就填入整个配方，撤销可恢复表单。最多固定五个。旁边的 `保存…` 把表单当前的内容存成配方，保留勾选则立即固定。
- `所需文件` 说明缺少哪些模型，并可换成别的。对方没有的样式会写进提示词；所有替换都会列出。
- `导出配方…` 把配方存成 `.nyxd.json` 文件：可带示例图片（可标记为 18+，打开时先模糊显示）、备注、勾选的部分，以及生成时所用的图片。模型只写入名称、大小、哈希和页面，不含文件本身；你的文件夹和名字不会写入。
- 把 `.nyxd.json` 文件拖到页面上，会先显示内容；在你按下按钮之前，不会保存或更改任何东西。一次拖入多个文件时，会在同一个窗口中列出，各自注明缺少什么，并可一起导入。模型文件按哈希识别：改过名的也能找到，同名的其他文件不会被误认。
- 按下 `查找` 后才会在 Civitai 上查找缺少的文件，只发送哈希。文件逐个下载，哈希一致才会保留。

样式预设只是一组样式，配方可以保存整套设置。

## 统计

![统计：每个样式和每个取值的使用与挑中次数](docs/images/statistics.jpg)

每个样式、大模型、采样器、调度器、步数、CFG 和尺寸用过多少次，之后图片被挑中或淘汰多少次。单击一行可在图库中打开对应图片。导入的图片不计入，高清修复和修复也不算第二次选择。

## 模型库

- **Civitai**：输入文字或粘贴链接；基础模型、类型、时间段、作者、标签。未开启 `成人模型` 时隐藏成人模型和预览；新图库默认关闭，0.2.1 之前就在使用本程序的用户保持原样。模型页有版本、文件、触发词和示例；`使用这些设置` 填好表单。
- **Hugging Face**：输入文字或 `owner/name`；列出模型的文件，每个放进对应的文件夹，并用 sha256 校验。
- 此处无法组装的系列，会在 `可用，…` 的位置显示 `本程序不支持`，但仍可下载。对于分部件加载的模型，页面会写明需要的文本编码器和 VAE。下载后会读取文件头：属于其他类型的文件会放到对应类型的文件夹，无法运行的会在 `下载` 中注明。
- **下载** 同时进行两个，存入你的模型文件夹。中断的下载在你再次请求该文件时会从原处继续，重启后也可以，前提是最后能校验整个文件。未通过 Civitai 扫描的文件会标出。在这里用不上的语言模型会直接说明。
- **更新**：只有在你按下 `检查新版本` 时，才会把文件哈希发送到 Civitai。
- **密钥**：部分下载和发帖需要。在页面上粘贴，或在环境中设置 `CIVITAI_API_KEY` 和 `HF_TOKEN`；页面上粘贴的优先。密钥只通过 https 发送给它所属的网站；引擎不会收到它。带代码的附加组件以你的权限运行，和你启动的任何程序一样，可以读取已保存的密钥。保存的密钥只能由你的用户在本机打开：把数据文件夹移到另一台电脑后需要重新输入。没有密钥环的 Linux 会以明文保存，页面会说明这一点。
- **发帖**：工作区菜单中的 `将帖子草稿上传到 Civitai…`。正式发布仍在 Civitai 网站上进行。

## 合并

- **模型融合**：`加权求和` 或 `差值相加`，可用一个比例、各部分分别的比例（`按块`）或逐块比例；文本编码器单独设置；可烘焙 LoRA。写入前会说明新文件的架构、精度和大小。精度与原模型相同时，新文件生成的图片与 `对比` 所示一致；换用其他精度时图片可能不同。若 SD 1.5 或 SDXL 的文本编码器也有改动，图片会接近但不完全相同：该编码器以 fp32 计算，却按文件的精度保存。
- **烘焙 LoRA**：生成一个并入了 LoRA 的新大模型，原文件保持不变。也适用于以 bf16、fp16 或 fp32 保存的 Anima 2B 和 2.9B 模型：为 2B 制作的 LoRA 会像生成时一样放到 2.9B 的对应块上。只改动绘图模型本身，文本编码器保持原样。
- **提取 LoRA**：训练后的大模型与训练前的差，rank 为 4 到 256。
- **同一种子对比** 并排显示第一个模型、合并结果和第二个模型，或不同比例的结果，不保存合并后的模型文件。整行是一个批次。

文件写入来源模型旁的 `NyxDiffusion` 文件夹，并附上制作说明；不会覆盖任何文件。不同种类的大模型不能合并，分部件加载的模型（Anima、FLUX.2 klein、Z-Image）也不能；其中只有 Anima 可以烘焙 LoRA，新文件仍放在扩散模型之中。v-prediction 大模型可以与没有此标记的大模型合并，但程序会提醒：图片通常会发灰或损坏。

## 设置

`搜索设置` 按名称查找任何设置。

- **外观**：语言、主题、强调色、界面大小、动画、实时预览、启动画面。
- **布局**：`标准`、`精简`，以及为绘画、漫画、研究或视频准备的布局；自己的布局可保存并以 `.nyxd-setup.json` 文件分享。单击标志也会打开这个列表。
- **`功能区`、`修复工具`、`生成参数字段`、`生成页右侧面板`、`人体结构面板`**：显示什么、按什么顺序，旁边有预览。眼睛用于隐藏，拖动或箭头用于移动。隐藏的输入项保留其值，正在使用时页面会提示。
- **可选模型**：工具需要的各组文件，一键安装。`删除…` 会把一组文件移到回收站；其他程序文件夹中的文件保留不动。
- **模型文件夹**：主模型文件夹，以及更多文件夹：ComfyUI、A1111、Forge 或 reForge，或其他磁盘上的文件夹。模型在原处使用；添加或移除文件夹不会移动或删除任何文件。下载的文件总是放入主文件夹。两个模型同名时，使用先读取的文件夹中的那个，页面会说明有多少未列出。
- **从 WebUI 迁移**：A1111、Forge 或 reForge 的样式、样式预览、预设和收藏，以及模型文件夹和生成参数。那边的内容不会改动，也可以重复迁移。
- **标签提示**：各个标签列表可单独开关，也可让其中一个优先；可添加 tagcomplete 的 `.csv` 或下载 Danbooru 标签。还可设置标签、触发词、样式的先后顺序，输入几个字母后提示，显示多少条，以及是否用空格代替下划线、是否加逗号。
- **字体**：Google 字体以自身字形显示，可输入示例文字，可筛选西里尔字母，并列出每个字体的字重和斜体。`收藏` 中可用同一字形显示收藏的字体，并只看勾选的几个来比较；安装后用于漫画文字和文字工具。
- **声音**：默认关闭；可调音量，每个事件单独开关。
- **更新**（在应用中）：是否检查新版本，以及当前版本的新内容。
- **存储**：各类文件占用的空间、保存位置、用于整个图库的`移动到其他文件夹…`、`使用其他图库…`，以及用于程序可自行重新生成内容的`清理缓存和临时文件…`：图片的缩小副本、临时文件、字体样例。
- **网络连接**：程序所有下载使用的代理：系统代理、自定义地址或不使用代理（GGUF 加载器、TensorRT 和附加组件只使用系统代理）；`检查连接` 会说明是否可用。
- **诊断**：程序的运行环境、`报告问题…` 和日志。

### 主题

`跟随系统`、`深色`、`浅色`，或你自己的文件：`导入主题` 接受这样的 `.json`：

`{"name": "Forest", "base": "dark", "tokens": {"background": "#0f1a14", "primary": "#4ade80"}}`

颜色名称与 `ui/src/index.css` 中的相同，去掉 `--`。主题还可以带声音：`"sounds": {"done": "chime.ogg"}`，文件放在旁边，最大 2 MB。

### 语言

English、Русский、简体中文，以及放进数据文件夹 `locales/` 的任何翻译：`{"code": "de", "name": "Deutsch", "strings": {"Save": "Speichern"}}`。全部文本在 `nyxdiffusion/locales/template.json`；`{0|picture|pictures}` 是随数字 `{0}` 变化的词。使用内置语言代码的文件会修改该语言的文本。

## 附加组件

`从 ZIP 安装` 安装附加组件：样式包、LUT、字体、预设、配方、采样选项、调整步骤、修复工具、页面、样机、布局、主题、翻译。安装前会显示内容，可随时开关，无需重启。带代码的附加组件以你的权限运行：可以读取和修改你的文件（包括已保存的密钥），也可以访问网络。因此它会请求信任，代码变化后会再次请求。如果引擎在加载这类代码时退出，下次启动时该附加组件会被关闭，并显示其名称。制作方法见 [docs/ADDONS.md](docs/ADDONS.md)（英文）。

## 文件存放位置

| 内容 | 位置 |
|---|---|
| 图片及其索引、上次的设置、配方、预设、参考图、页面布局 | 程序旁边的 `Library`，即数据文件夹（Linux 上在 `~/.local/share/NyxDiffusion` 中） |
| 样式的预览（选定的或生成的） | 数据文件夹的 `card_pictures/` |
| 你自己的样式包 | `Library/styles` |
| Style Grid 样式包和缩略图的副本，来自 ComfyUI 或 WebUI | `Library/style_grid` |
| 引擎：它的 Python、核心的文件、预处理器的模型、文字工具的模型 | `Engine`，其中有 `Engine/preprocessors` 和 `Engine/textfix` |
| 模型：原先没有模型并保留了所提供的文件夹时 | `Library` 旁边的 `Models` |
| 其他模型文件夹，来自复制过来的 ComfyUI 的 `extra_model_paths.yaml` | `Engine/extra_model_paths.yaml` |
| 窗口和引擎的日志 | `Logs` |
| 应用的设置：模型文件夹、端口 | `settings.toml` |
| 你自己的字体 | `fonts/` |
| 每张图在 `文字` 页写的内容 | 图库中图片旁的 `<id>.letter.json` |
| 漫画 | 数据文件夹的 `letter/comic-pages/`；正在编辑的页面也保存在浏览器中 |
| 在 `调整` 中导入的 LUT | 数据文件夹的 `luts/` |
| 你对模型的备注 | 数据文件夹的 `model-notes.json` |
| 在页面上粘贴的 Civitai 密钥，由系统为你的用户加密（Windows 用 DPAPI，Linux 用密钥环） | 数据文件夹的 `civitai-key.json` |
| 在页面上粘贴的 Hugging Face 令牌，同样加密 | 数据文件夹的 `hf-token.json` |
| 在设置中填写的代理；其密码同样加密 | 数据文件夹的 `proxy.json` |
| 你保存和导出的文件 | 系统的“下载”，或在“设置”的 `存储` 中为每种文件选定的文件夹（数据文件夹的 `save-folders.json`） |
| 水印图片 | 数据文件夹的 `marks/` |
| 获取的字体和 HDRI、标签列表 | 数据文件夹的 `fonts/`、`hdri/` 和 `tags/` |

图片是完整的 PNG，SDXL 尺寸下每张约 1.3 MB。`结果` 显示最新的 12 批，`图库` 显示全部；只有在 `设置` › `存储` 中选择只保留最新批次时，草稿才会自动删除。你挑中的图片以及由它制作的所有图片不会自动删除；视频、声音、3D 模型和你添加的图片也不会，由你自己删除：图片在 `图库` 中删除，单张或所有选中的（`Delete` 键、右键菜单或大图视图），单个视频、声音或 3D 模型在各自的页面中删除（垃圾桶按钮，或在列表中按 `Delete` 键），整类内容在“设置” › `存储` 中删除。删除的内容进入回收站，`撤销` 可恢复；如果回收站无法接收，删除前的提问会说明这一点，以及 `撤销` 是否仍然有效。图片菜单中还有 `复制图片`（大图视图中按 `Ctrl+C`），可粘贴到其他程序；在程序窗口中还有 `在文件夹中显示`。`统计` › `磁盘占用` 显示占用的空间。卸载程序时 `Library` 保持不变，无论它在哪里。

`图库` 可以重新读取导入图片的数据，例如提示词、采样器或调度器读错时：顶部带文件和放大镜的按钮处理全部图片，`重新读取元数据` 只处理选中的图片。程序会先说明有多少张会改变、哪些无法读取；挑选、淘汰标记和之后的版本都会保留，原来的数据也可以恢复。导入时没有数据的 JPEG、WebP 或 ComfyUI 图片，如果来自监视文件夹且原文件仍在原处，就从原文件读取；否则请重新添加该文件。

可以在设置的`存储`中把图库连同全部内容移动到其他文件夹或磁盘。程序会重启、复制并核对每个文件，之后才使用新位置；旧副本会保留到你将其删除。如果文件夹由 OneDrive、Dropbox 等同步，程序会提醒：同步可能损坏数据库。`使用其他图库…` 可以打开位于别处的图库，例如磁盘不在时你为了空图库而离开的那一个；当前的图库保持不变。如果移动中断，图库在旧文件夹中完好无损，下次启动时可以继续。不支持网络驱动器。

## 哪些数据会离开你的电脑

生成、编辑和图库的全部操作只在你的电脑上进行。没有账号，程序不发送使用统计，内部各个库的遥测也已关闭。会发出去的只有：

| 何时 | 发往 | 内容 |
|---|---|---|
| 首次启动、更新之后，以及安装可选模型或工具时 | PyPI、PyTorch、GitHub、Hugging Face 以及文件所在的其他网站 | 下载文件的请求 |
| 在应用中，启动后不久以及每天一次，除非在 `设置` › `更新` 中关闭 | GitHub | 询问是否有新版本 |
| 打开和使用 `模型库` 时 | Civitai、Hugging Face | 搜索内容，以及你为该网站提供的密钥（如果有）。预览只从这两个网站及其图片服务器加载；作者放在别处的图片只显示为链接 |
| 点击 `检查新版本`、`查找` 或获取模型资料时 | Civitai | 模型文件的哈希值，绝不发送文件本身 |
| 打开设置中的 `字体` 或 HDRI 列表、在网上查找图片或获取标签时 | Fontsource、jsDelivr 和 GitHub；Poly Haven；Openverse 及其图片所在网站；Danbooru | 搜索内容和下载文件的请求 |
| 发布草稿时 | Civitai | 你选择的图片，以及你保留在其中的数据 |
| 点击 `报告问题…` 时 | GitHub，在你的浏览器中 | 版本、显卡和日志末尾；凡能识别的用户名、密钥和令牌都会去除。GitHub 的表单会带着这段文本打开，只有在那里点击 `Create` 才会发布 |

和访问任何网站一样，被请求的网站会看到你的 IP 地址。自带代码的扩展可以连接任何地方。窗口由系统的 WebView2（Linux 上为 WebKitGTK）绘制，它的设置在系统中。

## 限制

- 这里不能编辑样式包。
- 参考图：没有风格参考；单独参考面部仅限 FLUX.2 klein、FLUX.3 klein、Qwen-Image 2.1、MiniMax H3 Image、Ideogram 4.6 和 Krea 2；Z-Image、FLUX.1、Chroma、Qwen-Image 和 MOSS-Image 除 ControlNet 外不支持，ERNIE-Image 和 Ideogram 4 则完全不支持；MiniMax H3 Image 不支持姿势，用它或 Chroma 扩展画面时接缝明显；Krea 2 使用姿势时不能同时使用区域和其他参考图；Anima 只支持公开发布的深度（28 个块）的模型。从 Anima 继续训练、块数不同的模型不提供任何参考方式。
- 不组装以下模型：FLUX.1 的 Fill、Canny、Depth 和 Redux、Qwen-Image-Layered。它们不会被列出。FLUX.2 dev 作为其他系列的模型列出：需要自己选择文本编码器，而且没有实际运行过。
- 视频：仅支持 MiniMax H3、Wan 2.1（文生视频、14B 图生视频、FLF2V、VACE（不能重绘视频的局部））、Wan 2.2 14B、5B 和 S2V、Wan Animate 2、SCAIL-2、HunyuanVideo 1.5、LTX-Video 0.9.x、LTX-2.3 以及 LTX-2.5 distilled；不支持 LTX-2（19B）、完整版 LTX-2.5（dev）、初代 HunyuanVideo、Wan Fun 和 AnimateDiff。视频放大仅支持 SeedVR2 和 RelayVSR。
- 使用分部件加载的模型时，人体工具没有可跟随的 ControlNet，为 SDXL 制作的 LoRA 也不起作用。
- 前后对比：分割线只能竖直；没有差异视图。
- 试过的模型：NoobAI 系列的 SDXL 大模型（eps 和 v-pred）、一个 SD 1.5 大模型、两个 Anima 模型、Z-Image Turbo、FLUX.1 dev、schnell 和 Krea dev（fp8，16 GB 上 1024 尺寸每张约 19、6 和 17 秒；schnell 的 Q8_0 GGUF 也能出图；bf16 文件未试过）、Chroma1-HD（fp8 mixed，16 GB 上 1024 尺寸：每张约 25 秒，第一张约 50 秒，显存只剩 12 GB 时也不更慢；用 Flash LoRA 跑 8 步约 10 秒；Q4_K_S GGUF 也能出图，约 50 秒；Base、现成的 Flash 文件和 bf16 未试过）、FLUX.2 klein 4B 与 9B、FLUX.3 klein 及其 base（int8，16 GB 上 1024 尺寸：每张约 5 秒和 17 秒，第一张约 25 秒，一次编辑约 10 秒，显存只剩 12 GB 时也不会更慢；Q4_K_M GGUF 也能出图；bf16 和 fp8 文件未试过）、Qwen-Image 和 Qwen-Image 2512（fp8，16 GB 上 1328 尺寸：20 步每张约 65 秒，2512 的 50 步约 4 分钟，配 Lightning LoRA 的 4 步约 15 至 20 秒；2512 的 Q4_K_S GGUF 也能出图；bf16 和蒸馏文件未试过）、Qwen-Image 2.1（int8：1024 尺寸每张约 10 秒，16 GB 上带第二张图的编辑约 12 秒）、Krea 2 Turbo（int8：16 GB 上 1024 尺寸每张约 7 秒；Q4_K_M GGUF 也能出图；Raw（int8）：28 步约 35 秒，作者建议的 52 步约 70 秒，配合 Turbo LoRA 跑 8 步约 10 秒，显存只剩 12 GB 时也不更慢；用它重绘局部时请打开`与周围相融`；bf16 文件未试过）、MOSS-Image SFT（int8：16 GB 上 1024 尺寸每张约 13 秒，第一张含加载约 30 秒；Q8_0 GGUF 也能出图；Base int8 每张约 11 秒；Turbo 文件未试过）、ERNIE-Image Turbo（fp8，16 GB 上 1024 尺寸：每张约 7 秒，第一张约 30 秒，显存只剩 12 GB 时也不更慢；bf16 约 10 秒；Q4_K_M GGUF 也能出图，约 13 秒）及其 base（bf16，20 步约 40 秒；fp8 文件未试过）、Ideogram 4（int8，16 GB 上 1024 尺寸：20 步每张约 26 秒，第一张约 55 秒，显存只剩 12 GB 时约 36 秒，配合 TurboTime LoRA 4 步约 8 秒；GGUF 文件未试过）、Ideogram 4.6（int8，16 GB 上 1024 尺寸：12 步每张约 10 秒，第一张约 30 秒，2048 约 37 秒，一次更改 11 至 17 秒，显存只剩 12 GB 时也不变慢；其他格式未测试）、MiniMax H3 Image（w4a8：16 GB 上 1024 尺寸每张约 5 秒，2048 尺寸 8 至 10 秒，第一张约 25 秒；Q2_K GGUF 在 1024 尺寸每张 10 秒，2048 尺寸 21 秒，显卡只剩 8 GB 可用时速度和像素都不变；其他文件未试过）；编辑用 Qwen-Image-Edit 2511 和 FLUX.1 Kontext dev；打光用 DreamShaper 8 上的 IC-Light fc。应用只在带 NVIDIA 显卡的 Windows 上试过。
- Linux 安装包尚未在真实机器上测试：用显卡只在 WSL 2 的 Ubuntu 26.04 中试过。它把所有内容保存在 `~/.local/share/NyxDiffusion`（`$XDG_DATA_HOME`）。没有 macOS 应用。

## 常见问题

| 你看到的情况 | 怎么办 |
|---|---|
| 更新后页面看起来还是旧的 | 强制刷新页面（Ctrl+F5） |
| 左侧栏中的 `修复` 和 `文字` 是灰色的 | 它们作用于选中的图：先在结果中挑选一张 |
| `高清修复` 设置中没有 `细节` | 模型的 `ultralytics` 文件夹中没有文件名包含 `face`、`hand` 或 `ntd11` 的文件 |
| 模型列表为空 | 模型文件夹中没有找到任何大模型。在 `设置` › `模型文件夹` 中检查，或添加你自己的模型文件夹 |
| 模型架上缺少某个 LoRA | 它是为与当前大模型不同的底模制作的：去末尾的折叠列表中找，或设定大模型的系列 |
| 某种参考方式没有提供 | 模型无法跟随它，或者所需的文件不在磁盘上：见 [docs/REFERENCES.md](docs/REFERENCES.md) |
| 某个采样选项没有提供 | 模型或请求无法接受它：FreeU、SAG 和 PAG 需要 UNet 模型，SAG 和 PAG 不能与分区同用 |
| 大图视图中 `分屏` 是灰色的 | 两个版本的宽高比不同，例如扩图之后：它们会并排显示 |
| Civitai：下载或草稿帖被拒绝 | 需要 API 密钥：在模型库页粘贴一个 |
| 任务提示缺少文本编码器或 VAE | 分部件加载的模型需要两者都在旁边：见 [模型](#模型) 下的表格 |
| 使用代理时下载失败 | 程序会使用 Windows 的代理，以及变量 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY`、`NO_PROXY`。也可在设置 › `网络连接` 中另行填写，`检查连接` 会说明问题所在。不读取代理自动配置脚本（PAC），请手动填写地址。首次安装无法联网时，启动页面会直接询问代理：在那里填写后点击 `重新开始`。GGUF 加载器、Turbo 和附加组件只使用系统代理 |
| 其他问题 | `报告问题…`：在设置 › `诊断`、Ctrl+K、失败任务旁和托盘中。它会显示将要发送的内容（不含密钥），并打开 GitHub |

## 开发者文档

以下文档为英文。

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 分层、仓库结构、一个任务如何从点击走到生成图片、数据文件夹 |
| [docs/API.md](docs/API.md) | 页面的 HTTP 路由 |
| [docs/ADDONS.md](docs/ADDONS.md) | 如何制作附加组件：它的文件、可以提供的内容、自带代码 |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | 构建页面和应用、不用应用运行页面、测试、约定 |
| [docs/REFERENCES.md](docs/REFERENCES.md) | 参考图的完整说明：文件、文件夹，以及每种方式试下来的效果 |
| [SOURCES.md](SOURCES.md) | 哪些内容复制自哪个仓库的哪个提交 |

## 许可证

代码采用 [GNU Affero General Public License v3.0](LICENSE) 许可。

随附的字体保留各自的许可证，见 `fonts/bundled/licenses/`。取自其他项目的代码保留其原有许可证，详见 [SOURCES.md](SOURCES.md)。你用这个工具生成的图片归你所有：许可证适用于程序本身，而不是它的输出。
