// Settings the person asks for in the chat ("remind me 30 minutes before") change at once, like the
// Settings page would — only on the person's own request, and never the doors that stay on that page:
// the model, search service, budgets, port, Telegram and everything about changing the app itself.
export const CHAT_LOCKED = /^(core\.model\.|core\.search\.|core\.budget\.|core\.port$|core\.push\.|core\.language$|repair\.)/;

function failed(key, params) {
  return { status: 'failed', error: { key, params } };
}

// "true" / "30" / "07:30" -> the knob's own type
export function asKnobValue(knob, text) {
  const t = String(text).trim();
  if (knob.type === 'boolean') {
    if (/^(true|on|yes|1|켜|켬|예|네)$/i.test(t)) return true;
    if (/^(false|off|no|0|꺼|끔|아니)$/i.test(t)) return false;
    return undefined;
  }
  if (knob.type === 'integer') return /^-?\d+$/.test(t) ? Number(t) : undefined;
  return t;
}

export function create(ctx) {
  return {
    async run(capability, input, job) {
      if (capability !== 'core.change_setting') return failed('module.crashed', { reason: `unknown capability ${capability}` });
      if (!job || job.origin !== 'user') return failed('core.setting_not_asked', { key: input.key });
      // The window's label is also a name for the setting ("미리 알림(분)"): the model may pass either.
      // ...or a key with a made-up end or a missing one ("secretary.morning_brief_enabled"), when exactly one knob fits.
      const knob = ctx.settings.knob(input.key) || ctx.settings.byLabel(input.key) || ctx.settings.byPrefix(input.key);
      if (!knob) return failed('core.setting_unknown', { key: input.key });
      input = { ...input, key: knob.key };
      if (CHAT_LOCKED.test(input.key)) return failed('core.setting_locked', { key: input.key });
      const value = asKnobValue(knob, input.value);
      if (value === undefined) return failed('core.setting_bad', { key: input.key, value: input.value });
      const before = ctx.settings.get(input.key);
      try {
        ctx.settings.set(input.key, value);
      } catch (e) {
        return failed('core.setting_bad', { key: input.key, value: `${input.value} (${String(e.message).slice(0, 120)})` });
      }
      ctx.ledger.append('setting_changed', { key: input.key, by: 'chat' });
      const label = (knob.label && (knob.label[ctx.settings.get('core.language')] || knob.label.en)) || input.key;
      return { status: 'done', output: { key: input.key, label, before: String(before), after: String(value) } };
    },
  };
}
