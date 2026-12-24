import { randomUUID } from 'node:crypto';
import { localDay } from '../../core/clock.js';
import { resolveOffset, localParts, localToUtc, formatDate, pad2 } from './lib/local.js';
import { loadSchedule, saveSchedule } from './lib/store.js';
import { resolveTime, parseStoredTime, datePart, addDays } from './lib/time.js';

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function create(ctx) {
  const offset = () => resolveOffset(ctx);

  function fail(key, params) {
    return { status: 'failed', error: { key, params } };
  }

  function done(output, evidence) {
    const r = { status: 'done', output };
    if (evidence) r.evidence = evidence;
    return r;
  }

  function eventPublic(e) {
    const out = {
      id: e.id,
      title: e.title,
      start: e.start,
      all_day: e.all_day,
    };
    if (e.end !== undefined) out.end = e.end;
    if (e.note !== undefined) out.note = e.note;
    if (e.remind_minutes_before !== undefined) out.remind_minutes_before = e.remind_minutes_before;
    if (e.reminded !== undefined) out.reminded = e.reminded;
    if (e.createdAt !== undefined) out.createdAt = e.createdAt;
    return out;
  }

  async function run(capability, input) {
    switch (capability) {
      case 'secretary.resolve_time':
        return runResolve(input);
      case 'secretary.add':
        return runAdd(withTimes(input));
      case 'secretary.list':
        return runList(input);
      case 'secretary.update':
        return runUpdate(withTimes(input));
      case 'secretary.remove':
        return runRemove(input);
      case 'secretary.brief':
        return runBrief(input);
      default:
        return fail('module.crashed', { reason: `unknown capability ${capability}` });
    }
  }

  function runResolve(input) {
    const parsed = resolveTime(input.expression, ctx.now(), offset());
    if (!parsed) return fail('secretary.time_unclear', { expression: input.expression });
    const output = {
      start: parsed.start,
      all_day: parsed.all_day,
      matched: parsed.matched,
    };
    if (parsed.end !== undefined) output.end = parsed.end;
    return done(output);
  }

  // The usual lead, unless the event is sooner than that: "in 10 minutes" with a 10-minute lead
  // would remind at once (D-965 open defect). Then the reminder comes at the start time.
  function defaultLead(info) {
    const lead = ctx.setting('secretary.default_remind_minutes');
    const startUtc = localToUtc(info.y, info.m, info.d, info.H, info.M, offset());
    const minutesAway = (startUtc.getTime() - ctx.now().getTime()) / 60000;
    return minutesAway < lead ? 0 : lead;
  }

  // "2026-12-27 16:00" and "...T16:00:00" mean the stored form "2026-12-27T16:00"; smaller models write them.
  const stored = (v) => (typeof v === 'string' ? v.trim().replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::00(?:\.0+)?)?$/, '$1T$2') : v);
  function withTimes(input) {
    const out = { ...input };
    for (const k of ['start', 'end']) if (out[k] !== undefined) out[k] = stored(out[k]);
    return out;
  }

  function runAdd(input) {
    const startInfo = parseStoredTime(input.start);
    if (!startInfo) return fail('secretary.bad_time', { value: input.start });
    let end;
    if (input.end !== undefined) {
      const endInfo = parseStoredTime(input.end);
      if (!endInfo) return fail('secretary.bad_time', { value: input.end });
      if (input.end < input.start) return fail('secretary.bad_time', { value: input.end });
      end = input.end;
    }
    const all_day = startInfo.all_day;
    const event = {
      id: randomUUID(),
      title: input.title,
      start: input.start,
      all_day,
      createdAt: ctx.now().toISOString(),
    };
    if (end !== undefined) event.end = end;
    if (input.note !== undefined) event.note = input.note;
    if (!all_day) {
      event.remind_minutes_before = input.remind_minutes_before !== undefined
        ? input.remind_minutes_before
        : defaultLead(startInfo);
    } else if (input.remind_minutes_before !== undefined) {
      event.remind_minutes_before = input.remind_minutes_before;
    }

    const data = loadSchedule(ctx.dataDir);
    data.events.push(event);
    saveSchedule(ctx.dataDir, data);

    const output = { id: event.id, start: event.start, all_day };
    if (event.end !== undefined) output.end = event.end;
    return done(output);
  }

  function runList(input) {
    const off = offset();
    const today = localDay(ctx.now(), off);
    const fromDate = input.from || today;
    let toDate = input.to;
    if (!toDate) {
      const a = addDays(+today.slice(0, 4), +today.slice(5, 7), +today.slice(8, 10), 7);
      toDate = formatDate(a.y, a.m, a.d);
    }

    if (!parseStoredTime(fromDate)) return fail('secretary.bad_time', { value: fromDate });
    if (!parseStoredTime(toDate)) return fail('secretary.bad_time', { value: toDate });

    const data = loadSchedule(ctx.dataDir);
    const events = data.events
      .filter((e) => {
        const d = datePart(e.start);
        return d >= fromDate && d <= toDate;
      })
      .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
      .map(eventPublic);

    const evidence = events.map((e) => ({ kind: 'schedule', ref: e.id, title: e.title }));
    return done({ events }, evidence);
  }

  function runUpdate(input) {
    const data = loadSchedule(ctx.dataDir);
    const idx = data.events.findIndex((e) => e.id === input.id);
    if (idx < 0) return fail('secretary.not_found', { id: input.id });
    const event = { ...data.events[idx] };

    if (input.start !== undefined) {
      const info = parseStoredTime(input.start);
      if (!info) return fail('secretary.bad_time', { value: input.start });
      event.start = input.start;
      event.all_day = info.all_day;
      event.reminded = false;
    }
    if (input.end !== undefined) {
      if (!parseStoredTime(input.end)) return fail('secretary.bad_time', { value: input.end });
      event.end = input.end;
    }
    if (input.title !== undefined) event.title = input.title;
    if (input.note !== undefined) event.note = input.note;
    if (input.remind_minutes_before !== undefined) {
      event.remind_minutes_before = input.remind_minutes_before;
    }

    const endVal = event.end;
    if (endVal !== undefined && endVal < event.start) {
      return fail('secretary.bad_time', { value: endVal });
    }

    data.events[idx] = event;
    saveSchedule(ctx.dataDir, data);
    return done({ id: event.id });
  }

  function runRemove(input) {
    const data = loadSchedule(ctx.dataDir);
    const idx = data.events.findIndex((e) => e.id === input.id);
    if (idx < 0) return fail('secretary.not_found', { id: input.id });
    data.events.splice(idx, 1);
    saveSchedule(ctx.dataDir, data);
    return done({ id: input.id });
  }

  function runBrief(input) {
    const off = offset();
    const date = input.date || localDay(ctx.now(), off);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !parseStoredTime(date)) {
      return fail('secretary.bad_time', { value: date });
    }
    const data = loadSchedule(ctx.dataDir);
    const events = data.events
      .filter((e) => datePart(e.start) === date)
      .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
      .map(eventPublic);
    return done({ date, events });
  }

  async function tick(now) {
    const off = offset();
    const data = loadSchedule(ctx.dataDir);
    let dirty = false;

    // Reminders
    for (const event of data.events) {
      if (event.all_day) continue;
      if (event.remind_minutes_before === undefined || event.remind_minutes_before === null) continue;
      if (event.reminded) continue;
      const info = parseStoredTime(event.start);
      if (!info || info.all_day) continue;

      const startUtc = localToUtc(info.y, info.m, info.d, info.H, info.M, off);
      const remindAt = new Date(startUtc.getTime() - event.remind_minutes_before * 60 * 1000);
      const windowEnd = new Date(startUtc.getTime() + 60 * 60 * 1000);

      if (now.getTime() >= windowEnd.getTime()) {
        event.reminded = true;
        dirty = true;
        continue;
      }
      if (now.getTime() >= remindAt.getTime() && now.getTime() < windowEnd.getTime()) {
        ctx.notify({
          key: 'secretary.reminder',
          params: { title: event.title, time: `${pad2(info.H)}:${pad2(info.M)}` },
        });
        event.reminded = true;
        dirty = true;
      }
    }

    // Morning brief
    if (ctx.setting('secretary.morning_brief')) {
      const briefTime = ctx.setting('secretary.morning_brief_time');
      if (!HHMM.test(briefTime)) {
        ctx.ledger.append('bad_brief_time', { value: String(briefTime) });
      } else {
        const today = localDay(now, off);
        if (data.briefSentOn !== today) {
          const parts = localParts(now, off);
          const [bh, bm] = briefTime.split(':').map(Number);
          const mins = parts.H * 60 + parts.M;
          if (mins >= bh * 60 + bm) {
            const todays = data.events
              .filter((e) => datePart(e.start) === today)
              .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
            if (todays.length === 0) {
              ctx.notify({ key: 'secretary.brief_none' });
            } else {
              const firstTimed = todays.find((e) => !e.all_day);
              let first = '';
              if (firstTimed) {
                const t = firstTimed.start.slice(11, 16);
                first = `${t} ${firstTimed.title}`;
              }
              ctx.notify({
                key: 'secretary.brief_line',
                params: { count: todays.length, first },
              });
            }
            data.briefSentOn = today;
            dirty = true;
          }
        }
      }
    }

    if (dirty) saveSchedule(ctx.dataDir, data);
  }

  return { run, tick };
}
