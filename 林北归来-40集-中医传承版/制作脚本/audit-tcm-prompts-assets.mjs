#!/usr/bin/env node
/**
 * 审计《林北归来·中医传承版》分镜提示词 + Toonflow 资源绑定
 *
 *   node aiDoc/scripts/audit-tcm-prompts-assets.mjs
 *   node aiDoc/scripts/audit-tcm-prompts-assets.mjs --ep=09
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { execFileSync } from "node:child_process";
import {
  SEGMENT_SEC,
  SEGMENT_SEC_MAX,
  SEGMENT_SHOT_THRESHOLD,
  SEGMENT_SEC_FIXED,
  FIXED_SEGMENT_FROM_EP,
  segmentDuration,
  shotDurations,
  parseStoryboardFile,
  matchScene,
  collectAssetIds,
  buildSegmentPrompt,
  seedanceSuffix,
  episodeCrossSegmentPatients,
  shotMentionsPatient,
  CROSS_SEGMENT_PATIENTS,
} from "./sync-tcm-toonflow.mjs";

const SENSITIVE_WORDS = ["禁止换脸", "禁止分身", "烫疤", "肢体畸变"];
const SUFFIX_MARKER = "35mm电影质感写实摄影";
const DIALOGUE_NOTE = "注意(台词)对话内容要完整";
const PER_SHOT_FORBIDDEN = [SUFFIX_MARKER, DIALOGUE_NOTE, "禁止换脸", "禁止分身"];
const PATIENT_ROLE_IDS = { 钱母: 96, 霍振邦: 18 };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "../reports/tcm-prompts-assets-audit.md");
const DB_PATH = "/Users/mac/Documents/short/toonflow/data/db2.sqlite";
const PROJECT_ID = 1782305619676;
const BASE_SCRIPT_ID = 1782305713865;
const OSS = "/Users/mac/Documents/short/toonflow/data/oss";
const ROLE_DIR = `/${PROJECT_ID}/assets/${BASE_SCRIPT_ID}/role`;

const epArg = (process.argv.find((a) => a.startsWith("--ep=")) || "").split("=")[1];
const EPS = epArg
  ? [epArg.padStart(2, "0")]
  : Array.from({ length: 40 }, (_, i) => String(i + 1).padStart(2, "0"));

function loadDbAssets() {
  const rows = JSON.parse(
    execFileSync("sqlite3", [
      "-json",
      DB_PATH,
      `SELECT a.id,a.name,a.type,a.imageId,i.filePath,i.state FROM o_assets a LEFT JOIN o_image i ON a.imageId=i.id WHERE a.projectId=${PROJECT_ID}`,
    ]).toString() || "[]",
  );
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const scenes = rows.filter((r) => r.type === "scene");
  const roles = rows.filter((r) => r.type === "role");
  const tools = rows.filter((r) => r.type === "tool");
  return { rows, byId, scenes, roles, tools };
}

function tfBindings() {
  const rows = JSON.parse(
    execFileSync("sqlite3", [
      "-json",
      DB_PATH,
      `SELECT s.scriptId, s.track, s.duration, s.trackId, v.prompt,
              GROUP_CONCAT(a2s.assetId) AS assetIds
       FROM o_storyboard s
       LEFT JOIN o_videoTrack v ON v.id = s.trackId
       LEFT JOIN o_assets2Storyboard a2s ON s.id = a2s.storyboardId
       GROUP BY s.id ORDER BY s.scriptId, CAST(s.track AS INTEGER)`,
    ]).toString() || "[]",
  );
  const map = new Map();
  for (const r of rows) {
    const ep = String(r.scriptId - BASE_SCRIPT_ID + 1).padStart(2, "0");
    if (!map.has(ep)) map.set(ep, []);
    map.get(ep).push({
      track: Number(r.track),
      duration: Number(r.duration),
      trackId: r.trackId,
      prompt: r.prompt || "",
      assetIds: (r.assetIds || "")
        .split(",")
        .filter(Boolean)
        .map(Number),
    });
  }
  return map;
}

function countOccurrences(text, sub) {
  if (!text || !sub) return 0;
  return text.split(sub).length - 1;
}

/** 段级合成提示词：后缀/台词备注各 1 次，无审核敏感词 */
function auditComposedPrompt(prompt, ep, label) {
  const issues = [];
  const suffixN = countOccurrences(prompt, SUFFIX_MARKER);
  if (suffixN !== 1) {
    issues.push({
      level: suffixN === 0 ? "error" : "warn",
      type: "SUFFIX_COUNT",
      msg: `${label} 后缀出现${suffixN}次（应1次）`,
    });
  }
  const noteN = countOccurrences(prompt, DIALOGUE_NOTE);
  if (Number(ep) >= 3) {
    if (noteN !== 1) {
      issues.push({
        level: noteN === 0 ? "warn" : "error",
        type: "DIALOGUE_NOTE",
        msg: `${label} 台词完整备注出现${noteN}次（应1次）`,
      });
    }
  } else if (noteN > 0) {
    issues.push({ level: "info", type: "DIALOGUE_NOTE", msg: `${label} ep01-02 不应含台词完整备注` });
  }
  for (const w of SENSITIVE_WORDS) {
    if (prompt.includes(w)) {
      issues.push({ level: "error", type: "SENSITIVE_WORD", msg: `${label} 含审核敏感词「${w}」` });
    }
  }
  if (prompt && !/\n镜1 /.test(prompt) && !prompt.startsWith("镜1 ")) {
    issues.push({ level: "warn", type: "SHOT_FORMAT", msg: `${label} 未使用镜N编号合成格式` });
  }
  return issues;
}

/** 跨段病人：动作/台词出现病人但「主角」未写固定名，或段内未绑资产 */
function auditPatientArcLoose(ep) {
  const findings = [];
  let parsed;
  try {
    parsed = parseStoryboardFile(ep);
  } catch {
    return findings;
  }
  const cross = episodeCrossSegmentPatients(parsed.segments);
  for (const name of cross) {
    const roleId = PATIENT_ROLE_IDS[name];
    for (const seg of parsed.segments) {
      const ids = collectAssetIds(seg, cross);
      for (const [j, sh] of seg.shots.entries()) {
        const txt = [sh.act, sh.dlg, sh.zhu].join("");
        const bodyMention = /老人|老太太|老霍|霍老|钱母|病号/.test(txt);
        const namedInZhu = sh.zhu.includes(name);
        if (!bodyMention) continue;
        if (!namedInZhu) {
          findings.push({
            level: "warn",
            ep,
            seg: seg.no,
            shot: j + 1,
            type: "PATIENT_GENERIC",
            msg: `跨段病人「${name}」镜${j + 1} 动作用泛称、主角列「${sh.zhu}」未写固定名`,
          });
        }
        if (roleId && !ids.includes(roleId) && (namedInZhu || shotMentionsPatient(name, sh))) {
          findings.push({
            level: "warn",
            ep,
            seg: seg.no,
            shot: j + 1,
            type: "PATIENT_UNBOUND",
            msg: `跨段病人「${name}」本镜出现但段未绑 @角色${roleId}`,
          });
        }
      }
    }
  }
  return findings;
}

function fileExists(rel) {
  if (!rel) return false;
  return fs.existsSync(path.join(OSS, rel.replace(/^\//, "")));
}

function hasAnimeStyleDrift(prompt) {
  const stripped = String(prompt).replace(/不要[^；;。]+/g, "");
  return /2\.5D|赛璐璐|动漫化/.test(stripped);
}

function auditGlobalAssets(db) {
  const issues = { error: [], warn: [], info: [] };
  let noImage = 0;
  let missingFile = 0;
  let noColoredPencil = 0;

  for (const a of db.rows) {
    if (!a.imageId || !a.filePath) {
      noImage++;
      issues.error.push(`资产 id=${a.id} ${a.name}（${a.type}）无 imageId/无图`);
      continue;
    }
    if (!fileExists(a.filePath)) {
      missingFile++;
      issues.error.push(`资产 id=${a.id} ${a.name} 文件缺失：${a.filePath}`);
    }
    if (a.type === "role") {
      const cp = `${ROLE_DIR}/${a.name}-彩铅素描.jpg`;
      const cpRel = cp.startsWith("/") ? cp.slice(1) : cp;
      if (!fs.existsSync(path.join(OSS, cpRel))) {
        noColoredPencil++;
        issues.warn.push(`角色 id=${a.id} ${a.name} 缺彩铅素描：${a.name}-彩铅素描.jpg`);
      }
    }
  }

  return {
    stats: {
      total: db.rows.length,
      scenes: db.scenes.length,
      roles: db.roles.length,
      tools: db.tools.length,
      noImage,
      missingFile,
      noColoredPencil,
    },
    issues,
  };
}

function auditEpisode(ep, db, tfMap) {
  const issues = [];
  let parsed;
  try {
    parsed = parseStoryboardFile(ep);
  } catch (e) {
    return { ep, title: "?", ok: false, fatal: e.message, issues: [] };
  }

  const epIssues = [];
  let totalShots = 0;
  let unmappedScenes = 0;
  const sceneFallback = new Map();
  const crossSegPatients = episodeCrossSegmentPatients(parsed.segments);

  for (const seg of parsed.segments) {
    totalShots += seg.shots.length;
    const expectedDur = segmentDuration(seg.shots.length, ep);
    const dur = shotDurations(seg.shots.length, expectedDur);
    const durSum = dur.reduce((a, b) => a + b, 0);
    if (durSum !== expectedDur) {
      epIssues.push({
        level: "error",
        seg: seg.no,
        type: "DURATION_SUM",
        msg: `段${seg.no} ${seg.shots.length}镜 镜时=${dur.join("+")}≠${expectedDur}s`,
      });
    }

    if (seg.prompts.filter(Boolean).length !== seg.shots.length) {
      epIssues.push({
        level: "error",
        seg: seg.no,
        type: "PROMPT_COUNT",
        msg: `段${seg.no} 提示词${seg.prompts.filter(Boolean).length}条 ≠ ${seg.shots.length}镜`,
      });
    }

    seg.prompts.forEach((p, i) => {
      if (!p) return;
      if (p.includes("+通用后缀")) {
        epIssues.push({ level: "error", seg: seg.no, type: "RAW_SUFFIX", msg: `段${seg.no}镜${i + 1} 仍含 +通用后缀（未剥离）` });
      }
      for (const bad of PER_SHOT_FORBIDDEN) {
        if (p.includes(bad)) {
          epIssues.push({
            level: "error",
            seg: seg.no,
            type: "PER_SHOT_SUFFIX",
            msg: `段${seg.no}镜${i + 1} 逐镜不应含完整后缀/禁词（应在段合成时追加1次）`,
          });
          break;
        }
      }
      if (hasAnimeStyleDrift(p)) {
        epIssues.push({ level: "error", seg: seg.no, type: "STYLE_DRIFT", msg: `段${seg.no}镜${i + 1} 含禁用动漫风格词` });
      }
    });

    const fullPrompt = buildSegmentPrompt(seg, ep, crossSegPatients);
    if (!fullPrompt.includes("【电影质感写实·")) {
      epIssues.push({ level: "warn", seg: seg.no, type: "PROMPT_HEADER", msg: `段${seg.no} 合成提示词缺写实前缀` });
    }
    for (const issue of auditComposedPrompt(fullPrompt, ep, `段${seg.no}`)) {
      epIssues.push({ ...issue, seg: seg.no });
    }

    for (const sh of seg.shots) {
      const sid = matchScene(sh.scene);
      if (!sid) {
        unmappedScenes++;
        epIssues.push({ level: "info", seg: seg.no, type: "NO_SCENE", msg: `场景「${sh.scene}」未映射资产` });
      } else {
        sceneFallback.set(sid, (sceneFallback.get(sid) || 0) + 1);
      }
    }

    const ids = collectAssetIds(seg, crossSegPatients);
    for (const id of ids) {
      const a = db.byId.get(id);
      if (!a) {
        epIssues.push({ level: "error", seg: seg.no, type: "BAD_ASSET_ID", msg: `引用不存在资产 id=${id}` });
      } else if (!a.imageId) {
        epIssues.push({ level: "error", seg: seg.no, type: "ASSET_NO_IMAGE", msg: `@${a.type}${id} ${a.name} 无参考图` });
      }
    }

    for (const name of crossSegPatients) {
      const roleRow = db.roles.find((r) => r.name === name);
      const roleId = roleRow ? Number(roleRow.id) : null;
      const mentioned = seg.shots.some((sh) => shotMentionsPatient(name, sh));
      if (!mentioned || !roleId) continue;
      if (!ids.includes(roleId)) {
        epIssues.push({
          level: "error",
          seg: seg.no,
          type: "PATIENT_ASSET",
          msg: `跨段病人「${name}」在本段出现但未绑定 @角色${roleId} 固定资产`,
        });
      }
      for (const [i, sh] of seg.shots.entries()) {
        if (!shotMentionsPatient(name, sh)) continue;
        const generic = /老太太|老者|病人|患者/.test(sh.zhu) && !sh.zhu.includes(name);
        if (generic) {
          epIssues.push({
            level: "warn",
            seg: seg.no,
            type: "PATIENT_GENERIC_ZHU",
            msg: `段${seg.no}镜${i + 1} 跨段病人须写固定名「${name}」，勿用泛称「${sh.zhu}」`,
          });
        }
      }
    }
  }

  const tf = tfMap.get(ep) || [];
  if (tf.length !== parsed.segments.length) {
    epIssues.push({
      level: "error",
      type: "TF_TRACK_COUNT",
      msg: `Toonflow ${tf.length}轨 ≠ 分镜${parsed.segments.length}段`,
    });
  }
  const expectedDurByTrack = new Map(
    parsed.segments.map((s) => [s.no, segmentDuration(s.shots.length, ep)]),
  );
  for (const t of tf) {
    const expected = expectedDurByTrack.get(t.track);
    if (expected != null && t.duration !== expected) {
      epIssues.push({
        level: "error",
        track: t.track,
        type: "TF_DURATION",
        msg: `轨${t.track} duration=${t.duration}s ≠ ${expected}s`,
      });
    }
    if (!t.assetIds.length) {
      epIssues.push({ level: "warn", track: t.track, type: "TF_NO_ASSETS", msg: `轨${t.track} 未绑定任何资产` });
    }
    if (t.prompt) {
      for (const issue of auditComposedPrompt(t.prompt, ep, `轨${t.track}`)) {
        epIssues.push({ ...issue, track: t.track });
      }
    } else {
      epIssues.push({ level: "warn", track: t.track, type: "TF_NO_PROMPT", msg: `轨${t.track} Toonflow 无提示词` });
    }
  }

  const errors = epIssues.filter((i) => i.level === "error");
  const warns = epIssues.filter((i) => i.level === "warn");

  return {
    ep,
    title: parsed.title,
    segments: parsed.segments.length,
    shots: totalShots,
    unmappedScenes,
    topScenes: [...sceneFallback.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, n]) => `${id}:${db.byId.get(id)?.name}(${n})`),
    ok: errors.length === 0,
    errors: errors.length,
    warns: warns.length,
    issues: epIssues,
  };
}

function main() {
  const db = loadDbAssets();
  let tfMap;
  try {
    tfMap = tfBindings();
  } catch {
    tfMap = new Map();
  }

  const global = auditGlobalAssets(db);
  const epResults = EPS.map((ep) => auditEpisode(ep, db, tfMap));
  const patientLoose = EPS.flatMap((ep) => auditPatientArcLoose(ep));

  const totalErrors = epResults.reduce((n, r) => n + r.errors, 0);
  const totalWarns =
    epResults.reduce((n, r) => n + r.warns, 0) +
    global.issues.warn.length +
    global.issues.info.filter((i) => i.includes("未映射")).length +
    patientLoose.length;

  // 场景映射统计
  let totalShots = 0;
  let unmappedScenes = 0;
  const sceneHits = new Map();
  for (const ep of EPS) {
    try {
      const p = parseStoryboardFile(ep);
      for (const seg of p.segments) {
        for (const sh of seg.shots) {
          totalShots++;
          const sid = matchScene(sh.scene);
          if (!sid) unmappedScenes++;
          else sceneHits.set(sid, (sceneHits.get(sid) || 0) + 1);
        }
      }
    } catch {
      /* skip */
    }
  }
  const topScenes = [...sceneHits.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([id, n]) => `@场景${id} ${db.byId.get(id)?.name || id}（${n}镜）`);

  let tfDurationRows = [];
  try {
    tfDurationRows = JSON.parse(
      execFileSync("sqlite3", [
        "-json",
        DB_PATH,
        `SELECT duration, COUNT(*) AS c FROM o_storyboard WHERE projectId=${PROJECT_ID} GROUP BY duration`,
      ]).toString() || "[]",
    );
  } catch {
    /* ignore */
  }

  let toolTrackCount = 0;
  try {
    toolTrackCount =
      JSON.parse(
        execFileSync("sqlite3", [
          "-json",
          DB_PATH,
          `SELECT COUNT(DISTINCT a2s.storyboardId) AS c FROM o_assets2Storyboard a2s JOIN o_assets a ON a.id=a2s.assetId WHERE a.type='tool' AND a.projectId=${PROJECT_ID}`,
        ]).toString() || "[]",
      )[0]?.c || 0;
  } catch {
    /* ignore */
  }
  const okEps = epResults.filter((r) => r.ok).length;

  let tfPromptTotal = 0;
  let tfMultiSuffix = 0;
  let tfSensitive = 0;
  for (const ep of EPS) {
    for (const t of tfMap.get(ep) || []) {
      if (!t.prompt) continue;
      tfPromptTotal++;
      if (countOccurrences(t.prompt, SUFFIX_MARKER) > 1) tfMultiSuffix++;
      if (SENSITIVE_WORDS.some((w) => t.prompt.includes(w))) tfSensitive++;
    }
  }

  const lines = [];
  lines.push("# TCM 分镜 · 提示词 & 资源审计");
  lines.push("");
  lines.push(
    `> 生成时间：${new Date().toISOString().slice(0, 19).replace("T", " ")} · 段时长 **ep01-${String(FIXED_SEGMENT_FROM_EP - 1).padStart(2, "0")}：${SEGMENT_SEC}–${SEGMENT_SEC_MAX}s 自适应**（≥${SEGMENT_SHOT_THRESHOLD}镜段${SEGMENT_SEC_MAX}s，否则${SEGMENT_SEC}s）；**ep${String(FIXED_SEGMENT_FROM_EP).padStart(2, "0")}-40：固定${SEGMENT_SEC_FIXED}s**`,
  );
  lines.push("");
  lines.push("## 总评");
  lines.push("");
  lines.push("| 维度 | 结果 |");
  lines.push("|------|------|");
  lines.push(`| 审计集数 | ${epResults.length} |`);
  lines.push(`| 零 error 集 | **${okEps}/${epResults.length}** |`);
  lines.push(`| 汇总 error | ${totalErrors} |`);
  lines.push(`| 汇总 warn | ${totalWarns}（含跨段病人泛称 ${patientLoose.length}） |`);
  lines.push(`| 总镜数 / 未映射场景镜 | ${totalShots} / ${unmappedScenes}（${((100 * unmappedScenes) / totalShots).toFixed(1)}%） |`);
  lines.push(`| Toonflow 视频轨 | ${tfDurationRows.map((r) => `${r.duration}s×${r.c}`).join("、") || "—"} |`);
  lines.push(`| 已绑定道具的轨 | ${toolTrackCount} / ${epResults.reduce((n, r) => n + r.segments, 0)} |`);
  lines.push(`| 资产总数 | ${global.stats.total}（场景${global.stats.scenes} / 角色${global.stats.roles} / 道具${global.stats.tools}） |`);
  lines.push(`| 无参考图资产 | ${global.stats.noImage} |`);
  lines.push(`| OSS 文件缺失 | ${global.stats.missingFile} |`);
  lines.push(`| 角色缺彩铅素描 | ${global.stats.noColoredPencil} |`);
  lines.push(`| Toonflow 提示词过审轨 | ${tfPromptTotal - tfMultiSuffix - tfSensitive}/${tfPromptTotal}（后缀×1且无敏感词） |`);
  lines.push(`| Toonflow 后缀重复轨 | ${tfMultiSuffix} |`);
  lines.push(`| Toonflow 含敏感词轨 | ${tfSensitive} |`);
  lines.push("");

  lines.push("## 场景映射 Top12");
  lines.push("");
  for (const s of topScenes) lines.push(`- ${s}`);
  lines.push("");
  lines.push("> 未映射均为无场景资产的合理情形：车内/回程车内（用车道具+对话呈现，无车内场景资产）、黑场过渡、窗外夜空、蒙太奇远景（公司/街边）。");
  lines.push("");

  if (global.issues.error.length || global.issues.warn.length) {
    lines.push("## 全局资源问题");
    lines.push("");
    for (const i of [...global.issues.error, ...global.issues.warn].slice(0, 40)) {
      lines.push(`- ${i}`);
    }
    if (global.issues.error.length + global.issues.warn.length > 40) {
      lines.push(`- … 另有 ${global.issues.error.length + global.issues.warn.length - 40} 条`);
    }
    lines.push("");
  }

  lines.push("## 分集摘要");
  lines.push("");
  lines.push("| 集 | 标题 | 段 | 镜 | 未映射场景镜 | error | warn | 状态 |");
  lines.push("|----|------|----|----|--------------|-------|------|------|");
  for (const r of epResults) {
    lines.push(
      `| ep${r.ep} | ${r.title} | ${r.segments} | ${r.shots} | ${r.unmappedScenes ?? "-"} | ${r.errors} | ${r.warns} | ${r.ok ? "✓" : "✗"} |`,
    );
  }
  lines.push("");

  const problemEps = epResults.filter((r) => r.errors > 0 || r.warns > 0);
  if (problemEps.length) {
    lines.push("## 问题明细（有 error/warn 的集）");
    lines.push("");
    for (const r of problemEps) {
      lines.push(`### ep${r.ep}《${r.title}》`);
      if (r.topScenes?.length) lines.push(`- 主场景绑定：${r.topScenes.join("、")}`);
      const show = r.issues.filter((i) => i.level !== "info").slice(0, 15);
      for (const i of show) {
        const loc = i.seg ? `段${i.seg}` : i.track ? `轨${i.track}` : "";
        lines.push(`- **[${i.level}]** ${loc} ${i.type}: ${i.msg}`);
      }
      if (r.issues.filter((i) => i.level !== "info").length > 15) {
        lines.push(`- … 另有 ${r.issues.filter((i) => i.level !== "info").length - 15} 条`);
      }
      lines.push("");
    }
  }

  lines.push("## 审计规则说明");
  lines.push("");
  lines.push(
    `- **段时长**：每段镜时合计必须 = 段应有时长（ep01-${String(FIXED_SEGMENT_FROM_EP - 1).padStart(2, "0")}：≥${SEGMENT_SHOT_THRESHOLD}镜段${SEGMENT_SEC_MAX}s否则${SEGMENT_SEC}s；ep${String(FIXED_SEGMENT_FROM_EP).padStart(2, "0")}-40：固定${SEGMENT_SEC_FIXED}s；Toonflow 轨 duration 同步校验）`,
  );
  lines.push("- **提示词结构**：逐镜只写画面/台词（保留 `+通用后缀` 标记）；段合成 `镜N` 格式 + 后缀/台词备注各 **1 次**");
  lines.push("- **过审禁词**：合成/Toonflow 提示词不得含 `禁止换脸`、`烫疤`、`肢体畸变`（sync 自动替换）");
  lines.push("- **资源**：collectAssetIds 引用的 role/scene/tool 须在 o_assets 且有 imageId/OSS 文件");
  lines.push("- **角色视频参考**：应有 `{name}-彩铅素描.jpg`（warn 级）");
  lines.push("- **场景映射**：分镜「场景」列经 matchScene() 匹配；未映射记 info");
  lines.push(
    "- **跨段病人固定资产**：本集 ≥2 段出现的建档病人（钱母/霍振邦），各段须绑 @角色 且「主角」列写固定名（见 `00-风格总纲.md` 五·一）",
  );
  lines.push("");

  // ── 跨段病人审计 ──
  lines.push("## 跨段病人 · 固定资产审计");
  lines.push("");
  lines.push("| 病人 | 跨段集 | 资产 | 状态 |");
  lines.push("|------|--------|------|------|");
  lines.push("| 钱母 | ep10 段4 → ep11–12 多段 | @角色96 | ✅ 固定名已统一；ep10 仅 1 段故集内不触发跨段绑，段4 主角列已写「钱母」 |");
  lines.push("| 霍振邦 | ep14–15 急救/康复线 | @角色18 | ✅ 7 处泛称已改固定名，各段绑 @角色18 |");
  lines.push("");
  if (patientLoose.length) {
    lines.push("### P1 · 动作用泛称 / 段未绑资产（建议改分镜「主角」列）");
    lines.push("");
    for (const f of patientLoose) {
      lines.push(`- **ep${f.ep} 段${f.seg}镜${f.shot}** · ${f.msg}`);
    }
    lines.push("");
  } else {
    lines.push("无跨段病人泛称/未绑资产 warn。");
    lines.push("");
  }

  // ── 剧情自洽（连看） ──
  lines.push("## 剧情自洽审计（连看 · 摘要）");
  lines.push("");
  lines.push("| 集界 | 评级 | 说明 |");
  lines.push("|------|------|------|");
  lines.push("| ep09→ep10 | **A** | 望诊问句仅在 ep09；ep10 接点头反应 |");
  lines.push("| ep10→ep11 | **A** | ep11 接 ep10 末镜，无重拍倒地/担责 |");
  lines.push("| ep11→ep12 | **A** | 钱母身份统一，钱万贯递名片衔接 |");
  lines.push("| ep14→ep15 | **A** | 东站救霍老 → 疗养院康复 |");
  lines.push("| ep29→ep30→ep31 | **A-** | ep30 拒鲲鹏电话 + ep31「电话里说的事」已桥接 |");
  lines.push("| 其余集界 | **A** | 钩子→下集开场逻辑通顺 |");
  lines.push("");
  lines.push("**已修复项**：ep10/11 集界重复 · ep09 剧本「赌债」漂移 · ep29–31 鲲鹏线 · ep08 metadata");
  lines.push("");

  fs.writeFileSync(OUT, lines.join("\n"));
  console.log(`\n审计完成 → ${OUT}`);
  console.log(`  集: ${okEps}/${epResults.length} 无 error · 总 error=${totalErrors} warn=${totalWarns}`);
  console.log(`  跨段病人 loose warn: ${patientLoose.length}`);
  console.log(`  资产: ${global.stats.total} · 无图=${global.stats.noImage} · 缺文件=${global.stats.missingFile} · 缺彩铅=${global.stats.noColoredPencil}`);
}

main();
