// The data API in one place: the page /api/, its Markdown twin /api.md and
// /openapi.json are built from this file, so they cannot drift apart.
// The long reference with every field stays in DATA_API.md of the data repo.

import { SITE } from './site';

const NET = 'mainnet-beta';
export const API_BASE = SITE.data.apiBase;
export const EXAMPLE_VOTE = 'Fhks5gukimP6vxKYbRY4V1aw888EgHhpdDSscD9V6bub';

export const API_PAGE = {
  path: '/api/',
  title: 'Solana staking data API: pools, validators, history | StakeMap',
  description:
    'Free JSON API for Solana stake: who stakes with which validator now and in every epoch since July 2025, who came, who left and why. No key, open license.',
  h1: 'Solana staking data API',
  lead: 'The data behind StakeMap is open. A set of JSON files tells who stakes with every Solana validator, right now and in every epoch since July 2025: stake pools, delegation programs, exchanges and other large holders. It also shows who came, who left and, for the programs that say it, why. There is no key and no sign-up, the license is CC BY 4.0, and a website may read the files straight from the browser.',
};

export interface ApiFile {
  id: string;
  part: 'stake' | 'moves' | 'programs' | 'help';
  path: string;
  title: string;
  what: string;
  changes: string;
  // Seconds a browser may keep the file. Left out where the CDN sets a longer time.
  maxAge?: number;
  type?: 'application/json' | 'text/csv';
  param?: { name: string; description: string; example: string; missing: string };
}

export const PARTS: { id: ApiFile['part']; title: string }[] = [
  { id: 'stake', title: 'The stake, now and epoch by epoch' },
  { id: 'moves', title: 'Who came and who left' },
  { id: 'programs', title: 'Why a validator gets stake, and what it can get' },
  { id: 'help', title: 'Addresses, names and freshness' },
];

export const FILES: ApiFile[] = [
  {
    id: 'getLive',
    part: 'stake',
    path: `/${NET}/live.json`,
    title: 'Every validator now',
    what: 'The current epoch: each validator with its name, keys, commission and client, and its stake by pool, program and holder.',
    changes: 'every few minutes',
    maxAge: 60,
  },
  {
    id: 'getValidator',
    part: 'stake',
    path: `/${NET}/validators/{vote}.json`,
    title: 'One validator, every epoch',
    what: 'Its stake and rank in each finished epoch, split by staker, with former names, commission and client.',
    changes: 'once per epoch',
    maxAge: 300,
    param: { name: 'vote', description: 'Vote account of the validator', example: EXAMPLE_VOTE, missing: 'No validator with this vote account since epoch 820' },
  },
  {
    id: 'getValidators',
    part: 'stake',
    path: `/${NET}/validators/index.json`,
    title: 'All validators since July 2025',
    what: 'Every validator seen since epoch 820, active or gone: keys, current and former names, first and last epoch, latest stake and rank.',
    changes: 'once per epoch',
    maxAge: 300,
  },
  {
    id: 'getHistory',
    part: 'stake',
    path: `/${NET}/aggregated-history.json`,
    title: 'Every pool, every epoch',
    what: 'Stake and number of validators of each pool, program and holder in each finished epoch, with the totals of the network.',
    changes: 'once per epoch',
    maxAge: 300,
  },
  {
    id: 'getAllPools',
    part: 'stake',
    path: `/${NET}/app/pools.json`,
    title: 'Every stake pool of Solana',
    what: 'All pools of the three stake pool programs that hold 1 SOL or more: address, token, name, stake and number of validators.',
    changes: 'once per epoch',
    maxAge: 300,
  },
  {
    id: 'getUnlocks',
    part: 'stake',
    path: `/${NET}/unlocks.json`,
    title: 'When locked stake opens',
    what: 'Stake accounts with a lockup that still runs, by day and by month of its end, and the validators that hold them.',
    changes: 'once per epoch',
    maxAge: 300,
  },
  {
    id: 'getStakers',
    part: 'moves',
    path: `/${NET}/stakers/index.json`,
    title: 'All pools, programs and holders',
    what: 'One line for each staker: its name, group and category, its active stake now and one epoch earlier, and the number of its validators.',
    changes: 'once per epoch',
    maxAge: 300,
  },
  {
    id: 'getStaker',
    part: 'moves',
    path: `/${NET}/stakers/{group}.json`,
    title: 'One pool, program or holder',
    what: 'The validators it stakes with in the running epoch, how many of them are new and how many are gone, its keys, and its stake in every epoch since July 2025.',
    changes: 'once per epoch',
    maxAge: 300,
    param: { name: 'group', description: 'Group of the registry', example: 'JITO_POOL', missing: 'No staker with this group. OTHER has no file of its own' },
  },
  {
    id: 'getEvents',
    part: 'moves',
    path: `/${NET}/events/latest.json`,
    title: 'Who came and who left',
    what: 'Every move of 1,000 SOL or more between a staker and a validator in the last ten finished epochs, with its kind, the stake before and after and the reason where the program gives one. Where the owner of the stake is not known, from 10,000 SOL.',
    changes: 'once per epoch',
    maxAge: 300,
  },
  {
    id: 'getStakerEvents',
    part: 'moves',
    path: `/${NET}/events/by-group/{group}.json`,
    title: 'The moves of one staker',
    what: 'The same for one pool, program or holder, in every epoch since July 2025.',
    changes: 'once per epoch',
    maxAge: 300,
    param: { name: 'group', description: 'Group of the registry', example: 'JITO_POOL', missing: 'No moves of a staker with this group' },
  },
  {
    id: 'getReasons',
    part: 'programs',
    path: `/${NET}/programs/by-validator/{vote}.json`,
    title: 'Why a validator gets stake',
    what: 'What the programs say about one validator in up to 60 epochs: its seat or verdict, the target, the parts of it by reason, and the rules it meets or misses.',
    changes: 'once per epoch',
    maxAge: 300,
    param: { name: 'vote', description: 'Vote account of the validator', example: EXAMPLE_VOTE, missing: 'None of the covered programs has looked at this validator' },
  },
  {
    id: 'getPrograms',
    part: 'programs',
    path: `/${NET}/programs/index.json`,
    title: 'The programs that say why',
    what: 'The pools and programs whose reasons are covered, each with its source and its first and last epoch.',
    changes: 'once per epoch',
    maxAge: 300,
  },
  {
    id: 'getProgram',
    part: 'programs',
    path: `/${NET}/programs/{program}/latest.json`,
    title: 'One program, every validator',
    what: 'For each validator the verdict, the target, the stake it has from the program and what keeps it out, with the limits of that epoch where the program publishes them.',
    changes: 'once per epoch',
    maxAge: 300,
    param: { name: 'program', description: 'Key from programs/index.json', example: 'sfdp', missing: 'No program with this key' },
  },
  {
    id: 'getOffers',
    part: 'programs',
    path: `/${NET}/programs/offers.json`,
    title: 'What every program gives, and for what',
    what: 'The limits a validator has to meet, the seats that are taken, and what one SOL or one seat brings by the numbers of the last epoch, also in words.',
    changes: 'once per epoch',
    maxAge: 300,
  },
  {
    id: 'getParts',
    part: 'programs',
    path: `/${NET}/programs/{program}/parts.json`,
    title: 'What a program gives its stake for',
    what: 'The stake of one program split by reason, epoch by epoch, so one file shows how its rules have moved the stake.',
    changes: 'once per epoch',
    maxAge: 300,
    param: { name: 'program', description: 'Key from programs/index.json', example: 'vault', missing: 'No program with this key, or one that keeps no past yet' },
  },
  {
    id: 'getJitoRules',
    part: 'programs',
    path: `/${NET}/programs/jito/rules.json`,
    title: 'The settings of the Jito pool',
    what: 'The settings that decide who gets a seat, read from the chain, and every change of them since July 2026 with its transaction.',
    changes: 'when a setting changes',
    maxAge: 300,
  },
  {
    id: 'getVersions',
    part: 'programs',
    path: `/${NET}/programs/sfdp/versions.json`,
    title: 'Client versions for the Foundation program',
    what: 'The oldest Agave and Firedancer that the delegation program of the Solana Foundation accepts, on mainnet and on testnet, from the current epoch as far ahead as it has announced.',
    changes: 'a few times per day',
    maxAge: 300,
  },
  {
    id: 'getTestnetNodes',
    part: 'programs',
    path: `/${NET}/programs/sfdp/testnet.json`,
    title: 'The testnet node of every member of the Foundation program',
    what: 'Which members of the program are about to lose stake on mainnet because of their testnet node, from which epoch on, and when the stake can come back.',
    changes: 'every hour',
    maxAge: 300,
  },
  {
    id: 'getIndex',
    part: 'help',
    path: '/index.json',
    title: 'All files in one list',
    what: 'Every public address with a line about what is in it and how often it changes.',
    changes: 'when a file is added',
    maxAge: 3600,
  },
  {
    id: 'getManifest',
    part: 'help',
    path: `/${NET}/manifest.json`,
    title: 'The archive',
    what: 'The address of the newest snapshot and of one full snapshot per past epoch. Archived files never change.',
    changes: 'several times per epoch',
    maxAge: 60,
  },
  {
    id: 'getLogos',
    part: 'help',
    path: `/${NET}/logos/index.json`,
    title: 'Logos of validators',
    what: 'The validators that have a working logo. The picture is logos/{vote}.webp, square, 128 pixels.',
    changes: 'when a logo changes',
    maxAge: 300,
  },
  {
    id: 'getStatus',
    part: 'help',
    path: `/${NET}/status.json`,
    title: 'Is the data fresh',
    what: 'The current epoch, the time of the last successful run and the interval we aim for.',
    changes: 'after every run',
    maxAge: 30,
  },
  {
    id: 'getRegistry',
    part: 'help',
    path: '/registry/stakepools_list.csv',
    title: 'Who is who',
    what: 'The registry: each pool, program and holder with its keys on the chain, its group, category, website and logo.',
    changes: 'when a pool is added or changed',
    type: 'text/csv',
  },
];

export const RECIPES = [
  {
    title: 'Who stakes with a validator right now',
    lang: 'shell',
    code: `curl -s ${API_BASE}/${NET}/live.json \\
  | jq -r --arg vote ${EXAMPLE_VOTE} '
      .validators[] | select(.info.vote_pubkey == $vote)
      | .aggregations.by_group[]
      | [.name, (.active_lamports / 1e9 | floor)] | @tsv'`,
  },
  {
    title: 'How the stake of a pool changed, epoch by epoch',
    lang: 'python',
    code: `import requests

url = "${API_BASE}/${NET}/aggregated-history.json"
for epoch in requests.get(url, timeout=60).json()["epochs"][-10:]:
    pool = epoch["pool_stats"].get("JITO_POOL", {})
    sol = pool.get("active_lamports", 0) / 1e9
    print(epoch["epoch"], round(sol), pool.get("validator_count", 0))`,
  },
  {
    title: 'Who came to a program and who left it',
    lang: 'python',
    code: `import requests

url = "${API_BASE}/${NET}/events/by-group/SFDP_STAKE.json"
data = requests.get(url, timeout=60).json()
for row in data["events"][:20]:
    move = dict(zip(data["fields"], row))
    name = data["names"].get(move["vote"]) or move["vote"]
    print(move["epoch"], move["type"], name, round((move["after"] - move["before"]) / 1e9))`,
  },
  {
    title: 'What every program gives, in words',
    lang: 'bash',
    code: `curl -s ${API_BASE}/${NET}/programs/offers.json \\
  | jq -r '.programs[] | .name as $program | .offers[] | [$program, .label, .how] | @tsv'`,
  },
  {
    title: 'The latest finished epoch of one validator',
    lang: 'javascript',
    code: `const vote = '${EXAMPLE_VOTE}';
const answer = await fetch(\`${API_BASE}/${NET}/validators/\${vote}.json\`);
const { name, epochs } = await answer.json();
const last = epochs.at(-1);

console.log(name, last.epoch, last.active / 1e9, 'SOL, rank', last.stake_rank);
for (const [group, [active]] of Object.entries(last.groups)) {
  console.log(group, active / 1e9);
}`,
  },
];

export const NOTES = [
  {
    title: 'Ask with your assistant',
    text: [
      `StakeMap answers assistants directly, over the Model Context Protocol: add ${SITE.url}/mcp as a connector to Claude, ChatGPT or any other client that takes a remote server. It only reads, and no key is needed.`,
      'Then ask in your own words: who stakes with my validator, why did a pool take its stake back, what would bring me more stake, what changed on Solana this week. Every answer comes with the page it is taken from and with its epoch.',
    ],
  },
  {
    title: 'What the numbers mean',
    text: [
      'All amounts are lamports, and 1 SOL is 1,000,000,000 lamports. Active stake counts now, activating stake starts with the next epoch, deactivating stake leaves with it. Inside one epoch the active stake of a validator does not change.',
      'A group is one pool, program or holder in the registry, for example JITO_POOL, SFDP_STAKE for the delegation program of the Solana Foundation, or MARINADE. OTHER is stake whose owner nobody has named yet.',
      'In the files of moves and stakers a row is a list of values, and fields names its columns. The validators of a staker have the columns vote account, name, active, activating, deactivating and active one epoch earlier.',
      'A target is what a program means to give, actual is what the validator has from it. Many programs move their stake in steps, so the two can differ for a while.',
      'In offers.json a rate is what one SOL of the input brings, an equal share is the same for everybody inside, and next says what changes at a coming selection.',
    ],
  },
  {
    title: 'How fresh it is',
    text: [
      'The file status.json tells the time of the last successful run and the interval we aim for. When the data is older than three intervals, treat it as delayed. A snapshot is published only when it covers at least 95 percent of the validators and adds up with the stake that the network itself reports.',
      'Archived snapshots never change, so download each of them once. Asking for live.json more often than once a minute gives you the same file.',
    ],
  },
  {
    title: 'For AI assistants and agents',
    text: [
      'For a question about one validator take its file under validators/, for a pool or program its file under stakers/, for the latest changes events/latest.json, for the reason behind them programs/by-validator/, for the ways to get stake programs/offers.json, and for the state of this minute live.json. Name the epoch next to every number you quote.',
      'Send a User-Agent header of your own: the defaults of urllib in Python and of libwww in Perl are turned away, the other common clients pass.',
    ],
  },
];

export const CITE = {
  text: 'Data: StakeMap by CryptoVik, as of epoch N - https://stakemap.info/',
  html: '<a href="https://stakemap.info/">Data: StakeMap by CryptoVik</a>',
};

export const LINKS = [
  { href: '/openapi.json', text: 'OpenAPI file', what: 'the same list for tools and agents' },
  { href: '/api.md', text: 'This page as Markdown', what: 'for assistants and notes' },
  { href: SITE.data.apiDocsUrl, text: 'Full reference on GitHub', what: 'every field, the rules of the data, more examples' },
  { href: SITE.data.repoUrl, text: 'The dataset on GitHub', what: 'every archived snapshot, the registry and the guide to stake pools' },
];

const duration = (s: number) => (s < 60 ? `${s} seconds` : s === 60 ? 'a minute' : s === 3600 ? 'an hour' : `${s / 60} minutes`);
export const changesOf = (f: ApiFile) => f.changes + (f.maxAge ? `, cached for ${duration(f.maxAge)}` : '');

/** The page as Markdown: the same words, the same order. */
export function apiMarkdown(): string {
  return [
    `# ${API_PAGE.h1}`,
    '',
    API_PAGE.lead,
    '',
    `Base address: ${API_BASE}`,
    '',
    '## The files',
    '',
    ...PARTS.flatMap((p) => [
      `### ${p.title}`,
      '',
      '| File | What is in it | Changes |',
      '|---|---|---|',
      ...FILES.filter((f) => f.part === p.id).map((f) => `| ${API_BASE}${f.path} | ${f.title}. ${f.what} | ${changesOf(f)} |`),
      '',
    ]),
    '## Examples',
    '',
    ...RECIPES.flatMap((r) => [`### ${r.title}`, '', '```' + r.lang, r.code, '```', '']),
    ...NOTES.flatMap((n) => [`## ${n.title}`, '', ...n.text.flatMap((p) => [p, ''])]),
    '## License and how to name the source',
    '',
    `The data is free for any use, commercial included, under ${SITE.data.licenseName} (${SITE.data.licenseUrl}). Please name the source:`,
    '',
    '```',
    CITE.text,
    '```',
    '',
    '## More',
    '',
    ...LINKS.filter((l) => l.href !== '/api.md').map((l) => `- ${l.text}: ${new URL(l.href, SITE.url).href} - ${l.what}`),
    `- Contact: ${SITE.email}`,
    '',
  ].join('\n');
}

/** OpenAPI 3.1 for the same files. Schemas name the fields an agent needs first. */
export function openApi(version: string) {
  const lamports = { type: 'integer', description: 'Lamports, 1 SOL = 1000000000' };
  const stake = { active_lamports: lamports, activating_lamports: lamports, deactivating_lamports: lamports };
  const object = (properties: object, extra: object = {}) => ({ type: 'object', properties, ...extra });
  const array = (items: object) => ({ type: 'array', items });
  const text = { type: 'string' };
  const name = { type: ['string', 'null'], description: 'Null when the validator has not published a name' };
  const number = { type: 'number' };
  const integer = { type: 'integer' };
  const rows = (columns: string) => ({ type: 'array', description: `Rows as lists: ${columns}`, items: { type: 'array' } });
  const names = { type: 'object', description: 'Vote account -> name', additionalProperties: text };
  const part = object({ key: text, label: text, lamports });
  const record = object({
    state: { type: 'string', enum: ['in', 'out', 'applied', 'never'] },
    label: { type: 'string', description: 'The word of the program itself' },
    target: { type: ['integer', 'null'], description: 'Lamports the program means to give' },
    actual: { type: ['integer', 'null'], description: 'Lamports the validator has from it' },
    parts: array(part),
    issues: array(object({ key: text, label: text })),
  });
  const schemas: Record<string, object> = {
    getLive: object({
      metadata: object({ timestamp_utc: { type: 'string', format: 'date-time' }, epoch: integer, epoch_completed_percent: number, cluster_name: text }),
      pool_definitions: array(object({ short_name: text, long_name: text, group: text, category: text, type: text, public_key: text, description: text, url: text, image: text })),
      validators: array(object({
        info: object({ identity_pubkey: text, vote_pubkey: text, name, website: text, icon_url: text }),
        totals: object({ total_active_lamports: lamports, total_activating_lamports: lamports, total_deactivating_lamports: lamports, total_stake_accounts: integer }),
        aggregations: object({ by_group: array(object({ name: { type: 'string', description: 'Group of the registry, OTHER = no known owner' }, count: { type: 'integer', description: 'Stake accounts' }, ...stake })) }),
        meta: object({ commission: number, client: text, version: text, delinquent: { type: 'boolean' }, jito: { type: ['object', 'null'] } }),
      })),
    }),
    getValidator: object({
      vote: text,
      identity: text,
      name,
      aliases: array(text),
      first_epoch: integer,
      last_epoch: integer,
      epochs: array(object({
        epoch: integer,
        ts: { type: 'string', format: 'date-time' },
        active: lamports,
        activating: lamports,
        deactivating: lamports,
        accounts: integer,
        stake_rank: integer,
        groups: { type: 'object', description: 'Group of the registry -> [active, activating, deactivating, stake accounts], the amounts in lamports. A fifth number, where there is one, is the part of active that holders have taken out of the pool and that has not left yet, a sixth how much of it nobody has told to leave', additionalProperties: array(integer) },
      })),
    }),
    getValidators: object({
      last_epoch: integer,
      active_validators_count: integer,
      validators: array(object({ vote: text, identity: text, name, aliases: array(text), first_epoch: integer, last_epoch: integer, active_lamports: lamports, stake_rank: { type: ['integer', 'null'], description: 'Null when the validator is not in the latest finished epoch' } })),
    }),
    getHistory: object({
      last_aggregated_epoch: integer,
      epochs: array(object({
        epoch: integer,
        snapshot_timestamp_utc: { type: 'string', format: 'date-time' },
        totals: object({ active_lamports: lamports, validator_count: integer }),
        pool_stats: { type: 'object', description: 'Group of the registry -> its stake in this epoch', additionalProperties: object({ ...stake, validator_count: integer }) },
      })),
    }),
    getStakers: object({ epoch: integer, network: lamports, validators: integer, fields: array(text), stakers: rows('group, name, category, image, url, active, validators, previous') }),
    getStaker: object({
      group: text,
      epoch: integer,
      active: lamports,
      previous: { ...lamports, description: 'Active stake one epoch earlier, in lamports' },
      joined: integer,
      left: integer,
      validators: rows('vote account, name, active, activating, deactivating, active one epoch earlier'),
      history: object({ epochs: array(integer), active: array(integer), validators: array(integer) }),
    }),
    getEvents: object({ last_epoch: integer, names, fields: array(text), events: rows('epoch, until, vote, group, type, before, after, other, why') }),
    getStakerEvents: object({ group: text, last_epoch: integer, names, fields: array(text), events: rows('epoch, until, vote, type, before, after, other, why') }),
    getReasons: object({
      vote: text,
      programs: { type: 'object', description: 'Key of the program -> what it says', additionalProperties: object({ group: text, name: text, source: text, state: text, label: text, last_epoch: integer, epochs: array(record) }) },
    }),
    getAllPools: object({
      epoch: integer,
      pools_exist: { type: 'integer', description: 'All pools of the three programs, the empty ones included' },
      pools: array(object({ pool: text, authority: text, mint: text, name: text, symbol: text, program: text, lamports, active: lamports, validators: integer })),
    }),
    getUnlocks: object({
      epoch: integer,
      total: object({ lamports, accounts: integer, validators: integer }),
      days: array(object({ date: { type: 'string', format: 'date' }, lamports, accounts: integer, validators: integer })),
      months: array(object({ month: text, lamports, accounts: integer, validators: integer })),
    }),
    getOffers: object({
      programs: { type: 'object', description: 'Key of the program -> what it asks for and what it gives', additionalProperties: object({
        group: text,
        name: text,
        source: text,
        epoch: integer,
        asks: array(object({ key: text, label: text, limit: { type: ['number', 'string'] }, rule: { type: 'string', enum: ['min', 'max'] }, unit: text })),
        slots: array(object({ key: text, label: text, seats: integer, taken: integer })),
        offers: array(object({ key: text, label: text, kind: { type: 'string', enum: ['rate', 'equal', 'steps', 'range'] }, total: lamports, validators: integer, how: text })),
      }) },
    }),
    getParts: object({
      program: text,
      group: text,
      epochs: array(integer),
      validators: array(integer),
      target: array(integer),
      actual: array(integer),
      parts: array(object({ key: text, label: text, lamports: array(integer), validators: array(integer) })),
    }),
    getJitoRules: object({
      now: array(object({ key: text, label: text, value: number, unit: text })),
      changes: array(object({ epoch: integer, time: { type: 'string', format: 'date-time' }, tx: text, changes: array(object({ key: text, label: text, from: { type: ['number', 'null'], description: 'Null when the value before is not known' }, to: number })) })),
    }),
    getLogos: object({ size: integer, format: text, count: integer, logos: { type: 'object', description: 'Vote account -> the first 8 characters of the checksum of its logo', additionalProperties: text } }),
    getPrograms: object({ programs: array(object({ key: text, group: text, name: text, source: text, first_epoch: integer, last_epoch: integer })) }),
    getProgram: object({
      program: text,
      group: text,
      name: text,
      source: text,
      epoch: integer,
      parts_total: array(object({ key: text, label: text, lamports, validators: integer })),
      validators_count: integer,
      validators: { type: 'object', description: 'Vote account -> its record', additionalProperties: record },
    }),
    getVersions: object({ program: text, epochs: array(object({ epoch: integer, agave_min: text, firedancer_min: text })) }),
    getTestnetNodes: object({ epoch: integer, updated: text, validators: { type: 'object', description: 'Vote account -> the record of its testnet node', additionalProperties: { type: 'object' } } }),
    getIndex: object({ name: text, about: text, docs: text, license: text, cite_as: text, units: text, files: array(object({ url: text, about: text, changes: text })) }),
    getManifest: object({ latest_data_url: text, historic_data_urls: array(text), live_data_url: text, status_url: text, aggregated_history_url: text }),
    getStatus: object({ cluster: text, last_success_utc: { type: 'string', format: 'date-time' }, last_attempt_utc: { type: 'string', format: 'date-time' }, consecutive_failures: integer, current_epoch: integer, epoch_completed_percent: number, expected_interval_seconds: integer }),
  };
  const paths = Object.fromEntries(
    FILES.map((f) => {
      const type = f.type || 'application/json';
      return [
        f.path,
        {
          get: {
            operationId: f.id,
            summary: f.title,
            description: `${f.what} Changes: ${changesOf(f)}.`,
            ...(f.param && {
              parameters: [{ name: f.param.name, in: 'path', required: true, description: f.param.description, schema: text, example: f.param.example }],
            }),
            responses: {
              200: { description: f.title, content: { [type]: { schema: schemas[f.id] || text } } },
              ...(f.param && { 404: { description: f.param.missing } }),
            },
          },
        },
      ];
    }),
  );
  return {
    openapi: '3.1.0',
    info: {
      title: 'StakeMap data API',
      summary: 'Solana stake by pool and validator, live and for every epoch since July 2025',
      description: `${API_PAGE.lead} Please name the source: "${CITE.text}". Send a User-Agent header of your own.`,
      version,
      contact: { name: 'StakeMap by CryptoVik', url: `${SITE.url}${API_PAGE.path}`, email: SITE.email },
      license: { name: SITE.data.licenseName, url: SITE.data.licenseUrl },
    },
    externalDocs: { description: 'Every field, the rules of the data, more examples', url: SITE.data.apiDocsUrl },
    servers: [{ url: API_BASE }],
    paths,
  };
}
