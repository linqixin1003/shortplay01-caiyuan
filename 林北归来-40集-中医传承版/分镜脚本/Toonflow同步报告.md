# Toonflow 同步报告 · 林北归来中医传承版

> 同步时间：2026-07-01  
> 脚本：`aiDoc/scripts/sync-tcm-toonflow.mjs`

---

## 同步范围

| 项目 | 值 |
|------|-----|
| Toonflow 项目 | `1782305619676`（被裁后，我爸掏出一箱符箓） |
| 集数 | ep01–ep40（scriptId 1782305713865–1782305713904） |
| 源文件 | `aiDoc/剧本/林北归来-40集-中医传承版/` 剧本 + `分镜脚本/epXX-分镜.md` |

---

## 写入内容（每集）

1. **o_script**：剧本正文 + 集名（如 `第01集《99个未接》`）
2. **o_agentWorkData**：`scriptPlan`（导演计划）+ `storyboardTable`（分镜表，含 8 字段 + Seedance 提示词折叠块）
3. **o_storyboard + o_videoTrack**：每 **段(15s)** 一轨，含 `videoDesc` + 完整 Seedance 提示词（已展开后缀）

---

## 结构映射

| 分镜脚本 | Toonflow |
|----------|----------|
| 1 集 | 1 个 scriptId |
| 1 段（15s） | 1 条 videoTrack（15s） |
| 段内多镜 | 分镜表多行 + videoDesc 合并 |
| Seedance 逐镜提示词 | 分镜表 `<details>` + 视频轨 prompt 合并 |

---

## 复跑命令

```bash
# 单集
node aiDoc/scripts/sync-tcm-toonflow.mjs --ep=01

# 全 40 集
node aiDoc/scripts/sync-tcm-toonflow.mjs --all

# 预览不写库
node aiDoc/scripts/sync-tcm-toonflow.mjs --ep=01 --check
```

---

## 注意事项

- 同步会 **清空并重写** 该集原有 storyboard / videoTrack（旧玄学版分镜已被覆盖）。
- 部分 TCM 角色（程啸天、马奎、陈总等）在 Toonflow 资产库无独立条目，已做别名映射（如程啸天→老者、陈总→同事）；可在 Toonflow 补资产后重跑。
- 项目名称仍为旧名，如需改为「林北归来·中医传承版」请在 Toonflow UI 手动改项目名。

---

*40/40 集同步成功 ✓*
