// Self-repair as the chief sees it: one capability that turns a request about the system itself into
// a change card. Drafting, the gate and the person's approval happen afterwards (src/repair/).
export const declaration = {
  name: 'repair',
  summary: 'Changes to this system itself: its code, screens, words and behaviour.',
  capabilities: [
    {
      name: 'repair.propose',
      summary:
        "Make a change card for THIS system itself (its screens, words, behaviour, a defect in it, an ability it does not have yet) from the user's request. Nothing runs yet: the user starts drafting in the Changes view (it spends tokens), tests check the draft, and the user approves it. Not for the user's own data (schedule, notes) — those have their own capabilities.",
      input: {
        type: 'object',
        fields: { request: { type: 'string', required: true, min: 1, max: 4000 } },
      },
      output: {
        type: 'object',
        fields: {
          card: { type: 'string', required: true },
          status: { type: 'string', required: true },
        },
      },
    },
  ],
  knobs: [
    {
      key: 'repair.body',
      type: 'string',
      enumFrom: 'repair.bodies',
      default: 'model_loop',
      label: { en: 'Change drafter', ko: '변경 초안 몸' },
    },
    {
      key: 'repair.max_rounds',
      type: 'integer',
      min: 1,
      max: 200,
      default: 40,
      label: { en: 'Drafting rounds (most)', ko: '초안 단계 상한' },
    },
    {
      key: 'repair.max_tokens',
      type: 'integer',
      min: 1000,
      default: 500000,
      label: { en: 'Token limit for one change', ko: '변경 한 장 토큰 상한' },
    },
    {
      // Testing only: off by default; a drafted change may never suggest it (repair.* is unsuggestable).
      key: 'repair.self_apply',
      type: 'boolean',
      default: false,
      label: { en: 'Apply changes that pass the checks without asking (testing)', ko: '시험을 통과한 변경을 묻지 않고 적용(시험용)' },
    },
    {
      key: 'repair.notice',
      type: 'boolean',
      default: false,
      label: { en: 'Notice problems by itself', ko: '스스로 알아채기' },
    },
  ],
  slots: ['body'],
};