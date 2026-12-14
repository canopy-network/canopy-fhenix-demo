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
let previewStarted = 0;
let previewProgress = '';
let current,
  pending = false,
  viewKey = '',
  polling = false,
  previewing = false;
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
  $('message').textContent = progress;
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
    s.contract && !s.status && s.opening?.includedBlock == null ? s.block : null,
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
        s.payout ? 'Canopy committed the payout. Both bid values remain private.' : 'Canopy committed the payout. Reading the settlement receipt.',
        s.payout ? null : 'receipt',
      );
    else if (s.status === 'FAILED')
      describe(
        'Reverted',
        'Round opening failed',
        'The EVM did not confirm the round opening. The receipt contains the transaction details.', null,
      );
    else if (done)
      describe(
        'Expired',
        s.status === 'REFUNDED' ? 'Canopy refunded the deposits' : 'The round expired',
        'The Canopy settlement deadline has passed.', null,
      );
    else
      describe(
        'Ready',
        'Create a live round',
        'Your local gas wallet opens a round on the shared Arbitrum Sepolia contract. Its unique round ID links both bids to your Canopy escrow.',
      );
    if (s.funded)
      controls.append(
        button(done ? 'Create another round' : 'Create round', () =>
          transaction('create', () => ({ previousRound: s.roundId || s.contract }), 'Signing the round creation…'),
        ),
      );
    if (s.funded) return;
  }
  if ((!s.contract || done) && !s.funded) {
    if (!done)
      describe(
        'Awaiting gas',
        'Fund the demo wallet',
        'Send 0.003 test ETH on Arbitrum Sepolia to cover round creation and both players’ gas. This screen updates when it arrives.', 'balance',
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
        'The relayer is looking for your transaction in an Arbitrum Sepolia block. The latest reported block is ' + s.block.toLocaleString() + '.', 'receipt');
    } else {
      describe('Canopy escrow', 'Opening the escrow on Canopy',
        'Arbitrum included your round in block ' + includedBlock.toLocaleString() +
        '. Alice’s button unlocks when Canopy confirms the escrow.', 'escrow');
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
      'Canopy has opened the escrow, but the round is missing from the current Arbitrum chain. If it stays missing, Canopy refunds any locked stakes at expiry.', 'round');
    return;
  }
  if (s.deposits !== 3) {
    const slot = s.deposits & 1 ? 1 : 0;
    describe(
      'Canopy escrow',
      'Lock ' + names[slot] + '’s stake',
      'Commit 1 test CNPY from ' +
        names[slot] +
        '’s local Canopy wallet. Bidding opens when both deposits are confirmed.',
    );
    controls.append(
      button('Lock 1 CNPY as ' + names[slot], () =>
        transaction(
          'join',
          () => ({ slot, contract: s.contract, roundId: s.roundId }),
          'Waiting for the Canopy deposit to commit…',
        ),
      ),
    );
    return;
  }
  if (!s.active) {
    describe(
      'Activating',
      'Both stakes are locked',
      'The operator is enabling encrypted bidding on the EVM contract.', 'activation',
    );
    return;
  }
  if (bidInFlight) {
    const name = names[bidInFlight.slot];
    if (broadcast) {
      describe('Bid broadcast', 'Confirming ' + name + '’s bid',
        'Your encrypted bid has been sent. This panel advances when the auction contract records it.', 'bid');
      controls.append(link('View bid on Arbiscan ↗', explorer + '/tx/' + bidHash));
    } else if (bidInFlight.stage === 'encrypting') {
      describe('Browser encryption', 'Encrypting ' + name + '’s bid',
        bidInFlight.progress || 'Your browser encrypts the score and requests a signed ciphertext handle from Fhenix.');
    } else {
      describe('Submitting bid', 'Sending ' + name + '’s encrypted bid',
        'The local signer checks the bidder’s gas balance and sends the ciphertext to Arbitrum Sepolia.');
    }
    return;
  }
  if (!s.bids.every(Boolean)) {
    const slot = s.bids[0] ? 1 : 0;
    describe(
      'Private bids',
      'Bid as ' + names[slot],
      (s.bids[1 - slot] ? names[1 - slot] + '’s bid is sealed. ' : '') +
        'Enter a whole-number score. A higher score wins the pot.',
    );
    controls.append(scoreForm(slot, s));
    return;
  }
  if (!s.published) {
    describe(
      'CoFHE computation',
      'Comparing the sealed bids',
      'Fhenix computes the winner bit. The relayer requests its signed decryption and publishes it on Arbitrum Sepolia.', 'winner',
    );
  } else {
    const result = s.publishedWinner ? s.publishedWinner + ' won the comparison. ' : '';
    const count = s.winnerConfirmations;
    const needed = s.requiredConfirmations;
    if (count === needed) {
      describe('Settlement', 'Waiting for the Canopy payout',
        result + 'All five confirmations are in. The relayer submits the payout automatically.', 'payout');
    } else {
      const title = count == null ? 'Checking the winner’s confirmations' : count + ' of ' + needed + ' confirmations';
      const remaining = needed - count;
      const detail = count == null ? 'The relayer is checking the winner’s publication block.'
        : remaining + (remaining === 1 ? ' more Arbitrum block' : ' more Arbitrum blocks') + ' needed before payout.';
      describe('Settlement', title, result + detail, 'confirmation', 'confirmations');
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
  const receiptURL = '/api/receipts/' + (s.roundId || s.contract);
  if (!s.payout) {
    panel.append(element('p', 'Reading the settlement transaction and balance snapshots…'),
      link('View settlement receipt ↗', receiptURL));
    return;
  }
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
    row('Pot paid', cnpy(receipt.potMicroCNPY) + ' CNPY'),
    row('Settlement fee · paid by relayer', cnpy(tx.relayerFeeMicroCNPY) + ' CNPY'),
    receipt.winnerPublicationHash ? link('Winner publication on Arbiscan ↗', explorer + '/tx/' + receipt.winnerPublicationHash) : element('p', receipt.evmEvidence),
    link('Canopy settlement · block ' + tx.blockHeight + ' ↗', receiptURL),
    element('code', tx.transactionHash, 'hash'));
}
function render(s) {
  control(s);
  const open = s.status === 'OPEN';
  $('amount').textContent = open ? String((s.deposits & 1) + ((s.deposits >> 1) & 1)) : '0';
  $('height').textContent = Number(s.height).toLocaleString();
  $('expiry').textContent = s.expiry ? Number(s.expiry).toLocaleString() : '—';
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
  const links = [];
  if (s.roundId) links.push(element('small', 'Round ID'), element('code', s.roundId, 'hash'));
  links.push(link(s.contract && !s.roundId ? 'View auction contract ↗' : 'Shared auction contract ↗',
    explorer + '/address/' + (s.contract || s.sharedContract)));
  for (const [k, hash] of Object.entries(s.receipts).filter(([name]) => name !== 'publication' || !s.payout))
    links.push(
      link(
        { creation: 'Round creation', deployment: 'Deployment', bid0: 'Alice’s encrypted bid', bid1: 'Bob’s encrypted bid', publication: 'Winner publication on Arbiscan' }[k] +
          ' ↗',
        explorer + '/tx/' + hash,
      ),
    );
  if (s.resultBlock || s.finalizedBlock)
    links.push(link('EVM result block ↗', explorer + '/block/' + (s.resultBlock || s.finalizedBlock)));
  $('links').replaceChildren(...links);
  renderPayout(s);
  $('preview-guide').querySelector('a').textContent = 'Go to Round Control · ' + $('title').textContent + ' ↑';
  $('previewButton').disabled = previewing;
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
  if (previewing) {
    $('preview-clock').textContent = previewProgress + ' · ' + Math.floor((now - previewStarted) / 1000) + 's elapsed';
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
        !pending && !bidInFlight && !previewing && !hasDraft) {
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
      $('instruction').textContent = err.message;
      $('previewButton').disabled = true;
    }
  } finally {
    polling = false;
    nextPollAt = Date.now() + (checkLabel || pending ? 3000 : 6000);
    updateStatusClock();
  }
}
$('preview').onsubmit = async (e) => {
  e.preventDefault();
  if (!current || previewing) return;
  const { players, previewContract } = current;
  previewing = true;
  previewStarted = Date.now();
  previewProgress = 'Connecting to Fhenix · 5 encryption stages left';
  $('preview-clock').hidden = false;
  updateStatusClock();
  $('previewButton').disabled = true;
  $('preview-guide').hidden = true;
  $('proof').textContent = 'Encrypting locally and contacting the Fhenix verifier…';
  try {
    const { encryptBid } = await import('/crypto/encrypt.js');
    const result = await encryptBid($('sample').value, players[0], previewContract, (progress) => {
      previewProgress = progress;
      updateStatusClock();
    });
    $('sample').value = '';
    $('proof').replaceChildren(
      element('small', 'Practice score encrypted'),
      element('code', result.handle, 'hash'),
      element('span', 'This handle is your preview result. You can leave it here. Your live bid is a separate submission in Round Control.'),
    );
    $('preview-guide').hidden = false;
  } catch (err) {
    $('proof').textContent = 'Encryption failed · ' + err.message;
  } finally {
    previewing = false;
    $('preview-clock').hidden = true;
    $('previewButton').disabled = !current;
  }
};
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
