# NyxDiffusion

[English](README.md) · [Русский](README.ru.md) · **简体中文**

> 译自 [README.md](README.md)。如有出入，以英文为准。

**一个围绕图片的制作过程、而不是围绕节点图来设计的图像生成界面。**

先出便宜的草稿，挑出最好的，只在它们身上花昂贵的步骤：高清修复和细节修复、改正模型画错的地方、调色、加文字。整套做法可以保存成配方，交给别人使用。

它是一个 Windows 桌面应用，带自己的引擎：一份固定版本的 ComfyUI 核心作为库运行，没有节点图，也不加载节点包。

它面向引擎能组装的任何模型系列，而不是某一类图：目前是 SD 1.5、SDXL 及其 v-pred 模型、Anima、Z-Image、FLUX.2 klein、Qwen-Image 2.1、Krea 2 和 Ming-Image。

![三步完成：一批草稿，挑中几张，挑中的一张做高清修复，再加上文字](docs/images/hero.jpg)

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
- [Video](#video)
- [Audio](#audio)
- [3D](#3d)
- [X/Y/Z plot](#xyz-plot)
- [配方](#配方)
- [统计](#统计)
- [模型库](#模型库)
- [合并](#合并)
- [设置](#设置)
- [附加组件](#附加组件)
- [文件存放位置](#文件存放位置)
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
| **速度** | 步数过半就显示图片，其余在后台完成；同一大模型和尺寸的批次可用 Turbo（TensorRT）。 |
| **参考图与 ControlNet** | 从参考图取姿势、人物或画风；最多四个 ControlNet 单元，每个都能看到模型所见。 |
| **Regional Prompter** | 二到四个人物各有自己的提示词：分列、分行、2 × 2 网格、手绘蒙版，或按姿势里的人物分区。 |
| **修复** | 十五个工具：人体（[sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix)）、图中文字（[sd-text-fix](https://github.com/KazeKaze93/sd-text-fix)）、局部重绘、扩图、图生图、用文字说明修改、重新打光、上色、LivePortrait、色彩与影调、裁剪、动态、图钉变形和像素画。也可以在 Photoshop、Krita 或 GIMP 中打开，每次保存都会作为新版本回来。 |
| **前后对比** | 图片的任一旧版本可与最新版并排，或放在同一条分割线下。 |
| **文字** | 对话气泡、说明文字、拟声词和整页漫画，不需要模型（[sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering)）。 |
| **视频** | 文生视频、图生视频、首尾帧、关键帧、会说话的图片、取自另一段视频的动作：MiniMax H3、Wan 2.1 和 2.2、Wan Animate 2、LTX-Video。放大、插帧、循环、剪辑、导出到 Wallpaper Engine。 |
| **音频** | 由文字生成声音和歌曲：Stable Audio Open、ACE-Step 1.5、ACE Music V1 Flash。 |
| **3D** | 由一张图片生成物体模型：Hunyuan 3D 2.1 和 TRELLIS.2，保存为 `.glb`。 |
| **X/Y/Z plot** | 同一种子上最多三个轴：以表格显示、一起缩放、带标题存为一张 PNG。 |
| **图库、配方、统计** | 所有图片可按提示词、样式、模型和日期查找；整套设置存成一个 `.nyxd.json` 文件；哪些样式和设置常被挑中，哪些从未被挑中。 |
| **模型库** | 在 Civitai 和 Hugging Face 上查找模型，下载到对应文件夹并保持更新；向 Civitai 发草稿帖。 |
| **合并** | 按块合并大模型、烘焙 LoRA、提取 LoRA；保存前可在同一种子上比较。 |
| **附加组件、主题、语言** | 他人制作的样式包、LUT、字体、工具、页面、布局、主题和翻译：从 `.zip` 安装，无需重启。 |

## 环境要求

| | |
|---|---|
| 系统 | Windows 10 或 11，64 位。Linux x64（glibc、WebKitGTK 4.1，Ubuntu 22.04 或更新）：安装包尚未在真实机器上测试，见[安装](#安装)。没有 macOS 应用 |
| 显卡 | NVIDIA，GTX 16xx / RTX 20xx 或更新（CUDA 13 已不支持 GTX 10xx 及更早的显卡）。暂不支持 AMD 和 Intel 显卡。没有 NVIDIA 显卡时全部由处理器运行，速度较慢：在 12 核 Ryzen 9 9900X 上，一张 SD 1.5 图片（512 × 512，20 步）约 50 秒，一张 SDXL 图片（832 × 1216，25 步）约 6 分钟 |
| 显存 | SD 1.5 约 4 GB，SDXL 约 8 GB；Anima、Z-Image、FLUX.2 klein 和 Qwen-Image 2.1 最好有 12 GB 或更多，Krea 2 需要 16 GB，用它们的 `.gguf` 文件可以更少 |
| 驱动 | NVIDIA 580 分支或更新的驱动；仅用处理器时不需要 |
| 内存 | 16 GB；较大的模型最好 32 GB。用处理器运行时，SDXL 最多占用 34 GB，SD 1.5 最多 10 GB：内存不足时请用 SD 1.5 |
| 磁盘 | 程序旁约 5 GB：程序本身约 150 MB，它自己的 Python 约 4.5 GB。模型在原处读取，不会复制 |
| 模型 | SD 1.5 和 SDXL 大模型；还支持 Anima、Z-Image、FLUX.2 klein 4B 与 9B、Qwen-Image 2.1、Krea 2 和 Ming-Image，可以是 `.safetensors` 或量化的 `.gguf` 文件（GGUF 加载器可在表单中安装），见 [模型](#模型) |
| Python | 不需要事先安装。应用第一次启动时会安装自己的 Python 3.12，所有包都是测试过的版本 |
| Node.js | 不需要。页面以构建好的形式发布 |
| 可选 | 模型的 `ultralytics` 文件夹中的检测模型（YOLO），用于高清修复中的细节修复。文字工具的检测模型，没有它们时只凭外观查找文字。磁盘上的 WD 打标器，用于从图片读取标签和检查分区 |

## 安装

NyxDiffusion 是一个独立程序，在自己的窗口中运行。它自带一份 ComfyUI 核心（0.50.0），在自己的进程中作为库运行：没有节点图，不加载节点包，同一种子得到与 ComfyUI 相同的像素。在 Windows 上用 `NyxDiffusion_<版本>_x64-setup.exe` 安装，不需要管理员权限，从开始菜单或桌面启动。安装程序在[发布页面](https://github.com/KazeKaze93/nyxdiffusion/releases/latest)。它没有 Windows 代码签名，第一次启动时 SmartScreen 可能会提示：点“更多信息”，再点“仍要运行”。

第一次启动时它会显示一个界面：一幅图片旁边是一张简短的表单（深色外观下是夜景，浅色外观下是同一场景的清晨）。表单里会问几件事，并自动填入在这台电脑上找到的内容：

1. 模型文件夹。它可以按 Stability Matrix 的共享模型方式排列（`StableDiffusion`、`Lora`……），也可以按 ComfyUI 的 `models` 文件夹排列（`checkpoints`、`loras`、`diffusion_models`……）：排列方式由文件夹本身判断。
2. 是否从找到的 ComfyUI 中一次性复制：ControlNet 预处理器的模型（`comfyui_controlnet_aux` 的 `ckpts`）、文字工具的检测模型（sd-text-fix 的模型），ComfyUI 版 Style Grid 的样式包和缩略图，以及它的 `extra_model_paths.yaml`，引擎也会读取其中列出的模型文件夹（Stability Matrix 的 ComfyUI 把模型放在别处，只在这个文件里列出）。从找到的装有 Style Grid 的 A1111、Forge 或 reForge：Style Grid 的样式包（`styles.csv` 旁边的和扩展 `styles/` 里的）和缩略图。找到的每个安装各占一行，各有自己的勾选框，起初全部勾选；`Add another folder…` 可以添加没有找到的。之后 NyxDiffusion 不再需要它们。
3. 是否复制 NyxxWorks（NyxDiffusion 以前的名字）的图片、配方和笔记。

被复制的文件夹里的内容不会有任何改动。然后它在程序旁边安装自己的 Python：Python 3.12，所有包都是测试过的版本，下载约 3–4 GB；用处理器运行时（没有 NVIDIA 显卡，或勾选了 `使用处理器运行，不用显卡`）约 500 MB。安装中断后，下次启动会从中断处继续。旧版本的设置文件如果指定了某个 ComfyUI，会被接管：那个 ComfyUI 的 `models` 成为模型文件夹，一次性复制在下次启动时进行。

它保存的一切都在程序旁边：`Library`、`Engine`、`Logs` 和 `settings.toml`（见 [文件存放位置](#文件存放位置)）；卸载程序时这些会保留。托盘图标可以显示窗口、打开图片文件夹和引擎日志、整理一份发到 GitHub 的问题报告（由你登录后自己发送）、重启引擎，以及再次打开这些设置。关闭窗口即退出程序；如果有任务正在运行，或工具里有未保存的内容，会先询问。引擎自己停止时，窗口会说明并显示日志的最后几行。

Linux（x64）版在[发布页面](https://github.com/KazeKaze93/nyxdiffusion/releases/latest)提供 AppImage 和 .deb，**尚未在真实机器上测试**：每次发布前都会在没有显卡的 Ubuntu 22.04、24.04 和 26.04 上启动一次，用 NVIDIA 显卡只在 WSL 2 的 Ubuntu 26.04 中试过。AppImage 使用桌面系统的图形库；系统中没有时请安装 `libegl1 libgles2 libgl1 libgbm1`。用 .deb 安装的应用通过包管理器更新，会询问密码。在那里它把所有内容保存在 `~/.local/share/NyxDiffusion`（`$XDG_DATA_HOME`），因为安装文件夹不可写。没有 macOS 应用。

**更新。** 应用在启动 20 秒后到项目的 GitHub releases 查找新版本（Settings › `Updates` 中的 `Look for a new version when the app starts`，默认开启），或在那里点 `Look now` 时查找。找到的版本会连同说明显示在那里，托盘菜单也会提供 `Install NyxDiffusion <version>…`。你同意之前不会安装任何东西：它会先询问，并在仍有任务运行或工具里有未保存的内容时说明。只安装由项目作者签名的版本；应用关闭，装好新版本后再次启动。`Library`、带 Python 的 `Engine`、`Logs` 和 `settings.toml` 会保留。当前版本的新功能也写在那里，无需联网；更新后会有一条通知指向它。没有签名密钥构建的版本不能自己更新：把新版本安装在旧版本之上即可，同样保留这些文件夹。

## 快速开始

1. 从开始菜单启动 NyxDiffusion。引擎就绪后窗口打开。
2. 在 `生成` 页右侧写提示词，需要时选择样式，然后按生成按钮（或 `Ctrl+Enter`）。图片出现在 `结果` 中。
3. 单击值得留下的图片。它们会进入底部的工作区，重启后仍在。
4. 在工作区中按 `高清修复`。每张挑中的草稿会被放大并补细节，结果取代原来的草稿。
5. 指向工作区里的图片，把它送到 `修复`，做漫画则送到 `文字`。顶栏的 `保留` 把结果放回工作区。

左侧是页面栏：`生成` 和 `修复`，然后是 `X/Y/Z plot`、`文字`、`视频`、`音频` 和 `3D`；下方是 `图库`、`配方`、`统计`、`模型库`、`合并` 和 `附加组件`；最底部是 `设置`。窗口较矮时，下方一组收进 `更多`。顶部的标志打开布局列表。顶栏显示当前位置和已加载的大模型。

把鼠标放在某项设置上，面板底部会给出解释。

## 生成

![生成页：模型和样式列表、样式卡片、右侧的提示词和设置](docs/images/compose.jpg)

中间显示可选的 `样式` 或 `结果`；提示词和设置始终在右侧。

### 样式

- 一个样式就是 A1111 系列样式 CSV 的一行。左侧的 **样式包** 选择一个样式包或 `全部样式包`；选择会被记住（启动时不打开任何分类），下面的分类和搜索都在其中进行。拖动列表边缘可以加宽。
- 单击添加，再次单击移除。选中卡片上的数字是它在提示词中的位置。星标加入收藏。
- `预设` 是有名字的一组样式，一键加入提示词或替换当前所选；可以导入 Style Grid 的 `presets.json`。
- 预览可以是你选的图、为样式生成的图，或 Style Grid 已有的缩略图。样式包、分类、收藏或搜索上的 `生成预览图…` 会在后台补齐缺少的预览；期间要求的生成优先。
- 样式由样式包和名称共同确定：两个包里的同名样式是两个样式。
- 先是提示词，再按选择顺序接上样式；带 `{prompt}` 的样式把前面的内容放到该位置；重复的标签只写一次并取较大权重；提示词需要的标签会从负面提示词中去掉。`完整提示词` 显示最终结果。

样式包从 `Library/style_grid`（首次启动时的副本）和 `Library/styles`（放你自己的包）读取，从不改写。

### 提示词

- 支持 A1111 语法：权重、`[a:b:when]`、`[a|b]`、`BREAK`；在 SD 1.5、SDXL、Anima 和 Z-Image 上还支持负权重 `(hat:-1)`（NegPiP）。
- **自动补全**：每个提示词输入框都会提供所选 LoRA 的触发词、booru 标签和样式。上下键移动，Enter 或 Tab 插入；用句子写的提示词中按 `Ctrl+Space` 呼出。标签列表在 `设置` › `标签提示`。
- **随机样式**：`{sg:lighting}` 为每张图抽取该分类的一个样式，`{sgd:lighting}` 依次发放，全部出现之前不会重复。
- **变体和通配符**，写法同 Dynamic Prompts：`{red|blue|green}`、`{2$$hat|scarf|gloves}`、`{0.2::rare|common}`，`__places__` 取 `wildcards/places.txt` 中的一行。
- `扩写` 用 TIPO 模型扩写短提示词，需要磁盘上有该模型（模型文件夹旁 `TIPO` 文件夹中的 `config.json`、`model.safetensors`、`tokenizer.model`、`added_tokens.json`）。它在处理器上运行。TIPO-100M 为 Apache-2.0，其余为 Kohaku License。
- 把图片拖到提示词上会提供它的标签；拖到页面上会打开 `这个文件的内容`：A1111、ComfyUI 或 NyxDiffusion 文件中的设置，可整体取用或逐项取用。

### 生成设置

按钮上方的那一行打开它们：提示词一侧变成面板，分为 `模型`、`图像`、`采样`、`高级` 和 `性能`。

- **批次**：按钮旁的 `图片` 决定按一次生成几张。`每批数量` 让模型一次处理多张，每张都与其种子单独生成时相同；显存不足时会减半重试。
- **第二个模型**：混入第一个，或作为 refiner 接手最后几步。
- **采样选项**，默认全部关闭：SAG、PAG、FreSca、APG、TCFG、Perp-Neg、Detail Daemon、NAG（CFG 1 的 FLUX.2 klein）、跳层引导（Anima、Z-Image、FLUX.2 klein）；CFG Rescale、Dynamic Thresholding、AutomaticCFG、Skimmed CFG；Deep Shrink、HyperTile、FreeU；Cutoff；Skip late CFG、DeepCache、EasyCache、LazyCache 和 Spectrum。模型不支持的不会提供。
- Clip skip、自选 VAE、Anima 与 Z-Image 的 Shift，以及文件中没有注明的 v-pred。
- 生成过程中，图块会显示每一步的画面。`跳过这张` 可放弃不满意的一张，本批其余图片继续生成。Hires fix 和 ADetailer 会标出正在处理的位置。将鼠标横向移过成品图片可回放其步骤，关闭应用前一直保留。两项都可在设置的 `实时预览` 中关闭。
- `生成一半时显示图片` 在步数过半时显示图片，并在后台完成。`Turbo（TensorRT）` 为每组大模型、LoRA 和尺寸构建一次引擎，此后每步约快 45%。
- `透明背景`（LayerDiffuse，仅 SDXL）需要模型的 `layer_model` 文件夹中有 `layer_xl_transparent_attn.safetensors` 和 `vae_transparent_decoder.safetensors`。
- `无缝贴图` 生成可无缝拼接的纹理，或可环视的 360° 全景（SD 1.5 和 SDXL，不能与 Turbo 同用）。

### 结果

![结果：最新一批放大显示，下面是之前的批次，底部是工作区](docs/images/pick.jpg)

- 最新一批在最上面，页面会自动滚动过去。`自动` 尺寸让图片适应空间：一张就放大，多张排成网格。
- 单击或 `Space` 挑选，`X` 淘汰，`M` 生成更多相似的（同一种子，各有自己的 variation seed），`V` 或双击放大查看。`?` 列出按键。
- 保留最新的 12 批。开始新的一批时，最旧一批中未挑中的草稿会被删除；`批次历史` 会提前提醒。挑中的图片永远不会删除。
- 任务一次运行一个，其余排队。每张图都是 PNG，参数按 A1111 系列的写法保存。

## 模型

在 `生成` 页列表顶部，`大模型`、`LoRA` 和 `嵌入` 以卡片形式打开你的模型文件夹。

- 按名称、触发词和标签搜索；按文件夹、日期或使用情况排序。单击打开模型详情：预览、说明、触发词、你的备注，LoRA 还有权重。
- 为其他基础模型制作的 LoRA 收在折叠的列表里。SDXL 大模型上的 `系列` 决定哪些 LoRA 适合它：NoobAI 和 Illustrious 算同一系列，也可以自己填写名称。
- 大模型可以有自己的设置，选中时自动使用。
- `<lora:name:0@0,1@0.5>` 让 LoRA 的权重随步数变化。`作用范围` 只在部分块上启用它（SD 1.5 和 SDXL）：只要画风不要内容，或相反。标签与 sd-webui-lora-block-weight 相同：`<lora:name:1:lbw=STYLE>`。

这里的文件夹按 ComfyUI 的 `models` 命名；按 Stability Matrix 排列时用它自己的名字（`StableDiffusion` 对应 `checkpoints`，以及 `Lora`、`DiffusionModels`、`TextEncoders`、`VAE` 等）。

- **大模型**：来自 `checkpoints`，SD 1.5 和 SDXL，整体加载。
- **分部件加载的模型**，限 NyxDiffusion 知道如何组装的系列。这类模型是 `diffusion_models` 中的文件；它属于哪个系列，由文件头判断，而不是看文件名。NyxDiffusion 会在它旁边加载一个文本编码器和一个 VAE，与 ComfyUI 为该系列提供的官方工作流相同；缺少其中之一时，任务会说明缺的是哪个。

  | 系列 | 文本编码器（`text_encoders`） | VAE（`vae`） | 表单初始值 |
  |---|---|---|---|
  | Anima（Base、Aesthetic、Turbo） | `qwen_3_06b...` | `qwen_image_vae...` | 30 步，CFG 4.5，`euler`，`simple`；文件名含 `turbo` 时：10 步，CFG 1 |
  | Z-Image | `qwen_3_4b...` | `ae` | 25 步，CFG 4，`res_multistep`，`simple`；文件名含 `turbo` 时：8 步，CFG 1 |
  | FLUX.2 klein 4B 与 9B | 4B 用 `qwen_3_4b...`，9B 用 `qwen_3_8b...`（按文件头区分） | `flux2-vae...` | 4 步，CFG 1，`euler`；文件名含 `base` 时：20 步，CFG 5 |
  | Qwen-Image 2.1 | `qwen3vl_8b...` | `qwen_image_2.1_vae...` | 25 步，CFG 1，`euler`，`simple`；文件名含 `turbo` 时：8 步 |
  | Krea 2（Turbo、Raw） | `qwen3vl_4b...` | `qwen_image_vae...` | 8 步，CFG 1，`euler`，`simple`；文件名含 `raw` 时：52 步，CFG 4.5 |
  | Ming-Image（Design） | `ling_mini...` | `ming_image_vae...` | 12 步，CFG 1，`euler`，`simple`；按图片尺寸偏移流，与其模板一致 |

  全部为 1024 × 1024。FLUX.2 有自己的调度，由图片尺寸决定，所以不使用表单里的调度器。
- **GGUF 模型。** 这些系列的模型也可以是 `diffusion_models` 中量化的 `.gguf` 文件（Q8_0、Q4_K 等），同样由文件头判断系列，文本编码器和 VAE 也相同。它由 city96 的 ComfyUI-GGUF 加载：表单会提供安装这个加载器（约 1 MB，装到 `Engine/gguf`），装好后 GGUF 模型就会出现在列表中。GGUF 模型在磁盘和内存中更小，但不更快。
- **只用于编辑的模型**，放在 `diffusion_models`：它们按文字修改图片（Fix › Change 和 Light 的收尾），不会出现在作画的模型列表中。每个都按 ComfyUI 自带的对应工作流组装。

  | 模型 | 识别方式 | 旁边需要 | 运行参数 |
  |---|---|---|---|
  | Qwen-Image-Edit（2511、2509、初版） | 文件头；2509 和初版靠文件名中的 `edit` | `text_encoders` 中的 `qwen_2.5_vl_7b...`，`vae` 中的 `qwen_image_vae...` | 20 步，CFG 4，`euler`，`simple`；编码器也会看图 |
  | FLUX.1 Kontext dev | FLUX.1 dev 的文件头加文件名中的 `kontext` | `text_encoders` 中的 `clip_l...` 和 `t5xxl...`，`vae` 中的 `ae` | 20 步，guidance 2.5（CFG 1），`euler`，`simple` |
  | IC-Light（`iclight_sd15_fc`；`iclight_sd15_fbc` 按背景照亮），只用于 Light 的完成 | 文件头 | `checkpoints` 中的一个 SD 1.5 大模型：图片本身的大模型若是 SD 1.5 就用它，否则用第一个 | 25 步，CFG 2，`dpmpp_2m_sde`，`karras`；先约 512×640，再放大 1.5 倍 |

  FLUX.2 klein 9B 和 FLUX.1 Kontext dev 采用 Black Forest Labs 的非商业许可：在 Hugging Face 上接受许可后才能下载它们的文件。

生成过程与 ComfyUI 自带节点不同的地方：

- 提示词中的 `<lora:name:weight>` 标签会被取出并加载对应的 LoRA。
- 对已有图片的处理（高清修复、修复页的各个工具）只运行与其强度相应比例的步数，与 A1111 系列一样：25 步、强度 0.4 就是 10 步。
- Fix 的工具重绘某一处的方式与 A1111 系列的 “only masked” 相同：取它周围的一个正方形，放大、重绘后贴回，这一处之外什么都不变。

## 参考图

![使用中的参考图：参考它的什么、权重多少](docs/images/references.jpg)

参考图是让模型跟随的图片。在 `参考图` 中从磁盘添加，或在大图查看中按 `用作参考图`。同时最多使用三张，各有权重。

`在 Openverse 上查找` 搜索开放许可的图片，标明每张的许可（NC：不得用于商业用途，ND：不得分享改动版本）并可按许可筛选，还会随所选图片保存作者、许可和页面：许可要求署名时请署名。

| 跟随什么 | 带过来的内容 |
|---|---|
| 姿势 | 身体的姿势。人物是谁、在哪里，由提示词决定 |
| 人物 | 图中是谁：头发、脸、画法。场景由词决定 |
| 风格 | 配色和光线 |

模型能跟随什么、靠什么实现：

| | 姿势 | 人物 | 风格 |
|---|---|---|---|
| SD 和 SDXL | DWPose 配 `openpose` ControlNet | 模型自身的注意力，无需模型 | 不提供 |
| Anima | 参考图的轮廓，配 Anima 的控制补丁 | Anima 的 IP-Adapter 配 SigLIP2 | 不提供 |
| FLUX.2 klein 和 Qwen-Image 2.1 | 不提供 | 模型自己读取图片 | 不提供 |
| Krea 2 | DWPose 配 LoRA `krea2_turbo_openpose_controlnet` | LoRA `krea2_identity_edit_v2_r64` | 不提供 |
| Z-Image | 不提供 | 不提供 | 不提供 |

模型做不到的不会提供，页面会说明每张参考图是靠什么来跟随的。不会下载任何东西：模型必须已在磁盘上。需要哪些文件、放在哪里、每种组合试下来的效果，见 [docs/REFERENCES.md](docs/REFERENCES.md)（英文）。

### ControlNet

`添加ControlNet` 把参考图变成一个 ControlNet 单元：线稿、边缘、柔和边缘、涂鸦、深度、表面、区域、姿势、分块、色彩、局部重绘或二维码。编辑器并排显示原图和模型所见，以及预处理器、模型、权重、步数和蒙版。最多四个单元。

预处理器是 `comfyui_controlnet_aux` 中对应部分的副本（DWPose、Lineart、Anime lineart、Depth Anything V2、Tile）以及核心自带的 Canny。只有文件在 `Engine/preprocessors` 中时才会提供。Union 模型会用于它支持的每一种类型。Anima、Z-Image 和 FLUX.2 在这里不能使用 ControlNet。

参考图中的 `二维码` 可由链接生成二维码。用二维码 ControlNet（SD 1.5 的 QR Code Monster），权重 1.1 时试过的图片全部可以扫描，0.8 时一张也不行。二维码的白边要保持明亮。

### Regional Prompter

`划分画幅` 让二到四个人物各有自己的提示词和负面提示词；主提示词仍然描述整个画面。画面可以分为 `列`、`行` 或 `网格 2 × 2`，分割线可以拖动；也可以用 `蒙版` 手绘（按键 `1`–`4`，`E` 擦除，`[` `]` 画笔大小），或 `按姿势`，每个人物一个区域。

`区域提示词强度` 和 `区域隔离` 防止区域互相混淆。样式上方的 `样式放入` 决定单击的样式进入哪个区域。区域提示词中的 `<lora:…>` 只在该区域生效（SDXL）。区域可与姿势参考同用，不能与人物或画风参考同用。磁盘上有打标器时，每张图都会检查，若某个区域拿了另一个区域的外观会提示。

**手动设定姿势。** 姿势参考上的 `手动调整姿势` 把骨架叠在图片上：拖动关节和骨骼、镜像人物、最多添加到四个，然后按 `保留这个姿势`。只需要 `openpose` ControlNet；Anima 依据轮廓，所以不提供。

## 工作区与大图查看

![放大的图片：下方一条按钮栏，以及它的生成方式](docs/images/viewer.jpg)

工作区放着正在处理的图片，按进度分组：草稿、高清修复、已修复。指向图片会出现 `修复`、`文字`、`做成视频`、`生成 3D` 和 `移出工作区`。`对所选图片` 菜单可以制作漫画页、拼图或 Civitai 草稿帖。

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
- `采用它的标签` 需要磁盘上有 WD 打标器；`采用它的说明` 需要描述模型（transformers 格式的 Florence-2、Qwen2.5-VL、Qwen3-VL 或 JoyCaption，放在模型文件夹旁的 `Captioners` 文件夹）。
- `在其他程序中编辑` 在 Photoshop、Krita、GIMP、Paint.NET 或 Clip Studio Paint 中打开图片；每次保存都会作为最新版本回来。
- `导出…` 输出 PNG、JPEG 或 WebP，可缩小、加水印，可带或不带生成设置。图库可以同样导出整批所选。

![大图查看中并排的两张图片，一起缩放和移动](docs/images/viewer-compare.jpg)

**前后对比。** 从工作区打开的图片可以与它的任一旧版本并排，两个窗格一起移动，或放在同一条分割线下。分割要求两张图形状相同。

![加了文字的图片与旧版本，在同一条分割线下](docs/images/before-after.jpg)

## 高清修复与细节修复

工作区中的 `高清修复` 用放大算法放大挑中的图片，再由模型重绘一遍。旁边的按钮打开设置：`放大算法`、`放大倍数`、`重绘幅度` 和 `细节`。设置自动保存；`重置` 恢复最初的数值。

![左为高清修复后的图片，右为它的最新版本](docs/images/finished-compare.jpg)

- `仅放大` 只运行放大算法。开启的细节修复仍会执行。
- `分块高清修复` 以 1024 px 的小块处理，适合放大 2 倍以上显存不足的显卡。它不会增加细节，小块衔接不上时人物可能重复。
- `保留姿势` 会再次跟随姿势参考和姿势 ControlNet。
- 当 Kandinsky ImageSR 2.0 的文件在扩散模型中、FLUX.1 的 `ae.safetensors` 在 VAE 中时，它会作为放大算法提供：一步放大 2 或 4 倍，并补回细节。
- `高清修复文件夹…` 对文件夹中的每张图做同样的处理。

`细节` 与 ADetailer 相同：检测器找到位置，再用图片的提示词把每一处放大重画。

![从工作区打开的高清修复设置](docs/images/details-steps.jpg)

## 修复

从工作区把挑中的图片送到 `修复`。工具在左侧，分为四组。撤销、重做、`保留` 和 `关闭` 始终在右上角；切换工具时缩放和位置不变；按住 `\` 显示原图。

| 工具 | 作用 |
|---|---|
| **人体结构** | [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix) 的编辑器：标出手、肢体、眼睛或牙齿，摆好骨骼或 3D 手，由模型融合成多个变体。 |
| **文本** | [sd-text-fix](https://github.com/KazeKaze93/sd-text-fix) 的编辑器：单击图中一行文字，输入新的，由模型融入画面。 |
| **Inpaint** | 涂抹一处并说明应该是什么；其余部分不变。 |
| **修饰** | 用画笔修复斑点、不均色调和粗糙皮肤，无需模型：色调与纹理分开处理。 |
| **Outpaint** | 任意一侧增加画面，每侧最多 1024 px，总边长最多 4096 px。 |
| **img2img** | 按提示词重画整张图。约 0.4 保留原图而改变光线和色彩，约 0.75 重新绘制场景。 |
| **更改** | 用平常的话（`make it night`）告诉编辑模型要改什么：FLUX.2 klein、Qwen-Image 2.1、Qwen-Image-Edit 或 FLUX.1 Kontext。提示词中还可以引用两张图，也可以画出人物四个方向的设定图。 |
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
- `去掉它` 去掉物体：先用周围内容填充（`inpaint` 文件夹中有 `big-lama.pt` 时用 LaMa），再由模型抹平。
- `换脸`（SD 1.5 和 SDXL）把参考图中的脸放到涂抹处。
- `与周围相融` 跟随局部重绘 ControlNet，`羽化` 柔化边缘。

**大图查看中还有：** 去背景保存（`background_removal` 中的 BiRefNet 文件）和样机：海报、画框、手机、书、马克杯。

![人体工具](docs/images/fix-anatomy.jpg)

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

- 双击气泡即可输入。工具在左侧：`气泡`、`旁白`、`效果`、`画笔`、`橡皮`。选中的对象在右侧有自己的设置，`对象` 列出图片上的全部对象。
- `所有文字` 为整张图设置字体、颜色、情绪和边缘，每类文字都有现成的样子。
- `保留` 把加了文字的图片放进工作区。文字总是加在最新的无文字版本上，所以再次保留会替换旧文字。
- 摆放的内容在浏览器中保留最近 40 张图片。

**漫画。** `漫画页` 把工作区、图库或磁盘中的图片排成分格：现成的版式或手动切分，图片可在格内移动和缩放，然后加气泡、说明文字，以及给画外人物的 `画外音文字框`。底部的长条保存漫画的各页：添加、重排、复制、重新打开。`导出` 把一页导出为 PNG，或把整部漫画导出为 CBZ 或 PNG 的 ZIP。要印在纸上，请在 `页面` 的 `用于印刷` 尺寸中选择：美漫、漫画 B5、A5、A4、方形或自定尺寸，300 dpi 并带出血。裁切线和文字安全线只在编辑时显示，不会保存到文件里；不足 300 dpi 的图片会标出实际 dpi。`用于印刷的 PDF` 是 RGB（sRGB）文件，其中为印刷厂标明了裁切框和出血框。也可以由文件夹中的文字说明生成页面。

程序自带字体（`fonts/bundled/`）；自己的字体放进 `fonts/`，或在 `设置` › `字体` 安装 Google 字体。所选字体缺少的字符（中文、日文、韩文、符号）会用系统中具备该字符的字体绘制；所有字体都没有的字符会被省略并列出。

## Video

视频页用 ComfyUI 核心的视频模型，由文字或图片生成短视频，做法与 ComfyUI 自己为该模型准备的模板相同。`动效`、`操控变形` 和 LivePortrait 生成的视频也在这里。

| 系列 | 模型 | 旁边需要 | 生成 |
|---|---|---|---|
| MiniMax H3 | `diffusion_models` 中的 `minimax_h3_...` | 文本编码器 `qwen3vl_32b_minimax...`；VAE `minimax_h3_video_vae...` 和 `minimax_h3_audio_vae...` | 带声音；可指定首帧和尾帧；20 步，用 turbo LoRA 时 8 步（文件名含 `minimax_h3` 和 `turbo`，放在 `loras` 或 `diffusion_models`） |
| Wan 2.1 文生视频（1.3B、14B） | `diffusion_models` 中的 `wan2.1_t2v_...` | `umt5_xxl...`；`wan_2.1_vae` | 仅由文字生成；每秒 16 帧；30 步，CFG 6；开启 `EasyCache` 会跳过变化很小的步骤：1.3B 在默认阈值 0.1 下快 1.6 倍 |
| Wan 2.1 图生视频（14B，480p 或 720p） | `diffusion_models` 中的 `wan2.1_i2v_...` | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 由首帧图片生成；每秒 16 帧；20 步，CFG 5，配合 lightx2v 的 i2v LoRA（文件名含 `lightx2v` 和 `i2v`）为 6 步、CFG 1；带 `Voice` 的用法见下文 |
| Wan 2.1 FLF2V（14B，720p） | `diffusion_models` 中的 `wan2.1_flf2v_...` | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 从首帧图片到尾帧图片，也可经过关键帧；每秒 16 帧；20 步，CFG 3 |
| Wan Animate 2（14B，蒸馏版） | `diffusion_models` 中元数据写明 `animate2` 的 Wan 2.1 图生视频文件 | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 让图片里的角色照着另一段视频里的人那样动（`动作来自`），包括脸和手；帧率与那段视频相同，不超过它的长度，保留它的声音；10 步，CFG 1 |
| Wan 2.2 5B | `diffusion_models` 中的 `wan2.2_ti2v_5B...` | `umt5_xxl...`；`wan2.2_vae` | 由文字或首帧图片生成；每秒 24 帧；20 步，CFG 5 |
| Wan 2.2 14B | `diffusion_models` 中的两个文件：`wan2.2_t2v_high_noise_14B...` 和 `..._low_noise_...`（或 `i2v`），文件名只有这一处不同，在列表中显示为一个模型 | `umt5_xxl...`；`wan_2.1_vae` | T2V 由文字生成，I2V 由首帧、尾帧或两者生成；每秒 16 帧；20 步，两个文件各一半，CFG 3.5（有尾帧时为 4）；配合 lightx2v 的一对 LoRA（文件名含 `lightx2v`、`t2v` 或 `i2v`，以及 `high_noise` / `low_noise`）为 4 步、CFG 1 |
| Wan 2.2 S2V（14B） | `diffusion_models` 中的 `wan2.2_s2v_14B_...` | `umt5_xxl...`；`wan_2.1_vae`；`audio_encoders` 中的 `wav2vec2_large_english` | 由声音带动图片（必须选 `Voice`）；每秒 16 帧，视频与声音等长，每段 77 帧；20 步，CFG 6，配合 lightx2v 的 Wan 2.2 t2v LoRA（文件名含 `lightx2v`、`t2v` 和 `high_noise`）为 4 步、CFG 1 |
| LTX-Video 0.9.x | `checkpoints` 中的 `ltx-video-2b-...`，VAE 在文件内 | `t5xxl...` | 由文字或首帧图片生成；每秒 24 帧；30 步，CFG 3 |

- 系列由文件头判断，而不是文件名；Wan 2.2 14B 的两个文件除外，因为它们的文件头相同。配套文件按名称中的片段查找。缺少另一半时会说明缺哪个文件。Wan 2.2 14B 可在 `设置` › `可选模型` 中下载，文生视频和图生视频各约 35 GB；其他系列需自行放入。
- 模式由素材位决定：没有图片就是文生视频；`首帧` 是图生视频；模型支持时还有 `尾帧`、`添加关键帧`、`语音` 或 `动作来自` 另一段视频。按钮会说明将生成什么。然后是提示词、分辨率、1 到 15 秒、种子，以及磁盘上有加速 LoRA 时的快速步数。
- 大舞台播放所选视频，旁边是它的各个版本。`用完整步数生成` 用同一种子和全部步数重做草稿。`从结尾继续生成` 从最后一帧开始下一段，`与它接续的视频合并` 把一串连成一段，`在「修复」中打开此帧` 把这一帧变成图片。可保存为 MP4、WebM 或 GIF。
- `让它更流畅` 插入中间帧（`frame_interpolation` 中的 RIFE 或 FILM），`慢动作` 拉长视频，`放大视频` 运行 SeedVR2（文件在 `diffusion_models`，VAE 在 `vae`），`制作循环` 首尾相接。
- `保存为壁纸` 和 `保存为场景壁纸` 生成 Wallpaper Engine 文件夹；场景壁纸的图层会随鼠标移动。
- `语音` 配合 Wan 2.1 图生视频（14B）和 InfiniteTalk（`model_patches` 中的 `wan2.1_infiniteTalk_single`，`audio_encoders` 中的 `wav2vec2` 编码器）让图片说话或唱歌；有 `wan2.1_infiniteTalk_multi` 时两个人可以轮流说话。
- `剪辑视频` 打开剪辑器：时间线上的片段可修剪、加速或减速，直接切换或叠化，加音乐、字幕，以及适合 Shorts 或 Reels 的画幅。有音乐时，画面可以随音乐变化：`推近`、`闪光`或`RGB 分离`，跟随节拍或响度；片段下方的波形会显示效果出现的位置和强度。每秒最多三次闪光。
- 在 16 GB 显卡上以 864×480：MiniMax H3，两段 3 秒带声音的草稿约 70 秒；Wan 2.1 1.3B，2 秒用 67 秒；Wan 2.2 5B，2 秒用 37 秒；LTX-Video 2B，3 秒用 21 秒。Wan 2.2 14B 以 640×640：使用一对 LoRA 时 5 秒约用 65 秒，20 步时用 8 到 9 分钟。

## Audio

音频页用 ComfyUI 核心中的音频模型，由文字生成声音和歌曲，做法与 ComfyUI 为该模型提供的官方模板相同。磁盘上有音频模型时，它会出现在左侧栏中。

| 系列 | 模型 | 旁边需要 | 生成 |
|---|---|---|---|
| Stable Audio Open 1.0 | `checkpoints` 中的 `stable-audio-open-1.0`，VAE 在文件内 | `text_encoders` 中的 `t5-base` | 由文字生成声音和音乐，1 到 47 秒；50 步，CFG 5 |
| ACE-Step 1.5 | `diffusion_models` 中的 `acestep_v1.5_...` | `text_encoders` 中的 `qwen_0.6b_ace15` 和 `qwen_1.7b_ace15`（或 `_4b_`）；`vae` 中的 `ace_1.5_vae` | 带歌词或纯音乐的歌曲，10 到 240 秒；速度、调性、拍号和语言；8 步 |
| ACE Music V1 Flash | `checkpoints` 中的 `ace_music_v1_flash_...`，文本编码器和 VAE 在其中 | 无 | 带歌词或纯音乐的歌曲，最长 10 分钟，48 kHz 立体声；模型根据风格描述自行决定速度、调性和语言（可在描述中写明），先写乐谱再生成音乐；长度是上限，歌曲可能提前结束；15 步 |

- 写明想要的声音，歌曲则写歌词；然后是时长和种子，ACE-Step 还有速度、每小节拍数、调和语言。
- 声音排成一行行，带播放器和波形，最新的在上，保存为 `.flac`。`添加音频文件` 加入你自己的文件，最大 256 MB。
- 视频页的 `使用这个声音` 把声音配到视频上。
- 在 16 GB 显卡上：Stable Audio，10 秒雨声用 10 秒；ACE-Step 1.5，40 秒歌曲用 13 秒；ACE Music V1 Flash，40 秒歌曲用 34 秒。

## 3D

3D 页由工作区中的一张图片生成物体的模型，做法与 ComfyUI 为该模型提供的官方模板相同，并在可旋转的查看器中显示。磁盘上有 3D 模型时，它会出现在左侧栏中。

| 系列 | 模型 | 旁边需要 | 生成 |
|---|---|---|---|
| Hunyuan 3D 2.1 | `checkpoints` 中的 `hunyuan_3d_v2.1`，图像编码器和 VAE 在文件内 | | 只有形状；30 步；细节 192 到 512 |
| TRELLIS.2 | `diffusion_models` 中的 `trellis_2_...` | `clip_vision` 中的 `dino_v3_vit_l`；`vae` 中的 `trellis_2_shape_vae...` 和 `trellis_2_texture_vae...` | 带贴图的形状（颜色、金属度与粗糙度、法线、阴影）；细节 1024 到 2048 |
| Direct3D-V3（1.1 或初版） | `diffusion_models` 中的 `direct3d_v3_..._512_...`、`..._1024_...` 和 `..._1536_...`，每个文件一级 | `clip_vision` 中的 `dino_v3_vit_h` | 本身不生成模型：再对照图片，把上面两者任一的形状做得更精细；`Finer shape`：`A little`（512）、`More`（1024）、`The most`（1536） |

- 在工作中的图片上点 `Make 3D`，会带着这张图打开 3D。先去掉背景（磁盘上有 BiRefNet 时），再按模型的要求把物体放在中间。
- 表单：模型、去背景、`Colours from the picture`（TRELLIS.2；关闭时只有形状，更快）、细节、`Finer shape`（磁盘上有 Direct3D-V3 时；默认关闭）、最多面数（模型会简化到这个数）、数量、种子。
- 模型以带缩略图的方块列出；查看器可用指针旋转、滚轮缩放、显示网格，`Save the file` 保存 `.glb`，Blender 和大多数 3D 软件都能打开。
- 查看器中的 `Light` 是围绕模型的影棚灯光或 HDRI。`More light…` 列出 Poly Haven 的免费（CC0）HDRI，可按名称和场所类型搜索（户外、室内、影棚、天空、夜晚）；`Fetch it` 以 1k（照明足够）或 2k（模型后面的场景更清晰）把一个 HDRI 放进数据文件夹的 `hdri/`，使用时查看器会显示 `Powered by Poly Haven`。只有打开列表时才会访问 Poly Haven。
- 在 16 GB 显卡上实测：Hunyuan 3D 2.1，约 200 000 个面，用时 40 到 50 秒；TRELLIS.2 带贴图，细节 1024 用时 120 秒（1536 用时 510 秒，几乎看不出差别）。Direct3D-V3 1.1（int8）细化：Hunyuan 到 `A little` 用时 49 秒，到 `The most` 用时 234 秒；TRELLIS.2 到 `More` 用时 179 秒。图片上画出的花纹不会变成浮雕；黏土渲染或法线贴图效果最好。

每个模型都有自己的许可证，NyxDiffusion 不会下载其中任何一个：例如 Hunyuan 3D 的许可证不适用于欧盟、英国和韩国，Stable Audio 使用 Stability AI 的社区许可证。

## X/Y/Z plot

![X/Y/Z plot：同一种子，每格对应轴上的位置](docs/images/compare.jpg)

每张图的种子和设置都相同，只因在一个、两个或三个轴上的位置而不同：加到提示词的文字、Prompt S/R、逐个使用某分类的样式、依次去掉样式、表情、CFG、步数、采样器、调度器、种子、LoRA 的权重或分块、采样选项。

- 数字可用 A1111 的范围写法（`3-9 (+2)`、`3-9 [4]`）、粘贴的列表，或带步长的 `从` 和 `截止`。`同时加入未更改的原图` 加入一张不变的图。
- 生成前就能看到表格、图片数量和大致时间。
- `全部缩放` 或在格子上按 `Ctrl` 加滚轮，让所有图片在同一位置放大；拖动时一起移动。
- `A` 把格子的设置放进表单。表格可以换种子重做，中断的可以补完，任何一张都能带标题存为一张 PNG。

## 配方

![配方：已保存的配方以及各自需要什么](docs/images/recipes.jpg)

配方是存成一个文件的整套做法：提示词、样式、模型、LoRA、设置、分区、ControlNet 和参考图、高清修复，需要时还有表格的轴。包含哪些由你决定。

- 保存当前设置，或在大图查看中保存某张图的设置，连同种子。`使用` 填好表单，`使用部分` 只填勾选的部分。配方所在的行显示作者的示例和用它生成的最新图片。
- `所需文件` 说明缺少哪些模型，并可换成别的。对方没有的样式会写进提示词；所有替换都会列出。
- `分享…` 把配方存成 `.nyxd.json` 文件：可带示例图片（可标记为 18+，打开时先模糊显示）、备注、勾选的部分，以及生成时所用的图片。模型只写入名称、大小、哈希和页面，不含文件本身；你的文件夹和名字不会写入。
- 把 `.nyxd.json` 文件拖到页面上，会先显示内容；在你按下按钮之前，不会保存或更改任何东西。模型文件按哈希识别：改过名的也能找到，同名的其他文件不会被误认。
- 按下 `查找` 后才会在 Civitai 上查找缺少的文件，只发送哈希。文件逐个下载，哈希一致才会保留。

预设只是一组样式，配方是整套设置。

## 统计

![统计：每个样式和每个取值的使用与挑中次数](docs/images/statistics.jpg)

每个样式、大模型、采样器、调度器、步数、CFG 和尺寸用过多少次，之后图片被挑中或淘汰多少次。单击一行可在图库中打开对应图片。导入的图片不计入，高清修复和修复也不算第二次选择。

## 模型库

- **Civitai**：输入文字或粘贴链接；基础模型、类型、时间段、作者、标签。未开启 `成人模型` 时隐藏成人模型和预览。模型页有版本、文件、触发词和示例；`使用这些设置` 填好表单。
- **Hugging Face**：输入文字或 `owner/name`；列出模型的文件，每个放进对应的文件夹，并用 sha256 校验。
- **下载** 依次进入你的模型文件夹。未通过 Civitai 扫描的文件会标出。在这里用不上的语言模型会直接说明。
- **更新**：只有在你按下 `检查新版本` 时，才会把文件哈希发送到 Civitai。
- **密钥**：部分下载和发帖需要。在页面上粘贴，或在环境中设置 `CIVITAI_API_KEY` 和 `HF_TOKEN`；页面上粘贴的优先。密钥只通过 https 发送给它所属的网站；引擎和附加组件得不到它。
- **发帖**：工作区菜单中的 `将帖子草稿上传到 Civitai…`。正式发布仍在 Civitai 网站上进行。

## 合并

- **模型融合**：`加权求和` 或 `差值相加`，可用一个比例、各部分分别的比例（`按块`）或逐块比例；文本编码器单独设置；可烘焙 LoRA。写入前会说明新文件的架构、精度和大小。
- **烘焙 LoRA**：把 LoRA 永久写进一个大模型。
- **提取 LoRA**：训练后的大模型与训练前的差，rank 为 4 到 256。
- **同一种子对比** 并排显示第一个模型、合并结果和第二个模型，或不同比例的结果，不写入任何文件。

文件写入来源模型旁的 `NyxDiffusion` 文件夹，并附上制作说明；不会覆盖任何文件。不同种类的大模型不能合并，分部件加载的模型（Anima、FLUX.2 klein、Z-Image）也不能。

## 设置

`搜索设置` 按名称查找任何设置。

- **外观**：语言、主题、界面大小、动画、启动画面。
- **布局**：`标准`、`精简`，以及为绘画、漫画、研究或视频准备的布局；自己的布局可保存并以 `.nyxd-setup.json` 文件分享。单击标志也会打开这个列表。
- **功能区、`修复工具`、`生成参数`、`生成面板`、`解剖面板`**：显示什么、按什么顺序，旁边有预览。眼睛用于隐藏，拖动或箭头用于移动。隐藏的输入项保留其值，正在使用时页面会提示。
- **可选模型**：工具需要的各组文件，一键安装。
- **标签提示**：各个标签列表可单独开关，也可让其中一个优先；可添加 tagcomplete 的 `.csv` 或下载 Danbooru 标签。还可设置标签、触发词、样式的先后顺序，输入几个字母后提示，显示多少条，以及是否用空格代替下划线、是否加逗号。
- **字体**：Google 字体以自身字形显示，可输入示例文字，可筛选西里尔字母，并列出每个字体的字重和斜体。`收藏` 中可用同一字形显示收藏的字体，并只看勾选的几个来比较；安装后用于漫画文字和文字工具。
- **声音**：默认关闭；可调音量，每个事件单独开关。
- **存储**：图片占用多少空间。

### 主题

`跟随系统`、`深色`、`浅色`，或你自己的文件：`导入主题` 接受这样的 `.json`：

`{"name": "Forest", "base": "dark", "tokens": {"background": "#0f1a14", "primary": "#4ade80"}}`

颜色名称与 `ui/src/index.css` 中的相同，去掉 `--`。主题还可以带声音：`"sounds": {"done": "chime.ogg"}`，文件放在旁边，最大 2 MB。

### 语言

English、Русский、简体中文，以及放进数据文件夹 `locales/` 的任何翻译：`{"code": "de", "name": "Deutsch", "strings": {"Save": "Speichern"}}`。全部文本在 `nyxdiffusion/locales/template.json`；`{0|picture|pictures}` 是随数字 `{0}` 变化的词。使用内置语言代码的文件会修改该语言的文本。

## 附加组件

`从 ZIP 安装` 安装附加组件：样式包、LUT、字体、预设、配方、采样选项、调整步骤、修复工具、页面、样机、布局、主题、翻译。安装前会显示内容，可随时开关，无需重启。带代码的附加组件拥有 NyxDiffusion 的权限，因此会请求信任，代码变化后会再次请求。制作方法见 [docs/ADDONS.md](docs/ADDONS.md)（英文）。

## 文件存放位置

| 内容 | 位置 |
|---|---|
| 图片及其索引、上次的设置、配方、预设、参考图、页面布局 | 程序旁边的 `Library`，即数据文件夹（Linux 上在 `~/.local/share/NyxDiffusion` 中） |
| 样式的预览（选定的或生成的） | 数据文件夹的 `card_pictures/` |
| 你自己的样式包 | `Library/styles` |
| Style Grid 样式包和缩略图的副本，来自 ComfyUI 或 WebUI | `Library/style_grid` |
| 引擎：它的 Python、核心的文件、预处理器的模型、文字工具的模型 | `Engine`，其中有 `Engine/preprocessors` 和 `Engine/textfix` |
| 其他模型文件夹，来自复制过来的 ComfyUI 的 `extra_model_paths.yaml` | `Engine/extra_model_paths.yaml` |
| 窗口和引擎的日志 | `Logs` |
| 应用的设置：模型文件夹、端口 | `settings.toml` |
| 你自己的字体 | `fonts/` |
| 每张图在 `文字` 页写的内容 | 浏览器，最近 40 张图 |
| 漫画 | 数据文件夹的 `letter/comic-pages/`；正在编辑的页面也保存在浏览器中 |
| 在 Adjust 中导入的 LUT | 数据文件夹的 `luts/` |
| 你对模型的备注 | 数据文件夹的 `model-notes.json` |
| 在页面上粘贴的 Civitai 密钥 | 数据文件夹的 `civitai-key.json` |
| 在页面上粘贴的 Hugging Face 令牌 | 数据文件夹的 `hf-token.json` |
| 导出到文件夹的图片，以及水印图片 | 数据文件夹的 `exports/<date>` 和 `marks/` |
| 获取的字体和 HDRI、标签列表 | 数据文件夹的 `fonts/`、`hdri/` 和 `tags/` |

图片是完整的 PNG，SDXL 尺寸下每张约 1.3 MB。`结果` 显示最新的 12 批；开始新的一批时，更旧批次中未挑中的草稿会被删除。你挑中的图片以及由它制作的所有图片永远不会删除。`统计` › `磁盘占用` 显示占用的空间。卸载程序时 `Library` 保持不变。

## 限制

- 这里不能编辑样式包。
- 参考图：没有风格参考；Z-Image 不支持；Krea 2 使用姿势时不能同时使用区域和其他参考图；Anima 只支持公开发布的深度（28 个块）的模型。从 Anima 继续训练、块数不同的模型不提供任何参考方式。
- 不组装以下模型：FLUX.2 dev、FLUX.1（只有 Kontext，用于编辑）、Lumina Image 2.0、Qwen Image（Qwen-Image 2.1，以及用于编辑的 Qwen-Image-Edit）。它们不会被列出。
- 视频：仅支持 MiniMax H3、Wan 2.1（文生视频、14B 图生视频、FLF2V）、Wan 2.2 14B、5B 和 S2V、Wan Animate 2 以及 LTX-Video 0.9.x；不支持 LTX-2、HunyuanVideo、Wan VACE、Wan Fun 和 AnimateDiff。SeedVR2 是唯一的视频放大器。
- 使用分部件加载的模型时，人体工具没有可跟随的 ControlNet，为 SDXL 制作的 LoRA 也不起作用。
- 前后对比：分割线只能竖直；没有差异视图，Compare 也没有“之前”。
- 试过的模型：NoobAI 系列的 SDXL 大模型（eps 和 v-pred）、一个 SD 1.5 大模型、两个 Anima 模型、Z-Image Turbo、FLUX.2 klein 4B 与 9B、Qwen-Image 2.1（int8：1024 尺寸每张约 10 秒，16 GB 上带第二张图的编辑约 12 秒）、Krea 2 Turbo（int8：16 GB 上 1024 尺寸每张约 7 秒；Q4_K_M GGUF 也能出图；Raw 未试过）；编辑用 Qwen-Image-Edit 2511 和 FLUX.1 Kontext dev；打光用 DreamShaper 8 上的 IC-Light fc。应用只在带 NVIDIA 显卡的 Windows 上试过。
- Linux 安装包尚未在真实机器上测试：用显卡只在 WSL 2 的 Ubuntu 26.04 中试过。它把所有内容保存在 `~/.local/share/NyxDiffusion`（`$XDG_DATA_HOME`）。没有 macOS 应用。

## 常见问题

| 你看到的情况 | 怎么办 |
|---|---|
| 更新后页面看起来还是旧的 | 强制刷新页面（Ctrl+F5） |
| 左侧栏中的 `修复` 和 `文字` 是灰色的 | 它们作用于选中的图：先在结果中挑选一张 |
| `高清修复` 设置中没有 `细节` | 模型的 `ultralytics` 文件夹中没有文件名包含 `face`、`hand` 或 `ntd11` 的文件 |
| 模型列表为空 | 模型文件夹中没有找到任何大模型。在托盘图标的设置中检查该文件夹或其中的链接，然后重启引擎 |
| 模型架上缺少某个 LoRA | 它是为与当前大模型不同的底模制作的：去 `For other bases` 中找，或设定大模型的系列 |
| 某种参考方式没有提供 | 模型无法跟随它，或者所需的文件不在磁盘上：见 [docs/REFERENCES.md](docs/REFERENCES.md) |
| 某个采样选项没有提供 | 模型或请求无法接受它：FreeU、SAG 和 PAG 需要 UNet 模型，SAG 和 PAG 不能与分区同用 |
| 大图视图中 `Split` 是灰色的 | 两个版本的形状不同，例如 Extend 之后：它们会并排显示 |
| Civitai：下载或草稿帖被拒绝 | 需要 API 密钥：在模型库页粘贴一个 |
| 任务提示缺少文本编码器或 VAE | 分部件加载的模型需要两者都在旁边：见 [模型](#模型) 下的表格 |

## 开发者文档

以下文档为英文。

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 分层、仓库结构、一个任务如何从点击走到生成图片、数据文件夹 |
| [docs/API.md](docs/API.md) | 页面的 HTTP 路由 |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | 构建页面和应用、不用应用运行页面、测试、约定 |
| [docs/REFERENCES.md](docs/REFERENCES.md) | 参考图的完整说明：文件、文件夹，以及每种方式试下来的效果 |
| [SOURCES.md](SOURCES.md) | 哪些内容复制自哪个仓库的哪个提交 |

## 许可证

代码采用 [GNU Affero General Public License v3.0](LICENSE) 许可。

随附的字体保留各自的许可证，见 `fonts/bundled/licenses/`。取自其他项目的代码保留其原有许可证，详见 [SOURCES.md](SOURCES.md)。你用这个工具生成的图片归你所有：许可证适用于程序本身，而不是它的输出。
