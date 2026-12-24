// Research: answer a question from the public web with claims tied to sources by exact quotes.

const LANG = { type: 'string', enum: ['en', 'ko'] };

const CLAIM = {
  type: 'object',
  fields: {
    text: { type: 'string', required: true },
    url: { type: 'string', required: true },
    quote: { type: 'string', required: true },
  },
};

const SOURCE = {
  type: 'object',
  fields: {
    url: { type: 'string', required: true },
    title: { type: 'string', required: true },
  },
};

export const declaration = {
  name: 'research',
  summary: 'Answer a question from the public web; every claim carries an exact quote checked against the page.',
  slots: ['model', 'search'],
  knobs: [
    {
      key: 'research.max_pages',
      type: 'integer',
      min: 1,
      max: 8,
      default: 4,
      label: { en: 'Pages read per question', ko: '질문마다 읽는 페이지 수' },
    },
    {
      key: 'research.page_chars',
      type: 'integer',
      min: 1000,
      max: 20000,
      default: 6000,
      label: { en: 'Characters kept per page', ko: '페이지마다 남기는 글자 수' },
    },
  ],
  capabilities: [
    {
      name: 'research.web',
      summary: 'Search the public web for a question and return claims with verified quotes. Set recent: true when the question is about news, new products, prices or anything that changes week to week.',
      input: {
        type: 'object',
        fields: {
          question: { type: 'string', required: true, min: 1, max: 2000 },
          langs: { type: 'array', of: LANG },
          max_pages: { type: 'integer', min: 1, max: 8 },
          recent: { type: 'boolean' },
        },
      },
      output: {
        type: 'object',
        fields: {
          claims: { type: 'array', of: CLAIM, required: true },
          sources: { type: 'array', of: SOURCE, required: true },
          queries: { type: 'array', of: { type: 'string' }, required: true },
        },
      },
    },
    {
      name: 'research.read',
      summary: 'Fetch one public URL and return its plain text.',
      input: {
        type: 'object',
        fields: {
          url: { type: 'string', required: true, min: 1 },
        },
      },
      output: {
        type: 'object',
        fields: {
          url: { type: 'string', required: true },
          title: { type: 'string', required: true },
          text: { type: 'string', required: true },
        },
      },
    },
  ],
};
