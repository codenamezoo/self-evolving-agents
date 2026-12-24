// Pure code parser for Korean and English schedule expressions.
// Never guesses: anything not fully understood returns null.

import {
  localParts,
  formatDate,
  formatDateTime,
  addDays,
  mondayOf,
  nthWeekdayOfMonth,
  isRealDate,
  daysInMonth,
} from './local.js';

const KO_WEEKDAY = {
  월: 0, 월요일: 0,
  화: 1, 화요일: 1,
  수: 2, 수요일: 2,
  목: 3, 목요일: 3,
  금: 4, 금요일: 4,
  토: 5, 토요일: 5,
  일: 6, 일요일: 6,
};

const EN_WEEKDAY = {
  monday: 0, mon: 0,
  tuesday: 1, tue: 1, tues: 1,
  wednesday: 2, wed: 2,
  thursday: 3, thu: 3, thur: 3, thurs: 3,
  friday: 4, fri: 4,
  saturday: 5, sat: 5,
  sunday: 6, sun: 6,
};

const EN_MONTH = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

const KO_ORDINAL_WEEK = { 첫째: 1, 둘째: 2, 셋째: 3, 넷째: 4, 마지막: -1 };
const EN_ORDINAL = { first: 1, second: 2, third: 3, fourth: 4, last: -1 };

/**
 * Parse expression relative to local now.
 * @returns {{ start: string, end?: string, all_day: boolean, matched: string } | null}
 */
export function resolveTime(expression, now, offsetMinutes) {
  if (typeof expression !== 'string') return null;
  const original = expression.trim();
  if (!original || original.length > 200) return null;

  const parts = localParts(now, offsetMinutes);
  const today = { y: parts.y, m: parts.m, d: parts.d };
  const nowHM = parts.H * 60 + parts.M;

  const rel = parseRelative(original, now, offsetMinutes);
  if (rel) return { ...rel, matched: original };

  // Try Korean first when Hangul is present, else English; fall through.
  const hasHangul = /[가-힣]/.test(original);
  const result = hasHangul
    ? parseKorean(original, today, nowHM, parts)
    : parseEnglish(original, today, nowHM, parts) || parseKorean(original, today, nowHM, parts);

  if (!result) return null;
  return { ...result, matched: original };
}

// From now: "지금", "10분 뒤", "2시간 후에", "1시간 반 뒤", "now", "in 20 minutes", "2 hours from now".
function parseRelative(text, now, offsetMinutes) {
  const s = text.replace(/\s+/g, ' ').trim().toLowerCase();
  let minutes = null;
  if (/^(지금|현재|바로 지금|now|right now)$/.test(s)) minutes = 0;
  if (minutes === null) {
    const m = s.match(/^(?:(\d{1,3}) ?시간 ?(반)? ?)?(?:(\d{1,4}) ?분 ?)?(?:뒤|후)(?:에)?$/);
    if (m && (m[1] || m[3])) minutes = (+(m[1] || 0)) * 60 + (m[2] ? 30 : 0) + (+(m[3] || 0));
  }
  if (minutes === null) {
    const m = s.match(/^(?:in )?(\d{1,4}) ?(minutes?|mins?|hours?|hrs?)(?: from now| later)?$/);
    if (m && (s.startsWith('in ') || / from now$| later$/.test(s))) minutes = +m[1] * (/^h/.test(m[2]) ? 60 : 1);
  }
  if (minutes === null || minutes > 60 * 24 * 31) return null;
  const p = localParts(new Date(now.getTime() + minutes * 60000), offsetMinutes);
  return { start: formatDateTime(p.y, p.m, p.d, p.H, p.M), all_day: false };
}

function parseKorean(text, today, nowHM, parts) {
  let s = text.replace(/\s+/g, ' ').trim();
  let date = null;
  let time = null;
  let consumed = false;

  // YYYY-MM-DD
  {
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(.*)$/);
    if (m && isRealDate(+m[1], +m[2], +m[3])) {
      date = { y: +m[1], m: +m[2], d: +m[3] };
      s = m[4].trim();
      consumed = true;
    }
  }

  // 다음 달 첫째/… 주 요일
  if (!date) {
    const m = s.match(/^다음\s*달\s*(첫째|둘째|셋째|넷째|마지막)\s*주\s*(월요일|화요일|수요일|목요일|금요일|토요일|일요일|월|화|수|목|금|토|일)(.*)$/);
    if (m) {
      let y = today.y;
      let mo = today.m + 1;
      if (mo > 12) { mo = 1; y += 1; }
      const nth = KO_ORDINAL_WEEK[m[1]];
      const wd = KO_WEEKDAY[m[2]];
      const hit = nthWeekdayOfMonth(y, mo, wd, nth);
      if (!hit) return null;
      date = hit;
      s = m[3].trim();
      consumed = true;
    }
  }

  // N월 N일
  if (!date) {
    const m = s.match(/^(\d{1,2})\s*월\s*(\d{1,2})\s*일(.*)$/);
    if (m) {
      const mo = +m[1];
      const d = +m[2];
      let y = today.y;
      if (!isRealDate(y, mo, d)) return null;
      const cand = formatDate(y, mo, d);
      const todayStr = formatDate(today.y, today.m, today.d);
      if (cand < todayStr) {
        y += 1;
        if (!isRealDate(y, mo, d)) return null;
      }
      date = { y, m: mo, d };
      s = m[3].trim();
      consumed = true;
    }
  }

  // 이번/다음/다다음 주 + 요일
  if (!date) {
    const m = s.match(/^(이번|다음|다다음)\s*주\s*(월요일|화요일|수요일|목요일|금요일|토요일|일요일|월|화|수|목|금|토|일)(.*)$/);
    if (m) {
      const mon = mondayOf(today.y, today.m, today.d);
      const weekOffset = m[1] === '이번' ? 0 : m[1] === '다음' ? 1 : 2;
      const base = addDays(mon.y, mon.m, mon.d, weekOffset * 7);
      const wd = KO_WEEKDAY[m[2]];
      date = addDays(base.y, base.m, base.d, wd);
      s = m[3].trim();
      consumed = true;
    }
  }

  // Relative day words
  if (!date) {
    const rel = [
      [/^오늘(.*)$/, 0],
      [/^내일(.*)$/, 1],
      [/^모레(.*)$/, 2],
      [/^글피(.*)$/, 3],
      [/^어제(.*)$/, -1],
    ];
    for (const [re, n] of rel) {
      const m = s.match(re);
      if (m) {
        date = addDays(today.y, today.m, today.d, n);
        s = m[1].trim();
        consumed = true;
        break;
      }
    }
  }

  // N일 뒤/후, N주 뒤
  if (!date) {
    let m = s.match(/^(\d+)\s*일\s*(?:뒤|후)(.*)$/);
    if (m) {
      date = addDays(today.y, today.m, today.d, +m[1]);
      s = m[2].trim();
      consumed = true;
    } else {
      m = s.match(/^(\d+)\s*주\s*뒤(.*)$/);
      if (m) {
        date = addDays(today.y, today.m, today.d, +m[1] * 7);
        s = m[2].trim();
        consumed = true;
      }
    }
  }

  // Bare weekday (= next such day, today excluded)
  if (!date) {
    const m = s.match(/^(월요일|화요일|수요일|목요일|금요일|토요일|일요일|월|화|수|목|금|토|일)(.*)$/);
    if (m) {
      const token = m[1];
      const rest = m[2];
      // Lone "일" before a digit is a day-of-month fragment, not Sunday.
      const ok = !(token === '일' && /^\d/.test(rest));
      if (ok && KO_WEEKDAY[token] !== undefined) {
        const wd = KO_WEEKDAY[token];
        const delta = ((wd - parts.weekday + 7) % 7) || 7;
        date = addDays(today.y, today.m, today.d, delta);
        s = rest.trim();
        consumed = true;
      }
    }
  }

  // Time part
  const timeResult = parseKoreanTime(s);
  if (timeResult) {
    time = timeResult.time;
    s = timeResult.rest;
  }

  if (!consumed && !time) return null;
  if (s !== '') return null;

  return buildResult(date, time, today, nowHM);
}

function parseKoreanTime(s) {
  s = s.trim();
  if (!s) return null;

  // 정오 / 자정
  if (/^정오$/.test(s)) return { time: { H: 12, M: 0 }, rest: '' };
  if (/^자정$/.test(s)) return { time: { H: 0, M: 0 }, rest: '' };

  // 아침 alone
  if (/^아침$/.test(s)) return { time: { H: 9, M: 0 }, rest: '' };

  // Period + optional time
  let period = null; // 'am' | 'pm' | 'morning_default'
  let rest = s;

  const periodMatch = rest.match(/^(아침|오전|오후|저녁|밤|새벽)\s*(.*)$/);
  if (periodMatch) {
    const p = periodMatch[1];
    rest = periodMatch[2].trim();
    if (p === '아침') period = rest ? 'am' : 'morning_default';
    else if (p === '오전' || p === '새벽') period = 'am';
    else if (p === '오후' || p === '저녁' || p === '밤') period = 'pm';
    if (!rest && period === 'morning_default') return { time: { H: 9, M: 0 }, rest: '' };
    if (!rest) return null; // period alone without default
  }

  // HH:MM
  {
    const m = rest.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (m) return { time: { H: +m[1], M: +m[2] }, rest: '' };
  }

  // N시 [반 | M분]
  {
    const m = rest.match(/^(\d{1,2})\s*시\s*(?:(\d{1,2})\s*분|반)?$/);
    if (m) {
      let H = +m[1];
      let M = 0;
      if (rest.includes('반')) M = 30;
      else if (m[2] !== undefined) M = +m[2];
      if (H < 0 || H > 24 || M < 0 || M > 59) return null;
      if (H === 24 && M === 0) { H = 0; }
      else if (H === 24) return null;
      if (period === 'pm' && H >= 1 && H <= 11) H += 12;
      if (period === 'am' && H === 12) H = 0;
      if (H === 12 && period === 'pm') H = 12;
      if (H > 23) return null;
      return { time: { H, M }, rest: '' };
    }
  }

  return null;
}

function parseEnglish(text, today, nowHM, parts) {
  let s = text.replace(/\s+/g, ' ').trim();
  // Lowercase for matching but keep original structure
  const lower = s.toLowerCase();
  let date = null;
  let time = null;

  // first|… Monday of next month
  {
    const m = lower.match(/^(first|second|third|fourth|last)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+of\s+next\s+month(.*)$/);
    if (m) {
      let y = today.y;
      let mo = today.m + 1;
      if (mo > 12) { mo = 1; y += 1; }
      const hit = nthWeekdayOfMonth(y, mo, EN_WEEKDAY[m[2]], EN_ORDINAL[m[1]]);
      if (!hit) return null;
      date = hit;
      s = s.slice(s.length - m[3].length).trim();
    }
  }

  // YYYY-MM-DD
  if (!date) {
    const m = lower.match(/^(\d{4})-(\d{2})-(\d{2})(.*)$/);
    if (m && isRealDate(+m[1], +m[2], +m[3])) {
      date = { y: +m[1], m: +m[2], d: +m[3] };
      s = takeRemainder(text, lower, m[4]);
    }
  }

  // Month day: Dec 15 / December 15 / 15 December
  if (!date) {
    let m = lower.match(/^(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+(\d{1,2})(?:st|nd|rd|th)?(.*)$/);
    if (m) {
      const mo = EN_MONTH[m[1]];
      const d = +m[2];
      date = monthDayThisOrNext(today, mo, d);
      if (!date) return null;
      s = takeRemainder(text, lower, m[3]);
    } else {
      m = lower.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)(.*)$/);
      if (m) {
        const mo = EN_MONTH[m[2]];
        const d = +m[1];
        date = monthDayThisOrNext(today, mo, d);
        if (!date) return null;
        s = takeRemainder(text, lower, m[3]);
      }
    }
  }

  // this|next <weekday>
  if (!date) {
    const m = lower.match(/^(this|next)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(.*)$/);
    if (m) {
      const mon = mondayOf(today.y, today.m, today.d);
      const weekOffset = m[1] === 'this' ? 0 : 1;
      const base = addDays(mon.y, mon.m, mon.d, weekOffset * 7);
      date = addDays(base.y, base.m, base.d, EN_WEEKDAY[m[2]]);
      s = takeRemainder(text, lower, m[3]);
    }
  }

  // today / tomorrow / yesterday
  if (!date) {
    const rel = [
      [/^today\b(.*)$/, 0],
      [/^tomorrow\b(.*)$/, 1],
      [/^yesterday\b(.*)$/, -1],
    ];
    for (const [re, n] of rel) {
      const m = lower.match(re);
      if (m) {
        date = addDays(today.y, today.m, today.d, n);
        s = takeRemainder(text, lower, m[1]);
        break;
      }
    }
  }

  // in N days/weeks
  if (!date) {
    let m = lower.match(/^in\s+(\d+)\s+days?(.*)$/);
    if (m) {
      date = addDays(today.y, today.m, today.d, +m[1]);
      s = takeRemainder(text, lower, m[2]);
    } else {
      m = lower.match(/^in\s+(\d+)\s+weeks?(.*)$/);
      if (m) {
        date = addDays(today.y, today.m, today.d, +m[1] * 7);
        s = takeRemainder(text, lower, m[2]);
      }
    }
  }

  // Bare weekday
  if (!date) {
    const m = lower.match(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b(.*)$/);
    if (m) {
      const wd = EN_WEEKDAY[m[1]];
      const delta = ((wd - parts.weekday + 7) % 7) || 7;
      date = addDays(today.y, today.m, today.d, delta);
      s = takeRemainder(text, lower, m[2]);
    }
  }

  const timeResult = parseEnglishTime(s.trim());
  if (timeResult) {
    time = timeResult.time;
    s = timeResult.rest;
  }

  // Pure time with no date word is OK
  if (!date && !time) return null;
  if (s.trim() !== '') return null;

  return buildResult(date, time, today, nowHM);
}

function takeRemainder(original, lower, lowerRemainder) {
  // lowerRemainder is the unmatched suffix of `lower`; map back by length.
  const trimmed = original.replace(/\s+/g, ' ').trim();
  const cut = lower.length - lowerRemainder.length;
  return trimmed.slice(cut).trim();
}

function monthDayThisOrNext(today, mo, d) {
  let y = today.y;
  if (!isRealDate(y, mo, d)) return null;
  const cand = formatDate(y, mo, d);
  const todayStr = formatDate(today.y, today.m, today.d);
  if (cand < todayStr) {
    y += 1;
    if (!isRealDate(y, mo, d)) return null;
  }
  return { y, m: mo, d };
}

function parseEnglishTime(s) {
  s = s.trim();
  if (!s) return null;
  const lower = s.toLowerCase();

  // leading "at "
  let rest = lower.replace(/^at\s+/, '');

  if (rest === 'noon') return { time: { H: 12, M: 0 }, rest: '' };
  if (rest === 'midnight') return { time: { H: 0, M: 0 }, rest: '' };
  if (rest === 'morning') return { time: { H: 9, M: 0 }, rest: '' };
  if (rest === 'evening') return { time: { H: 19, M: 0 }, rest: '' };

  // 3:30 pm / 3pm / 15:00
  {
    const m = rest.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
    if (m) {
      let H = +m[1];
      const M = m[2] !== undefined ? +m[2] : 0;
      const ap = m[3];
      if (M > 59) return null;
      if (ap === 'pm') {
        if (H < 1 || H > 12) return null;
        if (H !== 12) H += 12;
      } else if (ap === 'am') {
        if (H < 1 || H > 12) return null;
        if (H === 12) H = 0;
      } else {
        // 24h or plain hour
        if (H > 23) return null;
        // Plain "3" without am/pm is unclear — require :mm for 24h or am/pm.
        // But "15:00" has minutes. Plain hour without am/pm: only accept if looks 24h with :mm
        if (m[2] === undefined) return null;
      }
      return { time: { H, M }, rest: '' };
    }
  }

  return null;
}

function buildResult(date, time, today, nowHM) {
  if (!date && !time) return null;

  if (!date) {
    // Time without date: today if still ahead, else tomorrow.
    const mins = time.H * 60 + time.M;
    date = mins > nowHM ? { ...today } : addDays(today.y, today.m, today.d, 1);
  }

  if (!time) {
    return { start: formatDate(date.y, date.m, date.d), all_day: true };
  }

  return {
    start: formatDateTime(date.y, date.m, date.d, time.H, time.M),
    all_day: false,
  };
}

/** Validate stored wall-clock string; returns { all_day } or null. */
export function parseStoredTime(value) {
  if (typeof value !== 'string') return null;
  const day = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (day) {
    const y = +day[1];
    const m = +day[2];
    const d = +day[3];
    if (!isRealDate(y, m, d)) return null;
    return { all_day: true, y, m, d, H: 0, M: 0 };
  }
  const dt = value.match(/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/);
  if (dt) {
    const y = +dt[1];
    const m = +dt[2];
    const d = +dt[3];
    const H = +dt[4];
    const M = +dt[5];
    if (!isRealDate(y, m, d)) return null;
    return { all_day: false, y, m, d, H, M };
  }
  return null;
}

export function datePart(stored) {
  return stored.slice(0, 10);
}

export { daysInMonth, isRealDate, formatDate, formatDateTime, addDays };
