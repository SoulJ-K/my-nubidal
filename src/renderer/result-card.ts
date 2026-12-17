(() => {
  const title = document.querySelector<HTMLElement>('#card-title')!;
  const count = document.querySelector<HTMLElement>('#card-count')!;
  const result = document.querySelector<HTMLElement>('#card-result')!;
  const form = document.querySelector<HTMLFormElement>('#later-form')!;
  const answers = document.querySelector<HTMLElement>('#answers')!;
  const reopen = document.querySelector<HTMLButtonElement>('#reopen-pages')!;
  const undo = document.querySelector<HTMLButtonElement>('#undo')!;
  const proposal = document.querySelector<HTMLElement>('#proposal')!;
  const explanation = document.querySelector<HTMLElement>('#move-explanation')!;
  let reportingProposal = '';
  let explainedProposal = '';
  const moveForm = document.querySelector<HTMLFormElement>('#move-form')!;
  const moveConfirm = document.querySelector<HTMLButtonElement>('#move-confirm')!;
  let moveAt: number | null = null;
  let card: import('../shared/assistant-panel').ResultCard | null = null;
  let reading = 0, busy = false;
  const refresh = async () => {
    const version = ++reading;
    try {
      const state = await window.assistantPanel.read();
      if (reading !== version) return;
      const next = state.card;
      if (next?.id !== card?.id || next?.kind !== card?.kind || next?.completed !== card?.completed || next?.round !== card?.round) {
        form.hidden = true; form.reset(); result.textContent = '';
        moveForm.hidden = true; moveForm.reset(); moveConfirm.hidden = true; moveAt = null;
      }
      card = next;
      reopen.hidden = !card?.repeatPageCount || card.completed;
      reopen.textContent = card?.repeatPageCount && card.repeatPageCount > 1
        ? `웹페이지 다시 열기 · ${card.repeatPageCount}개` : '웹페이지 다시 열기';
      if (!card) return;
      document.body.dataset.round = String(card.round);
      title.textContent = card.title;
      count.textContent = card.completed ? '완료했어요' : card.count > 1 ? `기다리는 일 ${card.count}개` : '';
      count.hidden = count.textContent === '';
      if (!card.proposal) { moveForm.hidden = true; moveConfirm.hidden = true; moveAt = null; }
      answers.hidden = card.completed || !form.hidden || !moveForm.hidden;
      proposal.hidden = !card.proposal || card.completed || !form.hidden || !moveForm.hidden;
      const proposalKey = `${card.kind}:${card.id}:${card.round}`;
      explanation.hidden = proposal.hidden || explainedProposal !== proposalKey;
      if (!proposal.hidden && !document.hidden && reportingProposal !== proposalKey) {
        reportingProposal = proposalKey;
        const snapshot = card;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (reportingProposal !== proposalKey) return;
          if (document.hidden || proposal.hidden || card?.id !== snapshot.id || card.round !== snapshot.round) {
            reportingProposal = '';
            return;
          }
          void window.onboarding.proposalViewed(snapshot.id, snapshot.round).then(explain => {
            if (explain && reportingProposal === proposalKey) {
              explainedProposal = proposalKey;
              explanation.hidden = proposal.hidden || !card || `${card.kind}:${card.id}:${card.round}` !== proposalKey;
            }
          }).catch(() => {});
        }));
      }
      if (card.proposal) document.querySelector<HTMLButtonElement>('#move-tomorrow')!.textContent = card.proposal.tomorrowLabel;
      undo.hidden = !card.completed || !card.undoUntil || card.undoUntil <= Date.now();
    } catch { result.textContent = '상태를 읽지 못했어요. 잠시 후 다시 확인해 주세요.'; }
  };
  async function action(type: 'done' | 'undo' | 'cancel' | 'later' | 'reopen-pages', delayMs?: number) {
    if (!card || busy) return;
    busy = true;
    const snapshot = card;
    document.querySelectorAll<HTMLButtonElement>('button').forEach(button => button.disabled = true);
    try {
      const reply = await window.assistantPanel.action(type === 'later' ?
        { type, kind: snapshot.kind, id: snapshot.id, round: snapshot.round, delayMs: delayMs! } : { type, kind: snapshot.kind, id: snapshot.id, round: snapshot.round });
      if (card?.id !== snapshot.id || card.kind !== snapshot.kind || card.round !== snapshot.round) return;
      result.textContent = reply.message;
      if (reply.ok) form.hidden = true;
      await refresh();
    } catch { result.textContent = type === 'reopen-pages' ? '웹페이지를 열지 못했어요.' : '저장하지 못했어요. 다시 눌러 주세요.'; }
    finally { busy = false; document.querySelectorAll<HTMLButtonElement>('button').forEach(button => button.disabled = false); }
  }
  // Answers to the suggestion. The typed time is read by the main process and shown back before anything moves.
  async function propose(payload: { type: 'move'; at: number } | { type: 'move-check'; input: string } | { type: 'decline-proposal' }) {
    if (!card || busy) return;
    busy = true;
    const snapshot = card;
    document.querySelectorAll<HTMLButtonElement>('button').forEach(button => button.disabled = true);
    try {
      const reply = await window.assistantPanel.action({ kind: snapshot.kind, id: snapshot.id, ...payload });
      result.textContent = reply.message;
      if (payload.type === 'move-check') { moveAt = reply.ok && reply.moveAt ? reply.moveAt : null; moveConfirm.hidden = moveAt === null; }
      else if (reply.ok) { moveForm.hidden = true; moveConfirm.hidden = true; moveAt = null; }
      await refresh();
    } catch { result.textContent = '저장하지 못했어요. 다시 눌러 주세요.'; }
    finally { busy = false; document.querySelectorAll<HTMLButtonElement>('button').forEach(button => button.disabled = false); }
  }
  document.querySelector<HTMLButtonElement>('#move-tomorrow')!.onclick = () => { if (card?.proposal) void propose({ type: 'move', at: card.proposal.tomorrowAt }); };
  document.querySelector<HTMLButtonElement>('#decline')!.onclick = () => { void propose({ type: 'decline-proposal' }); };
  document.querySelector<HTMLButtonElement>('#move-custom')!.onclick = () => {
    moveForm.hidden = false; answers.hidden = true; proposal.hidden = true; result.textContent = '';
    document.querySelector<HTMLInputElement>('#move-input')!.focus();
  };
  document.querySelector<HTMLButtonElement>('#move-back')!.onclick = () => {
    moveForm.hidden = true; moveForm.reset(); moveConfirm.hidden = true; moveAt = null; result.textContent = '';
    answers.hidden = false; proposal.hidden = !card?.proposal;
  };
  // Enter that only finishes a Korean syllable must not send a half-typed time.
  let composing = false;
  const moveInput = document.querySelector<HTMLInputElement>('#move-input')!;
  moveInput.addEventListener('compositionstart', () => { composing = true; });
  moveInput.addEventListener('compositionend', () => { composing = false; });
  moveInput.addEventListener('input', () => { moveConfirm.hidden = true; moveAt = null; });
  moveForm.onsubmit = event => {
    event.preventDefault();
    if (composing) return;
    const input = document.querySelector<HTMLInputElement>('#move-input')!.value.trim();
    if (!input) { result.textContent = '언제로 옮길지 적어 주세요. 예: 내일 오전 9시'; return; }
    void propose({ type: 'move-check', input });
  };
  moveConfirm.onclick = () => { if (moveAt !== null) void propose({ type: 'move', at: moveAt }); };
  document.querySelector<HTMLButtonElement>('#done')!.onclick = () => { void action('done'); };
  reopen.onclick = () => { void action('reopen-pages'); };
  undo.onclick = () => { void action('undo'); };
  document.querySelector<HTMLButtonElement>('#cancel')!.onclick = () => { void action('cancel'); };
  document.querySelector<HTMLButtonElement>('#later')!.onclick = () => { form.hidden = false; answers.hidden = true; proposal.hidden = true; };
  document.querySelector<HTMLButtonElement>('#back')!.onclick = () => { form.hidden = true; answers.hidden = false; proposal.hidden = !card?.proposal; };
  document.querySelectorAll<HTMLButtonElement>('[data-minutes]').forEach(button => {
    button.onclick = () => { void action('later', Number(button.dataset.minutes) * 60_000); };
  });
  form.onsubmit = event => {
    event.preventDefault();
    const minutes = Number(document.querySelector<HTMLInputElement>('#delay')!.value);
    if (!Number.isSafeInteger(minutes) || minutes < 1 || !Number.isSafeInteger(minutes * 60_000)) {
      result.textContent = '1분 이상의 시간을 정수로 적어 주세요.'; return;
    }
    void action('later', minutes * 60_000);
  };
  window.onboarding.onResultShown(() => {
    reportingProposal = explainedProposal = '';
    explanation.hidden = true;
  });
  window.assistantPanel.subscribe(() => { void refresh(); });
  setInterval(() => { if (!document.hidden) void refresh(); }, 1000);
})();
