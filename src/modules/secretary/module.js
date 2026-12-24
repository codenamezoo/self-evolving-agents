// Schedule, reminders and morning brief. Dates and times are decided by code only.

const TIME_STRING = { type: 'string', min: 1, max: 32 };
const DATE_STRING = { type: 'string', min: 10, max: 10 };

const EVENT_OUT = {
  type: 'object',
  fields: {
    id: { type: 'string', required: true, min: 1 },
    title: { type: 'string', required: true, min: 1, max: 300 },
    start: { ...TIME_STRING, required: true },
    end: TIME_STRING,
    all_day: { type: 'boolean', required: true },
    note: { type: 'string', max: 2000 },
    remind_minutes_before: { type: 'integer', min: 0, max: 10080 },
    reminded: { type: 'boolean' },
    createdAt: { type: 'string', min: 1 },
  },
};

export const declaration = {
  name: 'secretary',
  summary: 'User schedule, reminders and morning brief in the personal folder. No model calls.',
  slots: [],
  knobs: [
    {
      key: 'secretary.morning_brief',
      type: 'boolean',
      default: false,
      label: { en: 'Morning brief', ko: '아침 브리핑' },
    },
    {
      key: 'secretary.morning_brief_time',
      type: 'string',
      default: '08:00',
      label: { en: 'Morning brief time', ko: '아침 브리핑 시각' },
    },
    {
      key: 'secretary.default_remind_minutes',
      type: 'integer',
      min: 0,
      max: 1440,
      default: 10,
      label: { en: 'Remind before (minutes)', ko: '미리 알림(분)' },
    },
  ],
  capabilities: [
    {
      name: 'secretary.resolve_time',
      summary: 'Parse a Korean or English time expression into a local wall-clock start (and optional end).',
      input: {
        type: 'object',
        fields: {
          expression: { type: 'string', required: true, min: 1, max: 200 },
        },
      },
      output: {
        type: 'object',
        fields: {
          start: { type: 'string', required: true, min: 1, max: 32 },
          end: { type: 'string', min: 1, max: 32 },
          all_day: { type: 'boolean', required: true },
          matched: { type: 'string', required: true, min: 1, max: 200 },
        },
      },
    },
    {
      name: 'secretary.add',
      summary: 'Add a schedule event.',
      input: {
        type: 'object',
        fields: {
          title: { type: 'string', required: true, min: 1, max: 300 },
          start: { type: 'string', required: true, min: 1, max: 32 },
          end: { type: 'string', min: 1, max: 32 },
          note: { type: 'string', max: 2000 },
          remind_minutes_before: { type: 'integer', min: 0, max: 10080 },
        },
      },
      output: {
        type: 'object',
        fields: {
          id: { type: 'string', required: true, min: 1 },
          start: { type: 'string', required: true, min: 1, max: 32 },
          end: { type: 'string', min: 1, max: 32 },
          all_day: { type: 'boolean', required: true },
        },
      },
    },
    {
      name: 'secretary.list',
      summary: 'List events in a date range (default today through today+7).',
      input: {
        type: 'object',
        fields: {
          from: DATE_STRING,
          to: DATE_STRING,
        },
      },
      output: {
        type: 'object',
        fields: {
          events: { type: 'array', of: EVENT_OUT, required: true },
        },
      },
    },
    {
      name: 'secretary.update',
      summary: 'Update fields on an existing event. Changing start resets reminded.',
      input: {
        type: 'object',
        fields: {
          id: { type: 'string', required: true, min: 1 },
          title: { type: 'string', min: 1, max: 300 },
          start: { type: 'string', min: 1, max: 32 },
          end: { type: 'string', min: 1, max: 32 },
          note: { type: 'string', max: 2000 },
          remind_minutes_before: { type: 'integer', min: 0, max: 10080 },
        },
      },
      output: {
        type: 'object',
        fields: {
          id: { type: 'string', required: true, min: 1 },
        },
      },
    },
    {
      name: 'secretary.remove',
      summary: 'Remove an event by id.',
      input: {
        type: 'object',
        fields: {
          id: { type: 'string', required: true, min: 1 },
        },
      },
      output: {
        type: 'object',
        fields: {
          id: { type: 'string', required: true, min: 1 },
        },
      },
    },
    {
      name: 'secretary.brief',
      summary: 'Events for one local day, sorted by start.',
      input: {
        type: 'object',
        fields: {
          date: DATE_STRING,
        },
      },
      output: {
        type: 'object',
        fields: {
          date: { type: 'string', required: true, min: 10, max: 10 },
          events: { type: 'array', of: EVENT_OUT, required: true },
        },
      },
    },
  ],
};
