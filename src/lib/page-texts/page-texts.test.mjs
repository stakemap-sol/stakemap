import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, fmtShare, fmtShort, fmtSol, shortKey, stakerTexts, validatorTexts } from './page-texts.mjs';

test('names lose pictographs and offers, not themselves', () => {
  const cases = {
    'CryptoVik': 'CryptoVik',
    'P2P.org': 'P2P.org',
    'algo|stake': 'algo|stake',
    'Shinobi Systems \u{1F680} stakeview.app': 'Shinobi Systems',
    'Laine \u2764\ufe0f  by SOL Strategies': 'Laine by SOL Strategies',
    'Allnodes\u00a0\u26a1\ufe0f 0% fee': 'Allnodes',
    'Haus \u2013 Best APY & No Fees': 'Haus',
    '0% Fees | Easy 2 Stake | Jito MEV': 'Easy 2 Stake',
    'Lifetime 0% fee + full MEV payout | Alphasearch': 'Alphasearch',
    'Nordic Staking 0% fee top APY 3+ years': 'Nordic Staking',
    'Solayer Validator [5% Commission + 100% MEV Kickback]': 'Solayer Validator',
    'Bit Mining Limited (NYSE: BTCM)': 'Bit Mining Limited',
    'El Matador de Fees': 'El Matador de Fees',
    'S - BLOCKCHAIN': 'S - BLOCKCHAIN',
    'SOL\u2699\ufe0fMECH': 'SOL MECH',
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(cleanName(raw), want, raw);
});

test('no usable name', () => {
  for (const raw of ['', null, '-', '___', '6hTLQ5HSdWcpZkbXmZxXaGjCgTh7zh8UeWKWKgGE1BPp']) assert.equal(cleanName(raw), null);
});

test('numbers', () => {
  assert.equal(fmtSol(152_469_798_923_748), '152,470');
  assert.equal(fmtSol(1_010_000_000), '1.01');
  assert.equal(fmtSol(0), '0');
  assert.equal(fmtShort(9_699_548e9), '9.70M');
  assert.equal(fmtShort(999_960e9), '1.00M');
  assert.equal(fmtShort(69_416e9), '69.4K');
  assert.equal(fmtShare(1, 3000), 'less than 0.1%');
  assert.equal(fmtShare(2999.9, 3000), 'more than 99.9%');
  assert.equal(shortKey('Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub'), 'Fhks5guk...6bub');
});

const base = {
  name: 'CryptoVik', vote: 'Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub',
  active: 152_470e9, activating: 0, rank: 350, validators: 691, epoch: 1125, date: '2026-12-26T19:08:14Z',
  stakers: [{ short: 'SFDP', inline: 'the Solana Foundation Delegation Program', active: 69_416e9 }, { short: 'BlazeStake', active: 1e9 }],
  other: { active: 2_238e9, accounts: 51 },
};

test('a validator: the first sentence answers, a staker of 1 SOL is not named', () => {
  const t = validatorTexts(base);
  assert.equal(t.title, 'CryptoVik: who stakes with this Solana validator | StakeMap');
  assert.match(t.lead[0], /152,470 SOL of active stake, number 350 of 691 by stake, at epoch 1125 \(26 December 2026\)/);
  assert.ok(!t.lead.join(' ').includes('BlazeStake'));
  assert.ok(t.description.length <= 160);
});

test('a validator that lost its stake, one without a name, two with the same name', () => {
  assert.match(validatorTexts({ ...base, active: 0 }).title, /who staked with/);
  assert.equal(validatorTexts({ ...base, name: '-' }).title, 'Solana validator Fhks5guk...6bub: who stakes with it');
  assert.match(validatorTexts({ ...base, duplicate: true }).title, /^CryptoVik \(Fhks\.\.\.\):/);
});

test('a staker with many validators and with one', () => {
  const page = { name: 'Jito Stake Pool', token: 'JitoSOL', what: 'the stake pool behind JitoSOL, a liquid staking token', former: [] };
  const many = stakerTexts({ page, active: 9_699_548e9, network: 416_799_548e9, epoch: 1125, date: base.date, validators: 415, largest: { name: 'JitoSOL Prime', active: 2_434_538e9 }, median: 21_878e9 });
  assert.equal(many.title, 'Jito Stake Pool (JitoSOL) validators: who gets its stake');
  assert.match(many.lead[1], /9,699,548 SOL with 415 Solana validators\. That is 2\.3% of all active stake/);
  const one = stakerTexts({ page: { ...page, name: 'Helius Staked SOL', token: 'hSOL', what: 'a liquid staking token of Helius' }, active: 1e15, network: 4e17, epoch: 1125, date: base.date, validators: 1, largest: { name: 'Helius', active: 1e15 } });
  assert.match(one.title, /its Solana validator and stake/);
  assert.match(one.lead[1], /with one Solana validator, Helius\./);
});
