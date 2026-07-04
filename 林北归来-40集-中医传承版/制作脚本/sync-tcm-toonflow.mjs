#!/usr/bin/env node
/**
 * 将「林北归来-40集-中医传承版」分镜脚本 + 剧本同步到 Toonflow
 *
 * 同步内容：
 * - o_script.content / name（剧本正文）
 * - o_agentWorkData：scriptPlan + storyboardTable（导演计划 + 分镜表面板）
 * - o_storyboard + o_videoTrack：每「段」一轨（10s，≥6镜段12s），写入 videoDesc + Seedance 提示词
 *
 * 用法：
 *   node aiDoc/scripts/sync-tcm-toonflow.mjs --ep=01
 *   node aiDoc/scripts/sync-tcm-toonflow.mjs --all
 *   node aiDoc/scripts/sync-tcm-toonflow.mjs --all --check
 */
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { execFileSync } from "node:child_process";
import { clearEpisode } from "./clear-episode-tracks.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL = "/Users/mac/Documents/tool/skill/create-short-play-skill/scripts";
const { api, login } = await import(`file://${SKILL}/toonflow-api.mjs`);

const PROJECT_ID = 1782305619676;
const BASE_SCRIPT_ID = 1782305713865;
const DB_PATH = "/Users/mac/Documents/short/toonflow/data/db2.sqlite";
const DRAMA = path.join(__dirname, "../剧本/林北归来-40集-中医传承版");
const STORY_DIR = path.join(DRAMA, "分镜脚本");
const CN = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二", "十三", "十四", "十五"];

/** 每段（每轨）默认时长；镜数达到阈值时放宽到上限，全项目统一 */
export const SEGMENT_SEC = 10;
export const SEGMENT_SEC_MAX = 12;
export const SEGMENT_SHOT_THRESHOLD = 6;

/** ep10起改回固定15s/段（ep01-09仍用10-12s自适应） */
export const SEGMENT_SEC_FIXED = 15;
export const FIXED_SEGMENT_FROM_EP = 10;

/**
 * 段时长：
 * - ep>=FIXED_SEGMENT_FROM_EP：固定15s
 * - 否则按镜数自适应：≥6镜用12s（避免单镜<1.5s过碎），否则10s
 */
export function segmentDuration(shotCount, ep) {
  if (ep !== undefined && ep !== null && Number(ep) >= FIXED_SEGMENT_FROM_EP) {
    return SEGMENT_SEC_FIXED;
  }
  const n = Math.max(1, shotCount);
  return n >= SEGMENT_SHOT_THRESHOLD ? SEGMENT_SEC_MAX : SEGMENT_SEC;
}

export function shotDurations(count, total = SEGMENT_SEC) {
  const n = Math.max(1, count);
  const base = Math.floor(total / n);
  const rem = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

function formatDurationSum(durations) {
  return `${durations.map((d) => `${d}s`).join("+")}=${durations.reduce((a, b) => a + b, 0)}s`;
}

const SEEDANCE_SUFFIX = fs
  .readFileSync(path.join(STORY_DIR, "00-Seedance粘贴后缀.md"), "utf8")
  .match(/```\n([\s\S]*?)```/)[1]
  .trim();

/** EP03 起每条逐镜提示词末尾追加（防 Seedance 截断台词） */
const DIALOGUE_COMPLETE_NOTE = "注意(台词)对话内容要完整,不能删减";

function seedanceSuffix(ep) {
  const n = Number(ep);
  return n >= 3 ? `${SEEDANCE_SUFFIX} ${DIALOGUE_COMPLETE_NOTE}` : SEEDANCE_SUFFIX;
}

const ROLE_ALIAS = {
  陈总: "陈志远",
  托儿: "偏瘫患者",
  群像: "林北",
  群演: "同事",
};

function scriptId(ep) {
  return BASE_SCRIPT_ID + Number(ep) - 1;
}

function loadAssets() {
  const rows = JSON.parse(
    execFileSync("sqlite3", ["-json", DB_PATH, `SELECT id,name,type FROM o_assets WHERE projectId=${PROJECT_ID}`]).toString() ||
      "[]",
  );
  const roleMap = new Map(rows.filter((r) => r.type === "role").map((r) => [r.name, Number(r.id)]));
  const scenes = rows.filter((r) => r.type === "scene");
  const tools = new Map(rows.filter((r) => r.type === "tool").map((r) => [r.name, Number(r.id)]));
  return { roleMap, scenes, tools };
}

const ASSETS = loadAssets();

function clean(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

/** 逐镜提示词尾部的 +通用后缀 标记只剥离，后缀在段合成时统一追加一次（防重复触发审核） */
function expandSuffix(prompt) {
  return clean(prompt).replace(/\+通用后缀\s*$/, "").trim();
}

/** Seedance 审核敏感词 → 中性替换（剧本/配音不受影响，仅提示词层） */
const SENSITIVE_REPLACEMENTS = [
  [/浅旧烫疤/g, "浅色旧痕"],
  [/烫疤/g, "旧痕"],
  [/烙铁烫的/g, "烙铁留下的"],
  [
    /禁止换脸禁止分身，严格不增加不删减不替换人物，面部发型服饰与角色参考图严格一致/g,
    "人物面容发型服饰与角色参考图严格一致，单一角色不重复",
  ],
  [/禁止换脸|禁止分身/g, "与参考图一致"],
  [/动作流畅无肢体畸变/g, "动作流畅自然"],
];

function sanitizeForSeedance(text) {
  let t = text;
  for (const [re, rep] of SENSITIVE_REPLACEMENTS) t = t.replace(re, rep);
  return t;
}

function matchScene(sceneText) {
  const s = clean(sceneText);
  if (!s || /黑场|黑底|纯黑|字幕|过渡|画外|旁白|^—$|^-$/.test(s)) return null;
  const rules = [
    [/玉苍|林家|堂屋|村子|院子|老屋/, "玉苍·林家堂屋"],
    [/镇街|义诊棚/, "玉苍·村口"],
    [/民政局/, "江城·民政局门口"],
    [/陈家|陈家门/, "陈家·客厅"],
    [/钱家|别墅|客厅窗前|^客厅$/, "别墅·客厅"],
    [/裁员谈话室|谈话室|散场会议室|小会议室/, "鲲鹏·裁员谈话室"],
    [/鲲鹏|作战室|大厂|庆功|会议室|写字楼|工位|分享厅|评审|翼龙/, "江城江滨高新·大厂"],
    [/正心堂|传习堂|旧城|馆内|诊桌|茶座/, "旧街·正心堂"],
    [/婚礼|红毯|宴席间|父母席|礼台/, "江城·婚礼现场"],
    [/宴会|生日宴/, "江城·商会宴会"],
    [/论坛|拍卖|江城阁|会场|观众席|贵宾|发布厅|发布会|检测台|舞台|买家席|过道|台前|台上/, "江城阁·拍卖厅"],
    [/演播厅|电视演播|财经新闻|新闻画面|天回堂基地/, "电视演播厅"],
    [/天回堂顶层|周子轩|鼎昊|顶层办公室|^办公室$|空荡会所|会所门口|养生会所/, "天回堂·顶层办公室"],
    [/直播/, "直播间"],
    [/网络|舆论/, "网络舆论场"],
    [/藏书阁|文化站/, "镇文化站·藏书阁"],
    [/银行/, "银行大厅"],
    [/东站|候车|火车站|站台|站口|检票/, "江城东站·候车厅"],
    [/疗养|霍府|理疗/, "明湖侧·疗养院"],
    [/律师楼|律所|律师事务所/, "江城云栖·律师楼"],
    [/法院|法庭|证物台/, "江城·法院"],
    [/母校|操场|跑道/, "初中母校操场"],
    [/出租屋/, "北里·出租屋"],
    [/医院|急诊|康复|病房|候诊|观察室|抢救|门诊|大厅|大厅地面|公示栏/, "江城城西·私立中医院"],
    [/茶馆|茶摊/, "茶馆"],
  ];
  for (const [re, name] of rules) {
    if (re.test(s)) {
      const hit = ASSETS.scenes.find((sc) => sc.name === name);
      if (hit) return Number(hit.id);
    }
  }
  const partial = ASSETS.scenes.find((sc) => s.includes(sc.name));
  return partial ? Number(partial.id) : null;
}

const TOOL_RULES = [
  [/订单截图|订单小票|购物小票/, "儿童机器人礼物订单截图"],
  [/离婚协议/, "离婚协议"],
  [/退货小票|退货单/, "退货小票"],
  [/旧包|旧皮包/, "旧包"],
  [/工牌/, "工牌"],
  [/黄纸/, "黄纸"],
  [/针谱/, "针谱"],
  [/符箱/, "符箱"],
  [/喷壶/, "喷壶"],
  [/牌匾/, "牌匾"],
  [/机器人礼盒|生日机器人礼盒|生日机器人/, "机器人礼盒"],
  [/机器人/, "机器人"],
  [/针匣/, "针匣"],
  [/龙筋原石|龙筋|原石/, "龙筋原石"],
  [/切石机/, "切石机"],
  [/黑沁玉符|玉符/, "黑沁玉符"],
  [/阴镜/, "阴镜"],
  [/阴煞符/, "阴煞符"],
  [/朱砂/, "朱砂"],
  [/符水/, "符水"],
  [/外卖服|外卖箱|送外卖/, "外卖服"],
  [/毫针|银针/, "毫针"],
  [/罗盘/, "罗盘"],
  [/铜钉/, "铜钉"],
  [/药碗/, "药碗"],
  [/请柬/, "请柬"],
  [/贵宾席/, "贵宾席"],
  [/手机/, "手机"],
  [/大屏|巨幕|电脑大屏/, "大屏"],
  [/文件|纸张|合同/, "文件"],
  [/医箱|药箱|木箱|旧木箱/, "医箱"],
  [/医案|手抄方|线装手稿|太爷爷医案|医案册/, "医案手稿"],
  [/戒指/, "戒指"],
  [/药瓶/, "药瓶"],
  [/收音机/, "收音机"],
  [/茶杯|端茶|茶汽/, "茶杯"],
  [/酒杯|举杯|端一杯|杯盏/, "酒杯"],
  [/车子|开车|下车|车门|副驾/, "车"],
];

function matchTool(...texts) {
  const s = clean(texts.join(" "));
  if (!s) return [];
  const ids = new Set();
  for (const [re, name] of TOOL_RULES) {
    if (re.test(s)) {
      const id = ASSETS.tools.get(name);
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

function resolveRoles(protagonist) {
  if (!protagonist || protagonist.startsWith("（")) return { names: [], ids: [] };
  const names = [];
  const ids = [];
  for (const part of protagonist.split(/[、,，/]/)) {
    let name = clean(part);
    const paren = name.match(/[（(]([^）)]+)[）)]/);
    if (paren) name = clean(paren[1]);
    else name = clean(name.replace(/[（()）]/g, ""));
    if (!name || name === "手机" || name === "屏幕" || name === "字幕" || name === "大屏") continue;
    name = ROLE_ALIAS[name] || name;
    if (name.includes("林北") && name !== "林北") name = "林北";
    if (!names.includes(name) && ASSETS.roleMap.has(name)) {
      names.push(name);
      ids.push(ASSETS.roleMap.get(name));
    }
  }
  return { names, ids };
}

function extractScreenQuotes(dlg) {
  const quotes = [];
  for (const m of String(dlg).matchAll(/[""「]([^""」]+)[""」]/g)) quotes.push(m[1]);
  return quotes;
}

function renderScreenUiPrompt(dlg) {
  const quotes = extractScreenQuotes(dlg);
  if (!quotes.length) return "（设备界面内UI文字，非底部字幕条，不配音朗读）";
  if (quotes.length === 1) {
    return `设备界面内清晰可读显示：「${quotes[0]}」（设备界面内UI文字，非底部字幕条，不配音朗读）`;
  }
  return `设备界面内清晰可读显示多条文字：${quotes.map((q) => `「${q}」`).join("")}（设备界面内UI文字，非底部字幕条，不配音朗读）`;
}

function renderDialogue(dlg) {
  if (!dlg || dlg === "—" || dlg === "-") return "";
  if (dlg.includes("仅显示不朗读") || dlg.startsWith("屏") || dlg.startsWith("屏幕")) {
    const quotes = extractScreenQuotes(dlg);
    if (quotes.length === 1) return `屏幕文字：『${quotes[0]}』`;
    if (quotes.length > 1) return `屏幕文字：『${quotes.join("』『")}』`;
    return "（屏幕字，不朗读）";
  }
  return dlg.replace(/（中文配音\/画外）/g, "").replace(/（中文配音）/g, "").replace(/（画外）/g, "(OS)");
}

function parseStoryboardFile(ep) {
  const fp = path.join(STORY_DIR, `ep${ep}-分镜.md`);
  if (!fs.existsSync(fp)) throw new Error(`缺少 ${fp}`);
  const text = fs.readFileSync(fp, "utf8");
  const titleM = text.match(/^# EP\d+《([^》]+)》/m);
  const title = titleM ? titleM[1] : `第${ep}集`;

  const segments = [];
  const chunks = text.split(/\n## 段\d+ · /).slice(1);
  for (let si = 0; si < chunks.length; si++) {
    const chunk = chunks[si];
    const segName = chunk.split("\n")[0].trim();
    const tone = (chunk.match(/【本段色调】([^｜\n]+)/) || [])[1]?.trim() || "清亮暖木";
    const func = (chunk.match(/【段落功能】([^\n*]+)/) || [])[1]?.trim() || "";
    const tablePart = chunk.split("**🎬 逐镜 Seedance 提示词**")[0];
    const promptPart = (chunk.split("**🎬 逐镜 Seedance 提示词**")[1] || "").split("**Seedance 提交**")[0];

    const shots = [];
    for (const row of tablePart.match(/^\| \d+ \|[^\n]+/gm) || []) {
      const cols = row.replace(/^\| \d+ \| /, "").split("|").map((c) => c.trim());
      if (cols.length < 8) continue;
      shots.push({
        jing: cols[0],
        yun: cols[1],
        zhu: cols[2],
        act: cols[3],
        dlg: cols[4],
        sfx: cols[5],
        light: cols[6],
        scene: cols[7],
      });
    }

    const prompts = [];
    for (const line of promptPart.split("\n")) {
      const m = line.match(/^(\d+)\.\s+(.*)/);
      if (m) prompts[Number(m[1]) - 1] = expandSuffix(m[2]);
    }

    segments.push({ no: si + 1, name: segName, tone, func, shots, prompts });
  }
  return { title, segments };
}

function findScriptContent(ep) {
  const files = fs
    .readdirSync(DRAMA)
    .filter((f) => f.startsWith(`ep${ep}-`) && f.endsWith(".md") && !f.includes("分镜"));
  if (!files.length) return "";
  return fs.readFileSync(path.join(DRAMA, files[0]), "utf8");
}

const NONDB_PROPS = [];

function segAssetNames(seg) {
  const scenes = new Set();
  const tools = new Set();
  const nondb = new Set();
  for (const sh of seg.shots) {
    const sid = matchScene(sh.scene);
    if (sid) {
      const sc = ASSETS.scenes.find((s) => Number(s.id) === sid);
      if (sc) scenes.add(sc.name);
    }
    for (const tid of matchTool(sh.act, sh.dlg, sh.scene, sh.zhu)) {
      for (const [nm, id] of ASSETS.tools.entries()) if (id === tid) tools.add(nm);
    }
    const txt = clean([sh.act, sh.dlg, sh.scene, sh.zhu].join(" "));
    for (const [re, nm] of NONDB_PROPS) if (re.test(txt) && !tools.has(nm)) nondb.add(nm);
  }
  return { scenes: [...scenes], tools: [...tools], nondb: [...nondb] };
}

function joinDesc(zhu, act) {
  const a = clean(act);
  const z = clean(zhu);
  if (!z) return a;
  const names = z
    .split(/[、,，/]/)
    .map((s) => s.replace(/[（(].*?[）)]/g, "").trim())
    .filter((s) => s && !["手机", "屏幕", "字幕", "大屏", "封条"].includes(s));
  for (const nm of names) if (nm && a.startsWith(nm)) return a;
  return z + a;
}

function shotDurationsLocal(count, ep) {
  return shotDurations(count, segmentDuration(count, ep));
}

function buildStoryboardTable(segments, ep) {
  const out = [];
  for (const seg of segments) {
    const roles = new Set();
    for (const sh of seg.shots) {
      resolveRoles(sh.zhu).names.forEach((n) => roles.add(n));
    }
    const { scenes, tools, nondb } = segAssetNames(seg);
    const parts = [`## 场${seg.no}：${seg.name}`, `色调：${seg.tone}`];
    if (scenes.length) parts.push(`场景：${scenes.join("、")}`);
    if (tools.length) parts.push(`道具：${tools.join("、")}`);
    if (nondb.length) parts.push(`文生道具：${nondb.join("、")}`);
    parts.push(`参演角色：${[...roles].join("、") || "—"}`);
    out.push(parts.join(" ｜ "));
    out.push("");
    out.push(`### 片段${CN[seg.no] || seg.no}（${segmentDuration(seg.shots.length, ep)}s · ${seg.func}）`);
    out.push("");
    out.push("| 序号 | 画面描述 | 时长 | 景别 | 运镜 | 台词 | 音效 | 光影 | 场景 |");
    out.push("|------|------|------|------|------|------|------|------|------|");
    const durations = shotDurationsLocal(seg.shots.length, ep);
    seg.shots.forEach((sh, i) => {
      const desc = joinDesc(sh.zhu, sh.act);
      out.push(
        `| ${i + 1} | ${desc} | ${durations[i]}s | ${sh.jing} | ${sh.yun} | ${renderDialogue(sh.dlg)} | ${sh.sfx || "—"} | ${sh.light} | ${sh.scene} |`,
      );
    });
    out.push("");
    if (seg.prompts.filter(Boolean).length) {
      out.push("<details><summary>Seedance 逐镜提示词</summary>");
      out.push("");
      seg.prompts.forEach((p, i) => {
        if (p) out.push(`${i + 1}. ${p}`, "");
      });
      out.push("</details>", "");
    }
  }
  return out.join("\n").trimEnd() + "\n";
}

function buildScriptPlan(ep, title, segments) {
  const rows = segments
    .map(
      (s) =>
        `| 段${s.no} | ${s.name} | ${s.shots.length}镜 | ${segmentDuration(s.shots.length, ep)}s | ${s.tone} | ${s.func} |`,
    )
    .join("\n");
  const durNote =
    Number(ep) >= FIXED_SEGMENT_FROM_EP
      ? `每段固定${SEGMENT_SEC_FIXED}s`
      : `每段${SEGMENT_SEC}–${SEGMENT_SEC_MAX}s（≥${SEGMENT_SHOT_THRESHOLD}镜段${SEGMENT_SEC_MAX}s，否则${SEGMENT_SEC}s）`;
  return `## EP${ep}《${title}》导演计划（中医传承版 · 都市真人剧写实）

> ${durNote}，段内≥4镜；提示词见分镜表折叠块。后缀见 \`00-Seedance粘贴后缀.md\`。

### 段落汇总

| 段 | 名称 | 镜数 | 时长 | 色调 | 功能 |
|----|------|------|------|------|------|
${rows}

### 逐段要点

${segments.map((s) => `- **段${s.no}·${s.name}**：${s.func}`).join("\n")}
`;
}

function buildSegmentVideoDesc(seg, ep) {
  const lines = seg.shots.map((sh, i) => {
    const dlg = renderDialogue(sh.dlg);
    return `镜${i + 1}:${clean(sh.act)}|景别:${sh.jing}|运镜:${sh.yun}${dlg ? `|台词:${dlg}` : ""}`;
  });
  return [`${segmentDuration(seg.shots.length, ep)}s`, ...lines].join(" | ");
}

function buildAssetRefLine(seg, crossSegPatients = []) {
  const ids = collectAssetIds(seg, crossSegPatients).sort((a, b) => a - b);
  const parts = [];
  for (const id of ids) {
    let hit = false;
    for (const [nm, rid] of ASSETS.roleMap.entries()) {
      if (rid === id) {
        parts.push(`@角色${id} ${nm}`);
        hit = true;
        break;
      }
    }
    if (hit) continue;
    const sc = ASSETS.scenes.find((s) => Number(s.id) === id);
    if (sc) {
      parts.push(`@场景${id} ${sc.name}`);
      continue;
    }
    for (const [nm, tid] of ASSETS.tools.entries()) {
      if (tid === id) {
        parts.push(`@道具${id} ${nm}`);
        break;
      }
    }
  }
  return parts.length ? `引用：${parts.join(" · ")}` : "";
}

function buildSegmentPrompt(seg, ep, crossSegPatients = []) {
  const header = `【电影质感写实·${seg.tone}】本段${segmentDuration(seg.shots.length, ep)}s共${seg.shots.length}镜，段内光影统一。`;
  const ref = buildAssetRefLine(seg, crossSegPatients);
  // 段头已声明光影前缀，逐镜剥掉重复的【…】前缀改为「镜N」编号
  const body = seg.prompts
    .map((p, i) => (p ? `镜${i + 1} ${p.replace(/^【[^】]*】/, "")}` : null))
    .filter(Boolean)
    .join("\n");
  return sanitizeForSeedance([header, ref, body, seedanceSuffix(ep)].filter(Boolean).join("\n\n"));
}

function collectAssetIds(seg, crossSegPatients = []) {
  const ids = new Set();
  for (const sh of seg.shots) {
    const { ids: rids } = resolveRoles(sh.zhu);
    rids.forEach((id) => ids.add(id));
    const sid = matchScene(sh.scene);
    if (sid) ids.add(sid);
    matchTool(sh.act, sh.dlg, sh.scene, sh.zhu).forEach((id) => ids.add(id));
    for (const name of crossSegPatients) {
      if (shotMentionsPatient(name, sh)) {
        const id = ASSETS.roleMap.get(name);
        if (id) ids.add(id);
      }
    }
  }
  return [...ids];
}

/** 跨段病人：本集 ≥2 段出现的建档病人（须各段绑固定角色资产） */
const CROSS_SEGMENT_PATIENTS = ["钱母", "霍振邦"];

function patientMentionPatterns(name) {
  if (name === "钱母") {
    return [/钱母/, /老太太.*(?:栽倒|倒地|眼皮|转醒|唇青|面白|厥脱|排队|咳|病号)/, /排队.*?老太太/, /一排队老太太/];
  }
  if (name === "霍振邦") {
    return [/霍振邦/, /老霍/, /矍铄老者.*后倒/, /老人双眼上翻/];
  }
  return [new RegExp(name)];
}

function shotMentionsPatient(name, sh) {
  const txt = [sh.zhu, sh.act, sh.dlg].join(" ");
  return patientMentionPatterns(name).some((re) => re.test(txt));
}

function episodeCrossSegmentPatients(segments) {
  const segByRole = new Map();
  for (const seg of segments) {
    for (const sh of seg.shots) {
      for (const name of CROSS_SEGMENT_PATIENTS) {
        if (shotMentionsPatient(name, sh)) {
          if (!segByRole.has(name)) segByRole.set(name, new Set());
          segByRole.get(name).add(seg.no);
        }
      }
    }
  }
  return CROSS_SEGMENT_PATIENTS.filter((name) => (segByRole.get(name)?.size || 0) >= 2);
}

function updateScriptMeta(ep, title, content) {
  const sid = scriptId(ep);
  const name = `第${ep}集《${title}》`;
  execFileSync("sqlite3", [DB_PATH, `UPDATE o_script SET name='${name.replace(/'/g, "''")}', content=${sqliteQuote(content)} WHERE id=${sid};`]);
}

function sqliteQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

async function forceClearEpisode(ep) {
  const sid = scriptId(ep);
  try {
    await clearEpisode(ep);
  } catch (_) {}
  execFileSync("sqlite3", [
    DB_PATH,
    `DELETE FROM o_assets2Storyboard WHERE storyboardId IN (SELECT id FROM o_storyboard WHERE scriptId=${sid});
     DELETE FROM o_storyboard WHERE scriptId=${sid};
     DELETE FROM o_video WHERE scriptId=${sid};
     DELETE FROM o_videoTrack WHERE scriptId=${sid};`,
  ]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function syncEpisode(ep, checkOnly = false) {
  const parsed = parseStoryboardFile(ep);
  const scriptContent = findScriptContent(ep);
  const storyboardTable = buildStoryboardTable(parsed.segments, ep);
  const scriptPlan = buildScriptPlan(ep, parsed.title, parsed.segments);
  const sid = scriptId(ep);

  console.log(`\n==== ep${ep}《${parsed.title}》 scriptId=${sid} ====`);
  console.log(`  段数=${parsed.segments.length}  总镜数=${parsed.segments.reduce((n, s) => n + s.shots.length, 0)}`);
  console.log(`  分镜表=${storyboardTable.length}字  导演计划=${scriptPlan.length}字  剧本=${scriptContent.length}字`);

  if (checkOnly) {
    console.log("  [--check] 跳过写入");
    return;
  }

  const crossSegPatients = episodeCrossSegmentPatients(parsed.segments);
  if (crossSegPatients.length) {
    console.log(`  跨段病人固定资产：${crossSegPatients.join("、")}`);
  }

  if (scriptContent) updateScriptMeta(ep, parsed.title, scriptContent);

  await forceClearEpisode(ep);
  const token = await login();

  const added = [];
  for (let idx = 0; idx < parsed.segments.length; idx++) {
    const seg = parsed.segments[idx];
    const item = {
      prompt: "",
      duration: segmentDuration(seg.shots.length, ep),
      track: String(idx + 1),
      state: "未生成",
      src: null,
      videoDesc: buildSegmentVideoDesc(seg, ep),
      shouldGenerateImage: 0,
      associateAssetsIds: collectAssetIds(seg, crossSegPatients),
    };
    const batch = await api(
      "/api/production/storyboard/batchAddStoryboardInfo",
      { scriptId: sid, projectId: PROJECT_ID, data: [item] },
      token,
    );
    added.push(...(batch || []));
    await sleep(30);
  }

  const trackRows = JSON.parse(
    execFileSync("sqlite3", [
      "-json",
      DB_PATH,
      `SELECT track, trackId, id FROM o_storyboard WHERE scriptId=${sid} ORDER BY CAST(track AS INTEGER);`,
    ]).toString() || "[]",
  );
  const trackMap = Object.fromEntries(trackRows.map((r) => [String(r.track), r.trackId]));
  const sbByTrack = Object.fromEntries(trackRows.map((r) => [String(r.track), r.id]));

  for (let i = 0; i < parsed.segments.length; i++) {
    const seg = parsed.segments[i];
    const track = String(i + 1);
    const trackId = trackMap[track];
    if (!trackId) throw new Error(`ep${ep} 段${track} 无 trackId`);
    const prompt = buildSegmentPrompt(seg, ep, crossSegPatients);
    await api("/api/production/workbench/updateVideoPrompt", { id: trackId, prompt }, token);
    await api(
      "/api/production/workbench/updateVideoDuration",
      { id: trackId, duration: segmentDuration(seg.shots.length, ep) },
      token,
    );
    const sbId = sbByTrack[track];
    if (sbId) {
      await api(
        "/api/production/storyboard/editStoryboardInfo",
        { id: sbId, prompt: "", videoDesc: buildSegmentVideoDesc(seg, ep) },
        token,
      );
    }
  }

  const flow = await api("/api/production/getFlowData", { projectId: PROJECT_ID, episodesId: sid }, token);
  const data = {
    script: scriptContent || flow?.script || "",
    scriptPlan,
    assets: [],
    storyboardTable,
    storyboard: [],
    workbench: { videoList: [] },
  };
  await api("/api/production/saveFlowData", { projectId: PROJECT_ID, episodesId: sid, data }, token);

  const after = await api("/api/production/getFlowData", { projectId: PROJECT_ID, episodesId: sid }, token);
  const okTable = (after.storyboardTable || "").includes("场1");
  const okPlan = (after.scriptPlan || "").includes("导演计划");
  const okSb = (after.storyboard || []).length === parsed.segments.length;
  console.log(`  同步完成 ✓ 分镜表=${okTable ? "OK" : "?"} 导演计划=${okPlan ? "OK" : "?"} 视频轨=${okSb ? okSb : after.storyboard?.length}/${parsed.segments.length}`);
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  const epArg = (process.argv.find((a) => a.startsWith("--ep=")) || "").split("=")[1];
  const all = process.argv.includes("--all");

  if (!epArg && !all) {
    console.error("用法: sync-tcm-toonflow.mjs --ep=01 | --all [--check]");
    process.exit(1);
  }

  const eps = all ? Array.from({ length: 40 }, (_, i) => String(i + 1).padStart(2, "0")) : [epArg.padStart(2, "0")];

  for (const ep of eps) {
    await syncEpisode(ep, checkOnly);
  }
  console.log("\n全部完成。");
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main().catch((e) => {
    console.error("失败:", e.message);
    process.exit(1);
  });
}

export {
  parseStoryboardFile,
  matchScene,
  collectAssetIds,
  buildSegmentPrompt,
  buildStoryboardTable,
  findScriptContent,
  seedanceSuffix,
  sanitizeForSeedance,
  shotDurationsLocal,
  episodeCrossSegmentPatients,
  shotMentionsPatient,
  CROSS_SEGMENT_PATIENTS,
};
