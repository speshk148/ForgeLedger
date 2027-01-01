/**
 * ForgeLedger — build_catalog.js
 *
 * Merges:
 *   Layer 1: Live Shopify retail feeds (/products.json?limit=250)
 *   Layer 2: Local box_rosters.json (box contents + Game -> Faction -> Unit taxonomy)
 *
 * Into a single CORS-free static `catalog.json` that ForgeLedger fetches in 1 request.
 *
 * Usage (Node 18+):
 *   node build_catalog.js
 *   SHOPIFY_DOMAINS=a.com,b.com node build_catalog.js
 */

const fs = require('fs');
const path = require('path');

// Pull from multiple Shopify storefronts so limited-run Battleforces &
// out-of-stock kits stay in your master catalog automatically.
const SHOPIFY_DOMAINS = (
  process.env.SHOPIFY_DOMAINS ||
  process.env.SHOPIFY_DOMAIN ||
  'wargameportal.com,herrickgames.com,gamersguildaz.com'
)
  .split(',')
  .map((d) => d.trim())
  .filter(Boolean);

const MAX_PAGES = 40;
const EXCLUDE_RE = /(citadel|vallejo|army painter|pro acryl|paint|brush|spray|primer|glue|cement|tool|knife|clipper|pallet|palette|water-pot|book|codex|battletome|rulebook|novel|ebook|audiobook|cards|dice|mat|token|transfer|white dwarf|gift card|voucher|magazine|sleeves|deck box)/i;

function classifyGameAndCategory(title, productType = '', tags = '', vendor = '') {
  const hay = `${title} ${productType} ${tags} ${vendor}`.toLowerCase();
  let publisher = 'Games Workshop';
  let game = 'Warhammer 40K';
  let category = 'Unit / Kit';

  // Detect non-GW manufacturers & board games first
  if (/warlord games|bolt action|black powder|hail caesar|pike & shotte|blood red skies|konflikt '47/.test(hay)) {
    publisher = 'Warlord Games';
    if (/bolt action/.test(hay)) game = 'Bolt Action';
    else if (/black powder/.test(hay)) game = 'Black Powder';
    else if (/hail caesar/.test(hay)) game = 'Hail Caesar';
    else if (/blood red skies/.test(hay)) game = 'Blood Red Skies';
    else if (/konflikt '47/.test(hay)) game = "Konflikt '47";
    else game = 'Warlord Games';
  }
  else if (/atomic mass|star wars legion|shatterpoint|marvel crisis protocol/.test(hay)) {
    publisher = 'Atomic Mass Games';
    if (/shatterpoint/.test(hay)) game = 'Star Wars: Shatterpoint';
    else if (/legion/.test(hay)) game = 'Star Wars: Legion';
    else game = 'Marvel: Crisis Protocol';
  }
  else if (/corvus belli|\binfinity\b/.test(hay)) { publisher = 'Corvus Belli'; game = 'Infinity'; }
  else if (/board game|tabletop game|cmon|zombicide|gloomhaven|frosthaven|nemesis|blood rage/.test(hay)) {
    publisher = 'Board Games';
    game = 'Board Games';
    category = 'Board Game';
  }
  // All Warhammer game systems
  else if (/kill team|kill-team/.test(hay)) { game = 'Kill Team'; category = 'Kill Team'; }
  else if (/legions imperialis/.test(hay)) { game = 'Legions Imperialis'; category = 'Detachment'; }
  else if (/adeptus titanicus/.test(hay)) { game = 'Adeptus Titanicus'; category = 'Titan'; }
  else if (/age of sigmar|\baos\b|spearhead|stormcast|skaven|orruk|soulblight|seraphon|sylvaneth|kharadron|fyreslayer|idoneth|lumineth|khorne bloodbound|hedonites|maggotkin|slaves to darkness|ossiarch|flesh-eater|nighthaunt|gloomspite|ogor|sons of behemat/.test(hay)) {
    game = 'Age of Sigmar';
    category = /spearhead/.test(hay) ? 'Spearhead' : 'Unit / Kit';
  }
  else if (/horus heresy|solar auxilia|legiones astartes|mechanicum/.test(hay)) { game = 'Horus Heresy'; category = 'Unit / Kit'; }
  else if (/old world|bretonnia|tomb kings|dwarfen mountain|orc & goblin|orc and goblin/.test(hay)) { game = 'The Old World'; category = 'Unit / Kit'; }
  else if (/necromunda/.test(hay)) { game = 'Necromunda'; category = 'Gang / Kit'; }
  else if (/blood bowl/.test(hay)) { game = 'Blood Bowl'; category = 'Team / Kit'; }
  else if (/warcry/.test(hay)) { game = 'Warcry'; category = 'Warband'; }
  else if (/underworlds/.test(hay)) { game = 'Warhammer Underworlds'; category = 'Warband'; }
  else if (/middle-earth|mesbg|gondor|rohan|mordor|isengard/.test(hay)) { game = 'Middle-earth SBG'; category = 'Unit / Kit'; }

  if (/combat patrol/.test(hay)) category = 'Combat Patrol';
  else if (/boarding patrol/.test(hay)) category = 'Boarding Patrol';
  else if (/battleforce/.test(hay)) category = 'Battleforce';
  else if (/starter set|launch box/.test(hay)) category = 'Starter Set';

  return { publisher, game, category };
}

function detectFaction(title, productType = '', tags = '') {
  const hay = `${title} ${productType} ${tags}`.toLowerCase();

  // Warhammer 40K & Horus Heresy
  if (/\bt'?au\b|farsight|kroot|breacher|pathfinder|crisis battlesuit|devilfish|broadside|riptide|ghostkeel|stealth battlesuit/.test(hay)) return "T'au Empire";
  if (/space marine|adeptus astartes|ultramarine|blood angel|dark angel|space wolve|black templar|imperial fist|salamander|iron hand|raven guard|white scar|deathwatch|grey knight|intercessor|terminator|dreadnought|infernus/.test(hay)) return 'Space Marines';
  if (/adepta sororitas|sisters of battle|canoness|sacresant|arco-flagellant|battle sister|seraphim|zephyrim|retributor|exorcist|immolator/.test(hay)) return 'Adepta Sororitas';
  if (/astra militarum|imperial guard|cadian|catachan|death korps|krieg|leman russ|rogal dorn|sentinel|kasrkin|tempestus/.test(hay)) return 'Astra Militarum';
  if (/adeptus mechanicus|skitarii|kastelan|dunecrawler|tech-priest|belisarius/.test(hay)) return 'Adeptus Mechanicus';
  if (/adeptus custodes|custodian|allarus|vertus praetor|sisters of silence/.test(hay)) return 'Adeptus Custodes';
  if (/imperial knight|armiger|questoris|dominus/.test(hay)) return 'Imperial Knights';
  if (/chaos space marine|heretic astartes|legionaries|abaddon|black legion|word bearer|iron warrior|alpha legion|night lord/.test(hay)) return 'Chaos Space Marines';
  if (/death guard|plague marine|poxwalker|mortarion|bloat-drone/.test(hay)) return 'Death Guard';
  if (/thousand sons|rubric marine|scarab occult|magnus|tzangor|tzaangor/.test(hay)) return 'Thousand Sons';
  if (/world eaters|khorne berzerker|eightbound|angron|jakhals/.test(hay)) return 'World Eaters';
  if (/chaos knight|war dog/.test(hay)) return 'Chaos Knights';
  if (/chaos daemon|bloodletter|daemonette|plaguebearer|pink horror|great unclean one|bloodthirster|keeper of secrets/.test(hay)) return 'Chaos Daemons';
  if (/\borks?\b|beast snagga|squighog|boyz|nobz|gretchin|kommando|warboss|deff dread|trukk|meganobz/.test(hay)) return 'Orks';
  if (/necron|overlord|doomstalker|skorpekh|warrior|immortal|lychguard|canoptek|flayed one/.test(hay)) return 'Necrons';
  if (/tyranid|termagant|hormagaunt|carnifex|hive tyrant|psychophage|barbgaunt|ripper|genestealer|lictor|zoanthrope|biovore/.test(hay)) return 'Tyranids';
  if (/genestealer cult|neophyte|acolyte|aberrant|patriarch|magus/.test(hay)) return 'Genestealer Cults';
  if (/aeldari|craftworld|eldar|aspect warrior|farseer|wraithguard|wraithlord|guardian|dire avenger|howling banshee/.test(hay)) return 'Aeldari';
  if (/drukhari|dark eldar|kabalite|wych|incubi|raider|ravager|archon/.test(hay)) return 'Drukhari';
  if (/leagues of votann|hearthkyn|einhyr|sagitaur|hekaton|brokhyr/.test(hay)) return 'Leagues of Votann';
  if (/imperial agent|inquisitor|assassin|arbites|exaction/.test(hay)) return 'Imperial Agents';

  // Age of Sigmar
  if (/stormcast/.test(hay)) return 'Stormcast Eternals';
  if (/skaven|clanrat|stormvermin|rat ogor|warp lightning|grey seer/.test(hay)) return 'Skaven';
  if (/orruk|ironjawz|kruleboyz|ardboyz|gutrippaz/.test(hay)) return 'Orruk Warclans';
  if (/soulblight|deathrattle|vampire lord|blood knight|grave guard/.test(hay)) return 'Soulblight Gravelords';
  if (/seraphon|saurus|skink|kroxigor|slann/.test(hay)) return 'Seraphon';
  if (/sylvaneth|dryad|kurnoth|treelord/.test(hay)) return 'Sylvaneth';
  if (/kharadron|arkanaut|frigate|ironclad/.test(hay)) return 'Kharadron Overlords';
  if (/fyreslayer|vulkite|hearthguard/.test(hay)) return 'Fyreslayers';
  if (/idoneth|deepkin|namarti|akhelian/.test(hay)) return 'Idoneth Deepkin';
  if (/lumineth|vanari|alarith/.test(hay)) return 'Lumineth Realm-lords';
  if (/slaves to darkness|chaos warrior|chaos knight|varanguard/.test(hay)) return 'Slaves to Darkness';
  if (/nighthaunt|chainrasp|bladegheist/.test(hay)) return 'Nighthaunt';
  if (/ossiarch|mortek|necropolis stalker/.test(hay)) return 'Ossiarch Bonereapers';
  if (/flesh-eater|ghoul|crypt horror|crypt flayer/.test(hay)) return 'Flesh-eater Courts';
  if (/gloomspite|grot|squig|troggoth/.test(hay)) return 'Gloomspite Gitz';
  if (/ogor mawtribe|irongut|glutton/.test(hay)) return 'Ogor Mawtribes';
  if (/sons of behemat|mega-gargant|mancrusher/.test(hay)) return 'Sons of Behemat';
  if (/maggotkin|blightking|putrid/.test(hay)) return 'Maggotkin of Nurgle';
  if (/hedonites|blissbarb|symbaresh/.test(hay)) return 'Hedonites of Slaanesh';
  if (/blades of khorne|bloodreaver|blood warrior/.test(hay)) return 'Blades of Khorne';
  if (/disciples of tzeentch|kairic acolyte/.test(hay)) return 'Disciples of Tzeentch';

  // The Old World
  if (/bretonnia/.test(hay)) return 'Kingdom of Bretonnia';
  if (/tomb king/.test(hay)) return 'Tomb Kings of Khemri';
  if (/dwarfen mountain/.test(hay)) return 'Dwarfen Mountain Holds';
  if (/orc & goblin|orc and goblin/.test(hay)) return 'Orc & Goblin Tribes';

  return '';
}

async function fetchShopifyProducts(domain) {
  const items = [];
  const seen = new Set();

  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `https://${domain}/products.json?limit=250&page=${page}`;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'ForgeLedger-CatalogBuilder/1.0' } });
      if (!res.ok) break;
      const data = await res.json();
      const batch = Array.isArray(data?.products) ? data.products : [];
      if (batch.length === 0) break;

      for (const item of batch) {
        const title = String(item.title || '').trim();
        const vendor = String(item.vendor || '').trim();
        const productType = String(item.product_type || '').trim();
        const tags = Array.isArray(item.tags) ? item.tags.join(' ') : String(item.tags || '');
        const isKnownSystem = /games workshop|warhammer|citadel|kill team|necromunda|blood bowl|horus heresy|old world|age of sigmar|warcry|underworlds|legions imperialis|adeptus titanicus|middle-earth|warlord games|bolt action|atomic mass|star wars legion|shatterpoint|marvel crisis protocol|corvus belli|board game/i.test(`${vendor} ${productType} ${tags} ${title}`);
        if (!isKnownSystem || !title || EXCLUDE_RE.test(`${title} ${productType}`)) continue;

        const key = title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);

        const { publisher, game, category } = classifyGameAndCategory(title, productType, tags, vendor);
        const faction = detectFaction(title, productType, tags);
        const variant = item.variants?.[0] || {};
        items.push({
          id: String(item.handle || key.replace(/[^a-z0-9]+/g, '-')),
          name: title,
          sku: variant.sku || '',
          barcode: variant.barcode || '',
          publisher,
          game,
          faction,
          category,
          members: [],
          source: `shopify:${domain}`,
        });
      }
      if (batch.length < 250) break;
    } catch (err) {
      console.warn(`[shopify] page ${page} failed: ${err.message}`);
      break;
    }
  }
  return items;
}

function findRosterMatch(productName, overlayBoxes) {
  const hay = productName.toLowerCase();
  return overlayBoxes.find((box) => {
    if (box.name && hay === box.name.toLowerCase()) return true;
    const kws = Array.isArray(box.matchKeywords) ? box.matchKeywords : [];
    return kws.length > 0 && kws.every((kw) => hay.includes(kw.toLowerCase()));
  }) || null;
}

async function main() {
  const overlayPath = path.join(process.cwd(), 'box_rosters.json');
  const overlay = fs.existsSync(overlayPath)
    ? JSON.parse(fs.readFileSync(overlayPath, 'utf8'))
    : { boxes: [], units: [] };

  const retail = [];
  for (const domain of SHOPIFY_DOMAINS) {
    console.log(`[build_catalog] Fetching retail products from ${domain}...`);
    const batch = await fetchShopifyProducts(domain);
    console.log(`[build_catalog]   -> ${batch.length} items from ${domain}`);
    retail.push(...batch);
  }

  const mergedBoxes = new Map();

  // Seed curated boxes first so their structured rosters are always present
  for (const box of overlay.boxes || []) {
    mergedBoxes.set(box.name.toLowerCase(), {
      id: box.id,
      name: box.name,
      sku: '',
      barcode: '',
      publisher: box.publisher || 'Games Workshop',
      game: box.game,
      faction: box.faction,
      category: box.category,
      members: box.members || [],
      source: 'overlay:box_rosters',
    });
  }

  // Merge retail boxes and attach matching rosters from Layer 2
  for (const item of retail) {
    const match = findRosterMatch(item.name, overlay.boxes || []);
    const key = item.name.toLowerCase();
    if (mergedBoxes.has(key)) {
      const existing = mergedBoxes.get(key);
      if (item.sku) existing.sku = item.sku;
      if (item.barcode) existing.barcode = item.barcode;
      continue;
    }
    mergedBoxes.set(key, {
      ...item,
      faction: match?.faction || item.faction,
      game: match?.game || item.game,
      category: match?.category || item.category,
      members: match?.members || [],
    });
  }

  const catalog = {
    version: '1.0.0',
    generatedAt: new Date().toISOString(),
    sources: SHOPIFY_DOMAINS,
    boxes: Array.from(mergedBoxes.values()).sort((a, b) => a.name.localeCompare(b.name)),
    units: overlay.units || [],
  };

  const outPath = path.join(process.cwd(), 'catalog.json');
  fs.writeFileSync(outPath, JSON.stringify(catalog, null, 2), 'utf8');
  console.log(`[build_catalog] Wrote ${catalog.boxes.length} boxes & ${catalog.units.length} units to ${outPath}`);
}

main().catch((err) => {
  console.error('[build_catalog] Failed:', err);
  process.exit(1);
});
