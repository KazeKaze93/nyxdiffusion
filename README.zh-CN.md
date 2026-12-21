# NyxDiffusion

[English](README.md) · [Русский](README.ru.md) · **简体中文**

> 译自 [README.md](README.md) 的提交 `a9998f8`。如有出入，以英文为准。按钮和字段的名称保留页面上的英文原文。

**一个围绕图片的制作过程、而不是围绕提示词表单来设计的图像生成界面。**

先生成一页便宜的草稿，挑出最好的几张，只在它们身上花昂贵的步骤：放大、细修面部和手、修正模型画错的地方、调色、加文字。整套工作方式可以保存为一份配方，交给别人使用。

它是一个 Windows 桌面应用，带自己的引擎：一份固定版本的 ComfyUI 核心作为库运行，没有节点图，也不加载节点包。

它面向引擎能组装的任何模型系列，而不是某一类图：目前是 SD 1.5、SDXL 及其 v-pred 模型、Anima、Z-Image、FLUX.2 klein、Qwen-Image 2.1 和 Ming-Image。

![三步完成：一页八张草稿，选中四张、淘汰一张，选中的一张精修，再加上文字](docs/images/hero.jpg)

> **状态：开发中。** 每个工作站在应用里都能用，下文按它们现在的样子描述。在重要的地方会说明试过什么、用的是哪些模型；还缺什么，列在 [限制](#限制) 中。

## 目录

- [能做什么](#能做什么)
- [环境要求](#环境要求)
- [安装](#安装)
- [快速上手](#快速上手)
- [Compose: 用卡片组成请求](#compose-用卡片组成请求)
- [模型](#模型)
- [参考图](#参考图)
- [Pick: 草稿页与挑选](#pick-草稿页与挑选)
- [请求表单](#请求表单)
- [托盘与大图视图](#托盘与大图视图)
- [精修与细节](#精修与细节)
- [Fix: 人体、文字、任意位置、扩展画布、重画、改图、重新打光、调整、裁切、动态、变形、像素画、上色](#fix-人体文字任意位置扩展画布重画改图重新打光调整裁切动态变形像素画上色)
- [Adjust](#adjust)
- [Letter](#letter)
- [Video](#video)
- [Audio](#audio)
- [3D](#3d)
- [Compare: 带坐标轴的草稿页](#compare-带坐标轴的草稿页)
- [配方](#配方)
- [统计](#统计)
- [Civitai](#civitai)
- [Merge](#merge)
- [设置](#设置)
- [主题](#主题)
- [声音](#声音)
- [语言](#语言)
- [附加组件](#附加组件)
- [文件存放位置](#文件存放位置)
- [限制](#限制)
- [常见问题](#常见问题)
- [开发者文档](#开发者文档)
- [许可证](#许可证)

## 能做什么

| | |
|---|---|
| **一页草稿，而不是单张图** | 一次请求生成一页草稿。点击选中，`X` 淘汰，`M` 再生成几张与某一张相似的。 |
| **只精修选中的图** | 选中的草稿先用放大算法放大，再由模型重绘一遍；然后找出面部和手，放大重画。 |
| **用卡片组成请求** | 一张卡片就是风格 CSV 卡包里的一个风格。选中的卡片和你自己写的词，按 [Style Grid](https://github.com/KazeKaze93/sd-webui-style-organizer) 的规则拼成提示词。 |
| **文字** | 标签或句子：输入时提示 booru 标签，从图中读出标签或用句子描述它，用 TIPO 把简短的提示词扩写成完整的，支持 A1111 系列的提示词语法以及 Dynamic Prompts 的变体和通配列表。 |
| **模型** | Compose 上的模型架：大模型（Checkpoint）、LoRA 和嵌入（Embedding），带预览图、触发词、备注、收藏、大模型自己的设置，以及每个模型被用过和被选中的次数。 |
| **采样选项与第二个模型** | 请求表单里有 Deep Shrink、HyperTile、FreeU、SAG、PAG、NAG、Detail Daemon、CFG Rescale、步骤缓存等；可以混入第二个大模型，或让它接手最后几步。 |
| **速度** | 草稿页在一半步数时就显示，然后在后台继续完成；还有 Turbo（TensorRT），用于同一大模型和尺寸的一系列图，以及在你查看草稿页时提前准备的精修。 |
| **参考图** | 让模型照着一张图来画：照它的姿势、照图里的人物，或照它的风格。 |
| **引导** | 用参考图搭建最多四个 ControlNet 单元：线稿、边缘、深度、姿势、tile 等，并在图旁边显示模型从中看到了什么。 |
| **分区** | 两到四个角色，各有各的词：条带、2 × 2 网格、手绘分区，或按姿势里的每个人物各分一区。 |
| **修图** | 对选中的图有十四个工具：人体（[sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix)）、图中文字（[sd-text-fix](https://github.com/KazeKaze93/sd-text-fix)）、重绘任意位置、扩展画布、整张重画、按文字修改、重新打光、调色、裁切、由静图做循环短片、用图钉移动某一部分、像素画、给黑白照片上色，以及让脸像另一段视频里那样动起来。也可以在 Photoshop、Krita、GIMP 或其他编辑器中打开图片，每次保存都会作为新版本回来。 |
| **Adjust** | 色阶、曲线、白平衡、色彩范围、LUT、渐变映射、锐化、光效、景深、颗粒、网点和线稿，可以用画笔、渐变或亮度划出局部。可保存为预设（look），套用到所有在制的图或一个文件夹上。 |
| **前后对比** | 任何一个版本都可以与最新版本并排，或在一条可拖动的分割线两侧对比。 |
| **加文字** | 对话气泡、旁白框和拟声词，不经过模型直接绘制（[sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering)），还能用多张图拼成漫画页。只给需要的图用，不是每张图都要经过的步骤。 |
| **视频** | 由文字或图片生成短视频：带声音的 MiniMax H3、Wan 2.1（由文字、由图片、从首帧图到尾帧图、会说话的图片）、Wan 2.2 5B 和 S2V、Wan Animate 2 以及 LTX-Video。先出快速草稿，再完成喜欢的那段；任意一帧都能取出为单独的图片。视频可以放大（SeedVR2）、补帧变流畅或变慢、做成循环，在视频编辑器里配上音乐和字幕拼在一起，保存为 MP4、GIF 或 WebM，或做成 Wallpaper Engine 壁纸。 |
| **音频** | 由文字生成声音和歌曲：Stable Audio Open、ACE-Step 1.5 和 ACE Music V1 Flash，带歌词或纯音乐；可把声音放到视频下。 |
| **3D** | 由一张图片生成物体模型：Hunyuan 3D 2.1（形状）和 TRELLIS.2（带贴图），在可旋转的查看器中显示，用它自带的灯光或 Poly Haven 的 HDRI 照明，保存为 `.glb`。 |
| **带坐标轴的草稿页** | 同一个种子，每次只改一样东西：三套服装乘三种光线，而不是九个随机种子。 |
| **配方** | 词、卡片、设置、引导和精修方式存为一个 `.nyxd.json` 文件；对方没有你的卡包也能用。 |
| **图库** | 所有保留的图片，可按文字、卡片、大模型、LoRA、日期和标记搜索：放大查看、把设置带入表单、选中或送去 Fix。旧草稿页的草稿会被删除，所以它会说明还有多少张曾经匹配。可导出为 PNG、JPEG 或 WebP，可加水印，可带或不带生成设置。 |
| **统计** | 哪些卡片和设置常被选中，哪些从来没被选过。 |
| **Civitai** | 搜索、模型页面、下载到模型文件夹、已装模型的更新，以及从托盘直接发草稿帖。在同一个工作站里也能搜索和下载 Hugging Face 的模型。 |
| **Merge** | 按每个块的比例合并 checkpoint、烘焙 LoRA、从两个 checkpoint 提取 LoRA；保存前先试出一张表。 |
| **附加组件** | 其他人制作的卡片包、LUT、字体、调色方案、配方、采样选项、调整步骤、修复工具、工作站、样机模板、页面布局、主题和翻译：从 `.zip` 添加，无需重启即可开关。 |
| **一个图库** | 每张图都是带生成参数的 PNG；选择在重启后仍然保留。 |

## 环境要求

| | |
|---|---|
| 系统 | Windows 10 或 11，64 位。Linux 上可以构建应用，尚未试过；没有 macOS 应用 |
| 显卡 | NVIDIA，GTX 16xx / RTX 20xx 或更新（CUDA 13 已不支持 GTX 10xx 及更早的显卡）。暂不支持 AMD、Intel 和仅用处理器 |
| 显存 | SD 1.5 约 4 GB，SDXL 约 8 GB；Anima、Z-Image、FLUX.2 klein 和 Qwen-Image 2.1 最好有 12 GB 或更多，用它们的 `.gguf` 文件可以更少 |
| 驱动 | NVIDIA 580 分支或更新的驱动 |
| 内存 | 16 GB；较大的模型最好 32 GB |
| 磁盘 | 程序旁约 5 GB：程序本身约 150 MB，它自己的 Python 约 4.5 GB。模型在原处读取，不会复制 |
| 模型 | SD 1.5 和 SDXL 大模型；还支持 Anima、Z-Image、FLUX.2 klein 4B 与 9B、Qwen-Image 2.1 和 Ming-Image，可以是 `.safetensors` 或量化的 `.gguf` 文件（GGUF 加载器可在表单中安装），见 [模型](#模型) |
| Python | 不需要事先安装。应用第一次启动时会安装自己的 Python 3.12，所有包都是测试过的版本 |
| Node.js | 不需要。页面以构建好的形式发布 |
| 可选 | 模型的 `ultralytics` 文件夹中的检测模型（YOLO），用于精修后细修局部。文字工具的检测模型，没有它们时只凭外观查找文字。磁盘上的 WD 打标器，用于从图片读取标签和检查分区 |

## 安装

NyxDiffusion 是一个独立程序，在自己的窗口中运行。它自带一份 ComfyUI 核心（0.49.1），在自己的进程中作为库运行：没有节点图，不加载节点包，同一种子得到与 ComfyUI 相同的像素。在 Windows 上用 `NyxDiffusion_<版本>_x64-setup.exe` 安装，不需要管理员权限，从开始菜单或桌面启动。目前还没有发布安装程序：需要从本仓库构建（`docs/DEVELOPMENT.md`）。

第一次启动时它会显示一个界面：一幅图片旁边是一张简短的表单（深色外观下是夜景，浅色外观下是同一场景的清晨）。表单里会问几件事，并自动填入在这台电脑上找到的内容：

1. 模型文件夹。它可以按 Stability Matrix 的共享模型方式排列（`StableDiffusion`、`Lora`……），也可以按 ComfyUI 的 `models` 文件夹排列（`checkpoints`、`loras`、`diffusion_models`……）：排列方式由文件夹本身判断。
2. 是否从找到的 ComfyUI 中一次性复制：ControlNet 预处理器的模型（`comfyui_controlnet_aux` 的 `ckpts`）、文字工具的检测模型（sd-text-fix 的模型），ComfyUI 版 Style Grid 的卡包和缩略图，以及它的 `extra_model_paths.yaml`，引擎也会读取其中列出的模型文件夹（Stability Matrix 的 ComfyUI 把模型放在别处，只在这个文件里列出）。从找到的装有 Style Grid 的 A1111、Forge 或 reForge：Style Grid 的卡包（`styles.csv` 旁边的和扩展 `styles/` 里的）和缩略图。找到的每个安装各占一行，各有自己的勾选框，起初全部勾选；`Add another folder…` 可以添加没有找到的。之后 NyxDiffusion 不再需要它们。
3. 是否复制 NyxxWorks（NyxDiffusion 以前的名字）的图片、配方和笔记。

被复制的文件夹里的内容不会有任何改动。然后它在程序旁边安装自己的 Python：Python 3.12，所有包都是测试过的版本，下载约 3–4 GB；目前只支持 NVIDIA 显卡。安装中断后，下次启动会从中断处继续。旧版本的设置文件如果指定了某个 ComfyUI，会被接管：那个 ComfyUI 的 `models` 成为模型文件夹，一次性复制在下次启动时进行。

它保存的一切都在程序旁边：`Library`、`Engine`、`Logs` 和 `settings.toml`（见 [文件存放位置](#文件存放位置)）；卸载程序时这些会保留。托盘图标可以显示窗口、打开图片文件夹和引擎日志、整理一份发到 GitHub 的问题报告（由你登录后自己发送）、重启引擎，以及再次打开这些设置。关闭窗口即退出程序；如果有任务正在运行，或工具里有未保存的内容，会先询问。引擎自己停止时，窗口会说明并显示日志的最后几行。

在 Linux 上，应用可以构建为 AppImage 和 .deb（`docs/DEVELOPMENT.md`），尚未在真实机器上试过；在那里它把所有内容保存在 `~/.local/share/NyxDiffusion`（`$XDG_DATA_HOME`），因为安装文件夹不可写。没有 macOS 应用。

**更新。** 应用在启动 20 秒后到项目的 GitHub releases 查找新版本（Settings › `Updates` 中的 `Look for a new version when the app starts`，默认开启），或在那里点 `Look now` 时查找。找到的版本会连同说明显示在那里，托盘菜单也会提供 `Install NyxDiffusion <version>…`。你同意之前不会安装任何东西：它会先询问，并在仍有任务运行或工具里有未保存的内容时说明。只安装由项目作者签名的版本；应用关闭，装好新版本后再次启动。`Library`、带 Python 的 `Engine`、`Logs` 和 `settings.toml` 会保留。没有签名密钥构建的版本不能自己更新：把新版本安装在旧版本之上即可，同样保留这些文件夹。

## 快速上手

1. 从开始菜单启动 NyxDiffusion。引擎启动后，窗口就会打开。
2. 在 **Pick** 上，点击工作站栏下方那一行左侧的请求：会打开表单。在里面写提示词，关闭表单，再点 `Make a sheet`（在提示词里按 `Ctrl+Enter` 效果相同）。
3. 点击值得保留的草稿。它们会进入底部的托盘并一直留在那里，重启后也在。
4. 点击托盘里的 `Finish`。每张选中的草稿都会被放大并重绘，然后在托盘里取代原来的草稿。
5. 把鼠标移到托盘里的某张图上，在它上方的小面板里把它送到 `Fix`；如果要做成漫画格，就送到 `Letter`。工作站栏的 `Keep` 会把结果放回托盘。

工作站在窗口左侧栏中，每个都是一个图标，名字在图标下方。最上面是通常的工作顺序 **Compose › Pick › Fix**，接着是旁边的 **Compare**、**Letter**（给需要加文字的图）和 **Video**，磁盘上有相应模型时还有 **Audio** 和 **3D**。再往下是存放内容的地方：`Library`、`Recipes`、`Statistics`、`Civitai`、`Merge`（引擎能合并时）和 `Add-ons`。`Settings` 在最后，位于左侧栏底部。窗口高度低于 860 px 时，存放内容的地方会收进一项 `Kept`，点开是它们的列表；当前所在的地方会显示在它的位置上。再次点击一个地方会回到 Pick。工作区上方是工作站栏：左侧是工作站的名字和一行说明，右侧是已加载的 checkpoint（Fix 和 Letter 中除外）。NyxDiffusion 会在上次离开的工作站打开；第一次打开时在 Compose，已经有草稿页时在 Pick。

大多数设置都会说明自己的作用：把鼠标指向它，面板底部的那一行就会解释。

## Compose: 用卡片组成请求

![Compose：左边是卡包和分类，中间是卡片磁贴及其在提示词中的位置，右边是请求](docs/images/compose.jpg)

一张卡片是卡包里的一个风格；卡包是 A1111 系列的风格 CSV 文件（`name`、`prompt`、`negative_prompt`，在 [Style Grid](https://github.com/KazeKaze93/sd-webui-style-organizer) 的卡包里还有 `description` 和 `category`）。

- 左边是模型、参考图、收藏的卡片和带分类的卡包；中间是卡片，可以按名称、描述和标签搜索；右边是请求：选中的卡片、LoRA、参考图、引导、分区、你自己的词，以及最终要发送的提示词。
- 一张卡片是一个带名称的磁贴，在 M 和 L 尺寸下（搜索行里的 `Tiles S M L`，记在浏览器中）还带图片；没有图片的卡片是一个普通磁贴，显示名称、它的词和 `no picture yet`。磁贴按分类分组，分类名用普通大小写显示，即使卡包里写成全大写；每个分类有自己的颜色，按 Style Grid 的方式从分类名推算出来，只以圆点和磁贴顶部的一小条线显示，从不填满磁贴。卡片会添加什么，在网格下方那一行里显示，针对鼠标所指的卡片。只起抑制作用、不添加任何内容的卡片，名称前有一个减号。
- 点击选中卡片，再点一次取消。选中的磁贴和它在请求里的标签上会显示一个数字：卡片在提示词中的位置。
- 磁贴上的星标把卡片加入收藏；左侧列表里的 `Favourites` 显示所有卡包中的收藏。
- 卡片的图片按以下顺序取：你为它选的图、为它生成的图，或 Style Grid 已为它保存的缩略图（只读，从不写入）。分类标题上的 `Make pictures · N without` 会用请求的模型和采样设置补齐缺图：每张卡片单独叠加在一次性设定的基础词上，整次运行用一个种子；运行会显示在队列里，可以停止。卡包或 Favourites 上的 没有图片的磁贴上（鼠标指向时）的 `Make its picture` 只为这一张卡片生成；只显示一个卡包时，搜索栏里的 `Make pictures for this pack…` 为整个卡包生成，与卡包上的 `···` 相同；Favourites 上的 `···` 为所有收藏生成，搜索结果则提供 `Make pictures for these N`。这个对话框为卡片图单独保存一套模型设置（大模型、采样器、步数、CFG），与请求分开，并会告诉你要生成多少张、大约要多久；超过 200 张需要勾选确认。生成按分类逐个进行，期间提交的草稿页会在两张卡片之间插入生成：运行自动暂停，然后自行继续。右键卡片有 `Make its picture`、`Choose from pictures made with it…`、`Use Style Grid's picture`、`Hide this picture`（隐藏 Style Grid 的图，不动它的文件）和 `Remove this picture`；用卡片生成的图在大图视图里有 `Use as a card's picture`。S 尺寸下，鼠标在磁贴上停留时显示图片。在网格之外，卡片以小圆形标记或分类颜色的圆点显示它的图片：在选中的卡片上、大图视图的列表里、Compare 卡片轴的标题里；在 Recipes 和 Statistics 中，有图片的名称带点状下划线。鼠标在这些地方停留时会显示大图。
- 分类标题上的 `One of these per picture` 会在你的词里插入 `{sg:category}`：草稿页上的每张图都会从这个分类里抽一张卡片。
- 卡片由卡包和名称共同确定，所以两个卡包里的同名卡片是两张不同的卡片。
- 提示词按 Style Grid 的规则拼接：先是你的词，然后是按选择顺序排列的卡片；包含 `{prompt}` 的卡片会把它前面的内容放到这个位置；重复的标签只保留一次，取较高的权重；提示词里也要的负面标签会被去掉。写成句子的词（给带语言编码器的模型）保持原样，接在句子后面的内容用空格而不是逗号连接。
- `Make a sheet of N` 生成草稿页并转到 Pick。草稿页的设置在按钮上方，显示为一行；点击它会打开与 Pick 上相同的表单。
- 你的词里可以使用 Style Grid 的标记：`{sg:lighting}` 为每张图从该分类抽一张卡片（同一种子抽到同一张），`{sgd:lighting}` 像发牌一样在整页草稿中分发，所有卡片都出现一遍之前不会重复。每张图都会保存抽取后的词和抽到的卡片。
- 支持 Dynamic Prompts 写法的变体与通配符列表：`{red|blue|green}` 每张图取一个，`{2$$hat|scarf|gloves}` 取两个，`{0.2::rare|common}` 带权重。`__places__` 从 NyxDiffusion 数据目录下 `wildcards` 文件夹里的 `places.txt` 取一行（也支持子文件夹：`__places/indoor__`、`__places/*__`）；附加组件也可以带来列表。Compose 会在词的下方说明每一项会抽出什么。
- 磁盘上有打标器时，把图片拖到你的词上会出现 `Take its tags into the words`：读取它的 booru 标签并追加到末尾。
- 在词里输入标签时（分区的词和负面词也一样）会给出候选：先是已选 LoRA 的触发词，然后是 booru 标签（最常用的在前），再是名称以此开头的卡片（选入请求，而不是写进词里）。上下键移动，Enter 或 Tab 选取，Escape 关闭。标签来自磁盘上打标器自带的列表，以及放在数据文件夹 `tags` 文件夹里的 a1111-sd-webui-tagcomplete 格式列表（`danbooru.csv`、`e621.csv`：名称、类别、次数、别名）。写成句子的词不受打扰；Ctrl+Space 可为正在输入的词请求标签。
- 磁盘上有 TIPO 模型时，词下方的 `Write it out` 会把简短的词扩写：标签后补更多标签，句子后续写句子。你的词保持原样，Undo 可撤销，每按一次重新扩写。支持 TIPO 第一代（KBlueLeaf 的 TIPO-100M、TIPO-200M、TIPO-500M 及其微调版，来自 Hugging Face：`config.json`、`model.safetensors`、`tokenizer.model`、`added_tokens.json`），放在模型文件夹旁边的 `TIPO` 或 `PromptExpansion` 文件夹里；在 CPU 上几秒即可完成。请留意各模型的许可：TIPO-100M 为 Apache-2.0，其余为 Kohaku License。
- 图片在 PNG 文本里带着完整的提示词，所以在哪里都能打开。另一段 NyxDiffusion 自己的文本 `nyxdiffusion` 单独保存你的词和所用的卡片，这样另一个 NyxDiffusion 也能认出它们。

卡包从哪里查找：`Library/style_grid`，即首次启动时复制的 Style Grid 卡包和缩略图（来自 ComfyUI、A1111、Forge 或 reForge）；然后是 `Library/styles`，即手动放入的卡包。

卡包只读不写。截图中的卡包是一个小型演示卡包，不随 NyxDiffusion 提供。

## 模型

Compose 列表顶部的 `Checkpoints`、`LoRAs` 和 `Embeddings` 会按文件夹以磁贴形式打开模型文件夹中的模型，并有一栏显示当前选中的模型。

- 可按名称、触发词和标签搜索，并可排序：按文件夹、最新文件、最近使用、使用最多、选中最多。每一类都有 `Favourites`，像卡片一样加星标。
- 每个磁贴显示模型的预览图（如果有），以及它被使用和被选中的次数（`used 12 · picked 4`）。
- 选中模型的那一栏：它的图片、你对它的备注、它所属的系列（NoobAI、Illustrious 等）、它的触发词，LoRA 还有权重。勾选的触发词会随它一起加入词中；设定的权重会记住供下次使用。
- 为不同于当前大模型的底模制作的 LoRA 会被收进折叠的 `For other bases (N)`。NoobAI 和 Illustrious 算作同一系列。
- 大模型可以有自己的设置：选中它时，这些设置会取代表单里的设置。请求表单里的 `Keep the form's settings as X's own…` 用来保存它们。
- 请求中的 LoRA 是一个带权重的标签，位于请求面板的 `LoRAs` 下；`Browse` 打开模型架。LoRA 的权重可以随步数变化：`<lora:name:0@0,1@0.5>` 开始时不起作用，从一半步数起以全权重生效。标签中的 `Where it works` 让 LoRA 只作用于模型的部分块（SD 1.5 与 SDXL）：`Without its style` 保留它画的内容而不要它的画风，`Its style only` 则相反。标签写法与 sd-webui-lora-block-weight 扩展相同，`<lora:name:1:lbw=STYLE>`，按其顺序写的块权重列表也可用。

这里的文件夹按 ComfyUI 的 `models` 命名；按 Stability Matrix 排列时用它自己的名字（`StableDiffusion` 对应 `checkpoints`，以及 `Lora`、`DiffusionModels`、`TextEncoders`、`VAE` 等）。

- **大模型**：来自 `checkpoints`，SD 1.5 和 SDXL，整体加载。
- **分部件加载的模型**，限 NyxDiffusion 知道如何组装的系列。这类模型是 `diffusion_models` 中的文件；它属于哪个系列，由文件头判断，而不是看文件名。NyxDiffusion 会在它旁边加载一个文本编码器和一个 VAE，与 ComfyUI 为该系列提供的官方工作流相同；缺少其中之一时，任务会说明缺的是哪个。

  | 系列 | 文本编码器（`text_encoders`） | VAE（`vae`） | 表单初始值 |
  |---|---|---|---|
  | Anima（Base、Aesthetic、Turbo） | `qwen_3_06b...` | `qwen_image_vae...` | 30 步，CFG 4.5，`euler`，`simple`；文件名含 `turbo` 时：10 步，CFG 1 |
  | Z-Image | `qwen_3_4b...` | `ae` | 25 步，CFG 4，`res_multistep`，`simple`；文件名含 `turbo` 时：8 步，CFG 1 |
  | FLUX.2 klein 4B 与 9B | 4B 用 `qwen_3_4b...`，9B 用 `qwen_3_8b...`（按文件头区分） | `flux2-vae...` | 4 步，CFG 1，`euler`；文件名含 `base` 时：20 步，CFG 5 |
  | Qwen-Image 2.1 | `qwen3vl_8b...` | `qwen_image_2.1_vae...` | 25 步，CFG 1，`euler`，`simple`；文件名含 `turbo` 时：8 步 |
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
- 对已有图片的处理（精修、Fix 的各个工具）只运行与其强度相应比例的步数，与 A1111 系列一样：25 步、强度 0.4 就是 10 步。
- Fix 的工具重绘某一处的方式与 A1111 系列的 “only masked” 相同：取它周围的一个正方形，放大、重绘后贴回，这一处之外什么都不变。

## 参考图

![放入请求的参考卡片：要跟随它的什么，以及它的权重](docs/images/references.jpg)

参考卡片是让模型跟随的一张图。Compose 列表顶部的 `Reference pictures`：从磁盘添加图片，或在大图视图中打开草稿页里的任意一张图并点击 `Use as a reference`。一个请求最多跟随三张，每张有自己的权重。

参考卡片中的 `Find on Openverse` 在 Openverse 上搜索 Flickr、Wikimedia 等网站上采用开放许可的图片，只包括许可允许修改并用于任何用途的（CC0、公有领域、BY、BY-SA）。`Keep as a reference card` 保留选中的那张；卡片保存它的标题、作者、许可和页面，并显示在卡片下方：许可要求署名时请署名。Openverse 不需要密钥，只在你搜索时才会访问。

| 跟随什么 | 带过来的内容 |
|---|---|
| 姿势 | 身体的姿势。人物是谁、在哪里，由词和卡片决定 |
| 人物 | 图中是谁：头发、脸、画法。场景由词决定 |
| 风格 | 配色和光线 |

模型能跟随什么、靠什么实现：

| | 姿势 | 人物 | 风格 |
|---|---|---|---|
| SD 和 SDXL | DWPose 配 `openpose` ControlNet | 模型自身的注意力，无需模型 | 不提供 |
| Anima | 参考图的轮廓，配 Anima 的控制补丁 | Anima 的 IP-Adapter 配 SigLIP2 | 不提供 |
| Z-Image 和 FLUX.2 | 不提供 | 不提供 | 不提供 |

模型做不到的不会提供，页面会说明每张参考图是靠什么来跟随的。不会下载任何东西：模型必须已在磁盘上。需要哪些文件、放在哪里、每种组合试下来的效果，见 [docs/REFERENCES.md](docs/REFERENCES.md)（英文）。

配方不保存图片：它记录所跟随的参考卡片的名称，在另一个 NyxDiffusion 上，只有存在相同卡片时才会跟随。

### 引导

Compose 请求面板中的 `Add a guide`（`Guides N of 4`）把一张参考卡片变成一个 ControlNet 单元：模型跟随卡片的线稿、边缘、软边缘、涂鸦（scribble）、深度、法线、语义分割、姿势、tile、颜色，或某处周围的内容。引导会在卡片网格上方打开，卡片和模型从中看到的内容并排显示，旁边是它的设置：类型、预处理器（preprocessor）及其设置、模型、权重、作用的步数区间，以及把引导限制在画面某一部分的遮罩卡片。松开某项设置时会请求预览。

引导由核心的 ControlNet 节点执行，每个引导都是平衡模式。预处理器是 NyxDiffusion 自带的 `comfyui_controlnet_aux` 预处理器副本（DWPose、Lineart standard、Anime lineart、Depth Anything V2、Tile），以及核心自己的 Canny。只有当预处理器的模型文件在 `Engine/preprocessors` 中时才会提供它；首次启动时会从有这些文件的 ComfyUI 复制过来；不会下载任何东西。

Union 模型（ProMax 等）会为它支持的每种类型提供。扩散 Transformer 模型（Anima、Z-Image、FLUX.2）不接受引导。

参考卡片中的 `A QR code` 可以把一个链接或几个词做成二维码卡片。把它作为 `QR code` 引导，并在模型的 `controlnet` 文件夹中放入二维码 ControlNet（QR Code Monster，SD 1.5 用 `control_v1p_sd15_qrcode_monster_v2.safetensors`，OpenRAIL++；或 Illusion Diffusion 模型），画面会围绕二维码绘制，并且可以扫描。权重 1.1 时试过的每张图都能扫出；0.9 时场景更多，但有些扫不出；0.8 时都扫不出。请用手机试一下。二维码使用最高纠错等级，周围有一圈白边：扫描器靠这圈白边找到二维码，所以请让它保持明亮。

### 分区

引导下方的 `Split the frame` 让两到四个角色各有自己的词，以及各自不应出现的词。你自己的词和卡片仍作用于整个画面。分区会在卡片网格上方打开，画面形状与请求一致。`How the frame is split`：

| 方式 | 分区 |
|---|---|
| 条带 | 左右并排或上下排列，两个分区之间有一条可拖动的线 |
| 2 × 2 网格 | 四个分区；拖动网格的十字线 |
| 手绘 | 手动画出每个分区的位置（`1`–`4` 选分区，`E` 橡皮擦，`[` `]` 调笔刷大小）。没有被任何分区覆盖的地方只有整个画面的词 |
| 按姿势 | Pose 参考图中的每个人物各一区，由姿势识别器（DWPose）读取；`Show the pose` 在分区下方画出骨架 |

有分区时，网格上方的 `Cards go to` 指明点击的卡片会进入哪个分区的词。那里还有 `How firmly each part holds` 和 `Keep the parts apart`；扩散 Transformer 模型不需要后者。分区词中的 `<lora:…>` 只在该分区内生效，仅限 SDXL 模型；权重随步数变化的 LoRA 要写在基础词里。分区可以和 Pose 参考图同用，但不能和 Character 或 Style 参考图同用。

磁盘上有打标器时，每张带分区的图都会被检查：打标器读取每个分区，查找该分区自己的词，以及其他分区的词。Pick 上的磁贴会显示结果（`2 of 2`，或出了什么问题，例如 `Part 2 took part 1's look`），大图视图则逐区说明看到了什么、哪些来自别的分区。

**手动设定的姿势。** 请求中的 Pose 参考有 `Set the pose by hand`：图片上会叠加它的骨架（姿势识别器在适配画面后的图片中找到的样子），每个关节都可以拖动。拖动骨骼会移动整个人物，手腕会带着手一起移动，鼻子带着脸；双击可隐藏关节（在画面外、在身体后面），`Mirror` 把人物左右翻转，`Add a figure` 在旁边加一个站立的人物，最多四个，Ctrl+Z 撤销一步。`Keep this pose` 把它保存为一张独立的参考卡片，替换请求中原来的那张；原卡片保留。它的图片就是按 OpenPose 预处理器的画法画出的骨架，直接跟随它，不再识别姿势：只需要 `openpose` ControlNet。区域 `From the pose` 直接使用设定好的人物。Anima 模型按图片的轮廓跟随姿势，而手动设定的姿势没有轮廓，所以 Anima 不提供这一功能。

## Pick: 草稿页与挑选

![Pick：一行请求，保留并选中草稿的草稿页，底部是托盘](docs/images/pick.jpg)

| | |
|---|---|
| **草稿页** | 请求是草稿页上方的一行；点击其中的词会打开表单（见下文）。`Pictures` 和 `Make a sheet` 在这一行右侧。 |
| **挑选** | 点击或 `Space` 选中，`X` 淘汰，方向键在图之间切换。选中的图留在底部托盘里，重启后也在。行右侧的 `?` 列出所有快捷键。 |
| **磁贴** | 三种尺寸，`S` `M` `L`。草稿页标题显示时间、你的词，以及选中和淘汰的数量。鼠标指向磁贴时，底部会出现三个快捷操作，各带按键：`Large` `V`、`More like it` `M` 和淘汰；磁贴较窄时只显示按键。被淘汰的图片保持变暗。请求以一张卡片的形式浮在草稿页上方。 |
| **再来几张相似的** | 在某张图上按 `M`，会生成一页与它相似的图：种子相同，每张有自己的变异种子（variation seed）。滑块决定它们可以有多大差别。 |
| **仔细看** | `V` 或双击以大图打开：见 [托盘与大图视图](#托盘与大图视图)。 |
| **读取图片文件** | 把图片拖到页面上会打开 `What this file says`：它的词和设置与你的请求逐项对照，读取来源可以是 A1111 系列的文本（PNG、JPEG、WebP）、ComfyUI 工作流（从以空白图开始的那个采样器读取），或 NyxDiffusion 自己的文本。在你做出选择之前不会写入任何东西：`Use its settings`（可撤销）、对单行点 `Take`、`Add it to the library`、`Use as a reference`、`Take its tags` 或 `Take its description`。多个文件会逐个读取，也可以作为一页导入。 |
| **队列** | 一次只运行一个任务，其余的排队等候。提交的草稿页会立刻出现在页面上，每张待生成的图都有一个虚线磁贴占位，所以图片到来时布局不会跳动。取消的任务会在当前这张图生成完后结束。 |

每张图都以带生成参数的 PNG 保存，格式与 A1111 系列写入的相同。

## 请求表单

从 Pick 和 Compose 上的请求行打开的表单，包含提示词和负面提示词、尺寸、步数、CFG、采样器、调度器、种子和图片数量，其余的在 `More settings` 里。

- **模型**：当前加载的大模型，或模型文件夹中的其他大模型，下方是它自己的设置（见 [模型](#模型)）。
- **第二个模型**：`None`；`Mix in`，为这一页混入另一个大模型，比例为 `Its share`；或 `Go on with`，`From this share of the steps` 起改由另一个模型继续，类似 refiner。有同类的另一个大模型时才提供。
- **采样选项**：每个都是一个带自己设置的开关，默认全部关闭，用于草稿页的生成和精修：
  - 引导：SAG、PAG、FreSca、APG、TCFG、Perp-Neg、Detail Daemon；FLUX.2 klein 在 CFG 1 时的 NAG；用于 Anima、Z-Image 和 FLUX.2 klein 的 skip-layer guidance；
  - 用于 v-pred 模型和高 CFG：CFG Rescale、Dynamic Thresholding、AutomaticCFG、Skimmed CFG（一次只用一个）；
  - UNet：Deep Shrink、HyperTile、FreeU；
  - 文字：Cutoff（颜色留在它所写的东西上），用于 SD 1.5 和 SDXL；
  - 速度：Skip late CFG；DeepCache、EasyCache、LazyCache 和 Spectrum（根据前面的步骤预测后续步骤：在 SDXL 和 Anima 上约快三分之一，场景不变）。

  模型或请求无法接受的选项（扩散 Transformer 上的 FreeU、SAG 和 PAG，与分区同用时的 SAG 和 PAG）不会提供。附加组件可以带来更多。
- **Clip skip** 和替代大模型自带 VAE 的 **VAE**，两者都记录在图片的文本里。
- Anima 和 Z-Image 的 **Shift**，以及文件中未注明的 SD 1.5 或 SDXL 大模型的 **v-pred**（带或不带 zero terminal SNR）：位于 CFG 旁的字段，只对接受它们的模型显示，并保存在配方中。
- **提示词**：A1111 系列的语法可以使用：`[a:b:when]`、`[a|b]`、权重、`BREAK`；在 SD 1.5、SDXL、Anima 和 Z-Image 上还有负权重 `(hat:-1)`，用来去掉某样东西（NegPiP）。
- **Show the sheet half-way**，在 Pick 上（默认开启）：每张图在一半步数时显示，然后在后台继续完成，仅限允许这样做的采样器。它下面的 `Turbo (TensorRT)` 为每组大模型、LoRA 和尺寸构建一次引擎，之后每步约少用 45% 的时间。
- **Pictures at once**，在表单中：模型一次处理多张图，每张都与其种子单独生成的图相同。每张图各自抽取的词、参考、引导、区域、Turbo 和透明图片会逐张生成，表单会说明原因。半途展示的批次会逐张继续生成，每张都与其种子单独生成的图相同。显存不够的批次会以一半的数量重做。

## 托盘与大图视图

![大图：图下方是一条操作栏，栏上方展开了它是如何生成的](docs/images/viewer.jpg)

底部的托盘存放在制的图，按它们在流程中走到哪一步分组，每组带有数量：`draft`、`finished`、`fixed`。Statistics、Settings、Civitai、Merge 和 Add-ons 没有托盘：它们把托盘的高度让出来。加文字不在主流程上：加了文字的图仍留在加文字之前所在的组里，带一个小气泡标记。

- 把鼠标移到托盘里的图上，会在它上方打开一个小面板：`Fix`、`Letter`、`Animate`（磁盘上有视频模型时）、`Make 3D`（磁盘上有 3D 模型时）、`Take out of work`，对于在 Letter 中保存的漫画页还有 `Open the page`。
- 托盘旁边：菜单 `With these`（`Make a comic page…`、`Make a collage…`、`Post a draft to Civitai…`）、说明图片如何精修的那一行，以及 `Finish N`。

  `Make a collage…` 把在制作中的图片摆到画布上：点一张图放上去，拖动、缩放、镜像、前移或后移；背景是一种颜色或其中一张图片。有背景移除模型（BiRefNet）时，每张图片都会抠好再放上去。`Make it and redraw` 把画布变成一张在制作中的图片，文字取各图片的文字再加背景的文字（去掉它们的 `white background` 和背景的 `no humans`），并在 Redraw 中打开：强度 0.4 到 0.5 让各块处在同一光线里。

按 `V`、双击或在托盘里点击，可以以大图打开。滚轮缩放，拖动平移，`0` 恢复显示整张图，`1 : 1` 按像素一比一显示。图片下方浮着一条操作栏：它在草稿页中的位置、种子和尺寸，然后是可以对它做的操作，每个操作都标出按键，标记排在最前（`Picked` 会变蓝）。`How it was made` 打开你的词、按顺序排列的卡片、设置和所属草稿页；其余操作在 `···` 里。图片两侧的箭头用来翻看草稿页。

| 按键 | |
|---|---|
| `P` | 选中，或取消选中 |
| `X` | 淘汰 |
| `M` | 再来几张相似的 |
| `C` | 把它固定在左边：方向键会把同页的其他图放到它旁边，两边始终显示同一位置、同一缩放 |
| `B` | Before：在旁边显示它的上一版本（从托盘打开时） |
| `S` | 显示上一版本时，切换并排（Side by side）或分割（Split） |
| `←` `→` | 在草稿页中翻看 |
| `Esc` | 关闭 |

草稿页中的图还有 `Save as a recipe`、`Use as a reference`，磁盘上有打标器时还有 `Take its tags`。磁盘上有描述模型时还有 `Take its description`：用句子描述这张图，供读句子的模型使用。描述模型是 transformers 格式的 Florence-2、Qwen2.5-VL、Qwen3-VL 或 JoyCaption 模型文件夹（`config.json` 和它的 `.safetensors`），放在模型文件夹旁边的 `Captioners` 文件夹里；不会下载任何东西。JoyCaption（`fancyfeast/llama-joycaption-beta-one-hf-llava`）也会用句子描述其他模型略过的内容，包括成人图片，但它有 17 GB。没有在生成且显卡放得下时，描述模型在显卡上运行，先请引擎腾出空间，每张图之后回到内存；比显卡大的模型在处理器上运行，JoyCaption 每张图约需两分钟。词写成句子时，`Take its tags` 会跳过句子里已经说到的标签。

已选中的图可以在其他程序里编辑：`Edit in Photoshop`（上次选的编辑器；`Another program…` 列出找到的其他程序：Photoshop、Krita、GIMP、Paint.NET、Clip Studio Paint，包括在 Steam 上购买的，以及打开 PNG 的默认程序）。当前显示的版本会保存到数据文件夹的 `edits` 文件夹并在那里打开；每次保存都会作为这张图最新的版本回来，之前的版本保留。把图片文件拖到大图上也一样，这也是从另一台电脑使用的方式：`Download it to edit`，再把保存好的文件拖回来。

大图视图操作中的 `Export…` 把图片导出为 PNG、JPEG 或 WebP（`Quality` 60 到 100，或 `Lossless`），需要时缩小到 `Long side` 512 到 8192（从不放大）。`Generation settings` 每次都要选择：`Keep them`，按 A1111 系列的写法保留，或 `Take them off`。可以加上 `Watermark`：用这台电脑上的字体写的一行文字，带描边或阴影，或者一张带 alpha 的图片，保存在数据文件夹的 `marks/` 中；它的位置（九个之一）、大小、边距和不透明度都按图片的短边计算，所以在任何尺寸上看起来都一样。`File names` 可以使用 `{seed}`、`{id}`、`{n}` 和 `{date}`。在 Library 中，`Export the N shown…` 对找到的图片做同样的事，每张取最新版本，最多 2000 张：打包成 `.zip`，或导出到一个文件夹（默认是数据文件夹的 `exports/<date>`）。图库自己的文件只会被读取。

![大图视图中两张草稿并排，同步缩放和移动](docs/images/viewer-compare.jpg)

### 前后对比

从托盘打开的图，会与它的上一版本并排打开：它的草稿、它的精修版本、修图或调色之前的版本。左下角的 `Before` 是该图所有版本的菜单，按生成顺序排列，每项注明由什么生成以及尺寸；当前图由哪个版本而来会被标出，最新版本显示在右侧。

- `Side by side` 把两张图放在两个同步缩放和移动的窗格中。
- `Split` 把它们放在同一位置：线的左边是之前，右边是之后。拖动这条线，或在它获得焦点时用方向键移动（按住 `Shift` 步长更大）。Split 需要两张形状相同的图；扩展过画布的图会并排显示。
- 你的选择会记在浏览器中。

![一张加了文字的图与它的精修版本在一条分割线两侧对比，版本菜单已展开](docs/images/before-after.jpg)

## 精修与细节

选中的图先用放大算法放大，再以图片本身为起点由模型重绘一遍。精修后的图在托盘里取代原来的草稿，并在它旁边打开。

![左边是精修后的图，右边是它加了文字的最新版本](docs/images/finished-compare.jpg)

图片如何精修，在 `Finish` 旁边用一行说明；点击这一行会打开面板，包含放大算法（`Enlarge with`）、`How much larger`、强度和细节。面板里的一切都会自动生效。

- `Enlarge only` 只运行放大算法，不经过模型：几秒钟，图片内容完全不变。细节步骤照常运行。
- 当 Kandinsky ImageSR 2.0 的文件放在扩散模型文件夹中（kandinskylab/Kandinsky-ImageSR-2.0 的 `transformer/diffusion_pytorch_model.safetensors`，7.9 GB，文件名任意），且 FLUX.1 的 VAE（`ae.safetensors`）放在 VAE 文件夹中时，它也会作为放大算法出现。它一步放大 2 倍或 4 倍，并找回细节（绳子、网、木纹）；在 16 GB 显卡上，768 × 512 放大 2 倍需 4 秒，4 倍需 18 秒。
- `Go over it in tiles` 让模型以 1024 px 为一块逐块重绘图片，适合显存不够跑 2× 及以上的显卡。它不会让图变得更好，而且在两块不一致的地方，人物可能只画出半透明的一半。带分区、分区内有 LoRA、开了 HyperTile 或保留了姿势的图会按普通方式精修，页面会说明是哪几张以及原因。默认关闭。
- `Keep the pose`（可以跟随姿势时）让精修再次跟随请求中的姿势参考图和姿势引导，各自带自己的设置和遮罩（行中显示 `· pose kept`）。其他类型的引导以及人物和风格参考图不再使用：它们已经体现在图里了。默认关闭；开启后精修更慢。
- `Finish a folder…` 用这些设置精修引擎所在机器上某个文件夹中的每张图；这些图作为新的一页出现在 Pick 上。文件夹中的文件只读不写。

精修以下文 NyxDiffusion 自己的数值为起点。你在面板里改动的内容会被记住；`As at first` 恢复为这些数值。

一张全身图里，脸或手只占寥寥几个像素，画出来就会模糊。开启 `Details` 后，每张精修后的图会再处理一遍：检测器找出这些位置，每处都用图片的词放大重画再贴回去。这就是 ADetailer 扩展在 A1111 系列页面上做的事；在这里它是精修的一部分，不需要那个扩展。

![图片如何精修：从托盘打开的面板](docs/images/details-steps.jpg)

| 步骤 | 检测器文件名包含 | 置信度 | 最多处理几处 | 强度 |
|---|---|---|---|---|
| parts | `ntd11` | 0.8 | 6 | 0.3 |
| face | `face` | 0.3 | 6 | 0.3 |
| hands | `hand` | 0.5 | 2 | 0.4 |

- 检测器是 YOLO 模型（`.pt`、`.onnx`），通过 `ultralytics` 读取。NyxDiffusion 在模型的 `ultralytics` 文件夹中查找（`ultralytics`、`ultralytics/bbox`、`ultralytics/segm`；按 Stability Matrix 排列时为 `Ultralytics`）。它不会下载任何东西。没有对应文件的步骤会被跳过；完全没有文件时，就没有 `Details` 开关。
- 检测器文件在加载时会执行代码。只把你信任的文件放进这些文件夹。
- 面板中 `Details` 下是各个步骤：每一步都可以关闭，可以设定检测器需要多大的置信度、重画的强度。`As at first` 恢复上表中的数值。设定会被记住并写入配方。
- 每一步看到的都是前面各步处理后的图。找到了什么、做了什么，会随图片一起保存。
- 如果检测器出错，图片保留精修后的样子，任务会说明出了什么问题。
- 用一个 SDXL 大模型试过：远景中的小人物，原本像乱涂的线条、眼睛崩坏的脸变得干净了。对于已经占据画面相当大部分的脸，没有改善，只是脸稍微变了样。精修耗时约为原来的两倍（一张脸加两只手，15 秒对 7 秒）。

## Fix: 人体、文字、任意位置、扩展画布、重画、改图、重新打光、调整、裁切、动态、变形、像素画、上色

选中的图从托盘送到 Fix（托盘中图片上方面板里的 `Fix`，或左侧栏的 `Fix`）。这个工作站有十四个工具，放在图片左侧的工具板中，分为三组：`Mend with a model`（Anatomy、Text、Repaint、Extend）、`Change with a model`（Redraw、Change、Relight、Colour、Face）和 `By hand, no model`（Adjust、Frame、Motion、Warp、Pixel art）。窗口宽度小于 1240 px 时，工具板只显示图标，名字在提示中。工作站栏也会写出当前工具（`Fix › Repaint`）。每个工具的种子和尺寸、撤销和重做、`Keep` 和 `Close` 都在这一栏右侧，位置始终不变。在每个会改动图片的工具里，按住 `Hold to see the picture` 或 `\` 键，就能看到图片原来的样子。

每个工具都会让图片占满可用空间：小图会被放大，最多到原尺寸的四倍；从两倍起像素保持方正清晰（像素画不会被平滑）。画布角落的标签显示图片的实际尺寸和当前显示比例。

| 工具 | 作用 |
|---|---|
| **Anatomy** | [sd-anatomy-fix](https://github.com/KazeKaze93/sd-anatomy-fix) 的编辑器：你标出位置并选择工具（遮罩、骨骼、五指扇形、拆分、借用、眼睛、牙齿、摆好姿势的 3D 手或脚），它先画出草图，再由模型融合进图中，生成多个变体。 |
| **Text** | [sd-text-fix](https://github.com/KazeKaze93/sd-text-fix) 的编辑器：找出衣服、招牌、设备或文字中的文本，你点击某一行并输入它应该是什么，模型把新文字融合进去。 |
| **Repaint** | NyxDiffusion 自带：用画笔涂抹任意位置，写下那里应该是什么，模型只重绘这一处，生成多个变体。这一处之外什么都不变。 |
| **Extend** | NyxDiffusion 自带：在任意一侧扩大图片，模型会按已有内容画出新的边缘。 |
| **Redraw** | NyxDiffusion 自带：用新的词把整张图重画一遍，生成多个变体。 |
| **Change** | 由能读懂图片的编辑模型按文字修改图片（`make it night`、`a denim jacket instead of the sweater`）：FLUX.2 klein、Qwen-Image 2.1、Qwen-Image-Edit 或 FLUX.1 Kontext，生成多个变体。在 16 GB 显卡上，一个变体用时：klein 4B 7–9 秒，klein 9B 11–13 秒，Kontext（fp8）约 35 秒，Qwen-Image-Edit 2511（int8）60–85 秒，后者最能保持图片其余部分不变。 `Other pictures` 可从托盘再加最多两张图片，模型会在旁读取，即文字中的图片 2 和 3（`put her in the room of picture 2`）：klein 和 Kontext 把它们作为更多参考，Qwen-Image-Edit 作为它的第二、第三张图片。每多一张图片都会增加时间：两张时 klein 4B 用了 11 秒，Kontext 65 秒，Qwen-Image-Edit 128 秒。 `Character sheet` 从正面、四分之三侧、侧面和背面画出角色，再用 `Lay the views out as one sheet` 把四个视图并排排成一张新图片：klein 9B 约 35 秒，Qwen-Image-Edit 约 190 秒。 |
| **Relight** | NyxDiffusion 自带：在转盘上设光源（方向、高度、颜色、强度、环境光），不经过模型立即显示在图上，并保存为一个版本。随后 `Finish` 把这道光做得真实可信，给出多个变体：用编辑模型，保留图片只加上光；或用 IC-Light，在这道光下重新画出图片（有自己的阴影和光斑，SD 1.5 的画风）。在 16 GB 显卡上 IC-Light 一个变体约 7 秒。 `Add a light` 可再加最多两个光源，各有自己的方向、颜色和强度（暖色主光加冷色轮廓光）：编辑模型会收到全部光源的描述，klein 9B 用 9–21 秒把人物左侧照成橙色、右侧照成蓝色；IC-Light 只跟随第一个光源，其余几乎看不出。 `Paint light` 可用当前所设光源的颜色在图上手绘光：预览在那里发光，编辑模型会收到手绘光晕的描述（klein 9B，15 秒），IC-Light 以它为起点（可能围绕光重画整个场景）。 使用 IC-Light 的 `fbc` 文件时，则在 `Background` 中从托盘选一张图片：人物被抠出放到那张图上，并按它的光照被照亮（6–9 秒）。 |
| **Adjust** | NyxDiffusion 自带：不经过模型的色彩和色调调整。见 [Adjust](#adjust)。 |
| **Frame** | 裁切、拉直、旋转和翻转，不用模型；`Fit the subject` 把网站需要的比例的裁切框放到人物或脸上。 |
| **Motion** | 从静图做循环短片，不用模型：镜头按深度在图上移动（`Push in`、`Orbit`、`Sway`），整张图不按深度缩放或平移，或者用 `Painted` 只让笔刷涂过的部分动起来，向前流动（水、云、烟）或摇摆（树叶、头发、布料）。任何一种运动都可以加上：`A part that moves`（先抠出，再摇摆、脉动、抖动或旋转）、`Particles`（雪、雨、花瓣、火星或灰尘，在人物前面或后面）、`Light and water`（波纹、焦散、光束、反光、闪粉）以及 `Eyes`：涂过的眼睛由模型重画一次，画成闭眼和看向一旁，每种各选一个变体，视频里不时眨眼、看向一旁。2 到 12 秒，每秒 24 或 30 帧；`Keep` 把它作为 MP4 放进 Video 工作站，图片本身不变。深度由引导的深度读取器算一次并保存。 |
| **Warp** | 在抠出的部分上放图钉：拖动它们手动改姿势，或用多个姿势做循环短片。不用模型。 |
| **Pixel art** | 大像素和少量颜色，像老游戏那样，不用模型：像素大小（1 到 32）、图片自身的颜色（2 到 64 种）、PICO-8 的十六色、Game Boy 的四种绿色或灰度，以及让渐变平滑的抖动。可按图片原大保留，或每块一个像素，用于游戏或精灵编辑器。 |
| **Colour** | 用 DDColor（Apache-2.0）为黑白照片上色：模型在 512 × 512 下猜出皮肤、天空、树叶等颜色，照片按原尺寸保留自身的明暗。`Strength` 从 0（照片原样）到 150%（比模型给出的更鲜艳）；模型只运行一次，强度只做混合。把 Hugging Face 上 piddnad/DDColor-models 的 `ddcolor_modelscope.pth`（通用，0.9 GB）或 `ddcolor_artistic.pth` / `ddcolor_paper_tiny.pth` 放进模型的 `colorization` 文件夹（Stability Matrix：`Colorization`）。在 16 GB 显卡上一张照片在显卡上用 0.06 秒，加上预览约 0.5 秒。 |
| **Face** | 用图片生成视频，让其中的面部像另一段视频里的面部一样动：表情、眼睛、嘴和头部转动（LivePortrait，MIT）。引导视频可以是 Video 工作站的视频，也可以是你自己的（`A film of your own…`：取前一分钟）；一张看着镜头的脸效果最好。`Expressions` 从 25% 到 200%；视频有声音时会一并带上。面部由细化链的人脸检测器找到（ultralytics bbox 文件夹中的 `face_yolov8m.pt`），它也认得手绘的脸。把 Hugging Face 上 Kijai/LivePortrait_safetensors 的六个文件（`.safetensors` 格式的 `appearance_feature_extractor`、`motion_extractor`、`warping_module`、`spade_generator`、`stitching_retargeting_module`，以及 `landmark.onnx`；0.7 GB）放进模型的 `liveportrait` 文件夹（Stability Matrix：`LivePortrait`）。生成的视频放在 Video 工作站的单独一页上。在 16 GB 显卡上，1344 × 1728 图片的一帧约用 0.3 秒、约 7 GB。 |

![Repaint：涂抹的区域、那里应该画什么，以及四个可选变体](docs/images/fix-repaint.jpg)

用 Repaint 时，描述这一处，而不是整张图：写 `red balloon`，而不是 `a girl in a park with a red balloon`。从点击 `Repaint` 起，变体条就显示在图片下方。选一个变体后点 `Keep`；`Ctrl+Z` 撤销一笔，`Ctrl+Enter` 运行。

Repaint 顶部的 `Take it away` 则是去掉涂抹的东西：把那样东西和它的影子涂满，稍微超出边缘。这一处先用周围的内容填上：如果 `big-lama.pt` 放在模型旁边的 `inpaint` 文件夹里（comfyui-inpaint-nodes 也这样放），就用 LaMa，否则用 OpenCV；然后模型轻轻过一遍（强度 0.3）去掉接缝。文字可以不写：写它后面是什么，比如 `wooden floor`。强度为 0 时只保留填充，不用模型。在 SDXL 上试过：桌上的苹果和影子被去掉，木纹保留；在 v-pred 大模型上，强度高于 0.2 时，那一处又画出了一个圆的东西。

同一组工具里的 `Click a thing` 不用画笔就能做出这一处：点一下那样东西，Segment Anything 就把它圈出来；再点一下加上一部分，Alt+点击或右键标出不属于它的地方。需要 transformers 格式的 SAM 或 SAM 2 文件夹（比如 `facebook/sam2.1-hiera-small`，176 MB），放在模型旁边的 `sams` 文件夹里；不会下载任何东西。`Find: Faces / Hands / Bodies` 把检测器找到的所有东西（细化时用的那些）做成这一处。两种方式都能用于重画和去掉东西，画笔也可以在它们做出的这一处上再加。

`Another face` 是 Repaint 的第三种方式（SD 1.5 和 SDXL 大模型），把另一张图片的脸换上：选一张参考卡（查看器里的 `Use as a reference`，或用 `Add…` 加一个文件），标出要换的脸（`Find › Faces`），按 `Put the face on`。卡片上的脸由人脸检测器找到，模型在标出的地方照着它画，用这张图片的画风和光线；文字可以不写（写表情），默认取图片自己文字里的 `1girl` 之类。带过来的更多是眼睛和脸的神态，而不是确切的脸型，所以多做几个变体：四个里可能有一个在手碰到脸的地方出现色块；只框住脸的蒙版效果更好。

查看器的操作里的 `Save without background` 把选中的图片存成背景透明的 PNG。Repaint 里的 `Find: Figure / Background` 把人物或其余所有地方做成这一处，Adjust 里也多了 `Figure` 和 `Background` 两个部分。三者都需要 BiRefNet 文件（比如 Comfy-Org/BiRefNet 的 `birefnet.safetensors`，424 MB）放在模型的 `background_removal` 文件夹里，由核心自己的加载器运行。要在人物后面换新背景，场景描述先写 `no humans, scenery`：在一个动漫大模型上试过，只写 `a sunny beach` 会在她旁边画出新的人。

旁边的 `Put on a mock-up…` 把图片放到墙上的海报、画框、手机屏幕、书的封面或马克杯上，带着它们的透视和光线，并保存为 PNG。图片的中间部分按位置的形状裁切；在马克杯上它会绕着杯身弯曲，越往两侧越窄。这五个模板由应用自己画出；更多模板来自附加组件（见 Add-ons）。

表单里的 `Transparent background` 让图片从一开始就没有背景：LayerDiffuse，只用于 SDXL 大模型。需要 LayerDiffusion/layerdiffusion-v1 的 `layer_xl_transparent_attn.safetensors` 和 `vae_transparent_decoder.safetensors`（共 900 MB），放在模型的 `layer_model` 文件夹里；不会下载任何东西。图片是带 alpha 的 PNG，精修会保留它；修补得到的是不透明的版本。文字里不要写背景：写了 `simple background` 时，两张里有一张人物周围带着粉色的雾。

同一表单里的 `Seamless tile` 生成可以无缝拼接的图片，用于纹理和图案：左边接右边，上边接下边。绘制时，模型和 VAE 把图片的边缘当作彼此相邻（卷积首尾相接）；精修也保持这一点。仅限 SD 1.5 和 SDXL 检查点，不能与 Turbo 同用；不下载任何东西。在文字里要求纹理或图案：场景仍会是场景，只是被裁成可拼接的样子。另一个选项 `360° panorama` 只把左右两边接起来：一张可以环视的图片，宽是高的两倍（SD 1.5 用 1024 × 512，SDXL 用 2048 × 1024）。在这类图片的大图视图里，`Look round in 360°` 把你放到它的中央：拖动环顾，滚轮拉近，Esc 返回。

- 第二支画笔 `Colour` 在重绘前把颜色涂到图上：一笔红色配上 `a bush of red roses`，强度高时会变成玫瑰，强度低时还是一块平涂的色块。会保留最近用过的六种颜色，吸管可以从图中取色。
- `Fit what is around` 在磁盘上有局部重绘 ControlNet 时跟随它，让这一处与周围相协调。`Soft edges` 让重绘的区域柔和地过渡到图中。两者在刷新后都会保留。

用 Extend 时，拖动画框的边，或以 8 为步长设定每一边，或者选择一个比例（1:1 到 9:16），让图片居中。词描述的是扩大后的整个画面；留空时使用图片本身的词。每一边最多扩展 1024 像素，且不超过图片短边的一半，结果最大 4096；这些限制不允许的比例会变灰并说明原因。变体比原图大；`Keep` 之后各边恢复为 0。`Fit what is around` 与 Repaint 的是同一个开关。

用 Redraw 时，`What the picture should show` 一开始是图片本身的词：改变光线、颜色或场景。`Strength` 即强度：约 0.4 保留原图，只换光线和颜色；约 0.75 按词重新画出场景。`Variants` 决定有几个变体可选。Redraw 不抽卡：词中的 `{sg:…}` 标记会被拒绝。图片的分区、参考图和引导不使用；它的采样选项和大模型混合照常保留。

![人体工具](docs/images/fix-anatomy.jpg)

![文字工具：选中一行说明文字并重新输入](docs/images/fix-text.jpg)

前两个工具在各自的仓库中有完整说明。

`Keep` 把结果放进托盘，取代它所来自的那张图；草稿页上的原图保持不变。每个保存的版本都记录了它来自哪个版本，大图视图中的“之前”显示的就是这个。`Esc` 返回 Pick；在 Adjust 中例外，那里只会收起取色器。

NyxDiffusion 在自己的地址下带有这些工具的副本。不需要安装原版，也不会影响已安装的原版：各自保留自己的设置。文字工具的检测模型保存在 `Engine/textfix`：首次启动时可以从装有 sd-text-fix 的 ComfyUI 复制，也可以用工具自己的按钮下载。

## Adjust

![Adjust：图上套用了 Warm dusk 预设，分割线两侧对比前后，右侧是设置](docs/images/adjust.jpg)

Adjust 不经过模型来调色：工作时在缩小的副本上计算预览，`Keep` 生成全尺寸的新版本。对于加了文字的图，它在文字下层工作：`Keep` 之后打开 Letter，文字还在，再点一次 `Keep` 就会放回去。

| 分组 | 内容 |
|---|---|
| **Tone** | 所有通道或红、绿、蓝单独的色阶，带 `Auto`；每个通道一条曲线（点击添加点，拖动移动，双击删除）；`Haze`，低于 0 去雾，高于 0 加雾 |
| **Colour** | 白平衡（`Temperature`、`Tint`，以及根据图片设定它们的 `Pick something grey`）、`Saturation`、`Vibrance`；八种颜色各自的色相、饱和度和明度，以及 `Pick a colour in the picture`；阴影和高光的分离色调；以 `.cube` 文件导入的 LUT 及其强度；`Colours like a picture`，把另一张在制作中的图片或文件的颜色（Lab 中的均值和分布）搬过来，带 `Its colour` 和 `Its light`；数值保存在步骤里，所以用它做的 look 可以用在任何图片上；`Gradient map`，把图片的色调映射为从暗到亮的两到五种颜色，带现成的渐变（`Sepia`、`Cyanotype`、`Teal and orange` 等）和 `Reverse` |
| **Detail** | 锐化（`Edges only` 防止皮肤和天空变得粗糙）、`Fine detail`（更多纹理，或在保留线条的同时让皮肤更平滑）、清晰度、降噪、JPEG 去噪 |
| **Light** | 暗角、泛光、从图上拖动的某一点发出的光晕，以及 `Depth of field`：焦点后面的东西像镜头那样被虚化，带 `Sharp zone`、点击设定的 `Set the focus`，以及 `Blur in front of the focus too`；远近由引导的深度读取器判断（每张图算一次并保存），没有它时用在图上画出的 `By a gradient` |
| **Texture** | `Line art`，把图片变成白底黑线（细节、线宽 1 到 5 px、清除杂点，以及最多三种网点色调），用于涂色页或漫画页；`Halftone`，用黑墨做成网点般的点或线，或用四种印刷色，可设网格大小和角度；跟随图片自身种子的颗粒；色差 |

每个分组都可以用眼睛图标暂时隐藏，也可以重置。每次 `Keep` 都会抖动到 8 位，平滑的天空不会出现色带。

- **局部。** `Add a part` 把调整限制在图片的一部分：`Brush`（涂抹，`B` 画笔，`E` 橡皮擦，`[` `]` 大小，`M` 显示遮罩）、`Gradient`（在图上拖动：起点处完全生效，终点处不生效）、`By brightness` 或 `By depth`。
- **预设。** `Save as a look…` 以一个名字保存设置；面板顶部的 `Look` 套用其中一个。预设的菜单可以重命名或删除它（可撤销），并把它套用到 `on every picture in work…`（每张图得到一个新版本，可撤销）或 `on a folder…`：引擎所在机器上某个文件夹中的每张图作为新的一页导入 Pick，并得到套用了预设的新版本。画笔绘制的局部永远不会进入预设：它们的遮罩只属于一张图。
- **前后对比。** 图片下方的 `Whole` 或 `Split`（`S`）：Split 在一条分割线两侧显示，左边是原来的样子，右边是你的调整，取色器和局部在线两侧都能用。按住 `Hold to see the picture` 或 `\` 可以看到不带调整的原图。

## Letter

![Letter：精修后的图上放置了一个旁白和一个拟声词](docs/images/letter.jpg)

选中的图从托盘送到 Letter（托盘中图片上方面板里的 `Letter`，或左侧栏的 `Letter`）。这个工作站就是 [sd-comic-lettering](https://github.com/KazeKaze93/sd-comic-lettering) 的编辑器：对话气泡、旁白框、拟声词、符号和手绘区域，全部不经过模型直接画在图上。它的仓库中有完整说明。

- 离开输入框或按 `Ctrl+Enter` 时，文字就会排上去。
- 工作站栏的 `Keep` 把加了文字的图放进托盘，取代它所来自的那张图。一旦写了任何文字，它就会变为可用。
- 加文字总是从该图最新的、没有文字的版本开始，所以再次保存会替换原来的文字，而不是叠在上面写。加文字后又调过色的图，也会用同样的方式找回它的文字。
- 写了什么、放在哪里，会按图片保存在浏览器中，最多保留最近 40 张：回到这张图时一切都还在，刷新页面后也一样。之后尺寸变了的图（加文字后又做了精修）会找回文字，但不会找回位置。
- `Esc` 返回 Pick；其他按键是编辑器自己的（`V` `B` `P` `E` 切换工具，`F` 画框，按住 `C` 对比）。

### 漫画页

Letter 自己那一行左侧的 `Comic page` 用多张图拼成一页；`Picture` 返回托盘中的那张图。托盘菜单 `With these` 里的 `Make a comic page…` 也能打开它。这一页就是编辑器的 Comic page 模式：尺寸、页边距和格间距，手动切分的一到四格布局，每张图在自己的格子里移动和缩放，然后是对话气泡、旁白框、画外音、叙述者框和表单卡片，并能自动避开必须留空的区域进行排版（`G` 格子，`O` 画外音，`K` 卡片）。

- Images 下的 `In work` 列出托盘中的图，每张都是最新的无文字版本：点击放进一个格子，或把它拖到格子上。`Add files…` 从磁盘添加只用于这一页的图片。
- `Keep` 把这一页作为一张新图放进托盘，并写入数据文件夹的 `letter/comic-pages/<project>/page_NN.png`，同时保存再次打开它所需的一切；组成它的那些图保持不变。项目和页码在 Page 下设置。
- `Pages saved with Keep` 列出这些页面。托盘中保存的页面在面板里有 `Open the page`，可以在 Letter 中再次打开。
- `Import spec` 按 sd-comic-lettering 的说明，根据文件夹中的文本规格搭建一页；只能在运行引擎的机器上使用。
- 工作时页面会保存在浏览器中，刷新页面后还在。

没有从 sd-comic-lettering 搬过来的：自动给每张新图加文字、它保存到 web UI 输出文件夹的功能，以及它的 ComfyUI 节点。

文字工具和 Letter 工作站的字体：`fonts/bundled/` 中的字体随 NyxDiffusion 提供；你自己的 `.ttf`、`.otf` 或 `.ttc` 文件放进 `fonts/`，或在 Settings › `Fonts` 中获取 Google 字体。

## Video

Video 工作站用 ComfyUI 核心中的视频模型，由文字或一张起始图片生成短视频，做法与 ComfyUI 为该模型提供的官方模板相同。它始终在左侧栏中：Motion 和 Warp 不用模型做出的视频也会放到这里；磁盘上没有视频模型时，它自己不生成视频。

| 系列 | 模型 | 旁边需要 | 生成 |
|---|---|---|---|
| MiniMax H3 | `diffusion_models` 中的 `minimax_h3_...` | 文本编码器 `qwen3vl_32b_minimax...`；VAE `minimax_h3_video_vae...` 和 `minimax_h3_audio_vae...` | 带声音；可指定首帧和尾帧；20 步，用 turbo LoRA 时 8 步（文件名含 `minimax_h3` 和 `turbo`，放在 `loras` 或 `diffusion_models`） |
| Wan 2.1 文生视频（1.3B、14B） | `diffusion_models` 中的 `wan2.1_t2v_...` | `umt5_xxl...`；`wan_2.1_vae` | 仅由文字生成；每秒 16 帧；30 步，CFG 6 |
| Wan 2.1 图生视频（14B，480p 或 720p） | `diffusion_models` 中的 `wan2.1_i2v_...` | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 由首帧图片生成；每秒 16 帧；20 步，CFG 5，配合 lightx2v 的 i2v LoRA（文件名含 `lightx2v` 和 `i2v`）为 6 步、CFG 1；带 `Voice` 的用法见下文 |
| Wan 2.1 FLF2V（14B，720p） | `diffusion_models` 中的 `wan2.1_flf2v_...` | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 从首帧图片到尾帧图片，也可经过关键帧；每秒 16 帧；20 步，CFG 3 |
| Wan Animate 2（14B，蒸馏版） | `diffusion_models` 中元数据写明 `animate2` 的 Wan 2.1 图生视频文件 | `umt5_xxl...`；`wan_2.1_vae`；`clip_vision` 中的 `clip_vision_h` | 让图片里的角色照着Video 工作站中一段视频里的人那样动（`Motion from`），包括脸和手；帧率与那段视频相同，不超过它的长度，保留它的声音；10 步，CFG 1 |
| Wan 2.2 5B | `diffusion_models` 中的 `wan2.2_ti2v_5B...` | `umt5_xxl...`；`wan2.2_vae` | 由文字或首帧图片生成；每秒 24 帧；20 步，CFG 5 |
| Wan 2.2 S2V（14B） | `diffusion_models` 中的 `wan2.2_s2v_14B_...` | `umt5_xxl...`；`wan_2.1_vae`；`audio_encoders` 中的 `wav2vec2_large_english` | 由声音带动图片（必须选 `Voice`）；每秒 16 帧，视频与声音等长，每段 77 帧；20 步，CFG 6，配合 lightx2v 的 Wan 2.2 t2v LoRA（文件名含 `lightx2v`、`t2v` 和 `high_noise`）为 4 步、CFG 1 |
| LTX-Video 0.9.x | `checkpoints` 中的 `ltx-video-2b-...`，VAE 在文件内 | `t5xxl...` | 由文字或首帧图片生成；每秒 24 帧；30 步，CFG 3 |

- 系列由文件头判断，而不是文件名；旁边的文件按名称中的片段查找。不会下载任何东西。
- 表单：画面内容（场景、什么在动、镜头，H3 还包括声音）、起始图片，以及 H3 和 FLF2V 的结尾图片（从工作中的图片里选）、Animate 2 取动作的视频（`Motion from`）、尺寸、1 到 15 秒的时长（向上取整到模型接受的帧数）、视频数量、种子，以及磁盘上有快速 LoRA 时的 `Fast drafts`。用 MiniMax H3 和 FLF2V 时，从一张图片开始、在一张图片结束的视频还可以再经过最多四张图片（`Add a picture to pass through`）：从每张到下一张各生成一段，种子相同，再在视频编辑器里把这些段连起来。
- 视频有自己的视频组，最新的在前；指针停在视频上时无声播放。Pick、托盘和 Library 中没有视频。保留最新的 12 组视频，与图片组分开计算。
- 播放器带声音播放视频，并可逐帧前后移动。`Finish` 用同一种子和全部步数、不用快速 LoRA 重新生成视频，并放在草稿旁边（用 `Draft` 和 `Finished` 切换）。`Take this frame to Fix` 把当前帧做成单独的图片，选中并在 Fix 中打开。`Save the file` 保存 `.mp4`，`Save as GIF` 保存无声的循环 GIF，长边最多 480 像素，`Save as WebM` 保存带 Opus 声音的 VP9，体积更小，适合网页。
- `Carry on from its end` 从最后一帧开始做一段新视频，任何能从图片开始的模型都可以；`Join with the films it carries on` 把这一串连成一段视频。
- `Make a loop` 在旁边做一段能无缝循环播放的视频：`Blend` 把结尾融进开头（0.2 到 2 秒），`Find the best end` 先在最后几帧最像开头几帧的地方截断；`Back and forth` 先正放再倒放。
- `Save as a wallpaper` 保存一个给 Wallpaper Engine 用的 `.zip`：一个文件夹，包含视频、它的 `project.json` 和一段循环预览。`Save as a scene wallpaper` 把视频第一帧按深度切成随鼠标移动的图层。解压到 Wallpaper Engine 的 `projects\myprojects` 文件夹后，两者都会出现在壁纸中。
- `Enlarge the film`（×1.5 到 ×4，最长边不超过 3840）按 ComfyUI 自带的 blueprint 运行 SeedVR2 3B 或 7B，保留声音：旁边生成一段新视频。SeedVR2 文件放在 `diffusion_models`，由文件头识别；它的 VAE（文件名含 `seedvr2`）放在 `vae`。
- `Edit films` 打开视频编辑器，不用模型：工作站的视频排在一条时间线上（最多 50 段），每段可以裁剪（`From`、`Until`）、加速或减速、移动，与下一段之间直接切换或交叉淡化，最长 2 秒；音乐取自 Audio 工作站的声音，可调音量并在结尾淡出，视频原声可保留或去掉；最多 10 条字幕，每条最多 3 行，在一段时间内显示于顶部、中间或底部；画面比例（`16:9 wide`、`1:1 square`、`9:16 Shorts, Reels`），裁切填满或加黑边。`Make the film` 把结果保存为工作站的一段新视频；可存为 MP4（H.264，AAC 声音）、WebM 或 GIF。
- `Voice` 配合 Wan 2.1 图生视频（14B），让图片说出或唱出 Audio 中的声音或视频的声音：InfiniteTalk（`model_patches` 中的 `wan2.1_infiniteTalk_single`，`audio_encoders` 中的 `wav2vec2` 编码器）带动嘴唇、脸和身体，每秒 25 帧，视频与声音一样长。`Second voice` 让图中两个人依次说话：第一个人在 `Who speaks first` 选定的那一半，第二个人在另一半；需要旁边有 `wan2.1_infiniteTalk_multi`，视频与两个声音加起来一样长。视频声音无法写入的采样率会转为 48 kHz。`A voice from a file…` 可以用你自己的声音文件作为声音。在 16 GB 显卡上，两人对话的八秒视频用了 8 分钟。使用 Wan 2.2 S2V 及其快速 LoRA，640×640 下 3 秒用了 83 秒，7.5 秒用了 135 秒。
- 播放器中的 `Make it smoother` 用 RIFE 或 FILM 在视频的帧之间补帧（×2、×3 或 ×4），做法与 ComfyUI 自带的 blueprint 相同：旁边生成一段新视频，时长不变，帧率提高同样倍数，保留声音。`Slow motion` 保持帧率，让视频变长同样倍数，没有声音。模型放在 `frame_interpolation`（Stability Matrix 中为 `FrameInterpolation`），例如 Hugging Face 上 Comfy-Org 的 `rife_v4.26` 和 `film_net_fp16`；输出最多 1500 帧。在 16 GB 显卡上，两秒视频用 RIFE 约 3 秒、用 FILM 约 6 秒；六秒视频补成四倍帧，用 FILM 需 19 秒。
- 工作中图片上的 `Animate` 会打开 Video，并以这张图片作为开头。
- 在 16 GB 显卡上以 864×480 实测：带声音的 MiniMax H3（两段 3 秒草稿约 70 秒，然后完成其中一段）；Wan 2.1 1.3B，2 秒用时 67 秒；Wan 2.2 5B，2 秒用时 37 秒；LTX-Video 2B，3 秒用时 21 秒；Wan 2.2 和 LTX-Video 以另一段视频的一帧为起点生成。

## Audio

Audio 工作站用 ComfyUI 核心中的音频模型，由文字生成声音和歌曲，做法与 ComfyUI 为该模型提供的官方模板相同。磁盘上有音频模型时，它会出现在左侧栏中。

| 系列 | 模型 | 旁边需要 | 生成 |
|---|---|---|---|
| Stable Audio Open 1.0 | `checkpoints` 中的 `stable-audio-open-1.0`，VAE 在文件内 | `text_encoders` 中的 `t5-base` | 由文字生成声音和音乐，1 到 47 秒；50 步，CFG 5 |
| ACE-Step 1.5 | `diffusion_models` 中的 `acestep_v1.5_...` | `text_encoders` 中的 `qwen_0.6b_ace15` 和 `qwen_1.7b_ace15`（或 `_4b_`）；`vae` 中的 `ace_1.5_vae` | 带歌词或纯音乐的歌曲，10 到 240 秒；速度、调性、拍号和语言；8 步 |
| ACE Music V1 Flash | `checkpoints` 中的 `ace_music_v1_flash_...`，文本编码器和 VAE 在其中 | 无 | 带歌词或纯音乐的歌曲，最长 10 分钟，48 kHz 立体声；模型根据风格描述自行决定速度、调性和语言（可在描述中写明），先写乐谱再生成音乐；长度是上限，歌曲可能提前结束；15 步 |

- 表单：声音应该是什么样、歌词（留空为纯音乐）、长度、数量、种子；ACE-Step 还有速度、调性、拍号和语言。
- 声音按行列出，带播放器和波形图，最新的在上；`Save the file` 保存 `.flac`。保留最新的 12 页声音，与图片和视频分开。
- `Add a sound file` 导入你自己的声音：应用的 ffmpeg 能读的任何文件（一首歌、手机录的语音、视频的声音），最大 256 MB，保存为 `.flac`，在单独的一页上带波形图。
- 在 Video 工作站的播放器里，`Use this sound` 把声音放到视频下：旁边会出现一段新视频，声音在视频结束处截断。
- 在 16 GB 显卡上实测：Stable Audio，10 秒雨声用时 10 秒；ACE-Step 1.5，40 秒的歌曲用时 13 秒；ACE Music V1 Flash，40 秒的歌曲用时 34 秒，30 秒的纯音乐用时 14 秒。

## 3D

3D 工作站由工作中的一张图片生成物体的模型，做法与 ComfyUI 为该模型提供的官方模板相同，并在可旋转的查看器中显示。磁盘上有 3D 模型时，它会出现在左侧栏中。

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

## Compare: 带坐标轴的草稿页

![带坐标轴的草稿页：横向三种帽子加一列不添加，纵向三种表情，同一个种子](docs/images/compare.jpg)

这种草稿页上的每张图种子相同、设置相同，彼此之间只差在一条或两条命名坐标轴上的位置。

| 坐标轴 | 取值 |
|---|---|
| 添加到提示词的文本 | 每行一段。只有 `-` 的行什么都不添加：它是用来和其他图对比的基准图 |
| 某个分类中选中的卡片 | 在 Compose 上选中的这个分类的卡片，每次只用一张，而不是全部一起用。其他分类的卡片在每张图里都有 |
| 依次去掉每张卡片 | 先是带全部卡片的请求，然后依次去掉每一张：看每张卡片带来了什么，哪张没有作用 |
| 同一角色的表情 | 每行一种表情，初始列表有十二种：每种都会连同画出它的词一起加入文字（`happy` 带来 `happy, smiling`），其他行按原样加入。同一种子下，适合视觉小说或贴纸用的图表 |
| CFG、Steps、Sampler | 每行一个值 |
| LoRA 权重 | 请求中的一个 LoRA 取多个权重，范围 −2 到 3 |
| LoRA 块 | LoRA 作用于整个模型、去掉画风、只取画风，或其他块权重 |
| 采样选项 | 一个选项的某项设置取多个值，或多个选项并列 |

请求就是 Compose 和 Pick 上的那个请求。每条轴最多 12 个值，每页最多 36 张图。草稿页以表格显示，第一条轴横向，第二条轴纵向；可以像在 Pick 上一样直接在表格里选中、淘汰图片或以大图打开，大图视图中的 `C` 会把一张固定在旁边，与下一张同步缩放。同一页也会作为普通草稿页出现在 Pick 上。

草稿页标题右侧的 `Tiles` 有两种尺寸。`Whole sheet` 把磁贴缩小到能一次看到所有行和列；`Large` 让磁贴在列宽允许的范围内尽量大，滚动时列标题和行标题始终可见。

## 配方

![Recipes：左边是表单当前的请求，右边是已保存的配方](docs/images/recipes.jpg)

配方是存为一个文件的工作方式：你的词、卡片、模型和设置、LoRA、采样选项、第二个模型、分区、所跟随的引导和参考卡片（按名称，不含图片）、选中的图如何精修，以及（如果需要）Compare 的坐标轴。

- **Save** 保存表单当前的请求，附上名称和备注。也可以在大图视图中打开草稿页里的一张图，点击 `Save as a recipe`：这会保存这张图的制作方式，包括它的种子。
- **Use** 填好表单并转到 Pick。它本身不会生成任何东西。之后做出的草稿页会记住这个配方，它的卡片上显示用它做出的最新四张图片，选中的排在前面（淘汰的从不显示）；点击以大图打开。以前用过的配方要再用一次才会有图片。
- **Download** 把配方导出为 `.nyxd.json` 文件，方便交给别人。**Open a recipe file**，或把文件拖到页面上，即可导入。
- 卡片会完整写入文件，所以对方没有你的卡包也能用配方：对方没有的卡片，或对方那里内容不同的卡片，会直接写进提示词。对方没有的模型、采样器或放大算法，会换成对方自己的。对方没有的引导和参考卡片会被跳过，页面会列出它们的名称。按 A1111 系列方式命名的采样器或调度器，会以引擎的名字接收（`Euler a` 即 `euler_ancestral`），前提是名称对照表里有这一对；见“统计”。页面每次都会说明替换或改名了什么。
- 配方文件是普通 JSON，只作为描述读取：导入时，配方中不该有的内容都会被丢弃。

在同一台机器上，带种子的配方会再次生成同一张图。（引擎启动后的第一张图，可能与之后同一请求生成的图有极细微的差别；这是引擎在预热，与是否用配方无关。）

## 统计

![Statistics：每张卡片和每个设置值被使用和被选中的次数](docs/images/statistics.jpg)

`Statistics` 统计草稿页上所有图片中，每张卡片和每个设置值被使用了多少次，以及之后这些图被选中或淘汰了多少次。使用了四次以上却从未被选中的卡片会列在顶部。从外部导入的图不计入，精修或修图也不算第二次选择。每个模型被使用和被选中的次数显示在 [模型](#模型) 架上它的磁贴上。

统计的设置包括大模型、采样器、调度器、步数、CFG 和尺寸。某项设置在各页中有不止一个值时，会像 Cards 一样有自己的表格；只有一个值的设置列在一个框里。大模型按文件计数。在 ComfyUI 和 A1111 系列中名字不同的采样器或调度器，按 A1111 系列的名字计数（`euler_ancestral` 计入 `Euler a`），前提是数据文件夹中有以前的 A1111 系列扩展按自己的列表写下的名称对照表（`names.json`）；对照表中没有的名字按原样计数。

最后的 `On disk` 在 [文件存放位置](#文件存放位置) 中说明。

## Civitai

左侧栏中的 `Civitai` 是用来查找模型和发帖的工作站。

- **搜索**：关键词，或粘贴一个 Civitai 链接；`Kind`（大模型、LoRA、嵌入等）、`Made for`（底模）、`Sort` 和 `Period`。成人模型，以及被 Civitai 标为成人内容的示例图，在打开 `Adult models` 之前都会隐藏。
- **模型页面**：它的版本、文件、触发词和示例图。注明了生成方式的示例图有 `Use these settings`，会打开填好请求的 Compose。
- **下载**会存入模型中存放大模型、LoRA 和嵌入的文件夹，需要时可加 `Subfolder`：一次一个，按顺序进行，显示进度。未通过 Civitai 扫描的文件会被标出。
- **你在 Civitai 上的模型**：`Look for newer versions…` 只在你点击时，把你模型文件的哈希发送给 Civitai，并列出有新版本的模型。
- **发帖**：托盘菜单 `With these` 里的 `Post a draft to Civitai…` 把托盘中的图作为草稿帖发到 Civitai。正式发布仍在 Civitai 自己的网站上完成。
- **密钥**：搜索不需要密钥；部分下载和所有草稿帖需要。在页面上粘贴一次即可，或在启动应用的环境中设置 `CIVITAI_API_KEY`，它优先于页面上保存的密钥。
- **Hugging Face**：顶部的 `Source` 把工作站切换到 Hugging Face。按文字或 `owner/name` 搜索，带筛选（`Text to image` 等）和排序（`Trending`、`Most downloaded`、`Most liked`、`Newest`）；列出模型的文件，每个文件都经过同样的下载队列，存入 `Where it goes` 中选择的文件夹（大模型、LoRA、嵌入、扩散模型、文本编码器、VAE），用 sha256 校验，小文件按大小校验。分成多个文件的模型不能下载。搜索和大多数下载不需要令牌；受限（gated）模型需要一个已在其页面获准访问的账号的只读令牌，在页面上粘贴一次或设置为 `HF_TOKEN`，后者优先。使用模型前请在它的页面上查看许可证。

## Merge

左侧栏中的 `Merge` 把多个 checkpoint 合成一个。

- **Mix checkpoints**：`Weighted sum`（第一个的一部分加第二个的一部分）或 `Add difference`（第二个相对第三个学到的东西，加到第一个上），带比例。`By blocks` 让模型每个部分有自己的比例：`Base`、`In`、`Middle`、`Out`，或 `Each block…`（SD 1.5 为 IN00–OUT11，SDXL 为 IN00–OUT08），并有 `The second's look, the first's composition` 等预设。`Share of the second's text encoder` 混合文本编码器；0 保留第一个的。`LoRAs baked in` 把 LoRA 永久写入结果；不选第二个 checkpoint 时，只把 LoRA 烘焙进第一个。
- **Try on a sheet** 用 Compose 上的请求在这个合并上出一张表，不写任何文件；图片记住这个合并，精修时也用它。
- **Save** 把 checkpoint 写到第一个 checkpoint 所在文件夹里的 `NyxDiffusion` 子文件夹，旁边有一个说明做法的 `.json`（文件头里也有 `sd_merge_recipe`）。同名文件永远不会被覆盖。
- **Take a LoRA out**：训练后的 checkpoint 与其原始 checkpoint 的差，存为你选择的秩（4–256）的 LoRA，写到旁边 LoRA 文件夹的 `NyxDiffusion` 子文件夹。键名是 A1111 一族的，所以在那里和 ComfyUI 中都能用。

两种不同类型的 checkpoint（SD 1.5 与 SDXL）不会合并：加载前就会说明。分部件加载的模型（Anima、FLUX.2 Klein、Z-Image）暂不支持合并。

## 设置

左侧栏底部的 `Settings` 打开时位于 `Look`：页面的语言和主题（[主题](#主题)、[语言](#语言)）。`Stations` 选择左侧栏显示哪些工作站及其顺序：Compose 可以隐藏，Pick 和 Fix 始终保留，Compose › Pick › Fix 这条路径保持顺序；路径旁的工作站和存放内容的地方各自在组内移动。`Open on` 选择页面打开时的工作站，或上次离开时的那个。`Fix tools` 对 Fix 的工具做同样的事：工具只能在自己的组内移动，隐藏的工具不会出现，Fix 打开第一个显示的工具。以前做的布局会让每个工具留在它的组里。`Request form` 对 Pick 和 Compose 上请求表单的字段做同样的事（文字始终在最前，检查点始终保留），并把数值和列表排成两列或一列。隐藏的字段保留其值，图板仍按它生成：如果它会改变图片且 Pick 上别处没有显示（反向提示词、一次多张、半程显示、Turbo、More like this 的差异程度），设置行会显示 `1 hidden setting in use`，点击即打开包含它们的表单，表单本身也可以重新显示它们。`Compose panel` 和 `Fix panel` 对 Compose 右侧栏的区块（已选卡片始终在最前）和 Fix 中 Anatomy 面板的分区做同样的事：隐藏的部分保留其内容，Compose 会提示正在使用的隐藏区块，两处都可以重新显示隐藏的部分。每次更改立即生效。

`Setups` 以名称保存布局，以便再次使用，并可导出为 `.nyxd-setup.json` 文件；`Open a setup file` 或把布局文件拖到页面任意位置即可导入，扩展包也可以在其 `setups/` 文件夹中带来布局。`Back to the usual layout` 让一切回到默认位置。当前使用的布局是数据文件夹中的 `setup.json`；没有这个文件时页面保持原样。旧版 NyxDiffusion 制作的布局仍然可用：之后新增的部分显示在默认位置，之后移除的部分会被忽略。

`Tag suggestions` 说明输入时提示的标签来自哪里：打标器自己的列表，以及 `tags` 文件夹中的每个 tagcomplete `.csv`。`Fetch from Danbooru` 把 Danbooru 最常用的标签及其别名写入那里的 `danbooru.csv`：100 000、50 000 或 20 000 个标签，按 Danbooru 的要求大约每秒一页，所以需要几分钟；`Stop` 或失败时旧列表保持不变。`Fonts` 列出 Fontsource 列表中的 Google 字体，可按名称、类别和文字系统查找；`Fetch` 把整个字体家族连同许可证放进数据文件夹的 `fonts/`，Letter 和文字工具就能用它绘制。`Sounds` 见 [声音](#声音)。`Updates` 只在桌面应用中，见 [安装](#安装)。

## 主题

所有工作站使用同一套控件：同一种下拉列表（从不使用浏览器自带的）、同一种滑块、同一种不可用按钮的样式（鼠标指向时仍会说明原因），以及同一种空状态：暂时没有内容的工作站会用一个标题和一句话说明，并给出下一步（空的 Library 会带你去 Pick）。Library 的筛选都是同一种按钮：正在使用的筛选会变蓝并带一个 `×` 用来清除，长列表可以搜索，日期在应用自己的日历里选（第一次点击是开始，第二次是结束；底部有 `Today`、`This week`、`This month`、`All time`）。

Settings › `Look` 中的 `Theme` 用来选择页面主题：`Like the system`（跟随 Windows、macOS 或浏览器的深色/浅色，并随之变化）、`Dark`（默认）或 `Light`，以及其他人制作的主题。选择保存在浏览器中，各个站点（包括 Letter 和 Fix）都会跟随。

Settings › `Look` 中的 `Motion` 决定页面有多少动效：`Like the system`（跟随系统的减少动态效果设置）、`Less`（短暂动效，不会有自行运动的部分）或 `None`。选择保存在浏览器里。应用自己的页面（设置、启动引擎、出错）会沿用页面上次的主题和动效。

设置 › `Look` 中的 `The start` 选择应用如何显示引擎启动，从下次启动起生效：`Steps in a list`（默认：完成的步骤带勾和用时，当前步骤有自己的进度条）、`A ring round the sign`（标志外的圆环逐渐填满，下方是当前步骤名）或 `A path of parts`（一排分段，每段一步）。步骤是引擎自己的（唤醒显卡、查找模型、加载工具、打开页面），安装时先显示安装的步骤。`Along the line` 在进度条上放一个带柔和拖尾的火花（`A spark`，默认）或什么都不放（`Nothing`）。步骤进度未知时光点来回移动；动画为 `Less` 时静止不动。

自己的主题是数据文件夹 `themes/` 中的一个 `.json` 文件（Settings › `Look` 会显示位置），或者放在已启用附加组件的 `themes/` 文件夹中：`{"name": "Forest", "base": "dark", "tokens": {"background": "#0f1a14", "card": "#15241b", "primary": "#4ade80", "primary-foreground": "#052e16"}}`。`base` 是它所基于的内置主题；`tokens` 修改页面的部分颜色，每个值可以是十六进制颜色，或页面自己的写法（`142 69% 58%`：色相、饱和度、亮度）。名称取自 `ui/src/index.css`，去掉 `--`：`background`、`foreground`、`card`、`popover`、`primary`、`primary-foreground`、`secondary`、`muted`、`muted-foreground`、`accent`、`border`、`input`、`ring`、`destructive`、`warning`、`chosen`、`found`、`mask`、`region-1` 到 `region-4`、`cat-0` 到 `cat-29`、表面 `rail`、`sunken`、`raised`、`selected`、状态 `success`、`disabled`、`progress` 等。文件中的其他内容都会被忽略：主题设置颜色，也可以带来声音。磁盘上修改过的文件会在下次打开列表时重新读取。

主题可以为页面的声音带来自己的文件：`"sounds": {"done": "chime.ogg", "failed": "low.wav", "pick": "tick.mp3", "keep": "pop.flac"}`，每个都是主题文件旁边的文件（`.wav`、`.ogg`、`.mp3` 或 `.flac`，不超过 2 MB）；主题没有带来的声音使用应用自己的声音。

## 声音

Settings 中的 `Sounds`：任务完成或失败、选中图片或保存内容时播放简短轻柔的声音。在打开 `Play sounds` 之前它们是关闭的；音量和开关保存在浏览器中，每个声音都可以在那里试听。应用自带的声音由 `ui/scripts/sounds.py` 用简单的音调生成。

## 语言

Settings › `Look` 中它旁边的 `Language` 用来选择页面语言：English、Русский、简体中文，以及其他人制作的翻译。页面会用所选语言重新绘制，选择保存在浏览器中。服务器说的话（错误、任务和工具的提示、设置的说明）也会使用该语言，桌面应用的托盘菜单、退出确认和设置页面同样如此。翻译中没有的文本保持英文，服务器由片段拼成的句子也保持英文。

自己的翻译是数据文件夹 `locales/` 中的一个 `.json` 文件（Settings › `Look` 会显示位置），或者放在已启用附加组件的 `locales/` 文件夹中：`{"code": "de", "name": "Deutsch", "strings": {"Save": "Speichern", "{0} {0|picture|pictures}": "{0} {0|Bild|Bilder}"}}`。每个键是页面英文原文，值是该语言的同一文本；`{0}`、`{1}` 是稍后填入的值，可以调换位置；`{0|单数形式|其他形式}` 是随数字 `{0}` 变化的词，按语言的复数类别依次给出（中文只需一种形式）。与内置语言代码相同的文件会修改或补充它的文本。包含页面全部文本的模板是 `nyxdiffusion/locales/template.json`。

## 附加组件

左侧栏中的 `Add-ons` 列出其他人为 NyxDiffusion 制作的内容：卡片包、LUT、字体、调色方案、配方、采样选项、调整步骤、修复工具、样机模板、页面布局（[设置](#设置)）、主题（[主题](#主题)）和翻译（[语言](#语言)）。`Open an add-on .zip` 接受一个压缩包：先检查（只允许数据文件，不允许链接，不能超出自己的文件夹），并在加入前显示内容。每个附加组件都可以在不重启的情况下开关，或彻底删除。以代码写成的采样选项和附加组件带来的每个调整步骤都以 NyxDiffusion 自身的权限运行，因此会先请求信任，代码改变时会再次询问。调整步骤是附加组件 `adjust/` 文件夹中的一个 `.json` 和旁边的 `.py`，清单中需有 `"permissions": ["code"]`：`{"name": "posterise", "label": "Posterise", "code": "posterise.py", "description": "Fewer tones.", "settings": {"levels": {"default": 0, "min": 0, "max": 16}, "mono": {"default": false}, "mode": {"default": "even", "choices": ["even", "soft"]}}}`；`.py` 中的 `def apply(image, settings, ctx)` 接收并返回同样大小、0 到 1 的浮点 RGB 图片（`ctx`：`seed`，`full` 为图片的完整尺寸，`scale` 为所处理副本的比例）。步骤在默认值下不做任何改变。它出现在 Fix › Adjust 的 From add-ons 中，在 Adjust 自身的所有步骤之后应用——预览、Keep、调色方案和 Put on every picture 中都是如此——并需要引擎在运行；附加组件被关闭时，调色方案保留其余步骤。修复工具是 `fix/` 中的一个 `.json` 及其 `.py`，需要同样的权限：`{"name": "ink-wash", "label": "Ink wash", "code": "ink.py", "description": "Greys a spot, then redraws it.", "icon": "brush", "mask": true, "words": true, "model": true, "settings": {"strength": {"default": 0.5, "min": 0.1, "max": 1}}}`；`mask` 给它一支画笔（代码得到涂抹的地方，或 None），`words` 给它一个文字框，`model` 允许一次模型处理，`icon` 是 brush、wand、sparkles、palette、scissors、layers、sun、droplet、grid、shapes 之一。`.py` 中的 `def run(image, mask, settings, ctx)` 接收并返回同样大小、0 到 1 的浮点 RGB 图片；`ctx` 有 `seed`、`words`、`index`、`stopped()`，在 `model` 时还有 `repaint(image, mask, words, strength, seed=None)`，即宿主按图片自身设置对该处的一次处理。它出现在 Fix 的 From add-ons 中，作为引擎任务生成 1 到 4 个变体，保留的变体像 Repaint 的一样替换原图。工作站是 `stations/` 中的一个 `.json`，以及旁边同名文件夹里的页面（`.html`、`.js`、`.css`、图片和字体），需要同样的权限：`{"name": "contact-sheet", "label": "Contact sheet", "description": "Prints the picked.", "icon": "grid", "page": "index.html", "asks": ["pictures.picked", "picture.read", "picture.add", "notify"]}`。它位于左侧栏的 `Add-on stations` 文件夹中，在应用自身工作站之后的分隔线下：文件夹打开已开启附加组件的所有工作站列表，先是已固定的，然后按名称排列其余的，八个及以上时还有搜索框。图钉把工作站放到侧栏中文件夹之后，图标上带一个拼图标记，数量以应用自身工作站下方的空间为限（其余留在文件夹中，标为 `In folder`）；工作站顶栏也有图钉，在 设置 › Stations 中调整固定项的顺序。固定项随页面布局（[设置](#设置)）保存，并随它带到另一台电脑；附加组件关闭、需要重新信任或未安装时，固定项在列表中显示为不可用，工作站页面会说明原因并引导到 Add-ons。它的页面运行在沙盒框架中，无法访问文件、网络和应用的其他部分，只能通过 `postMessage`（`{nyxd: 1, id, call, args}`，回复 `{nyxd: 1, id, ok, value | error}`）向应用请求 `asks` 中列出的内容：已选图片、已选图片的文件、向图库添加图片、简短提示。`hello` 总会得到回复（API 版本、主题颜色、语言），主题改变时页面也会收到通知。工作站的菜单可以重新加载页面，并说明它被允许做什么。生成流程节点是 `"place"` 为流程中某个位置的采样选项，代码放在 `sampling/` 中，需要同样的权限：`prompt`（编码前的文字：`def prompt(words, settings, ctx)` 接收并返回 `{"prompt", "negative"}`）、`conditioning`（编码后的文字，`{"positive", "negative"}`）、`start` 和 `end`（采样前后的潜空间，ComfyUI 的 `{"samples"}`）以及 `picture`（解码后立即得到的图片，PIL 图像）；函数名与位置同名。`ctx` 有 `seed`、`seeds`、`width`、`height`、`steps`、`cfg`、`checkpoint`、`family`，文字之后还有 `vae`，图片还有其 `index`。它与采样选项一起在 From add-ons 中选择，按流程顺序在所有模型选项之后生效，并像它们一样随图片保存；使用它返回的文字，图片中保留原先输入的文字。附加组件保存在数据文件夹的 `addons/` 中。附加组件 `mockups/` 文件夹里的样机模板是一张图片和旁边同名的 `.json`：`{"name": "Poster in a hall", "corners": [[x, y], [x, y], [x, y], [x, y]], "light": 1, "mask": "poster-mask.png"}`，四个角是位置在图片像素中的坐标，从左上角起绕一圈，`light`（0 到 1）是图片接受多少位置的光线，`mask`（可选）是旁边的一张图片，白色处显示图片。弯曲的位置：`curve`（0 到 180）是看到的圆柱的度数，用于马克杯或罐子；`bow`（0 到 0.3）是上下边缘在中间下垂多少，以高度的比例计；`displace` 是旁边的一张灰度图，它的亮度会移动图片，用于衬衫的褶皱（中灰不动，白和黑最多移动 `depth` 像素，1 到 64，默认 12）。

## 文件存放位置

| 内容 | 位置 |
|---|---|
| 图片及其索引、上次的设置、配方、参考卡片、预设、页面布局和已保存的布局 | 程序旁边的 `Library`，即数据文件夹（Linux 上在 `~/.local/share/NyxDiffusion` 中） |
| 卡片的图片（选定的或生成的） | 数据文件夹的 `card_pictures/` |
| 你自己的卡包 | `Library/styles` |
| Style Grid 卡包和缩略图的副本，来自 ComfyUI 或 WebUI | `Library/style_grid` |
| 引擎：它的 Python、核心的文件、预处理器的模型、文字工具的模型 | `Engine`，其中有 `Engine/preprocessors` 和 `Engine/textfix` |
| 其他模型文件夹，来自复制过来的 ComfyUI 的 `extra_model_paths.yaml` | `Engine/extra_model_paths.yaml` |
| 窗口和引擎的日志 | `Logs` |
| 应用的设置：模型文件夹、端口 | `settings.toml` |
| 你自己的字体 | `fonts/` |
| 每张图在 Letter 上写的内容 | 浏览器，最近 40 张图 |
| 在 Letter 上保存的漫画页 | 数据文件夹的 `letter/comic-pages/`；正在编辑的页面也保存在浏览器中 |
| 在 Adjust 中导入的 LUT | 数据文件夹的 `luts/` |
| 你对模型的备注 | 数据文件夹的 `model-notes.json` |
| 在页面上粘贴的 Civitai 密钥 | 数据文件夹的 `civitai-key.json` |
| 在页面上粘贴的 Hugging Face 令牌 | 数据文件夹的 `hf-token.json` |
| 导出到文件夹的图片，以及水印图片 | 数据文件夹的 `exports/<date>` 和 `marks/` |
| 获取的字体和 HDRI、标签列表 | 数据文件夹的 `fonts/`、`hdri/` 和 `tags/` |

图片以完整的 PNG 文件保存，SDXL 尺寸下每张约 1.3 MB。Pick 显示最新的 12 页，更早的草稿页中的草稿由 NyxDiffusion 自动清除，时机是引擎启动时以及每次开始新的一页时：所以文件夹里保存的是你能看到的那些页，而不是曾经生成过的每一页。你选中的图，以及由它精修、修图、调色或加文字得到的每张图，永远不会被清除，即使它所在的页已经很旧。`Statistics` 仍然会统计已清除的草稿。在 Pick 上，最早的一页会显示，当页数达到 12 时，下一页会删除它的多少张草稿；`Statistics` 末尾是 `On disk`：有多少个图片文件、占用多少空间、到目前为止删除了多少、文件夹路径及复制路径的按钮，以及在运行引擎的机器上打开页面时的 `Open folder`。卸载程序时 `Library` 保持原样。

## 限制

- Compose 不能编辑卡包。
- 参考图：没有风格参考；Z-Image 和 FLUX.2 都不支持；Anima 只支持公开发布的深度（28 个块）的模型。从 Anima 继续训练、块数不同的模型不提供任何参考方式。
- 不组装以下模型：FLUX.2 dev、FLUX.1（只有 Kontext，用于编辑）、Lumina Image 2.0、Qwen Image（Qwen-Image 2.1，以及用于编辑的 Qwen-Image-Edit）。它们不会被列出。
- 视频：仅支持 MiniMax H3、Wan 2.1（文生视频、14B 图生视频、FLF2V）、Wan 2.2 5B 和 S2V、Wan Animate 2 以及 LTX-Video 0.9.x；不支持 Wan 2.2 的 14B 双模型、LTX-2、HunyuanVideo、Wan VACE 和 AnimateDiff。SeedVR2 是唯一的视频放大器。
- 使用分部件加载的模型时，人体工具的引导（Guide）没有可跟随的 ControlNet，为 SDXL 制作的 LoRA 也不起作用。
- 前后对比：分割线只能竖直；没有差异视图，Compare 也没有“之前”。
- 试过的模型：NoobAI 系列的 SDXL 大模型（eps 和 v-pred）、一个 SD 1.5 大模型、两个 Anima 模型、Z-Image Turbo、FLUX.2 klein 4B 与 9B、Qwen-Image 2.1（int8：1024 尺寸每张约 10 秒，16 GB 上带第二张图的编辑约 12 秒）；编辑用 Qwen-Image-Edit 2511 和 FLUX.1 Kontext dev；打光用 DreamShaper 8 上的 IC-Light fc。应用只在带 NVIDIA 显卡的 Windows 上试过。
- Linux 桌面应用可以从本仓库构建（AppImage 和 .deb，见 `docs/DEVELOPMENT.md`），但还没有在真实机器上试过（[ROADMAP](docs/ROADMAP.md)，第 6 波）；没有发布的 AppImage 或 .deb。它把所有内容保存在 `~/.local/share/NyxDiffusion`（`$XDG_DATA_HOME`）。没有 macOS 应用。

## 常见问题

| 你看到的情况 | 怎么办 |
|---|---|
| 更新后页面看起来还是旧的 | 强制刷新页面（Ctrl+F5） |
| 左侧栏中的 `Fix` 和 `Letter` 是灰色的 | 它们作用于选中的图：先在草稿页上选中一张 |
| `Finish` 旁边没有 `Details` | 模型的 `ultralytics` 文件夹中没有文件名包含 `face`、`hand` 或 `ntd11` 的文件 |
| 模型列表为空 | 模型文件夹中没有找到任何大模型。在托盘图标的设置中检查该文件夹或其中的链接，然后重启引擎 |
| 模型架上缺少某个 LoRA | 它是为与当前大模型不同的底模制作的：去 `For other bases` 中找，或设定大模型的系列 |
| 某种参考方式没有提供 | 模型无法跟随它，或者所需的文件不在磁盘上：见 [docs/REFERENCES.md](docs/REFERENCES.md) |
| 某个采样选项没有提供 | 模型或请求无法接受它：FreeU、SAG 和 PAG 需要 UNet 模型，SAG 和 PAG 不能与分区同用 |
| 大图视图中 `Split` 是灰色的 | 两个版本的形状不同，例如 Extend 之后：它们会并排显示 |
| Civitai：下载或草稿帖被拒绝 | 需要 API 密钥：在 Civitai 工作站上粘贴一个 |
| 任务提示缺少文本编码器或 VAE | 分部件加载的模型需要两者都在旁边：见 [模型](#模型) 下的表格 |

## 开发者文档

以下文档为英文。

| 文档 | 内容 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 分层、仓库结构、一个任务如何从点击走到生成图片、数据文件夹 |
| [docs/API.md](docs/API.md) | 页面的 HTTP 路由 |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | 构建页面和应用、不用应用运行页面、测试、约定 |
| [docs/REFERENCES.md](docs/REFERENCES.md) | 参考图的完整说明：文件、文件夹，以及每种方式试下来的效果 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 逐项列出已完成和接下来要做的事，以及试过的内容：分区、模型、Civitai、引导、采样选项、修图工具、照片编辑 |
| [SOURCES.md](SOURCES.md) | 哪些内容复制自哪个仓库的哪个提交 |

## 许可证

代码采用 [GNU Affero General Public License v3.0](LICENSE) 许可。

随附的字体保留各自的许可证，见 `fonts/bundled/licenses/`。取自其他项目的代码保留其原有许可证，详见 [SOURCES.md](SOURCES.md)。你用这个工具生成的图片归你所有：许可证适用于程序本身，而不是它的输出。
