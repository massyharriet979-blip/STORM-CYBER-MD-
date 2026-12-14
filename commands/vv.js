import { downloadMediaMessage, downloadContentFromMessage } from '@whiskeysockets/baileys';
import { getStoredMessage, getStoredMedia } from '../utils/vv-store.js';
const MAX_BYTES = 64 * 1024 * 1024;
function toSC(s){
  const mp={a:'ᴀ',b:'ʙ',c:'ᴄ',d:'ᴅ',e:'ᴇ',f:'ғ',g:'ɢ',h:'ʜ',i:'ɪ',j:'ᴊ',k:'ᴋ',l:'ʟ',m:'ᴍ',n:'ɴ',o:'ᴏ',p:'ᴘ',q:'ǫ',r:'ʀ',s:'ꜱ',t:'ᴛ',u:'ᴜ',v:'ᴠ',w:'ᴡ',x:'x',y:'ʏ',z:'ᴢ'}
  return String(s).toLowerCase().split('').map(c=>mp[c]||c).join('')
}
function unwrap(msg) {
  let cur = msg;
  for (let i = 0; i < 8 && cur; i++) {
    const inner = cur.viewOnceMessageV2?.message
      || cur.viewOnceMessageV2Extension?.message
      || cur.viewOnceMessage?.message
      || cur.ephemeralMessage?.message
      || cur.documentWithCaptionMessage?.message
      || cur.editedMessage?.message;
    if (!inner) break;
    cur = inner;
  }
  return cur || null;
}
function findMedia(content) {
  if (!content) return null;
  if (content.imageMessage) return { kind: 'image', node: content.imageMessage };
  if (content.videoMessage) return { kind: 'video', node: content.videoMessage };
  if (content.audioMessage) return { kind: 'audio', node: content.audioMessage };
  return null;
}
const num = (v) => (v && typeof v === 'object' && typeof v.toNumber === 'function' ? v.toNumber() : Number(v) || 0);
function buildPayload(kind, buffer, node = {}) {
  const caption = `👁️ *${toSC('Recovered')}* ✅\n> ${toSC('powered by storm cyber md')}`;
  if (kind === 'image') return { image: buffer, caption };
  if (kind === 'video') return { video: buffer, caption, mimetype: 'video/mp4' };
  return { audio: buffer, mimetype: node.mimetype || 'audio/mpeg', ptt: Boolean(node.ptt) };
}
export default {
  name: 'vv', alias: ['viewonce','rvv','xvv'],
  async execute(sock, m, args, ctx) {
    const message = m;
    const chatId = m.chat || m.key?.remoteJid || ctx?.chatId;
    const q = { quoted: message };
    const say = (text) => sock.sendMessage(chatId, { text }, q);
    const react = (e) => sock.sendMessage(chatId, { react: { text: e, key: message.key } }).catch(() => {});
    const senderNum = String(m.sender || m.key?.participant || '').split('@')[0].replace(/\D/g,'');
    const botNum = String(sock.user?.id || '').split(':')[0].split('@')[0].replace(/\D/g,'');
    const mainOwner = String(process.env.OWNER_NUMBER || process.env.MAIN_NUMBER || '').replace(/\D/g,'');
    const isOwner = m.isOwner === true || (senderNum && senderNum === botNum) || (mainOwner && senderNum === mainOwner);
    if (!isOwner) return await say(`❌ ${toSC('owner only')}`);
    const root = unwrap(message.message);
    const ci = root?.extendedTextMessage?.contextInfo || root?.imageMessage?.contextInfo || root?.videoMessage?.contextInfo;
    if (!ci?.quotedMessage && !ci?.stanzaId) return say(`📌 *${toSC('Usage')}:* ${toSC('reply to a view-once photo, video or voice note with .vv')}`);
    const stanzaId = ci.stanzaId;

    // ADDED: AUTO-OPENED MEDIA - bot already opened it on arrival, send it as normal pic
    try {
      const saved = getStoredMedia(stanzaId);
      if (saved) {
        console.log('[VV] using auto-opened media', stanzaId, saved.kind);
        await react('⏳');
        await sock.sendMessage(chatId, buildPayload(saved.kind, saved.buffer, { mimetype: saved.mimetype, ptt: !!saved.ptt }), q);
        await react('✅');
        return;
      }
      // fallback: if exact ID missed, try latest auto-opened in last 5 min is handled in store via getStoredMessage, but also check media dir via stored message
    } catch(e){ console.log('[VV auto-open check]', e.message) }

    const sources = [];
    try {
      const stored = getStoredMessage(sock, { id: stanzaId });
      console.log('[VV STORE]', !!stored);
      if (stored) sources.push({ key: { remoteJid: chatId, id: stanzaId, participant: ci.participant, fromMe: false }, content: unwrap(stored) });
    } catch {}
    sources.push({ key: { remoteJid: chatId, id: stanzaId, participant: ci.participant, fromMe: false }, content: unwrap(ci.quotedMessage) });
    const usable = sources.map((x) => ({ ...x, media: findMedia(x.content) })).filter((x) => x.media);
    if (!usable.length) return say(`❌ *${toSC('No photo, video or audio found in that message')}.*`);
    const media = usable[0].media;
    if (num(media.node.fileLength) > MAX_BYTES) return say(`❌ *${toSC('Media too big (max 64 MB)')}.*`);
    await react('⏳');
    let buffer = null;
    for (const src of usable) {
      const msg = { key: src.key, message: src.content };
      console.log('[VV DL]', 'url=', !!src.media.node.url, 'direct=', !!src.media.node.directPath);
      try {
        buffer = await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: sock.updateMediaMessage });
      } catch (_) {
        try { buffer = await downloadMediaMessage(msg, 'buffer', {}); } catch (_) {}
        if ((!buffer || !buffer.length) && typeof downloadContentFromMessage === 'function') {
          try {
            const chunks = [];
            for await (const c of await downloadContentFromMessage(src.media.node, src.media.kind)) chunks.push(c);
            buffer = Buffer.concat(chunks);
          } catch (_) {}
        }
      }
      if (buffer && buffer.length) break;
    }
    if (!buffer || !buffer.length) {
      await react('❌');
      return say(`❌ *${toSC('Could not download this media (expired or already opened)')}.*`);
    }
    await sock.sendMessage(chatId, buildPayload(media.kind, buffer, media.node), q);
    await react('✅');
  },
};
