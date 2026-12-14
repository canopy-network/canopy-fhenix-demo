const $ = (id) => document.getElementById(id);
const names = ['Alice', 'Bob'];
const explorer = 'https://sepolia.arbiscan.io';
let bidInFlight = null;
const requestTimeout = 15000;
let nextPollAt = 0;
let pollStarted = 0;
let stepStarted = Date.now();
let stepKey = 'connecting';
let checkLabel = 'status';
let current,
  pending = false,
  viewKey = '',
  polling = false;
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, fn, className) {
  const node = element('button', text, className);
  node.type = 'button';
  node.onclick = fn;
  return node;
}
function link(label, href, className) {
  const node = element('a', label, className);
  node.href = href;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}
async function api(action, body) {
  const options = body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : { signal: AbortSignal.timeout(requestTimeout) };
  const response = await fetch('/api/' + action, options);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Request failed.');
  return result;
}
async function transaction(action, payload, progress) {
  if (pending) return;
  const request = { action, body: payload() };
  pending = request;
  setStep(action + (request.body.slot ?? ''), action === 'create' ? 'round' : 'deposit');
  $('instruction').textContent = progress;
  $('message').textContent = '';
  for (const b of $('controls').querySelectorAll('button,input')) b.disabled = true;
  try {
    await api(action, request.body);
    if (pending !== request) return;
    $('message').textContent =
      action === 'create'
        ? 'Round creation sent to Arbitrum Sepolia.'
        : 'Transaction confirmed.';
  } catch (err) {
    if (pending === request) $('message').textContent = err.message;
  } finally {
    if (pending === request) {
      pending = false;
      viewKey = '';
      await refresh();
    }
  }
}
function scoreForm(slot, s) {
  const form = element('form');
  const id = 'score' + slot;
  const label = element('label', names[slot] + '’s private score');
  label.htmlFor = id;
  const input = element('input');
  input.type = 'password';
  input.id = id;
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  input.required = true;
  input.maxLength = 20;
  input.placeholder = slot ? 'e.g. 27' : 'e.g. 19';
  const row = element('div', undefined, 'inputrow');
  row.append(input, element('button', 'Encrypt & submit'));
  form.append(label, row);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (bidInFlight || pending) return;
    const attempt = { slot, round: s.roundId || s.contract, stage: 'encrypting',
      previousHash: s.receipts['bid' + slot] };
    bidInFlight = attempt;
    nextPollAt = Math.min(nextPollAt, Date.now() + 3000);
    const score = input.value;
    input.value = '';
    $('message').textContent = '';
    control(s);
    try {
      const { encryptBid } = await import('/crypto/encrypt.js');
      const encrypted = await encryptBid(score, s.players[slot], s.contract, (progress) => {
        if (bidInFlight === attempt) {
          attempt.progress = progress;
          if (current) control(current);
        }
      });
      if (bidInFlight !== attempt) return;
      attempt.stage = 'sending';
      if (current) control(current);
      await api('bid', { slot, contract: s.contract, roundId: s.roundId, ...encrypted });
    } catch (err) {
      if (bidInFlight !== attempt) return;
      bidInFlight = null;
      $('message').textContent = err.message;
    }
    if (!bidInFlight || bidInFlight === attempt) await refresh();
  };
  return form;
}
function control(s) {
  const controls = $('controls');
  const done = ['SETTLED', 'REFUNDED', 'EXPIRED', 'FAILED'].includes(s.status);
  if (bidInFlight && (done || bidInFlight.round !== (s.roundId || s.contract) || s.bids[bidInFlight.slot])) {
    bidInFlight = null;
  }
  if (pending) {
    const body = pending.body;
    const round = s.roundId || s.contract;
    const observed = pending.action === 'create' ? round && round !== body.previousRound
      : round !== (body.roundId || body.contract) || done || (s.deposits & (1 << body.slot));
    if (observed) {
      pending = false;
      $('message').textContent = '';
      viewKey = '';
    }
  }
  const bidHash = bidInFlight && s.receipts['bid' + bidInFlight.slot];
  const broadcast = bidHash && bidHash !== bidInFlight.previousHash;
  const key = [
    s.contract,
    s.roundId,
    s.funded,
    s.status,
    s.opening?.includedBlock,
    s.roundPresent,
    s.deposits,
    s.active,
    s.bids.join(),
    bidInFlight?.stage,
    bidInFlight?.progress,
    Boolean(s.payout),
    broadcast ? bidHash : '',
    s.published,
    s.publishedWinner,
    s.winnerConfirmations,
    s.requiredConfirmations,
    s.winner,
    !s.contract || done ? s.balance : '',
  ].join('/');
  if (key === viewKey || pending) return;
  viewKey = key;
  controls.replaceChildren();
  function describe(phase, title, text, label = 'status', key = title) {
    setStep((s.roundId || s.contract || '') + '/' + key, label);
    $('phase').textContent = phase;
    $('title').textContent = title;
    $('instruction').textContent = text;
  }
  if ((done || !s.contract) && (s.funded || done)) {
    if (s.status === 'SETTLED')
      describe(
        'Settled',
        s.winner + ' won 2 test CNPY',
        s.payout ? 'Open the receipt to see the prize land in ' + s.winner + '’s wallet.' : 'Canopy paid ' + s.winner + ' and the receipt is on its way.',
        s.payout ? null : 'receipt',
      );
    else if (s.status === 'FAILED')
      describe(
        'Reverted',
        'Round opening failed',
        'Check the round creation receipt to see why the auction failed to open.', null,
      );
    else if (done)
      describe(
        'Expired',
        s.status === 'REFUNDED' ? 'Canopy refunded the deposits' : 'The round expired',
        s.status === 'REFUNDED' ? 'Canopy returned each locked stake to the player who deposited it.' : 'Create a new round to give Alice and Bob another chance to play.', null,
      );
    else
      describe(
        'Ready',
        'Create a live round',
        'Create a round where Alice and Bob can compete for a pot of 2 test CNPY.',
      );
    if (s.funded)
      controls.append(
        button(done ? 'Create another round' : 'Create round', () =>
          transaction('create', () => ({ previousRound: s.roundId || s.contract }), 'Your demo wallet is opening a round for Alice and Bob.'),
        ),
      );
    if (s.funded) return;
  }
  if ((!s.contract || done) && !s.funded) {
    if (!done)
      describe(
        'Awaiting gas',
        'Fund the demo wallet',
        'Send 0.003 Arbitrum Sepolia test ETH to this wallet to cover the round’s transaction fees.', 'balance',
      );
    if (done) setStep('funding', 'balance');
    const panel = element('div', undefined, 'address');
    panel.append(
      element(
        'small',
        'Gas wallet · ' +
          Number(s.balance).toLocaleString(undefined, { maximumFractionDigits: 6 }) +
          ' test ETH',
      ),
      element('code', s.operator),
    );
    const buttons = element('div', undefined, 'buttons');
    buttons.append(
      link('Open faucet ↗', 'https://www.alchemy.com/faucets/arbitrum-sepolia', 'button'),
      button(
        'Copy address',
        async (e) => {
          try {
            await navigator.clipboard.writeText(s.operator);
            e.target.textContent = 'Copied';
          } catch {
            $('message').textContent = 'Select the address above to copy it.';
          }
        },
        'light',
      ),
    );
    controls.append(panel, buttons);
    return;
  }
  if (!s.status) {
    const { includedBlock } = s.opening || {};
    if (includedBlock == null) {
      describe('Round creation', 'Confirming your round transaction',
        'Once Arbitrum records your round, Canopy can open the prize pot.', 'receipt');
    } else {
      describe('Canopy escrow', 'Opening the escrow on Canopy',
        'Alice can lock her stake as soon as Canopy opens the prize pot.', 'escrow');
    }
    const next = element('button', 'Lock 1 CNPY as Alice');
    next.type = 'button';
    next.disabled = true;
    next.setAttribute('aria-describedby', 'instruction');
    controls.append(next);
    return;
  }
  if (s.status === 'OPEN' && s.roundPresent === false) {
    describe('Arbitrum Sepolia', 'Waiting for the round to return',
      'If the round stays missing from Arbitrum, Canopy will return any locked stakes when it expires.', 'round');
    return;
  }
  if (s.deposits !== 3) {
    const slot = s.deposits & 1 ? 1 : 0;
    describe(
      'Canopy escrow',
      'Lock ' + names[slot] + '’s stake',
      slot === 0 ? 'Lock 1 test CNPY from Alice’s wallet to start the prize pot.'
        : 'Add Bob’s 1 test CNPY to complete the pot and unlock bidding.',
    );
    controls.append(
      button('Lock 1 CNPY as ' + names[slot], () =>
        transaction(
          'join',
          () => ({ slot, contract: s.contract, roundId: s.roundId }),
          'Canopy is locking 1 test CNPY from ' + names[slot] + '’s wallet.',
        ),
      ),
    );
    return;
  }
  if (!s.active) {
    describe(
      'Activating',
      'Both stakes are locked',
      'With 2 test CNPY in the pot, the auction is opening for private bids.', 'activation',
    );
    return;
  }
  if (bidInFlight) {
    const name = names[bidInFlight.slot];
    if (broadcast) {
      describe('Bid broadcast', 'Confirming ' + name + '’s bid',
        'Arbitrum is recording ' + name + '’s encrypted bid while the score stays private.', 'bid');
      controls.append(link('View bid on Arbiscan ↗', explorer + '/tx/' + bidHash));
    } else if (bidInFlight.stage === 'encrypting') {
      describe('Browser encryption', 'Encrypting ' + name + '’s bid',
        'Your browser seals ' + name + '’s score so only the encrypted bid leaves your device.');
      if (bidInFlight.progress) controls.append(element('small', bidInFlight.progress));
    } else {
      describe('Submitting bid', 'Sending ' + name + '’s encrypted bid',
        'The demo wallet is sending ' + name + '’s encrypted bid to Arbitrum.');
    }
    return;
  }
  if (!s.bids.every(Boolean)) {
    const slot = s.bids[0] ? 1 : 0;
    describe(
      'Private bids',
      'Bid as ' + names[slot],
      s.bids[1 - slot] ? names[1 - slot] + '’s bid is sealed, so enter ' + names[slot] + '’s whole-number score and select Encrypt & submit.'
        : 'Enter a whole-number score for ' + names[slot] + ' and select Encrypt & submit.',
    );
    controls.append(scoreForm(slot, s));
    return;
  }
  if (!s.published) {
    describe(
      'CoFHE computation',
      'Comparing the sealed bids',
      'Fhenix finds the higher bid without revealing either player’s score.', 'winner',
    );
  } else {
    const winner = s.publishedWinner || 'the winner';
    const count = s.winnerConfirmations;
    const needed = s.requiredConfirmations;
    if (count === needed) {
      describe('Settlement', 'Waiting for the Canopy payout',
        'With five confirmations in, Canopy can pay ' + winner + ' the 2 test CNPY pot.', 'payout');
    } else {
      const title = count == null ? 'Checking the winner’s confirmations' : count + ' of ' + needed + ' confirmations';
      const remaining = needed - count;
      const detail = count == null ? 'The relayer is checking when Arbitrum recorded the win for ' + winner + '.'
        : 'After ' + remaining + (remaining === 1 ? ' more Arbitrum block' : ' more Arbitrum blocks') + ', the relayer can send the pot to ' + winner + '.';
      describe('Settlement', title, detail, 'confirmation', 'confirmations');
    }
  }
}
const cnpy = micro => {
  const value = BigInt(micro);
  const fraction = (value % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  return (value / 1000000n).toString() + (fraction ? '.' + fraction : '');
};

function renderPayout(s) {
  const panel = $('payout');
  panel.replaceChildren();
  if (s.status !== 'SETTLED') return;
  if (!s.payout) return;
  const receipt = s.payout, tx = receipt.canopy;
  const row = (label, value) => {
    const line = element('div', undefined, 'terms');
    line.append(element('span', label), element('strong', value));
    return line;
  };
  const policyLabels = { 'five-confirmations': '5 EVM confirmations', confirmed: 'Testnet confirmation', finalized: 'Finalized block' };
  panel.append(element('h3', s.winner + '’s payout'),
    row('EVM result used', policyLabels[receipt.settlementPolicy || 'finalized'] || 'Unknown policy'),
    row('Before settlement', cnpy(tx.before.microCNPY) + ' CNPY'),
    row('After settlement', cnpy(tx.after.microCNPY) + ' CNPY'),
    row('Settlement fee · paid by relayer', cnpy(tx.relayerFeeMicroCNPY) + ' CNPY'));
}

function renderActivity(s) {
  $('activity').hidden = !s.contract;
  if (!s.contract) return;
  $('height').textContent = Number(s.height).toLocaleString();
  $('expiry').textContent = s.expiry ? Number(s.expiry).toLocaleString() : '—';
  $('opening-block').hidden = !s.opening;
  if (s.opening) {
    $('opening-block').textContent = s.opening.includedBlock == null
      ? 'Latest Arbitrum block · ' + s.block.toLocaleString()
      : 'Round created in block ' + s.opening.includedBlock.toLocaleString();
  }
  const hashes = [];
  if (s.roundId) hashes.push(element('small', 'Round ID'), element('code', s.roundId, 'hash'));
  if (s.payout) hashes.push(element('small', 'Canopy settlement transaction'), element('code', s.payout.canopy.transactionHash, 'hash'));
  $('identifiers').hidden = hashes.length === 0;
  $('hashes').replaceChildren(...hashes);

  const links = [link(s.roundId ? 'Shared auction contract ↗' : 'Auction contract ↗', explorer + '/address/' + s.contract)];
  const labels = { creation: 'Round creation', deployment: 'Deployment', bid0: 'Alice’s encrypted bid',
    bid1: 'Bob’s encrypted bid', publication: 'Winner publication' };
  const receipts = { ...s.receipts };
  if (s.payout?.winnerPublicationHash) receipts.publication = s.payout.winnerPublicationHash;
  for (const [name, hash] of Object.entries(receipts)) {
    if (labels[name]) links.push(link(labels[name] + ' ↗', explorer + '/tx/' + hash));
  }
  const block = s.resultBlock || s.finalizedBlock;
  if (block) links.push(link('EVM result block ↗', explorer + '/block/' + block));
  if (s.status === 'SETTLED') {
    const label = s.payout ? 'Canopy settlement · block ' + Number(s.payout.canopy.blockHeight).toLocaleString() : 'View settlement receipt';
    links.push(link(label + ' ↗', '/api/receipts/' + (s.roundId || s.contract)));
  }
  $('links').replaceChildren(...links);
  $('evidence-note').hidden = !s.payout?.evmEvidence;
  $('evidence-note').textContent = s.payout?.evmEvidence || '';
}

function render(s) {
  control(s);
  const open = s.status === 'OPEN';
  const locked = open ? (s.deposits & 1) + ((s.deposits >> 1) & 1) : 0;
  $('amount-label').textContent = s.payout ? 'Paid to ' + s.winner : 'Currently locked';
  $('amount').textContent = s.payout ? cnpy(s.payout.potMicroCNPY) : String(locked);
  $('people').replaceChildren(
    ...names.map((name, i) => {
      const row = element('div', undefined, 'player');
      const locked = !!(s.deposits & (1 << i));
      const status =
        s.status === 'SETTLED'
          ? name === s.winner
            ? 'Received the pot'
            : 'Round complete'
          : s.status === 'REFUNDED' && locked
            ? 'Stake returned'
            : s.bids[i]
              ? 'Bid sealed'
              : locked
                ? 'Stake locked'
                : 'Awaiting stake';
      row.append(element('strong', name), element('span', status));
      return row;
    }),
  );
  renderActivity(s);
  renderPayout(s);
  if (s.relayError && !pending) $('message').textContent = 'Relayer retrying · ' + s.relayError;
}
function setStep(key, label) {
  if (key !== stepKey) stepStarted = Date.now();
  stepKey = key;
  checkLabel = label;
  updateStatusClock();
}

function updateStatusClock() {
  const now = Date.now();
  const disconnected = !$('connection').hidden;
  const label = disconnected ? 'connection' : checkLabel;
  $('status-clock').hidden = !label;
  if (label) {
    const deadline = polling ? pollStarted + requestTimeout : nextPollAt;
    const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
    $('check-countdown').textContent = polling
      ? 'Checking ' + label + ' · request timeout in ' + seconds + 's'
      : 'Next ' + label + ' check in ' + seconds + 's';
    $('step-elapsed').textContent = Math.floor((now - stepStarted) / 1000) + 's on this step';
  }

}

async function refresh() {
  if (polling) return;
  polling = true;
  pollStarted = Date.now();
  updateStatusClock();
  try {
    const state = await api('state');
    const hasDraft = Array.from(document.querySelectorAll('input')).some(input => input.value !== '');
    if (state.uiRevision && state.uiRevision !== document.documentElement.dataset.uiRevision &&
        !pending && !bidInFlight && !hasDraft) {
      location.reload();
      return;
    }
    current = state;
    $('connection').hidden = true;
    render(current);
  } catch (err) {
    $('connection').textContent = 'Connection interrupted. Retrying automatically.';
    $('connection').hidden = false;
    if (!current) {
      $('phase').textContent = 'Connection issue';
      $('title').textContent = 'Waiting for the demo server';
      $('instruction').textContent = 'The demo will reconnect automatically when the server responds.';
      $('connection').textContent = err.message;
    }
  } finally {
    polling = false;
    nextPollAt = Date.now() + (checkLabel || pending ? 3000 : 6000);
    updateStatusClock();
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
window.addEventListener('online', refresh);
window.addEventListener('pageshow', event => {
  if (event.persisted) refresh();
});
refresh();
setInterval(() => {
  if (Date.now() >= nextPollAt) refresh();
  updateStatusClock();
}, 1000);
