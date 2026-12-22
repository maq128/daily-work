'use strict';
// 定位词提取（§8.3）：在目标群聊天记录里唯一命中那条消息的短文本
//
// 回归示例：旧规则会从中文长消息中选出 'www' ——
//   "@成员丙(成员丙) 已经通过分批的方式完成了“秋季展览导览手册和 www 页面”的校对。"
// 原因：旧打分只奖励拉丁标识符，且 mixed 规则允许"纯拉丁"命中，于是一个三字母词压过了一整段中文原文。
// 新原则：**候选必须是原文的连续片段**（钉钉群搜索按原文子串命中），并且
//   1) 带结构的标识符（含数字 / 含 -_. / 长度≥5）最优
//   2) 中文连续-run 的 8~14 字窗口次优（长而独特，必命中）
//   3) 中英相邻片段（如 查看www页面）加分
//   4) 三字母裸词、低信息词、纯标点尾巴一律降权并标记 degraded，供 UI 提示可覆盖

const URL_RE = /https?:\/\/\S+/gi;
const MENTION_RE = /@[^@\s(（）]+[(（][^)）]*[)）]/g;
const MENTION_BARE_RE = /@[^\s@]{1,20}/g;
const IMG_RE = /\[(?:图片|视频|语音|文件)[^\]]*\](?:\(mediaId=[^)]*\))?/g;
const EMOJI_RE = /\[[^\[\]{1,8}\n]{1,8}\]/g;
const MEDIA_ID_RE = /\(mediaId=[^)]*\)/gi;
const NOISE = ['这个', '那个', '好的', '收到', '麻烦', '请问', '一下', '可以', '现在', '今天', '明天', '已经', '通过', '的方式', '然后', '这样', '如此'];

// 只剥"包装性"标点：引号/括号/句读/省略号/破折号。
// 保留 ASCII - . / _ 与中文顿号以外的部分，因为它们是标识符的一部分（demo-tool、issues.example.com）
const CJK_PUNCT = /[“”‘’『』「」【】（）｛｛｝〈〉《》、。，：；！？…·～—,;:!?"']/g;
const CJK = '[\\u4e00-\\u9fa5]';

const normalize = (s) => String(s || '')
  .replace(MEDIA_ID_RE, ' ')
  .replace(IMG_RE, ' ')
  .replace(URL_RE, ' ')
  .replace(EMOJI_RE, ' ')
  .replace(MENTION_RE, ' ')
  .replace(MENTION_BARE_RE, ' ')
  .replace(CJK_PUNCT, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const isIdentifierish = (t) => t.length >= 5 || /[0-9]/.test(t) || /[-_.\/]/.test(t);

// 纯链接/图片消息：整行 URL 被剥掉后什么文本都没了，但 URL 里的数字号、末段路径恰恰是最好的搜索词
// （例如带有 ?id=12345 参数的链接）
function fromUrl(text) {
  const urls = String(text || '').match(URL_RE) || [];
  const out = [];
  for (const u of urls) {
    const nums = u.match(/[0-9]{4,}/g);
    if (nums) for (const n of new Set(nums)) out.push({ text: n, kind: 'url-id', score: 96 });
    const segs = u.replace(/[?#].*$/, '').split('/').filter((x) => x && !/^https?:$/.test(x));
    let last = segs[segs.length - 1] || '';
    try { last = decodeURIComponent(last); } catch { /* 保留原始片段 */ }
    last = last.replace(/\.[A-Za-z0-9]{1,5}$/, '');
    if (last && /^[A-Za-z0-9一-龥_-]{4,}$/.test(last) && !out.some((o) => o.text === last)) {
      out.push({ text: last, kind: 'url-slug', score: 84 });
    }
  }
  return out;
}

// 中文连续片段：取 8~14 字窗口，长而独特者优先；短于 6 字的片段没有搜索价值
function cjkWindows(base, max = 6) {
  const runs = base.match(new RegExp(`${CJK}{6,}`, 'g')) || [];
  const out = [];
  const seen = new Set();
  for (const run of runs) {
    const pieces = run.length <= 14 ? [run] : [run.slice(0, 14), run.slice(Math.max(0, run.length - 14))];
    for (const p of pieces) {
      if (p.length < 6 || seen.has(p)) continue;
      seen.add(p);
      const noise = NOISE.reduce((n, w) => n + (p.includes(w) ? 1 : 0), 0);
      out.push({ text: p, kind: 'cjk', score: 78 + Math.min(p.length, 14) / 1.4 - noise * 22 });
    }
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

function candidates(text) {
  const base = normalize(text);
  if (!base) return [];
  const out = [];
  const scoreIdentifier = (t) => {
    let sc = 92;
    if (/[-_/.]/.test(t)) sc += 12;
    if (/[0-9]/.test(t)) sc += 10;
    if (new RegExp(CJK).test(t)) sc += 8;
    sc += Math.min(t.length, 24) / 2;
    return Math.round(sc);
  };

  const strong = base.match(/[A-Za-z][A-Za-z0-9._/-]{2,}|[0-9]{4,}|[A-Za-z][A-Za-z0-9._/-]{2,}[-_][A-Za-z0-9._/-]+/g);
  if (strong) for (const t of Array.from(new Set(strong)).slice(0, 6)) {
    out.push({ text: t, kind: 'identifier', score: isIdentifierish(t) ? scoreIdentifier(t) : 36 });
  }

  // 中英相邻（如 查看www页面）——要求两种文字都在，否则就是纯拉丁词
  const re = new RegExp(`${CJK}{2,}[A-Za-z][A-Za-z0-9._/-]{2,}|(?:^|\\s)[A-Za-z][A-Za-z0-9._/-]{3,}${CJK}{2,}`, 'g');
  const mixed = base.match(re);
  if (mixed) for (const m of Array.from(new Set(mixed)).slice(0, 4)) {
    const hasCJK = new RegExp(CJK).test(m);
    const hasLatin = /[A-Za-z]/.test(m);
    if (hasCJK && hasLatin) out.push({ text: m, kind: 'mixed', score: 88 + Math.min(m.length, 20) / 2 });
  }

  for (const w of cjkWindows(base)) out.push(w);

  const asciiWords = base.match(/[A-Za-z][A-Za-z0-9.]{4,}/g);
  if (asciiWords) for (const t of Array.from(new Set(asciiWords)).slice(0, 3)) {
    if (!out.some((o) => o.text === t)) out.push({ text: t, kind: 'latin', score: 76 });
  }

  const segs = base.split(' ').map((x) => x.trim()).filter((x) => x.length >= 6);
  for (const seg of segs.slice(0, 3)) {
    const noise = NOISE.reduce((n, w) => n + (seg.includes(w) ? 1 : 0), 0);
    out.push({ text: seg.slice(0, 15), kind: 'phrase', score: 56 - noise * 25 });
  }
  if (!out.length) out.push({ text: base.slice(0, 15), kind: 'fallback', score: 20 });

  const seen = new Set();
  return out
    .map((c) => ({ ...c, score: Math.round(c.score * 10) / 10 }))
    .sort((a, b) => b.score - a.score)
    .filter((c) => (c.text && !seen.has(c.text) ? (seen.add(c.text), true) : false));
}

const containsAny = (t) => NOISE.some((w) => String(t).includes(w));

function extract(text, { override = null, corpus = [] } = {}) {
  const base = normalize(text);
  const urlCandidates = fromUrl(text);
  if (!base) {
    if (urlCandidates.length) {
      const pick = urlCandidates.slice().sort((a, b) => b.score - a.score)[0];
      return { keyword: pick.text, kind: pick.kind, degraded: null, urlOnly: true, candidates: urlCandidates };
    }
    return { keyword: null, kind: null, degraded: 'no-text', candidates: [], urlOnly: false };
  }
  // URL 里的 id/slug 对"正文 + 一条链接"这种常见形态是最强候选，必须与文本候选一起参与打分
  // （早先只在整条都是链接时才用 url 候选，导致带说明文字的 issue 链接退化成中文泛句）
  const merged = candidates(text).concat(urlCandidates);
  const seen = new Set();
  const list = merged
    .filter((c) => (c.text && !seen.has(c.text) ? (seen.add(c.text), true) : false))
    .map((c) => {
      const dup = corpus.filter((line) => String(line || '').includes(c.text)).length;
      return { ...c, score: c.score - dup * 30 };
    })
    .sort((a, b) => b.score - a.score);

  const pick = override && override.trim() ? { text: override.trim(), kind: 'override', score: 100 } : list[0];
  let degraded = null;
  if (pick && pick.kind !== 'override') {
    const short = pick.text.length <= 4 && !/[0-9]{4,}/.test(pick.text);
    if (short) degraded = 'short';
    // 噪声词密度决定"搜出一堆无关命中"的风险，与片段长短无关：
    // 一长串中文若全是低信息词（麻烦/这个/看一下），同样不能当定位词。identifier 与含数字号豁免
    else if (pick.kind !== 'identifier' && !/[0-9]{3,}/.test(pick.text) && containsAny(pick.text)) degraded = 'noisy';
  }
  return {
    keyword: pick ? pick.text : null,
    kind: pick ? pick.kind : null,
    degraded,
    hint: degraded ? '可在详情里手工覆盖定位词，或改用"发送人 + 日期"在群内翻找' : null,
    candidates: list.slice(0, 5),
    urlOnly: false,
  };
}

module.exports = { extract, candidates, normalize, NOISE };
