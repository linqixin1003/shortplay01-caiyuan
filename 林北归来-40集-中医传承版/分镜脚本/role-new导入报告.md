# role-new 角色资产导入报告

> 2026-07-01 · 目录：`/Users/mac/Documents/short/toonflow/data/oss/1782305619676/assets/1782305713865/role-new`

## 已完成

### 1. 新建 7 个角色资产（o_assets + o_image）

| ID | 名称 | 参考图 |
|----|------|--------|
| 91 | 程啸天 | role-new/程啸天.png |
| 92 | 马奎 | role-new/马奎.png |
| 93 | 陈志远 | role-new/陈志远.png |
| 94 | 小杨 | role-new/小杨.png |
| 95 | 女学徒 | role-new/女学徒.png |
| 96 | 钱母 | role-new/钱母.png |
| 97 | 赵敏 | role-new/赵敏.png |
| 98 | 白发老中医 | role-new/白发老中医.png |
| 99 | 水军金主 | role-new/水军金主.png |

### 2. 更新 26 个已有角色参考图

林北、陈曼玉、林小宝、HR、同事、苏晚晴、霍振邦、方慧琴、林父母、偏瘫患者、林德山、村童、钱侄子、林玄真、拍卖师、钱家二叔、周子轩(孙总63)、老者、中年女人、婴儿、保安、护士、钱万贯助理、赵铁柱、律师、陈浩 等 — 均指向 `role-new/` 下对应 PNG。

### 3. 同步脚本更新（`sync-tcm-toonflow.mjs`）

- **ROLE_ALIAS** 精简：仅保留 `陈总→陈志远`、`托儿→偏瘫患者`、`群像→林北`、`群演→同事`
- **括号角色名解析**：`老太太（钱母）` 正确解析为 `钱母`

### 4. 导入脚本

```bash
node aiDoc/scripts/import-role-new.mjs           # 预览
node aiDoc/scripts/import-role-new.mjs --write-db
```

## 尚未有独立图的角色

| 角色 | 状态 |
|------|------|
| 群像 / 群演 | → 林北 / 同事（通用占位） |

## 重跑全量同步

新资产绑定后，需重跑分镜同步才能更新各集 `associateAssetsIds`：

```bash
node aiDoc/scripts/sync-tcm-toonflow.mjs --all
```

单集验证已通过：`--ep=08`（陈总/小杨/马奎 轨）。

## 备注

- `role-new` 内共 **33** 张 PNG，未映射到 o_assets 的文件：**无**（全部已绑定或新建）
- 白发老中医若后续补图，可放入 role-new 并扩展 `import-role-new.mjs` 的 `NEW_ROLES`
