import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, fmtShare, fmtShort, fmtSol, listTexts, shortKey, stakerTexts, validatorTexts } from './page-texts.mjs';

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
  assert.match(many.lead[2] + (many.lead[3] || ''), /The median validator gets 21,878 SOL\./);
  const rest = stakerTexts({ page, active: 9_699_548e9, network: 416_799_548e9, epoch: 1125, date: base.date, validators: 415, funded: 299, largest: { name: 'JitoSOL Prime', active: 2_434_538e9 }, median: 21_908e9 });
  assert.match(rest.lead.join(' '), /299 of the 415 validators get 100 SOL or more, and the one in the middle of them gets 21,908 SOL\./);
  const one = stakerTexts({ page: { ...page, name: 'Helius Staked SOL', token: 'hSOL', what: 'a liquid staking token of Helius' }, active: 1e15, network: 4e17, epoch: 1125, date: base.date, validators: 1, largest: { name: 'Helius', active: 1e15 } });
  assert.match(one.title, /its Solana validator and stake/);
  assert.match(one.lead[1], /with one Solana validator, Helius\./);
});

test('the whole vote account stands in the description', () => {
  const stakers = [['SFDP', 69_501], ['Jito', 24_467], ['The Vault', 15_582]].map(([short, a]) => ({ short, active: a * 1e9 }));
  const d = validatorTexts({ ...base, stakers }).description;
  assert.equal(d, 'CryptoVik has 152,470 SOL of stake at epoch 1125. Largest stakers: SFDP 69.5K, Jito 24.5K. Vote account Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub.');
  assert.ok(d.length <= 160);
  assert.match(validatorTexts({ ...base, name: null, stakers }).description, /^Solana validator Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub has /);
  assert.match(validatorTexts({ ...base, stakers: stakers.slice(1, 2) }).description, /Largest staker: Jito 24\.5K\./);
});

test('names that need an article get one inside sentences only', () => {
  const page = { name: 'Solana Foundation', the: true, what: 'the organization that supports the Solana network' };
  const t = stakerTexts({ page, active: 32e15, network: 416e15, epoch: 1126, date: base.date, validators: 327 });
  assert.match(t.description, /^The Solana Foundation stakes 32\.00M SOL/);
  assert.match(t.lead[0], /^The Solana Foundation is the organization/);
  assert.equal(t.h1, 'Solana Foundation');
  assert.equal(t.headings.rules, 'How the Solana Foundation chooses validators');
});

test('a note stands right after the name, before everything else', () => {
  const page = { name: 'Sold to FTX and Alameda, 2021 (once locked)', what: 'SOL that was locked once and is still staked', describe: 'Sold to FTX and Alameda, 2021: {sol} SOL that was locked once and is still staked, on {n} Solana validators', says: '{sol} SOL of it is on {n} validators', note: 'It does not belong to them any more.' };
  const t = stakerTexts({ page, active: 21_140e9, network: 416e15, epoch: 1129, date: base.date, validators: 4 });
  assert.match(t.description, /at epoch 1129\. It does not belong to them any more\./);
  assert.ok(t.description.length <= 160);
  assert.equal(t.lead[1], 'It does not belong to them any more.');
});

test('the list of delegation programs is optional', () => {
  const common = { epoch: 1126, date: base.date, validators: 691, stakers: 64, network: 416e15 };
  assert.equal(listTexts(common).programs, undefined);
  const { programs } = listTexts({ ...common, programs: { count: 15, active: 45e15, largest: { name: 'the Solana Foundation Delegation Program', active: 23e15, validators: 315 }, checked: 'December 2026' } });
  assert.ok(programs.title.length <= 62 && programs.description.length <= 160);
  assert.match(programs.lead, /^15 programs and stake pools with published rules delegate 45,000,000 SOL/);
});
