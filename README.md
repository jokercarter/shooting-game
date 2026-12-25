# Morrow Fields

[中文](#zh) · [English](#en)

<a id="zh"></a>

## 中文

Morrow Fields 是一款原创像素风俯视角在线竞技场游戏。玩家在森林、河流、桥梁和遗迹之间移动，拾取武器和补给，与其他玩家或机器人进行实时战斗。

![Morrow Fields arena](output/playwright/arena-effects-resources-2026-10-02.png)

### 游戏特色

- 三张地图：苔木林地、阳谷果园、赤叶遗迹。
- 六种模式：自由混战、感染乱斗、队伍积分、夺旗、五命决斗、感染生存。
- 15 种功能不同的武器，包括近距离武器、爆炸武器、追踪武器、能量光束和治疗武器。
- 地图中的武器、血包和护甲会在固定补给点生成，并在拾取后重新出现。
- 地图按 30×20 的方格网搭建（每格 32 设计像素 / 100 世界像素）：墙体、木箱、油桶、树、碎石与草丛都严格对齐网格；墙体/木箱/油桶/树/碎石阻挡角色与弹道，草丛可以隐藏角色但不阻挡武器。三张图各有 48–66 个障碍物，掩体密度约 16%–20%。
- 每张地图都有一对成对传送门；角色、子弹和导弹穿过后会保留移动方向抵达另一端。
- 草丛中的玩家在同一片草丛内可以互相看见；开火或受到伤害后会暴露 3 秒。
- 导弹拥有像素爆炸、碎片、烟尘、屏幕闪光和镜头抖动效果。
- 声音全部由程序实时合成，有左右方位和远近变化，音量可在设置中调节。
- 支持房间码联机、机器人对手、旁观、房间聊天和短回放。
- 支持高 DPI 画布渲染，在高分辨率屏幕上保持清晰的像素画面。

### 地图

| 地图 | 环境 | 战术特点 |
| --- | --- | --- |
| Mosswood Crossing | 森林与纵向河流 | 桥梁、草丛和分散的掩体适合迂回和伏击 |
| Sunvale Orchard | 果园与横向河流 | 多条桥路连接两侧，适合争夺中央区域 |
| Redleaf Ruins | 赤色遗迹与浅滩 | 遗迹墙体、草丛和补给点形成多层交战路线 |

三张地图都放置了成对传送门，用于快速换边和制造绕后路线。

### 操作方式

| 操作 | 按键 |
| --- | --- |
| 移动 | `WASD` |
| 瞄准 / 射击 | 鼠标移动 / 鼠标左键 |
| 跳跃闪避 | 鼠标右键 |
| 护幕 | `Q` |
| 修复生命 | `E` |
| 装填 | `R` |
| 切换武器 | `1–0`、`N`、`M`、`H`、`J`、`L` |
| 蓄力瞄准 | `F` |
| 副射击 | `Y` |
| 选择升级 | `V`、`X`、`C`，然后按 `Space` 确认 |

### 本地运行

需要 Node.js 22+ 和 Python 3.13+。在项目目录执行：

```powershell
.\start-arena-local.ps1 -Build
```

然后打开 <http://127.0.0.1:8082/arena/>。停止游戏服务：

```powershell
.\stop-arena-local.ps1
```

### 浏览器测试

```powershell
npm run test:browser -- tests/arena.spec.ts
```

下一阶段以 4–8 位朋友的电脑联机试玩为目标。规则、邀请方式、自动检查和真人验收清单见 [朋友联机试玩](docs/FRIEND_PLAYTEST.md)。自由混战每局 8 分钟，死亡保留当局成长，下一局从 1 级开始；大厅等级代表历史最高单局等级。

```powershell
npm run test:syntax
npm run test:backend
npm run test:functional
npm run test:performance
```

<a id="en"></a>

## English

Morrow Fields is an original pixel-art, top-down online arena game. Move through forests, rivers, bridges, and ruins, collect weapons and supplies, and fight other players or bots in real time.

![Morrow Fields arena](output/playwright/arena-effects-resources-2026-10-02.png)

### Features

- Three maps: Mosswood Crossing, Sunvale Orchard, and Redleaf Ruins.
- Six modes: Free-for-All, Infection Deathmatch, Team Deathmatch, Capture the Flag, Five-Life Duel, and Infection Survival.
- Fifteen weapons with different roles, including close-range weapons, explosives, seeker weapons, energy beams, and healing weapons.
- Weapons, health packs, and armor spawn at fixed supply points and return after pickup.
- Concrete blocks, low walls, columns, crate stacks, barrel clusters, and rubble block players and projectiles; grass hides players without blocking weapons.
- Each map has a paired portal route. Players, bullets, and missiles keep their travel direction when they teleport.
- Players inside the same grass patch can see one another. Firing or taking damage reveals a hidden player for three seconds.
- Missiles use layered pixel explosions, debris, smoke, screen flashes, and camera shake.
- All sound is synthesised in the browser and follows direction and distance; the volume is in the settings.
- Room-code multiplayer, bot opponents, spectating, room chat, and short replays are supported.
- High-DPI canvas rendering keeps the pixel-art scene sharp on high-resolution displays.

### Maps

| Map | Environment | Tactical character |
| --- | --- | --- |
| Mosswood Crossing | Forest and a vertical river | Bridges, grass, and scattered cover support flanking and ambushes |
| Sunvale Orchard | Orchard and a horizontal river | Multiple bridges connect both sides and make the center contested |
| Redleaf Ruins | Red ruins and shallow crossings | Ruin walls, grass, and supply points create layered battle routes |

Every map includes a paired portal route for fast rotations and flank opportunities.

### Controls

| Action | Key |
| --- | --- |
| Move | `WASD` |
| Aim / Fire | Mouse movement / Left mouse button |
| Dash | Right mouse button |
| Shield | `Q` |
| Repair health | `E` |
| Reload | `R` |
| Switch weapon | `1–0`, `N`, `M`, `H`, `J`, `L` |
| Charge aim | `F` |
| Alternate fire | `Y` |
| Choose an upgrade | `V`, `X`, or `C`, then press `Space` to confirm |

### Run locally

Node.js 22+ and Python 3.13+ are required. From the project directory, run:

```powershell
.\start-arena-local.ps1 -Build
```

Open <http://127.0.0.1:8082/arena/> in a browser. Stop the local server with:

```powershell
.\stop-arena-local.ps1
```

### Browser tests

```powershell
npm run test:browser -- tests/arena.spec.ts
```
