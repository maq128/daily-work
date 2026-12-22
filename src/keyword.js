'use strict';
// 钉钉群搜索支持空格分隔的多个关键词，各段都命中即可。
// 因此定位词直接取正文清洗结果：去掉提及、链接、媒体占位、表情标记和标点，
// 保留文字与数字，用空格分词，并限制总长度。
const MAX_KEYWORD_LENGTH = 48;
const URL_RE = /https?:\/\/\S+/gi;
const MENTION_RE = /@[^@\s(（）]+[(（][^)）]*[)）]/g;
const MENTION_BARE_RE = /@[^\s@]{1,20}/g;
const IMG_RE = /\[(?:图片|视频|语音|文件)[^\]]*\](?:\(mediaId=[^)]*\))?/g;
const EMOJI_RE = /\[[^\[\]{1,8}\n]{1,8}\]/g;
const MEDIA_ID_RE = /\(mediaId=[^)]*\)/gi;

function normalize(text) {
  return String(text || '')
    .replace(MEDIA_ID_RE, ' ')
    .replace(IMG_RE, ' ')
    .replace(URL_RE, ' ')
    .replace(EMOJI_RE, ' ')
    .replace(MENTION_RE, ' ')
    .replace(MENTION_BARE_RE, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function limitLength(cleaned, max = MAX_KEYWORD_LENGTH) {
  const chars = Array.from(cleaned);
  if (chars.length <= max) return cleaned;
  let result = '';
  for (const token of cleaned.split(' ')) {
    const next = result ? `${result} ${token}` : token;
    if (Array.from(next).length <= max) {
      result = next;
      continue;
    }
    if (!result) result = Array.from(token).slice(0, max).join('');
    break;
  }
  return result.trim();
}

function fromUrl(text) {
  const urls = String(text || '').match(URL_RE) || [];
  const out = [];
  for (const url of urls) {
    const numbers = url.match(/[0-9]{4,}/g) || [];
    for (const number of new Set(numbers)) out.push({ text: number, kind: 'url-id', score: 96 });
    const pathPart = url.replace(/[?#].*$/, '');
    const segments = pathPart.split('/').filter((part) => part && !/^https?:$/.test(part));
    let last = segments[segments.length - 1] || '';
    try { last = decodeURIComponent(last); } catch { /* 保留原值 */ }
    last = last.replace(/\.[A-Za-z0-9]{1,5}$/, '');
    if (last && /^[A-Za-z0-9\u4e00-\u9fa5_-]{4,}$/.test(last) && !out.some((item) => item.text === last)) {
      out.push({ text: last, kind: 'url-slug', score: 84 });
    }
  }
  return out;
}

function extract(text) {
  const cleaned = normalize(text);
  if (cleaned) {
    const keyword = limitLength(cleaned);
    const compactLength = Array.from(keyword.replace(/\s+/g, '')).length;
    const short = compactLength <= 4 && !/[0-9]{4,}/.test(keyword);
    return {
      keyword,
      kind: 'cleaned',
      degraded: short ? 'short' : null,
      hint: short ? '定位词较短，可结合发送人 + 日期查找' : null,
      candidates: [{ text: keyword, kind: 'cleaned', score: 100 }],
      urlOnly: false,
    };
  }
  const urlCandidates = fromUrl(text).sort((a, b) => b.score - a.score);
  if (urlCandidates.length) {
    const pick = urlCandidates[0];
    return {
      keyword: pick.text,
      kind: pick.kind,
      degraded: null,
      hint: null,
      candidates: urlCandidates,
      urlOnly: true,
    };
  }
  return {
    keyword: null,
    kind: null,
    degraded: 'no-text',
    hint: '该消息没有可搜索文本，进群后可按发送人 + 日期查找',
    candidates: [],
    urlOnly: false,
  };
}

function candidates(text) {
  const result = extract(text);
  return result.keyword ? [{ text: result.keyword, kind: result.kind, score: 100 }] : [];
}

module.exports = { extract, candidates, normalize, MAX_KEYWORD_LENGTH };
