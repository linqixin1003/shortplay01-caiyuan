#!/usr/bin/env python3
"""Pass 3: regenerate Seedance prompts 1:1 from table rows (source of truth)."""
import re, os, glob

BASE = os.path.dirname(os.path.abspath(__file__))

CHAR_ANCHOR = {
    "林北": "清瘦硬朗亚洲男34岁短寸黑发微乱右手背浅旧烫疤深灰夹克",
    "苏晚晴": "知性清丽亚洲女33岁长发束起白大褂或素雅连衣裙眼神温柔坚定",
    "林德山": "花白短发清癯老中医60+深色中式对襟衫沉稳",
    "周秀兰": "朴素农村母亲60岁碎花围裙慈祥坚韧拄拐",
    "林小宝": "圆脸大眼男孩7岁校服或简单童装天真",
    "陈曼玉": "精致妆容亚洲女32岁前期华服后期素净",
    "程啸天": "华贵唐装50+胸前挂玉油滑伪善",
    "周子轩": "精致西装38岁算计阴柔",
    "霍振邦": "精神矍铄老者70+唐装或中山装威严豪爽",
    "方慧琴": "雍容知性老太太68岁古玩圈气质",
    "钱万贯": "富态豪爽55岁商务装",
    "马奎": "商务西装技术VP前倨后恭",
    "陈总": "商务西装鲲鹏CEO前倨后恭",
    "陈志远": "商务西装鲲鹏CEO前倨后恭",
    "孙总": "竞品老板商务装得意张扬",
    "孙总_危": "竞品老板50+商务装脸色苍白虚弱（急救/转醒，非得意张扬）",
    "小杨": "年轻程序员黑眼圈商务休闲",
    "HR": "职场HR职业装",
    "女学徒": "年轻女医学生白大褂或便装认真",
    "钱母": "虚弱老太太70+病号服",
    "陈浩": "纨绔青年30+面色发黄手抖",
}

# 场景关键词 → 真实光影（真人剧写实，按剧情/天气/环境）。按优先级从高到低匹配。
SCENE_LIGHT = [
    (r'堂屋夜|林家堂屋夜|夜.*堂屋|夜暖油灯', "堂屋夜间暖黄油灯光·窗外墨蓝"),
    (r'老屋夜|夜灯|夜暖灯', "老宅夜间暖黄灯"),
    (r'正心堂.*夜|夜.*正心堂|传习堂.*夜', "夜间诊所暖黄室内灯"),
    (r'玉苍.*院子|玉苍院子|老家院子|林家院子|玉苍老屋|林家老屋|家门口', "南方乡村晴日侧逆光·暖土黄通透"),
    (r'堂屋|林家堂屋', "老宅堂屋自然光·暖木温润"),
    (r'梦中|林家老宅', "梦境写实·柔光低对比"),
    (r'蒙太奇', "蒙太奇自然光·段落统一"),
    (r'鲲鹏|作战室|大厂|庆功|会议室|工位|江滨高新|翼龙|公司门', "开放办公区冷白LED顶灯·屏幕冷光"),
    (r'谈话室', "办公室冷白顶光"),
    (r'正心堂|传习堂|旧街|匾下|药香|诊桌|诊室', "中医馆日间暖木光·自然光加暖灯"),
    (r'急诊|门诊大厅|中医院|医院门口|大厅地面|候诊|抢救室|观察室|大厅', "医院冷白荧光灯·监护仪绿光"),
    (r'病房|康复大厅|康复', "病房柔和日光·白墙"),
    (r'理疗', "理疗室暖木柔光"),
    (r'拍卖|论坛|会场|主会场|舞台|观众席|贵宾|发布|检测台|买家席|拍卖台|拍卖区|红毯|馆内|评审会|地面', "会场舞台聚光暖金·观众区压暗"),
    (r'宴会|商会|茶座|生日宴|宴席', "宴会厅水晶灯暖金"),
    (r'婚礼|民政局', "婚礼现场喜庆暖金光"),
    (r'法院|法庭|证物台', "法庭冷白顶光·木色肃穆"),
    (r'律师|律所|鼎昊|余党办公室|办公室', "办公区冷白顶光"),
    (r'东站|候车|站台|站口|火车站', "候车大厅高亮日光灯·清亮"),
    (r'演播厅|演播', "演播厅冷白聚光"),
    (r'养生会所|会所大堂|会所', "会所大堂暖光柔光"),
    (r'疗养|霍府|霍家', "疗养院柔和日光"),
    (r'钱家|别墅|客厅', "别墅居家暖光"),
    (r'直播|舆论场|网络舆论', "直播环形灯冷白打脸"),
    (r'村口.*夕|夕阳|黄昏', "黄昏低角度暖金光"),
    (r'村口', "村口日间自然光·暖土黄"),
    (r'藏书阁|文化站', "古旧藏书阁暖光"),
    (r'祖坟|青山', "户外自然光·阴郁肃穆"),
    (r'北里|出租屋|陈家', "老旧出租屋灰冷光"),
    (r'车内|回程车内', "车内夜灯冷暖混光"),
    (r'母校|操场|跑道', "操场日间自然光"),
    (r'道观|废厂|围档|邮局', "小镇室内自然光·质朴"),
]

def scene_light(scene_text):
    s = (scene_text or "").strip()
    if not s:
        return "自然光写实·35mm电影感"
    for pat, light in SCENE_LIGHT:
        if re.search(pat, s):
            return light
    return "自然光写实·35mm电影感"

def real_light_from_seg(seg_text):
    m = re.search(r'^\| \d+ \|[^\n]+', seg_text, re.M)
    if m:
        body = re.sub(r'^\| \d+ \| ', '', m.group(0).strip())
        cols = [c.strip() for c in body.split('|')]
        if len(cols) >= 8:
            return scene_light(cols[7])
    mt = re.search(r'【本段色调】([^｜\n]+)', seg_text)
    return mt.group(1).strip() if mt else "自然光写实·35mm电影感"

def anchor(protagonist, act=""):
    if not protagonist or protagonist.startswith("（"):
        return ""
    blob = (protagonist or "") + (act or "")
    found = []
    # 动作里出现但未列入主角列的角色，补锚点（最多共2个）
    extra_names = []
    for name in CHAR_ANCHOR:
        if name.endswith("_危"):
            continue
        if name in (act or "") and name not in (protagonist or ""):
            extra_names.append(name)
    scan_order = []
    for part in re.split(r"[、,，/]", protagonist):
        part = part.strip()
        if part:
            scan_order.append(part)
    for name in extra_names:
        if name not in scan_order:
            scan_order.append(name)

    def pick_anchor(name):
        base = name.split("（")[0].strip()
        if base == "孙总" and re.search(r"虚弱|转醒|栽倒|唇紫|捂胸|倒地|后怕|急救|青紫", act or ""):
            return CHAR_ANCHOR["孙总_危"]
        for key, a in CHAR_ANCHOR.items():
            if key.endswith("_危"):
                continue
            if key in base or base in key:
                return a
        return None

    for token in scan_order:
        a = pick_anchor(token)
        if a and a not in found:
            found.append(a)
        if len(found) >= 2:
            break
    return "角色锚点：" + "；".join(found[:2]) + "。" if found else ""

def parse_dialogue_prompt(dlg):
    if not dlg or dlg in ("—", "-"):
        return ""
    parts = []
    if "（中文配音）" in dlg or "（中文配音/画外）" in dlg:
        # keep as-is for prompt
        clean = dlg.replace("（中文配音/画外）", "").replace("（中文配音）", "")
        if "（OS）" in clean or "（画外）" in clean:
            parts.append(f"画外（OS）{clean.strip()}")
        else:
            parts.append(f"台词（中文配音）{clean.strip()}")
    elif "（仅显示不朗读）" in dlg or dlg.strip().startswith("屏") or dlg.strip().startswith("屏幕"):
        parts.append(f"（屏幕仅显示不朗读）")
    elif "（画外" in dlg:
        parts.append(f"画外{dlg}")
    return "".join(parts)

def row_to_prompt(n, row, canon):
    cols = [c.strip() for c in row.strip("|").split("|")]
    if len(cols) < 9:
        return f"{n}. 【电影质感写实·{canon}】场景，固定：画面。+通用后缀"
    _, jing, yun, zhu, act, dlg, sfx, light, scene = cols[:9]
    style = f"【电影质感写实·{canon}】"
    cam = f"{scene}，{jing}+{yun}"
    desc = f"{zhu}{act}"
    if desc:
        desc = f"{desc}。"
    anc = anchor(zhu, act)
    dlg_p = parse_dialogue_prompt(dlg)
    if dlg_p.startswith("台词") or dlg_p.startswith("画外"):
        dlg_p = dlg_p + " "
    elif "仅显示" in dlg_p:
        dlg_p = "屏幕内容不朗读。"
    sfx_p = f"音效：{sfx}。" if sfx and sfx not in ("—", "-") else "音效：留白。"
    light_p = f"光影：{light}。"
    return f"{n}. {style}{cam}：{desc}{anc}{dlg_p}{sfx_p}{light_p}+通用后缀"

def seedance_track(n):
    if n <= 2:
        return f"**Seedance 提交**：单轨（镜1–{n}）"
    mid = max(2, n // 2)
    return f"**Seedance 提交**：轨1（镜1–{mid}）+ 轨2（镜{mid+1}–{n}），段内光影一致，后期拼接为15s"

def process_segment(header, body):
    canon = real_light_from_seg(header + body)
    # extract table rows
    rows = []
    for line in body.split("\n"):
        if re.match(r'^\| \d+ \|', line):
            rows.append(line)
    if not rows:
        return header + body

    # rebuild table block
    func_m = re.search(r'【段落功能】([^\*]+)', header + body)
    func = func_m.group(1).strip() if func_m else ""
    table = f"""| # | 景别 | 运镜 | 主角 | 动作 | 台词 | 音效 | 光影 | 场景 |
|---|------|------|------|------|------|------|------|------|
"""
    for i, r in enumerate(rows, 1):
        cols = [c.strip() for c in r.strip("|").split("|")]
        if len(cols) >= 9:
            table += f"| {i} | {' | '.join(cols[1:9])} |\n"

    prompts = "**🎬 逐镜 Seedance 提示词**\n"
    for i, r in enumerate(rows, 1):
        prompts += row_to_prompt(i, r, canon) + "\n"
    prompts += "\n" + seedance_track(len(rows)) + "\n"

    title_m = re.match(r'(\n## 段\d+ · [^\n]+\n)', header)
    dur_m = re.search(r'\*\*【时长】15s[^\n]*', header + body)
    dur = dur_m.group(0) if dur_m else "**【时长】15s ｜【本段色调】自然光写实 ｜【段落功能】**"
    dur = re.sub(r'【本段色调】[^｜]*', f'【本段色调】{canon}', dur)
    title = title_m.group(1) if title_m else header
    seg_title_line = title.strip().split("\n")[-1] if title else "## 段"
    name = seg_title_line.replace("## ", "")

    return f"\n## {name}\n{dur}\n\n{table}\n{prompts}\n---\n"

def process_file(path):
    text = open(path, encoding="utf-8").read()
    ep = os.path.basename(path).replace("-分镜.md", "")

    # fix header
    if ep in ("ep01", "ep08", "ep40"):
        text = re.sub(
            r'> 本集 ~\d+s[^\n]*',
            '> 本集 ~75s = 5 段 × 15s（每段上限15s）· 后缀见 `00-Seedance粘贴后缀.md`',
            text, count=1
        )
    else:
        text = re.sub(
            r'> 本集 ~\d+s[^\n]*',
            '> 本集 ~60s = 4 段 × 15s（每段上限15s）· 后缀见 `00-Seedance粘贴后缀.md`',
            text, count=1
        )

    # split segments
    header_part = text.split("\n## 段")[0]
    seg_chunks = re.split(r'\n## 段', text)[1:]

    out = header_part.rstrip() + "\n"
    for chunk in seg_chunks:
        chunk = chunk.lstrip("\n")
        if not chunk.strip():
            continue
        # restore ## 段 prefix
        m = re.match(r'(\d+ · [^\n]+\n)([\s\S]*)', chunk)
        if not m:
            continue
        seg_header = "\n## 段" + m.group(1)
        seg_body = m.group(2)
        # trim at next segment or 制作备注
        seg_body = re.split(r'\n## 段|\n### 制作备注|\n## 📌', seg_body)[0]
        out += process_segment(seg_header, seg_body)

    # append 制作备注 if existed
    if "### 制作备注" in text:
        note = text[text.index("### 制作备注"):]
        note = re.split(r'\n## 📌', note)[0]
        out = out.rstrip("---\n") + "\n\n" + note.strip() + "\n"
    if "## 📌" in text and "## 📌" not in out:
        out += "\n" + text[text.index("## 📌"):]

    open(path, "w", encoding="utf-8").write(out)

if __name__ == "__main__":
    for p in sorted(glob.glob(os.path.join(BASE, "ep*-分镜.md"))):
        process_file(p)
        print("P3", os.path.basename(p))
