/**
 * ForgeLedger — build_catalog.js
 *
 * Merges:
 *   Layer 1: Live Shopify retail feed (/products.json?limit=250)
 *   Layer 2: Local box_rosters.json (box contents + Game -> Faction -> Unit taxonomy)
 *
 * Into a single CORS-free static `catalog.json` that ForgeLedger fetches in 1 request.
 *
 * Usage (Node 18+):
 *   node build_catalog.js
 *   SHOPIFY_DOMAIN=your-store.com node build_catalog.js
 */

const fs = require('fs');
const path = require('path');

const SHOPIFY_DOMAIN = process.env.SHOPIFY_DOMAIN || 'wargameportal.com';
const MAX_PAGES = 40;
const EXCLUDE_RE = /(citadel|vallejo|army painter|pro acryl|paint|brush|spray|primer|glue|cement|tool|knife|clipper|pallet|palette|water-pot|book|codex|battletome|rulebook|novel|ebook|audiobook|cards|dice|mat|token|transfer|white dwarf|gift card|voucher|magazine|sleeves|deck box)/i;

function classifyGameAndCategory(title, productType = '', tags = '') {
  const hay = `${title} ${productType} ${tags}`.toLowerCase();
  let game = 'Warhammer 40K';
  let category = 'Unit / Kit';

  if (/kill team|kill-team/.test(hay)) { game = 'Kill Team'; category = 'Kill Team'; }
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

  return { game, category };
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
        const isGW = /games workshop|warhammer|citadel|kill team|necromunda|blood bowl|horus heresy|old world|age of sigmar|warcry|underworlds/i.test(`${vendor} ${productType} ${tags} ${title}`);
        if (!isGW || !title || EXCLUDE_RE.test(`${title} ${productType}`)) continue;

        const key = title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);

        const { game, category } = classifyGameAndCategory(title, productType, tags);
        const variant = item.variants?.[0] || {};
        items.push({
          id: String(item.handle || key.replace(/[^a-z0-9]+/g, '-')),
          name: title,
          sku: variant.sku || '',
          barcode: variant.barcode || '',
          game,
          faction: '',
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

  console.log(`[build_catalog] Fetching retail products from ${SHOPIFY_DOMAIN}...`);
  const retail = await fetchShopifyProducts(SHOPIFY_DOMAIN);

  const mergedBoxes = new Map();

  // Seed curated boxes first so their structured rosters are always present
  for (const box of overlay.boxes || []) {
    mergedBoxes.set(box.name.toLowerCase(), {
      id: box.id,
      name: box.name,
      sku: '',
      barcode: '',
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
    source: SHOPIFY_DOMAIN,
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
