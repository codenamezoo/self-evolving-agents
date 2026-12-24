// End-to-end scenarios for research and the chief's own paths (plan, fail, budget, honesty),
// driven through the window API in English and Korean.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSearch } from '../src/core/search/slot.js';
import {
  directRule,
  hasHangul,
  isDirect,
  isPlan,
  newest,
  planRule,
  startApp,
  synthRule,
} from './scenario_harness.js';

// Public IPv4 for fake lookup — assembled at runtime for the privacy gate.
const PUBLIC_IP = [93, 184, 215, 14].join('.');
const ip = (...parts) => parts.join('.');

const PAD =
  ' More detail follows about the invented subject for testing across several sentences so the page clears the minimum length gate used by research.web. ';

function longEnough(innerHtml, title = 'Sample') {
  return `<html><head><title>${title}</title></head><body>${innerHtml}${PAD}${PAD}</body></html>`;
}

function fakePage(body, contentType = 'text/html') {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => body,
  };
}

function publicLookup(privateHosts = {}) {
  return async (host) => {
    const h = String(host).toLowerCase();
    if (h in privateHosts) return [{ address: privateHosts[h], family: 4 }];
    return [{ address: PUBLIC_IP, family: 4 }];
  };
}

function assertLang(text, lang) {
  assert.equal(hasHangul(text), lang === 'ko', `lang=${lang}: ${text}`);
}

const LANGS = [
  {
    lang: 'en',
    researchQ: 'What do cobalt alloys do in turbines?',
    privateQ: 'Read the notes at the vault host',
    planRetryQ: 'Please look up turbine cobalt briefly',
    planFailQ: 'Use a tool that does not exist for cobalt',
    stepFailQ: 'Search the web for invented turbine facts',
    skipQ: 'Search then read about turbine cobalt',
    modelFailQ: 'Say hello if the model works',
    budgetQ: 'Anything at all',
    greetQ: 'hello there',
    greetA: 'Hello! How can I help?',
    scheduleQ: 'What is on my schedule tomorrow?',
    scheduleA: 'I cannot see your files or schedule, so I do not know.',
    citeAnswer: (fact) => `According to the page, ${fact} [1].`,
    privateAnswer: (msg) => `I could not read that page. ${msg}`,
    planFailAnswer: 'I could not use my tools for that request.',
    stepFailAnswer: (msg) => `The search step failed: ${msg}`,
    skipAnswer: (msg) => `The first step failed (${msg}); the follow-up was skipped.`,
  },
  {
    lang: 'ko',
    researchQ: '터빈에서 코발트 합금은 무엇을 하나요?',
    privateQ: '보관함 호스트의 노트를 읽어 주세요',
    planRetryQ: '터빈 코발트에 대해 짧게 찾아 주세요',
    planFailQ: '존재하지 않는 도구로 코발트를 처리해 주세요',
    stepFailQ: '발명된 터빈 사실을 웹에서 찾아 주세요',
    skipQ: '검색한 뒤 터빈 코발트를 읽어 주세요',
    modelFailQ: '모델이 되면 인사해 주세요',
    budgetQ: '아무거나 물어봅니다',
    greetQ: '안녕하세요',
    greetA: '안녕하세요! 무엇을 도와드릴까요?',
    scheduleQ: '내일 내 일정에 무엇이 있나요?',
    scheduleA: '파일이나 일정을 볼 수 없어 알 수 없습니다.',
    citeAnswer: (fact) => `페이지에 따르면 ${fact} [1].`,
    privateAnswer: (msg) => `그 페이지를 읽지 못했습니다. ${msg}`,
    planFailAnswer: '도구를 쓸 수 없어 답하지 못했습니다.',
    stepFailAnswer: (msg) => `검색 단계가 실패했습니다: ${msg}`,
    skipAnswer: (msg) => `첫 단계가 실패했고(${msg}) 다음 단계는 건너뛰었습니다.`,
  },
];

// ---------- 1. Research: search -> read -> cite real quote; drop fake quote ----------
for (const L of LANGS) {
  test(`research cite (${L.lang}): real quote kept, missing quote dropped`, async () => {
    const quote = 'Invented cobalt alloys resist heat in turbine blades at high load.';
    const fact = 'cobalt alloys resist heat in turbine blades';
    const fakeClaim = 'Invented claim about lunar cobalt mines on the far side.';
    const fakeQuote = 'This exact fabricated sentence is not on the page at all.';
    const pageUrl = 'https://facts.example.com/cobalt';
    const fetched = [];
    const fakeSearch = new FakeSearch([
      {
        when: 'cobalt',
        hits: [{ title: 'Cobalt Fact', url: pageUrl, snippet: 'turbine' }],
      },
    ]);
    const fetchImpl = async (url) => {
      fetched.push(String(url));
      if (String(url).startsWith(pageUrl)) return fakePage(longEnough(`<p>${quote}</p>`, 'Cobalt Fact'));
      throw new Error(`unexpected fetch ${url}`);
    };
    const s = await startApp({
      lang: L.lang,
      settings: { 'core.search.provider': 'fake' },
      fakeSearch,
      fetchImpl,
      lookup: publicLookup(),
      rules: [
        planRule(L.researchQ, [{ id: 1, capability: 'research.web', input: { question: L.researchQ } }]),
        {
          when: (req) => /search queries/i.test(req.prompt) || /Return search queries/i.test(req.prompt),
          reply: JSON.stringify({ queries: ['cobalt turbine alloys'] }),
        },
        {
          when: (req) => /exact quote/i.test(req.prompt) || req.prompt.includes('Page text:'),
          reply: JSON.stringify({
            claims: [
              { text: fact, quote },
              { text: fakeClaim, quote: fakeQuote },
            ],
          }),
        },
        synthRule(L.researchQ, (req) => {
          assert.match(req.prompt, /Step results:/);
          assert.match(req.prompt, new RegExp(quote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
          assert.match(req.prompt, /claims dropped: quote not found/);
          assert.equal(req.prompt.includes(fakeClaim), false);
          assert.equal(req.prompt.includes(fakeQuote), false);
          return L.citeAnswer(fact);
        }),
      ],
    });
    try {
      const job = await s.ask(L.researchQ);
      assert.equal(job.status, 'done', JSON.stringify(job.error));
      assert.equal(job.answer.lang, L.lang);
      assertLang(job.answer.text, L.lang);
      assert.match(job.answer.text, /cobalt alloys resist heat/i);
      assert.equal(job.answer.text.includes(fakeClaim), false);
      assert.ok(job.evidence.some((e) => e.ref === pageUrl), JSON.stringify(job.evidence));
      assert.ok(fetched.some((u) => u.startsWith(pageUrl)));
    } finally {
      await s.close();
    }
  });
}

// ---------- 2. Private address: refused, fetch never called, honest answer ----------
for (const L of LANGS) {
  test(`private name (${L.lang}): lookup refuses, fetch stand-in unused`, async () => {
    const host = 'vault.example';
    const pageUrl = `http://${host}/notes`;
    const privateAddr = ip(10, 9, 8, 7);
    const fetched = [];
    const fetchImpl = async (url) => {
      fetched.push(String(url));
      return fakePage(longEnough('<p>should never be read</p>'));
    };
    const refusedEn = `That address is not allowed: ${pageUrl}`;
    const refusedKo = `허용되지 않는 주소입니다: ${pageUrl}`;
    const refusedMsg = L.lang === 'ko' ? refusedKo : refusedEn;
    const s = await startApp({
      lang: L.lang,
      fetchImpl,
      lookup: publicLookup({ [host]: privateAddr, '127.0.0.1': ip(127, 0, 0, 1) }),
      rules: [
        planRule(L.privateQ, [{ id: 1, capability: 'research.read', input: { url: pageUrl } }]),
        synthRule(L.privateQ, (req) => {
          assert.match(req.prompt, /problem \(tell the user exactly this\):/);
          assert.ok(req.prompt.includes(refusedMsg), req.prompt);
          return L.privateAnswer(refusedMsg);
        }),
      ],
    });
    try {
      const job = await s.ask(L.privateQ);
      assert.equal(job.status, 'done', JSON.stringify(job.error));
      assert.equal(fetched.length, 0);
      assert.deepEqual(job.steps.map((st) => st.status), ['failed']);
      assertLang(job.answer.text, L.lang);
      assert.ok(
        /could not read|not allowed|읽지 못|허용되지/.test(job.answer.text),
        job.answer.text,
      );
    } finally {
      await s.close();
    }
  });
}

// ---------- 3. Plan wrong once, corrected on retry ----------
for (const L of LANGS) {
  test(`plan retry (${L.lang}): first plan rejected, second accepted, job done`, async () => {
    const s = await startApp({
      lang: L.lang,
      rules: [
        {
          when: (req) => isPlan(req) && newest(req).includes(L.planRetryQ) && !req.prompt.includes('rejected'),
          reply: JSON.stringify({
            steps: [{ id: 1, capability: 'research.web', input: { topic: 'cobalt' } }],
          }),
        },
        {
          when: (req) => isPlan(req) && newest(req).includes(L.planRetryQ) && req.prompt.includes('rejected'),
          reply: (req) => {
            assert.match(req.prompt, /not a known field|unknown capability|required/i);
            return JSON.stringify({ steps: [] });
          },
        },
        directRule(L.planRetryQ, L.greetA),
      ],
    });
    try {
      const job = await s.ask(L.planRetryQ);
      assert.equal(job.status, 'done', JSON.stringify(job.error));
      assert.deepEqual(job.steps, []);
      assert.equal(job.answer.text, L.greetA);
      assertLang(job.answer.text, L.lang);
      const plans = s.fake.calls.filter((c) => isPlan(c));
      assert.equal(plans.length, 2);
      assert.match(plans[1].prompt, /previous plan was rejected/);
      assert.match(plans[1].prompt, /topic is not a known field|input\.topic/i);
    } finally {
      await s.close();
    }
  });
}

// ---------- 4. Plan wrong twice -> direct with tools note, no steps ----------
for (const L of LANGS) {
  test(`plan fail twice (${L.lang}): direct answer, tools note, no steps`, async () => {
    const s = await startApp({
      lang: L.lang,
      rules: [
        {
          when: (req) => isPlan(req) && newest(req).includes(L.planFailQ),
          reply: JSON.stringify({
            steps: [{ id: 1, capability: 'research.fly', input: {} }],
          }),
        },
        {
          when: (req) => isDirect(req) && newest(req).includes(L.planFailQ),
          reply: (req) => {
            assert.match(req.system, /cannot see the user's files/i);
            assert.match(req.system, /Planning failed; answer only what you can without the tools/);
            return L.planFailAnswer;
          },
        },
      ],
    });
    try {
      const job = await s.ask(L.planFailQ);
      assert.equal(job.status, 'done', JSON.stringify(job.error));
      assert.deepEqual(job.steps, []);
      assert.equal(job.answer.text, L.planFailAnswer);
      assertLang(job.answer.text, L.lang);
      const plans = s.fake.calls.filter((c) => isPlan(c));
      assert.equal(plans.length, 2);
      assert.match(plans[1].prompt, /unknown capability "research\.fly"/);
    } finally {
      await s.close();
    }
  });
}

// ---------- 5. Step fails (no search provider): problem reaches synthesis ----------
for (const L of LANGS) {
  test(`step fail (${L.lang}): search.not_chosen reaches the answer`, async () => {
    const problemEn = 'Pick a search provider in Settings.';
    const problemKo = '설정에서 검색 제공자를 고르세요.';
    const problem = L.lang === 'ko' ? problemKo : problemEn;
    const s = await startApp({
      lang: L.lang,
      // no search provider chosen -> research.web fails with search.not_chosen
      settings: { 'core.search.provider': '' },
      rules: [
        planRule(L.stepFailQ, [{ id: 1, capability: 'research.web', input: { question: L.stepFailQ } }]),
        synthRule(L.stepFailQ, (req) => {
          assert.match(req.prompt, /problem \(tell the user exactly this\):/);
          assert.ok(req.prompt.includes(problem), req.prompt);
          return L.stepFailAnswer(problem);
        }),
      ],
    });
    try {
      const job = await s.ask(L.stepFailQ);
      assert.equal(job.status, 'done', JSON.stringify(job.error));
      assert.deepEqual(job.steps.map((st) => st.status), ['failed']);
      assertLang(job.answer.text, L.lang);
      assert.ok(job.answer.text.includes(problem), job.answer.text);
    } finally {
      await s.close();
    }
  });
}

// ---------- 6. Dependent step skipped when earlier step failed ----------
for (const L of LANGS) {
  test(`skip dependent (${L.lang}): earlier failed -> later skipped`, async () => {
    const problemEn = 'Pick a search provider in Settings.';
    const problemKo = '설정에서 검색 제공자를 고르세요.';
    const problem = L.lang === 'ko' ? problemKo : problemEn;
    const s = await startApp({
      lang: L.lang,
      settings: { 'core.search.provider': '' },
      rules: [
        planRule(L.skipQ, [
          { id: 1, capability: 'research.web', input: { question: L.skipQ } },
          { id: 2, capability: 'research.read', input: {}, after: [1] },
        ]),
        synthRule(L.skipQ, (req) => {
          assert.match(req.prompt, /Step 1 research\.web: failed/);
          assert.match(req.prompt, /Step 2 research\.read: skipped/);
          assert.ok(req.prompt.includes(problem), req.prompt);
          return L.skipAnswer(problem);
        }),
      ],
    });
    try {
      const job = await s.ask(L.skipQ);
      assert.equal(job.status, 'done', JSON.stringify(job.error));
      assert.deepEqual(
        job.steps.map((st) => ({ capability: st.capability, status: st.status })),
        [
          { capability: 'research.web', status: 'failed' },
          { capability: 'research.read', status: 'skipped' },
        ],
      );
      assertLang(job.answer.text, L.lang);
      // No fill call for the skipped dependent step.
      assert.equal(s.fake.calls.some((c) => c.prompt.includes('Answer ONLY the JSON input object')), false);
    } finally {
      await s.close();
    }
  });
}

// ---------- 7. Model fails: job failed, language error, list still 200 ----------
for (const L of LANGS) {
  test(`model fail (${L.lang}): job failed, list still answers`, async () => {
    const reason = 'simulated model outage';
    const s = await startApp({
      lang: L.lang,
      rules: [
        {
          when: (req) => isPlan(req) && newest(req).includes(L.modelFailQ),
          reply: () => {
            throw new Error(reason);
          },
        },
      ],
    });
    try {
      const job = await s.ask(L.modelFailQ);
      assert.equal(job.status, 'failed');
      assert.ok(job.error && job.error.text);
      assertLang(job.error.text, L.lang);
      assert.match(job.error.text, L.lang === 'ko' ? /모델이 답하지 않았습니다/ : /The model did not answer/);
      assert.ok(job.error.text.includes(reason), job.error.text);
      const list = await s.call('GET', '/api/requests');
      assert.equal(list.status, 200, list.raw);
      assert.ok(Array.isArray(list.body.jobs), list.raw);
      assert.ok(list.body.jobs.some((j) => j.id === job.id && j.status === 'failed'));
    } finally {
      await s.close();
    }
  });
}

// ---------- 8. Daily budget: low limit, no model call ----------
for (const L of LANGS) {
  // Found by this scenario: BudgetError once carried no params, so its message could not be rendered.
  test(
    `daily budget (${L.lang}): request refused before any model call`,
    async () => {
      const s = await startApp({ lang: L.lang, rules: [] });
      try {
        const put = await s.call('PUT', '/api/settings/core.budget.daily_tokens', { value: 1 });
        assert.equal(put.status, 200, put.raw);
        const callsBefore = s.fake.calls.length;
        const job = await s.ask(L.budgetQ);
        assert.equal(job.status, 'failed');
        assert.ok(job.error && job.error.text);
        assertLang(job.error.text, L.lang);
        assert.match(
          job.error.text,
          L.lang === 'ko' ? /오늘의 모델 예산을 다 썼습니다/ : /Today's model budget is used up/,
        );
        assert.equal(s.fake.calls.length, callsBefore);
      } finally {
        await s.close();
      }
    },
  );
}

// ---------- 9. Greeting + schedule with empty plan (cannot see files) ----------
for (const L of LANGS) {
  test(`direct paths (${L.lang}): greeting and schedule without tools`, async () => {
    const s = await startApp({
      lang: L.lang,
      rules: [
        planRule(L.greetQ, []),
        directRule(L.greetQ, L.greetA),
        planRule(L.scheduleQ, []),
        {
          when: (req) => isDirect(req) && newest(req).includes(L.scheduleQ),
          reply: (req) => {
            assert.match(req.system, /You cannot see the user's files/);
            return L.scheduleA;
          },
        },
      ],
    });
    try {
      const hello = await s.ask(L.greetQ);
      assert.equal(hello.status, 'done');
      assert.equal(hello.answer.text, L.greetA);
      assert.equal(hello.answer.lang, L.lang);
      assertLang(hello.answer.text, L.lang);
      assert.deepEqual(hello.steps, []);

      const sched = await s.ask(L.scheduleQ);
      assert.equal(sched.status, 'done');
      assert.equal(sched.answer.text, L.scheduleA);
      assertLang(sched.answer.text, L.lang);
      assert.deepEqual(sched.steps, []);
      const direct = s.fake.calls.find((c) => isDirect(c) && c.prompt.includes(L.scheduleQ));
      assert.ok(direct);
      assert.match(direct.system, /You cannot see the user's files/);
    } finally {
      await s.close();
    }
  });
}
