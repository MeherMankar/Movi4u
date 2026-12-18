/**
 * Backfills the `streamable` field on all mediaSources.
 * streamable: true  = can be fed directly to a browser video player
 * streamable: false = download/page link only (telegram bot, gofile page, google drive, etc.)
 */
import { MongoClient } from 'mongodb';

const URI = 'mongodb+srv://meherpatil84_db_user:1l6VCUOOur128LoS@cluster0.4dbcj16.mongodb.net/';
const client = new MongoClient(URI);
await client.connect();
const db = client.db('movi4u');

function isStreamable(source) {
  // Telegram sources — handled by the separate telegram stream endpoint, not direct
  if (source.provider === 'telegram') return false;

  const ref = String(source.sourceReference || '');
  let host = '';
  try { host = new URL(ref).hostname.toLowerCase(); } catch { return false; }

  // Known non-streamable
  if (host === 't.me' || host === 'telegram.me' || host === 'telegram.dog') return false;
  if (host.includes('googleusercontent.com') || host === 'drive.google.com') return false;
  if (host.includes('gofile.io') && ref.includes('/d/')) return false;
  if (host.includes('pixeldrain') && ref.includes('/u/')) return false;

  // Known streamable CDN patterns
  if (host.includes('cdn.pixeldrain')) return true;           // cdn.pixeldrain.eu.cc
  if (host.endsWith('.r2.dev')) return true;                  // Cloudflare R2 public
  if (host.endsWith('.r2.cloudflarestorage.com')) return true;// Cloudflare R2 private
  if (host.endsWith('.workers.dev')) return true;              // Cloudflare Workers
  if (host.includes('fuckingfast')) return true;               // fuckingfast.net CDN
  if (host.includes('buzzheavier')) return true;               // buzzheavier CDN
  if (host.includes('vikingfile')) return true;
  if (host.includes('nexdrive')) return true;
  if (host.includes('pixeldrain') && ref.includes('/api/file/')) return true;

  // gofile bypass proxy (not the page itself)
  if (host.includes('gofile') && !ref.includes('/d/')) return true;

  // Generic: if it looks like a direct video file URL, assume streamable
  const path = ref.split('?')[0].toLowerCase();
  if (/\.(mp4|mkv|webm|avi|mov|ts|m4v)([?#]|$)/.test(path)) return true;

  // Anything else with a known video mime type stored
  if (source.mimeType && String(source.mimeType).startsWith('video/')) return true;

  // Conservative default for unknown direct sources — assume streamable
  if (source.provider === 'direct') return true;

  return false;
}

const all = await db.collection('mediaSources').find({}).toArray();
console.log(`Found ${all.length} sources to process`);

let updated = 0;
const bulk = db.collection('mediaSources').initializeUnorderedBulkOp();
for (const s of all) {
  const val = isStreamable(s);
  bulk.find({ _id: s._id }).updateOne({ $set: { streamable: val } });
  updated++;
}
const result = await bulk.execute();
console.log(`Updated ${result.modifiedCount} sources`);

// Summary
const streamableCount = await db.collection('mediaSources').countDocuments({ streamable: true });
const notStreamableCount = await db.collection('mediaSources').countDocuments({ streamable: false });
console.log(`streamable:true = ${streamableCount} | streamable:false = ${notStreamableCount}`);

await client.close();
console.log('Done.');
