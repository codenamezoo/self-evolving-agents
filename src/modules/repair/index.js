// repair.propose -> a change card (src/repair/service.js). The answer says a card was made;
// the rest (draft, gate, approval) is followed in the Changes view and its notifications.
export function create(ctx) {
  return {
    async run(capability, input, job) {
      if (capability !== 'repair.propose') throw new Error(`unknown capability ${capability}`);
      if (!ctx.repair) return { status: 'failed', error: { key: 'repair.unavailable', params: {} } };
      // The change request is the person's own words, never text the planner filled in from earlier steps
      // or an answer (a page the research module read must not be able to ask for a change to this
      // system). Their earlier requests in this conversation come along: "every day" needs what came before.
      const own = job && typeof job.text === 'string' && job.text.trim() ? job.text : input.request;
      const earlier = ((job && job.context) || []).map((t) => t.user).filter((u) => typeof u === 'string' && u.trim());
      // The request itself comes first (it is the card's title); earlier words follow as context, since
      // not all of them are about this change (a card titled with a greeting was the result).
      const request = earlier.length ? `${own}\n\nEarlier in this conversation the person said (context; may be unrelated):\n${earlier.map((u) => `- ${u}`).join('\n')}` : own;
      const { card } = ctx.repair.propose({ request, origin: job && job.origin === 'background' ? 'noticed' : 'user' });
      return {
        status: 'done',
        output: { card: card.id, status: card.status },
        say: { key: 'repair.proposed', params: { title: card.title, limit: ctx.setting ? ctx.setting('repair.max_tokens') : '' } },
      };
    },
  };
}