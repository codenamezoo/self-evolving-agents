// Memory: the only writer of what the user's system remembers.
export const declaration = {
  name: 'memory',
  summary: 'Stores records, knowledge pages and cards; recalls them by text search.',
  slots: [],
  knobs: [
    {
      key: 'memory.recall_max',
      type: 'integer',
      min: 1,
      max: 50,
      default: 10,
      label: { en: 'Items per recall', ko: '찾기마다 보이는 개수' },
    },
  ],
  capabilities: [
    {
      name: 'memory.save',
      summary: 'Append a dated record note. Something that looks like a password, card number or key is kept only after the person says yes when asked; set confirmed true only after that yes.',
      input: {
        type: 'object',
        fields: {
          text: { type: 'string', required: true, min: 1, max: 20000 },
          when: { type: 'string' },
          tags: { type: 'array', of: { type: 'string' } },
          confirmed: { type: 'boolean' },
        },
      },
      output: {
        type: 'object',
        fields: {
          id: { type: 'string', required: true },
          when: { type: 'string', required: true },
          text: { type: 'string', required: true },
        },
      },
    },
    {
      name: 'memory.recall',
      summary: 'Search stored memory by text (the person\'s notes, diary and knowledge pages such as their profile). Use a few key words; query "*" lists everything stored, newest first.',
      input: {
        type: 'object',
        fields: {
          query: { type: 'string', required: true, min: 1, max: 500 },
          kinds: {
            type: 'array',
            of: { type: 'string', enum: ['record', 'knowledge', 'card'] },
          },
          since: { type: 'string' },
          until: { type: 'string' },
          max: { type: 'integer', min: 1, max: 50 },
        },
      },
      output: {
        type: 'object',
        fields: {
          items: {
            type: 'array',
            required: true,
            of: {
              type: 'object',
              fields: {
                kind: { type: 'string', required: true, enum: ['record', 'knowledge', 'card'] },
                id: { type: 'string', required: true },
                title: { type: 'string' },
                when: { type: 'string' },
                text: { type: 'string', required: true },
                snippet: { type: 'string', required: true },
              },
            },
          },
        },
      },
    },
    {
      name: 'memory.know',
      summary: 'Write or update a knowledge page for a topic that stays true: facts about the person (profile, health, family, preferences) or a standing instruction ("from now on …"). Every later request sees these pages. The new text replaces the page, so keep what still holds and drop what changed. A standing instruction only shapes how the existing abilities are used; it cannot add an ability or make the app enforce something — for that, propose a change to the app. A password, card number or key is kept only after the person says yes when asked; set confirmed true only after that yes.',
      input: {
        type: 'object',
        fields: {
          topic: { type: 'string', required: true, min: 1, max: 200 },
          text: { type: 'string', required: true, min: 1, max: 50000 },
          confirmed: { type: 'boolean' },
        },
      },
      output: {
        type: 'object',
        fields: {
          slug: { type: 'string', required: true },
          version: { type: 'integer', required: true },
        },
      },
    },
    {
      name: 'memory.read',
      summary: 'Read one stored item by kind and id.',
      input: {
        type: 'object',
        fields: {
          kind: { type: 'string', required: true, enum: ['record', 'knowledge', 'card'] },
          id: { type: 'string', required: true, min: 1 },
        },
      },
      output: {
        type: 'object',
        fields: {
          kind: { type: 'string', required: true, enum: ['record', 'knowledge', 'card'] },
          id: { type: 'string', required: true },
          title: { type: 'string' },
          when: { type: 'string' },
          text: { type: 'string', required: true },
        },
      },
    },
    {
      name: 'memory.card',
      summary: 'Store a document split into sections.',
      input: {
        type: 'object',
        fields: {
          title: { type: 'string', required: true, min: 1, max: 300 },
          text: { type: 'string', required: true, min: 1, max: 500000 },
          source: { type: 'string' },
        },
      },
      output: {
        type: 'object',
        fields: {
          id: { type: 'string', required: true },
          sections: { type: 'integer', required: true },
        },
      },
    },
    {
      name: 'memory.forget',
      summary: 'Remove one stored item from files and the index.',
      input: {
        type: 'object',
        fields: {
          kind: { type: 'string', required: true, enum: ['record', 'knowledge', 'card'] },
          id: { type: 'string', required: true, min: 1 },
        },
      },
      output: {
        type: 'object',
        fields: {
          kind: { type: 'string', required: true, enum: ['record', 'knowledge', 'card'] },
          id: { type: 'string', required: true },
        },
      },
    },
  ],
};
